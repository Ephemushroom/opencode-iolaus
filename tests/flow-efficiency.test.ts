import { afterEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DateTime, Effect } from "effect"
import { createDagController, type DagControllerOptions } from "../src/dag/controller"
import { validateDefinition } from "../src/dag/graph"
import { graphFingerprint, nodeFingerprint } from "../src/dag/fingerprint"
import { failureSignature, growLoop, loopExhausted } from "../src/dag/loop"
import { noticeFor } from "../src/dag/notices"
import { promiseController } from "../src/dag/promise"
import { ReceiptStore, type ReceiptKind } from "../src/dag/receipts"
import { checkReuseContextBudget, measureReuseChars, createOpenCodeDagRunner, initialMessageID, runnerFromPromise, turnBoundary, type DagRunnerPromise, type DagRunnerStart } from "../src/dag/runner"
import { DAG_TEMPLATE_NAMES, expandTemplate } from "../src/dag/templates"
import { createDagTool } from "../src/dag/tool"
import { DagRunnerError } from "../src/dag/errors"
import type { DagDefinition, DagExecutionRef, DagNodeDefinition, DagRunRecord } from "../src/dag/types"
import { compilePlan, parseStartWork } from "../src/roles/startwork"
import { prepareStartWork } from "../src/roles/targets"
import type { Plan } from "../src/roles/plan"

const cleanup: (() => void)[] = []
afterEach(() => { while (cleanup.length) cleanup.pop()!() })
const temp = () => {
  const directory = mkdtempSync(join(tmpdir(), "iolaus-efficiency-"))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}
const node = (id: string, extra: Partial<DagNodeDefinition> = {}): DagNodeDefinition => ({ id, agent: "quick", model: "test/one", prompt: id, dependsOn: [], ...extra })
const graph = (nodes: readonly DagNodeDefinition[]): DagDefinition => ({ name: "efficiency", nodes })
const getNode = (definition: DagDefinition, id: string) => definition.nodes.find((entry) => entry.id === id)!

test.each([...DAG_TEMPLATE_NAMES])("%s can remove all review machinery without bypassing human approval", (template) => {
  for (const gate of [true, false]) {
    const definition = expandTemplate({ template, task: "work", review: false, gate })
    validateDefinition(definition)
    expect(definition.loop).toBeUndefined()
    expect(definition.nodes.some((entry) => entry.id === "review")).toBe(false)
    const source = template === "team" ? "integrate" : template === "hyperplan" || template === "plan-review" ? "plan" : "work"
    const approval = definition.nodes.find((entry) => entry.kind === "gate")
    expect(Boolean(approval)).toBe(gate)
    if (approval) {
      expect(approval.dependsOn).toEqual([source])
      expect(approval.when).toBeUndefined()
    }
    if (template === "plan-review") {
      expect(getNode(definition, "execute").dependsOn).toEqual([gate ? "approve" : "plan"])
      expect(getNode(definition, "execute").when).toBeUndefined()
    }
  }
  expect(() => expandTemplate({ template, task: "work", review: false, reviewKind: "agent" })).toThrow("conflicts")
  const enabled = expandTemplate({ template, task: "work", review: "agent", reviewSessionMode: "same-session" })
  expect(getNode(enabled, "review").sessionFrom).toBe(getNode(enabled, "review").dependsOn[0])
  validateDefinition(enabled)
})

test("ultrawork is light unless review is earned; explicit template names retain reviews", () => {
  expect(expandTemplate({ template: "ultrawork", task: "work" }).nodes.map((entry) => entry.id)).toEqual(["work", "accept"])
  expect(expandTemplate({ template: "ultrawork", task: "work", gate: false }).nodes.map((entry) => entry.id)).toEqual(["work"])
  for (const options of [{ tier: "heavy" }, { review: true }, { review: "judge" }, { review: "agent" }, { reviewKind: "agent" }]) {
    const definition = expandTemplate({ template: "ultrawork", task: "work", ...options })
    expect(definition.nodes.map((entry) => entry.id)).toEqual(["work", "review", "accept"])
    expect(definition.loop).toMatchObject({ reuseSession: true, deltaReview: true, stopOnRepeat: true })
  }
  for (const template of DAG_TEMPLATE_NAMES.filter((name) => name !== "ultrawork"))
    expect(getNode(expandTemplate({ template, task: "work" }), "review")).toBeDefined()
  expect(expandTemplate({ template: "goal-review", task: "work", fixSessionReuse: false }).loop?.reuseSession).toBe(false)
  for (const options of [{ review: "no" }, { tier: "medium" }, { fixSessionReuse: 1 }, { reviewSessionMode: "old" }, { review: "agent", reviewKind: "judge" }])
    expect(() => expandTemplate({ template: "ultrawork", task: "work", ...options })).toThrow()
})

const plan = (count: number): Plan => ({ slug: "work", spec: ".iolaus/plans/work/spec.md", tickets: Array.from({ length: count }, (_, index) => ({ id: `0${index + 1}`, title: `Ticket ${index + 1}`, path: `.iolaus/plans/work/tickets/0${index + 1}-work.md`, blockedBy: [] })) })
test.each([...DAG_TEMPLATE_NAMES])("%s review session defaults distinguish explicit heavy and honor overrides", (template) => {
  for (const tier of [undefined, "light", "heavy"] as const) for (const reviewSessionMode of [undefined, "fresh", "same-session"] as const) {
    for (const review of [{ review: "agent" }, { reviewKind: "agent" }]) {
      const definition = expandTemplate({ template, task: "work", tier, reviewSessionMode, ...review })
      const expected = reviewSessionMode ?? (tier === "heavy" || template === "hyperplan" || template === "team" ? "fresh" : "same-session")
      const reviewer = getNode(definition, "review")
      expect(reviewer.sessionFrom).toBe(expected === "same-session" ? reviewer.dependsOn[0] : undefined)
      validateDefinition(definition)
    }
    const judge = getNode(expandTemplate({ template, task: "work", tier, reviewSessionMode, review: "judge" }), "review")
    expect(judge.sessionFrom).toBeUndefined()
  }
})

