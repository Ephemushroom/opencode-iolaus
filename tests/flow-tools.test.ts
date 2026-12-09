import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { compileFlowInput } from "../src/dag/compile"
import { createDagController } from "../src/dag/controller"
import { DagValidationError } from "../src/dag/errors"
import { resolveDefaultSessionReuse } from "../src/dag/graph"
import { promiseController } from "../src/dag/promise"
import { runnerFromPromise, type DagRunnerPromise } from "../src/dag/runner"
import { createFlowTools, FLOW_AUTHOR_TOOLS, type FlowToolOptions } from "../src/dag/tool"
import { reviewVerdictCondition } from "../src/dag/verdict"
import { flowDefinitionSchema, flowInputSchema, flowJsonSchema, flowNodeSchema, flowNodeOutputSchema, flowSnapshotOutputSchema, flowStartOutputSchema, flowTemplateOutputSchema, flowTemplateSchema } from "../src/dag/flow-schema"
import { applyPlanningNotice, denial, inheritPlanning } from "../src/roles/guard"
import { PLANNING_NOTICE } from "../src/roles/plan"
import type { DagDefinition, JsonValue } from "../src/dag/types"
import { flowCommand } from "../script/qa-flow-command.mjs"

const node = (id: string, extra: object = {}) => ({ id, agent: "quick", prompt: `Task ${id}`, ...extra })
const loop = { review: "review", fix: "work", executorPrompt: "Fix", reviewerPrompt: "Review", failIncludes: "VERDICT: FAIL", passIncludes: "VERDICT: PASS", maxRounds: 3 }
const cleanup: Array<() => void> = []
afterEach(() => { while (cleanup.length) cleanup.pop()!() })

function harness(overrides: Partial<DagRunnerPromise> = {}, options: FlowToolOptions = {}) {
  const directory = mkdtempSync(join(tmpdir(), "iolaus-flow-tools-"))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const started: string[] = []
  const effect = createDagController({ directory, databasePath: join(directory, "state.db"), defaultModel: () => "test/model", runner: runnerFromPromise({
    async start(input) { started.push(input.node.id); return { nodeID: input.node.id, attempt: input.attempt, sessionID: `ses_${input.node.id}`, directory } },
    async wait(ref) { return { payload: { text: ref.nodeID === "review" ? "Missing evidence\nVERDICT: FAIL" : ref.nodeID.startsWith("review") ? "VERDICT: PASS" : "WORK_DONE" } } },
    async cancel() {}, ...overrides,
  }) })
  const controller = promiseController(effect)
  cleanup.push(controller.close)
  const tools = createFlowTools(effect, options)
  const call = async (name: string, input: unknown, sessionID = "owner") => {
    const result = await Effect.runPromise(tools.find((tool) => tool.name === name)!.execute(input, { sessionID } as never))
    return JSON.parse(result.output === undefined ? String(result.content) : JSON.stringify(result.output))
  }
  const status = async (runID: string, expected: string) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const run = (await controller.snapshot(runID, "owner")).run
      if (run.status === expected) return run
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    throw new Error(`Run did not reach ${expected}`)
  }
  return { directory, controller, effect, tools, call, status, started }
}

