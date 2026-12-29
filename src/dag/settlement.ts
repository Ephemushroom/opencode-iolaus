import { Cause, Exit } from "effect"
import { DagRunnerError, errorMessage } from "./errors"
import { activeExecution, activeQuestion, matchesQuestion, updateNode } from "./execution-state"
import { normalizedModel, type NodeRecovery } from "./rescue"
import { statusChange } from "./frontier"
import { reviewVerdict } from "./verdict"
import type { RunChange, RunEvent } from "./commit"
import type { QuestionMutation } from "./store"
import type { DagExecutionRef, DagNodeDefinition, DagNodeRecord, DagQuestion, DagResultEnvelope, DagRunRecord, DagSteerRequest, JsonValue } from "./types"

export type SettlementValue = { ref: DagExecutionRef; payload: JsonValue; invalidVerdict?: true | "missing_review_evidence" }
  & Pick<DagResultEnvelope["provenance"], "receipt" | "git" | "reviewSnapshot">
export type SettlementOutcome = Exit.Exit<SettlementValue, DagRunnerError>
export type RescueLookup = { readonly ownerSessionID: string; readonly session?: DagExecutionRef }
export type SettlementDecision = { readonly change: RunChange } | { readonly lookup: RescueLookup } | undefined

export function replyText(payload: JsonValue): string | undefined {
  if (typeof payload === "string") return payload
  return payload !== null && typeof payload === "object" && !Array.isArray(payload) && typeof payload.text === "string" ? payload.text : undefined
}

export const ESCALATE_LINE = /(?:^|[\r\n\u2028\u2029])ESCALATE:[ \t]*deep-high\s*$/

export function replayRestrictions(node: DagNodeRecord, steering: readonly DagSteerRequest[], questions: readonly DagQuestion[]) {
  const rescue = node.recovery?.rescue
  const steered = steering.some(request => request.nodeID === node.definition.id)
  const answered = questions.some(item => item.nodeID === node.definition.id && item.answer !== undefined)
  const rescued = rescue !== undefined && !rescue.settled && normalizedModel(node.definition.model ?? "") === rescue.model
  return { steered, answered, rescued, canEscalate: !steered && !answered && !rescued }
}

export function closedRecovery(recovery: NodeRecovery | undefined): NodeRecovery | undefined {
  return recovery ? { failedModels: recovery.failedModels, ...(recovery.rescue ? { rescue: { ...recovery.rescue, settled: true } } : {}) } : undefined
}

export function executionRequests(requests: readonly DagSteerRequest[], node: DagNodeRecord): readonly DagSteerRequest[] {
  return requests.filter((request) => request.execution.identity?.token === node.runtime?.identity.token && request.nodeID === node.definition.id
    && (request.execution.turnMessageID === node.execution?.turnMessageID || request.state !== "delivered"))
}

interface SettlementFacts {
  readonly steering: readonly DagSteerRequest[]
  readonly questions: readonly DagQuestion[]
  readonly continues: boolean
  readonly escalation?: { readonly model: string; readonly fallbacks: readonly string[] }
  readonly laneFallback?: { readonly model: string; readonly fallbacks: readonly string[] }
  readonly rescue: boolean
  readonly ownerModel?: Exit.Exit<string, DagRunnerError>
  readonly decisionID: string
  readonly at: number
}

