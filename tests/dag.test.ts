import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createDagController as createEffectController, resolveInputs } from "../src/dag/controller"
import { promiseController } from "../src/dag/promise"
import { composePrompt, createOpenCodeDagRunner, formatFlowSessionTitle, runnerFromPromise, type DagRunnerPromise } from "../src/dag/runner"
import { evaluateCondition, selectField } from "../src/dag/condition"
import { canonicalJson } from "../src/dag/canonical-json"
import { fingerprint, graphFingerprint } from "../src/dag/fingerprint"
import { DagValidationError, validateDefinition } from "../src/dag/graph"
import { DagStore } from "../src/dag/store"
import { createFlowTools } from "../src/dag/tool"
import { Deferred, Effect } from "effect"
import type { DagDefinition, DagExecutionRef, DagNodeDefinition } from "../src/dag/types"

let directory: string | undefined

type ControllerOptions = Omit<Parameters<typeof createEffectController>[0], "runner"> & { readonly runner: DagRunnerPromise }
function createDagController(options: ControllerOptions) {
  return promiseController(createEffectController({ ...options, databasePath: options.databasePath ?? join(options.directory, "iolaus.db"), runner: runnerFromPromise(options.runner) }))
}

afterEach(() => {
  if (directory) rmSync(directory, { recursive: true, force: true })
  directory = undefined
})

function node(id: string, dependsOn: readonly string[] = []): DagNodeDefinition {
  return { id, agent: "sisyphus", model: "openai/gpt-5.5", prompt: `run ${id}`, dependsOn }
}

function definition(nodes: readonly DagNodeDefinition[]): DagDefinition {
  return { name: "test", nodes, maxParallel: 2 }
}

function fakeRunner(failures = new Set<string>()): DagRunnerPromise & { readonly started: string[] } {
  const started: string[] = []
  return {
    started,
    async start(input) {
      started.push(input.node.id)
      return { nodeID: input.node.id, attempt: input.attempt, sessionID: `session-${input.node.id}-${input.attempt}` }
    },
    async wait(ref: DagExecutionRef) {
      if (failures.has(ref.nodeID)) throw new Error(`failed ${ref.nodeID}`)
      return { payload: { node: ref.nodeID, attempt: ref.attempt } }
    },
    async cancel() {},
  }
}

test("canonical JSON and graph fingerprints are stable across object ordering", () => {
  expect(canonicalJson({ b: 2, a: 1 })).toBe('{"a":1,"b":2}')
  const left = definition([node("a"), node("b", ["a"])])
  const right = definition([node("b", ["a"]), node("a")])
  expect(graphFingerprint(left)).toBe(graphFingerprint(right))
  expect(fingerprint({ a: 1, b: 2 })).toBe(fingerprint({ b: 2, a: 1 }))
})

test("graph validation rejects cycles and unknown dependencies", () => {
  expect(() => validateDefinition(definition([node("a", ["b"]), node("b", ["a"])]))).toThrow(DagValidationError)
  expect(() => validateDefinition(definition([node("a", ["missing"])]))).toThrow("Unknown dependency")
  for (const maxParallel of [0, -1, 1.5]) expect(() => validateDefinition({ ...definition([node("a")]), maxParallel })).toThrow("maxParallel must be a positive integer")
})

test("dependency frontier starts independent roots and then unlocks descendants", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-test-"))
  const runner = fakeRunner()
  const controller = createDagController({ directory, runner })
  const run = await controller.create(definition([node("a"), node("b"), node("c", ["a"])]), "caller")
  const completed = await controller.wait(run.runID, "caller")
  expect(completed.status).toBe("completed")
  expect(runner.started).toEqual(["a", "b", "c"])
  controller.close()
})

test("retry cannot overlap pending background work of the previous execution", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-test-"))
  const failures = new Set(["a"]), runner = fakeRunner(failures)
  const controller = createDagController({ directory, runner, pendingWork: id => id === "session-a-1" && failures.size ? ["shell"] : [] })
  try {
    const run = await controller.create(definition([node("a")]), "caller")
    await controller.wait(run.runID, "caller")
    await expect(controller.retry(run.runID, "caller", "a")).rejects.toThrow("background work")
    failures.clear()
    await controller.retry(run.runID, "caller", "a")
    expect((await controller.wait(run.runID, "caller")).status).toBe("completed")
    expect(runner.started).toEqual(["a", "a"])
  } finally { controller.close() }
})

test("controller passes the run name to every runner start", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-test-"))
  const names: (string | undefined)[] = []
  const runner = fakeRunner()
  const controller = createDagController({ directory, runner: { ...runner, start: async (input) => {
    names.push(input.runName)
    return runner.start(input)
  } } })
  try {
    const run = await controller.create({ ...definition([node("work"), node("review", ["work"])]), name: "Readable flow" }, "caller")
    expect((await controller.wait(run.runID, "caller")).status).toBe("completed")
    expect(names).toEqual(["Readable flow", "Readable flow"])
  } finally { controller.close() }
})

test("flow session titles describe the task and retain the step without duplicate tags", () => {
  for (const title of ["实现详情顶部按钮分层、浅灰 KV 卡片与智能降噪", "Improve the details header"]) {
    expect(formatFlowSessionTitle({ id: "work", title }, "Ignored run")).toBe(`↳ ${title} (work)`)
  }
  expect(formatFlowSessionTitle({ id: "work", title: "  Improve\n the\t header  (WORK) " })).toBe("↳ Improve the header (WORK)")
  expect(formatFlowSessionTitle({ id: "review", title: "Review the authentication paths" })).toBe("↳ Review the authentication paths (review)")
  expect(formatFlowSessionTitle({ id: "work" })).toBe("↳ work")
  expect(formatFlowSessionTitle({ id: "work", title: " \n " }, " \t ")).toBe("↳ work")
  expect(formatFlowSessionTitle({ id: "work", title: "WORK" })).toBe("↳ work")
  expect(formatFlowSessionTitle({ id: "work" }, "  A\n useful\t run  ")).toBe("↳ A useful run · work")
})

test("template and loop boilerplate use the flow name instead", () => {
  for (const title of [undefined, "", "PLAN1", "Review", "Approve", "REVIEW", "approve", "Do the work", "Write the plan", "Review the plan", "Review the work",
    "Review the integrated work", "Execute the approved plan", "Split the work", "Integrate the branches",
    "Distill the positions", "Approve the plan", "Accept the work", "Accept the team's branch", "Fix round 1",
    "Review round 2", "Judge round 3", "Analyse (deep-low)", "Attack the others (oracle)", "Defend the position (quick)", "Assignment 2 (member)"]) {
    expect(formatFlowSessionTitle({ id: "plan1", title }, "plan-review: IOLAUS_TUI_TASK")).toBe("↳ plan-review: IOLAUS_TUI_TASK · plan1")
  }
  expect(formatFlowSessionTitle({ id: "review-frontend", title: "Review" }, "Improve settings")).toBe("↳ Improve settings · review-frontend")
  expect(formatFlowSessionTitle({ id: "gate", title: "Approve" }, "Improve settings")).toBe("↳ Improve settings · gate")
})