test("reuse budget uses latest real input/cache tokens and the target context window, not JSON size", () => {
  const messages = [{ type: "user", text: "x".repeat(535_000) }, { type: "assistant", tokens: { input: 8_000, cache: { read: 120_000, write: 10_000 } },
    content: [{ type: "reasoning", text: "", native: { encrypted_content: "x".repeat(170_000) } }] }]
  expect(JSON.stringify(messages).length).toBeGreaterThan(705_000)
  expect(checkReuseContextBudget(messages, {}, 1_000_000)).toBeUndefined()
  expect(checkReuseContextBudget(messages, {}, 200_000)).toBe("context_budget_exceeded")
  expect(checkReuseContextBudget(messages, {}, 400_000)).toBeUndefined()
  for (const [input, window, rejected] of [[110_000, 200_000, true], [100_000, 200_000, false], [250_000, 1_000_000, true], [240_000, 1_000_000, false]] as const) {
    expect(checkReuseContextBudget([{ type: "assistant", tokens: { input } }], {}, window)).toBe(rejected ? "context_budget_exceeded" : undefined)
  }
  expect(checkReuseContextBudget(messages, { maxContextTokens: 150_000 }, 200_000)).toBeUndefined()
  expect(checkReuseContextBudget(messages, { maxContextTokens: 130_000 }, 1_000_000)).toBe("context_budget_exceeded")
  expect(checkReuseContextBudget(messages, { maxContextChars: 480_000 }, 1_000_000)).toBe("context_budget_exceeded")
  expect(checkReuseContextBudget([...messages, { type: "assistant", tokens: { input: 1 } }, { type: "assistant" }])).toBeUndefined()
})

test("reuse budget strips provider blobs only for the fallback char check and respects explicit limits", () => {
  const messages = [{ type: "assistant", native: { blob: "x".repeat(600_000) }, providerMetadata: { blob: "x".repeat(600_000) },
    content: [{ type: "reasoning", text: "", encrypted_content: "x".repeat(600_000) }, { type: "reasoning", text: "visible reasoning", native: { blob: "x".repeat(600_000) } }, { type: "text", text: "answer" }] }]
  expect(measureReuseChars(messages)).toBeLessThan(200)
  expect(measureReuseChars(messages)).toBeGreaterThan("visible reasoning".length)
  expect(checkReuseContextBudget(messages)).toBeUndefined()
  const plain = [{ type: "user", text: "x".repeat(480_001) }]
  expect(checkReuseContextBudget(plain)).toBe("context_budget_exceeded")
  expect(checkReuseContextBudget(plain, { maxContextChars: 500_000 })).toBeUndefined()
  expect(checkReuseContextBudget(messages, { maxContextChars: 10 })).toBe("context_budget_exceeded")
  const many = Array.from({ length: 120 }, () => ({ type: "user" }))
  expect(checkReuseContextBudget(many)).toBeUndefined()
  expect(checkReuseContextBudget([...many, { type: "user" }])).toBe("context_budget_exceeded")
  expect(checkReuseContextBudget(many, { maxContextMessages: 80 })).toBe("context_budget_exceeded")
  expect(checkReuseContextBudget([...many, { type: "user" }], { maxContextMessages: 121 })).toBeUndefined()
  expect(checkReuseContextBudget([{ type: "compaction", status: "completed" }, { type: "compaction", status: "pending" }])).toBeUndefined()
  expect(checkReuseContextBudget([{ type: "compaction", status: "completed" }, { type: "compaction", status: "completed" }, { type: "assistant", tokens: { input: 0 } }])).toBe("context_budget_exceeded")
})

test("start-work light/no-review flags preserve absent shapes and compile the correct review and delivery edges", () => {
  expect(parseStartWork("work")).toEqual({ ok: true, args: { plan: "work", worktree: false, makePr: false, ship: false } })
  expect(parseStartWork("work --light --no-review")).toEqual({ ok: true, args: { plan: "work", worktree: false, makePr: false, ship: false, light: true, noReview: true } })
  const delivery = { directory: "/work", branch: "iolaus/work", root: "/repo", pr: true, ship: false }
  for (const count of [1, 2]) for (const options of [{ noReview: true }, { light: true }, {}]) {
    const definition = compilePlan(plan(count), undefined, delivery, undefined, options)
    const tickets = plan(count).tickets.map((entry) => `t${entry.id}`)
    const reviews = "noReview" in options || ("light" in options && count === 1) ? [] : "light" in options ? ["review"] : ["review-standards", "review-spec"]
    const reports = [...reviews, ...(reviews.length ? ["fix"] : [])]
    validateDefinition(definition)
    expect(definition.nodes.map((entry) => entry.id)).toEqual([...tickets, ...reports, "accept", "pr"])
    expect(getNode(definition, "accept").dependsOn).toEqual(reviews.length ? reports : tickets)
    expect(getNode(definition, "pr").inputs?.map((input) => input.node)).toEqual([...tickets, ...reports])
    if (reviews.length) expect(getNode(definition, "fix").sessionFrom).toBe(count === 1 ? "t01" : undefined)
  }
  const directory = temp()
  for (const routed of [false, true]) {
    const input = plan(1)
    const parsed = parseStartWork("work --light")
    if (!parsed.ok) throw new Error(parsed.error)
    const definition = prepareStartWork({ ...input, tickets: input.tickets.map((ticket) => ({ ...ticket, ...(routed ? { repo: "home" } : {}) })) }, directory, parsed.args,
      [{ name: "home", path: directory, source: { type: "local" } }]).definition
    expect(definition.nodes.map((entry) => entry.id)).toEqual(["t01", "accept"])
  }
})

