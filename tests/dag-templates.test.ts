import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { applyDefaultModels, createDagController as createEffectController } from "../src/dag/controller"
import { promiseController } from "../src/dag/promise"
import { composePrompt, runnerFromPromise, type DagRunnerPromise } from "../src/dag/runner"
import { DagValidationError, validateDefinition } from "../src/dag/graph"
import { DAG_TEMPLATE_NAMES, expandTemplate, REVIEW_VERDICT_FAIL, REVIEW_VERDICT_PASS } from "../src/dag/templates"
import { evaluateCondition } from "../src/dag/condition"
import { reviewVerdictCondition, STRICT_REVIEW_CONTRACT } from "../src/dag/verdict"
import { compileFlowInput } from "../src/dag/compile"
import { compilePlan } from "../src/roles/startwork"
import { DELTA_REVIEW, PLAN_REVIEW, SPEC_REVIEW, SUPPLIED_REVIEW } from "../src/prompts/agents/specialists/momus-intent"
import { growLoop, isLoopJudgeID, loopExhausted, loopJudgeDecision, LOOP_JUDGE_CONTINUE, LOOP_JUDGE_STOP, MAX_LOOP_ROUNDS, shrinkLoop } from "../src/dag/loop"
import { createFlowTools, FLOW_TEMPLATE_TOOL } from "../src/dag/tool"
import { DagStore } from "../src/dag/store"
import { graphFingerprint, nodeFingerprint } from "../src/dag/fingerprint"
import { Effect } from "effect"
import type { DagDefinition, JsonValue } from "../src/dag/types"
import { inheritPlanning } from "../src/roles/guard"

let directory: string | undefined

test("templates preserve routing defaults through expansion and planning inheritance", () => {
  for (const template of DAG_TEMPLATE_NAMES) {
    expect(expandTemplate({ template, task: "work", reference: "repo-a", directory: "/repo-a" })).toMatchObject({ reference: "repo-a", directory: "/repo-a" })
    for (const key of ["reference", "directory"]) for (const value of ["", " ", 1, null]) expect(() => expandTemplate({ template, task: "work", [key]: value })).toThrow(`template ${key}`)
  }
  const args: Record<string, unknown> = { template: "hyperplan", task: "plan", reference: "repo-a", directory: "/repo-a" }
  expect(inheritPlanning(FLOW_TEMPLATE_TOOL, args)).toBe(true)
  expect(expandTemplate(args)).toMatchObject({ reference: "repo-a", directory: "/repo-a" })
})

type ControllerOptions = Omit<Parameters<typeof createEffectController>[0], "runner"> & { readonly runner: DagRunnerPromise }
function createDagController(options: ControllerOptions) {
  return promiseController(createEffectController({ ...options, databasePath: options.databasePath ?? join(options.directory, "iolaus.db"), runner: runnerFromPromise(options.runner) }))
}
afterEach(() => { if (directory) rmSync(directory, { recursive: true, force: true }); directory = undefined })

function lanes(agent: string): string | undefined {
  return ({ "prometheus": "anthropic/claude-fable-5-1", "momus": "openai/gpt-6-astra", "sisyphus": "anthropic/claude-opus-5-5", "hephaestus": "openai/gpt-6-sol" } as Record<string, string>)[agent]
}

/** Replies per node id; a reviewer's reply list is consumed in order across attempts. */
function scriptedRunner(replies: Record<string, string[]>): DagRunnerPromise & { readonly started: string[]; readonly prompts: Map<string, string> } {
  const started: string[] = []
  const prompts = new Map<string, string>()
  return {
    started, prompts,
    async start(input) { started.push(input.node.id); prompts.set(input.node.id, composePrompt(input)); return { nodeID: input.node.id, attempt: input.attempt, sessionID: `s-${input.node.id}-${input.attempt}` } },
    async wait(ref) { const text = replies[ref.nodeID]?.shift() ?? `${ref.nodeID} done`; return { payload: { text } } },
    async cancel() {},
  }
}

test("plan-review template expands to a valid definition and rejects bad input", () => {
  const def = expandTemplate({ template: "plan-review", task: "Add rate limiting to the API" })
  validateDefinition(applyDefaultModels(def, lanes))
  // One review up front; a FAIL appends the next plan/review pair at run time.
  expect(def.nodes.map((n) => n.id)).toEqual(["plan", "review", "approve", "execute"])
  expect(def.loop).toMatchObject({ review: "review", fix: "plan", maxRounds: 3, tail: ["approve", "execute"] })
  expect(def.nodes.find((n) => n.id === "plan")?.agent).toBe("prometheus")
  expect(def.nodes.find((n) => n.id === "review")?.agent).toBe("momus")
  expect(def.nodes.find((n) => n.id === "approve")?.kind).toBe("gate")
  expect(def.nodes.find((n) => n.id === "execute")?.dependsOn).toEqual(["approve"])
  const noGate = expandTemplate({ template: "plan-review", task: "x", gate: false, reviewer: "metis", executor: "hephaestus" })
  validateDefinition(applyDefaultModels(noGate, (a) => lanes(a) ?? "openai/gpt-5.5"))
  expect(noGate.nodes.map((n) => n.id)).not.toContain("approve")
  expect(noGate.nodes.find((n) => n.id === "execute")?.when).toBeDefined()
  const goal = expandTemplate({ template: "goal-review", task: "Make the tests green" })
  validateDefinition(applyDefaultModels(goal, lanes))
  expect(goal.nodes.map((n) => n.id)).toEqual(["work", "review", "accept"])
  expect(goal.loop).toMatchObject({ review: "review", fix: "work", maxRounds: 3, tail: ["accept"] })
  expect(goal.nodes.find((n) => n.id === "work")?.agent).toBe("hephaestus")
  expect(() => expandTemplate({ template: "nope", task: "x" })).toThrow(/Unknown DAG template/)
  expect(() => expandTemplate({ template: "plan-review" })).toThrow(/task/)
  expect(() => expandTemplate({ template: "plan-review", task: "x", maxAttempts: 0 })).toThrow(/maxAttempts/)
  expect(() => expandTemplate({ template: "plan-review", task: "x", gate: "yes" })).toThrow(/gate/)
})

test("routing is fail-closed: a lane without a model is rejected as model_unavailable at create", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-tpl-"))
  const effectController = createEffectController({ directory, runner: runnerFromPromise(scriptedRunner({})), defaultModel: (agent) => agent === "sisyphus" ? "openai/gpt-5.5" : undefined })
  const controller = promiseController(effectController)
  const def: DagDefinition = { name: "t", nodes: [
    { id: "a", agent: "sisyphus", prompt: "a", dependsOn: [] },
    { id: "b", agent: "iolaus-unconfigured", prompt: "b", dependsOn: ["a"] },
    { id: "c", agent: "iolaus-other", model: "openai/gpt-5.5", prompt: "c", dependsOn: [] },
  ] }
  await expect(controller.create(def, "owner")).rejects.toThrow(/model_unavailable: no configured model for b \(iolaus-unconfigured\)/)
  expect(await controller.list("owner")).toEqual([])
  const tool = createFlowTools(effectController).find((tool) => tool.name === "template")!
  expect(tool.options?.permission).toBe("iolaus_flow")
  const call = (input: unknown) => Effect.runPromise(tool.execute(input as never, { sessionID: "owner" } as never))
  const result = await call({ template: "plan-review", task: "x" })
  expect(result.output).toMatchObject({ ok: false, error: expect.stringMatching(/model_unavailable.*plan \(prometheus\)/) })
  const expanded = await call({ template: "goal-review", task: "ship it", dryRun: true })
  expect((expanded.output as { definition: DagDefinition }).definition.nodes.map((node) => node.id)).toEqual(["work", "review", "accept"])
  controller.close()
})

test("all templates' verdict conditions test only the review's final non-empty line", () => {
  for (const template of DAG_TEMPLATE_NAMES) {
    const definition = expandTemplate({ template, task: "t", review: true })
    const gate = definition.nodes.find((node) => node.kind === "gate")
    if (!gate?.when) throw new Error(`No gate condition in ${template}`)
    const passes = (text: string) => evaluateCondition(gate.when!, new Map([["review", { text }]]))
    expect(passes(`The draft said ${REVIEW_VERDICT_PASS}.\n**${REVIEW_VERDICT_FAIL}**\n\n`)).toBe(false)
    expect(passes(`The draft said ${REVIEW_VERDICT_FAIL}.\n**${REVIEW_VERDICT_PASS}**\r\n \r\n`)).toBe(true)
    expect(passes(`${REVIEW_VERDICT_PASS}\nNo verdict`)).toBe(false)
  }
})

