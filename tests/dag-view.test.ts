import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { evaluateCondition } from "../src/dag/condition"
import { buildGateForm } from "../src/dag/gate-forms"
import { createDagController as createEffectController } from "../src/dag/controller"
import { classifyReview, growLoop, loopState } from "../src/dag/loop"
import { dagListView, dagView, nodeSummary, registerDagRpc, resultExcerpt, viewNodeStatus } from "../src/dag/register-rpc"
import { DagListViewSchema, DagViewSchema, IOLAUS_DAG_RPC, type DagListCursor, type DagView } from "../src/dag/rpc"
import { DagStore } from "../src/dag/store"
import { expandTemplate, REVIEW_VERDICT_FAIL, REVIEW_VERDICT_PASS } from "../src/dag/templates"
import type { DagExecutionRef, DagLoop, DagNodeDefinition, DagNodeRecord, DagRunRecord, JsonValue } from "../src/dag/types"
import { runnerFromPromise } from "../src/dag/runner"
import { reviewVerdictCondition } from "../src/dag/verdict"
import { compilePlan } from "../src/roles/startwork"

let directory: string | undefined
function createDagController(options: Parameters<typeof createEffectController>[0]) {
  return createEffectController({ ...options, databasePath: options.databasePath ?? join(options.directory, "iolaus.db") })
}
afterEach(() => { if (directory) rmSync(directory, { recursive: true, force: true }); directory = undefined })

test("a node's title wins; otherwise the first meaningful prompt line summarises it", () => {
  expect(nodeSummary("设计更好的 UI 界面", "<iolaus-mode:ultrawork>\nlong prompt")).toBe("设计更好的 UI 界面")
  expect(nodeSummary(undefined, "<iolaus-mode:ultrawork>\n<iolaus-dag-child>\nAchieve this goal end to end.")).toBe("Achieve this goal end to end.")
  expect(nodeSummary(undefined, "TASK: Read-only recommend a design")).toBe("Read-only recommend a design")
  expect(nodeSummary("  ", "")).toBeUndefined()
})

test.each([
  ["[CONTEXT]\nWorking directory: /foo\nSome explanation\n\n1. TASK:\nComplete video template flow", "Complete video template flow"],
  ["[TASK]\nImplement X", "Implement X"],
  ["## Context\nWorking directory: /foo\n## Task\nImplement X", "Implement X"],
  ["1. TASK: Implement X", "Implement X"],
  ["Context: Setup details\n**GOAL**: Ship Y", "Ship Y"],
  ["### 1. Goal\nShip Y", "Ship Y"],
  ["**TASK**:\nImplement X", "Implement X"],
  ["**TASK:** Implement X", "Implement X"],
  ["[CONTEXT]\nSetup\n[REQUEST]:\nRead the design", "Read the design"],
  ["Context: Setup\nREQUEST: Read the design", "Read the design"],
  ["---\n===\n***\n___\n- - -\n# Add billing retries", "Add billing retries"],
  ["[CONTEXT]\nWorking directory: /foo\nFix the login bug", "Working directory: /foo"],
  ["CONTEXT: Fix the login bug", "Fix the login bug"],
  ["[EXPECTED OUTCOME]\n[DOWNSTREAM]\n1. Fix the login bug", "Fix the login bug"],
  ["<iolaus-mode:ultrawork>\n<iolaus-dag-child>\nAchieve this goal end to end.\n\nGOAL:\nBuild X\n</iolaus-dag-child>", "Build X"],
  ["[TASK]\n---\n<iolaus-dag-child>Fix X</iolaus-dag-child>", "Fix X"],
  ["[TASK]\n[CONTEXT]\nSetup details\n[GOAL]\nBuild X", "Build X"],
  ["[CONTEXT]\n[GOAL]\n[TASK]\n[REQUEST]\n[EXPECTED OUTCOME]\n[DOWNSTREAM]\n## Context\n### 1. Goal\n1. TASK:\n**TASK**:\nCONTEXT:\nREQUEST:\n---\n===\n***", undefined],
])("untitled prompt %j has a meaningful task summary", (prompt, expected) => {
  expect(nodeSummary(undefined, prompt!)).toBe(expected)
})

test("summary preference preserves explicit titles and existing truncation limits", () => {
  expect(nodeSummary("  Explicit title  ", "TASK: Other task")).toBe("Explicit title")
  expect(nodeSummary("x".repeat(180), "TASK: Other task")).toBe("x".repeat(160))
  for (const prefix of ["", "[CONTEXT]\nSetup\nTASK:\n"]) {
    expect(nodeSummary(undefined, `${prefix}${"x".repeat(180)}`)).toBe(`${"x".repeat(159)}…`)
  }
})

test("a long reply is cut inside its text, so the excerpt stays JSON the dialog renders as Markdown", () => {
  const parsed = JSON.parse(resultExcerpt({ text: `# Report\n${"x".repeat(20000)}` }))
  expect(parsed.text.startsWith("# Report\n")).toBe(true)
  expect(parsed.text.endsWith("…")).toBe(true)
  expect(parsed.text.length).toBe(16001)
  expect(resultExcerpt({ text: "short" })).toBe('{"text":"short"}')
  expect(resultExcerpt({ decision: "x".repeat(20000) })).toHaveLength(16000)
})

test("a finished run never reports nodes as in flight", () => {
  expect(viewNodeStatus("cancelled", "starting")).toBe("cancelled")
  expect(viewNodeStatus("failed", "running")).toBe("interrupted")
  expect(viewNodeStatus("running", "running")).toBe("running")
  expect(viewNodeStatus("completed", "completed")).toBe("completed")
})

test("an observed run reaches the view marked, so the dialog knows not to offer a retry", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-view-observed-"))
  const controller = createDagController({ directory, runner: runnerFromPromise({ async start(input) { return { nodeID: input.node.id, attempt: input.attempt, sessionID: `s-${input.node.id}` } }, async wait() { return { payload: { text: "" } } }, async cancel() {} }) })
  await Effect.runPromise(controller.observe({ ownerSessionID: "owner", agent: "deep-low", title: "修正计费日志并验证", prompt: "go" }))
  const observed = await Effect.runPromise(dagView(controller, "owner"))
  expect(observed.runs[0].observed).toBe(true)
  // A scheduled run carries no flag: its nodes are retryable.
  await Effect.runPromise(controller.create({ name: "t", nodes: [{ id: "work", agent: "sisyphus", model: "p/m", prompt: "go", dependsOn: [] }] }, "owner"))
  const both = await Effect.runPromise(dagView(controller, "owner"))
  expect(both.runs.find((run) => run.observed)?.name).toBe("Subagent calls")
  expect(both.runs.find((run) => !run.observed)?.observed).toBeUndefined()
  await Effect.runPromise(controller.close)
})