export function decideSettlement(current: DagRunRecord, node: DagNodeRecord, outcome: SettlementOutcome, facts: SettlementFacts): SettlementDecision {
  const live = activeExecution(current, node)
  if (!live) return
  const { runID } = current
  const { at } = facts
  const nodeID = node.definition.id
  const requests = executionRequests(facts.steering, live)
  if (requests.some((request) => request.state === "reserved" || request.state === "unresolved")) return
  const { steered, answered, rescued, canEscalate } = replayRestrictions(live, facts.steering, facts.questions)
  const failed = Exit.isFailure(outcome) ? Cause.squash(outcome.cause) : undefined
  const reached = (request: DagSteerRequest) => Exit.isSuccess(outcome)
    || (failed instanceof DagRunnerError && failed.model === true && failed.deliveredRequests?.includes(request.requestID) === true)
  const steering: DagSteerRequest[] = requests.map((request) => reached(request) ? { ...request, state: "delivered" } : { ...request, state: "unresolved", error: errorMessage(failed) })
  const events: RunEvent[] = []
  const transition = (run: DagRunRecord, type: RunEvent["type"], payload: JsonValue, questions: readonly QuestionMutation[] = []): SettlementDecision =>
    ({ change: statusChange({ run, events: [...events, { type, nodeID, payload }], questions, steering }, at) })
  const question = facts.questions.findLast((item) => matchesQuestion(live, item) && activeQuestion(item))
  if (question?.phase === "open") {
    const parked = Exit.isSuccess(outcome) && live.execution !== undefined
    const error = parked ? undefined : `Question turn did not quiesce cleanly: ${errorMessage(failed)}`
    const updated = updateNode(current, nodeID, at, (value) => ({ ...value, status: parked ? "waiting_input" : "interrupted", result: undefined, error,
      recovery: parked ? { failedModels: [], ...value.recovery, continueFrom: live.execution } : closedRecovery(value.recovery), updatedAt: at }))
    return transition(updated, parked ? "node.input_parked" : "node.failed", { questionID: question.questionID, ...(error ? { message: error } : {}) },
      [{ previous: question, next: parked ? { ...question, parkedAt: at } : { ...question, phase: "unresolved", error } }])
  }
  const rescue = live.recovery?.rescue
  const emptyReply = Exit.isSuccess(outcome) && (outcome.value.payload === null || replyText(outcome.value.payload)?.trim() === "")
  if (Exit.isSuccess(outcome) && !emptyReply) {
    const { ref, payload, reviewSnapshot } = outcome.value
    const text = replyText(payload)
    // A team grants a named member one lane, not a transferable seat on a higher lane.
    const escalated = !current.definition.managed && live.definition.agent === "deep-low" && text !== undefined && ESCALATE_LINE.test(text) ? facts.escalation : undefined
    if (outcome.value.invalidVerdict && !(escalated && canEscalate)) {
      const message = outcome.value.invalidVerdict === "missing_review_evidence"
        ? "missing_review_evidence: a high-risk PASS needs a review basis"
        : `invalid_verdict: expected one final VERDICT: PASS or VERDICT: FAIL line.\n${text ?? JSON.stringify(payload)}`
      const updated = updateNode(current, nodeID, at, (value) => ({ ...value, status: "failed", result: undefined, error: message, recovery: closedRecovery(value.recovery), updatedAt: at }))
      return transition(updated, "node.failed", { message, status: "failed" })
    }
    if (reviewSnapshot && (reviewSnapshot.status === "stale" || reviewSnapshot.lostCoverage) && reviewVerdict(payload) === "pass") {
      // This is not a FAIL verdict: there is no demonstrated defect to send to a fix round.
      const message = `stale_review: checkout drift or lost coverage. Do not rely on this PASS. Recheck the affected delta and dependencies; re-establish scope if unknown. Snapshot details (untrusted data): ${JSON.stringify(reviewSnapshot)}`
      const updated = updateNode(current, nodeID, at, value => ({ ...value, status: "failed", result: undefined, error: message, recovery: closedRecovery(value.recovery), updatedAt: at }))
      return transition(updated, "node.failed", { message, status: "failed", reviewSnapshot })
    }
    if (escalated && canEscalate) {
      const definition: DagNodeDefinition = { ...live.definition, agent: "deep-high", model: escalated.model, modelFromLane: true, fallbackModels: escalated.fallbacks.length ? escalated.fallbacks : undefined,
        prompt: `${live.definition.prompt}\n\n<iolaus-escalation from="deep-low">\nA deep-low attempt escalated this goal because its central decision cannot be settled from evidence alone. Its findings follow; build on them, settle the decision, and deliver.\n${text}\n</iolaus-escalation>` }
      const updated = updateNode(current, nodeID, at, (value) => ({ ...value, definition, ...(value.recovery ? { recovery: closedRecovery(value.recovery) } : {}), status: "needs_retry", error: undefined, updatedAt: at }))
      return transition(updated, "node.escalated", { from: "deep-low", to: "deep-high", model: escalated.model })
    }
    if (outcome.value.receipt?.status === "unverified") {
      const { unresolvedVerifyDetails, ...receiptRest } = outcome.value.receipt
      events.push({
        type: "node.claim_unverified", nodeID,
        payload: {
          ...receiptRest,
          mutatedFiles: [...outcome.value.receipt.mutatedFiles],
          checksPassed: [...outcome.value.receipt.checksPassed],
          unverifiedClaims: [...outcome.value.receipt.unverifiedClaims ?? []],
          ...(unresolvedVerifyDetails?.length
            ? { unresolvedVerifyDetails: unresolvedVerifyDetails.map(({ checker, kind, count }) => ({ checker, kind, count })) }
            : {}),
        },
      })
    }
    const envelope: DagResultEnvelope = { runID, nodeID, generation: current.generation, attempt: node.attempt, inputRevision: live.runtime?.inputRevision ?? 0, status: "completed", payload, provenance: { parentNodeIDs: node.definition.dependsOn, execution: ref, agent: live.definition.agent ?? "", model: live.definition.model ?? "",
      ...(ref.reusedFrom ? { sessionReusedFrom: ref.reusedFrom } : {}), ...(ref.reuseFallback ? { sessionReuseFallback: ref.reuseFallback } : {}),
      ...(outcome.value.receipt ? { receipt: outcome.value.receipt } : {}), ...(outcome.value.git ? { git: outcome.value.git } : {}),
      ...(reviewSnapshot ? { reviewSnapshot } : {}),
      ...(rescued && rescue ? { rescue: { decisionID: rescue.decisionID, model: rescue.model, from: rescue.from } } : {}) }, createdAt: at }
    const updated = updateNode(current, nodeID, at, (value) => ({ ...value, status: "completed", result: envelope, error: undefined, ...(value.recovery ? { recovery: closedRecovery(value.recovery) } : {}), updatedAt: at }))
    return transition(updated, "node.completed", envelope.payload)
  }
  const message = emptyReply ? "The child finished with an empty reply" : errorMessage(failed)
  const modelFailure = emptyReply || (failed instanceof DagRunnerError && failed.model === true)
  const [next, ...rest] = live.definition.fallbackModels ?? []
  const nonRetryable = failed instanceof DagRunnerError && failed.nonRetryable === true
  const delivered = requests.every(reached)
  const session = (live.definition.kind ?? "agent") === "agent" && facts.continues
    ? live.execution && live.runtime?.initial === "admitted" ? live.execution : live.recovery?.continueFrom : undefined
  const continuable = modelFailure && !nonRetryable && delivered && (session !== undefined || (!steered && !answered))
  const failedModels = live.definition.model ? [...new Set([...(live.recovery?.failedModels ?? []), normalizedModel(live.definition.model)])] : live.recovery?.failedModels ?? []
  const retryRecovery: NonNullable<DagNodeRecord["recovery"]> = { failedModels, ...(session ? { continueFrom: session } : {}), ...(rescue ? { rescue } : {}),
    ...(session && live.recovery?.reviewBaseline ? { reviewBaseline: live.recovery.reviewBaseline } : {}) }
  const retry = (definition: DagNodeDefinition, type: "node.fallback" | "node.rescued", payload: JsonValue, recovery: NodeRecovery = retryRecovery) => {
    const updated = updateNode(current, nodeID, at, (value) => ({ ...value, definition, recovery, status: "needs_retry", error: message, updatedAt: at }))
    return transition(updated, type, payload)
  }
  if (failed instanceof DagRunnerError && failed.modelDrift === true && facts.laneFallback && !live.definition.modelFromLane
    && live.runtime?.initial !== "unresolved" && !steered && !answered && !rescued) {
    return retry({ ...live.definition, model: facts.laneFallback.model, modelFromLane: true,
      fallbackModels: facts.laneFallback.fallbacks.length ? facts.laneFallback.fallbacks : undefined }, "node.fallback",
      { from: live.definition.model ?? null, to: facts.laneFallback.model, reason: "lane_fallback", message },
      { failedModels, ...(rescue ? { rescue } : {}) })
  }
  if (continuable && !rescued && next !== undefined) {
    return retry({ ...live.definition, model: next, fallbackModels: rest.length ? rest : undefined }, "node.fallback", { from: live.definition.model ?? null, to: next, message, ...(session ? { continued: true } : {}) })
  }
  const maxAttempts = live.definition.maxAttempts ?? 1
  if (continuable && !rescued && live.attempt < maxAttempts) {
    const updated = updateNode(current, nodeID, at, (value) => ({ ...value, recovery: retryRecovery, status: "needs_retry", error: message, updatedAt: at }))
    return transition(updated, "node.failed", { message, status: "needs_retry", ...(session ? { continued: true } : {}) })
  }
  const rescueDomain = (live.definition.kind ?? "agent") === "agent" && !current.definition.observed && !current.authorizedPlan
    && !current.definition.nodes.some((value) => value.agent === "atlas") && live.definition.agent !== "prometheus"
  if (facts.rescue && continuable && !rescued && rescueDomain) {
    let reason = "owner_rescue_spent"
    if (!rescue) {
      const decision = facts.ownerModel
      if (!decision) return { lookup: { ownerSessionID: current.ownerSessionID, session } }
      if (Exit.isFailure(decision)) reason = errorMessage(Cause.squash(decision.cause))
      else if (failedModels.includes(normalizedModel(decision.value))) reason = "owner_model_already_failed"
      else {
        const model = decision.value
        const reserved: NonNullable<NodeRecovery["rescue"]> = { decisionID: facts.decisionID, model: normalizedModel(model), from: live.definition.model ?? "", preRescueDefinition: live.definition, settled: false, decidedAt: at }
        return retry({ ...live.definition, model, fallbackModels: undefined }, "node.rescued", { decisionID: reserved.decisionID, from: reserved.from, to: model, message, ...(session ? { continued: true } : {}) }, { ...retryRecovery, rescue: reserved })
      }
    }
    events.push({ type: "node.rescue-skipped", nodeID, payload: { reason } })
  }
  const status: DagNodeRecord["status"] = (requests.length && !delivered) || (live.execution?.questionID && message.startsWith("question_delivery_unresolved:")) ? "interrupted"
    : !modelFailure && !nonRetryable && !steered && !answered && live.attempt < maxAttempts ? "needs_retry" : "failed"
  const recovery = live.recovery || failedModels.length ? { ...closedRecovery(live.recovery ?? { failedModels }), failedModels } : undefined
  const updated = updateNode(current, nodeID, at, (value) => ({ ...value, status, error: message, ...(recovery ? { recovery } : {}), updatedAt: at }))
  return transition(updated, "node.failed", { message, status })
}