test("long session titles truncate by code point before the intact step tag", () => {
  const long = "实现𠮷 task ".repeat(30)
  for (const [title, name, suffix] of [[long, undefined, " (work)"], [`${long}(WORK)`, undefined, " (WORK)"], [undefined, long, " · work"]] as const) {
    const result = formatFlowSessionTitle({ id: "work", title }, name)
    expect([...result].length).toBeLessThanOrEqual(72)
    expect(result).toEndWith(`…${suffix}`)
    expect(result).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/u)
  }
  const exact = "a".repeat(63)
  expect(formatFlowSessionTitle({ id: "work", title: exact })).toBe(`↳ ${exact} (work)`)
})

const titleRunID = "12345678-1234-4567-89ab-012345678ca3"

test("only UUID run IDs contribute three superscript hex digits within the title budget", () => {
  for (const [hex, code] of [["012", "⁰¹²"], ["345", "³⁴⁵"], ["678", "⁶⁷⁸"], ["9AB", "⁹ᵃᵇ"], ["cde", "ᶜᵈᵉ"], ["FCA", "ᶠᶜᵃ"]] as const) {
    expect(formatFlowSessionTitle({ id: "work" }, undefined, titleRunID.slice(0, -3) + hex)).toBe(`↳${code} work`)
  }
  for (const id of [undefined, "", "run-ca3", `x${titleRunID.slice(1)}`]) {
    expect(formatFlowSessionTitle({ id: "work" }, undefined, id)).toBe("↳ work")
  }
  const format = (id: string) => formatFlowSessionTitle({ id, title: "𠮷".repeat(80) }, undefined, titleRunID)
  expect(format("work")).toBe(`↳ᶜᵃ³ ${"𠮷".repeat(59)}… (work)`)
  expect(format("a".repeat(67))).toBe(`↳ᶜᵃ³ ${"a".repeat(67)}`)
  expect(format("a".repeat(68))).toBe(`↳ᶜᵃ³ ${"a".repeat(66)}…`)
})

test("native session creation receives the formatted title without changing identity metadata", async () => {
  const created: { title: string; metadata: unknown }[] = []
  const runner = createOpenCodeDagRunner({ location: { directory: "/p" }, experimental: {}, session: {
    create: (input: { title: string; metadata: unknown }) => {
      created.push(input)
      return Effect.succeed({ id: "ses_new", location: { directory: "/p" } })
    },
  } } as never)
  for (const title of [undefined, "Build readable titles"]) for (const attempt of [1, 2]) {
    await Effect.runPromise(runner.start({ node: { ...node("work"), title }, runID: titleRunID, runName: "Named run", prompt: "task", attempt }))
    expect(created.at(-1)?.title).toBe(title ? "↳ᶜᵃ³ Build readable titles (work)" : "↳ᶜᵃ³ Named run · work")
    expect(created.at(-1)?.metadata).toEqual({ iolaus_dag_node: "work", iolaus_dag_attempt: attempt, iolaus_dag_run: titleRunID })
  }
  expect(created).toHaveLength(4)
})

test("the 72-code-point hard cap preserves fitting IDs and truncates oversized IDs only as a last resort", () => {
  for (const size of [66, 67, 68, 69, 70, 71, 100]) {
    const id = "𠮷".repeat(size)
    for (const [title, runName, suffix] of [["A task", undefined, ` (${id})`], [undefined, "A run", ` · ${id}`], [undefined, undefined, id]] as const) {
      const result = formatFlowSessionTitle({ id, title }, runName)
      expect([...result].length).toBeLessThanOrEqual(72)
      if (2 + [...suffix].length <= 72) expect(result).toEndWith(suffix)
      else if (size <= 70) expect(result).toBe(`↳ ${id}`)
      else expect(result).toBe(`↳ ${"𠮷".repeat(69)}…`)
    }
  }
})

test("independent roots run concurrently up to maxParallel", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-test-"))
  let active = 0
  let peak = 0
  const runner: DagRunnerPromise = {
    async start(input) {
      active += 1
      peak = Math.max(peak, active)
      return { nodeID: input.node.id, attempt: input.attempt, sessionID: `session-${input.node.id}` }
    },
    async wait(ref: DagExecutionRef) {
      await new Promise((resolve) => setTimeout(resolve, 20))
      active -= 1
      return { payload: { node: ref.nodeID } }
    },
    async cancel() {},
  }
  const controller = createDagController({ directory, runner })
  const run = await controller.create(definition([node("a"), node("b"), node("c")]), "caller")
  expect((await controller.wait(run.runID, "caller")).status).toBe("completed")
  expect(peak).toBe(2)
  controller.close()
})

test("failed nodes are retried by generation without rerunning completed nodes", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-test-"))
  const failures = new Set(["b"])
  const runner = fakeRunner(failures)
  const controller = createDagController({ directory, runner })
  const run = await controller.create(definition([node("a"), { ...node("b"), maxAttempts: 1 }]), "caller")
  const failed = await controller.wait(run.runID, "caller")
  expect(failed.status).toBe("failed")
  failures.clear()
  const retried = await controller.retry(run.runID, "caller")
  const completed = await controller.wait(retried.runID, "caller")
  expect(completed.status).toBe("completed")
  expect(runner.started.filter((id) => id === "a")).toHaveLength(1)
  expect(runner.started.filter((id) => id === "b")).toHaveLength(2)
  controller.close()
})

test("completed DAG state survives controller restart through SQLite WAL", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-test-"))
  const first = createDagController({ directory, runner: fakeRunner() })
  const run = await first.create(definition([node("a")]), "caller")
  await first.wait(run.runID, "caller")
  first.close()

  const second = createDagController({ directory, runner: fakeRunner() })
  const restored = await second.snapshot(run.runID, "caller")
  expect(restored.run.status).toBe("completed")
  expect(restored.run.nodes[0]?.result?.payload).toEqual({ node: "a", attempt: 1 })
  expect(restored.events.some((event) => event.type === "node.completed")).toBe(true)
  second.close()
})

