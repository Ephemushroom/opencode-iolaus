import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Scope } from "effect"
import { createRunCommit } from "../src/dag/commit"
import { DagRunnerError } from "../src/dag/errors"
import { acceptGrowth, advanceFrontier, deriveObservedStatus, proposeGrowth } from "../src/dag/frontier"
import { fingerprintNodes, graphFingerprint } from "../src/dag/fingerprint"
import { decideSettlement } from "../src/dag/settlement"
import { reconcileSteering } from "../src/dag/steering-controller"
import { DagStore, DagWriteConflict } from "../src/dag/store"
import { createKeyedLock } from "../src/shared/keyed-lock"
import type { DagDefinition, DagEvent, DagNodeDefinition, DagQuestion, DagRunRecord, DagSteerRequest } from "../src/dag/types"

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })

const task = (id: string, dependsOn: readonly string[] = []): DagNodeDefinition => ({ id, agent: "quick", model: "mock/main", prompt: id, dependsOn })
function run(definition: DagDefinition = { name: "module test", nodes: [task("work")] }): DagRunRecord {
  const fingerprints = fingerprintNodes(definition)
  return { runID: "run-modules", ownerSessionID: "owner", name: definition.name, definition, fingerprint: graphFingerprint(definition), generation: 1,
    status: "running", createdAt: 1, updatedAt: 1, nodes: definition.nodes.map((node) => ({ definition: node, fingerprint: fingerprints.get(node.id)!, status: "pending", attempt: 0, createdAt: 1, updatedAt: 1 })) }
}

function running(): DagRunRecord {
  const current = run()
  const identity = { token: "token", agent: "quick", model: "mock/main" }
  return { ...current, nodes: [{ ...current.nodes[0]!, status: "running", attempt: 1,
    runtime: { identity, initial: "admitted", inputRevision: 0, turnMessageID: "msg_initial" },
    execution: { identity, sessionID: "ses_worker", nodeID: "work", attempt: 1, turnMessageID: "msg_initial" } }] }
}

class InterleavingStore extends DagStore {
  beforeSave?: () => void
  override saveRun(...args: Parameters<DagStore["saveRun"]>) {
    const beforeSave = this.beforeSave
    this.beforeSave = undefined
    beforeSave?.()
    return super.saveRun(...args)
  }
}

function stores() {
  const directory = mkdtempSync(join(tmpdir(), "iolaus-dag-modules-"))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const store = new InterleavingStore(join(directory, "state.db"), directory)
  const rival = new DagStore(store.path, directory)
  cleanup.push(() => { store.close(); rival.close() })
  const scope = Scope.makeUnsafe()
  cleanup.push(() => Effect.runPromise(Scope.close(scope, Exit.void)))
  const locks = createKeyedLock()
  return { store, rival, scope, locked: locks.withLock }
}

test("commit retries reload the revision and atomically publish one question, steering row, event and notice", async () => {
  const { store, rival, scope, locked } = stores()
  const current = running()
  store.createRun(current)
  const node = current.nodes[0]!
  const question: DagQuestion = { questionID: "question", runID: current.runID, nodeID: "work", generation: 1, fingerprint: node.fingerprint,
    attempt: 1, token: "token", sessionID: "ses_worker", agent: "quick", model: "mock/main", askingMessageID: "msg_initial", callID: "call",
    question: "Which color?", createdAt: 2, phase: "open", continuationMessageID: "msg_reply" }
  const steering: DagSteerRequest = { runID: current.runID, nodeID: "work", requestID: "steer", text: "blue", execution: node.execution!, generation: 1,
    revision: 1, messageID: "msg_steer", state: "delivered", createdAt: 2 }
  const published: DagEvent[] = []
  const notices: string[] = []
  const notified: string[] = []
  let delivered: () => void = () => {}
  const noticeDelivered = new Promise<void>((resolve) => { delivered = resolve })
  const commits = createRunCommit(store, { now: () => 2, trace: () => {}, onEvent: (event) => {
    expect(rival.questions(current.runID)).toHaveLength(1)
    expect(rival.steering(current.runID)).toHaveLength(1)
    expect(rival.notices(current.runID)).toHaveLength(1)
    published.push(event)
  }, notifier: {
    send: (notice) => Effect.sync(() => { notices.push(notice.eventID); delivered(); return { messageID: notice.messageID } }),
    reconcile: () => Effect.succeed(undefined),
  } }, { scope, locked, closed: () => false, notify: (run) => { notified.push(run.runID) } })
  store.beforeSave = () => {
    rival.saveRun({ ...rival.getRun(current.runID)!, updatedAt: 100 })
    expect(published).toHaveLength(0)
    expect(rival.events(current.runID)).toHaveLength(0)
  }
  let decisions = 0
  const value = commits.mutateRun(current.runID, (latest) => {
    decisions += 1
    return { value: latest!.updatedAt, change: { run: { ...latest!, updatedAt: 2 }, events: [{ type: "node.waiting_input", nodeID: "work" }],
      questions: [{ next: question }], steering: [steering], notify: true } }
  })
  await noticeDelivered
  expect(value).toBe(100)
  expect(decisions).toBe(2)
  expect(published).toHaveLength(1)
  expect(notices).toHaveLength(1)
  expect(notified).toEqual([current.runID])
  expect(rival.events(current.runID)).toHaveLength(1)
  expect(rival.questions(current.runID)).toEqual([question])
  expect(rival.steering(current.runID)).toEqual([steering])
})