test("plan-review run: reviewer fails once, the graph grows a revision and a fresh review, gate approves, executor runs", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-tpl-"))
  const runner = scriptedRunner({
    plan: ["PLAN v1"], review: [`Step 2 is unverifiable.\n${REVIEW_VERDICT_FAIL}\n\n`],
    plan1: ["PLAN v2"], review1: [`Addressed the earlier blocker.\n${REVIEW_VERDICT_PASS}\r\n \r\n`], execute: ["shipped"],
  })
  const controller = createDagController({ directory, runner, defaultModel: lanes })
  const run = await controller.create(expandTemplate({ template: "plan-review", task: "Add rate limiting" }), "owner")
  // wait() resolves only on terminal runs; a paused run is observed through snapshot.
  let paused = (await controller.snapshot(run.runID, "owner")).run
  for (let i = 0; i < 50 && paused.status !== "paused"; i++) { await new Promise((r) => setTimeout(r, 20)); paused = (await controller.snapshot(run.runID, "owner")).run }
  expect(paused.status).toBe("paused")
  const status = (r: typeof paused) => Object.fromEntries(r.nodes.map((n) => [n.definition.id, n.status]))
  expect(status(paused)).toEqual({ plan: "completed", review: "completed", plan1: "completed", review1: "completed", approve: "waiting_approval", execute: "pending" })
  expect(paused.definition.nodes.map((n) => n.id)).toEqual(["plan", "review", "plan1", "review1", "approve", "execute"])
  expect(paused.definition.nodes.find((n) => n.id === "approve")?.dependsOn).toEqual(["review1"])
  expect(runner.prompts.get("plan1")).toContain("PLAN v1")
  expect(runner.prompts.get("plan1")).toContain("Step 2 is unverifiable")
  // The fresh review sees the revision and the blockers the previous review cited.
  expect(runner.prompts.get("review1")).toContain("PLAN v2")
  expect(runner.prompts.get("review1")).toContain("Step 2 is unverifiable")
  await controller.approve(run.runID, "owner", "approve", "go")
  const finished = await controller.wait(run.runID, "owner")
  expect(finished.status).toBe("completed")
  expect(runner.started).toEqual(["plan", "review", "plan1", "review1", "execute"])
  expect(runner.prompts.get("execute")).toContain("PLAN v2")
  expect(finished.nodes.find((n) => n.definition.id === "plan")?.result?.provenance.model).toBe("anthropic/claude-fable-5-1")
  controller.close()
})

test("plan-review run: a passing first review grows nothing", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-tpl-"))
  const runner = scriptedRunner({ review: [`Addressed the earlier ${REVIEW_VERDICT_FAIL}.\n${REVIEW_VERDICT_PASS}`] })
  const controller = createDagController({ directory, runner, defaultModel: lanes })
  const run = await controller.create(expandTemplate({ template: "plan-review", task: "t", gate: false }), "owner")
  const finished = await controller.wait(run.runID, "owner")
  expect(finished.status).toBe("completed")
  expect(Object.fromEntries(finished.nodes.map((n) => [n.definition.id, n.status]))).toEqual({ plan: "completed", review: "completed", execute: "completed" })
  expect(runner.started).toEqual(["plan", "review", "execute"])
  controller.close()
})

test("goal-review run: failing every round up to iterations leaves the run without an accepted result", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-tpl-"))
  const runner = scriptedRunner({ review: [`Nope.\n${REVIEW_VERDICT_FAIL}`], review1: [`Still no; a ${REVIEW_VERDICT_PASS} would be wrong.\n${REVIEW_VERDICT_FAIL}`] })
  const controller = createDagController({ directory, runner, defaultModel: lanes })
  const run = await controller.create(expandTemplate({ template: "goal-review", task: "t", iterations: 2 }), "owner")
  const finished = await controller.wait(run.runID, "owner")
  expect(finished.status).toBe("failed")
  expect(loopExhausted(finished)).toEqual({ nodeID: "review1", rounds: 2, maxRounds: 2, stopReason: "max_rounds" })
  const events = (await controller.snapshot(run.runID, "owner")).events
  expect(events.slice(-2)).toMatchObject([
    { type: "loop.exhausted", nodeID: "review1", payload: { rounds: 2, maxRounds: 2, message: "Review loop reached its 2-round limit without passing" } },
    { type: "run.failed", nodeID: "review1", payload: { reason: "loop_exhausted", rounds: 2, maxRounds: 2 } },
  ])
  expect(events.filter((event) => event.type === "run.failed")).toHaveLength(1)
  expect(events.some((event) => event.type === "run.completed")).toBe(false)
  expect(Object.fromEntries(finished.nodes.map((n) => [n.definition.id, n.status]))).toEqual({ work: "completed", review: "completed", work1: "completed", review1: "completed", accept: "skipped" })
  expect(runner.started).toEqual(["work", "review", "work1", "review1"])
  controller.close()
})

test("ultrawork template is a dynamic loop: the graph grows one fix/review pair per FAIL and stops at PASS or maxRounds", async () => {
  const def = expandTemplate({ template: "ultrawork", tier: "heavy", task: "Make it work", iterations: 3 })
  validateDefinition(applyDefaultModels(def, (a) => lanes(a) ?? "openai/gpt-5.5"))
  expect(def.nodes.map((n) => n.id)).toEqual(["work", "review", "accept"])
  expect(def.nodes.find((n) => n.id === "review")?.kind).toBe("judge")
  expect(def.loop).toMatchObject({ review: "review", fix: "work", maxRounds: 3, tail: ["accept"] })
  expect(def.nodes.find((n) => n.id === "work")?.prompt.startsWith("<iolaus-mode:ultrawork>\n")).toBe(true)
  expect(() => expandTemplate({ template: "ultrawork", tier: "heavy", task: "x", iterations: 0 })).toThrow(/iterations/)

  // Two FAILs then a PASS: graph grows to work, review, work1, review1, work2, review2, accept; the gate waits on review2.
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-tpl-"))
  const runner = scriptedRunner({ review: [`No.\n${REVIEW_VERDICT_FAIL}`], review1: [`Still no.\n${REVIEW_VERDICT_FAIL}`], "review-judge": [LOOP_JUDGE_CONTINUE], review2: [`Yes.\n${REVIEW_VERDICT_PASS}`] })
  const controller = createDagController({ directory, runner, defaultModel: lanes })
  const run = await controller.create(expandTemplate({ template: "ultrawork", tier: "heavy", task: "t", iterations: 3 }), "owner")
  let snap = (await controller.snapshot(run.runID, "owner")).run
  for (let i = 0; i < 100 && snap.status !== "paused"; i++) { await new Promise((r) => setTimeout(r, 20)); snap = (await controller.snapshot(run.runID, "owner")).run }
  expect(snap.status).toBe("paused")
  expect(snap.definition.nodes.map((n) => n.id)).toEqual(["work", "review", "work1", "review1", "review-judge", "work2", "review2", "accept"])
  expect(snap.definition.nodes.find((n) => n.id === "accept")?.dependsOn).toEqual(["review2"])
  expect(runner.started).toEqual(["work", "review", "work1", "review1", "review-judge", "work2", "review2"])
  expect(runner.prompts.get("work2")).toContain("Round 3")
  expect(runner.prompts.get("work2")).toContain("Still no.")
  expect(runner.prompts.get("review1")).toContain("Round 2")
  const grown = (await controller.snapshot(run.runID, "owner")).events.filter((e) => e.type === "loop.grown")
  expect(grown.map((e) => e.nodeID)).toEqual(["review", "review1", "review-judge"])
  expect(grown.map((e) => e.payload)).toEqual([{ round: 2 }, { phase: "judge", judgeNodeID: "review-judge", round: 2, nextRound: 3 }, { round: 3 }])
  expect(snap.generation).toBe(4)
  await controller.approve(run.runID, "owner", "accept")
  expect((await controller.wait(run.runID, "owner")).status).toBe("completed")

  // First review passes: nothing grows, gate waits on the original review.
  const early = scriptedRunner({ review: [`Fine.\n${REVIEW_VERDICT_PASS}`] })
  const second = createDagController({ directory: mkdtempSync(join(tmpdir(), "iolaus-dag-tpl-")), runner: early, defaultModel: lanes })
  const run2 = await second.create(expandTemplate({ template: "ultrawork", tier: "heavy", task: "t", iterations: 3, gate: false }), "owner")
  const done = await second.wait(run2.runID, "owner")
  expect(done.definition.nodes.map((n) => n.id)).toEqual(["work", "review"])
  expect(early.started).toEqual(["work", "review"])

  // maxRounds reached with FAIL: run fails without opening its gate, no further growth.
  const stubborn = scriptedRunner({ review: [`No.\n${REVIEW_VERDICT_FAIL}`], review1: [`No.\n${REVIEW_VERDICT_FAIL}`] })
  const third = createDagController({ directory: mkdtempSync(join(tmpdir(), "iolaus-dag-tpl-")), runner: stubborn, defaultModel: lanes })
  const run3 = await third.create(expandTemplate({ template: "ultrawork", tier: "heavy", task: "t", iterations: 2 }), "owner")
  const exhausted = await third.wait(run3.runID, "owner")
  expect(exhausted.status).toBe("failed")
  expect(stubborn.started).toEqual(["work", "review", "work1", "review1"])
  expect(Object.fromEntries(exhausted.nodes.map((n) => [n.definition.id, n.status])).accept).toBe("skipped")
  controller.close(); second.close(); third.close()
})