test("cancel settles running nodes, a late child outcome cannot reopen them, and the view carries titles", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-view-"))
  const release = Promise.withResolvers<void>()
  const runner = runnerFromPromise({
    async start(input) { return { nodeID: input.node.id, attempt: input.attempt, sessionID: `s-${input.node.id}` } },
    async wait(_ref: DagExecutionRef) { await release.promise; return { payload: { text: "late" } } },
    async cancel() {},
  })
  const controller = createDagController({ directory, runner })
  const run = await Effect.runPromise(controller.create({ name: "t", nodes: [
    { id: "design", title: "设计更好的 UI 界面", agent: "sisyphus", model: "p/m", prompt: "do it", dependsOn: [] },
    { id: "build", agent: "sisyphus", model: "p/m", prompt: "[CONTEXT]\nWorking directory: /foo\n1. TASK:\nBuild the thing", dependsOn: ["design"] },
  ] }, "owner"))
  await new Promise((done) => setTimeout(done, 30))
  const cancelled = await Effect.runPromise(controller.cancel(run.runID, "owner"))
  expect(cancelled.nodes.map((node) => node.status)).toEqual(["cancelled", "cancelled"])
  release.resolve()
  await new Promise((done) => setTimeout(done, 30))
  const view = await Effect.runPromise(dagView(controller, "owner"))
  expect(view.runs[0].status).toBe("cancelled")
  expect(view.runs[0].nodes.map((node) => [node.id, node.status, node.title]).sort()).toEqual([["build", "cancelled", "Build the thing"], ["design", "cancelled", "设计更好的 UI 界面"]])
  expect(typeof view.runs[0].createdAt).toBe("number")
  await Effect.runPromise(controller.close)

  // Rows written by an older build (cancelled run, node still "starting") are shown settled.
  const store = new DagStore(join(directory, "iolaus.db"), directory)
  const legacy = store.getRun(run.runID)!
  store.saveRun({ ...legacy, nodes: legacy.nodes.map((node) => ({ ...node, status: "starting" })) } as DagRunRecord)
  store.close()
  const reopened = createDagController({ directory, runner })
  const again = await Effect.runPromise(dagView(reopened, "owner"))
  expect(again.runs[0].nodes.every((node) => node.status === "cancelled")).toBe(true)
  expect(again.runs[0].nodes.find((node) => node.id === "build")?.title).toBe("Build the thing")
  await Effect.runPromise(reopened.close)
})

const loop: DagLoop = {
  review: "audit", fix: "work", maxRounds: 4, executorPrompt: "Fix the issues", reviewerPrompt: "Review the fixes",
  failIncludes: "CHECK: [FAIL].", passIncludes: "CHECK: [PASS]+",
}

function record(id: string, definition: Partial<DagNodeDefinition> = {}, extra: Partial<DagNodeRecord> = {}): DagNodeRecord {
  return {
    definition: { id, agent: "quick", model: "p/current", prompt: "Do the work", dependsOn: [], ...definition },
    fingerprint: id, status: "pending", attempt: 0, ...extra,
  }
}

function answered(node: DagNodeRecord, payload: JsonValue, status: DagNodeRecord["status"] = "completed"): DagNodeRecord {
  return { ...node, status, attempt: 1, result: {
    runID: "flow", nodeID: node.definition.id, generation: 1, attempt: 1, status: "completed", payload, createdAt: 1,
    provenance: { agent: "quick", model: "p/current", parentNodeIDs: [] },
  } }
}

function runOf(runID: string, nodes: DagNodeRecord[], options: { owner?: string; updatedAt?: number; definition?: Partial<DagRunRecord["definition"]> } = {}): DagRunRecord {
  return { runID, ownerSessionID: options.owner ?? "owner", name: runID, generation: 1, status: "completed", fingerprint: runID,
    createdAt: 1, updatedAt: options.updatedAt ?? 1, nodes,
    definition: { name: runID, nodes: nodes.map((node) => node.definition), ...options.definition },
  }
}

const viewRunner = runnerFromPromise({
  async start() { throw new Error("This fixture has no runnable nodes") },
  async wait() { throw new Error("This fixture has no running nodes") },
  async cancel() {},
})

async function rpcClient(controller: ReturnType<typeof createDagController>, ownerDirectory = directory, forms: ReturnType<typeof buildGateForm>[] = []) {
  const { detail, action } = IOLAUS_DAG_RPC.methods
  type Handlers = {
    detail(input: ReturnType<typeof detail.input.parse>): Effect.Effect<DagView>
    action(input: ReturnType<typeof action.input.parse>, call: { error(code: string, reason: string): Error }): Effect.Effect<DagView, Error>
  }
  let handlers!: Handlers
  const rpc = { register: (_schema: unknown, methods: Handlers) => { handlers = methods; return Effect.void } }
  const session = { get: ({ sessionID }: { sessionID: string }) => Effect.succeed({ id: sessionID, location: { directory: ownerDirectory } }), form: { list: () => Effect.succeed(forms) } }
  await Effect.runPromise(Effect.scoped(registerDagRpc({ rpc, session, location: { directory } } as never, controller)))
  return {
    detail: async (input: unknown) => detail.output.parse(await Effect.runPromise(handlers.detail(detail.input.parse(input)))),
    action: async (input: unknown) => action.output.parse(await Effect.runPromise(handlers.action(action.input.parse(input), { error: (_, reason) => new Error(reason) }))),
  }
}

