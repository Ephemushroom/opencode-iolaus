import { randomUUID } from "node:crypto"
import { Cause, Effect, Exit, Fiber, type Scope } from "effect"
import { DagValidationError, errorMessage } from "./errors"
import { isGate } from "./graph"
import { activeExecution, activeQuestion, matchesQuestion, sameExecution, terminal, updateNode as changeNode } from "./execution-state"
import { executionRequests as requestsForExecution, type SettlementOutcome } from "./settlement"
import type { RunChange, RunCommit, RunLock } from "./commit"
import type { DagController, DagControllerOptions } from "./controller"
import type { DagRunner } from "./runner"
import type { DagStore } from "./store"
import type { DagNodeRecord, DagRunRecord, DagSteerRequest } from "./types"

interface SteeringAdmission extends Pick<DagControllerOptions, "admit" | "admitSteer"> {
  readonly owned: (runID: string, owner: string) => Effect.Effect<DagRunRecord, DagValidationError>
  readonly writable: (runID: string, owner: string, generation?: number) => DagRunRecord
}

interface SteeringAttempts {
  readonly runner: Pick<DagRunner, "admit" | "verify" | "steer" | "cancel" | "wait">
  readonly interrupt: (runID: string, node: DagNodeRecord, message: string) => Effect.Effect<boolean>
  readonly finish: (runID: string, nodeID: string, node: DagNodeRecord, outcome: SettlementOutcome) => Effect.Effect<void>
  readonly schedule: (runID: string) => Effect.Effect<void>
}

