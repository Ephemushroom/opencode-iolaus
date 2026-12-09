import { evaluateCondition } from "./condition"
import { dependencyState, isGate } from "./graph"
import { continuationJudge, growLoop, isLoopJudgeID, loopExhausted, loopState } from "./loop"
import { initialMessageID } from "./runner"
import { fingerprint, fingerprintNodes, graphFingerprint } from "./fingerprint"
import { activeQuestion, matchesQuestion, terminal, updateNode } from "./execution-state"
import { conditionSource, resolveInputs } from "./inputs"
import type { RunChange, RunEvent } from "./commit"
import type { QuestionMutation } from "./store"
import type { DagDefinition, DagNodeRecord, DagQuestion, DagRunRecord } from "./types"

export const activeCount = (run: DagRunRecord): number => run.nodes.filter((node) => node.status === "starting" || node.status === "running").length

export function growthPending(run: DagRunRecord): boolean {
  const state = run.definition.loop ? loopState(run.definition) : undefined
  return state !== undefined && growLoop(run, state.latestReview) !== undefined
}

export interface GrowthProposal {
  readonly generation: number
  readonly nodeID: string
  readonly definition: DagDefinition
}

export function proposeGrowth(run: DagRunRecord, nodeID = loopState(run.definition)?.latestReview): GrowthProposal | undefined {
  if (!run.definition.loop || terminal(run.status) || !nodeID) return
  const definition = growLoop(run, nodeID)
  return definition ? { generation: run.generation, nodeID, definition } : undefined
}

export function acceptGrowth(run: DagRunRecord, proposal: GrowthProposal, definition: DagDefinition, at: number): RunChange | undefined {
  if (run.generation !== proposal.generation || terminal(run.status)) return
  const remaining = growLoop(run, proposal.nodeID)
  if (!remaining || graphFingerprint(remaining) !== graphFingerprint(proposal.definition)) return
  const previousByID = new Map(run.nodes.map((node) => [node.definition.id, node]))
  const fingerprints = fingerprintNodes(definition)
  const nodes = definition.nodes.map((node) => {
    const old = previousByID.get(node.id)
    if (old && old.fingerprint === fingerprints.get(node.id)) {
      if ((old.status === "pending" || old.status === "needs_retry") &&
        (old.definition.sessionFrom !== node.sessionFrom || old.definition.sessionFromInferred !== node.sessionFromInferred))
        return { ...old, definition: { ...old.definition, sessionFrom: node.sessionFrom, sessionFromInferred: node.sessionFromInferred }, updatedAt: at }
      return old
    }
    if (old) return { ...old, definition: node, fingerprint: fingerprints.get(node.id)!, updatedAt: at }
    return { definition: node, fingerprint: fingerprints.get(node.id)!, status: "pending" as const, attempt: 0, createdAt: at, updatedAt: at }
  })
  const grown: DagRunRecord = { ...run, definition, fingerprint: graphFingerprint(definition), generation: run.generation + 1, status: "running", nodes, updatedAt: at }
  const previousState = loopState(run.definition)!
  const nextState = loopState(definition)!
  const addedJudge = definition.nodes.find((node) => !previousByID.has(node.id) && isLoopJudgeID(node.id, definition.loop!))
  const judgeNode = continuationJudge(run.definition, proposal.nodeID)
  return { run: grown, events: [addedJudge
    ? { type: "loop.grown", nodeID: proposal.nodeID, payload: { phase: "judge", judgeNodeID: addedJudge.id, round: previousState.rounds, nextRound: previousState.rounds + 1 } }
    : { type: "loop.grown", nodeID: judgeNode?.id ?? proposal.nodeID, payload: { round: nextState.rounds } }] }
}

export function deriveRunStatus(run: DagRunRecord): DagRunRecord["status"] {
  const active = run.nodes.some((node) => node.status === "starting" || node.status === "running" || node.status === "ready" || node.status === "needs_retry")
  const pending = run.nodes.some((node) => node.status === "pending")
  const waiting = run.nodes.some((node) => node.status === "waiting_approval" || node.status === "waiting_input")
  if (waiting && !active) return "paused"
  if (active || pending) return run.status === "paused" ? "running" : run.status
  if (!run.nodes.every((node) => node.status === "completed" || node.status === "reused" || node.status === "skipped")) return run.status === "cancelled" ? "cancelled" : "failed"
  return growthPending(run) ? "running" : loopExhausted(run) ? "failed" : "completed"
}

export function deriveObservedStatus(run: DagRunRecord): DagRunRecord["status"] {
  return run.nodes.some((node) => node.status === "running") ? "running" : run.status === "cancelled" ? "cancelled"
    : run.nodes.some((node) => node.status === "failed" || node.status === "interrupted") ? "failed" : "completed"
}

export function statusChange(change: RunChange, at: number): RunChange {
  const { run, events = [] } = change
  const status = deriveRunStatus(run)
  const updated = status === run.status ? run : { ...run, status, updatedAt: at }
  let nextEvents: readonly RunEvent[] = updated !== run && (status === "paused" || terminal(status)) ? [...events, { type: `run.${status}` } as const] : events
  const exhausted = loopExhausted(run)
  if (updated !== run && status === "failed" && exhausted && run.nodes.every((node) => node.status === "completed" || node.status === "reused" || node.status === "skipped")) {
    const stopped = exhausted.stopReason === "judge_stopped"
    const message = exhausted.stopReason === "same_failure_signature" ? "Two consecutive reviews reported the same blocking failure signature; stopped early"
      : stopped
      ? `Continuation judge (${exhausted.judgeNodeID}) stopped the review loop after round ${exhausted.rounds} of ${exhausted.maxRounds} instead of entering round ${exhausted.rounds + 1}`
      : `Review loop reached its ${exhausted.maxRounds}-round limit without passing`
    const payload = { stopReason: exhausted.stopReason, reviewNodeID: exhausted.nodeID,
      ...(stopped ? { judgeNodeID: exhausted.judgeNodeID! } : {}), rounds: exhausted.rounds, maxRounds: exhausted.maxRounds, message }
    const nodeID = stopped ? exhausted.judgeNodeID : exhausted.nodeID
    nextEvents = [...events, { type: "loop.exhausted", nodeID, payload }, { type: "run.failed", nodeID, payload: { reason: "loop_exhausted", ...payload } }]
  }
  return { ...change, run: updated, events: nextEvents, notify: true }
}