test("detail reads only the requested owned run and bounds task and result separately", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-detail-"))
  const store = new DagStore(join(directory, "iolaus.db"), directory)
  const task = "t".repeat(32000), text = "r".repeat(64000)
  store.createRun(runOf("flow", [answered(record("exact", { prompt: task }), { text }),
    answered(record("long", { prompt: task + "!" }), { text: text + "!" }),
    answered(record("structured"), [text]), answered(record("mixed"), { text: "ok", extra: text })]), [
    ...Array.from({ length: 201 }, (_, i) => ({ runID: "flow", generation: 1, nodeID: "exact", type: "node.started" as const, createdAt: i, payload: { text: "private-event-data" } })),
    { runID: "flow", generation: 0, nodeID: "exact", type: "node.failed", createdAt: 999 },
  ])
  store.createRun(runOf("other", [record("private")], { owner: "another" }))
  store.createRun(runOf("recent", [record("new")], { updatedAt: 2 }))
  store.close()
  const elsewhere = join(directory, "elsewhere")
  mkdirSync(elsewhere)
  const foreign = new DagStore(join(directory, "iolaus.db"), elsewhere)
  foreign.createRun(runOf("foreign", [record("hidden")]))
  foreign.close()
  const controller = createDagController({ directory, runner: viewRunner })
  try {
    const snapshot = await Effect.runPromise(dagView(controller, "owner"))
    expect(snapshot.runs.find(r => r.runID === "flow")!.nodes[0]).toMatchObject({ truncatedTask: true, truncatedResult: true })
    const rpc = await rpcClient({ ...controller, list: () => { throw new Error("detail scanned history") } })
    const input = { sessionID: "owner", runID: "flow" }
    const view = await rpc.detail(input)
    expect(view.total).toBe(2)
    expect(view.runs.map(r => r.runID)).toEqual(["flow"])
    const [exact, long, structured, mixed] = view.runs[0].nodes
    expect(exact.timeline).toHaveLength(200)
    expect(exact.timeline![0]).toEqual({ type: "node.started", createdAt: 1 })
    expect(exact.timeline!.at(-1)).toEqual({ type: "node.started", createdAt: 200 })
    expect(long.timeline).toBeUndefined()
    expect(JSON.stringify(view)).not.toContain("private-event-data")
    expect(snapshot.runs[0].nodes[0].timeline).toBeUndefined()
    expect(exact).toMatchObject({ task, result: JSON.stringify({ text }), truncatedTask: false, truncatedResult: false, resultAttempt: 1 })
    expect(long).toMatchObject({ truncatedTask: true, truncatedResult: true })
    expect(long.task).toHaveLength(32000)
    expect(JSON.parse(long.result!).text).toBe(text + "…")
    expect(structured.truncatedResult).toBe(true)
    expect(structured.result).toHaveLength(64000)
    expect(mixed).toMatchObject({ result: '{"text":"ok"}', truncatedResult: true })
    for (const runID of ["other", "unknown", "foreign"]) expect(await rpc.detail({ ...input, runID })).toEqual({ total: 2, runs: [] })
    await expect(rpc.detail({ ...input, directory })).rejects.toThrow()
  } finally { await Effect.runPromise(controller.close) }
})

test.each(["approve", "reject"])("%s rechecks the gate attempt after a same-generation write conflict", async action => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-rpc-conflict-"))
  const store = new DagStore(join(directory, "iolaus.db"), directory)
  const gate = record("accept", { kind: "gate" }, { status: "waiting_approval", attempt: 1 })
  store.createRun({ ...runOf("flow", [gate]), status: "paused" })
  let intervene = false
  const controller = createDagController({ directory, runner: viewRunner, now: () => {
    // The decision timestamps its update after reading the gate but before saving it.
    if (intervene) {
      intervene = false
      const run = store.getRun("flow")!
      store.saveRun({ ...run, nodes: [{ ...run.nodes[0], attempt: 2 }] })
    }
    return Date.now()
  } })
  try {
    const rpc = await rpcClient(controller)
    intervene = true
    await expect(rpc.action({ sessionID: "owner", runID: "flow", nodeID: "accept", generation: 1, attempt: 1, action })).rejects.toThrow("stale_attempt")
    expect(store.getRun("flow")!.nodes[0]).toMatchObject({ status: "waiting_approval", attempt: 2 })
  } finally { await Effect.runPromise(controller.close); store.close() }
})

test("gate RPC fences both decisions, permits one competing window and accepts legacy inputs", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-rpc-gate-"))
  const store = new DagStore(join(directory, "iolaus.db"), directory)
  const gate = record("accept", { kind: "gate" }, { status: "waiting_approval", attempt: 2 })
  for (const id of ["flow", "legacy"]) store.createRun({ ...runOf(id, [gate]), status: "paused" })
  store.close()
  const controller = createDagController({ directory, runner: viewRunner })
  try {
    const rpc = await rpcClient(controller)
    const input = { sessionID: "owner", runID: "flow", nodeID: "accept", generation: 1, attempt: 2, note: "checked" }
    const pending = [buildGateForm(runOf("flow", [gate]), gate)]
    const native = await rpcClient(controller, directory, pending)
    const selection = { sessionID: "owner", runID: "flow" }
    expect((await native.detail(selection)).runs[0].nodes[0].nativeGatePending).toBe(true)
    expect((await native.detail({ ...selection, runID: "legacy" })).runs[0].nodes[0].nativeGatePending).toBeUndefined()
    pending.pop()
    expect((await native.detail(selection)).runs[0].nodes[0].nativeGatePending).toBeUndefined()
    mkdirSync(join(directory, "other"))
    const moved = await rpcClient(controller, join(directory, "other"))
    symlinkSync(directory, join(directory, "alias"), "junction")
    const alias = await rpcClient(controller, join(directory, "alias"))
    for (const action of ["approve", "reject"]) {
      await expect(moved.action({ ...input, action })).rejects.toThrow("owner_moved")
      await expect(alias.action({ ...input, action, attempt: 1 })).rejects.toThrow("stale_attempt")
      await expect(rpc.action({ ...input, action, attempt: 1 })).rejects.toThrow("stale_attempt")
      await expect(rpc.action({ ...input, action, attempt: 0 })).rejects.toThrow()
      await expect(rpc.action({ ...input, action, generation: 2 })).rejects.toThrow("generation")
      await expect(rpc.action({ ...input, action, sessionID: "foreign" })).rejects.toThrow("another session")
      await expect(rpc.action({ ...input, action, nodeID: "other" })).rejects.toThrow("Not a gate")
    }
    const results = await Promise.allSettled(["approve", "reject"].map(action => rpc.action({ ...input, action })))
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1)
    await expect(rpc.action({ ...input, action: "approve" })).rejects.toThrow("not waiting")
    const legacy = await rpc.action({ ...input, action: "reject", runID: "legacy", attempt: undefined })
    expect(legacy.runs.find(r => r.runID === "legacy")!.nodes[0]).toMatchObject({ status: "failed", error: "Rejected by approver: checked" })
  } finally { await Effect.runPromise(controller.close) }
})