test("projects sharing one database have separate controllers, runners and run visibility", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-multiproject-"))
  const alpha = join(directory, "alpha"), beta = join(directory, "beta")
  mkdirSync(alpha); mkdirSync(beta)
  symlinkSync(alpha, join(directory, "alpha-link"))
  const path = join(directory, "home", "iolaus.db")
  const firstRunner = fakeRunner(), secondRunner = fakeRunner()
  const first = createDagController({ directory: alpha, databasePath: path, runner: firstRunner })
  const same = createDagController({ directory: join(directory, "alpha-link"), databasePath: path, runner: fakeRunner() })
  const second = createDagController({ directory: beta, databasePath: path, runner: secondRunner })
  const a = await first.create(definition([node("a")]), "shared-owner")
  const b = await second.create(definition([node("b")]), "shared-owner")
  await first.wait(a.runID, "shared-owner")
  await second.wait(b.runID, "shared-owner")
  expect(firstRunner.started).toEqual(["a"])
  expect(secondRunner.started).toEqual(["b"])
  expect((await same.list()).map((run) => run.runID)).toEqual([a.runID])
  expect((await second.list()).map((run) => run.runID)).toEqual([b.runID])
  expect((await first.list("shared-owner")).map((run) => run.runID)).toEqual([a.runID])
  await expect(second.snapshot(a.runID, "shared-owner")).rejects.toThrow("Unknown")
  const firstLineage = createEffectController({ directory: alpha, databasePath: path, runner: runnerFromPromise(fakeRunner()) })
  const secondLineage = createEffectController({ directory: beta, databasePath: path, runner: runnerFromPromise(fakeRunner()) })
  expect(await Effect.runPromise(secondLineage.lineage(a.runID, "a", "session-a-1"))).toBeUndefined()
  expect((await Effect.runPromise(firstLineage.lineage(a.runID, "a", "session-a-1")))?.runID).toBe(a.runID)
  const store = new DagStore(path, beta)
  expect(store.getRun(a.runID)).toBeUndefined()
  expect(store.events(a.runID)).toEqual([])
  store.close()
  Effect.runSync(firstLineage.close); Effect.runSync(secondLineage.close)
  first.close(); same.close(); second.close()
  const restored = createDagController({ directory: alpha, databasePath: path, runner: fakeRunner() })
  expect((await restored.snapshot(a.runID, "shared-owner")).run.status).toBe("completed")
  restored.close()
})

/** A runner whose children never finish, standing in for a controller that stops while nodes run. */
function stalledRunner(stage: "start" | "wait"): DagRunnerPromise {
  const never = new Promise<never>(() => {})
  return {
    async start(input) { if (stage === "start") return never; return { nodeID: input.node.id, attempt: input.attempt, sessionID: `session-${input.node.id}` } },
    wait: () => never,
    async cancel() {},
  }
}

async function stalledRun(stage: "start" | "wait") {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-test-"))
  const first = createDagController({ directory, runner: stalledRunner(stage) })
  const run = await first.create(definition([node("a"), node("b", ["a"])]), "caller")
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect((await first.snapshot(run.runID, "caller")).run.nodes[0]?.status).toBe(stage === "start" ? "starting" : "running")
  first.close()
  return run.runID
}

test("a restarted controller settles a child that finished while nobody waited, then runs its dependents", async () => {
  const runID = await stalledRun("wait")
  const runner = fakeRunner()
  const reattached: string[] = []
  const second = createDagController({ directory: directory!, runner: { ...runner, async reattach(ref) { reattached.push(ref.sessionID); return { payload: { text: "finished while detached" } } } } })
  const done = await second.wait(runID, "caller")
  expect(done.status).toBe("completed")
  expect(reattached).toEqual(["session-a"])
  expect(runner.started).toEqual(["b"])
  expect(done.nodes[0]?.result?.payload).toEqual({ text: "finished while detached" })
  expect(done.nodes[0]?.result?.provenance.execution?.sessionID).toBe("session-a")
  second.close()
})

test("a replacement host controller recovers work even when the old scope is still open", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-overlapping-reload-"))
  const entered = Promise.withResolvers<void>()
  const stalled = stalledRunner("wait")
  const first = createDagController({ directory, runner: { ...stalled, wait(ref) { entered.resolve(); return stalled.wait(ref) } } })
  const run = await first.create(definition([node("a")]), "caller")
  await entered.promise
  const reattached: string[] = []
  const next = createDagController({ directory, replaceExisting: true, runner: {
    ...fakeRunner(), async reattach(ref) { reattached.push(ref.sessionID); return { payload: { text: "recovered" } } },
  } })
  first.close()
  const shared = createDagController({ directory, runner: fakeRunner() })
  expect((await shared.wait(run.runID, "caller")).status).toBe("completed")
  expect(reattached).toEqual(["session-a"])
  shared.close()
  next.close()
})

test("a restarted controller interrupts nodes whose prompt never reached a child, and retry runs them again", async () => {
  for (const stage of ["start", "wait"] as const) {
    const runID = await stalledRun(stage)
    const runner = fakeRunner()
    const second = createDagController({ directory: directory!, runner: { ...runner, async reattach() { return undefined } } })
    const stopped = await second.wait(runID, "caller")
    expect(stopped.status).toBe("failed")
    expect(stopped.nodes.map((n) => n.status)).toEqual(["interrupted", "blocked"])
    expect(runner.started).toEqual([])
    await second.retry(runID, "caller")
    const done = await second.wait(runID, "caller")
    expect(done.status).toBe("completed")
    expect(runner.started).toEqual(["a", "b"])
    second.close()
    rmSync(directory!, { recursive: true, force: true })
  }
})

test("the native runner reattaches a prompted child without prompting it again", async () => {
  const { createOpenCodeDagRunner } = await import("../src/dag/runner")
  const { Effect } = await import("effect")
  let prompted = 0
  const context: Record<string, unknown[]> = {
    prompted: [{ type: "user", text: "do" }, { type: "assistant", content: [{ type: "text", text: "child done" }] }],
    silent: [],
  }
  const runner = createOpenCodeDagRunner({
    location: { directory: "/p" },
    experimental: { generate: { text: () => Effect.succeed({ text: "" }) } },
    session: {
      create: () => Effect.succeed({ id: "ses_new" }), prompt: () => { prompted += 1; return Effect.void }, wait: () => Effect.void, list: () => Effect.succeed({ data: [], cursor: {} }),
      get: () => Effect.succeed({ outcome: "succeeded" }), context: (input: { sessionID: string }) => Effect.succeed(context[input.sessionID] ?? []), interrupt: () => Effect.void,
    },
  } as never)
  expect(await Effect.runPromise(runner.reattach({ nodeID: "a", attempt: 1, sessionID: "prompted" }))).toEqual({ payload: { text: "child done" } })
  expect(await Effect.runPromise(runner.reattach({ nodeID: "a", attempt: 1, sessionID: "silent" }))).toBeUndefined()
  expect(await Effect.runPromise(runner.reattach({ nodeID: "j", attempt: 1, sessionID: "judge:j:1:0" }))).toBeUndefined()
  expect(prompted).toBe(0)
})