test("sessionFrom validates transitive ordering and entire shared-session roots without changing fingerprints", () => {
  const work = node("work"), review = node("review", { dependsOn: ["work"], sessionFrom: "work" })
  const fix = node("fix", { dependsOn: ["review"], sessionFrom: "work" })
  validateDefinition(graph([work, review, fix]))
  validateDefinition(graph([work, review, { ...fix, sessionFrom: "review" }]))
  expect(nodeFingerprint(fix)).toBe(nodeFingerprint({ ...fix, sessionFrom: undefined }))
  expect(graphFingerprint(graph([fix]))).toBe(graphFingerprint({ ...graph([{ ...fix, sessionFrom: undefined }]), loop: { review: "review", fix: "work", executorPrompt: "fix", reviewerPrompt: "review", maxRounds: 3, passIncludes: "PASS", failIncludes: "FAIL", reuseSession: false } }))
  for (const entries of [
    [work, node("bad", { sessionFrom: "work" })],
    [work, node("bad", { dependsOn: ["work"], sessionFrom: "absent" })],
    [work, { ...review, kind: "judge" as const }],
    [{ ...work, kind: "judge" as const }, review],
    [work, review, node("side", { dependsOn: ["work"], sessionFrom: "work" })],
    [work, review, { ...fix, sessionFrom: "review" }, node("side", { dependsOn: ["review"], sessionFrom: "work" })],
  ]) expect(() => validateDefinition(graph(entries))).toThrow()
  const definition = expandTemplate({ template: "goal-review", task: "work" })
  for (const fixModel of ["", "invalid"]) expect(() => validateDefinition({ ...definition, loop: { ...definition.loop!, fixModel } })).toThrow("fixModel")
})

type HostSession = { id: string; title?: string; agent: string; model: { providerID: string; id: string; variant?: string }; location: { directory: string }; metadata: Record<string, unknown>; outcome: string; messages: unknown[] }
function nativeHost(directory = "/project") {
  const sessions = new Map<string, HostSession>()
  const calls: { kind: string; input: unknown }[] = []
  const entries = new Map<string, string>()
  let respond = (_session: HostSession, _nudge: boolean) => "current reply"
  const session = {
    create: (input: Omit<HostSession, "id" | "outcome" | "messages">) => Effect.sync(() => {
      const created = { ...input, id: `ses_${sessions.size + 1}`, outcome: "succeeded", messages: [] }
      sessions.set(created.id, created); calls.push({ kind: "create", input }); return created
    }),
    get: ({ sessionID }: { sessionID: string }) => sessions.has(sessionID) ? Effect.succeed(sessions.get(sessionID)!) : Effect.fail(new Error("missing session")),
    context: ({ sessionID }: { sessionID: string }) => Effect.succeed(sessions.get(sessionID)!.messages),
    wait: () => Effect.void,
    list: () => Effect.succeed({ data: [], cursor: {} }),
    interrupt: (input: { sessionID: string }) => Effect.sync(() => { calls.push({ kind: "interrupt", input }); return { interrupted: true } }),
    switchAgent: (input: { sessionID: string; agent: string }) => Effect.sync(() => { sessions.get(input.sessionID)!.agent = input.agent; calls.push({ kind: "agent", input }) }),
    switchModel: (input: { sessionID: string; model: HostSession["model"] }) => Effect.sync(() => { sessions.get(input.sessionID)!.model = input.model; calls.push({ kind: "model", input }) }),
    update: (input: { sessionID: string; title?: string; metadata: Record<string, unknown> }) => Effect.sync(() => { Object.assign(sessions.get(input.sessionID)!, input); calls.push({ kind: "update", input }) }),
    instructions: { entry: {
      put: (input: { sessionID: string; value: string }) => Effect.sync(() => { entries.set(input.sessionID, input.value) }),
      remove: (input: { sessionID: string }) => Effect.sync(() => { entries.delete(input.sessionID) }),
    } },
    prompt: (input: { sessionID: string; id: string; text: string }) => Effect.sync(() => {
      const current = sessions.get(input.sessionID)!
      current.messages.push({ type: "user", id: input.id, text: input.text, time: { created: DateTime.nowUnsafe() } })
      current.messages.push({ type: "assistant", id: `answer_${input.id}`, content: [{ type: "text", text: respond(current, false) }] })
      calls.push({ kind: "prompt", input }); return { id: input.id }
    }),
    synthetic: (input: { sessionID: string; id: string; text: string; metadata: Record<string, unknown> }) => Effect.sync(() => {
      const current = sessions.get(input.sessionID)!
      current.messages.push({ ...input, type: "synthetic", time: { created: DateTime.nowUnsafe() } })
      current.messages.push({ type: "assistant", id: `answer_${input.id}`, content: [{ type: "text", text: respond(current, true) }] })
      calls.push({ kind: "synthetic", input }); return { id: input.id }
    }),
  }
  const ctx = { session, location: { directory }, experimental: { generate: { text: () => Effect.succeed({ text: "VERDICT: PASS" }) } } }
  return { ctx, sessions, calls, entries, respond: (callback: typeof respond) => { respond = callback }, runner: createOpenCodeDagRunner(ctx as never) }
}
const initial = (id: string, token = id): DagRunnerStart => ({ runID: "run", node: node(id), prompt: id, attempt: 1, identity: { token, agent: "quick", model: "test/one" } })
const delivered = async (host: ReturnType<typeof nativeHost>, input: DagRunnerStart) => {
  const raw = await Effect.runPromise(host.runner.start(input))
  const ref = { ...raw, turnMessageID: initialMessageID(input.identity!.token) }
  await Effect.runPromise(host.runner.wait(ref))
  return ref
}