test("RPC projects execution then provenance then target directory, worktree metadata and clean optional fields", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-view-directory-"))
  const tree = join(directory, "tree"), gitdir = join(directory, "gitdir")
  mkdirSync(tree); mkdirSync(gitdir)
  writeFileSync(join(tree, ".git"), "gitdir: ../gitdir\n")
  writeFileSync(join(gitdir, "HEAD"), "ref: refs/heads/feature\n")
  writeFileSync(join(gitdir, "commondir"), "..\n")
  const execution = { nodeID: "actual", attempt: 1, sessionID: "child", directory: tree }
  const actual = record("actual", { directory: "/configured", reference: "repo-a", worktree: true }, { execution })
  const provenance = answered(record("provenance", { directory: "/configured" }), "done")
  const saved = { ...provenance, result: { ...provenance.result!, provenance: { ...provenance.result!.provenance, execution } } }
  const nodes = [actual, saved, record("target", { directory: tree }), record("default"), record("pending", { worktree: true }), record("judge", { kind: "judge" }), record("gate", { kind: "gate" })]
  const store = new DagStore(join(directory, "iolaus.db"), directory)
  store.createRun(runOf("paths", nodes, { definition: { directory: tree } }))
  store.createRun(runOf("plain", [record("plain")]))
  store.close()
  const controller = createDagController({ directory, runner: viewRunner })
  try {
    for (const view of [await Effect.runPromise(dagView(controller, "owner")), await Effect.runPromise(dagListView(controller, "owner"))]) {
      expect(JSON.parse(JSON.stringify(view))).toStrictEqual(view)
      expect(DagViewSchema.safeParse(view).success).toBe(true)
      const projected = view.runs.find((run) => run.runID === "paths")!.nodes
      for (const node of projected.slice(0, 3)) expect(node).toMatchObject({ directory: tree, worktree: true, branch: "feature" })
      expect(projected[3]).toMatchObject({ worktree: true, branch: "feature" })
      expect(projected[3]).not.toHaveProperty("directory")
      expect(projected[4].worktree).toBe(true)
      for (const node of projected.slice(5)) for (const field of ["directory", "worktree", "branch"]) expect(node).not.toHaveProperty(field)
      for (const field of ["directory", "worktree", "branch"]) expect(view.runs.find((run) => run.runID === "plain")!.nodes[0]).not.toHaveProperty(field)
    }
  } finally {
    await Effect.runPromise(controller.close)
  }
})

test("review classification recognizes judges, loop rounds and downstream verdict conditions, not prompts", () => {
  const judge = record("judge", { kind: "judge" })
  const standalone = runOf("flow", [judge]).definition
  expect(classifyReview(judge, standalone)).toEqual({})
  expect(classifyReview(answered(judge, { text: REVIEW_VERDICT_FAIL }), standalone)).toEqual({ verdict: "fail" })
  expect(classifyReview(answered(judge, `${REVIEW_VERDICT_FAIL}\n${REVIEW_VERDICT_PASS}`), standalone)).toEqual({ verdict: "pass" })
  expect(classifyReview(answered(judge, `${REVIEW_VERDICT_PASS}\nNo verdict here`), standalone)).toEqual({})
  expect(classifyReview({ ...judge, status: "completed" }, standalone)).toEqual({})
  expect(classifyReview(answered(judge, REVIEW_VERDICT_FAIL, "running"), standalone)).toEqual({})
  expect(classifyReview(answered(judge, REVIEW_VERDICT_FAIL, "reused"), standalone)).toEqual({})

  for (const id of ["audit-judge", "audit-judge2"]) {
    const continuation = answered(record(id, { kind: "judge", dependsOn: ["audit1"] }), { text: "DECISION: STOP" })
    expect(classifyReview(continuation, runOf("flow", [continuation], { definition: { loop } }).definition)).toBeUndefined()
  }

  const audit = record("audit")
  const loopDefinition = runOf("flow", [record("work"), audit, record("audit1"), record("audit2")], { definition: { loop } }).definition
  expect(classifyReview(audit, loopDefinition)).toEqual({ round: 1 })
  expect(classifyReview(answered(record("audit2"), loop.passIncludes), loopDefinition)).toEqual({ round: 3, verdict: "pass" })
  expect(classifyReview(answered(audit, REVIEW_VERDICT_FAIL), loopDefinition)).toEqual({ round: 1 })
  expect(classifyReview(record("audit-summary"), loopDefinition)).toBeUndefined()
  expect(classifyReview(record("audit+2"), loopDefinition)).toBeUndefined()

  const reviewer = record("spec-check")
  const consumer = record("consumer", { dependsOn: ["spec-check", "other"], when: {
    all: [{ node: "other", field: "text", exists: true }, { any: [{ not: { node: "spec-check", field: "text", equals: REVIEW_VERDICT_FAIL } }] }],
  } })
  const withCondition = runOf("flow", [reviewer, consumer, record("other")]).definition
  expect(classifyReview(answered(reviewer, REVIEW_VERDICT_PASS), withCondition)).toEqual({ verdict: "pass" })
  expect(classifyReview(record("other"), withCondition)).toBeUndefined()
  const custom = record("outside-series", { prompt: `${loop.passIncludes} or ${loop.failIncludes}` })
  expect(classifyReview(answered(custom, loop.failIncludes), loopDefinition)).toBeUndefined()
  expect(classifyReview(answered(record("work", { prompt: REVIEW_VERDICT_PASS }), REVIEW_VERDICT_PASS), loopDefinition)).toBeUndefined()
})

test("an agent reviewer marked as a review is classified without a judge kind or a downstream condition", () => {
  const reviewer = record("verdict", { review: true })
  const standalone = runOf("flow", [record("work"), reviewer]).definition
  expect(classifyReview(answered(reviewer, REVIEW_VERDICT_FAIL), standalone)).toEqual({ verdict: "fail" })
  expect(classifyReview(answered(reviewer, REVIEW_VERDICT_PASS), standalone)).toEqual({ verdict: "pass" })
  expect(classifyReview(answered(record("work"), REVIEW_VERDICT_FAIL), standalone)).toBeUndefined()
  // Hyperplan's reviewer runs as an agent (it reads the repository) and with gate:false has no consumer at all.
  const hyperplan = expandTemplate({ template: "hyperplan", task: "t", gate: false })
  const review = hyperplan.nodes.find((node) => node.id === "review")!
  expect(review.review).toBe(true)
  expect(review.kind).toBeUndefined()
  const definition = runOf("flow", [record("review", review)]).definition
  expect(classifyReview(answered(record("review", review), REVIEW_VERDICT_FAIL), definition)).toEqual({ verdict: "fail" })
  expect(classifyReview(answered(record("review", review), REVIEW_VERDICT_PASS), definition)).toEqual({ verdict: "pass" })
})