test("the native runner delivers inputs as a session instruction entry and prompts only the task", async () => {
  const { createOpenCodeDagRunner, INPUTS_ENTRY_KEY } = await import("../src/dag/runner")
  const { Effect } = await import("effect")
  const calls: unknown[][] = []
  let sessions = 0
  const runnerFor = (instructions: boolean) => createOpenCodeDagRunner({
    location: { directory: "/p" },
    experimental: { generate: { text: (input: { prompt: string }) => { calls.push(["generate", input.prompt]); return Effect.succeed({ text: "judged" }) } } },
    session: {
      create: () => Effect.succeed({ id: `ses_${++sessions}`, location: { directory: "/p" } }),
      prompt: (input: { sessionID: string; text: string }) => { calls.push(["prompt", input.sessionID, input.text]); return Effect.void },
      ...(instructions ? { instructions: { entry: { put: (input: { sessionID: string; key: string; value: unknown }) => { calls.push(["put", input.sessionID, input.key, input.value]); return Effect.void } } } } : {}),
    },
  } as never)
  const deliver = async (runner: ReturnType<typeof createOpenCodeDagRunner>, input: Parameters<typeof runner.start>[0]) => {
    const ref = await Effect.runPromise(runner.start(input))
    if (!ref.sessionID.startsWith("judge:")) await Effect.runPromise(runner.admit!(ref))
  }
  const fix = { id: "fix", agent: "deep-low", prompt: "Fix the findings", dependsOn: ["review"] }
  const inputs = '<iolaus-dag-inputs>[{"node":"review","value":{"text":"VERDICT: FAIL"}}]</iolaus-dag-inputs>'
  const large = `<iolaus-dag-inputs>${"x".repeat(256 * 1024)}</iolaus-dag-inputs>`

  await deliver(runnerFor(true), { node: fix, prompt: fix.prompt, inputs, attempt: 1 })
  expect(calls.splice(0)).toEqual([["put", "ses_1", INPUTS_ENTRY_KEY, inputs], ["prompt", "ses_1", "Fix the findings"]])
  await deliver(runnerFor(true), { node: fix, prompt: fix.prompt, attempt: 1 })
  expect(calls.splice(0)).toEqual([["prompt", "ses_2", "Fix the findings"]])
  await deliver(runnerFor(true), { node: fix, prompt: fix.prompt, inputs: large, attempt: 1 })
  expect(calls.splice(0)).toEqual([["prompt", "ses_3", `Fix the findings\n\n${large}`]])
  await deliver(runnerFor(false), { node: fix, prompt: fix.prompt, inputs, attempt: 1 })
  expect(calls.splice(0)).toEqual([["prompt", "ses_4", `Fix the findings\n\n${inputs}`]])
  await deliver(runnerFor(true), { node: { ...fix, id: "judge", kind: "judge" }, prompt: "Judge it", inputs, attempt: 1 })
  expect(calls.splice(0)).toEqual([["generate", `Judge it\n\n${inputs}`]])
})

test("fan-in binding expands to every dependency and carries producer provenance", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-test-"))
  const prompts = new Map<string, string>()
  const runner = fakeRunner()
  const start = runner.start.bind(runner)
  runner.start = async (input) => { prompts.set(input.node.id, composePrompt(input)); return start(input) }
  const controller = createDagController({ directory, runner })
  const b = { ...node("b"), agent: "hephaestus", model: "anthropic/claude-opus-5-5" }
  const merge: DagNodeDefinition = { ...node("merge", ["a", "b"]), inputs: [{ node: "*" }] }
  const run = await controller.create(definition([node("a"), b, merge]), "owner")
  const finished = await controller.wait(run.runID, "owner")
  expect(finished.status).toBe("completed")
  expect(prompts.get("a")).toBe("run a")
  const prompt = prompts.get("merge")!
  const inputs = JSON.parse(prompt.slice(prompt.indexOf("<iolaus-dag-inputs>") + "<iolaus-dag-inputs>".length, prompt.indexOf("</iolaus-dag-inputs>")))
  expect(inputs).toEqual([
    { node: "a", field: "payload", value: { node: "a", attempt: 1 }, provenance: { agent: "sisyphus", model: "openai/gpt-5.5", attempt: 1, status: "completed", sessionID: "session-a-1" } },
    { node: "b", field: "payload", value: { node: "b", attempt: 1 }, provenance: { agent: "hephaestus", model: "anthropic/claude-opus-5-5", attempt: 1, status: "completed", sessionID: "session-b-1" } },
  ])
  const record = await controller.node(run.runID, "owner", "b")
  expect(record.result?.provenance.agent).toBe("hephaestus")
  expect(record.result?.provenance.execution?.sessionID).toBe("session-b-1")
  await expect(controller.node(run.runID, "other", "b")).rejects.toThrow("another session")
  await expect(controller.node(run.runID, "owner", "zzz")).rejects.toThrow("Unknown DAG node")
  controller.close()
})

test("field binding selects one payload key and fan-in requires dependencies", () => {
  const run = {
    definition: definition([node("a"), node("z", ["a"])]),
    nodes: [{ definition: node("a"), result: { payload: { text: "hello", score: 3 }, attempt: 2, status: "completed", provenance: { agent: "x", model: "p/m" } } }],
  } as unknown as Parameters<typeof resolveInputs>[1]
  const target = { definition: { ...node("z", ["a"]), inputs: [{ node: "a", field: "text" }, { node: "*", field: "score" }] } } as unknown as Parameters<typeof resolveInputs>[0]
  expect(resolveInputs(target, run).map((input) => [input.node, input.field, input.value, input.provenance?.sessionID])).toEqual([
    ["a", "text", "hello", null], ["a", "score", 3, null],
  ])
  expect(() => validateDefinition(definition([{ ...node("solo"), inputs: [{ node: "*" }] }]))).toThrow('Fan-in binding "*" requires dependsOn')
  expect(() => validateDefinition(definition([node("a"), { ...node("z", ["a"]), inputs: [{ node: "*" }] }]))).not.toThrow()
})

test("condition evaluation selects dotted fields and composes all/any/not", () => {
  const source = new Map<string, import("../src/dag/types").JsonValue | null>([
    ["review", { text: "Verdict: PASS", score: 9, nested: { tags: ["a", "b"] } }],
    ["skipped", null],
  ])
  expect(selectField(source.get("review")!, "nested.tags.1")).toBe("b")
  expect(selectField(source.get("review")!, "missing.path")).toBeNull()
  expect(evaluateCondition({ node: "review", field: "text", includes: "PASS" }, source)).toBe(true)
  expect(evaluateCondition({ node: "review", field: "text", matches: "^Verdict: (PASS|FAIL)$" }, source)).toBe(true)
  expect(evaluateCondition({ node: "review", field: "score", equals: 9 }, source)).toBe(true)
  expect(evaluateCondition({ node: "review", field: "score", equals: "9" }, source)).toBe(false)
  expect(evaluateCondition({ node: "skipped", exists: true }, source)).toBe(false)
  expect(evaluateCondition({ node: "skipped", exists: false }, source)).toBe(true)
  expect(evaluateCondition({ all: [{ node: "review", field: "text", includes: "PASS" }, { not: { node: "skipped", exists: true } }] }, source)).toBe(true)
  expect(evaluateCondition({ any: [{ node: "review", field: "text", includes: "FAIL" }, { node: "review", field: "score", equals: 9 }] }, source)).toBe(true)
})