test.each([undefined, "ses_owner"])("native creation stamps only a supplied owner session (%s)", async (ownerSessionID) => {
  const host = nativeHost()
  const ref = await delivered(host, { ...initial("work"), ownerSessionID })
  const metadata = { iolaus_dag_run: "run", iolaus_dag_node: "work", iolaus_dag_attempt: 1, iolaus_execution_token: "work",
    ...(ownerSessionID ? { owner_session_id: ownerSessionID } : {}) }
  expect(host.calls.find((call) => call.kind === "create")?.input).toMatchObject({ metadata })
  expect(host.sessions.get(ref.sessionID)!.metadata).toEqual(metadata)
})

test.each(["reuse", "resume"])("native %s stamps legacy ownership, updates stale ownership and preserves omitted ownership", async (mode) => {
  for (const previousOwner of [undefined, "ses_previous"]) for (const ownerSessionID of [undefined, "ses_owner"]) {
    const host = nativeHost()
    const source = await delivered(host, { ...initial("work"), ownerSessionID: previousOwner })
    const session = host.sessions.get(source.sessionID)!
    session.metadata.unrelated = "preserved"
    if (mode === "resume") session.outcome = "failed"
    const input = { ...initial(mode === "reuse" ? "fix" : "work", "next"), ownerSessionID,
      ...(mode === "reuse" ? { reuseSession: { fromNodeID: "work", ref: source } } : { attempt: 2, continueFrom: source }) }
    const ref = await Effect.runPromise(host.runner.start(input))
    await Effect.runPromise(host.runner.admit!(ref))
    session.outcome = "succeeded"
    expect((await Effect.runPromise(host.runner.wait(ref))).payload).toEqual({ text: "current reply" })
    expect(ref.sessionID).toBe(source.sessionID)
    const expectedOwner = ownerSessionID ?? previousOwner
    const metadata = { iolaus_dag_run: "run", iolaus_dag_node: input.node.id, iolaus_dag_attempt: input.attempt,
      iolaus_execution_token: "next", unrelated: "preserved", ...(expectedOwner ? { owner_session_id: expectedOwner } : {}) }
    expect(host.calls.filter((call) => call.kind === "update")).toEqual([{ kind: "update", input: {
      sessionID: source.sessionID, ...(mode === "reuse" ? { title: "↳ fix" } : {}), metadata,
    } }])
    expect(session.metadata).toEqual(metadata)
    expect(host.calls.filter((call) => call.kind === "create")).toHaveLength(1)
  }
})

test("native reuse switches agent/model, restamps ownership, filters only duplicated inputs and isolates the reply", async () => {
  const host = nativeHost()
  const source = await delivered(host, initial("work"))
  const input: DagRunnerStart = { ...initial("fix", "new"), node: node("fix", { agent: "deep-high", model: "test/two#high", dependsOn: ["work"], sessionFrom: "work" }),
    identity: { token: "new", agent: "deep-high", model: "test/two#high" },
    inputs: '<iolaus-dag-inputs>[{"node":"work","value":"old report"},{"node":"review","value":"blocker"}]</iolaus-dag-inputs>', reuseSession: { fromNodeID: "work", ref: source } }
  const ref = await Effect.runPromise(host.runner.start(input))
  expect(ref.sessionID).toBe(source.sessionID)
  expect(ref.reusedFrom).toEqual({ nodeID: "work", sessionID: source.sessionID, switchedModel: { from: "test/one", to: "test/two#high" }, switchedAgent: { from: "quick", to: "deep-high" } })
  expect(host.sessions.get(ref.sessionID)!.metadata).toMatchObject({ iolaus_dag_run: "run", iolaus_dag_node: "fix", iolaus_dag_attempt: 1, iolaus_execution_token: "new" })
  host.respond(() => "")
  expect((await Effect.runPromise(host.runner.wait(ref))).payload).toEqual({ text: "" })
  expect(host.entries.get(ref.sessionID)).toContain("blocker")
  expect(host.entries.get(ref.sessionID)).not.toContain("old report")
  expect(host.calls.filter((entry) => entry.kind === "create")).toHaveLength(1)
  expect(await Effect.runPromise(host.runner.verifyTurn!(ref, `answer_${ref.turnMessageID}`))).toBe(true)
  expect(await Effect.runPromise(host.runner.verifyTurn!(ref, "answer_msg_work"))).toBe(false)
  host.respond(() => "post-nudge only")
  const nudged = { ...ref, claimNudge: true as const, turnMessageID: "msg_nudge" }
  await Effect.runPromise(host.runner.nudge!(nudged, "verify", "msg_nudge"))
  expect((await Effect.runPromise(host.runner.wait(nudged))).payload).toEqual({ text: "post-nudge only" })
  expect(await Effect.runPromise(host.runner.verifyTurn!(nudged, "answer_msg_nudge"))).toBe(true)
  expect(turnBoundary(host.sessions.get(ref.sessionID)!.messages as never, nudged)).toBeGreaterThan(0)
})