test("judge nodes run one generate.text call with no session; agent nodes still open sessions", async () => {
  const { createOpenCodeDagRunner } = await import("../src/dag/runner")
  const calls: string[] = []
  const ctx = {
    location: { directory: "/p" },
    experimental: { generate: { text: (input: { prompt: string; model?: unknown }) => { calls.push(`generate:${input.prompt.slice(0, 10)}:${input.model ? "model" : "nomodel"}`); return Effect.succeed({ text: `judged\n${REVIEW_VERDICT_PASS}` }) } } },
    session: {
      create: () => { calls.push("session.create"); return Effect.succeed({ id: "ses_child" }) },
      prompt: () => Effect.succeed(undefined), wait: () => Effect.succeed(undefined), list: () => Effect.succeed({ data: [], cursor: {} }),
      get: () => Effect.succeed({ outcome: "completed" }), context: () => Effect.succeed([{ type: "assistant", content: [{ type: "text", text: "child done" }] }]), interrupt: () => Effect.succeed(undefined),
    },
  }
  const runner = createOpenCodeDagRunner(ctx as never)
  const judge = { id: "j", kind: "judge" as const, agent: "momus", model: "openai/gpt-5.5", prompt: "Judge this", dependsOn: [] }
  const ref = await Effect.runPromise(runner.start({ node: judge, prompt: "Judge this please", attempt: 1 }))
  expect(ref.sessionID.startsWith("judge:")).toBe(true)
  const result = await Effect.runPromise(runner.wait(ref))
  expect(result.payload).toEqual({ text: `judged\n${REVIEW_VERDICT_PASS}` })
  const agentRef = await Effect.runPromise(runner.start({ node: { id: "a", agent: "sisyphus", model: "openai/gpt-5.5", prompt: "do", dependsOn: [] }, prompt: "do", attempt: 1 }))
  expect(agentRef.sessionID).toBe("ses_child")
  expect((await Effect.runPromise(runner.wait(agentRef))).payload).toEqual({ text: "child done" })
  expect(calls).toEqual(["generate:Judge this:model", "session.create"])
})

test("hyperplan template fans members through analyse, attack, defend, then distill, plan, review", async () => {
  const def = expandTemplate({ template: "hyperplan", task: "Design the cache", members: ["ultrabrain", "artistry"] })
  const all = (a: string) => lanes(a) ?? "openai/gpt-5.5"
  validateDefinition(applyDefaultModels(def, all))
  expect(def.maxParallel).toBe(2)
  expect(def.nodes.map((n) => n.id)).toEqual(["analyze-ultrabrain", "analyze-artistry", "attack-ultrabrain", "attack-artistry", "defend-ultrabrain", "defend-artistry", "distill", "plan", "review", "approve"])
  expect(def.nodes.find((n) => n.id === "attack-artistry")?.dependsOn).toEqual(["analyze-ultrabrain", "analyze-artistry"])
  expect(def.nodes.find((n) => n.id === "distill")?.agent).toBe("metis")
  expect(def.nodes.find((n) => n.id === "plan")?.agent).toBe("prometheus")
  expect(expandTemplate({ template: "hyperplan", task: "x" }).nodes.filter((n) => n.id.startsWith("analyze-")).map((n) => n.agent)).toEqual(["unspecified-low", "unspecified-high", "ultrabrain", "artistry"])
  expect(() => expandTemplate({ template: "hyperplan", task: "x", members: ["iolaus-a"] })).toThrow(/members/)
  expect(() => expandTemplate({ template: "hyperplan", task: "x", members: ["iolaus-a", "iolaus-a"] })).toThrow(/members/)
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-tpl-"))
  const runner = scriptedRunner({ review: [`Solid.\n${REVIEW_VERDICT_PASS}`] })
  const controller = createDagController({ directory, runner, defaultModel: all })
  const run = await controller.create(expandTemplate({ template: "hyperplan", task: "t", members: ["ultrabrain", "artistry"], gate: false }), "owner")
  const finished = await controller.wait(run.runID, "owner")
  expect(finished.status).toBe("completed")
  expect(runner.started.slice(0, 2).sort()).toEqual(["analyze-artistry", "analyze-ultrabrain"])
  expect(runner.started.slice(-3)).toEqual(["distill", "plan", "review"])
  const attack = runner.prompts.get("attack-artistry")!
  expect(attack).toContain("analyze-ultrabrain done")
  expect(attack).toContain("analyze-artistry done")
  expect(runner.prompts.get("review")).toContain("distill done")
  controller.close()
})

test("a node skipped after a retry does not keep the result of its earlier run", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-tpl-"))
  const runner = scriptedRunner({ decide: ["GO", "STOP"] })
  const controller = createDagController({ directory, runner, defaultModel: lanes })
  const run = await controller.create({ name: "t", nodes: [
    { id: "decide", agent: "sisyphus", prompt: "decide", dependsOn: [] },
    { id: "act", agent: "sisyphus", prompt: "act", dependsOn: ["decide"], when: { node: "decide", field: "text", includes: "GO" } },
  ] }, "owner")
  expect((await controller.wait(run.runID, "owner")).nodes[1]?.result?.payload).toEqual({ text: "act done" })
  await controller.retry(run.runID, "owner", "decide")
  const again = await controller.wait(run.runID, "owner")
  expect(again.nodes.map((n) => [n.definition.id, n.status, n.result?.payload])).toEqual([["decide", "completed", { text: "STOP" }], ["act", "skipped", undefined]])
  expect(runner.started).toEqual(["decide", "act", "decide"])
  controller.close()
})

test("retrying the work of a grown loop drops the rounds its old review asked for", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-tpl-"))
  const runner = scriptedRunner({ review: [`Nope.\n${REVIEW_VERDICT_FAIL}`, `Fine now.\n${REVIEW_VERDICT_PASS}`], review1: [`Good.\n${REVIEW_VERDICT_PASS}`] })
  const controller = createDagController({ directory, runner, defaultModel: lanes })
  const run = await controller.create(expandTemplate({ template: "goal-review", task: "t" }), "owner")
  const paused = async () => {
    let record = (await controller.snapshot(run.runID, "owner")).run
    for (let i = 0; i < 50 && record.status !== "paused"; i++) { await new Promise((r) => setTimeout(r, 20)); record = (await controller.snapshot(run.runID, "owner")).run }
    return record
  }
  expect((await paused()).definition.nodes.map((n) => n.id)).toEqual(["work", "review", "work1", "review1", "accept"])
  await controller.approve(run.runID, "owner", "accept")
  expect((await controller.wait(run.runID, "owner")).status).toBe("completed")

  await controller.retry(run.runID, "owner", "work")
  const again = await paused()
  // The first review passes this time, so nothing asks for a fix round and the gate follows that review again.
  expect(runner.started).toEqual(["work", "review", "work1", "review1", "work", "review"])
  expect(again.definition.nodes.map((n) => n.id)).toEqual(["work", "review", "accept"])
  expect(again.nodes.map((n) => [n.definition.id, n.status])).toEqual([["work", "completed"], ["review", "completed"], ["accept", "waiting_approval"]])
  const accept = again.definition.nodes.find((n) => n.id === "accept")
  expect([accept?.dependsOn, accept?.when]).toEqual([["review"], reviewVerdictCondition("review", "pass")])
  controller.close()
})

test("a loop whose review is its last node grows its fix round instead of completing on FAIL", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-tpl-"))
  const runner = scriptedRunner({ work: ["w"], review: [`No.\n${REVIEW_VERDICT_FAIL}`], review1: [`Yes.\n${REVIEW_VERDICT_PASS}`] })
  const controller = createDagController({ directory, runner, defaultModel: lanes })
  const run = await controller.create(expandTemplate({ template: "ultrawork", tier: "heavy", task: "t", gate: false, iterations: 3 }), "owner")
  const done = await controller.wait(run.runID, "owner")
  const events = (await controller.snapshot(run.runID, "owner")).events.map((event) => event.type)
  expect(done.status).toBe("completed")
  expect(done.definition.nodes.map((node) => node.id)).toEqual(["work", "review", "work1", "review1"])
  expect(done.generation).toBe(2)
  expect(runner.started).toEqual(["work", "review", "work1", "review1"])
  // The run stays open while its round grows: one terminal event, and only after the growth.
  expect(events.filter((type) => type === "run.completed")).toHaveLength(1)
  expect(events.indexOf("loop.grown")).toBeLessThan(events.indexOf("run.completed"))
  controller.close()
})