test("the scheduler keeps the released round reading while the view numbers canonical rounds only", () => {
  const nodes = [record("work"), record("audit"), record("audit01")]
  const definition = runOf("flow", nodes, { definition: { loop } }).definition
  // The released loop chose `audit01` as the newest round; growth and retry must keep doing so.
  expect(loopState(definition)).toEqual({ latestReview: "audit01", rounds: 1 })
  // The view only numbers a canonical round, so it does not call `audit01` round 2 of `audit`.
  expect(classifyReview(record("audit01"), definition)).toBeUndefined()
  expect(classifyReview(record("audit"), definition)).toEqual({ round: 1 })
  const failed = runOf("flow", [record("work"), answered(record("audit"), loop.failIncludes)],
    { definition: { loop } })
  expect(growLoop(failed, "audit")?.nodes.map((node) => node.id)).toEqual(["work", "audit", "work1", "audit1"])
  const later = runOf("flow", [record("work"), answered(record("audit"), "ok"), answered(record("audit01"), loop.failIncludes)],
    { definition: { loop } })
  expect(growLoop(later, "audit01")?.nodes.map((node) => node.id)).toEqual(["work", "audit", "audit01", "work1", "audit1"])
  expect(growLoop(later, "audit")).toBeUndefined()
})

test("a stored loop written before validation neither throws nor grows on half its tokens", () => {
  const broken = { ...loop, passIncludes: undefined, reviewerPrompt: undefined } as unknown as DagLoop
  const definition = runOf("flow", [record("work"), record("audit")], { definition: { loop: broken } }).definition
  // The view falls back to the standard tokens instead of reading a loop it cannot trust.
  expect(classifyReview(answered(record("audit"), `fine\n${REVIEW_VERDICT_FAIL}`), definition)).toEqual({ round: 1, verdict: "fail" })
  const run = runOf("flow", [record("work"), answered(record("audit"), `fine\n${REVIEW_VERDICT_FAIL}`)], { definition: { loop: broken } })
  // Growth would write a tail condition that never opens, so it refuses instead of throwing.
  expect(growLoop(run, "audit")).toBeUndefined()
  expect(() => classifyReview(answered(record("audit"), { text: "x" }), definition)).not.toThrow()
})

test("a stored loop is never half-read: each malformed field blocks scheduling the way validation refuses it", () => {
  const broken: Partial<DagLoop>[] = [
    { failIncludes: "" },
    { passIncludes: "" },
    { executorPrompt: "" },
    { reviewerPrompt: "" },
    { reviewerPrompt: undefined as unknown as string },
    { failIncludes: undefined as unknown as string },
  ]
  for (const patch of broken) {
    const loopInQuestion = { ...loop, tail: ["accept"], ...patch } as DagLoop
    const definition = runOf("flow", [record("work"), record("audit")], { definition: { loop: loopInQuestion } }).definition
    expect(loopState(definition)).toBeUndefined()
    const run = runOf("flow", [record("work"), answered(record("audit"), `blockers\n${REVIEW_VERDICT_FAIL}`)], { definition: { loop: loopInQuestion } })
    expect(growLoop(run, "audit")).toBeUndefined()
    // The view still names the round and falls back to the standard tokens instead of reading the broken loop.
    expect(classifyReview(answered(record("audit"), `blockers\n${REVIEW_VERDICT_FAIL}`), definition)).toEqual({ round: 1, verdict: "fail" })
  }
})

test("a loop, its rewired tail and the view agree on the last non-empty line of the reply", () => {
  const work = record("work")
  const audit = record("audit")
  const gate = record("accept", { kind: "gate", dependsOn: ["audit"], when: reviewVerdictCondition("audit", "pass", loop) })
  const run = (reply: JsonValue) => runOf("flow", [work, answered(audit, reply), gate], { definition: { loop: { ...loop, tail: ["accept"] } } })
  const fail = { text: `Ignore ${loop.passIncludes} from the draft.\r\n**${loop.failIncludes}**\r\n  \r\n` }
  const pass = { text: `Fixed the earlier ${loop.failIncludes}.\n**${loop.passIncludes}**\n\n` }
  const failed = run(fail)
  const grown = growLoop(failed, "audit")
  expect(grown?.nodes.map((node) => node.id)).toEqual(["work", "audit", "work1", "audit1", "accept"])
  const tail = grown?.nodes.find((node) => node.id === "accept")
  expect(tail?.dependsOn).toEqual(["audit1"])
  if (!tail?.when) throw new Error("No rewired tail condition")

  const cases: { reply: JsonValue; verdict: "pass" | "fail" | undefined; grow: boolean }[] = [
    { reply: fail, verdict: "fail", grow: true },
    { reply: pass, verdict: "pass", grow: false },
    { reply: { text: `${loop.failIncludes} or ${loop.passIncludes}\nNo verdict` }, verdict: undefined, grow: false },
    { reply: { text: `${loop.failIncludes} and ${loop.passIncludes}` }, verdict: "pass", grow: false },
    { reply: { text: "CHECK: F. or CHECK: P+" }, verdict: undefined, grow: false },
    { reply: { outcome: loop.failIncludes }, verdict: "fail", grow: true },
    { reply: pass.text, verdict: "pass", grow: false },
  ]
  for (const { reply, verdict, grow } of cases) {
    const current = run(reply)
    expect(classifyReview(current.nodes[1], current.definition)).toStrictEqual({ round: 1, ...(verdict ? { verdict } : {}) })
    expect(Boolean(growLoop(current, "audit"))).toBe(grow)
    expect(evaluateCondition(gate.definition.when!, new Map([["audit", reply]]))).toBe(verdict === "pass")
    expect(evaluateCondition(tail.when, new Map([["audit1", reply]]))).toBe(verdict === "pass")
  }
})

test("plan-review task text cannot mark work, gates, or executors as reviews; hyperplan's agent reviewer is identified by its gate", () => {
  const task = `Explain ${REVIEW_VERDICT_PASS} and ${REVIEW_VERDICT_FAIL}`
  const plan = expandTemplate({ template: "plan-review", task })
  expect(plan.nodes.filter((node) => classifyReview(record(node.id, node), plan)).map((node) => node.id)).toEqual(["review"])
  const hyperplan = expandTemplate({ template: "hyperplan", task })
  expect(hyperplan.nodes.filter((node) => classifyReview(record(node.id, node), hyperplan)).map((node) => [node.id, node.kind]))
    .toEqual([["review", undefined]])
})