describe("structured Flow compiler", () => {
  test("authoring JSON schemas describe human-readable flow and node titles without requiring node titles", () => {
    const title = { type: "string", description: expect.stringContaining("in the user's language") }
    const titledNode = expect.objectContaining({ properties: expect.objectContaining({ title: expect.objectContaining(title) }) })
    expect(flowJsonSchema(flowInputSchema)).toMatchObject({ properties: {
      name: { type: "string", description: expect.stringContaining("human-readable flow title") },
      nodes: { items: titledNode },
      stages: { items: { anyOf: expect.arrayContaining([titledNode]) } },
      review: { anyOf: expect.arrayContaining([titledNode]) },
      gate: { anyOf: expect.arrayContaining([titledNode]) },
    } })
    expect(flowJsonSchema(flowTemplateSchema)).toMatchObject({ properties: {
      name: { type: "string", description: expect.stringContaining("Optional human-readable flow title") },
    } })
    expect(flowJsonSchema(flowNodeSchema).required).not.toContain("title")
    expect(flowNodeSchema.safeParse(node("untitled")).success).toBe(true)
  })

  test("authoring accepts an optional model override but reserves fallback chains and lane markers for the IR", () => {
    expect(flowNodeSchema.safeParse(node("work")).success).toBe(true)
    expect(flowNodeSchema.safeParse(node("work", { model: "test/override#high" })).success).toBe(true)
    for (const extra of [{ fallbackModels: ["test/backup"] }, { modelFromLane: true }]) {
      expect(() => compileFlowInput({ name: "invalid", nodes: [node("work", extra)] })).toThrow()
    }
    expect(flowDefinitionSchema.safeParse({ name: "IR", nodes: [node("work", { dependsOn: [], model: "test/lane", modelFromLane: true, fallbackModels: ["test/backup"] })] }).success).toBe(true)
  })
  test("serial and parallel stages wire only the previous stage and do not mutate the input", () => {
    const input = { name: "stages", stages: [node("seed"), [node("a"), node("b")], node("join"), { id: "approve", kind: "gate", prompt: "Go?" }] }
    const before = structuredClone(input)
    const result = compileFlowInput(input)
    expect(result.nodes.map((item) => item.dependsOn)).toEqual([[], ["seed"], ["seed"], ["a", "b"], ["join"]])
    expect(result.nodes.map((item) => item.inputs)).toEqual([undefined, [{ node: "*" }], [{ node: "*" }], [{ node: "*" }], undefined])
    expect(input).toEqual(before)
    expect(compileFlowInput(input)).toEqual(result)
  })

  test("explicit after overrides stage defaults, merges and deduplicates dependencies, and binds only after edges", () => {
    const result = compileFlowInput({ name: "edges", stages: [[node("a"), node("b")], node("middle"), [
      node("string", { after: "a" }), node("array", { after: ["b", "b"], dependsOn: ["a"] }),
      node("none", { inputs: false }), node("empty", { dependsOn: [] }),
      node("explicit", { after: "a", inputs: [{ node: "a", field: "text" }] }), node("no-bind", { after: "b", inputs: [] }),
    ]] })
    expect(result.nodes.slice(3).map((item) => [item.dependsOn, item.inputs])).toEqual([
      [["a"], [{ node: "*" }]], [["a", "b"], [{ node: "b" }]], [["middle"], undefined], [[], undefined],
      [["a"], [{ node: "a", field: "text" }]], [["b"], []],
    ])
    const raw = compileFlowInput({ name: "raw", nodes: [node("work"), node("review", { after: "work" })], loop })
    expect(raw.loop).toEqual(loop)
    expect(raw.nodes[1]).toMatchObject({ dependsOn: ["work"], inputs: [{ node: "*" }] })
  })

  test.each([true, { mode: "agent", maxRounds: 3 }, { session: "same-session" }])("agent review %j infers ordered reuse and a dynamic loop", (review) => {
    const result = compileFlowInput({ name: "review", stages: [node("work")], review })
    expect(result.nodes[1]).toMatchObject({ id: "review", agent: "momus", review: true, dependsOn: ["work"], inputs: [{ node: "*" }] })
    expect(result.nodes[1].kind).toBeUndefined()
    expect(result.nodes[1].prompt).toContain("Inspect actual files")
    expect(result.nodes[1].prompt).toContain("VERDICT: PASS")
    expect(result.nodes[1].prompt).toContain("VERDICT: FAIL")
    expect(result.loop).toMatchObject({ review: "review", fix: "work", maxRounds: 3, reuseSession: true, deltaReview: true, stopOnRepeat: true })
    expect(resolveDefaultSessionReuse(result).nodes[1].sessionFrom).toBe("work")
  })

  test("judge, fresh, single-round, disabled, and targeted parallel reviews", () => {
    const judge = compileFlowInput({ name: "judge", nodes: [node("work")], review: { mode: "judge", agent: "momus", maxRounds: 2 } })
    expect(judge.nodes[1]).toMatchObject({ kind: "judge", agent: "momus" })
    expect(judge.nodes[1].review).toBeUndefined()
    expect(judge.nodes[1].prompt).not.toContain("Inspect actual files")
    expect(judge.loop?.maxRounds).toBe(2)
    const fresh = compileFlowInput({ name: "fresh", nodes: [node("work")], review: { session: "fresh" } })
    expect(resolveDefaultSessionReuse(fresh).nodes[1].sessionFrom).toBe(false)
    const parallel = { name: "parallel", stages: [[node("a"), node("b")]] }
    expect(() => compileFlowInput({ ...parallel, review: true })).toThrow(/review.target/)
    const targeted = compileFlowInput({ ...parallel, review: { target: "b" } })
    expect(targeted.nodes[2].dependsOn).toEqual(["b"])
    expect(targeted.loop?.fix).toBe("b")
    const single = compileFlowInput({ ...parallel, review: { maxRounds: 1 } })
    expect(single.nodes[2].dependsOn).toEqual(["a", "b"])
    expect(single.loop).toBeUndefined()
    const disabled = compileFlowInput({ ...parallel, review: false, gate: false })
    expect(disabled.nodes).toHaveLength(2)
    expect(disabled.loop).toBeUndefined()
    expect(() => compileFlowInput({ ...judge, review: true })).toThrow(/cannot be combined/)
  })

  test.each([true, "Approve?", { id: "decision", title: "Decision", prompt: "Ship?" }])("gate %j follows a passing review and joins loop tail", (gate) => {
    const result = compileFlowInput({ name: "gate", nodes: [node("work")], review: true, gate })
    const approval = result.nodes[2]
    expect(approval).toMatchObject({ kind: "gate", dependsOn: ["review"], when: reviewVerdictCondition("review", "pass") })
    expect(approval.prompt).toBe(typeof gate === "string" ? gate : typeof gate === "object" ? gate.prompt : 'Approve "gate"?')
    expect(result.loop?.tail).toEqual([approval.id])
    expect(approval.inputs).toBeUndefined()
    if (typeof gate === "object") expect(approval).toMatchObject(gate)
  })

  test("unreviewed gates follow terminal stages or raw leaf nodes", () => {
    const stages = compileFlowInput({ name: "stages", stages: [node("root"), [node("a"), node("b")]], gate: true })
    expect(stages.nodes.at(-1)).toMatchObject({ dependsOn: ["a", "b"] })
    const raw = compileFlowInput({ name: "leaves", nodes: [node("leaf", { after: "root" }), node("root"), node("independent")], gate: true })
    expect(raw.nodes.at(-1)?.dependsOn).toEqual(["leaf", "independent"])
    expect(raw.nodes.at(-1)?.when).toBeUndefined()
  })

  test.each([true, "Approve?", { id: "decision", title: "Decision", prompt: "Ship?" }])("raw loop gate %j uses the loop reviewer and tokens and preserves its tail", (gate) => {
    const customLoop = { ...loop, review: "audit", passIncludes: "CHECK: OK", failIncludes: "CHECK: FIX", tail: ["publish"] }
    const input = { name: "raw gate", nodes: [node("work"), node("audit", { after: "work" }), node("publish", { after: "audit" })], loop: customLoop, gate }
    const before = structuredClone(input)
    const result = compileFlowInput(input)
    const approval = result.nodes.at(-1)!
    expect(approval).toMatchObject({ kind: "gate", dependsOn: ["audit"], when: reviewVerdictCondition("audit", "pass", customLoop) })
    expect(result.loop?.tail).toEqual(["publish", approval.id])
    expect(input).toEqual(before)
  })

  const invalid: unknown[] = [null, undefined, 1, "flow", [], { name: "x" }, { name: "x", stages: [] }, { name: "x", stages: [[]] },
    { name: "x", nodes: [node("a")], stages: [node("b")] }, { name: "x", nodes: [node("a"), node("a")] },
    ...[0, 4, -1, 1.5, "3"].map((maxRounds) => ({ name: "x", nodes: [node("a")], review: { maxRounds } })),
    ...["agent", 1, [], null].map((review) => ({ name: "x", nodes: [node("a")], review })),
    ...[1, [], null, {}, " "].map((gate) => ({ name: "x", nodes: [node("a")], gate })),
    ...["session", "directory", "reference"].map((key) => ({ name: "x", nodes: [node("a")], review: { mode: "judge", [key]: key === "session" ? "fresh" : "/repo" } })),
    { name: "x", nodes: [node("a", { after: "absent" })] }, { name: "x", nodes: [node("a", { after: "a" })] },
    { name: "x", nodes: [node("a", { after: "b" }), node("b", { after: "a" })] },
    { name: "x", nodes: [node(" ")] }, { name: "x", nodes: [node("a", { unexpected: true })] },
    { name: "x", nodes: [node("a")], unexpected: true }, { name: "x", nodes: [node("a")], review: { target: "absent" } },
    { name: "x", nodes: [node("a")], review: { id: "a" } }, { name: "x", nodes: [node("a")], gate: { id: "a", prompt: "Go" } },
    { name: "x", nodes: [{ id: "gate", kind: "gate", prompt: "Go" }], review: true },
    { name: "x", nodes: [node("a"), node("b", { inputs: [{ node: "a" }] })] },
  ]
  test.each(invalid.map((input, index) => ({ input, index })))("invalid input $index is rejected", ({ input }) => {
    expect(() => compileFlowInput(input)).toThrow(DagValidationError)
  })
})