test("a gate:false loop that keeps failing stops at maxRounds and fails", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-tpl-"))
  const runner = scriptedRunner({ review: [`No.\n${REVIEW_VERDICT_FAIL}`], review1: [`Still no.\n${REVIEW_VERDICT_FAIL}`] })
  const controller = createDagController({ directory, runner, defaultModel: lanes })
  const run = await controller.create(expandTemplate({ template: "ultrawork", tier: "heavy", task: "t", gate: false, iterations: 2 }), "owner")
  const done = await controller.wait(run.runID, "owner")
  expect(done.status).toBe("failed")
  expect((await controller.snapshot(run.runID, "owner")).events.slice(-2).map((event) => event.type)).toEqual(["loop.exhausted", "run.failed"])
  expect(done.definition.nodes.map((node) => node.id)).toEqual(["work", "review", "work1", "review1"])
  expect(runner.started).toEqual(["work", "review", "work1", "review1"])
  controller.close()
})

test("a loop that cannot grow is refused, and only agent or judge nodes can be marked as a review", () => {
  const def = expandTemplate({ template: "ultrawork", tier: "heavy", task: "t" })
  const loop = def.loop
  if (!loop) throw new Error("ultrawork must carry a loop")
  expect(() => validateDefinition({ ...def, loop: { ...loop, passIncludes: "" } })).toThrow(/passIncludes/)
  expect(() => validateDefinition({ ...def, loop: { ...loop, failIncludes: undefined as unknown as string } })).toThrow(/failIncludes/)
  expect(() => validateDefinition({ ...def, loop: { ...loop, executorPrompt: "" } })).toThrow(/executorPrompt/)
  expect(() => validateDefinition({ ...def, loop: { ...loop, reviewerPrompt: "" } })).toThrow(/reviewerPrompt/)
  const flagged = { ...def, nodes: def.nodes.map((node) => node.id === "review" ? { ...node, review: "yes" as unknown as true } : node) }
  expect(() => validateDefinition(flagged)).toThrow(/marked as a review/)
  expect(expandTemplate({ template: "hyperplan", task: "x" }).nodes.find((node) => node.id === "review")?.review).toBe(true)
})

test("a stored review01 round does not strand the run once its grown review passes", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-tpl-"))
  const runner = scriptedRunner({ work: ["w"], review: [`No.\n${REVIEW_VERDICT_FAIL}`], review01: [`No.\n${REVIEW_VERDICT_FAIL}`], review1: [`Yes.\n${REVIEW_VERDICT_PASS}`] })
  const controller = createDagController({ directory, runner, defaultModel: lanes })
  const definition: DagDefinition = { name: "stored rounds", nodes: [
    { id: "work", agent: "sisyphus", prompt: "w", dependsOn: [] },
    { id: "review", agent: "momus", prompt: "r", dependsOn: ["work"] },
    { id: "review01", agent: "momus", prompt: "r", dependsOn: ["work"] },
  ], loop: { review: "review", fix: "work", executorPrompt: "round {round}", reviewerPrompt: "review {round}", failIncludes: REVIEW_VERDICT_FAIL, passIncludes: REVIEW_VERDICT_PASS, maxRounds: 3 } }
  const run = await controller.create(definition, "owner")
  let state = (await controller.snapshot(run.runID, "owner")).run
  for (let i = 0; i < 200 && state.status !== "completed" && state.status !== "failed"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    state = (await controller.snapshot(run.runID, "owner")).run
  }
  expect(state.status).toBe("completed")
  expect(state.definition.nodes.map((node) => node.id)).toEqual(["work", "review", "review01", "work1", "review1"])
  expect(runner.started).toEqual(["work", "review", "review01", "work1", "review1"])
  controller.close()
})

test("a refused growth fails the run instead of leaving it running", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-tpl-"))
  const runner = scriptedRunner({ review: [`No.\n${REVIEW_VERDICT_FAIL}`] })
  const controller = createDagController({ directory, runner, defaultModel: lanes,
    admit: (_owner, definition) => definition.nodes.some((node) => node.id === "work1")
      ? Effect.fail(new DagValidationError("admission denied"))
      : Effect.void })
  const run = await controller.create(expandTemplate({ template: "ultrawork", tier: "heavy", task: "t", gate: false, iterations: 3 }), "owner")
  let state = (await controller.snapshot(run.runID, "owner")).run
  for (let i = 0; i < 200 && state.status !== "completed" && state.status !== "failed"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    state = (await controller.snapshot(run.runID, "owner")).run
  }
  const events = (await controller.snapshot(run.runID, "owner")).events.map((event) => event.type)
  expect(state.status).toBe("failed")
  expect(events).toContain("run.failed")
  expect(state.definition.nodes.map((node) => node.id)).toEqual(["work", "review"])
  controller.close()
})

const settledRun = async (controller: ReturnType<typeof createDagController>, runID: string, until: readonly string[] = ["completed", "failed"]) => {
  let state = (await controller.snapshot(runID, "owner")).run
  for (let i = 0; i < 300 && !until.includes(state.status); i++) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    state = (await controller.snapshot(runID, "owner")).run
  }
  return state
}
const storedLoop = { review: "review", fix: "work", executorPrompt: "round {round}", reviewerPrompt: "review {round}", failIncludes: REVIEW_VERDICT_FAIL, passIncludes: REVIEW_VERDICT_PASS, maxRounds: 3 }

test("raw loops interpolate every authored placeholder without adding a built-in contract", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-raw-"))
  const runner = scriptedRunner({ review: [REVIEW_VERDICT_FAIL], review1: [REVIEW_VERDICT_PASS] })
  const controller = createDagController({ directory, runner, defaultModel: lanes })
  try {
    const run = await controller.create(compileFlowInput({ name: "raw", nodes: [
      { id: "work", agent: "sisyphus", prompt: "work" }, { id: "review", agent: "momus", prompt: "review", after: "work" },
    ], loop: { ...storedLoop, reviewerPrompt: "review {round} of {round}" } }), "owner")
    expect((await settledRun(controller, run.runID)).status).toBe("completed")
    expect(runner.prompts.get("review1")?.startsWith("review 2 of 2")).toBe(true)
  } finally { controller.close() }
})

test("built-in reviewers start with the verdict contract and identify the review subject", () => {
  for (const template of DAG_TEMPLATE_NAMES) for (const reviewKind of ["agent", "judge"]) {
    const def = expandTemplate({ template, task: "check .iolaus/plans/example/spec.md", reviewKind })
    const plan = template === "plan-review" || template === "hyperplan"
    for (const prompt of [def.nodes.find((n) => n.id === "review")!.prompt, ...(def.loop ? [def.loop.reviewerPrompt] : [])]) {
      expect(prompt.startsWith(`${STRICT_REVIEW_CONTRACT}\nReview intent: ${plan ? "plan" : "implementation"}`)).toBe(true)
      expect(prompt).toContain(plan ? PLAN_REVIEW : SPEC_REVIEW)
      expect(prompt.includes(SUPPLIED_REVIEW)).toBe(reviewKind === "judge")
      if (plan || reviewKind === "judge") expect(prompt).not.toContain("run relevant checks")
    }
  }
  const plan = { slug: "demo", spec: "work/plans/demo/spec.md", tickets: ["01", "02"].map((id) => ({ id, title: id, path: `work/plans/demo/tickets/${id}-demo.md`, blockedBy: [] })) }
  for (const light of [true, false]) {
    const reviews = compilePlan(plan, undefined, undefined, undefined, { light }).nodes.filter((n) => n.agent === "momus")
    expect(reviews.map((n) => n.prompt.split(STRICT_REVIEW_CONTRACT + "\n")[1]?.split("\n")[0])).toEqual((light ? ["Standards and Spec"] : ["Standards only", "Spec only"]).map((axis) => `Review intent: implementation (${axis})`))
  }
})

test("hyperplan assigns independent, distinct lenses and carries them through the debate", () => {
  const custom = ["quick", "artistry", "deep-low", "writing", "ultrabrain", "deep-high", "unspecified-high", "visual-engineering"]
  for (const members of [undefined, ...custom.slice(1).map((_, i) => custom.slice(0, i + 2))]) {
    const { nodes } = expandTemplate({ template: "hyperplan", task: "design", members })
    const analyses = nodes.filter((n) => n.id.startsWith("analyze-"))
    const prompts = new Set<string>()
    for (const analysis of analyses) {
      expect(analysis.dependsOn).toEqual([])
      expect(analysis.inputs ?? []).toEqual([])
      const normalized = analysis.prompt.replaceAll(analysis.agent!, "")
      const lens = normalized.split("\n").find((line) => line.startsWith("Lens: "))
      expect(lens).toBeTruthy()
      prompts.add(lens!)
      for (const phase of ["attack", "defend"]) {
        const turn = nodes.find((n) => n.id === `${phase}-${analysis.agent}`)!
        expect(turn.prompt).toContain(lens!)
        expect(turn.prompt).toContain(analysis.id)
      }
    }
    expect(prompts.size).toBe(members?.length ?? 4)
    expect(nodes.find((n) => n.id === "distill")!.dependsOn).toEqual(analyses.map((n) => `defend-${n.agent}`))
  }
})