test.each(["missing", "failed", "directory", "messages", "chars", "compactions", "switchModel", "update", "switchAgent", "drift"])("native reuse falls back fresh for %s and retains all source inputs", async (valve) => {
  const host = nativeHost()
  const source = await delivered(host, initial("work"))
  const session = host.sessions.get(source.sessionID)!
  if (valve === "missing") host.sessions.delete(source.sessionID)
  if (valve === "failed") session.outcome = "failed"
  if (valve === "directory") session.location.directory = "/elsewhere"
  if (valve === "messages") session.messages = Array.from({ length: 121 }, () => ({ type: "user", text: "x" }))
  if (valve === "chars") session.messages = [{ type: "user", text: "x".repeat(480_001) }]
  if (valve === "compactions") session.messages.push(...Array.from({ length: 2 }, () => ({ type: "compaction", status: "completed" })))
  if (valve === "drift") session.metadata.iolaus_execution_token = "other"
  const api = { ...host.ctx.session, ...(valve === "switchModel" ? { switchModel: undefined } : {}), ...(valve === "update" ? { update: undefined } : {}), ...(valve === "switchAgent" ? { switchAgent: undefined } : {}) }
  const runner = createOpenCodeDagRunner({ ...host.ctx, session: api } as never)
  const agent = valve === "switchAgent" ? "momus" : "quick"
  const input: DagRunnerStart = { ...initial("fix"), node: node("fix", { agent }), identity: { token: "fix", agent, model: "test/one" }, inputs: '<iolaus-dag-inputs>[{"node":"work","value":"old report"}]</iolaus-dag-inputs>', reuseSession: { fromNodeID: "work", ref: source } }
  const ref = await Effect.runPromise(runner.start(input))
  expect(ref.reusedFrom).toBeUndefined()
  expect(ref.reuseFallback).toBe(["messages", "chars", "compactions"].includes(valve) ? "context_budget_exceeded" : valve === "directory" ? "different_directory" : ["switchModel", "update", "switchAgent"].includes(valve) ? "host_unsupported" : "session_unavailable")
  expect(host.calls.filter((entry) => entry.kind === "create")).toHaveLength(2)
  await Effect.runPromise(runner.admit!(ref))
  expect(host.entries.get(ref.sessionID)).toContain("old report")
})

test.each(["large", "small", "unavailable", "missing", "unknown"])("native reuse resolves target model window (%s)", async (scenario) => {
  const host = nativeHost()
  const source = await delivered(host, initial("work"))
  host.sessions.get(source.sessionID)!.messages.push({ type: "assistant", tokens: { input: 138_000 } })
  const model = { list: () => scenario === "unavailable" ? Effect.fail(new Error("unavailable")) : Effect.succeed({ data: [
    { providerID: "other", id: "two", limit: { context: 1_000_000 } },
    { providerID: "test", id: "one", limit: { context: 200_000 } },
    ...(scenario === "unknown" ? [] : [{ providerID: "test", id: "two", limit: { context: scenario === "large" ? 1_000_000 : 200_000 } }]),
  ] }) }
  const runner = createOpenCodeDagRunner({ ...host.ctx, ...(scenario === "missing" ? {} : { model }) } as never)
  const ref = await Effect.runPromise(runner.start({ ...initial("fix"), node: node("fix", { model: "test/two#high" }),
    identity: { token: "fix", agent: "quick", model: "test/two#high" }, reuseSession: { fromNodeID: "work", ref: source } }))
  expect(ref.reuseFallback).toBe(scenario === "large" ? undefined : "context_budget_exceeded")
  expect(ref.sessionID === source.sessionID).toBe(scenario === "large")
})

function setup(options: Partial<DagControllerOptions> = {}) {
  const directory = temp(), databasePath = join(directory, "state.db"), receipts = new ReceiptStore(databasePath)
  cleanup.push(() => receipts.close())
  const host = nativeHost(directory)
  const effect = createDagController({ directory, databasePath, runner: host.runner, receiptStore: receipts, ...options })
  const controller = promiseController(effect)
  cleanup.push(controller.close)
  let serial = 0
  const record = (sessionID: string, kind: ReceiptKind, category = "test", ok = true) => receipts.record({ sessionID, messageID: `msg_${serial}`, callID: `call_${serial++}`, kind, category, ok, summary: kind === "command" ? "bun test" : '["file.ts"]' })
  return { directory, databasePath, host, effect, controller, receipts, record }
}

test("controller stamps the run owner on local and cross-repository reference/directory children", async () => {
  const foreign = realpathSync(temp())
  const fixture = setup({ resolveReferences: () => Effect.succeed([{ name: "foreign", path: foreign, source: { type: "local" as const } }]) })
  const run = await fixture.controller.create(graph([node("local"), node("reference", { reference: "foreign" }), node("directory", { directory: foreign })]), "ses_owner")
  const done = await fixture.controller.wait(run.runID, "ses_owner")
  expect(done.status).toBe("completed")
  expect(fixture.host.calls.filter((call) => call.kind === "create")).toHaveLength(3)
  for (const entry of done.nodes) {
    const session = fixture.host.sessions.get(entry.execution!.sessionID)!
    expect(session.metadata).toEqual({ owner_session_id: run.ownerSessionID, iolaus_dag_run: run.runID,
      iolaus_dag_node: entry.definition.id, iolaus_dag_attempt: 1, iolaus_execution_token: entry.runtime!.identity.token })
    expect(session.location.directory).toBe(entry.definition.id === "local" ? fixture.directory : foreign)
  }
})

test("controller reuse follows the latest session owner through same-session review and escalates fix models", async () => {
  const fixture = setup()
  const base = expandTemplate({ template: "goal-review", task: "work", executor: "quick", review: "agent", reviewSessionMode: "same-session", gate: false })
  const definition = { ...base, loop: { ...base.loop!, fixModel: "test/two" }, nodes: base.nodes.map((entry) => ({ ...entry, model: "test/one" })) }
  fixture.host.respond((session) => session.metadata.iolaus_dag_node === "review" ? "A blocking defect in authentication remains.\nVERDICT: FAIL" : "VERDICT: PASS")
  const run = await fixture.controller.create(definition, "owner")
  const done = await fixture.controller.wait(run.runID, "owner")
  expect(done.status).toBe("completed")
  expect(fixture.host.sessions.size).toBe(1)
  expect(done.nodes.find((entry) => entry.definition.id === "work1")?.result?.provenance.sessionReusedFrom).toMatchObject({ nodeID: "work", switchedAgent: { from: "momus", to: "quick" }, switchedModel: { from: "test/one", to: "test/two" } })
  expect(getNode(done.definition, "review1").sessionFrom).toBe("work1")
  expect(getNode(done.definition, "review1").prompt).toContain("Delta-Only Re-Review")
  expect((await fixture.controller.snapshot(run.runID, "owner")).events.filter((event) => event.type === "node.session_reused")).toHaveLength(3)
  await fixture.controller.retry(run.runID, "owner", "review1")
  expect((await fixture.controller.wait(run.runID, "owner")).status).toBe("completed")
  expect(fixture.host.sessions.size).toBe(2)
})

