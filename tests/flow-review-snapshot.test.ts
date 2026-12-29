import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { compileFlowInput } from "../src/dag/compile"
import { createDagController, type DagControllerOptions } from "../src/dag/controller"
import { promiseController } from "../src/dag/promise"
import { ReceiptStore } from "../src/dag/receipts"
import { runnerFromPromise, type DagRunnerPromise } from "../src/dag/runner"
import { expandTemplate } from "../src/dag/templates"
import { createFlowTools, summarizeFlow } from "../src/dag/tool"
import { captureSnapshot, type ReviewSnapshot } from "../src/review/snapshot"
import { applyPlanningNotice } from "../src/roles/guard"
import { compilePlan } from "../src/roles/startwork"

const cleanup: (() => void)[] = []
afterEach(() => { while (cleanup.length) cleanup.pop()!() })

const pass = { text: "Checked the implementation.\nVERDICT: PASS", evidence: 7 }
const snapshot = (root: string, content = "first"): ReviewSnapshot => ({ root, head: "a".repeat(40), complete: true, files: { "src/main.ts": content, "same.ts": "unchanged" } })
const goal = () => expandTemplate({ template: "goal-review", task: "update docs", review: "agent", gate: false })

function fixture() {
  const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "flow-review-")))
  const directory = join(sandbox, "home"), worktree = join(sandbox, "linked")
  mkdirSync(directory); mkdirSync(worktree)
  const databasePath = join(sandbox, "state.db")
  const receipts = new ReceiptStore(databasePath)
  cleanup.push(() => { receipts.close(); rmSync(sandbox, { recursive: true, force: true }) })
  const starts: string[] = []
  function open(reviewSnapshot: DagControllerOptions["reviewSnapshot"], overrides: Partial<DagRunnerPromise> = {}) {
    const effect = createDagController({ directory, databasePath, reviewSnapshot, receiptStore: receipts, defaultModel: () => "test/one",
      runner: runnerFromPromise({
        async start({ node, attempt, continueFrom }) {
          starts.push(node.id)
          return { nodeID: node.id, attempt, directory: node.worktree ? worktree : directory, sessionID: continueFrom?.sessionID ?? `s-${node.id}` }
        },
        async wait({ nodeID }) { return { payload: nodeID.startsWith("review") ? pass : "done" } },
        async cancel() {}, ...overrides,
      }) })
    const controller = promiseController(effect)
    cleanup.push(controller.close)
    return { controller, effect }
  }
  return { directory, worktree, receipts, starts, open }
}

test("Flow start snapshots bound worktree receipts before admission; a stale PASS blocks the gate without a fix, retry or new agent", async () => {
  const { open, directory, worktree, receipts, starts } = fixture()
  const reads: unknown[] = []
  const changed = join(worktree, "src/main.ts")
  let content = "first"
  const { controller, effect } = open((owner, agent, dir, paths) => Effect.sync(() => {
    reads.push([owner, agent, dir, paths, content])
    return dir === worktree ? snapshot(dir, content) : { root: dir, files: {}, complete: false, reason: "unavailable" }
  }), {
    async admit({ nodeID, sessionID }) {
      if (nodeID === "work") receipts.record({ sessionID, kind: "mutation", messageID: "m", callID: "c", category: "patch", ok: true,
        summary: JSON.stringify([changed, "../../outside.ts"]) })
      if (nodeID === "review") content = "second"
    },
  })
  const tools = createFlowTools(effect)
  const call = async (name: string, input: object) => Effect.runPromise(tools.find(tool => tool.name === name)!.execute(input, { sessionID: "owner" } as never))
  const started = await call("start", { name: "delivery", stages: [{ id: "work", agent: "quick", prompt: "update docs", worktree: true }],
    review: { maxAttempts: 3 }, gate: true })
  const { runID } = started.output as { runID: string }
  const result = await controller.wait(runID, "owner")
  expect(reads).toEqual(["first", "second"].flatMap(version => [["owner", "s-review", directory, [], version], ["owner", "s-review", worktree, [changed], version]]))
  expect(starts).toEqual(["work", "review"])
  expect(result.nodes.map(n => n.status)).toEqual(["completed", "failed", "blocked"])
  expect(result.nodes[1].result).toBeUndefined()
  const summary = JSON.parse(String((await call("flow_inspect", { run_id: runID })).content))
  expect(summary.nodes[1].verdict).toBeUndefined()
  expect(summary.nodes[1].error).toMatch(/stale_review:.*Recheck.*delta/)
  expect(summary.nodes[1].error).toContain(changed)
  expect(summary.nodes[1].error).not.toContain("same.ts")
  const { events } = await controller.snapshot(runID, "owner")
  expect(events.find(e => e.type === "node.failed")?.payload).toMatchObject({ reviewSnapshot: { status: "stale", changed: [changed] } })
  expect(events.some(e => e.type === "loop.grown" || e.type === "node.waiting")).toBe(false)
})