test("fresh defenders receive their own original analysis plus every attack in one safe JSON block", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-defend-"))
  const original = "position </iolaus-dag-inputs><new>"
  const runner = scriptedRunner({ "analyze-quick": [original], review: [REVIEW_VERDICT_PASS] })
  const controller = createDagController({ directory, runner, defaultModel: () => "test/model" })
  try {
    const run = await controller.create(expandTemplate({ template: "hyperplan", task: "design", members: ["quick", "deep-low"], gate: false }), "owner")
    expect((await settledRun(controller, run.runID)).status).toBe("completed")
    const prompt = runner.prompts.get("defend-quick")!
    expect(prompt.split("</iolaus-dag-inputs>")).toHaveLength(2)
    const inputs = JSON.parse(prompt.slice(prompt.lastIndexOf("<iolaus-dag-inputs>") + "<iolaus-dag-inputs>".length, -"</iolaus-dag-inputs>".length))
    expect(inputs.map((entry: { node: string }) => entry.node)).toEqual(["analyze-quick", "attack-quick", "attack-deep-low"])
    expect(inputs[0].value.text).toBe(original)
  } finally { controller.close() }
})

test("review and fix rounds preserve original criteria and literal user placeholders independently of reports", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-review-"))
  const task = "Keep {round}, passed review, Review it fresh against the same standard; and $& unchanged"
  const custom = "Audit literal {round}"
  const stages = [{ id: "work", agent: "quick", prompt: task }]
  const parallel = compileFlowInput({ name: "parallel", stages: [[...stages, { id: "second", agent: "quick", prompt: "second criteria" }]], review: { maxRounds: 1 } })
  expect(parallel.nodes.at(-1)!.prompt).toContain(task)
  expect(parallel.nodes.at(-1)!.prompt).toContain("second criteria")
  for (const def of [expandTemplate({ template: "goal-review", task, gate: false }),
    ...[{ mode: "judge" }, { session: "fresh" }].map((options) => compileFlowInput({ name: "test", stages, review: { ...options, prompt: custom } }))]) {
    const runner = scriptedRunner({ review: [REVIEW_VERDICT_FAIL], review1: [REVIEW_VERDICT_PASS] })
    const controller = createDagController({ directory, runner, defaultModel: () => "test/model" })
    try {
      const run = await controller.create(def, "owner")
      expect((await settledRun(controller, run.runID)).status).toBe("completed")
      for (const id of ["review", "review1", "work1"]) {
        const prompt = runner.prompts.get(id)!
        expect(prompt).toContain(task)
        if (id !== "review") expect(prompt).toContain("Round 2:")
        if (id === "work1") continue
        expect(prompt.includes(DELTA_REVIEW)).toBe(id === "review1")
        if (def.nodes.find((n) => n.id === "review")!.kind === "judge") expect(prompt).not.toMatch(/git diff|Previous review HEAD|run relevant checks/)
        expect(prompt.startsWith(STRICT_REVIEW_CONTRACT)).toBe(true)
        if (def.name === "test") expect(prompt).toContain(custom)
        expect(prompt).toContain(id === "review" ? "work done" : "work1 done")
      }
    } finally { controller.close() }
  }
})

test("continuation decisions use only the last nonempty line and STOP wins", () => {
  for (const payload of [LOOP_JUDGE_CONTINUE, { text: `${LOOP_JUDGE_STOP}\n${LOOP_JUDGE_CONTINUE}\r\n \r\n` }, { text: `Earlier\u2028${LOOP_JUDGE_CONTINUE}\u2029 ` }])
    expect(loopJudgeDecision(payload)).toBe("continue")
  for (const text of [LOOP_JUDGE_STOP, `${LOOP_JUDGE_CONTINUE} ${LOOP_JUDGE_STOP}`, `${LOOP_JUDGE_CONTINUE}\n${LOOP_JUDGE_STOP}`])
    expect(loopJudgeDecision({ text })).toBe("stop")
  const undecided: (JsonValue | undefined)[] = [undefined, null, {}, { text: "" }, { text: `${LOOP_JUDGE_CONTINUE}\nUndecided` }, { text: "DECISION: MAYBE" }]
  for (const payload of undecided)
    expect(loopJudgeDecision(payload)).toBeUndefined()
  for (const id of ["review-judge", "review-judge1", "review-judge2", "review-judge12"]) expect(isLoopJudgeID(id, storedLoop)).toBe(true)
  for (const id of ["review", "review1", "work2", "review-judge0", "review-judge01", "review-judge+2", "review-judge2.0", "review-judge1e+21"])
    expect(isLoopJudgeID(id, storedLoop)).toBe(false)
})

test("round two grows a lightweight continuation judge, preserves its lane and holds the gate", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-loop-judge-"))
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const runner = scriptedRunner({ review: [REVIEW_VERDICT_FAIL], review1: [REVIEW_VERDICT_FAIL], "review-judge": [LOOP_JUDGE_CONTINUE], review2: [REVIEW_VERDICT_PASS] })
  const controller = createDagController({ directory, defaultModel: lanes, runner: { ...runner, async wait(ref) {
    if (ref.nodeID === "review-judge") { entered.resolve(); await release.promise }
    return runner.wait(ref)
  } } })
  const base = expandTemplate({ template: "goal-review", task: "t", reviewKind: "agent" })
  const run = await controller.create({ ...base, nodes: base.nodes.map((node) => node.id === "review"
    ? { ...node, model: "test/reviewer", fallbackModels: ["test/fallback"], maxAttempts: 2 }
    : node.id === "accept" ? { ...node, inputs: [{ node: "work" }, { node: "review" }] } : node) }, "owner")
  try {
    await entered.promise
    const held = (await controller.snapshot(run.runID, "owner")).run
    const judge = held.definition.nodes.find((node) => node.id === "review-judge")!
    expect(judge).toMatchObject({ kind: "judge", agent: "momus", model: "test/reviewer", fallbackModels: ["test/fallback"], maxAttempts: 2, dependsOn: ["review1"], inputs: [{ node: "work" }, { node: "review" }, { node: "work1" }, { node: "review1" }] })
    expect(judge.review).toBeUndefined()
    expect(held.nodes.find((node) => node.definition.id === "accept")).toMatchObject({ status: "pending", definition: { dependsOn: ["review1", "review-judge"], when: reviewVerdictCondition("review1", "pass") } })
    expect(growLoop(held, "review1")).toBeUndefined()
    const occupied = { ...held, definition: { ...held.definition, nodes: held.definition.nodes.map((node) => node.id === judge.id ? { ...node, dependsOn: ["review"], inputs: [{ node: "review" }] } : node) } }
    const collision = growLoop(occupied, "review1")!
    expect(collision.nodes.find((node) => node.id === "review-judge2")?.dependsOn).toEqual(["review1"])
    validateDefinition(collision)
    const unrelated = { ...occupied, definition: { ...occupied.definition, nodes: [...occupied.definition.nodes, { ...judge, id: "review99", dependsOn: [], inputs: [] }] } }
    const history = growLoop(unrelated, "review1")!
    expect(history.nodes.find((node) => node.id === "review-judge2")?.inputs).toEqual([{ node: "work" }, { node: "review" }, { node: "work1" }, { node: "review1" }])
    validateDefinition(history)
    release.resolve()
    const paused = await settledRun(controller, run.runID, ["paused", "failed"])
    expect(paused.status).toBe("paused")
    expect(paused.definition.nodes.find((node) => node.id === "work2")).toMatchObject({ dependsOn: ["review-judge"], inputs: [{ node: "work1" }, { node: "review1" }, { node: "review-judge" }] })
    expect(paused.definition.nodes.find((node) => node.id === "review2")).toMatchObject({ dependsOn: ["work2"], inputs: [{ node: "work2" }, { node: "review1" }] })
    expect(paused.definition.nodes.find((node) => node.id === "accept")?.dependsOn).toEqual(["review2"])
    expect(paused.definition.nodes.find((node) => node.id === "accept")?.inputs).toEqual([{ node: "work2" }, { node: "review2" }])
    expect(runner.prompts.get("work2")).toContain(LOOP_JUDGE_CONTINUE)
    await controller.approve(run.runID, "owner", "accept")
    expect((await controller.wait(run.runID, "owner")).status).toBe("completed")
  } finally { release.resolve(); controller.close() }
})