test("conditional routing skips the false branch, runs the true branch and keeps dependents unblocked", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-test-"))
  const prompts = new Map<string, string>()
  const runner = fakeRunner()
  const start = runner.start.bind(runner)
  runner.start = async (input) => { prompts.set(input.node.id, composePrompt(input)); return start(input) }
  const controller = createDagController({ directory, runner })
  const review = node("review")
  const ship: DagNodeDefinition = { ...node("ship", ["review"]), when: { node: "review", field: "node", equals: "review" } }
  const fix: DagNodeDefinition = { ...node("fix", ["review"]), when: { node: "review", field: "node", equals: "something-else" } }
  const report: DagNodeDefinition = { ...node("report", ["ship", "fix"]), inputs: [{ node: "*" }] }
  const run = await controller.create(definition([review, ship, fix, report]), "owner")
  const finished = await controller.wait(run.runID, "owner")
  expect(finished.status).toBe("completed")
  const status = Object.fromEntries(finished.nodes.map((n) => [n.definition.id, n.status]))
  expect(status).toEqual({ review: "completed", ship: "completed", fix: "skipped", report: "completed" })
  expect(runner.started).toEqual(["review", "ship", "report"])
  const prompt = prompts.get("report")!
  const inputs = JSON.parse(prompt.slice(prompt.indexOf("<iolaus-dag-inputs>") + "<iolaus-dag-inputs>".length, prompt.indexOf("</iolaus-dag-inputs>")))
  expect(inputs.map((i: { node: string; value: unknown; provenance: { status: string } }) => [i.node, i.value, i.provenance.status])).toEqual([
    ["ship", { node: "ship", attempt: 1 }, "completed"], ["fix", null, "skipped"],
  ])
  const { events } = await controller.snapshot(run.runID, "owner")
  expect(events.some((e) => e.type === "node.skipped" && e.nodeID === "fix")).toBe(true)
  controller.close()
})

test("condition validation rejects non-dependency references, empty groups and bad regex", () => {
  expect(() => validateDefinition(definition([node("a"), { ...node("b", ["a"]), when: { node: "zzz", exists: true } }]))).toThrow("non-dependency")
  expect(() => validateDefinition(definition([node("a"), { ...node("b", ["a"]), when: { node: "a" } }]))).toThrow("no predicate")
  expect(() => validateDefinition(definition([node("a"), { ...node("b", ["a"]), when: { all: [] } }]))).toThrow('Empty "all"')
  expect(() => validateDefinition(definition([node("a"), { ...node("b", ["a"]), when: { node: "a", matches: "(" } }]))).toThrow("Invalid condition regex")
  expect(() => validateDefinition(definition([node("a"), { ...node("b", ["a"]), when: { node: "a", field: "text", includes: "ok" } }]))).not.toThrow()
})

test("gate pauses the run, approve resumes with a human result, reject fails and blocks dependents", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-test-"))
  const runner = fakeRunner()
  const controller = createDagController({ directory, runner })
  const plan = node("plan")
  const gate: DagNodeDefinition = { id: "gate", kind: "gate", prompt: "Approve the plan?", dependsOn: ["plan"], inputs: [{ node: "plan" }] }
  const execute: DagNodeDefinition = { ...node("execute", ["gate"]), inputs: [{ node: "gate" }] }
  const run = await controller.create(definition([plan, gate, execute]), "owner")
  let waited = false
  const waiting = controller.wait(run.runID, "owner").then((r) => { waited = true; return r })
  await new Promise((resolve) => setTimeout(resolve, 50))
  let snapshot = await controller.snapshot(run.runID, "owner")
  expect(snapshot.run.status).toBe("paused")
  expect(snapshot.run.nodes.find((n) => n.definition.id === "gate")?.status).toBe("waiting_approval")
  expect(snapshot.run.nodes.find((n) => n.definition.id === "execute")?.status).toBe("pending")
  expect(runner.started).toEqual(["plan"])
  expect(waited).toBe(false)
  expect(snapshot.events.some((e) => e.type === "run.paused")).toBe(true)
  expect(snapshot.events.some((e) => e.type === "node.waiting" && e.nodeID === "gate")).toBe(true)
  await expect(controller.approve(run.runID, "owner", "plan")).rejects.toThrow("Not a gate node")
  await expect(controller.approve(run.runID, "intruder", "gate")).rejects.toThrow("another session")
  const approved = await controller.approve(run.runID, "owner", "gate", "looks good")
  expect(approved.nodes.find((n) => n.definition.id === "gate")?.result?.payload).toEqual({ decision: "approved", note: "looks good" })
  expect(approved.nodes.find((n) => n.definition.id === "gate")?.result?.provenance.agent).toBe("human")
  const finished = await waiting
  expect(finished.status).toBe("completed")
  expect(runner.started).toEqual(["plan", "execute"])
  await expect(controller.approve(run.runID, "owner", "gate")).rejects.toThrow("not waiting")

  const second = await controller.create(definition([plan, gate, execute]), "owner")
  await new Promise((resolve) => setTimeout(resolve, 50))
  const rejected = await controller.reject(second.runID, "owner", "gate", "not yet")
  expect(rejected.status).toBe("failed")
  expect(rejected.nodes.find((n) => n.definition.id === "gate")?.status).toBe("failed")
  expect(rejected.nodes.find((n) => n.definition.id === "gate")?.error).toBe("Rejected by approver: not yet")
  expect(rejected.nodes.find((n) => n.definition.id === "execute")?.status).toBe("blocked")
  snapshot = await controller.snapshot(second.runID, "owner")
  expect(snapshot.events.some((e) => e.type === "node.rejected")).toBe(true)
  const retried = await controller.retry(second.runID, "owner")
  await new Promise((resolve) => setTimeout(resolve, 50))
  const again = await controller.snapshot(second.runID, "owner")
  expect(retried.generation).toBe(2)
  expect(again.run.status).toBe("paused")
  expect(again.run.nodes.find((n) => n.definition.id === "gate")?.status).toBe("waiting_approval")
  const cancelled = await controller.cancel(second.runID, "owner")
  expect(cancelled.nodes.find((n) => n.definition.id === "gate")?.status).toBe("cancelled")
  controller.close()
})