describe("Cut X tools", () => {
  test("exact native and Code Mode registrations, output schemas and no legacy alias", () => {
    const { tools } = harness()
    expect(tools.map((tool) => tool.name)).toEqual(["flow_inspect", "flow_control", "start", "template", "amend", "snapshot", "node"])
    expect(tools.some((tool) => tool.name === "iolaus_flow")).toBe(false)
    for (const tool of tools) {
      expect(tool.input).toBeDefined()
      if (tool.name.startsWith("flow_")) expect(tool.options).toEqual({ codemode: false, permission: "iolaus_flow" })
      else {
        expect(tool.options).toEqual({ namespace: "flow", permission: "iolaus_flow", codemode: ["snapshot", "node"].includes(tool.name) ? { idempotent: true } : { pinned: true } })
        expect(tool.output).toBeDefined()
      }
    }
  })

  test("structured start grows a failed review, pauses, waits across gate, approves and completes", async () => {
    const host = harness()
    const created = await host.call("start", { name: "reviewed", stages: [node("work")], review: true, gate: true })
    expect(flowStartOutputSchema.safeParse(created).success).toBe(true)
    const paused = await host.status(created.runID, "paused")
    expect(host.started).toEqual(["work", "review", "work1", "review1"])
    expect(paused.nodes.find((item) => item.definition.id === "accept")?.definition.dependsOn).toEqual(["review1"])
    expect((await host.controller.snapshot(created.runID, "owner")).events.some((event) => event.type === "loop.grown")).toBe(true)
    let settled = false
    const waiting = host.call("flow_inspect", { run_id: created.runID, wait: true }).then((result) => { settled = true; return result })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(settled).toBe(false)
    expect(await host.call("flow_control", { action: "approve", run_id: created.runID, node_id: "accept", note: "approved" })).not.toHaveProperty("error")
    expect((await waiting).status).toBe("completed")
  })

  test.each(["approve", "reject"])("raw loop gate refuses early %s and follows the passing repair review", async (action) => {
    const repairing = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    cleanup.push(() => release.resolve())
    const host = harness({ async wait(ref) {
      if (ref.nodeID === "work1") { repairing.resolve(); await release.promise }
      return { payload: { text: ref.nodeID === "review" ? "CHECK: FIX" : "CHECK: OK" } }
    } })
    const customLoop = { ...loop, passIncludes: "CHECK: OK", failIncludes: "CHECK: FIX" }
    const created = await host.call("start", { name: "raw loop gate", nodes: [node("work"), node("review", { after: "work" })], loop: customLoop, gate: true })
    await repairing.promise
    const held = await host.call("flow_inspect", { run_id: created.runID, node_id: "accept" })
    expect(held.status).toBe("pending")
    expect(held.definition.dependsOn).toEqual(["review1"])
    expect(held.definition.when).toEqual(reviewVerdictCondition("review1", "pass", customLoop))
    expect(await host.call("flow_control", { action, run_id: created.runID, node_id: "accept" })).toHaveProperty("error")
    release.resolve()
    const paused = await host.status(created.runID, "paused")
    expect(paused.nodes.find((item) => item.definition.id === "accept")?.status).toBe("waiting_approval")
    expect(host.started).toEqual(["work", "review", "work1", "review1"])
    expect(await host.call("flow_control", { action, run_id: created.runID, node_id: "accept" })).not.toHaveProperty("error")
    expect((await host.call("flow_inspect", { run_id: created.runID, wait: true })).status).toBe(action === "approve" ? "completed" : "failed")
  })

  test("template dry-run creates nothing, false and omitted dryRun start; structured amend works when paused or stopped", async () => {
    const host = harness()
    const dry = await host.call("template", { template: "ultrawork", task: "Implement", dryRun: true })
    expect(flowTemplateOutputSchema.safeParse(dry).success).toBe(true)
    expect(dry.definition.nodes.map((item: { id: string }) => item.id)).toEqual(["work", "accept"])
    expect(await host.controller.list("owner")).toHaveLength(0)
    const roundtrip = await host.call("start", dry.definition)
    expect(roundtrip.ok).toBe(true)
    await host.status(roundtrip.runID, "paused")
    for (const method of ["start", "amend"]) {
      const rejected = await host.call(method, { name: "invalid", nodes: [node("work", { fallbackModels: ["test/backup"] })], ...(method === "amend" ? { run_id: roundtrip.runID } : {}) })
      expect(rejected).toMatchObject({ ok: false, error: expect.stringContaining("fallbackModels") })
    }
    for (const dryRun of [false, undefined]) {
      const created = await host.call("template", { template: "ultrawork", task: "Implement", dryRun })
      expect(created.ok).toBe(true)
      await host.status(created.runID, "paused")
      if (dryRun === false) await host.call("flow_control", { action: "cancel", run_id: created.runID })
      const amended = await host.call("amend", { run_id: created.runID, name: "amended", stages: [{ id: "gate", kind: "gate", prompt: "New decision?" }] })
      expect(amended).toMatchObject({ ok: true, generation: 2 })
      expect((await host.controller.snapshot(created.runID, "owner")).run.definition.name).toBe("amended")
      await host.status(created.runID, "paused")
      await host.call("flow_control", { action: "reject", run_id: created.runID, node_id: "gate", note: "No" })
      expect((await host.call("flow_inspect", { run_id: created.runID, wait: true })).status).toBe("failed")
    }
  })

  test("native summary, verbose, node and wait; structured batch reads and ownership failures", async () => {
    const host = harness()
    const created = await host.call("start", { name: "read", stages: [node("work")] })
    await host.call("flow_inspect", { run_id: created.runID, wait: true })
    const compact = await host.call("flow_inspect", { run_id: created.runID })
    expect(compact).toMatchObject({ status: "completed", counts: { completed: 1 }, nodes: [{ id: "work", hasResult: true }] })
    expect(compact).not.toHaveProperty("events")
    expect(compact.nodes[0]).not.toHaveProperty("result")
    const full = await host.call("flow_inspect", { run_id: created.runID, verbose: true })
    expect(full.run.nodes[0].result.payload).toEqual({ text: "WORK_DONE" })
    expect(full.events.length).toBeGreaterThan(0)
    const detail = await host.call("flow_inspect", { run_id: created.runID, node_id: "work" })
    expect(detail).toEqual(full.run.nodes[0])
    for (const verbose of [false, true]) expect(flowSnapshotOutputSchema.safeParse(await host.call("snapshot", { run_id: created.runID, verbose })).success).toBe(true)
    const batchNode = await host.call("node", { run_id: created.runID, node_id: "work" })
    expect(batchNode).toEqual({ ok: true, node: detail })
    expect(flowNodeOutputSchema.safeParse(batchNode).success).toBe(true)
    for (const name of ["snapshot", "node"]) {
      const args = { run_id: created.runID, ...(name === "node" ? { node_id: "work" } : {}) }
      expect(await host.call(name, args, "stranger")).toMatchObject({ ok: false, error: expect.any(String) })
      expect(await host.call(name, { ...args, run_id: "missing" })).toMatchObject({ ok: false, error: expect.any(String) })
    }
    expect((await host.call("flow_inspect", { run_id: created.runID, node_id: "work", wait: true })).error).toContain("cannot be combined")
    expect((await host.call("flow_inspect", { run_id: created.runID, node_id: "" })).error).toContain("node_id is required")
    expect(await host.call("start", { name: "invalid" })).toMatchObject({ ok: false, error: expect.any(String) })
  })

  test("control retries a failed node and cancels/resumes a paused run", async () => {
    const host = harness({ async wait(ref) { if (ref.attempt === 1) throw new Error("QA first attempt fails"); return { payload: "fixed" } } })
    const created = await host.call("start", { name: "retry", nodes: [node("work")] })
    expect((await host.call("flow_inspect", { run_id: created.runID, wait: true })).status).toBe("failed")
    expect((await host.call("flow_control", { action: "retry", run_id: created.runID, node_id: "" })).error).toContain("node_id is required")
    await host.call("flow_control", { action: "retry", run_id: created.runID, node_id: "work" })
    expect((await host.call("flow_inspect", { run_id: created.runID, wait: true })).status).toBe("completed")
    const gated = await host.call("start", { name: "cancel", stages: [{ id: "gate", kind: "gate", prompt: "Go?" }] })
    await host.status(gated.runID, "paused")
    expect((await host.call("flow_control", { action: "cancel", run_id: gated.runID })).status).toBe("cancelled")
    await host.call("flow_control", { action: "resume", run_id: gated.runID })
    await host.status(gated.runID, "paused")
    await host.call("flow_control", { action: "approve", run_id: gated.runID, node_id: "gate" })
    expect((await host.call("flow_inspect", { run_id: gated.runID, wait: true })).status).toBe("completed")
  })

  test("control steering validates durable IDs and delivers an identical request only once", async () => {
    const waiting = Promise.withResolvers<void>(), initial = Promise.withResolvers<{ payload: JsonValue }>()
    let sends = 0
    const host = harness({ async admit() {}, async verify() {},
      async wait(_ref, requests) { if (requests?.length) return { payload: "supplement received" }; waiting.resolve(); return initial.promise },
      async steer(_ref, request) { sends++; return { messageID: request.messageID } },
    })
    const created = await host.call("start", { name: "steer", stages: [node("work")] })
    await waiting.promise
    const args = { action: "steer", run_id: created.runID, node_id: "work", text: "Add evidence" }
    expect((await host.call("flow_control", args)).error).toContain("request_id")
    expect(["admitted", "delivered"]).toContain((await host.call("flow_control", { ...args, request_id: "request" })).state)
    expect(["admitted", "delivered"]).toContain((await host.call("flow_control", { ...args, request_id: "request" })).state)
    expect(sends).toBe(1)
    initial.resolve({ payload: "stale" })
    expect((await host.call("flow_inspect", { run_id: created.runID, wait: true })).nodes[0].result.payload).toBe("supplement received")
    expect((await host.call("flow_control", { ...args, request_id: "request" })).state).toBe("delivered")
  })

  test("control reply continues the recorded child question in its session", async () => {
    const waiting = Promise.withResolvers<void>(), initial = Promise.withResolvers<{ payload: JsonValue }>()
    const answers: string[] = []
    const host = harness({ async verify() {}, async verifyTurn() { return true },
      async wait(ref) { if (ref.questionID) return { payload: "answered" }; waiting.resolve(); return initial.promise },
      async reply(_ref, question) { answers.push(question.answer!); return { messageID: question.continuationMessageID } },
    })
    const created = await host.call("start", { name: "question", stages: [node("work")] })
    await waiting.promise
    const record = await host.controller.node(created.runID, "owner", "work")
    const question = await host.controller.ask({ runID: created.runID, nodeID: "work", token: record.execution!.identity!.token,
      sessionID: record.execution!.sessionID, directory: host.directory, messageID: "assistant", callID: "ask", question: "Which environment?" })
    initial.resolve({ payload: "preliminary" })
    await host.status(created.runID, "paused")
    expect((await host.controller.node(created.runID, "owner", "work")).status).toBe("waiting_input")
    const args = { action: "reply", run_id: created.runID, node_id: "work", question_id: question.questionID, answer: "local" }
    expect(await host.call("flow_control", args, "stranger")).toHaveProperty("error")
    expect(await host.call("flow_control", args)).not.toHaveProperty("error")
    const done = await host.call("flow_inspect", { run_id: created.runID, wait: true })
    expect(done.status).toBe("completed")
    expect(done.nodes[0].execution.sessionID).toBe(record.execution!.sessionID)
    expect(answers).toEqual(["local"])
  })

  test.each([...FLOW_AUTHOR_TOOLS])("planning inheritance at %s preserves gates and judges and marks loop prompts", async (effectiveName) => {
    const observed: string[] = []
    const host = harness({}, { transformDefinition: (_owner, definition, tool) => { observed.push(tool); return Effect.succeed(applyPlanningNotice(definition)) } })
    const spec = { name: "plan", stages: [node("work")], review: { mode: "judge", maxRounds: 2 }, gate: true }
    let input: Record<string, unknown> = spec
    const method = effectiveName.slice("flow_".length)
    if (method === "template") input = { template: "hyperplan", task: "Plan", dryRun: true, members: ["quick", "momus"] }
    if (method === "amend") {
      const created = await host.call("start", { name: "held", stages: [{ id: "hold", kind: "gate", prompt: "Wait" }] })
      await host.status(created.runID, "paused")
      input = { ...spec, run_id: created.runID }
    }
    const inherited = structuredClone(input)
    expect(inheritPlanning(effectiveName, inherited)).toBe(true)
    if (method !== "template") expect((inherited.loop as typeof loop).executorPrompt).toContain(PLANNING_NOTICE)
    const result = await host.call(method, input)
    expect(result.ok).toBe(true)
    const definition: DagDefinition = result.definition ?? (await host.controller.snapshot(result.runID, "owner")).run.definition
    for (const item of definition.nodes) expect(item.prompt.includes(PLANNING_NOTICE)).toBe(item.kind !== "gate" && item.kind !== "judge")
    if (definition.loop) expect(definition.loop.executorPrompt).toContain(PLANNING_NOTICE)
    expect(observed).toContain(effectiveName)
    expect(denial("planner", "flow_template", { template: "ultrawork", task: "Implement" }, host.directory)).toMatch(/only planning runs/)
    expect(denial("planner", "flow_template", { template: "hyperplan", task: "Plan" }, host.directory)).toBeUndefined()
  })
})