test.each(["shadow", "nudge", "off", "capped"])("claim receipt %s settlement is bounded and records real checks", async (mode) => {
  const fixture = setup({ claimReceipt: { mode: mode === "capped" ? "nudge" : mode as "shadow" | "nudge" | "off", maxNudges: 1 } })
  fixture.host.respond((session, nudge) => {
    if (!nudge) fixture.record(session.id, "mutation", "patch")
    else if (mode !== "capped") fixture.record(session.id, "command")
    return "Tests passed."
  })
  const run = await fixture.controller.create(graph([node("work")]), "owner")
  const done = await fixture.controller.wait(run.runID, "owner")
  expect(done.status).toBe("completed")
  const summary = done.nodes[0].result?.provenance.receipt
  expect(summary?.status).toBe(mode === "off" ? undefined : mode === "nudge" ? "verified" : "unverified")
  const events = (await fixture.controller.snapshot(run.runID, "owner")).events
  expect(events.filter((event) => event.type === "node.claim_nudged")).toHaveLength(mode === "nudge" || mode === "capped" ? 1 : 0)
  expect(events.filter((event) => event.type === "node.claim_unverified")).toHaveLength(mode === "shadow" || mode === "capped" ? 1 : 0)
  if (mode === "nudge") expect(summary).toMatchObject({ checksPassed: ["test"], nudges: 1 })
})

test("receipt watermarks isolate reused nodes while nudges keep their own mutation window", async () => {
  const fixture = setup({ claimReceipt: { mode: "shadow", maxNudges: 1 } })
  fixture.host.respond((session) => {
    if (session.metadata.iolaus_dag_node === "work") fixture.record(session.id, "mutation", "patch")
    return "Tests passed."
  })
  const run = await fixture.controller.create(graph([node("work"), node("review", { dependsOn: ["work"], sessionFrom: "work" })]), "owner")
  const done = await fixture.controller.wait(run.runID, "owner")
  expect(done.nodes.map((entry) => entry.result?.provenance.receipt?.status)).toEqual(["unverified", "clean"])
  expect(done.nodes[0].runtime?.receiptWatermark).toBe(0)
  expect(done.nodes[1].runtime?.receiptWatermark).toBeGreaterThan(0)
  expect(fixture.host.sessions.size).toBe(1)
})

test("a skipped source falls back fresh and emits missing_source provenance", async () => {
  const fixture = setup()
  const run = await fixture.controller.create(graph([node("root"), node("source", { dependsOn: ["root"], when: { node: "root", equals: "never" } }), node("next", { dependsOn: ["source"], sessionFrom: "source" })]), "owner")
  const done = await fixture.controller.wait(run.runID, "owner")
  expect(done.nodes[2].result?.provenance.sessionReuseFallback).toBe("missing_source")
  expect((await fixture.controller.snapshot(run.runID, "owner")).events.some((event) => event.type === "node.session_reuse_fallback")).toBe(true)
})

test("same normalized blockers stop early; short bare verdicts still reach the continuation judge", async () => {
  expect(failureSignature("**src/auth.ts:12:4** rejects valid tokens.\nVERDICT: FAIL")).toBe(failureSignature("src/auth.ts:88:2 rejects valid tokens!\nVERDICT: FAIL"))
  expect(failureSignature("VERDICT: FAIL")).toBeUndefined()
  const fixture = setup()
  fixture.host.respond((session) => String(session.metadata.iolaus_dag_node).startsWith("review") ? "Authentication rejects all valid user tokens.\nVERDICT: FAIL" : "work complete")
  const definition = expandTemplate({ template: "goal-review", task: "work", review: "agent", gate: false })
  const run = await fixture.controller.create({ ...definition, nodes: definition.nodes.map((entry) => ({ ...entry, model: "test/one" })) }, "owner")
  const done = await fixture.controller.wait(run.runID, "owner")
  expect(done.status).toBe("failed")
  expect(loopExhausted(done)?.stopReason).toBe("same_failure_signature")
  expect(growLoop(done, "review1")).toBeUndefined()
  expect(done.nodes.map((entry) => entry.definition.id)).toEqual(["work", "review", "work1", "review1"])
  const events = (await fixture.controller.snapshot(run.runID, "owner")).events
  expect(events.slice(-2).map((event) => event.type)).toEqual(["loop.exhausted", "run.failed"])
  expect(noticeFor(events.at(-1)!, done)?.text).toContain("same blocking failure signature")
  const anchored: DagRunRecord = { ...done, definition: { ...done.definition, loop: { ...done.definition.loop!, stopOnRepeat: false } }, nodes: done.nodes.map((entry) => entry.definition.id === "review1" ? { ...entry, result: { ...entry.result!, provenance: { ...entry.result!.provenance, git: { head: "abc123", dirtyHash: "dirty" } } } } : entry) }
  expect(growLoop(anchored, "review1")?.nodes.some((entry) => entry.id === "review-judge")).toBe(true)
  const firstRound = { ...done, definition: { ...definition, nodes: definition.nodes.map((entry) => ({ ...entry, model: "test/one" })) }, nodes: done.nodes.slice(0, 2).map((entry) => ({ ...entry, result: { ...entry.result!, provenance: { ...entry.result!.provenance, git: { head: "abc123", dirtyHash: "dirty" } } } })) }
  expect(getNode(growLoop(firstRound, "review")!, "review1").prompt).toContain("abc123")
})