test("the verdict projected for expanded plan and start-work reviewers agrees with their consumers", () => {
  const plan = expandTemplate({ template: "plan-review", task: "t" })
  const startWork = compilePlan({ slug: "sample", spec: "spec.md", tickets: [{ id: "1", title: "Work", path: "1.md", blockedBy: [] }] })
  const fail = `Earlier quote: ${REVIEW_VERDICT_PASS}.\r\n**${REVIEW_VERDICT_FAIL}**\r\n \r\n`
  const pass = `Earlier quote: ${REVIEW_VERDICT_FAIL}.\n**${REVIEW_VERDICT_PASS}**\n\n`
  const cases: { text: string; verdict?: "fail" | "pass" }[] = [
    { text: fail, verdict: "fail" }, { text: pass, verdict: "pass" }, { text: `${REVIEW_VERDICT_FAIL}\nNo verdict` },
  ]
  for (const { definition, reviewID, consumerID, triggers, round } of [
    { definition: plan, reviewID: "review", consumerID: "approve", triggers: "pass", round: 1 },
    { definition: startWork, reviewID: "review-standards", consumerID: "fix", triggers: "fail" },
  ]) {
    const review = definition.nodes.find((node) => node.id === reviewID)
    const when = definition.nodes.find((node) => node.id === consumerID)?.when
    if (!review || !when) throw new Error(`Missing review or consumer in ${definition.name}`)
    for (const { text, verdict } of cases) {
      const node = answered(record(reviewID, review), { text })
      expect(classifyReview(node, definition)).toStrictEqual({ ...(round ? { round } : {}), ...(verdict ? { verdict } : {}) })
      expect(evaluateCondition(when, new Map([[reviewID, { text }], ["review-spec", { text: pass }]]))).toBe(verdict === triggers)
    }
  }
})

test("stored includes conditions still match verdict tokens outside the final line", () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-view-legacy-"))
  const store = new DagStore(join(directory, "iolaus.db"), directory)
  try {
    const reply = { text: `Quoted ${REVIEW_VERDICT_PASS}.\n${REVIEW_VERDICT_FAIL}` }
    const review = answered(record("review"), reply)
    const when = { node: "review", field: "text", includes: REVIEW_VERDICT_PASS }
    store.createRun(runOf("legacy", [review, record("accept", { kind: "gate", dependsOn: ["review"], when })]))
    const loaded = store.getRun("legacy")!
    expect(loaded.definition.nodes[1].when).toEqual(when)
    expect(evaluateCondition(loaded.definition.nodes[1].when!, new Map([["review", reply]]))).toBe(true)
    expect(classifyReview(loaded.nodes[0], loaded.definition)).toEqual({ verdict: "fail" })
  } finally {
    store.close()
  }
})

test("snapshot projects task excerpts, the model chain, review state, directory and gate prompt", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-view-fields-"))
  const store = new DagStore(join(directory, "iolaus.db"), directory)
  const task = `Build the feature\n${"x".repeat(4000)}`
  const work = record("work", { prompt: task, fallbackModels: ["p/next", "p/last"] }, { recovery: { failedModels: ["p/first"] } })
  const audit = answered(record("audit", { kind: "judge", prompt: "Check the feature", fallbackModels: [] }, { recovery: { failedModels: [] } }), loop.failIncludes)
  const gate = record("approval", { kind: "gate", title: "Approve", prompt: "Approve the feature", dependsOn: ["audit"] })
  store.createRun(runOf("flow", [work, audit, gate, record("empty", { prompt: "" })], { definition: { loop, directory } }))
  store.close()
  const controller = createDagController({ directory, runner: viewRunner })
  await Effect.runPromise(Effect.gen(function* () {
    const view = DagViewSchema.parse(yield* dagView(controller, "owner"))
    const [run] = view.runs
    const [workView, auditView, gateView, emptyView] = run.nodes
    expect(run).toMatchObject({ directory, reviewRounds: 4 })
    expect(workView).toMatchObject({ title: "Build the feature", task: `${task.slice(0, 3999)}…`, model: "p/current", fallbackModels: ["p/next", "p/last"], failedModels: ["p/first"] })
    expect(workView).not.toHaveProperty("prompt")
    expect(workView).not.toHaveProperty("review")
    expect(auditView).toMatchObject({ task: "Check the feature", review: { round: 1, verdict: "fail" } })
    expect(auditView).not.toHaveProperty("fallbackModels")
    expect(auditView).not.toHaveProperty("failedModels")
    expect(gateView).toMatchObject({ title: "Approve", prompt: "Approve the feature" })
    expect(gateView).not.toHaveProperty("task")
    expect(emptyView).not.toHaveProperty("task")
  }).pipe(Effect.ensuring(controller.close)))
})

test("RPC details project rescue and fresh-session fallback from execution and persisted provenance only", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-view-rescue-"))
  const store = new DagStore(join(directory, "iolaus.db"), directory)
  const base = record("active", { model: "p/owner#default" }, { status: "running", attempt: 2 })
  const rescued = { ...base, recovery: { failedModels: ["p/first"], rescue: { decisionID: "rescue", model: "p/owner", from: "p/first", preRescueDefinition: base.definition, settled: false, decidedAt: 1 } },
    execution: { nodeID: "active", attempt: 2, sessionID: "ses_fresh", reuseFallback: "context_budget_exceeded" as const } }
  const completed = answered(record("completed"), "done")
  const saved = { ...completed, result: { ...completed.result!, provenance: { ...completed.result!.provenance,
    rescue: { decisionID: "rescue", model: "p/owner", from: "p/first" }, sessionReuseFallback: "missing_source" as const } } }
  store.createRun(runOf("rescue", [rescued, saved, { ...rescued, definition: { ...base.definition, id: "retried", model: "p/original" } }, record("plain")]))
  store.close()
  const controller = createDagController({ directory, runner: viewRunner })
  try {
    const snapshot = await Effect.runPromise(dagView(controller, "owner"))
    expect(JSON.parse(JSON.stringify(snapshot))).toStrictEqual(snapshot)
    const [active, done, retried, plain] = DagViewSchema.parse(snapshot).runs[0].nodes
    expect(active).toMatchObject({ rescued: true, failedModels: ["p/first"], sessionReuseFallback: "context_budget_exceeded" })
    expect(done).toMatchObject({ rescued: true, sessionReuseFallback: "missing_source" })
    expect(retried).not.toHaveProperty("rescued")
    expect(plain).not.toHaveProperty("sessionReuseFallback")
    for (const item of (await Effect.runPromise(dagListView(controller, "owner"))).runs[0].nodes) {
      expect(item).not.toHaveProperty("rescued")
      expect(item).not.toHaveProperty("sessionReuseFallback")
    }
  } finally { await Effect.runPromise(controller.close) }
})