test("gate validation requires a message and forbids an execution target", () => {
  expect(() => validateDefinition(definition([{ id: "g", kind: "gate", prompt: "  ", dependsOn: [] }]))).toThrow("needs a message")
  expect(() => validateDefinition(definition([{ id: "g", kind: "gate", agent: "sisyphus", prompt: "ok?", dependsOn: [] }]))).toThrow("must not name an agent")
  // An unknown kind is rejected: the union is closed, and the fan-in a former
  // `aggregator` name hinted at is an ordinary agent node binding inputs: [{node: "*"}].
  expect(() => validateDefinition(definition([{ id: "g", kind: "unknown-kind" as never, agent: "x", model: "p/m", prompt: "ok?", dependsOn: [] }]))).toThrow("Unsupported node kind")
  expect(() => validateDefinition(definition([{ id: "g", kind: "gate", prompt: "ok?", dependsOn: [] }]))).not.toThrow()
})

test("a restarted controller settles an observed subagent node from its recorded session", async () => {
  const { createDagController: createEffect } = await import("../src/dag/controller")
  const { Effect } = await import("effect")
  directory = mkdtempSync(join(tmpdir(), "iolaus-observe-recover-"))
  const path = join(directory, "iolaus.db")
  for (const [session, expected] of [["ses_done", "completed"], ["ses_silent", "interrupted"]] as const) {
    const first = createEffect({ directory, databasePath: path, runner: runnerFromPromise(fakeRunner()) })
    const node = await Effect.runPromise(first.observe({ ownerSessionID: "owner", agent: "explore", title: `Work ${session}`, prompt: "go" }))
    await Effect.runPromise(first.observed(node.runID, node.nodeID, { status: "running", sessionID: session }))
    Effect.runSync(first.close)
    const reattached: string[] = []
    const second = createEffect({ directory, databasePath: path, runner: runnerFromPromise({ ...fakeRunner(), async reattach(ref) { reattached.push(ref.sessionID); return ref.sessionID === "ses_done" ? { payload: { text: "done while detached" } } : undefined } }) })
    const until = Date.now() + 2000
    let record = await Effect.runPromise(second.node(node.runID, "owner", node.nodeID))
    while (record.status === "running" && Date.now() < until) { await new Promise((resolve) => setTimeout(resolve, 20)); record = await Effect.runPromise(second.node(node.runID, "owner", node.nodeID)) }
    expect(reattached).toEqual([session])
    expect(record.status).toBe(expected)
    if (expected === "completed") expect(record.result?.payload).toEqual({ text: "done while detached" })
    Effect.runSync(second.close)
  }
})

test("observed runs record subagent calls by time and parent, settle once, and refuse scheduling", async () => {
  const { createDagController: createEffect } = await import("../src/dag/controller")
  const { Effect } = await import("effect")
  directory = mkdtempSync(join(tmpdir(), "iolaus-observe-"))
  const controller = createEffect({ directory, databasePath: join(directory, "iolaus.db"), runner: runnerFromPromise(fakeRunner()) })
  const run = <A, E>(effect: import("effect").Effect.Effect<A, E>) => Effect.runPromise(effect)
  const a = await run(controller.observe({ ownerSessionID: "owner", agent: "explore", title: "Find config", prompt: "look" }))
  const b = await run(controller.observe({ ownerSessionID: "owner", runID: a.runID, agent: "oracle", title: "Review", prompt: "judge", parentNodeID: a.nodeID }))
  expect(b.runID).toBe(a.runID)
  expect([a.nodeID, b.nodeID]).toEqual(["1-find-config", "2-review"])
  await run(controller.observed(a.runID, a.nodeID, { status: "running", sessionID: "ses_a", model: "openai/gpt-5.5" }))
  await run(controller.observed(a.runID, a.nodeID, { status: "completed", text: "found" }))
  await run(controller.observed(a.runID, a.nodeID, { status: "completed", text: "late duplicate" }))
  let record = await run(controller.snapshot(a.runID, "owner"))
  expect(record.run.status).toBe("running")
  const first = record.run.nodes.find((n) => n.definition.id === a.nodeID)!
  expect([first.status, first.execution?.sessionID, first.definition.model, first.result?.payload]).toEqual(["completed", "ses_a", "openai/gpt-5.5", { text: "found" }])
  expect(record.run.nodes.find((n) => n.definition.id === b.nodeID)?.definition.dependsOn).toEqual([a.nodeID])
  // A follow-up reopens the node as a new attempt.
  await run(controller.observed(a.runID, a.nodeID, { status: "running" }))
  await run(controller.observed(a.runID, a.nodeID, { status: "completed", text: "followed" }))
  await run(controller.observed(b.runID, b.nodeID, { status: "failed", error: "boom" }))
  record = await run(controller.snapshot(a.runID, "owner"))
  expect(record.run.status).toBe("failed")
  expect(record.run.nodes.find((n) => n.definition.id === a.nodeID)?.attempt).toBe(2)
  expect(record.run.definition.observed).toBe(true)
  await expect(run(controller.retry(a.runID, "owner"))).rejects.toThrow(/records native subagent calls/)
  await expect(run(controller.amend(a.runID, "owner", record.run.definition))).rejects.toThrow(/records native subagent calls/)
  const other = await run(controller.observe({ ownerSessionID: "other", agent: "explore", title: "x", prompt: "" }))
  expect(other.runID).not.toBe(a.runID)
  Effect.runSync(controller.close)
})

test("an observed child session is found from the store after a reload, and only in observed runs", async () => {
  const { createDagController: createEffect } = await import("../src/dag/controller")
  const { Effect } = await import("effect")
  directory = mkdtempSync(join(tmpdir(), "iolaus-observe-child-"))
  const path = join(directory, "iolaus.db")
  const first = createEffect({ directory, databasePath: path, runner: runnerFromPromise(fakeRunner()) })
  const node = await Effect.runPromise(first.observe({ ownerSessionID: "owner", agent: "explore", title: "Scan", prompt: "go", sessionID: "ses_child" }))
  await Effect.runPromise(first.observed(node.runID, node.nodeID, { status: "completed", text: "done" }))
  await Effect.runPromise(first.observed(node.runID, node.nodeID, { status: "running" }))
  const reopened = (await Effect.runPromise(first.node(node.runID, "owner", node.nodeID)))
  expect([reopened.attempt, reopened.result?.attempt]).toEqual([2, 1])
  Effect.runSync(first.close)
  const second = createEffect({ directory, databasePath: path, runner: runnerFromPromise(fakeRunner()) })
  expect(await Effect.runPromise(second.observedChild("ses_child"))).toEqual({ runID: node.runID, nodeID: node.nodeID, owner: "owner" })
  expect(await Effect.runPromise(second.observedChild("ses_unknown"))).toBeUndefined()
  Effect.runSync(second.close)
})