test.each([true, false])("nudge recovery reconciles its persisted turn without sending twice (delivered=%s)", async (visible) => {
  const entered = Promise.withResolvers<void>()
  let fixture: ReturnType<typeof setup>
  const runner: DagRunnerPromise = {
    async start(input) { return { nodeID: input.node.id, attempt: input.attempt, sessionID: "ses_recover" } },
    async wait() { fixture.record("ses_recover", "mutation", "patch"); return { payload: "Tests passed." } },
    async nudge() { entered.resolve(); return new Promise(() => {}) }, async cancel() {},
  }
  fixture = setup({ runner: runnerFromPromise(runner) })
  const run = await fixture.controller.create(graph([node("work")]), "owner")
  await entered.promise
  const reserved = await fixture.controller.node(run.runID, "owner", "work")
  expect(reserved.runtime?.claimNudge?.phase).toBe("reserved")
  fixture.controller.close()
  let sends = 0
  if (visible) fixture.record("ses_recover", "command")
  const restored = promiseController(createDagController({ directory: fixture.directory, databasePath: fixture.databasePath, receiptStore: fixture.receipts,
    runner: runnerFromPromise({ ...runner, async nudge() { sends++; throw new Error("replayed") }, async reattach(ref) {
      expect(ref.turnMessageID).toBe(reserved.execution?.turnMessageID)
      return visible ? { payload: "Tests passed." } : undefined
    } }) }))
  cleanup.push(restored.close)
  const done = await restored.wait(run.runID, "owner")
  expect(sends).toBe(0)
  expect(done.nodes[0].status).toBe(visible ? "completed" : "interrupted")
  if (visible) expect(done.nodes[0].result?.provenance.receipt).toMatchObject({ status: "verified", nudges: 1 })
  else await expect(restored.retry(run.runID, "owner")).rejects.toThrow("unresolved")
})

test("Flow schema exposes opt-in review, session reuse and loop controls", () => {
  const fixture = setup()
  expect(createDagTool(fixture.effect).input).toMatchObject({ properties: {
    definition: { properties: { nodes: { items: { properties: { sessionFrom: { type: "string", minLength: 1 } } } }, loop: { properties: { reuseSession: { type: "boolean" }, deltaReview: { type: "boolean" }, stopOnRepeat: { type: "boolean" }, fixModel: { type: "string" } } } } },
    template: { properties: { review: { anyOf: [{ type: "boolean" }, { type: "string", enum: ["judge", "agent"] }] }, tier: { enum: ["light", "heavy"] }, fixSessionReuse: { type: "boolean" }, reviewSessionMode: { enum: ["fresh", "same-session"] } } },
  } })
})