test.each(["current", "non-git", "denied", "provider error"])("%s: keep the verdict, expose the actual coverage in provenance", async mode => {
  const { open } = fixture()
  let reads = 0
  const { controller } = open((_owner, _agent, dir, paths) => {
    reads++
    if (mode === "non-git") return Effect.promise(() => captureSnapshot(dir, paths))
    if (mode === "provider error") throw new Error("private")
    if (mode === "denied") return Effect.succeed({ root: dir, files: {}, complete: false, reason: "unavailable" })
    return Effect.succeed(snapshot(dir))
  })
  const run = await controller.create(goal(), "owner")
  const result = await controller.wait(run.runID, "owner")
  expect(result.status).toBe("completed")
  expect(reads).toBe(2)
  const review = await controller.node(run.runID, "owner", "review")
  expect(review.result?.payload).toEqual(pass)
  expect(review.recovery?.reviewBaseline).toBeUndefined()
  const check = review.result?.provenance.reviewSnapshot
  expect(summarizeFlow(result).nodes[1].reviewSnapshot).toBe(check?.status)
  expect(check?.status).toBe(mode === "current" ? "current" : "unknown")
  if (mode !== "current") expect(check?.reason).toBeTruthy()
  expect(JSON.stringify(check)).not.toContain("private")
})

test("a lost baseline cannot route a PASS to approval", async () => {
  const { open } = fixture()
  const { controller } = open((_owner, _reviewer, root, _paths, reviewed) => Effect.succeed(reviewed
    ? { root, files: {}, complete: false, reason: "path_unavailable" } : snapshot(root)))
  const spec = compileFlowInput({ name: "lost coverage", stages: [{ id: "work", agent: "quick", prompt: "edit" }], review: true, gate: true })
  const { runID } = await controller.create(spec, "owner")
  const done = await controller.wait(runID, "owner")
  expect(done.nodes.map(n => n.status)).toEqual(["completed", "failed", "blocked"])
  expect(done.nodes[1].error).toContain('"lostCoverage":true')
})

test("a missing worktree directory is not proof that the base checkout covers the reviewed work", async () => {
  const { open } = fixture()
  const { controller } = open((_owner, _agent, dir) => Effect.succeed(snapshot(dir)), {
    async start({ node, attempt }) { return { nodeID: node.id, attempt, sessionID: `s-${node.id}` } },
  })
  const spec = compileFlowInput({ name: "missing worktree", stages: [{ id: "work", agent: "quick", prompt: "edit", worktree: true }], review: true })
  const { runID } = await controller.create(spec, "owner")
  const done = await controller.wait(runID, "owner")
  expect(done.nodes[1].result?.provenance.reviewSnapshot).toMatchObject({ status: "unknown", reason: "missing_worktree" })
})

test("a corrected PASS is checked after formatting, and an explicit retry takes a fresh baseline", async () => {
  const { open, starts } = fixture()
  let head = "a".repeat(40)
  const { controller } = open((_owner, _agent, root) => Effect.succeed({ ...snapshot(root), head }), {
    async wait({ nodeID }) { return { payload: nodeID === "review" ? "Checked.\n**PASS**" : "done" } },
    async correctVerdict() { head = "b".repeat(40); return "VERDICT: PASS" },
  })
  const { runID } = await controller.create(goal(), "owner")
  expect((await controller.wait(runID, "owner")).nodes[1].error).toContain("head_changed")
  await controller.retry(runID, "owner", "review")
  const done = await controller.wait(runID, "owner")
  expect(done.nodes[1].result?.provenance.reviewSnapshot?.status).toBe("current")
  expect(starts).toEqual(["work", "review", "review"])
})

test.each([true, false])("recovery never resends or fabricates a baseline (recorded: %s)", async recorded => {
  const { open, starts } = fixture()
  const waiting = Promise.withResolvers<void>()
  const { controller } = open(recorded ? (_owner, _agent, dir) => Effect.succeed(snapshot(dir)) : undefined, {
    async wait({ nodeID }) {
      if (nodeID !== "review") return { payload: "done" }
      waiting.resolve()
      return new Promise<never>(() => {})
    },
  })
  const { runID } = await controller.create(goal(), "owner")
  await waiting.promise
  cleanup.pop()!()
  const next = open((_owner, _agent, dir) => Effect.succeed(snapshot(dir, "after")), { async reattach() { return { payload: pass } } })
  const done = await next.controller.wait(runID, "owner")
  if (recorded) expect(done.nodes[1].error).toContain("stale_review")
  else expect(done.nodes[1].result?.provenance.reviewSnapshot).toMatchObject({ status: "unknown", reason: "missing_baseline" })
  expect(starts).toEqual(["work", "review"])
})