for (const gate of [true, false]) {
  test.each([LOOP_JUDGE_STOP, "No decision", "DECISION: CONTINUE or DECISION: STOP", `${LOOP_JUDGE_CONTINUE}\nUndecided`])(`continuation judge fails closed (%s), gated=${gate}`, async (decision) => {
    directory = mkdtempSync(join(tmpdir(), "iolaus-loop-stop-"))
    const runner = scriptedRunner({ review: [REVIEW_VERDICT_FAIL], review1: [REVIEW_VERDICT_FAIL], "review-judge": [decision] })
    const controller = createDagController({ directory, runner, defaultModel: lanes })
    try {
      const run = await controller.create(expandTemplate({ template: "goal-review", task: "t", gate }), "owner")
      const done = await controller.wait(run.runID, "owner")
      expect(done.status).toBe("failed")
      expect(runner.started).toEqual(["work", "review", "work1", "review1", "review-judge"])
      if (gate) expect(done.nodes.find((node) => node.definition.id === "accept")?.status).toBe("skipped")
      expect(loopExhausted(done)).toEqual({ nodeID: "review1", rounds: 2, maxRounds: 3, stopReason: "judge_stopped", judgeNodeID: "review-judge" })
      const events = (await controller.snapshot(run.runID, "owner")).events
      expect(events.slice(-2)).toMatchObject([
        { type: "loop.exhausted", nodeID: "review-judge", payload: { stopReason: "judge_stopped", reviewNodeID: "review1", judgeNodeID: "review-judge", rounds: 2, maxRounds: 3 } },
        { type: "run.failed", nodeID: "review-judge", payload: { reason: "loop_exhausted", stopReason: "judge_stopped" } },
      ])
      await expect(controller.retry(run.runID, "owner")).rejects.toThrow("Nothing to retry: continuation judge (review-judge) stopped the review loop after round 2 of 3; rethink the approach or retry a specific node")
      await controller.amend(run.runID, "owner", done.definition)
      const amended = await settledRun(controller, run.runID)
      expect(amended.status).toBe("failed")
      expect(loopExhausted(amended)?.stopReason).toBe("judge_stopped")
      expect(runner.started).toHaveLength(5)
    } finally { controller.close() }
  })

  test(`round three FAIL hard stops without a second judge or fourth round, gated=${gate}`, async () => {
    directory = mkdtempSync(join(tmpdir(), "iolaus-loop-final-"))
    const runner = scriptedRunner({ review: [REVIEW_VERDICT_FAIL], review1: [REVIEW_VERDICT_FAIL], "review-judge": [LOOP_JUDGE_CONTINUE], review2: [REVIEW_VERDICT_FAIL] })
    const controller = createDagController({ directory, runner, defaultModel: lanes })
    try {
      const run = await controller.create(expandTemplate({ template: "goal-review", task: "t", gate }), "owner")
      const done = await controller.wait(run.runID, "owner")
      expect(done.status).toBe("failed")
      expect(runner.started).toEqual(["work", "review", "work1", "review1", "review-judge", "work2", "review2"])
      expect(loopExhausted(done)).toEqual({ nodeID: "review2", rounds: 3, maxRounds: 3, stopReason: "max_rounds" })
      const events = (await controller.snapshot(run.runID, "owner")).events
      expect(events.slice(-2)).toMatchObject([
        { type: "loop.exhausted", nodeID: "review2", payload: { stopReason: "max_rounds", reviewNodeID: "review2", rounds: 3, maxRounds: 3 } },
        { type: "run.failed", nodeID: "review2", payload: { reason: "loop_exhausted", stopReason: "max_rounds" } },
      ])
      for (const nodeID of ["work", "review", "work1", "review1", "review-judge"]) {
        const rerun = new Set([nodeID])
        for (const node of done.definition.nodes) if (node.dependsOn.some((id) => rerun.has(id))) rerun.add(node.id)
        const shrunk = shrinkLoop(done.definition, rerun)!
        validateDefinition(shrunk)
        const latest = nodeID === "work" || nodeID === "review" ? "review" : "review1"
        expect(shrunk.nodes.map((node) => node.id)).toEqual([
          "work", "review", ...(latest === "review1" ? ["work1", "review1"] : []), ...(nodeID === "review-judge" ? ["review-judge"] : []), ...(gate ? ["accept"] : []),
        ])
        if (gate) expect(shrunk.nodes.find((node) => node.id === "accept")).toMatchObject({ dependsOn: [latest, ...(nodeID === "review-judge" ? ["review-judge"] : [])], when: reviewVerdictCondition(latest, "pass") })
      }
    } finally { controller.close() }
  })
}

for (const decision of [LOOP_JUDGE_STOP, LOOP_JUDGE_CONTINUE]) {
  test.each(["work", "review", "work1", "review1", "review-judge"])(`explicit retry %s after ${decision} and exhaustion reruns to completion`, async (nodeID) => {
    directory = mkdtempSync(join(tmpdir(), "iolaus-loop-judge-retry-"))
    const runner = scriptedRunner({ review: [REVIEW_VERDICT_FAIL, REVIEW_VERDICT_PASS], review1: [REVIEW_VERDICT_FAIL, REVIEW_VERDICT_PASS], "review-judge": [decision, LOOP_JUDGE_CONTINUE], review2: [...(decision === LOOP_JUDGE_CONTINUE ? [REVIEW_VERDICT_FAIL] : []), REVIEW_VERDICT_PASS] })
    const controller = createDagController({ directory, runner, defaultModel: lanes })
    try {
      const run = await controller.create(expandTemplate({ template: "goal-review", task: "t" }), "owner")
      expect((await controller.wait(run.runID, "owner")).status).toBe("failed")
      await controller.retry(run.runID, "owner", nodeID)
      const paused = await settledRun(controller, run.runID, ["paused", "failed"])
      expect(paused.status).toBe("paused")
      const latest = nodeID === "review-judge" ? "review2" : nodeID === "work" || nodeID === "review" ? "review" : "review1"
      expect(paused.definition.nodes.find((node) => node.id === "accept")).toMatchObject({ dependsOn: [latest], when: reviewVerdictCondition(latest, "pass") })
      expect(paused.definition.nodes.some((node) => node.id === "review-judge")).toBe(nodeID === "review-judge")
      await controller.approve(run.runID, "owner", "accept")
      expect((await controller.wait(run.runID, "owner")).status).toBe("completed")
    } finally { controller.close() }
  })
}

test("new and amended loops and templates enforce the three-round cap", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-loop-cap-"))
  const controller = createDagController({ directory, runner: scriptedRunner({ review: [REVIEW_VERDICT_PASS] }), defaultModel: lanes })
  const definition = expandTemplate({ template: "goal-review", task: "t", gate: false })
  expect(MAX_LOOP_ROUNDS).toBe(3)
  const invalid = { ...definition, loop: { ...definition.loop!, maxRounds: 4 } }
  await expect(controller.create(invalid, "owner")).rejects.toThrow("Loop maxRounds must be an integer from 1 to 3")
  const run = await controller.create(definition, "owner")
  await controller.wait(run.runID, "owner")
  await expect(controller.amend(run.runID, "owner", invalid)).rejects.toThrow("Loop maxRounds must be an integer from 1 to 3")
  for (const template of DAG_TEMPLATE_NAMES) {
    expect(() => expandTemplate({ template, task: "t", iterations: 4 })).toThrow("iterations must be an integer from 1 to 3")
    expect(() => expandTemplate({ template, task: "t", reviewKind: "tool" })).toThrow("reviewKind must be judge or agent")
  }
  controller.close()
})

test.each(["work", "review"])("explicit retry of exhausted %s shrinks rounds and a new passing verdict completes", async (nodeID) => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-loop-retry-"))
  const runner = scriptedRunner({ review: [REVIEW_VERDICT_FAIL, REVIEW_VERDICT_PASS], review1: [REVIEW_VERDICT_FAIL] })
  const controller = createDagController({ directory, runner, defaultModel: lanes })
  const run = await controller.create(expandTemplate({ template: "goal-review", task: "t", iterations: 2, gate: false }), "owner")
  expect((await controller.wait(run.runID, "owner")).status).toBe("failed")
  await expect(controller.retry(run.runID, "owner")).rejects.toThrow("Nothing to retry: review loop reached its 2-round limit without passing; rethink the approach or retry a specific node")
  await controller.retry(run.runID, "owner", nodeID)
  const done = await controller.wait(run.runID, "owner")
  expect(done.status).toBe("completed")
  expect(done.nodes.map((node) => node.definition.id)).toEqual(["work", "review"])
  expect(loopExhausted(done)).toBeUndefined()
  expect(runner.started.slice(4)).toEqual(nodeID === "work" ? ["work", "review"] : ["review"])
  controller.close()
})