test("QA Flow commands execute real Code Mode methods and native inspection/control", async () => {
  const calls: unknown[] = []
  for (const [request, method, expected] of [
    [{ action: "create", definition: { name: "spec", stages: [node("work")] } }, "start", { name: "spec", stages: [node("work")] }],
    [{ action: "create", template: { template: "ultrawork", task: "Work" } }, "template", { template: "ultrawork", task: "Work" }],
    [{ action: "template", template: { template: "ultrawork", task: "Work" } }, "template", { template: "ultrawork", task: "Work", dryRun: true }],
    [{ action: "amend", run_id: "run", definition: { name: "new", nodes: [node("work")] } }, "amend", { run_id: "run", name: "new", nodes: [node("work")] }],
  ] as const) {
    const call = flowCommand(request)
    expect(call.name).toBe("execute")
    const run = Object.getPrototypeOf(async () => {}).constructor
    const result = await new run("tools", call.args.code!)({ flow: { [method]: async (input: unknown) => { calls.push(input); return { ok: true, runID: "run" } } } })
    expect(result).toEqual({ ok: true, runID: "run" })
    expect(calls.at(-1)).toEqual(expected)
  }
  expect(flowCommand({ action: "snapshot", run_id: "run" })).toEqual({ name: "flow_inspect", args: { run_id: "run", verbose: true } })
  expect(flowCommand({ action: "wait", run_id: "run" })).toEqual({ name: "flow_inspect", args: { run_id: "run", wait: true } })
  expect(flowCommand({ action: "approve", run_id: "run", node_id: "gate" })).toEqual({ name: "flow_control", args: { action: "approve", run_id: "run", node_id: "gate" } })
})