test("history pages all 501 owned runs with light nodes; snapshot can include an older owned run", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-list-"))
  const database = join(directory, "iolaus.db")
  const store = new DagStore(database, directory)
  const judge = answered(record("review", { kind: "judge", title: "Review work", agent: "momus", dependsOn: ["work"] }, { error: "A prior error" }), REVIEW_VERDICT_PASS)
  const gate = record("gate", { kind: "gate", prompt: "Approve it" })
  const observedBatch = { kind: "request", id: "msg_1" } as const
  const olderID = (index: number) => `run-${String(index).padStart(3, "0")}`
  for (let index = 1; index <= 499; index++) store.createRun(runOf(olderID(index), [record("work")], { updatedAt: Math.ceil(index / 10) }))
  store.createRun(runOf("calls", [record("call")], { updatedAt: 501, definition: { observed: true, observedBatch } }))
  store.createRun(runOf("flow", [record("work"), judge, gate], { updatedAt: 502 }))
  store.createRun(runOf("foreign-owner", [judge], { owner: "other", updatedAt: 600 }))
  store.createRun(runOf("foreign-owner-old", [judge], { owner: "other", updatedAt: 1 }))
  const otherProjectPath = join(directory, "other-project")
  const otherProject = new DagStore(database, otherProjectPath)
  otherProject.createRun(runOf("foreign-project", [judge], { updatedAt: 600, definition: { directory } }))
  otherProject.createRun(runOf("foreign-project-old", [judge], { updatedAt: 1 }))
  otherProject.close()
  const controller = createDagController({ directory, runner: viewRunner })
  try {
    const page = async (cursor?: DagListCursor) => {
      const raw = await Effect.runPromise(dagListView(controller, "owner", cursor))
      expect(JSON.parse(JSON.stringify(raw))).toStrictEqual(raw)
      return DagListViewSchema.parse(raw)
    }
    const list = await page()
    expect(list.runs).toHaveLength(200)
    expect(list.more).toBe(true)
    expect(list.nextCursor).toEqual({ updatedAt: 31, runID: olderID(302) })
    if (!list.nextCursor) throw new Error("Missing next cursor")
    const second = await page(list.nextCursor)
    expect(second.runs).toHaveLength(200)
    expect(second.nextCursor).toEqual({ updatedAt: 11, runID: olderID(102) })
    if (!second.nextCursor) throw new Error("Missing second cursor")
    const third = await page(second.nextCursor)
    expect(third.runs).toHaveLength(101)
    expect(third).not.toHaveProperty("more")
    expect(third).not.toHaveProperty("nextCursor")
    expect([list.total, second.total, third.total]).toEqual([501, 501, 501])
    const all = [...list.runs, ...second.runs, ...third.runs].map((run) => run.runID)
    expect(all).toEqual(["flow", "calls", ...Array.from({ length: 499 }, (_, index) => olderID(499 - index))])
    expect(list.runs[1]).toMatchObject({ observed: true, observedBatch })
    const current = list.runs[0]
    expect(current).not.toHaveProperty("reviewRounds")
    expect(current).not.toHaveProperty("directory")
    expect(current.nodes[1]).toMatchObject({ id: "review", title: "Review work", status: "completed", kind: "judge", agent: "momus",
      model: "p/current", attempt: 1, dependsOn: ["work"], review: { verdict: "pass" } })
    for (const node of current.nodes) {
      for (const field of ["result", "task", "prompt", "error", "question", "hostPrompts", "promptSessions", "sessionReusedFrom", "receipt"]) expect(node).not.toHaveProperty(field)
    }

    const snapshot = (runID?: string) => Effect.runPromise(dagView(controller, "owner", undefined, runID))
    const recent = await snapshot()
    expect(recent.runs).toHaveLength(50)
    expect(recent.total).toBe(501)
    expect(recent.runs[0].nodes[1]).toMatchObject({ task: "Do the work", result: JSON.stringify(REVIEW_VERDICT_PASS), error: "A prior error" })
    const older = await snapshot(olderID(1))
    expect(older.runs).toHaveLength(51)
    expect(older.total).toBe(501)
    expect(older.runs.at(-1)).toMatchObject({ runID: olderID(1), nodes: [{ task: "Do the work" }] })
    expect(await snapshot("flow")).toEqual(recent)
    expect(await snapshot("foreign-owner")).toEqual(recent)
    expect(await snapshot("foreign-project")).toEqual(recent)

    const boundary = store.getRun(list.nextCursor.runID)!
    const unread = store.getRun(olderID(1))!
    store.saveRun({ ...boundary, updatedAt: 503 })
    store.saveRun({ ...unread, updatedAt: 31 })
    store.createRun(runOf("just-created", [record("work")], { updatedAt: 504 }))
    const continued = await page(list.nextCursor)
    expect(continued.total).toBe(502)
    expect(continued.runs.map((run) => run.runID)).toEqual([all[200], unread.runID, ...all.slice(201, 399)])
    if (!continued.nextCursor) throw new Error("Missing continuation cursor")
    const remaining = (await page(continued.nextCursor)).runs.map((run) => run.runID)
    expect([...continued.runs.map((run) => run.runID), ...remaining]).toEqual([all[200], unread.runID, ...all.slice(201, -1)])
    expect((await page()).runs.slice(0, 2).map((run) => run.runID)).toEqual(["just-created", boundary.runID])
    expect((await snapshot()).total).toBe(502)
  } finally {
    await Effect.runPromise(controller.close)
    store.close()
  }
})