test.each(["plan-review", "goal-review", "ultrawork", "team", "hyperplan"])("%s accepts tool-using agent reviews and explicit judges", async (template) => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-loop-review-kind-"))
  const definition = expandTemplate({ template, task: "t", reviewKind: "agent", gate: false })
  expect(definition.nodes.find((node) => node.id === "review")).toMatchObject({ review: true })
  expect(definition.nodes.find((node) => node.id === "review")).not.toHaveProperty("kind")
  const judge = expandTemplate({ template, task: "t", reviewKind: "judge" }).nodes.find((node) => node.id === "review")
  expect(judge?.kind).toBe("judge")
  expect(judge?.review).toBeUndefined()
  if (!definition.loop) return
  for (const reviewKind of ["agent", "judge"] as const) {
    const runner = scriptedRunner({ review: [REVIEW_VERDICT_FAIL], review1: [REVIEW_VERDICT_PASS] })
    const controller = createDagController({ directory: join(directory, reviewKind), runner, defaultModel: lanes })
    const run = await controller.create(expandTemplate({ template, task: "t", reviewKind, gate: false }), "owner")
    const done = await controller.wait(run.runID, "owner")
    expect(done.status).toBe("completed")
    const grown = done.nodes.find((node) => node.definition.id === "review1")!.definition
    expect(grown.kind).toBe(reviewKind === "agent" ? undefined : "judge")
    expect(grown.review).toBe(reviewKind === "agent" ? true : undefined)
    controller.close()
  }
})

test("legacy SQLite loops with a four-round cap grow on recovery and shrink on explicit retry", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-loop-legacy-"))
  const path = join(directory, "iolaus.db")
  const base = applyDefaultModels(expandTemplate({ template: "goal-review", task: "legacy", gate: false }), lanes)
  const definition = { ...base, loop: { ...base.loop!, maxRounds: 4 } }
  const store = new DagStore(path, directory)
  store.createRun({ runID: "legacy", ownerSessionID: "owner", name: definition.name, definition, fingerprint: graphFingerprint(definition), generation: 1, status: "running", createdAt: 1, updatedAt: 1,
    nodes: definition.nodes.map((entry) => ({ definition: entry, fingerprint: nodeFingerprint(entry), status: "completed" as const, attempt: 1, result: {
      runID: "legacy", nodeID: entry.id, generation: 1, attempt: 1, status: "completed" as const, payload: { text: REVIEW_VERDICT_FAIL }, createdAt: 1,
      provenance: { agent: entry.agent!, model: entry.model!, parentNodeIDs: entry.dependsOn },
    } })) })
  store.close()
  const runner = scriptedRunner({ review1: [REVIEW_VERDICT_FAIL], "review-judge": [LOOP_JUDGE_CONTINUE], review2: [REVIEW_VERDICT_FAIL], "review-judge2": [LOOP_JUDGE_CONTINUE], review3: [REVIEW_VERDICT_FAIL], review: [REVIEW_VERDICT_PASS] })
  const controller = createDagController({ directory, databasePath: path, runner, defaultModel: lanes })
  const exhausted = await controller.wait("legacy", "owner")
  expect(exhausted.status).toBe("failed")
  expect(loopExhausted(exhausted)).toEqual({ nodeID: "review3", rounds: 4, maxRounds: 4, stopReason: "max_rounds" })
  expect(runner.started).toEqual(["work1", "review1", "review-judge", "work2", "review2", "review-judge2", "work3", "review3"])
  await controller.retry("legacy", "owner", "work")
  const done = await controller.wait("legacy", "owner")
  expect(done.status).toBe("completed")
  expect(done.definition.loop?.maxRounds).toBe(4)
  expect(done.nodes.map((node) => node.definition.id)).toEqual(["work", "review"])
  controller.close()
})

test("a failed parallel sibling does not emit loop exhaustion", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-loop-sibling-"))
  const base = expandTemplate({ template: "goal-review", task: "t", iterations: 1, gate: false, maxAttempts: 1 })
  const runner = scriptedRunner({ review: [REVIEW_VERDICT_FAIL] })
  const both = Promise.withResolvers<void>()
  const waiting = new Set<string>()
  const controller = createDagController({ directory, defaultModel: lanes, runner: { ...runner, async wait(ref) {
    if (["review", "side"].includes(ref.nodeID)) {
      waiting.add(ref.nodeID)
      if (waiting.size === 2) both.resolve()
      await both.promise
    }
    if (ref.nodeID === "side") throw new Error("sibling execution failed")
    return runner.wait(ref)
  } } })
  const run = await controller.create({ ...base, maxParallel: 2, nodes: [...base.nodes, { id: "side", agent: "sisyphus", prompt: "side", dependsOn: ["work"], maxAttempts: 1 }] }, "owner")
  const done = await controller.wait(run.runID, "owner")
  expect(done.status).toBe("failed")
  expect(done.nodes.find((node) => node.definition.id === "side")?.status).toBe("failed")
  const events = (await controller.snapshot(run.runID, "owner")).events
  expect(events.some((event) => event.type === "loop.exhausted")).toBe(false)
  expect(events.filter((event) => event.type === "run.failed")).toHaveLength(1)
  expect(events.find((event) => event.type === "run.failed")?.payload).toBeUndefined()
  controller.close()
})

test("amending an exhausted run with the same definition keeps it failed instead of completing it", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-loop-amend-"))
  const runner = scriptedRunner({ review: [REVIEW_VERDICT_FAIL], review1: [REVIEW_VERDICT_FAIL] })
  const controller = createDagController({ directory, runner, defaultModel: lanes })
  const run = await controller.create(expandTemplate({ template: "goal-review", task: "t", iterations: 2, gate: false }), "owner")
  const exhausted = await controller.wait(run.runID, "owner")
  expect(exhausted.status).toBe("failed")
  expect(loopExhausted(exhausted)).toEqual({ nodeID: "review1", rounds: 2, maxRounds: 2, stopReason: "max_rounds" })
  await controller.amend(run.runID, "owner", exhausted.definition)
  const amended = await settledRun(controller, run.runID)
  // Every result is kept as `reused`, and a kept FAIL at the limit is still an exhausted loop.
  expect(amended.nodes.map((node) => node.status)).toEqual(["reused", "reused", "reused", "reused"])
  expect(amended.status).toBe("failed")
  expect(amended.status).not.toBe("completed")
  expect(loopExhausted(amended)).toEqual({ nodeID: "review1", rounds: 2, maxRounds: 2, stopReason: "max_rounds" })
  expect(runner.started).toEqual(["work", "review", "work1", "review1"])
  const events = (await controller.snapshot(run.runID, "owner")).events.map((event) => event.type)
  expect(events).not.toContain("run.completed")
  expect(events.slice(-2)).toEqual(["loop.exhausted", "run.failed"])
  controller.close()
})

test("the Flow tool exposes typed loop and reviewer-kind schemas", () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-loop-schema-"))
  const controller = createEffectController({ directory, databasePath: join(directory, "iolaus.db"), runner: runnerFromPromise(scriptedRunner({})) })
  const tools = createFlowTools(controller)
  const input = tools.find((tool) => tool.name === "start")!.input
  expect(input).toMatchObject({ properties: {
    loop: {
      type: "object", additionalProperties: false,
      required: ["review", "fix", "executorPrompt", "reviewerPrompt", "failIncludes", "passIncludes", "maxRounds"],
      properties: { review: { type: "string" }, fix: { type: "string" }, executorPrompt: { type: "string" }, reviewerPrompt: { type: "string" }, failIncludes: { type: "string" }, passIncludes: { type: "string" }, maxRounds: { type: "integer", minimum: 1, maximum: 3 }, tail: { type: "array", items: { type: "string" } } },
    },
  } })
  expect(tools.find((tool) => tool.name === "template")!.input).toMatchObject({ properties: { reviewKind: { type: "string", enum: ["judge", "agent"] }, iterations: { minimum: 1, maximum: 3 } } })
  Effect.runSync(controller.close)
})

test("a grown review supersedes a stored round that outranks it by name", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-tpl-"))
  const runner = scriptedRunner({ review: [`Fine.\n${REVIEW_VERDICT_PASS}`], review02: [`No.\n${REVIEW_VERDICT_FAIL}`], review1: [`Yes.\n${REVIEW_VERDICT_PASS}`] })
  const controller = createDagController({ directory, runner, defaultModel: lanes })
  const run = await controller.create({ name: "stored review02", loop: storedLoop, nodes: [
    { id: "work", agent: "sisyphus", prompt: "w", dependsOn: [] },
    { id: "review", agent: "momus", prompt: "r", dependsOn: ["work"] },
    { id: "review02", agent: "momus", prompt: "r", dependsOn: ["work"] },
  ] }, "owner")
  const state = await settledRun(controller, run.runID)
  // `review02` outranks the grown `review1` by its suffix; the round that answers it is still the newest review.
  expect(state.status).toBe("completed")
  expect(state.definition.nodes.map((node) => node.id)).toEqual(["work", "review", "review02", "work1", "review1"])
  expect((await controller.snapshot(run.runID, "owner")).events.filter((event) => event.type === "loop.grown")).toHaveLength(1)
  controller.close()
})