test("a failed child settles with the provider's own reason, not a generic sentence", async () => {
  const { subagentFailure } = await import("../src/dag/observe")
  // The host's session.execution.failed carries {type, message, status, response}; the message is what the user needs.
  expect(subagentFailure({ sessionID: "ses_1", error: { type: "provider.invalid-request", message: "Provider request failed with HTTP 404: not found", status: 404, response: { body: "not found" } } }))
    .toBe("Provider request failed with HTTP 404: not found")
  expect(subagentFailure({ sessionID: "ses_1", error: { type: "unknown-provider" } })).toBe("unknown-provider")
  expect(subagentFailure({ error: { message: "   " , type: " " } })).toBeUndefined()
  expect(subagentFailure({ sessionID: "ses_1" })).toBeUndefined()
  expect(subagentFailure(undefined)).toBeUndefined()
})

test("subagent results parse from the structured output, the tagged text and the background notice", async () => {
  const { subagentOutcome } = await import("../src/dag/observe")
  expect(subagentOutcome({ output: { sessionID: "ses_1", status: "completed", output: "done" } })).toEqual({ sessionID: "ses_1", status: "completed", text: "done" })
  expect(subagentOutcome({ content: [{ type: "text", text: '<subagent sessionID="ses_2" state="failed">\nbad\n</subagent>' }] })).toEqual({ sessionID: "ses_2", status: "failed", text: "bad" })
  expect(subagentOutcome({ content: "The subagent is working in the background (sessionID: ses_3). You will be notified" })).toEqual({ sessionID: "ses_3", status: "running" })
  expect(subagentOutcome({ content: "nothing" })).toEqual({})
})

test("an explicit input must name a node upstream of its consumer", () => {
  const stray: DagNodeDefinition = { ...node("report"), inputs: [{ node: "work" }] }
  expect(() => validateDefinition(definition([node("work"), stray]))).toThrow(/work is not upstream of report/)
  expect(() => validateDefinition(definition([{ ...node("report"), inputs: [{ node: "report" }] }]))).toThrow(/not upstream/)
  // Upstream through another dependency is settled before the consumer runs, so it may be bound.
  const transitive: DagNodeDefinition = { ...node("report", ["review"]), inputs: [{ node: "work" }, { node: "review" }] }
  expect(() => validateDefinition(definition([node("work"), node("review", ["work"]), transitive]))).not.toThrow()
})

test("rejecting a gate blocks everything downstream of it and ends the run", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-test-"))
  const runner = fakeRunner()
  const controller = createDagController({ directory, runner })
  const gate: DagNodeDefinition = { id: "gate", kind: "gate", prompt: "Ship it?", dependsOn: [] }
  const run = await controller.create(definition([gate, node("build", ["gate"]), node("deploy", ["build"]), node("announce", ["deploy"])]), "owner")
  const rejected = await controller.reject(run.runID, "owner", "gate")
  expect(rejected.nodes.map((n) => n.status)).toEqual(["failed", "blocked", "blocked", "blocked"])
  expect(rejected.status).toBe("failed")
  expect((await controller.wait(run.runID, "owner")).status).toBe("failed")
  expect(runner.started).toEqual([])
  controller.close()
})

test("retrying a node reruns everything downstream of it, and an unknown node is refused", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-test-"))
  const runner = fakeRunner()
  const controller = createDagController({ directory, runner })
  const gate: DagNodeDefinition = { id: "gate", kind: "gate", prompt: "Accept?", dependsOn: ["test"] }
  const run = await controller.create(definition([node("build"), node("test", ["build"]), gate, node("lint")]), "owner")
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect((await controller.approve(run.runID, "owner", "gate")).status).toBe("completed")
  await expect(controller.retry(run.runID, "owner", "nope")).rejects.toThrow("Unknown DAG node: nope")
  expect((await controller.snapshot(run.runID, "owner")).run.generation).toBe(1)

  await controller.retry(run.runID, "owner", "build")
  await new Promise((resolve) => setTimeout(resolve, 50))
  const again = (await controller.snapshot(run.runID, "owner")).run
  // The approval was given for the old build; lint does not depend on it and keeps its result.
  expect(runner.started).toEqual(["build", "lint", "test", "build", "test"])
  expect(again.status).toBe("paused")
  expect(Object.fromEntries(again.nodes.map((n) => [n.definition.id, [n.status, n.attempt]]))).toEqual({ build: ["completed", 2], test: ["completed", 2], gate: ["waiting_approval", 2], lint: ["completed", 1] })
  controller.close()
})

test("restart recovery starts only once the plugin has finished registering", async () => {
  const runID = await stalledRun("wait")
  const ready = Deferred.makeUnsafe<void>()
  const reattached: string[] = []
  const second = createDagController({ directory: directory!, recoveryReady: Deferred.await(ready), runner: { ...fakeRunner(), async reattach(ref) { reattached.push(ref.sessionID); return { payload: { text: "finished while detached" } } } } })
  await new Promise((resolve) => setTimeout(resolve, 40))
  expect(reattached).toEqual([])
  expect((await second.snapshot(runID, "caller")).run.nodes[0]?.status).toBe("running")
  Effect.runSync(Deferred.succeed(ready, undefined))
  expect((await second.wait(runID, "caller")).status).toBe("completed")
  expect(reattached).toEqual(["session-a"])
  second.close()
})

test("cancelling a run reports a child session that could not be stopped", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-test-"))
  const traces: string[] = []
  const controller = createDagController({ directory, trace: (event) => { traces.push(event) },
    runner: { ...stalledRunner("wait"), async cancel(ref) { if (ref.nodeID === "a") throw new Error("host refused the interrupt") } } })
  const run = await controller.create(definition([node("a"), node("b")]), "owner")
  await new Promise((resolve) => setTimeout(resolve, 20))
  const cancelled = await controller.cancel(run.runID, "owner")
  expect(cancelled.status).toBe("cancelled")
  expect(cancelled.nodes.map((n) => [n.definition.id, n.status, n.error])).toEqual([
    ["a", "cancelled", "Cancelled, but its session could not be stopped: host refused the interrupt"],
    ["b", "cancelled", undefined],
  ])
  expect(traces).toContain("iolaus.dag.cancel-failed")
  const events = (await controller.snapshot(run.runID, "owner")).events
  expect(events.filter((e) => e.type === "node.failed").map((e) => [e.nodeID, e.payload])).toEqual([["a", { message: "Cancelled, but its session could not be stopped: host refused the interrupt", status: "cancelled" }]])
  controller.close()
})

