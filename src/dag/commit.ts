import { Cause, Effect, Exit, type Scope } from "effect"
import { errorMessage } from "./errors"
import { DagWriteConflict, type DagStore, type QuestionMutation, type RunEnrollment } from "./store"
import type { DagNotifier } from "./notices"
import type { DagEvent, DagPlanTargets, DagRunRecord, DagSteerRequest, JsonValue } from "./types"

export type RunEvent = Pick<DagEvent, "type" | "nodeID" | "payload">
export interface RunChange {
  readonly run: DagRunRecord
  readonly events?: readonly RunEvent[]
  readonly questions?: readonly QuestionMutation[]
  readonly steering?: readonly DagSteerRequest[]
  readonly foreign?: boolean
  readonly notify?: boolean
}
export type RunDecision<Value> = { readonly value: Value; readonly change?: RunChange }
export type RunLock = <Value, Error>(key: string, task: Effect.Effect<Value, Error>) => Effect.Effect<Value, Error>

interface Publication {
  readonly now: () => number
  readonly trace: (event: string, data: Record<string, unknown>) => void
  readonly onEvent?: (event: DagEvent, owner: string) => void | Promise<void> | Effect.Effect<void, unknown>
  readonly notifier?: DagNotifier
}

interface Lifetime {
  readonly scope: Scope.Scope
  readonly locked: RunLock
  readonly closed: () => boolean
  readonly notify: (run: DagRunRecord) => void
}

export type RunCommit = ReturnType<typeof createRunCommit>

export function createRunCommit(store: Pick<DagStore, "getRun" | "saveRun" | "createRun" | "notice" | "transitionNotice" | "undeliveredNotices">, publication: Publication, lifetime: Lifetime) {
  let publications: Array<() => void> | undefined
  const afterCommit = (publish: () => void) => {
    if (publications) publications.push(publish)
    else publish()
  }
  const recompute = <Value>(decide: () => Value): Value => {
    if (publications) return decide()
    let value: Value
    let committed: Array<() => void>
    for (;;) {
      publications = []
      try {
        value = decide()
        committed = publications
        break
      } catch (error) {
        if (!(error instanceof DagWriteConflict)) throw error
      } finally {
        publications = undefined
      }
    }
    for (const publish of committed) publish()
    return value
  }
  const deliverNotice = (eventID: string, foreignRunID?: string): Effect.Effect<void> => lifetime.locked(`notice:${eventID}`, Effect.gen(function* () {
    if (lifetime.closed() || !publication.notifier) return
    const notice = store.notice(eventID, foreignRunID)
    if (!notice || notice.state === "admitted") return
    const fresh = notice.state === "pending"
    if (fresh && !store.transitionNotice({ ...notice, state: "reserved" }, foreignRunID)) return
    const result = yield* Effect.exit(fresh ? publication.notifier.send(notice) : publication.notifier.reconcile(notice))
    if (lifetime.closed()) return
    const receipt = Exit.isSuccess(result) && result.value?.messageID === notice.messageID ? result.value : undefined
    store.transitionNotice({ ...notice, error: undefined, state: receipt ? "admitted" : "unresolved", ...(receipt ? { receipt } : { error: Exit.isFailure(result) ? errorMessage(Cause.squash(result.cause)) : "Notice admission is unresolved; nothing was replayed" }) }, foreignRunID)
  }))
  const publishEvents = (run: DagRunRecord, events: readonly DagEvent[], foreign = false) => {
    for (const event of events) {
      publication.trace(`iolaus.dag.${event.type}`, { runID: run.runID, generation: run.generation, ...(event.nodeID ? { nodeID: event.nodeID } : {}), sequence: event.sequence, ...(foreign ? { foreignChild: true } : {}) })
      if (!foreign) {
        const result = publication.onEvent?.(event, run.ownerSessionID)
        if (result && typeof result === "object" && "then" in result) void (result as Promise<void>).catch(() => undefined)
        else if (result && Effect.isEffect(result)) Effect.runFork(Effect.ignore(result as Effect.Effect<void, unknown>))
      }
      if (publication.notifier) Effect.runFork(Effect.forkIn(deliverNotice(event.eventID, foreign ? run.runID : undefined), lifetime.scope))
    }
  }
  const eventRows = (run: DagRunRecord, events: readonly RunEvent[]) => events.map((event) => ({ runID: run.runID, generation: run.generation, createdAt: publication.now(), ...event }))
  const commit = ({ run, events = [], questions = [], steering = [], foreign = false, notify = false }: RunChange): DagRunRecord => {
    const committed = store.saveRun(run, eventRows(run, events), steering, publication.notifier !== undefined, questions, foreign)
    afterCommit(() => {
      publishEvents(run, committed, foreign)
      if (notify) lifetime.notify(run)
    })
    return run
  }
  const mutateRun = <Value>(runID: string, decide: (run: DagRunRecord | undefined) => RunDecision<Value>, foreign = false): Value => recompute(() => {
    const decision = decide(store.getRun(runID, foreign))
    if (decision.change) commit(decision.change)
    return decision.value
  })
  const commitEvents = (run: DagRunRecord, events: readonly RunEvent[], questions: readonly QuestionMutation[] = [], foreign = false, steering: readonly DagSteerRequest[] = []) => {
    commit({ run, events, questions, foreign, steering })
  }
  return {
    recompute,
    mutateRun,
    commit,
    commitEvents,
    event: (run: DagRunRecord, type: DagEvent["type"], nodeID?: string, payload?: JsonValue, questions: readonly QuestionMutation[] = []) =>
      commitEvents(run, [{ type, ...(nodeID ? { nodeID } : {}), ...(payload === undefined ? {} : { payload }) }], questions),
    createWithEvents: (run: DagRunRecord, events: readonly RunEvent[], targets?: DagPlanTargets, enroll?: RunEnrollment) => {
      const committed = store.createRun(run, eventRows(run, events), publication.notifier !== undefined, targets, enroll)
      afterCommit(() => publishEvents(run, committed))
    },
    save: (run: DagRunRecord) => commit({ run }),
    notify: (run: DagRunRecord) => afterCommit(() => lifetime.notify(run)),
    recoverNotices: Effect.suspend(() => Effect.forEach(store.undeliveredNotices(), (notice) => deliverNotice(notice.eventID), { discard: true })),
  }
}