test("the review furthest downstream decides, wherever it stands in the node list, and growth never reuses a taken id", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-tpl-"))
  const runner = scriptedRunner({ review: [`Fine.\n${REVIEW_VERDICT_PASS}`], review01: [`Fine.\n${REVIEW_VERDICT_PASS}`], review1: [`No.\n${REVIEW_VERDICT_FAIL}`], review2: [`Yes.\n${REVIEW_VERDICT_PASS}`] })
  const controller = createDagController({ directory, runner, defaultModel: lanes })
  const run = await controller.create({ name: "downstream review", loop: storedLoop, nodes: [
    { id: "work", agent: "sisyphus", prompt: "w", dependsOn: [] },
    { id: "review", agent: "momus", prompt: "r", dependsOn: ["work"] },
    // Listed before the review it follows, and tied with it by round number.
    { id: "review1", agent: "momus", prompt: "r", dependsOn: ["polish"] },
    { id: "review01", agent: "momus", prompt: "r", dependsOn: ["review"] },
    { id: "polish", agent: "sisyphus", prompt: "p", dependsOn: ["review01"] },
  ] }, "owner")
  const state = await settledRun(controller, run.runID)
  expect(state.status).toBe("completed")
  // `review1` failed downstream of the passing `review01`, so it is repaired; `review1` is taken, so the round is 2.
  expect(state.definition.nodes.map((node) => node.id)).toEqual(["work", "review", "review1", "review01", "polish", "work2", "review2"])
  expect(state.definition.nodes.find((node) => node.id === "work2")?.dependsOn).toEqual(["review1"])
  expect(runner.started.slice(-2)).toEqual(["work2", "review2"])
  controller.close()
})

test("a growth refused for an earlier generation does not fail the run amended since", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-tpl-"))
  const runner = scriptedRunner({ review: [`No.\n${REVIEW_VERDICT_FAIL}`] })
  const asked = Promise.withResolvers<void>(), decided = Promise.withResolvers<void>()
  const controller = createDagController({ directory, runner, defaultModel: lanes,
    admit: (_owner, definition) => definition.nodes.some((node) => node.id === "work1")
      ? Effect.promise(() => { asked.resolve(); return decided.promise }).pipe(Effect.andThen(Effect.fail(new DagValidationError("admission denied"))))
      : Effect.void })
  const first = expandTemplate({ template: "ultrawork", tier: "heavy", task: "t", gate: false, iterations: 3 })
  const run = await controller.create(first, "owner")
  await asked.promise
  // The amendment replaces the loop with a gate while generation 1's growth is still waiting for its admission.
  const amended = controller.amend(run.runID, "owner", { name: first.name, maxParallel: first.maxParallel, nodes: [
    ...first.nodes, { id: "approve", kind: "gate", prompt: "Approve?", dependsOn: ["review"] },
  ] })
  await new Promise((resolve) => setTimeout(resolve, 30))
  decided.resolve()
  await amended
  const state = await settledRun(controller, run.runID, ["paused", "failed", "completed"])
  const events = (await controller.snapshot(run.runID, "owner")).events.map((event) => event.type)
  expect(state.status).toBe("paused")
  expect(state.generation).toBe(2)
  expect(state.nodes.find((node) => node.definition.id === "approve")?.status).toBe("waiting_approval")
  expect(events).not.toContain("run.failed")
  controller.close()
})

test("retrying a stored grown loop that validation would now refuse reruns its nodes without growing or revalidating", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-tpl-"))
  const path = join(directory, "iolaus.db")
  const node = (id: string, agent: string, dependsOn: string[]) => ({ id, agent, model: "openai/gpt-5.5", prompt: id, dependsOn })
  const definition: DagDefinition = { name: "legacy loop", loop: { ...storedLoop, executorPrompt: "" }, nodes: [
    node("work", "sisyphus", []), node("review", "momus", ["work"]), node("work1", "sisyphus", ["review"]), node("review1", "momus", ["work1"]),
  ] }
  const replies: Record<string, string> = { work: "w", review: `No.\n${REVIEW_VERDICT_FAIL}`, work1: "w1", review1: `Yes.\n${REVIEW_VERDICT_PASS}` }
  const store = new DagStore(path, directory)
  store.createRun({ runID: "legacy", ownerSessionID: "owner", name: definition.name, definition, fingerprint: graphFingerprint(definition), generation: 2, status: "completed", createdAt: 1, updatedAt: 1,
    nodes: definition.nodes.map((entry) => ({ definition: entry, fingerprint: nodeFingerprint(entry), status: "completed" as const, attempt: 1, result: {
      runID: "legacy", nodeID: entry.id, generation: 2, attempt: 1, status: "completed" as const, payload: { text: replies[entry.id]! }, createdAt: 1,
      provenance: { agent: entry.agent ?? "", model: entry.model ?? "", parentNodeIDs: entry.dependsOn },
    } })) })
  store.close()
  const runner = scriptedRunner({ review: [`Still no.\n${REVIEW_VERDICT_FAIL}`], review1: [`Still no.\n${REVIEW_VERDICT_FAIL}`] })
  const controller = createDagController({ directory, databasePath: path, runner, defaultModel: lanes })
  await controller.retry("legacy", "owner", "review")
  const state = await settledRun(controller, "legacy")
  expect(state.status).toBe("completed")
  // The existing rounds rerun; a loop that cannot grow adds none, however the rerun reviews answer.
  expect(runner.started).toEqual(["review", "work1", "review1"])
  expect(state.definition.nodes.map((entry) => entry.id)).toEqual(["work", "review", "work1", "review1"])
  expect((await controller.snapshot("legacy", "owner")).events.filter((event) => event.type === "loop.grown")).toHaveLength(0)
  controller.close()
})

test("a review that fails while a sibling settles still reaches its gate after the repair", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-tpl-"))
  const base = expandTemplate({ template: "ultrawork", tier: "heavy", task: "t", iterations: 3 })
  const [work, review, accept] = base.nodes
  // `side` runs beside the review and settles in the same instant, just ahead of it.
  const definition: DagDefinition = { ...base, maxParallel: 2, nodes: [work!, { id: "side", agent: "sisyphus", prompt: "side", dependsOn: ["work"] }, review!, accept!] }
  const both = Promise.withResolvers<void>()
  const waiting = new Set<string>()
  const replies: Record<string, string> = { review: `No.\n${REVIEW_VERDICT_FAIL}`, review1: `Yes.\n${REVIEW_VERDICT_PASS}` }
  const started: string[] = []
  const controller = createDagController({ directory, defaultModel: lanes, runner: {
    async start(input) { started.push(input.node.id); return { nodeID: input.node.id, attempt: input.attempt, sessionID: `s-${input.node.id}-${input.attempt}` } },
    async wait(ref) {
      if (ref.nodeID === "side" || ref.nodeID === "review") {
        waiting.add(ref.nodeID)
        if (waiting.size === 2) both.resolve()
        await both.promise
      }
      return { payload: { text: replies[ref.nodeID] ?? `${ref.nodeID} done` } }
    },
    // The host runner verifies a child before its result is committed, so a settlement holds the run across an await:
    // the sibling's scheduling pass starts before the review's FAIL is committed and reaches the frontier after it.
    async verify() { await new Promise((resolve) => setTimeout(resolve, 2)) },
    async cancel() {},
  } })
  const run = await controller.create(definition, "owner")
  const state = await settledRun(controller, run.runID, ["paused", "completed", "failed"])
  const events = (await controller.snapshot(run.runID, "owner")).events.map((event) => `${event.type}${event.nodeID ? `:${event.nodeID}` : ""}`)
  // The failed verdict must grow its round before the frontier can skip the gate on it.
  expect(events).not.toContain("node.skipped:accept")
  expect(state.status).toBe("paused")
  expect(state.nodes.find((node) => node.definition.id === "accept")?.status).toBe("waiting_approval")
  expect(state.definition.nodes.find((node) => node.id === "accept")?.dependsOn).toEqual(["review1"])
  expect(started).toEqual(["work", "side", "review", "work1", "review1"])
  controller.close()
})

test("retrying a stored review drops the round grown from it, whatever that round is called", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-tpl-"))
  const runner = scriptedRunner({ review: [`Fine.\n${REVIEW_VERDICT_PASS}`], review2: [`No.\n${REVIEW_VERDICT_FAIL}`, `Yes.\n${REVIEW_VERDICT_PASS}`], review1: [`Yes.\n${REVIEW_VERDICT_PASS}`] })
  const controller = createDagController({ directory, runner, defaultModel: lanes })
  const run = await controller.create({ name: "stored review2", loop: storedLoop, nodes: [
    { id: "work", agent: "sisyphus", prompt: "w", dependsOn: [] },
    { id: "review", agent: "momus", prompt: "r", dependsOn: ["work"] },
    { id: "review2", agent: "momus", prompt: "r", dependsOn: ["work"] },
  ] }, "owner")
  expect((await settledRun(controller, run.runID)).definition.nodes.map((node) => node.id)).toEqual(["work", "review", "review2", "work1", "review1"])
  await controller.retry(run.runID, "owner", "review2")
  const state = await settledRun(controller, run.runID)
  expect(state.status).toBe("completed")
  expect(state.definition.nodes.map((node) => node.id)).toEqual(["work", "review", "review2"])
  controller.close()
})