test("amend reuses a node only while it and everything upstream of it are unchanged, whatever the node order", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-test-"))
  const runner = fakeRunner()
  const controller = createDagController({ directory, runner, directoryAllowed: () => true })
  // The consumer may be listed before the node it depends on.
  const graph = (prompt: string, order: readonly string[]) => definition(order.map((id) => id === "a" ? { ...node("a"), prompt } : node("b", ["a"])))
  const run = await controller.create(graph("build", ["b", "a"]), "owner")
  await controller.wait(run.runID, "owner")
  expect(runner.started).toEqual(["a", "b"])

  const reordered = await controller.amend(run.runID, "owner", graph("build", ["a", "b"]))
  expect(reordered.nodes.map((n) => n.status)).toEqual(["reused", "reused"])
  expect(runner.started).toEqual(["a", "b"])

  await controller.amend(run.runID, "owner", graph("build differently", ["b", "a"]))
  await controller.wait(run.runID, "owner")
  expect(runner.started).toEqual(["a", "b", "a", "b"])

  // The same nodes in another directory are different work.
  await controller.amend(run.runID, "owner", { ...graph("build differently", ["b", "a"]), directory: join(directory, "elsewhere") })
  await controller.wait(run.runID, "owner")
  expect(runner.started).toEqual(["a", "b", "a", "b", "a", "b"])
  controller.close()
})

test("a session's runs can be listed open-only or up to a limit", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-test-"))
  const controller = createEffectController({ directory, databasePath: join(directory, "iolaus.db"), runner: runnerFromPromise(fakeRunner()) })
  const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)
  const done = await run(controller.create(definition([node("a")]), "owner"))
  await run(controller.wait(done.runID, "owner"))
  const held = await run(controller.create(definition([{ id: "gate", kind: "gate", prompt: "Go?", dependsOn: [] }]), "owner"))
  expect((await run(controller.list("owner"))).map((value) => value.runID).sort()).toEqual([done.runID, held.runID].sort())
  expect((await run(controller.list("owner", { open: true }))).map((value) => value.runID)).toEqual([held.runID])
  expect(await run(controller.list("owner", { limit: 1 }))).toHaveLength(1)
  await run(controller.close)
})

test("retry refuses an empty node id and an empty selection, and resume reruns what a cancel stopped", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-test-"))
  const runner = fakeRunner()
  const effect = createEffectController({ directory, databasePath: join(directory, "iolaus.db"), runner: runnerFromPromise(runner) })
  const controller = promiseController(effect)
  const done = await controller.create(definition([node("a")]), "owner")
  await controller.wait(done.runID, "owner")
  await expect(controller.retry(done.runID, "owner", "")).rejects.toThrow("Unknown DAG node")
  await expect(controller.retry(done.runID, "owner")).rejects.toThrow("Nothing to retry")
  const tool = createFlowTools(effect).find((tool) => tool.name === "flow_control")!
  const call = async (input: unknown) => JSON.parse(String((await Effect.runPromise(tool.execute(input as never, { sessionID: "owner" } as never))).content))
  expect((await call({ action: "retry", run_id: done.runID, node_id: "" })).error).toMatch(/node_id is required/)
  expect((await controller.snapshot(done.runID, "owner")).run.generation).toBe(1)

  const gate: DagNodeDefinition = { id: "gate", kind: "gate", prompt: "Go?", dependsOn: ["a"] }
  const held = await controller.create(definition([node("a"), gate, node("b", ["gate"])]), "owner")
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect((await controller.cancel(held.runID, "owner")).nodes.map((n) => n.status)).toEqual(["completed", "cancelled", "cancelled"])
  await controller.resume(held.runID, "owner")
  await new Promise((resolve) => setTimeout(resolve, 50))
  const again = (await controller.snapshot(held.runID, "owner")).run
  expect([again.status, again.nodes.map((n) => n.status)]).toEqual(["paused", ["completed", "waiting_approval", "pending"]])
  expect(runner.started).toEqual(["a", "a"])
  controller.close()
})

test("recovery leaves alone a node that changed while it waited to start", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-test-"))
  const path = join(directory, "iolaus.db")
  const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)
  const first = createEffectController({ directory, databasePath: path, runner: runnerFromPromise(fakeRunner()) })
  // One call whose child session was never recorded, and one whose child is known.
  const unknown = await run(first.observe({ ownerSessionID: "owner", agent: "explore", title: "Unknown child", prompt: "go" }))
  const known = await run(first.observe({ ownerSessionID: "owner", runID: unknown.runID, agent: "explore", title: "Known child", prompt: "go" }))
  await run(first.observed(known.runID, known.nodeID, { status: "running", sessionID: "ses_known" }))
  Effect.runSync(first.close)

  const ready = Deferred.makeUnsafe<void>()
  let release!: (value: { payload: { text: string } }) => void
  const reattach = new Promise<{ payload: { text: string } }>((resolve) => { release = resolve })
  const second = createEffectController({ directory, databasePath: path, recoveryReady: Deferred.await(ready), runner: runnerFromPromise({ ...fakeRunner(), reattach: () => reattach }) })
  // The live observer learns the first child's session before recovery starts.
  await run(second.observed(unknown.runID, unknown.nodeID, { status: "running", sessionID: "ses_late" }))
  Effect.runSync(Deferred.succeed(ready, undefined))
  await new Promise((resolve) => setTimeout(resolve, 30))
  expect((await run(second.node(unknown.runID, "owner", unknown.nodeID))).status).toBe("running")
  // The second child answers and is followed up while its reattach still waits; that stale wait must not settle the new attempt.
  await run(second.observed(known.runID, known.nodeID, { status: "completed", text: "live answer" }))
  await run(second.observed(known.runID, known.nodeID, { status: "running" }))
  release({ payload: { text: "stale answer" } })
  await new Promise((resolve) => setTimeout(resolve, 30))
  const followed = await run(second.node(known.runID, "owner", known.nodeID))
  expect([followed.status, followed.attempt, followed.result?.payload]).toEqual(["running", 2, { text: "live answer" }])
  Effect.runSync(second.close)
})

test("a child created after its run was cancelled is reported when it cannot be stopped", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-dag-test-"))
  const traces: string[] = []
  let created!: () => void, release!: () => void
  const creating = new Promise<void>((resolve) => { created = resolve }), held = new Promise<void>((resolve) => { release = resolve })
  const controller = createDagController({ directory, trace: (event) => { traces.push(event) }, runner: {
    async start(input) { created(); await held; return { nodeID: input.node.id, attempt: input.attempt, sessionID: "late" } },
    wait: () => new Promise<never>(() => {}),
    async cancel() { throw new Error("host refused the interrupt") },
  } })
  const run = await controller.create(definition([node("a")]), "owner")
  await creating
  expect((await controller.cancel(run.runID, "owner")).status).toBe("cancelled")
  release()
  await new Promise((resolve) => setTimeout(resolve, 30))
  const snapshot = await controller.snapshot(run.runID, "owner")
  const message = "Cancelled, but its session could not be stopped: host refused the interrupt"
  expect([snapshot.run.status, snapshot.run.nodes[0]?.status, snapshot.run.nodes[0]?.error]).toEqual(["cancelled", "cancelled", message])
  expect(snapshot.events.filter((e) => e.type === "node.failed").map((e) => e.payload)).toEqual([{ message, status: "cancelled" }])
  expect(traces).toContain("iolaus.dag.cancel-failed")
  controller.close()
})