test("a publication exception is outside the write-conflict retry and cannot repeat a committed transition", () => {
  const { store, scope, locked } = stores()
  const current = run()
  store.createRun(current)
  let decisions = 0
  let published = 0
  const commits = createRunCommit(store, { now: () => 2, trace: () => {}, onEvent: () => {
    published += 1
    if (published === 1) throw new DagWriteConflict("listener conflict")
  } }, { scope, locked, closed: () => false, notify: () => {} })
  expect(() => commits.mutateRun(current.runID, (latest) => {
    decisions += 1
    return { value: undefined, change: { run: { ...latest!, status: "completed" }, events: [{ type: "run.completed" }] } }
  })).toThrow("listener conflict")
  expect(decisions).toBe(1)
  expect(published).toBe(1)
  expect(store.events(current.runID)).toHaveLength(1)
  expect(store.getRun(current.runID)?.status).toBe("completed")
})

test("frontier decisions are repeatable, leave their input intact and cascade skipped reverse-ordered dependencies", () => {
  const current = run({ name: "frontier", nodes: [task("after", ["skip"]), { ...task("skip"), when: { node: "missing", exists: true } }, task("parallel")] })
  const original = structuredClone(current)
  const facts = { questions: [], at: 2, maxParallel: 1, reservation: "reservation" }
  const decision = advanceFrontier(current, facts)
  expect(advanceFrontier(current, facts)).toEqual(decision)
  expect(current).toEqual(original)
  if (decision === "growth") throw new Error("unexpected growth")
  expect(decision.launches.map((node) => node.definition.id)).toEqual(["parallel"])
  expect(decision.change?.run.nodes.map((node) => node.status)).toEqual(["pending", "skipped", "starting"])
  const next = advanceFrontier(current, { ...facts, maxParallel: 2 })
  if (next === "growth") throw new Error("unexpected growth")
  expect(next.launches.map((node) => node.definition.id)).toEqual(["parallel", "after"])
})

test.each(["pending", "needs_retry"] as const)("frontier clears a stale error only when %s launches", (status) => {
  const base = run()
  const current = { ...base, nodes: [{ ...base.nodes[0]!, status, attempt: 1, error: "Iolaus DAG child session failed" }] }
  const facts = { questions: [], at: 2, maxParallel: 1, reservation: "retry" }
  const waiting = advanceFrontier(current, { ...facts, maxParallel: 0 })
  expect(waiting).toEqual({ launches: [] })
  const decision = advanceFrontier(current, facts)
  if (decision === "growth") throw new Error("unexpected growth")
  expect(decision.launches[0]).toMatchObject({ status: "starting", attempt: 2, error: undefined, execution: undefined })
  expect(current.nodes[0].error).toBe("Iolaus DAG child session failed")
})

test("growth precedes tail conditions and its admitted proposal is revalidated against generation and verdict", () => {
  const current = run({ name: "loop", nodes: [task("work"), task("review", ["work"]), { id: "accept", kind: "gate", prompt: "Accept?", dependsOn: ["review"], when: { node: "review", includes: "PASS" } }],
    loop: { review: "review", fix: "work", executorPrompt: "fix", reviewerPrompt: "review", failIncludes: "FAIL", passIncludes: "PASS", maxRounds: 3 } })
  const settled: DagRunRecord = { ...current, nodes: current.nodes.map((node) => node.definition.id === "accept" ? node : { ...node, status: "completed", result: {
    runID: current.runID, nodeID: node.definition.id, generation: 1, attempt: 1, status: "completed", payload: "FAIL",
    provenance: { agent: "quick", model: "mock/main", parentNodeIDs: node.definition.dependsOn }, createdAt: 2,
  } }) }
  expect(advanceFrontier(settled, { questions: [], at: 3, maxParallel: 1, reservation: "reservation" })).toBe("growth")
  const proposal = proposeGrowth(settled)!
  const change = acceptGrowth(settled, proposal, proposal.definition, 3)!
  expect(change.run.generation).toBe(2)
  expect(change.run.nodes.find((node) => node.definition.id === "accept")?.status).toBe("pending")
  expect(change.events?.map((event) => event.type)).toEqual(["loop.grown"])
  expect(acceptGrowth({ ...settled, generation: 2 }, proposal, proposal.definition, 3)).toBeUndefined()
  const passed: DagRunRecord = { ...settled, nodes: settled.nodes.map((node) => node.result ? { ...node, result: { ...node.result, payload: "PASS" } } : node) }
  expect(acceptGrowth(passed, proposal, proposal.definition, 3)).toBeUndefined()
})

