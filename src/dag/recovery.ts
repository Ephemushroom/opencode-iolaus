import { Cause, Effect, Exit, type Scope } from "effect"
import { DagRunnerError } from "./errors"
import { activeExecution, resumeQuestionNode, updateNode as changeNode } from "./execution-state"
import { executionRequests as requestsForExecution, type SettlementOutcome } from "./settlement"
import { reconcileSteering } from "./steering-controller"
import type { RunCommit, RunLock } from "./commit"
import type { DagRunner } from "./runner"
import type { DagStore } from "./store"
import type { DagNodeRecord, DagQuestion, DagRunRecord } from "./types"

interface RecoveryAttempts {
  readonly runner: Pick<DagRunner, "reattach" | "verifyTurn" | "cancel">
  readonly interrupt: (runID: string, node: DagNodeRecord, message: string, expectedQuestionPhase?: DagQuestion["phase"], initialUnresolved?: boolean) => Effect.Effect<boolean>
  readonly finish: (runID: string, nodeID: string, node: DagNodeRecord, outcome: SettlementOutcome) => Effect.Effect<void>
  readonly schedule: (runID: string) => Effect.Effect<void>
  readonly observed: (run: DagRunRecord) => Effect.Effect<void>
}

export function recoverRuns(
  open: readonly DagRunRecord[],
  store: Pick<DagStore, "getRun" | "questions" | "steering">,
  commits: Pick<RunCommit, "recompute" | "save" | "event" | "mutateRun">,
  attempts: RecoveryAttempts,
  lifetime: { readonly ready: Effect.Effect<void>; readonly now: () => number; readonly scope: Scope.Scope; readonly locked: RunLock; readonly trace: (event: string, data: Record<string, unknown>) => void },
): Effect.Effect<void> {
  const { runner, interrupt, finish, schedule, observed } = attempts
  const { now, scope, locked, trace } = lifetime
  const { recompute: retryConflict, save, event } = commits
  const updateNode = (run: DagRunRecord, nodeID: string, update: (node: DagNodeRecord) => DagNodeRecord) => changeNode(run, nodeID, now(), update)
  const executionRequests = (runID: string, node: DagNodeRecord) => requestsForExecution(store.steering(runID), node)
  const promoteQuestion = (run: DagRunRecord, node: DagNodeRecord, question: DagQuestion): void => {
    const updated = resumeQuestionNode(run, node.definition.id, now())
    event(updated, "node.input_resumed", node.definition.id, { questionID: question.questionID }, [{ previous: question, next: { ...question, phase: "admitted" } }])
  }
  const recover = (run: DagRunRecord): Effect.Effect<void> => Effect.gen(function* () {
    if (run.definition.observed) return yield* observed(run)
    for (const captured of run.nodes) {
      if (captured.status !== "starting" && captured.status !== "running") continue
      const node = activeExecution(store.getRun(run.runID), captured)
      if (!node) continue
      const ref = node.execution
      if (!ref) {
        trace("iolaus.dag.recovered", { runID: run.runID, nodeID: node.definition.id, outcome: "interrupted" })
        yield* interrupt(run.runID, node, node.runtime?.handoff?.phase === "mutated"
          ? "Session handoff was interrupted mid-mutation; nothing was replayed"
          : "The controller stopped before this node started; retry it to run again")
        continue
      }
      trace("iolaus.dag.recovered", { runID: run.runID, nodeID: node.definition.id, outcome: "reattached", sessionID: ref.sessionID })
      yield* Effect.forkIn(Effect.gen(function* () {
        const requests = executionRequests(run.runID, node)
        const outcome = yield* Effect.exit(runner.reattach(ref, requests))
        if (ref.claimNudge) {
          const delivered = (Exit.isSuccess(outcome) && outcome.value !== undefined)
            || (runner.verifyTurn ? yield* runner.verifyTurn(ref).pipe(Effect.orElseSucceed(() => false)) : false)
          yield* locked(run.runID, Effect.sync(() => retryConflict(() => {
            const latest = store.getRun(run.runID)
            const live = activeExecution(latest, node)
            if (latest && live?.runtime) save(updateNode(latest, ref.nodeID, (record) => ({ ...record,
              runtime: { ...live.runtime!, claimNudge: { messageID: ref.turnMessageID!, phase: delivered ? "admitted" : "unresolved" } } })))
          })))
          if (!delivered) {
            const interrupted = yield* interrupt(run.runID, node, "claim_nudge_delivery_unresolved: recovery found no delivered nudge; nothing was replayed")
            if (interrupted && !run.definition.managed) yield* runner.cancel(ref).pipe(Effect.catch(() => Effect.void))
            return yield* schedule(run.runID)
          }
        }
        if (ref.questionID) {
          const delivered = (Exit.isSuccess(outcome) && outcome.value !== undefined)
            || (runner.verifyTurn ? yield* runner.verifyTurn(ref).pipe(Effect.orElseSucceed(() => false)) : false)
          const reconciled = yield* locked(run.runID, Effect.sync(() => retryConflict(() => {
            const latest = store.getRun(run.runID)
            const live = activeExecution(latest, node)
            if (!latest || !live) return undefined
            const question = store.questions(run.runID, ref.nodeID).find((value) => value.questionID === ref.questionID)
            if (question?.phase === "admitted") return "admitted"
            if (question?.phase !== "reserved" || live.status !== "starting") return undefined
            if (!delivered) return "reserved"
            promoteQuestion(latest, live, question)
            return "admitted"
          })))
          if (reconciled !== "admitted" || !delivered) {
            if (reconciled) yield* interrupt(run.runID, node, "question_delivery_unresolved: reply admission could not be reconciled; nothing was replayed", reconciled)
            return yield* schedule(run.runID)
          }
        }
        if (requests.length) {
          const failure = Exit.isFailure(outcome) ? Cause.squash(outcome.cause) : undefined
          const recovered = (Exit.isSuccess(outcome) && outcome.value !== undefined)
            || (failure instanceof DagRunnerError && failure.model && requests.every((request) => failure.deliveredRequests?.includes(request.requestID)))
          const current = yield* locked(run.runID, Effect.sync(() => commits.mutateRun(run.runID, (latest) => {
            const decision = reconcileSteering(latest, node, store.steering(run.runID), recovered === true)
            return { value: decision.current, change: decision.change }
          })))
          if (!current) return
          if (!recovered) {
            yield* interrupt(run.runID, node, "Steering delivery unresolved after recovery; nothing was replayed")
            return yield* schedule(run.runID)
          }
        }
        if (Exit.isSuccess(outcome) && outcome.value === undefined) {
          yield* interrupt(run.runID, node, node.runtime?.initial === "pending"
            ? "Initial prompt admission is unresolved after recovery; nothing was replayed"
            : "The controller stopped before the child session received its prompt; retry it to run again", undefined, true)
          return yield* schedule(run.runID)
        }
        yield* finish(run.runID, node.definition.id, node, Exit.isSuccess(outcome) ? Exit.succeed({ ref, payload: outcome.value!.payload }) : Exit.failCause(outcome.cause))
      }), scope)
    }
    // A controller that stopped between settling a loop's newest review and growing its fix round left the run open
    // with nothing to launch; `schedule` grows the round it still owes, or fails the run when that is refused.
    yield* schedule(run.runID)
  })
  return Effect.andThen(lifetime.ready, Effect.forEach(open, recover, { discard: true }))
}