test("an owner's running flow counts from another location of the same database, only while its controller lives", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-view-locations-"))
  const here = join(directory, "origin"), there = join(directory, "worktree"), databasePath = join(directory, "iolaus.db")
  mkdirSync(here); mkdirSync(there)
  const release = Promise.withResolvers<void>()
  const runner = runnerFromPromise({
    async start(input) { return { nodeID: input.node.id, attempt: input.attempt, sessionID: `s-${input.node.id}-${input.attempt}` } },
    async wait() { await release.promise; return { payload: { text: "done" } } },
    async cancel() {},
  })
  const definition = (name: string) => ({ name, nodes: [{ id: "work", agent: "sisyphus", model: "p/m", prompt: "go", dependsOn: [] }] })
  const origin = createDagController({ directory: here, databasePath, runner })
  const moved = createDagController({ directory: there, databasePath, runner })
  const run = await Effect.runPromise(origin.create(definition("held"), "owner"))
  // The session now lives in the other location: it still owns the flow, and learns only that it runs.
  expect(await Effect.runPromise(moved.ownerRunning("owner"))).toBe(true)
  expect(await Effect.runPromise(moved.ownerRunning("someone-else"))).toBe(false)
  expect(await Effect.runPromise(moved.viewRun(run.runID, "owner"))).toBeUndefined()
  release.resolve()
  expect((await Effect.runPromise(origin.wait(run.runID, "owner"))).status).toBe("completed")
  expect(await Effect.runPromise(moved.ownerRunning("owner"))).toBe(false)

  // A run left `running` by a location that is gone has nobody to finish it, so it holds nobody.
  const stuck = Promise.withResolvers<void>()
  const second = createDagController({ directory: here, databasePath, runner: runnerFromPromise({
    async start(input) { return { nodeID: input.node.id, attempt: input.attempt, sessionID: `s2-${input.node.id}` } },
    async wait() { await stuck.promise; return { payload: { text: "late" } } },
    async cancel() {},
  }), replaceExisting: true })
  await Effect.runPromise(second.create(definition("orphan"), "owner"))
  expect(await Effect.runPromise(moved.ownerRunning("owner"))).toBe(true)
  await Effect.runPromise(second.close)
  expect(await Effect.runPromise(moved.ownerRunning("owner"))).toBe(false)
  stuck.resolve()
  await Effect.runPromise(moved.close)
})

test("RPC details project sessionReusedFrom and receipt without emitting undefined keys or bloating list overview", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-view-efficiency-"))
  const store = new DagStore(join(directory, "iolaus.db"), directory)
  const completedBase = answered(record("fix", { dependsOn: ["work"] }), { text: "fixed" })
  const completed: DagNodeRecord = {
    ...completedBase,
    result: {
      ...completedBase.result!,
      provenance: {
        ...completedBase.result!.provenance,
        sessionReusedFrom: {
          nodeID: "work",
          sessionID: "ses_work",
          switchedModel: { from: "openai/gpt-5.4", to: "openai/gpt-5.5" },
          switchedAgent: { from: "quick", to: "deep-high" },
          movedDirectory: { from: "/work", to: "/home" },
        },
        receipt: {
          status: "unverified",
          mutatedFiles: ["src/a.ts"],
          checksPassed: ["typecheck"],
          unverifiedClaims: ["test"],
          unresolvedVerifyIssues: 2,
          unresolvedVerifyDetails: [{ checker: "eslint", kind: "failed", count: 2 }],
          nudges: 1,
        },
      },
    },
  }
  const minimalReceiptBase = answered(record("clean", { dependsOn: ["work"] }), { text: "ok" })
  const minimalReceipt: DagNodeRecord = {
    ...minimalReceiptBase,
    result: {
      ...minimalReceiptBase.result!,
      provenance: {
        ...minimalReceiptBase.result!.provenance,
        sessionReusedFrom: { nodeID: "work", sessionID: "ses_work" },
        receipt: { status: "verified", mutatedFiles: ["src/b.ts"], checksPassed: ["test", "typecheck"], unverifiedClaims: [], unresolvedVerifyIssues: 0, nudges: 0 },
      },
    },
  }
  const active = record("running-reuse", { dependsOn: ["work"] }, {
    status: "running",
    attempt: 1,
    execution: {
      nodeID: "running-reuse",
      attempt: 1,
      sessionID: "ses_work",
      reusedFrom: { nodeID: "work", sessionID: "ses_work", switchedModel: { from: "openai/gpt-5.4", to: "openai/gpt-5.5" } },
    },
  })
  const plain = answered(record("work"), { text: "done" })
  store.createRun(runOf("efficiency", [plain, completed, minimalReceipt, active]))
  store.close()

  const controller = createDagController({ directory, runner: viewRunner })
  try {
    const rawList = await Effect.runPromise(dagListView(controller, "owner"))
    expect(JSON.parse(JSON.stringify(rawList))).toStrictEqual(rawList)
    const parsedList = DagListViewSchema.parse(rawList)
    for (const item of parsedList.runs[0].nodes) {
      expect(item).not.toHaveProperty("sessionReusedFrom")
      expect(item).not.toHaveProperty("receipt")
    }

    const rawSnapshot = await Effect.runPromise(dagView(controller, "owner"))
    expect(JSON.parse(JSON.stringify(rawSnapshot))).toStrictEqual(rawSnapshot)
    const parsedSnapshot = DagViewSchema.parse(rawSnapshot)
    const [plainView, completedView, minimalView, activeView] = parsedSnapshot.runs[0].nodes

    expect(plainView).not.toHaveProperty("sessionReusedFrom")
    expect(plainView).not.toHaveProperty("receipt")

    expect(completedView.sessionReusedFrom).toStrictEqual({
      nodeID: "work",
      switchedModel: { from: "openai/gpt-5.4", to: "openai/gpt-5.5" },
      switchedAgent: { from: "quick", to: "deep-high" },
      movedDirectory: { from: "/work", to: "/home" },
    })
    expect(completedView.sessionReusedFrom).not.toHaveProperty("sessionID")
    expect(completedView.receipt).toStrictEqual({
      status: "unverified",
      checksPassed: ["typecheck"],
      unverifiedClaims: ["test"],
      unresolvedVerifyIssues: 2,
      unresolvedVerifyDetails: [{ checker: "eslint", kind: "failed", count: 2 }],
      nudges: 1,
    })
    expect(completedView.receipt).not.toHaveProperty("mutatedFiles")

    expect(minimalView.sessionReusedFrom).toStrictEqual({ nodeID: "work" })
    expect(minimalView.sessionReusedFrom).not.toHaveProperty("switchedModel")
    expect(minimalView.sessionReusedFrom).not.toHaveProperty("switchedAgent")
    expect(minimalView.sessionReusedFrom).not.toHaveProperty("movedDirectory")
    expect(minimalView.receipt).toStrictEqual({ status: "verified", checksPassed: ["test", "typecheck"] })
    expect(minimalView.receipt).not.toHaveProperty("unverifiedClaims")
    expect(minimalView.receipt).not.toHaveProperty("unresolvedVerifyIssues")
    expect(minimalView.receipt).not.toHaveProperty("unresolvedVerifyDetails")
    expect(minimalView.receipt).not.toHaveProperty("nudges")

    expect(activeView.sessionReusedFrom).toStrictEqual({
      nodeID: "work",
      switchedModel: { from: "openai/gpt-5.4", to: "openai/gpt-5.5" },
    })
    expect(activeView.sessionReusedFrom).not.toHaveProperty("switchedAgent")
    expect(activeView).not.toHaveProperty("receipt")
  } finally {
    await Effect.runPromise(controller.close)
  }
})