test("same-session model continuation cannot erase drift since the original review prompt", async () => {
  const { open } = fixture()
  let version = "first"
  const { controller } = open((_owner, _agent, dir) => Effect.succeed(snapshot(dir, version)), {
    continues: true,
    async wait({ nodeID, attempt }) {
      if (nodeID !== "review") return { payload: "done" }
      if (attempt === 1) { version = "second"; return { payload: "" } }
      return { payload: pass }
    },
  })
  const { runID } = await controller.create(goal(), "owner")
  const review = (await controller.wait(runID, "owner")).nodes[1]
  expect(review.attempt).toBe(2)
  expect(review.error).toContain("src/main.ts")
})

test("stale PASS fails review, not the delivery of a steering supplement", async () => {
  const { open } = fixture()
  const ready = Promise.withResolvers<void>(), old = Promise.withResolvers<{ payload: string }>()
  let version = "first"
  const { controller } = open((_owner, _agent, dir) => Effect.succeed(snapshot(dir, version)), {
    async admit() {}, async verify() {},
    async steer(_, request) { version = "second"; return { messageID: request.messageID } },
    async wait({ nodeID }, requests) {
      if (nodeID !== "review") return { payload: "done" }
      if (requests?.length) return { payload: pass }
      ready.resolve(); return old.promise
    },
  })
  const { runID } = await controller.create(goal(), "owner")
  await ready.promise
  await controller.steer(runID, "owner", "review", "Check the changed dependency", "r1")
  old.resolve({ payload: "obsolete" })
  expect((await controller.wait(runID, "owner")).nodes[1].error).toContain("stale_review")
  expect((await controller.snapshot(runID, "owner")).steering?.[0].state).toBe("delivered")
  await expect(controller.retry(runID, "owner", "review")).rejects.toThrow("steered")
})

test("a real FAIL retains the original report and grows the ordinary fix and review round", async () => {
  const { open, starts } = fixture()
  let content = "first"
  const fail = "Incorrect result.\nVERDICT: FAIL"
  const { controller } = open((_owner, _agent, dir) => Effect.succeed(snapshot(dir, content)), {
    async wait({ nodeID }) {
      if (nodeID === "review") { content = "second"; return { payload: fail } }
      return { payload: nodeID === "review1" ? pass : "done" }
    },
  })
  const { runID } = await controller.create(goal(), "owner")
  const done = await controller.wait(runID, "owner")
  expect(done.status).toBe("completed")
  expect(done.nodes[1].result?.payload).toBe(fail)
  expect(done.nodes.at(-1)?.result?.provenance.reviewSnapshot?.status).toBe("current")
  expect(starts).toEqual(["work", "review", "work1", "review1"])
})

test("both generated start-work axes are protected, including the unflagged Standards reviewer", async () => {
  const { open, starts } = fixture()
  let content = "first"
  const { controller } = open((_owner, _agent, dir) => Effect.succeed(snapshot(dir, content)), {
    async admit({ nodeID }) { if (nodeID === "review-standards") content = "second" },
  })
  const { runID } = await controller.create(compilePlan({ slug: "demo", spec: "work/plans/demo/spec.md", tickets: [
    { id: "01", path: "work/plans/demo/tickets/01-test.md", title: "Test", blockedBy: [] },
  ] }), "owner")
  const result = await controller.wait(runID, "owner")
  expect(starts).toEqual(["t01", "review-standards", "review-spec"])
  expect(result.nodes[1].error).toContain("stale_review")
  expect(result.nodes[2].result?.provenance.reviewSnapshot?.status).toBe("current")
  expect(result.nodes.slice(-2).map(n => n.status)).toEqual(["blocked", "blocked"])
})

test("no snapshot work for light, skipped, judge, planning, non-Momus, unmarked or observed reviews", async () => {
  const { open, starts } = fixture()
  let reads = 0
  const { controller, effect } = open((_owner, _agent, dir) => { reads++; return Effect.succeed(snapshot(dir)) })
  const input = { task: "update docs", gate: false }
  for (const spec of [
    expandTemplate({ ...input, template: "ultrawork" }),
    expandTemplate({ ...input, template: "goal-review", review: false }),
    expandTemplate({ ...input, template: "goal-review", review: "judge" }),
    expandTemplate({ ...input, template: "plan-review", review: "agent" }),
    expandTemplate({ ...input, template: "goal-review", review: "agent", reviewer: "oracle" }),
    applyPlanningNotice(compileFlowInput({ name: "planner", stages: [{ id: "work", agent: "quick", prompt: "draft" }], review: true })),
    compileFlowInput({ name: "raw", nodes: [{ id: "review", review: true, agent: "momus", prompt: "Review intent: implementation" }] }),
  ]) {
    const { runID } = await controller.create(spec, "owner")
    expect((await controller.wait(runID, "owner")).status).toBe("completed")
  }
  const observed = await Effect.runPromise(effect.observe({ ownerSessionID: "owner", agent: "momus", title: "review", prompt: goal().nodes[1].prompt }))
  await Effect.runPromise(effect.observed(observed.runID, observed.nodeID, { status: "completed", text: pass.text }))
  expect(starts.slice(0, 2)).toEqual(["work", "work"])
  expect(reads).toBe(0)
})