export function blockDownstream(run: DagRunRecord, events: readonly RunEvent[], at: number): RunChange {
  const nextEvents = [...events]
  const records = new Map(run.nodes.map((node) => [node.definition.id, node]))
  for (let settled = false; !settled;) {
    settled = true
    for (const node of run.nodes) {
      if (node.status !== "pending" && node.status !== "needs_retry") continue
      if (dependencyState(node.definition, records) !== "blocked") continue
      run = updateNode(run, node.definition.id, at, (value) => ({ ...value, status: "blocked", error: "A dependency did not complete successfully", updatedAt: at }))
      nextEvents.push({ type: "node.blocked", nodeID: node.definition.id })
      records.set(node.definition.id, run.nodes.find((candidate) => candidate.definition.id === node.definition.id)!)
      settled = false
    }
  }
  return statusChange({ run, events: nextEvents }, at)
}

export function advanceFrontier(run: DagRunRecord, facts: { readonly questions: readonly DagQuestion[]; readonly maxParallel: number; readonly at: number; readonly reservation: string }): { readonly launches: DagNodeRecord[]; readonly change?: RunChange } | "growth" {
  const launches: DagNodeRecord[] = []
  if (terminal(run.status)) return { launches }
  if (growthPending(run)) return "growth"
  const { at, maxParallel } = facts
  const events: RunEvent[] = []
  const questions: QuestionMutation[] = []
  const records = new Map(run.nodes.map((node) => [node.definition.id, node]))
  let settled = true
  do {
    settled = true
    for (const node of run.nodes) {
      if (node.status === "waiting_input" && node.execution && node.runtime) {
        const question = facts.questions.findLast((value) => matchesQuestion(node, value) && activeQuestion(value))
        if (question?.phase !== "open" || question.parkedAt === undefined || question.answer === undefined
          || activeCount(run) >= Math.min(maxParallel, run.definition.maxParallel ?? maxParallel)) continue
        const next: DagQuestion = { ...question, phase: "reserved" }
        const turnMessageID = question.continuationMessageID
        run = updateNode(run, node.definition.id, at, (value) => ({ ...value, status: "starting", updatedAt: at,
          runtime: { ...node.runtime!, turnMessageID }, execution: { ...node.execution!, turnMessageID, claimNudge: undefined, questionID: question.questionID } }))
        questions.push({ previous: question, next })
        launches.push({ ...run.nodes.find((candidate) => candidate.definition.id === node.definition.id)!, question: next })
        continue
      }
      if (node.status !== "pending" && node.status !== "needs_retry") continue
      const state = dependencyState(node.definition, records)
      if (state === "blocked") {
        run = updateNode(run, node.definition.id, at, (current) => ({ ...current, status: "blocked", error: "A dependency did not complete successfully", updatedAt: at }))
        events.push({ type: "node.blocked", nodeID: node.definition.id })
        records.set(node.definition.id, run.nodes.find((candidate) => candidate.definition.id === node.definition.id)!)
        settled = false
        continue
      }
      if (state !== "ready") continue
      if (node.definition.when && !evaluateCondition(node.definition.when, conditionSource(run))) {
        run = updateNode(run, node.definition.id, at, (current) => ({ ...current, status: "skipped", error: undefined, updatedAt: at }))
        events.push({ type: "node.skipped", nodeID: node.definition.id, payload: { reason: "condition_false" } })
        records.set(node.definition.id, run.nodes.find((candidate) => candidate.definition.id === node.definition.id)!)
        settled = false
        continue
      }
      if (isGate(node.definition)) {
        run = updateNode(run, node.definition.id, at, (current) => ({ ...current, status: "waiting_approval", attempt: current.attempt + 1, error: undefined, updatedAt: at }))
        events.push({ type: "node.waiting", nodeID: node.definition.id, payload: { message: node.definition.prompt, inputs: JSON.stringify(resolveInputs(node, run)) } })
        continue
      }
      if (activeCount(run) >= Math.min(maxParallel, run.definition.maxParallel ?? maxParallel)) continue
      const token = fingerprint([facts.reservation, run.runID, node.definition.id, node.attempt + 1])
      run = updateNode(run, node.definition.id, at, (current) => ({ ...current, status: "starting", attempt: current.attempt + 1, execution: undefined, error: undefined,
        runtime: { identity: { token, agent: current.definition.agent!, model: current.definition.model!, ...(current.definition.modelFromLane ? { laneOnly: true as const } : {}) }, initial: "pending", inputRevision: 0, turnMessageID: initialMessageID(token),
          ...(current.recovery?.continueFrom ? { receiptWatermark: current.runtime?.receiptWatermark, claimNudges: current.runtime?.claimNudges } : {}) }, updatedAt: at }))
      events.push({ type: "node.ready", nodeID: node.definition.id })
      launches.push(run.nodes.find((candidate) => candidate.definition.id === node.definition.id)!)
    }
  } while (!settled)
  return { launches, ...(events.length || questions.length || deriveRunStatus(run) !== run.status ? { change: statusChange({ run, events, questions }, at) } : {}) }
}