test("worktree reuse refuses a different target and creates the target's own session", async () => {
  const root = temp(), directory = join(root, "repo")
  mkdirSync(directory)
  const git = (...args: string[]) => execFileSync("git", args, { cwd: directory, stdio: "ignore" })
  git("init", "-q")
  writeFileSync(join(directory, "file.txt"), "fixture")
  git("add", ".")
  git("-c", "user.name=QA", "-c", "user.email=qa@example.test", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture")
  const host = nativeHost(directory)
  const source = await delivered(host, initial("work"))
  const ref = await Effect.runPromise(host.runner.start({ ...initial("fix"), node: node("fix", { worktree: true }), reuseSession: { fromNodeID: "work", ref: source } }))
  expect(ref.reuseFallback).toBe("different_directory")
  expect(ref.sessionID).not.toBe(source.sessionID)
  expect(ref.directory).toContain("repo-wt/iolaus-run-fix")
})

test("reuse clears stale input entries when the new task has no inputs", async () => {
  const host = nativeHost()
  const source = await delivered(host, { ...initial("work"), inputs: "old entry" })
  expect(host.entries.get(source.sessionID)).toBe("old entry")
  const ref = await delivered(host, { ...initial("fix"), reuseSession: { fromNodeID: "work", ref: source } })
  expect(ref.sessionID).toBe(source.sessionID)
  expect(host.entries.has(source.sessionID)).toBe(false)
})

test("nudges preserve steering receipts and stale pre-steer results cannot settle the post-nudge turn", async () => {
  const waiting = Promise.withResolvers<void>(), stale = Promise.withResolvers<{ payload: string }>()
  let fixture: ReturnType<typeof setup>, nudgeCount = 0
  const observedRequests: string[][] = []
  fixture = setup({ runner: runnerFromPromise({
    async start(input) { return { nodeID: input.node.id, attempt: input.attempt, sessionID: "ses_steered" } },
    async admit() {}, async verify() {},
    async steer(_ref, request) { return { messageID: request.messageID } },
    async nudge(_ref, _text, messageID) { nudgeCount++; fixture.record("ses_steered", "command"); stale.resolve({ payload: "stale before steering" }); return { messageID } },
    async wait(ref, requests) {
      observedRequests.push((requests ?? []).map((request) => request.requestID))
      if (ref.claimNudge) return { payload: "Tests passed. Verified after nudge." }
      if (!requests?.length) { waiting.resolve(); return stale.promise }
      fixture.record(ref.sessionID, "mutation", "patch")
      return { payload: "Tests passed." }
    }, async cancel() {},
  }) })
  const run = await fixture.controller.create(graph([node("work")]), "owner")
  await waiting.promise
  await fixture.controller.steer(run.runID, "owner", "work", "include edge case", "request")
  const done = await fixture.controller.wait(run.runID, "owner")
  expect(nudgeCount).toBe(1)
  expect(done.nodes[0].result?.payload).toBe("Tests passed. Verified after nudge.")
  expect(done.nodes[0].result?.inputRevision).toBe(1)
  expect(done.nodes[0].result?.provenance.receipt?.status).toBe("verified")
  expect((await fixture.controller.snapshot(run.runID, "owner")).steering?.[0].state).toBe("delivered")
  expect(observedRequests).toEqual([[], ["request"], []])
})

test("a question asked during a nudge resumes on its question marker, not the old nudge", async () => {
  const parked = Promise.withResolvers<void>()
  let fixture: ReturnType<typeof setup>
  fixture = setup({ onEvent: (event) => { if (event.type === "node.input_parked") parked.resolve() }, runner: runnerFromPromise({
    async start(input) { return { nodeID: input.node.id, attempt: input.attempt, sessionID: "ses_ask" } },
    async verifyTurn() { return true },
    async nudge(_ref, _text, messageID) { return { messageID } },
    async reply(ref, question) {
      expect(ref.claimNudge).toBeUndefined()
      expect(ref.questionID).toBe(question.questionID)
      return { messageID: question.continuationMessageID }
    },
    async wait(ref) {
      if (ref.questionID) { fixture.record(ref.sessionID, "command"); return { payload: "Tests passed." } }
      if (ref.claimNudge) {
        await fixture.controller.ask({ runID, nodeID: "work", sessionID: ref.sessionID, token: ref.identity!.token, directory: fixture.directory, messageID: "assistant_nudge", callID: "ask", question: "Which test target?" })
        return { payload: "" }
      }
      fixture.record(ref.sessionID, "mutation", "patch")
      return { payload: "Tests passed." }
    }, async cancel() {},
  }) })
  let runID: string
  const run = await fixture.controller.create(graph([node("work")]), "owner")
  runID = run.runID
  await parked.promise
  const question = (await fixture.controller.node(runID, "owner", "work")).question!
  await fixture.controller.reply(runID, "owner", "work", "unit tests", "owner", question.questionID)
  const done = await fixture.controller.wait(runID, "owner")
  expect(done.nodes[0].result?.provenance.receipt).toMatchObject({ status: "verified", nudges: 1 })
})

test("an admitted but undelivered nudge is interrupted and cannot replay through retry or amend", async () => {
  let fixture: ReturnType<typeof setup>, sent = 0
  fixture = setup({ runner: runnerFromPromise({
    async start(input) { return { nodeID: input.node.id, attempt: input.attempt, sessionID: "ses_undelivered" } },
    async nudge(_ref, _text, messageID) { sent++; return { messageID } },
    async wait(ref) {
      if (ref.claimNudge) throw new DagRunnerError({ message: "claim_nudge_delivery_unresolved: marker missing", nonRetryable: true })
      fixture.record(ref.sessionID, "mutation", "patch")
      return { payload: "Tests passed." }
    }, async cancel() {},
  }) })
  const definition = graph([node("work", { maxAttempts: 3 })])
  const run = await fixture.controller.create(definition, "owner")
  const done = await fixture.controller.wait(run.runID, "owner")
  expect(done.nodes[0].status).toBe("interrupted")
  expect(sent).toBe(1)
  await expect(fixture.controller.retry(run.runID, "owner")).rejects.toThrow("unresolved")
  await expect(fixture.controller.amend(run.runID, "owner", definition)).rejects.toThrow("unresolved")
})

test("model continuation retains the receipt window and the node's spent nudge budget", async () => {
  let fixture: ReturnType<typeof setup>, sent = 0
  fixture = setup({ runner: runnerFromPromise({
    continues: true,
    async start(input) { return { nodeID: input.node.id, attempt: input.attempt, sessionID: input.continueFrom?.sessionID ?? "ses_continue" } },
    async nudge(_ref, _text, messageID) { sent++; return { messageID } },
    async wait(ref) {
      if (ref.claimNudge) throw new DagRunnerError({ message: "model failed", model: true })
      if (ref.attempt === 1) fixture.record(ref.sessionID, "mutation", "patch")
      return { payload: "Tests passed." }
    }, async cancel() {},
  }) })
  const run = await fixture.controller.create(graph([node("work", { fallbackModels: ["test/two"] })]), "owner")
  const done = await fixture.controller.wait(run.runID, "owner")
  expect(done.status).toBe("completed")
  expect(done.nodes[0].attempt).toBe(2)
  expect(done.nodes[0].runtime).toMatchObject({ receiptWatermark: 0, claimNudges: 1 })
  expect(done.nodes[0].result?.provenance.receipt).toMatchObject({ status: "unverified", nudges: 1 })
  expect(sent).toBe(1)
})

test("judge and observed results do not trigger claim nudges; cancellation deduplicates shared sessions", async () => {
  const both = Promise.withResolvers<void>()
  let starts = 0, cancelled = 0, nudged = 0
  const fixture = setup({ runner: runnerFromPromise({
    async start(input) { if (++starts === 2) both.resolve(); return { nodeID: input.node.id, attempt: input.attempt, sessionID: "ses_shared" } },
    async wait() { return new Promise(() => {}) },
    async nudge(_ref, _text, messageID) { nudged++; return { messageID } },
    async cancel() { cancelled++ },
  }) })
  const run = await fixture.controller.create(graph([node("one"), node("two")]), "owner")
  await both.promise
  await fixture.controller.cancel(run.runID, "owner")
  expect(cancelled).toBe(1)
  const observed = await Effect.runPromise(fixture.effect.observe({ ownerSessionID: "owner", sessionID: "ses_observed", agent: "quick", title: "observed", prompt: "work" }))
  fixture.record("ses_observed", "mutation", "patch")
  await Effect.runPromise(fixture.effect.observed(observed.runID, observed.nodeID, { status: "completed", text: "Tests passed." }))
  expect((await fixture.controller.node(observed.runID, "owner", observed.nodeID)).result?.provenance.receipt).toBeUndefined()
  expect(nudged).toBe(0)
  const judge = setup()
  const judged = await judge.controller.create(graph([node("review", { kind: "judge" })]), "owner")
  expect((await judge.controller.wait(judged.runID, "owner")).nodes[0].result?.provenance.receipt).toBeUndefined()
})