export function createSteeringController(
  store: Pick<DagStore, "questions" | "steering">,
  commits: Pick<RunCommit, "recompute" | "commit" | "commitEvents">,
  admission: SteeringAdmission,
  attempts: SteeringAttempts,
  lifetime: { readonly now: () => number; readonly scope: Scope.Scope; readonly locked: RunLock; readonly operating: RunLock; readonly trace: (event: string, data: Record<string, unknown>) => void },
) {
  const { owned, writable } = admission
  const options = admission
  const { runner, interrupt, finish, schedule } = attempts
  const { now, scope, locked, operating, trace } = lifetime
  const { commitEvents } = commits
  const updateNode = (run: DagRunRecord, nodeID: string, update: (node: DagNodeRecord) => DagNodeRecord) => changeNode(run, nodeID, now(), update)
  const questionFor = (runID: string, node: DagNodeRecord) => store.questions(runID, node.definition.id).findLast((question) => matchesQuestion(node, question) && activeQuestion(question))
  const executionRequests = (runID: string, node: DagNodeRecord) => requestsForExecution(store.steering(runID), node)
  const questionWrite = <Value>(decide: () => Value) => Effect.try({ try: () => commits.recompute(decide), catch: (error) => error instanceof DagValidationError ? error : new DagValidationError(errorMessage(error)) })
  const steeringTarget = (run: DagRunRecord, expected: DagNodeRecord, request: DagSteerRequest): DagNodeRecord | undefined => {
    const node = run.nodes.find((value) => value.definition.id === request.nodeID)
    // An unrelated retry may advance the generation; the reservation still belongs to this exact execution.
    return run.generation >= request.generation && !terminal(run.status) && node?.status === "running" && node.runtime?.initial === "admitted"
      && node.runtime.inputRevision >= request.revision && sameExecution(node, { ...expected, runtime: { ...expected.runtime!, inputRevision: node.runtime.inputRevision } }) ? node : undefined
  }
  const authorizeSteer = (run: DagRunRecord, node: DagNodeRecord): Effect.Effect<void, DagValidationError> => Effect.gen(function* () {
    if (run.definition.observed) return yield* Effect.fail(new DagValidationError("Steering observed native subagent runs is not supported"))
    if (run.authorizedPlan || run.definition.nodes.some((value) => value.agent === "atlas")) return yield* Effect.fail(new DagValidationError("Steering Atlas or authorized-plan flows is not supported"))
    if (options.admit) yield* options.admit(run.ownerSessionID, { ...run.definition, nodes: [node.definition] })
    if (options.admitSteer) yield* options.admitSteer(run.ownerSessionID, node, run.definition.managed)
  })
  const steeringNode = (run: DagRunRecord, nodeID: string): Effect.Effect<DagNodeRecord, DagValidationError> => Effect.gen(function* () {
    const node = run.nodes.find((value) => value.definition.id === nodeID)
    if (!node) return yield* Effect.fail(new DagValidationError(`Unknown DAG node: ${nodeID}`))
    yield* authorizeSteer(run, node)
    if (terminal(run.status)) return yield* Effect.fail(new DagValidationError(`Steering requires an active flow; this flow is ${run.status}`))
    if (isGate(node.definition) || node.definition.kind === "judge") return yield* Effect.fail(new DagValidationError("Steering requires a session-backed agent node, not a gate or judge"))
    if (node.status !== "running" || !node.execution) return yield* Effect.fail(new DagValidationError(`Steering requires an active running node; ${nodeID} is ${node.status}`))
    if (questionFor(run.runID, node)) return yield* Effect.fail(new DagValidationError("A Flow question is pending; use reply instead of steer"))
    if (node.runtime?.claimNudge && node.runtime.claimNudge.phase !== "admitted") return yield* Effect.fail(new DagValidationError("Claim nudge admission is unresolved"))
    if (!node.runtime || node.runtime.initial !== "admitted") return yield* Effect.fail(new DagValidationError("Steering is unavailable before initial prompt admission or for legacy unpinned executions"))
    if (!runner.admit || !runner.verify || !runner.steer) return yield* Effect.fail(new DagValidationError("This runner does not support steering"))
    yield* runner.verify(node.execution).pipe(Effect.mapError((error) => new DagValidationError(error.message)))
    return node
  })
  const steer: DagController["steer"] = (runID, ownerSessionID, nodeID, text, requestID) => Effect.gen(function* () {
    if (!text.trim() || !requestID.trim()) return yield* Effect.fail(new DagValidationError("text and request_id are required"))
    const reserved = yield* locked(runID, Effect.gen(function* () {
      const run = yield* owned(runID, ownerSessionID)
      const previous = store.steering(runID).find((request) => request.requestID === requestID)
      if (previous) {
        if (previous.nodeID !== nodeID || previous.text !== text) return yield* Effect.fail(new DagValidationError("request_id already identifies a different steering request"))
        const node = run.nodes.find((value) => value.definition.id === nodeID)
        if (!node) return yield* Effect.fail(new DagValidationError("The steering target was removed"))
        yield* authorizeSteer(run, node)
        return { request: previous, fresh: false } as const
      }
      const node = yield* steeringNode(run, nodeID)
      return yield* questionWrite(() => {
        const latest = writable(runID, ownerSessionID, run.generation)
        const existing = store.steering(runID).find((request) => request.requestID === requestID)
        if (existing) {
          if (existing.nodeID !== nodeID || existing.text !== text) throw new DagValidationError("request_id already identifies a different steering request")
          return { request: existing, fresh: false } as const
        }
        const live = activeExecution(latest, node)
        if (live?.status !== "running" || live.runtime?.initial !== "admitted" || questionFor(runID, live)) throw new DagValidationError("Steering execution changed before reservation")
        if (executionRequests(runID, live).some((request) => request.state === "unresolved")) throw new DagValidationError("Steering delivery is unresolved; no additional input can be admitted")
        const revision = live.runtime.inputRevision + 1
        const request: DagSteerRequest = { runID, nodeID, requestID, text, execution: live.execution!, generation: latest.generation, revision, messageID: `msg_${randomUUID().replaceAll("-", "")}`, state: "reserved", createdAt: now() }
        const next = updateNode(latest, nodeID, (value) => ({ ...value, runtime: { ...value.runtime!, inputRevision: revision } }))
        commits.commit({ run: next, steering: [request] })
        return { request, node: live, managed: latest.definition.managed, fresh: true } as const
      })
    }))
    if (!reserved.fresh) return reserved.request
    return yield* operating(runID, Effect.gen(function* () {
      const request = reserved.request
      const admission = yield* Effect.exit(Effect.gen(function* () {
        yield* locked(runID, Effect.gen(function* () {
          const run = yield* owned(runID, ownerSessionID)
          yield* steeringNode(run, nodeID)
          const latest = yield* owned(runID, ownerSessionID)
          const node = steeringTarget(latest, reserved.node, request)
          if (!node || questionFor(runID, node) || !executionRequests(runID, node).some((item) => item.requestID === requestID && item.state === "reserved"))
            return yield* Effect.fail(new DagValidationError("Steering execution changed before admission"))
        }))
        return yield* runner.steer!(request.execution, request).pipe(Effect.mapError((error) => new DagValidationError(error.message)))
      }))
      const finalized = yield* locked(runID, Effect.gen(function* () {
        const run = yield* owned(runID, ownerSessionID)
        const checked = yield* Effect.exit(steeringNode(run, nodeID))
        return yield* questionWrite(() => {
          const latest = writable(runID, ownerSessionID)
          const saved = store.steering(runID).find((item) => item.requestID === requestID)!
          if (saved.state !== "reserved") return { request: saved }
          const node = steeringTarget(latest, reserved.node, request)
          const error = Exit.isFailure(admission) ? errorMessage(Cause.squash(admission.cause))
            : Exit.isFailure(checked) ? errorMessage(Cause.squash(checked.cause))
            : !node || questionFor(runID, node) ? "Steering execution changed during admission" : undefined
          const updated: DagSteerRequest = { ...saved, state: error ? "unresolved" : "admitted", ...(Exit.isSuccess(admission) ? { receipt: admission.value } : {}), ...(error ? { error } : {}) }
          commitEvents(latest, [{ type: "node.steering", nodeID, payload: { requestID, state: updated.state, ...(error ? { error } : {}) } }], [], false, [updated])
          return { request: updated, node }
        })
      }))
      if (finalized.node) {
        if (finalized.request.state === "unresolved") {
          if (!reserved.managed) yield* runner.cancel(request.execution).pipe(Effect.catch((error) => Effect.sync(() => trace("iolaus.dag.steering.cancel-failed", { runID, nodeID, error: error.message }))))
          yield* interrupt(runID, finalized.node, `Steering delivery unresolved: ${finalized.request.error}`)
          yield* schedule(runID)
        } else if (finalized.node.runtime?.inputRevision === request.revision) {
          const node = finalized.node
          const requests = executionRequests(runID, node)
          yield* Effect.forkIn(Effect.gen(function* () {
            const outcome = yield* Effect.exit(runner.wait(request.execution, requests).pipe(Effect.map((result) => ({ ref: request.execution, payload: result.payload }))))
            yield* finish(runID, nodeID, node, outcome)
          }), scope)
        }
      }
      return finalized.request
    }))
  }).pipe((dispatch) => Effect.uninterruptibleMask((restore) => Effect.gen(function* () {
    const fiber = yield* Effect.forkIn(restore(dispatch), scope)
    return yield* restore(Fiber.join(fiber))
  })))
  return { steer, authorize: authorizeSteer }
}

export function reconcileSteering(run: DagRunRecord | undefined, node: DagNodeRecord, requests: readonly DagSteerRequest[], recovered: boolean): { readonly current: boolean; readonly change?: RunChange } {
  const live = activeExecution(run, node)
  if (!run || !live) return { current: false }
  const steering: DagSteerRequest[] = requestsForExecution(requests, live).filter((request) => request.state === "reserved" || (!recovered && request.state === "admitted"))
    .map((request) => ({ ...request, state: recovered ? "admitted" : "unresolved",
      ...(recovered ? { receipt: request.receipt ?? { messageID: request.messageID } } : { error: "Host delivery or resulting execution could not be reconciled; nothing was replayed" }) }))
  return { current: true, ...(steering.length ? { change: { run, steering, events: steering.map((request) => ({ type: "node.steering", nodeID: request.nodeID,
    payload: { requestID: request.requestID, state: request.state, ...(request.error ? { error: request.error } : {}) } })) } } : {}) }
}