test("owner-model lookup is a pure request whose eventual decision cannot settle a newer input revision", () => {
  const current = running()
  const node = current.nodes[0]!
  const outcome = Exit.fail(new DagRunnerError({ message: "model failed", model: true }))
  const facts = { steering: [], questions: [], continues: true, rescue: true, at: 2, decisionID: "rescue" }
  expect(decideSettlement(current, node, outcome, facts)).toEqual({ lookup: { ownerSessionID: "owner", session: node.execution } })
  const rescued = decideSettlement(current, node, outcome, { ...facts, ownerModel: Exit.succeed("mock/owner") })
  expect(rescued && "change" in rescued && rescued.change.run.nodes[0]?.recovery?.rescue?.decisionID).toBe("rescue")
  const newer: DagRunRecord = { ...current, nodes: [{ ...node, runtime: { ...node.runtime!, inputRevision: 1 } }] }
  expect(decideSettlement(newer, node, outcome, { ...facts, ownerModel: Exit.succeed("mock/owner") })).toBeUndefined()
  expect(current.nodes[0]?.recovery).toBeUndefined()
})

test.each(["plain", "steered", "answered", "rescued", "unresolved", "lane", "unconfigured", "provider"])("model-drift lane fallback preserves the %s settlement boundary", (scenario) => {
  const base = running(), original = base.nodes[0]!
  const node = { ...original,
    definition: { ...original.definition, ...(scenario === "lane" ? { modelFromLane: true as const } : {}) },
    runtime: { ...original.runtime!, ...(scenario === "unresolved" ? { initial: "unresolved" as const } : {}) },
    ...(scenario === "rescued" ? { recovery: { failedModels: [], rescue: { decisionID: "rescue", model: "mock/main", from: "mock/previous", preRescueDefinition: original.definition, settled: false, decidedAt: 1 } } } : {}),
  }
  const current = { ...base, nodes: [node] }
  const steering: DagSteerRequest[] = scenario === "steered" ? [{ runID: current.runID, nodeID: "work", requestID: "steer", text: "blue", execution: node.execution!, generation: 1,
    revision: 1, messageID: "msg_steer", state: "delivered", createdAt: 2 }] : []
  const questions: DagQuestion[] = scenario === "answered" ? [{ questionID: "question", runID: current.runID, nodeID: "work", generation: 1, fingerprint: node.fingerprint,
    attempt: 1, token: "token", sessionID: "ses_worker", agent: "quick", model: "mock/main", askingMessageID: "msg_initial", callID: "call",
    question: "Which color?", answer: "blue", createdAt: 2, phase: "admitted", continuationMessageID: "msg_reply" }] : []
  const outcome = Exit.fail(new DagRunnerError({ message: "model changed", nonRetryable: true, ...(scenario === "provider" ? { model: true } : { modelDrift: true }) }))
  const result = decideSettlement(current, node, outcome, { steering, questions, continues: true, rescue: false, at: 3, decisionID: "decision",
    ...(scenario !== "unconfigured" ? { laneFallback: { model: "mock/lane", fallbacks: ["mock/backup"] } } : {}) })
  if (!result || !("change" in result)) throw new Error("Expected settlement")
  expect(result.change.events?.some((event) => event.type === "node.fallback")).toBe(scenario === "plain")
  expect(result.change.run.nodes[0]?.recovery?.continueFrom).toBeUndefined()
  expect(result.change.run.nodes[0]?.status === "needs_retry").toBe(scenario === "plain")
})

test("recovery steering reconciliation respects the captured turn and input revision", () => {
  const current = running()
  const node = current.nodes[0]!
  const request: DagSteerRequest = { runID: current.runID, nodeID: "work", requestID: "steer", text: "blue", execution: node.execution!, generation: 1,
    revision: 1, messageID: "msg_steer", state: "reserved", createdAt: 2 }
  expect(reconcileSteering(current, node, [request], false).change?.steering?.[0]?.state).toBe("unresolved")
  expect(reconcileSteering(current, node, [request], true).change?.steering?.[0]?.receipt).toEqual({ messageID: "msg_steer" })
  for (const runtime of [{ ...node.runtime!, inputRevision: 1 }, { ...node.runtime!, turnMessageID: "msg_new" }]) {
    expect(reconcileSteering({ ...current, nodes: [{ ...node, runtime }] }, node, [request], false)).toEqual({ current: false })
  }
  expect(request.state).toBe("reserved")
})

test("observed status explicitly permits a reopened native batch and preserves cancellation when idle", () => {
  const current = running()
  expect(deriveObservedStatus({ ...current, status: "completed" })).toBe("running")
  expect(deriveObservedStatus({ ...current, status: "cancelled", nodes: [{ ...current.nodes[0]!, status: "cancelled" }] })).toBe("cancelled")
})
