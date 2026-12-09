import { afterEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DateTime, Effect, Queue, Stream } from "effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import { createDagAskTool, flowChildContext, registerDagQuestionGuard } from "../src/dag/ask"
import { createDagController, type DagControllerOptions } from "../src/dag/controller"
import { createHostPromptObserver } from "../src/dag/host-prompts"
import { noticeFor } from "../src/dag/notices"
import { expandTemplate } from "../src/dag/templates"
import { promiseController } from "../src/dag/promise"
import { dagView } from "../src/dag/register-rpc"
import { DagViewSchema, type HostPromptChanged } from "../src/dag/rpc"
import { composePrompt, createOpenCodeDagRunner, runnerFromPromise, turnIdentity, type DagRunnerPromise } from "../src/dag/runner"
import { nodeWorktree } from "../src/dag/worktree"
import { DagStore, DagWriteConflict } from "../src/dag/store"
import type { DagAsk, DagDefinition, DagEvent, DagNotice, DagQuestion, DagSteerRequest, JsonValue } from "../src/dag/types"

const graph: DagDefinition = { name: "Questions", maxParallel: 1, nodes: [
  { id: "child", agent: "quick", model: "test/model", prompt: "Do the work", dependsOn: [] },
  { id: "consumer", agent: "quick", model: "test/model", prompt: "Use the result", dependsOn: ["child"], inputs: [{ node: "*" }] },
] }
const runEffect = Effect.runPromise
const disposers: Array<() => void> = []
const pending = () => new Promise<never>(() => undefined)
const barrier = <Value>() => Promise.withResolvers<Value>()

afterEach(() => { while (disposers.length) disposers.pop()!() })

function workspace() {
  const directory = mkdtempSync(join(tmpdir(), "iolaus-questions-"))
  disposers.push(() => rmSync(directory, { recursive: true, force: true }))
  return { directory, databasePath: join(directory, "iolaus.db") }
}

function harness(existing = workspace(), overrides: Partial<DagRunnerPromise> = {}, options: Partial<DagControllerOptions> = {}) {
  const initial = barrier<{ payload: JsonValue }>(), resumed = barrier<{ payload: JsonValue }>()
  const waiting = barrier<void>(), resumedWaiting = barrier<void>(), parked = barrier<DagEvent>(), finished = barrier<DagEvent>()
  const sent: DagQuestion[] = [], cancelled: string[] = [], started: string[] = []
  const runner: DagRunnerPromise = {
    async start(input) { started.push(composePrompt(input)); return { nodeID: input.node.id, attempt: input.attempt, sessionID: `ses_${input.node.id}`, directory: existing.directory } },
    async verify() { return undefined },
    async verifyTurn(ref, assistantID) { return ref.questionID ? assistantID !== "old-assistant" : assistantID === "old-assistant" },
    async wait(ref) {
      if (ref.nodeID === "consumer") return { payload: "consumed" }
      if (ref.questionID) { resumedWaiting.resolve(); return resumed.promise }
      waiting.resolve(); return initial.promise
    },
    async reply(_ref, question) { sent.push(question); return { messageID: question.continuationMessageID } },
    async cancel(ref) { cancelled.push(ref.sessionID) },
    ...overrides,
  }
  const effect = createDagController({ ...existing, runner: runnerFromPromise(runner), ...options, onEvent(event, owner) {
    if (event.type === "node.input_parked") parked.resolve(event)
    if (event.type === "node.input_resumed") finished.resolve(event)
    return options.onEvent?.(event, owner)
  } })
  const controller = promiseController(effect)
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    const index = disposers.indexOf(close)
    if (index >= 0) disposers.splice(index, 1)
    controller.close()
  }
  disposers.push(close)
  const create = async (definition = graph) => {
    const run = await controller.create(definition, "owner")
    await waiting.promise
    const node = await controller.node(run.runID, "owner", "child")
    const input: DagAsk = { runID: run.runID, nodeID: "child", token: node.execution!.identity!.token, sessionID: node.execution!.sessionID,
      directory: existing.directory, messageID: "old-assistant", callID: "ask-1", question: " Which environment? " }
    return { run, input }
  }
  return { ...existing, effect, controller, create, initial, resumed, parked, finished, resumedWaiting, sent, cancelled, started, close }
}

test("early competing replies choose one winner, freeze the old turn, and reuse one session and attempt", async () => {
  const host = harness()
  const { run, input } = await host.create()
  const question = await host.controller.ask(input)
  expect((await host.controller.ask(input)).questionID).toBe(question.questionID)
  expect(question.question).toBe("Which environment?")
  await expect(host.controller.ask({ ...input, question: "Different text" })).rejects.toThrow("already recorded a different question")
  await expect(host.controller.ask({ ...input, callID: "other" })).rejects.toThrow("already pending")
  await expect(runEffect(host.effect.guardChildTool(input, input.messageID, "question", "native"))).rejects.toThrow("call iolaus_ask instead")
  const [owner, user] = await Promise.allSettled([
    host.controller.reply(run.runID, "owner", "child", " local ", "owner", question.questionID),
    host.controller.reply(run.runID, "owner", "child", "staging", "user", question.questionID, run.generation),
  ])
  expect(owner.status).toBe("fulfilled")
  expect(user).toMatchObject({ status: "rejected", reason: { message: expect.stringContaining("question_already_answered") } })
  expect(await host.controller.reply(run.runID, "owner", "child", "local", "user", question.questionID)).toMatchObject({ status: "already_answered", answered_by: "owner" })
  await expect(runEffect(host.effect.guardChildTool(input, input.messageID, "patch", "mutate"))).rejects.toThrow("End this turn")
  expect((await host.controller.node(run.runID, "owner", "child")).status).toBe("running")
  expect(host.sent).toEqual([])
  host.initial.resolve({ payload: "stale preliminary text" })
  await host.resumedWaiting.promise
  expect(host.sent.map((item) => item.answer)).toEqual(["local"])
  const current = await host.controller.node(run.runID, "owner", "child")
  expect(current).toMatchObject({ attempt: 1, status: "running", execution: { sessionID: input.sessionID, identity: { token: input.token } } })
  await expect(runEffect(host.effect.guardChildTool(input, "old-assistant", "shell", "old"))).rejects.toThrow("does not belong")
  host.resumed.resolve({ payload: "only the final result" })
  expect((await host.controller.wait(run.runID, "owner")).status).toBe("completed")
  expect(host.started[1]).toContain("only the final result")
  expect(host.started[1]).not.toContain("stale preliminary text")
  const snapshot = await host.controller.snapshot(run.runID, "owner")
  expect(snapshot.events.filter((event) => event.type === "node.waiting_input")).toHaveLength(1)
  expect(snapshot.events.filter((event) => event.type === "node.input_replied")).toHaveLength(1)
  expect(snapshot.events.filter((event) => event.type === "node.input_resumed")).toHaveLength(1)
})

test("parked children release a parallel slot; retry, amend, and steer cannot bypass the question", async () => {
  const host = harness()
  const { run, input } = await host.create({ ...graph, nodes: [graph.nodes[0]!, { ...graph.nodes[1]!, dependsOn: [], inputs: [] }] })
  const question = await host.controller.ask(input)
  await expect(host.controller.steer(run.runID, "owner", "child", "new scope", "steer")).rejects.toThrow("use reply")
  await expect(host.controller.reply(run.runID, "not-owner", "child", "bad", "user", question.questionID)).rejects.toThrow("question_not_owned")
  await expect(host.controller.reply(run.runID, "owner", "child", "bad", "user", question.questionID, 99)).rejects.toThrow("stale_generation")
  host.initial.resolve({ payload: "" })
  await host.parked.promise
  expect((await host.controller.node(run.runID, "owner", "child")).status).toBe("waiting_input")
  await expect(host.controller.retry(run.runID, "owner", "child")).rejects.toThrow("Retry requires")
  await expect(host.controller.amend(run.runID, "owner", graph)).rejects.toThrow("Cannot amend")
  host.resumed.resolve({ payload: "final" })
  await host.controller.reply(run.runID, "owner", "child", "local", "user", question.questionID)
  const done = await host.controller.wait(run.runID, "owner")
  expect(done.status).toBe("completed")
  expect(host.started).toHaveLength(2)
  expect(done.nodes.map((node) => node.attempt)).toEqual([1, 1])
  await expect(host.controller.retry(run.runID, "owner", "child")).rejects.toThrow("answered")
})

test("a resumed ask can win before its predecessor's receipt and old question IDs cannot answer it", async () => {
  const sending = barrier<DagQuestion>(), receipt = barrier<void>()
  let sent = 0
  const host = harness(undefined, {
    async reply(_ref, question) { if (++sent === 1) { sending.resolve(question); await receipt.promise }; return { messageID: question.continuationMessageID } },
  })
  const { run, input } = await host.create()
  const first = await host.controller.ask(input)
  host.initial.resolve({ payload: "" })
  await host.parked.promise
  await host.controller.reply(run.runID, "owner", "child", "local", "user", first.questionID)
  await sending.promise
  await expect(host.controller.ask({ ...input, callID: "stale" })).rejects.toThrow("not from the admitted Flow turn")
  const second = await host.controller.ask({ ...input, messageID: "second-assistant", callID: "ask-2", question: "Which region?" })
  expect(second.questionID).not.toBe(first.questionID)
  await expect(host.controller.reply(run.runID, "owner", "child", "west", "owner")).rejects.toThrow("question_id_required")
  await expect(host.controller.reply(run.runID, "owner", "child", "west", "owner", first.questionID)).rejects.toThrow("question_already_answered")
  await host.controller.reply(run.runID, "owner", "child", "west", "user", second.questionID)
  receipt.resolve()
  host.resumed.resolve({ payload: "final" })
  expect((await host.controller.wait(run.runID, "owner")).status).toBe("completed")
  expect(sent).toBe(2)
})

test.each([false, true])("reloading preserves an open question (parked=%s)", async (alreadyParked) => {
  const firstHost = harness()
  const { run, input } = await firstHost.create()
  const question = await firstHost.controller.ask(input)
  if (alreadyParked) { firstHost.initial.resolve({ payload: "" }); await firstHost.parked.promise }
  firstHost.close()
  const host = harness(firstHost, { async reattach() { return { payload: "stale pre-reload text" } } })
  if (!alreadyParked) await host.parked.promise
  expect((await host.controller.node(run.runID, "owner", "child")).question?.questionID).toBe(question.questionID)
  await host.controller.reply(run.runID, "owner", "child", "local", "owner", question.questionID)
  await host.resumedWaiting.promise
  host.resumed.resolve({ payload: "after reload" })
  expect((await host.controller.wait(run.runID, "owner")).status).toBe("completed")
  expect(host.sent).toHaveLength(1)
  expect(host.started).toHaveLength(1)
  expect(host.started[0]).not.toContain("stale pre-reload text")
})

test.each([false, true])("reserved reply is reconciled without resend after reload (marker=%s)", async (visible) => {
  const sending = barrier<DagQuestion>()
  const firstHost = harness(undefined, { async reply(_ref, question) { sending.resolve(question); return pending() } })
  const { run, input } = await firstHost.create()
  const question = await firstHost.controller.ask(input)
  firstHost.initial.resolve({ payload: "" })
  await firstHost.parked.promise
  await firstHost.controller.reply(run.runID, "owner", "child", "local", "owner", question.questionID)
  await sending.promise
  firstHost.close()
  const host = harness(firstHost, { async reattach() { return visible ? { payload: "recovered" } : undefined }, async verifyTurn() { return visible } })
  const done = await host.controller.wait(run.runID, "owner")
  const snapshot = await host.controller.snapshot(run.runID, "owner")
  expect(done.status).toBe(visible ? "completed" : "failed")
  expect(snapshot.questions?.[0]).toMatchObject({ phase: visible ? "admitted" : "unresolved", answer: "local" })
  expect(host.sent).toHaveLength(0)
  if (!visible) {
    expect(done.nodes[0]!.error).toContain("question_delivery_unresolved")
    expect(done.nodes[1]!.status).toBe("blocked")
  }
})

test("reload finds a committed early answer before park and schedules it once after reattach", async () => {
  const first = harness()
  const { run, input } = await first.create()
  const question = await first.controller.ask(input)
  await first.controller.reply(run.runID, "owner", "child", "before crash", "user", question.questionID)
  expect(first.sent).toHaveLength(0)
  first.close()
  const recovered = harness(first, { async reattach() { return { payload: "discard me" } } })
  await recovered.resumedWaiting.promise
  expect(recovered.sent).toHaveLength(1)
  expect(recovered.sent[0]).toMatchObject({ answer: "before crash", answeredBy: "user" })
  recovered.resumed.resolve({ payload: "final" })
  expect((await recovered.controller.wait(run.runID, "owner")).status).toBe("completed")
})

test("an admitted answer reattaches to its turn, not the original prompt", async () => {
  const first = harness()
  const { run, input } = await first.create()
  const question = await first.controller.ask(input)
  await first.controller.reply(run.runID, "owner", "child", "local", "user", question.questionID)
  first.initial.resolve({ payload: "not a result" })
  await first.resumedWaiting.promise
  first.close()
  const next = harness(first, { async reattach(ref) {
    expect(ref.questionID).toBe(question.questionID)
    expect(ref.turnMessageID).toBe(question.continuationMessageID)
    return { payload: "reconciled result" }
  } })
  expect((await next.controller.wait(run.runID, "owner")).nodes[0]?.result?.payload).toBe("reconciled result")
  expect(next.sent).toHaveLength(0)
})

test("launch publishes its ref and admission despite two SQLite revision conflicts without sending twice", async () => {
  const home = workspace()
  const other = new DagStore(home.databasePath, home.directory)
  disposers.push(() => other.close())
  const conflicts: string[] = []
  let beforeCommit: (() => void) | undefined
  let starts = 0, admissions = 0
  const inject = (runID: string, phase: string) => {
    beforeCommit = () => {
      const latest = other.getRun(runID)!
      other.saveRun({ ...latest, updatedAt: latest.updatedAt + 1 })
      conflicts.push(phase)
    }
  }
  let runID: string
  const host = harness(home, {
    async start(input) {
      starts++
      runID = input.runID!
      inject(runID, "start")
      return { nodeID: input.node.id, attempt: input.attempt, sessionID: "ses_child" }
    },
    async admit(ref) {
      admissions++
      expect(other.getRun(runID)?.nodes[0]).toMatchObject({ status: "running", execution: { sessionID: ref.sessionID } })
      expect(other.events(runID).filter((event) => event.type === "node.started")).toHaveLength(1)
      inject(runID, "admission")
    },
  }, { now() {
    const write = beforeCommit
    beforeCommit = undefined
    write?.()
    return Date.now()
  } })
  const run = await host.controller.create({ ...graph, nodes: [graph.nodes[0]!] }, "owner")
  host.initial.resolve({ payload: "prompt sent once" })
  const done = await host.controller.wait(run.runID, "owner")
  expect([starts, admissions]).toEqual([1, 1])
  expect(conflicts).toEqual(["start", "admission"])
  expect(done.nodes[0]).toMatchObject({ status: "completed", runtime: { initial: "admitted" }, result: { payload: "prompt sent once" } })
}, 1500)

test("settlement publishes one result and completion event after a concurrent SQLite write during verification", async () => {
  const verifying = barrier<void>(), verified = barrier<void>()
  let beforePublish: (() => void) | undefined
  const host = harness(undefined, { async verify() { verifying.resolve(); await verified.promise } }, { now() {
    const write = beforePublish
    beforePublish = undefined
    write?.()
    return Date.now()
  } })
  const { run } = await host.create({ ...graph, nodes: [graph.nodes[0]!] })
  const other = new DagStore(host.databasePath, host.directory)
  disposers.push(() => other.close())
  host.initial.resolve({ payload: "finished while verifying" })
  await verifying.promise
  const bumpRevision = () => {
    const concurrent = other.getRun(run.runID)!
    other.saveRun({ ...concurrent, updatedAt: concurrent.updatedAt + 1 })
  }
  bumpRevision()
  beforePublish = bumpRevision
  verified.resolve()
  const done = await host.controller.wait(run.runID, "owner")
  expect(beforePublish).toBeUndefined()
  expect(done).toMatchObject({ status: "completed", nodes: [{ status: "completed", result: { payload: "finished while verifying" } }] })
  expect(other.events(run.runID).filter((event) => event.type === "node.completed")).toHaveLength(1)
  expect(other.events(run.runID).filter((event) => event.type === "run.completed")).toHaveLength(1)
}, 1500)

test("owner recovery reattaches a reply turn promoted by a worktree ask before recovery is ready", async () => {
  const home = workspace(), child = workspace()
  const sending = barrier<DagQuestion>(), ready = barrier<void>()
  const first = harness(home, {
    async start(input) { return { nodeID: input.node.id, attempt: input.attempt, sessionID: "ses_child", directory: child.directory } },
    async reply(_ref, question) { sending.resolve(question); return pending() },
  })
  const { run, input } = await first.create({ ...graph, nodes: [graph.nodes[0]!] })
  const identity = { ...input, directory: child.directory }
  const initial = await first.controller.ask(identity)
  first.initial.resolve({ payload: "not a result" })
  await first.parked.promise
  await first.controller.reply(run.runID, "owner", "child", "local", "user", initial.questionID)
  await sending.promise
  first.close()
  const foreign = harness({ ...child, databasePath: home.databasePath })
  const refs: unknown[] = []
  const owner = harness(home, { async reattach(ref) { refs.push(ref); return { payload: "not a result either" } } },
    { recoveryReady: Effect.promise(() => ready.promise) })
  expect((await owner.controller.node(run.runID, "owner", "child")).status).toBe("starting")
  const next = await foreign.controller.ask({ ...identity, messageID: "second-assistant", callID: "ask-2", question: "Which region?" })
  expect((await owner.controller.node(run.runID, "owner", "child")).status).toBe("running")
  ready.resolve()
  expect((await owner.parked.promise).payload).toMatchObject({ questionID: next.questionID })
  expect(refs).toEqual([expect.objectContaining({ sessionID: input.sessionID, identity: expect.objectContaining({ token: input.token }), turnMessageID: initial.continuationMessageID })])
  expect((await owner.controller.node(run.runID, "owner", "child"))).toMatchObject({ status: "waiting_input", question: { questionID: next.questionID } })
  expect(owner.sent).toEqual([])
  await owner.controller.reply(run.runID, "owner", "child", "west", "user", next.questionID)
  owner.resumed.resolve({ payload: "final result" })
  const done = await owner.controller.wait(run.runID, "owner")
  expect(done.nodes[0]).toMatchObject({ status: "completed", attempt: 1, execution: { sessionID: input.sessionID, turnMessageID: next.continuationMessageID }, result: { payload: "final result" } })
  expect(owner.sent.map((question) => question.questionID)).toEqual([next.questionID])
}, 1500)

test("worktree child tool calls write through the owning controller and reject directory drift", async () => {
  const owner = workspace(), child = workspace()
  const main = harness(owner, { async start(input) { return { nodeID: input.node.id, attempt: input.attempt, sessionID: "ses_child", directory: child.directory } } })
  const foreign = harness({ ...child, databasePath: owner.databasePath })
  const { run, input } = await main.create({ ...graph, nodes: [{ ...graph.nodes[0]!, worktree: true }] })
  const question = await foreign.controller.ask({ ...input, directory: child.directory })
  expect((await main.controller.snapshot(run.runID, "owner")).questions).toEqual([question])
  await expect(runEffect(foreign.effect.guardChildTool({ ...input, directory: child.directory }, input.messageID, "read", "read"))).rejects.toThrow("End this turn")
  await expect(foreign.controller.snapshot(run.runID, "owner")).rejects.toThrow("Unknown Iolaus DAG run")
  expect((await main.controller.cancel(run.runID, "owner")).status).toBe("cancelled")
})

test("legacy worktree executions without a stored directory accept their assigned worktree only", async () => {
  const owner = workspace()
  execFileSync("git", ["init", "--quiet", owner.directory])
  const host = harness(owner, {
    async start(input) { return { nodeID: input.node.id, attempt: input.attempt, sessionID: "ses_legacy" } },
  })
  const { run, input } = await host.create({ ...graph, nodes: [{ ...graph.nodes[0]!, worktree: true }] })
  expect((await host.controller.node(run.runID, "owner", "child")).execution?.directory).toBeUndefined()
  const assigned = nodeWorktree(owner.directory, run.runID, "child").path
  const guard = (directory: string) => runEffect(host.effect.guardChildTool({ ...input, directory }, input.messageID, "read", "read"))
  await expect(guard(assigned)).resolves.toBeUndefined()
  await expect(guard(owner.directory)).rejects.toThrow(`expected ${assigned}, got ${owner.directory}`)
})

test.each([true, false])("directory drift fails closed for a known child with an open question (owner loaded=%s)", async (ownerLoaded) => {
  const owner = workspace(), child = workspace()
  const main = harness(owner, { async start(input) { return { nodeID: input.node.id, attempt: input.attempt, sessionID: "ses_child", directory: child.directory } } })
  const foreign = harness({ ...child, databasePath: owner.databasePath })
  const { input } = await main.create()
  const identity = { ...input, directory: child.directory }
  if (!ownerLoaded) main.close()
  const guard = (target: DagAsk) => runEffect(foreign.effect.guardChildTool(target, input.messageID, "read", "read"))
  await expect(guard(input)).rejects.toThrow("Execution directory drift for child")
  await foreign.controller.ask(identity)
  const unrelated = { ...input, sessionID: "ses_unrelated" }
  expect(await runEffect(foreign.effect.activeChild(unrelated))).toBeUndefined()
  expect(await guard(unrelated)).toBeUndefined()
  await expect(guard(input)).rejects.toThrow(`expected ${child.directory}, got ${owner.directory}`)
  await expect(foreign.controller.ask(input)).rejects.toThrow("Execution directory drift for child")
  const tools = { iolaus_ask: {}, read: {}, question: {} }
  const session = { get: () => Effect.succeed({ id: input.sessionID, location: { directory: input.directory },
    metadata: { iolaus_dag_run: input.runID, iolaus_dag_node: input.nodeID, iolaus_execution_token: input.token } }) }
  expect(await runEffect(flowChildContext(foreign.effect, session as never, { sessionID: input.sessionID, tools } as never)))
    .toEqual({ scheduledChild: true, askAvailable: false, drainingQuestion: false, directoryDrift: expect.stringContaining("Execution directory drift for child") })
  expect(Object.keys(tools)).toEqual([])
})

test("a worktree controller can park a verified question before the owner reloads", async () => {
  const owner = workspace(), child = workspace()
  const first = harness(owner, { async start(input) { return { nodeID: input.node.id, attempt: input.attempt, sessionID: "ses_child", directory: child.directory } } })
  const { run, input } = await first.create({ ...graph, nodes: [graph.nodes[0]!] })
  first.close()
  const sent = barrier<string>()
  const wakes: string[] = []
  const notifier = {
    send: (notice: DagNotice) => Effect.sync(() => { if (notice.resume) wakes.push(notice.ownerSessionID); sent.resolve(notice.eventID); return { messageID: notice.messageID } }),
    reconcile: () => Effect.succeed(undefined),
  }
  const foreign = harness({ ...child, databasePath: owner.databasePath }, {}, { notifier })
  const identity = { ...input, directory: child.directory }
  const guard = (tool: string, call = "other") => runEffect(foreign.effect.guardChildTool(identity, input.messageID, tool, call))
  await guard("read")
  await expect(guard("question")).rejects.toThrow("call iolaus_ask instead")
  await expect(foreign.controller.ask({ ...identity, messageID: "wrong-turn" })).rejects.toThrow("not from the admitted Flow turn")
  const question = await foreign.controller.ask(identity)
  expect(await foreign.controller.ask(identity)).toEqual(question)
  await guard("iolaus_ask", input.callID)
  await expect(guard("read")).rejects.toThrow("End this turn")
  expect(await runEffect(foreign.effect.activeChild(identity))).toMatchObject({ owned: false, node: { question } })
  const reader = new DagStore(owner.databasePath, owner.directory)
  disposers.push(() => reader.close())
  const eventID = await sent.promise
  expect(reader.events(run.runID).filter((event) => event.type === "node.waiting_input")).toEqual([expect.objectContaining({ eventID })])
  expect(reader.notice(eventID)).toMatchObject({ ownerSessionID: "owner", resume: true, state: "admitted" })
  const recovered = harness(owner, { async reattach(ref) { expect(ref.sessionID).toBe(identity.sessionID); return { payload: "stale" } } }, { notifier })
  await recovered.parked.promise
  expect(wakes).toEqual(["owner"])
  expect((await recovered.controller.node(run.runID, "owner", "child"))).toMatchObject({ status: "waiting_input", question: { questionID: question.questionID } })
  await recovered.controller.reply(run.runID, "owner", "child", "local", "user", question.questionID)
  await recovered.resumedWaiting.promise
  await expect(guard("read")).rejects.toThrow("does not belong")
  recovered.resumed.resolve({ payload: "final" })
  expect((await recovered.controller.wait(run.runID, "owner")).nodes[0]).toMatchObject({ status: "completed", attempt: 1, execution: { sessionID: identity.sessionID }, result: { payload: "final" } })
  expect(recovered.started).toEqual([])
  expect(recovered.sent).toHaveLength(1)
})

test.each([
  { name: "compacted initial turn", resumed: false, delivered: true, compactedAt: 30, succeeds: true },
  { name: "compacted reply", resumed: true, delivered: true, compactedAt: 30, succeeds: true },
  { name: "undelivered reply with earlier compaction", resumed: true, delivered: false, compactedAt: 15, succeeds: false },
  { name: "observed reply with only an earlier compaction visible", resumed: true, delivered: true, compactedAt: 15, succeeds: false },
  { name: "missing initial marker without compaction", resumed: false, delivered: false, compactedAt: undefined, succeeds: false },
])("$name fences the context, tool proof, finish and recovery", async ({ resumed, delivered, compactedAt, succeeds }) => {
  const host = harness()
  const { run, input } = await host.create({ ...graph, nodes: [graph.nodes[0]!] })
  const initial = (await host.controller.node(run.runID, "owner", "child")).execution!
  const clock = (at: number) => ({ created: DateTime.makeUnsafe(at) })
  const initialMessage = { type: "user", id: initial.turnMessageID, time: clock(10) }
  let messages: unknown[] = [initialMessage]
  const session = {
    get: () => Effect.succeed({ id: input.sessionID, outcome: "succeeded", agent: "quick", model: { providerID: "test", id: "model" },
      location: { directory: input.directory }, metadata: { iolaus_dag_run: run.runID, iolaus_dag_node: input.nodeID, iolaus_execution_token: input.token } }),
    context: () => Effect.sync(() => messages), wait: () => Effect.void, list: () => Effect.succeed({ data: [], cursor: {} }),
  }
  const context = async () => {
    const tools = { iolaus_ask: {}, read: {}, question: {} }
    const result = await runEffect(flowChildContext(host.effect, session as never, { sessionID: input.sessionID, tools, messages: [] } as never))
    return { tools, result }
  }
  if (delivered || resumed) expect(Object.keys((await context()).tools)).toEqual(["iolaus_ask", "read"])
  if (resumed) {
    const question = await host.controller.ask(input)
    await host.controller.reply(run.runID, "owner", "child", "local", "user", question.questionID)
    host.initial.resolve({ payload: "ignored" })
    await host.resumedWaiting.promise
    if (delivered) {
      messages = [{ type: "synthetic", id: question.continuationMessageID, time: clock(20), metadata: { iolaus_input_question: question.questionID, iolaus_execution_token: input.token } }]
      expect(Object.keys((await context()).tools)).toEqual(["iolaus_ask", "read"])
    }
  }
  const ref = (await host.controller.node(run.runID, "owner", "child")).execution!
  const restartedStore = new DagStore(host.databasePath, host.directory)
  disposers.push(() => restartedStore.close())
  expect(restartedStore.turnDeliveredAt(turnIdentity(ref)!)).toBe(delivered ? resumed ? 20 : 10 : undefined)
  const runner = createOpenCodeDagRunner({ session, location: { directory: host.directory }, experimental: {} } as never, (turn) => restartedStore.turnDeliveredAt(turn))
  const response = (id: string, text: string) => ({ type: "assistant", id, content: [{ type: "text", text }] })
  messages = [response("stale", "stale pre-compaction text"), ...(compactedAt === undefined ? [] : [{ type: "compaction", status: "completed", time: clock(compactedAt) }]),
    response("next", succeeds ? "post-compaction answer" : "stale pre-reply text")]
  expect(await runEffect(runner.verifyTurn!(ref, "stale"))).toBe(false)
  expect(await runEffect(runner.verifyTurn!(ref, "next"))).toBe(succeeds)
  const observed = await context()
  expect(observed.result.drainingQuestion).toBe(!succeeds)
  expect(Object.keys(observed.tools)).toEqual(succeeds ? ["iolaus_ask", "read"] : [])
  if (succeeds) {
    const expected = { payload: { text: "post-compaction answer" } }
    expect(await runEffect(runner.wait(ref))).toEqual(expected)
    expect(await runEffect(runner.reattach(ref))).toEqual(expected)
    const supplement: DagSteerRequest = { runID: run.runID, nodeID: ref.nodeID, requestID: "supplement", messageID: "msg_supplement",
      execution: ref, generation: run.generation, revision: 1, text: "Missing from context", state: "admitted", createdAt: 1 }
    expect(await runEffect(runner.verifyTurn!(ref, "next", [supplement]))).toBe(false)
    await expect(runEffect(runner.wait(ref, [supplement]))).rejects.toThrow("Steering delivery unresolved")
  } else {
    await expect(runEffect(runner.wait(ref))).rejects.toThrow(resumed ? "question_delivery_unresolved" : "Initial Flow turn marker was not delivered")
    expect(await runEffect(runner.reattach(ref))).toBeUndefined()
  }
})

test("competing SQLite answer writes across projects commit exactly one event and answer", async () => {
  const host = harness()
  const { run, input } = await host.create()
  const question = await host.controller.ask(input)
  const primary = new DagStore(host.databasePath, host.directory), secondary = new DagStore(host.databasePath, workspace().directory)
  disposers.push(() => { secondary.close(); primary.close() })
  const original = primary.getRun(run.runID)!, other = secondary.getRun(run.runID, true)!
  const mutation = (answer: string, source: "owner" | "user") => [{ previous: question, next: { ...question, answer, answeredBy: source, answeredAt: 1 } }]
  const event = { type: "node.input_replied" as const, nodeID: "child", runID: run.runID, generation: 1, createdAt: 1 }
  primary.saveRun(original, [event], [], true, mutation("first", "owner"))
  expect(() => secondary.saveRun(other, [event], [], true, mutation("second", "user"))).toThrow("Unknown DAG run in this project")
  expect(() => secondary.saveRun(other, [event], [], true, mutation("second", "user"), true)).toThrow(DagWriteConflict)
  expect(() => secondary.saveRun(secondary.getRun(run.runID, true)!, [event], [], true, mutation("second", "user"), true)).toThrow("Question changed before commit")
  expect(secondary.questions(run.runID)).toEqual([])
  expect(secondary.questions(run.runID, undefined, true)).toEqual([expect.objectContaining({ answer: "first", answeredBy: "owner" })])
  expect(primary.events(run.runID).filter((event) => event.type === "node.input_replied")).toHaveLength(1)
})

test("parked cancellation closes the question and prevents a later reply", async () => {
  const host = harness()
  const { run, input } = await host.create()
  const question = await host.controller.ask(input)
  host.initial.resolve({ payload: "" })
  await host.parked.promise
  await host.controller.cancel(run.runID, "owner")
  const snapshot = await host.controller.snapshot(run.runID, "owner")
  expect(snapshot.run.nodes[0]!.status).toBe("cancelled")
  expect(snapshot.questions?.[0]?.phase).toBe("cancelled")
  expect(host.cancelled).toEqual([input.sessionID])
  await expect(host.controller.reply(run.runID, "owner", "child", "late", "user", question.questionID)).rejects.toThrow("not_open")
  expect(host.sent).toHaveLength(0)
})

test("cancellation cannot overtake reply dispatch; a late assistant cannot publish a result", async () => {
  const sending = barrier<DagQuestion>(), receipt = barrier<void>()
  const host = harness(undefined, { async reply(_ref, question) { sending.resolve(question); await receipt.promise; return { messageID: question.continuationMessageID } } })
  const { run, input } = await host.create()
  const question = await host.controller.ask(input)
  host.initial.resolve({ payload: "" })
  await host.parked.promise
  await host.controller.reply(run.runID, "owner", "child", "local", "owner", question.questionID)
  await sending.promise
  const cancelling = host.controller.cancel(run.runID, "owner")
  expect(host.cancelled).toHaveLength(0)
  receipt.resolve()
  await cancelling
  host.resumed.resolve({ payload: "late" })
  const snapshot = await host.controller.snapshot(run.runID, "owner")
  expect(snapshot.run.status).toBe("cancelled")
  expect(snapshot.run.nodes[0]?.result).toBeUndefined()
})

test("native question and other tool guards otherwise leave top-level sessions alone", async () => {
  const host = harness()
  const { run, input } = await host.create()
  const child = { id: input.sessionID, location: { directory: input.directory }, metadata: { iolaus_dag_run: run.runID, iolaus_dag_node: input.nodeID, iolaus_execution_token: input.token } }
  const session = { get: ({ sessionID }: { sessionID: string }) => Effect.succeed(sessionID === child.id ? child : { id: "owner", location: child.location }) } as unknown as Context["session"]
  const handlers: Array<(event: unknown) => Effect.Effect<void, Error>> = []
  const tool = { hook: (_: string, handler: (event: unknown) => Effect.Effect<void, Error>) => Effect.sync(() => { handlers.push(handler) }) } as unknown as Context["tool"]
  await runEffect(Effect.scoped(registerDagQuestionGuard({ session, tool }, host.effect)))
  const guard = handlers[0]!
  await runEffect(guard({ sessionID: "owner", tool: "question", id: "native", messageID: "msg_user" }))
  await expect(runEffect(guard({ sessionID: child.id, tool: "question", id: "native", messageID: input.messageID }))).rejects.toThrow("call iolaus_ask instead")
  const ask = createDagAskTool(host.effect, session)
  const context = { sessionID: child.id, messageID: input.messageID, id: input.callID, agent: "quick", progress: () => Effect.void } as never
  await expect(runEffect(ask.execute({ question: "please", run_id: "spoof" }, context))).rejects.toThrow("one question string")
  expect(await runEffect(ask.execute({ question: "please" }, context))).toMatchObject({ content: expect.stringContaining('"status":"recorded"') })
  await expect(runEffect(guard({ sessionID: child.id, tool: "execute", id: "other", messageID: input.messageID }))).rejects.toThrow("End this turn")
})

test("tiered notices are atomic and a second SQLite connection cannot re-claim an admitted notice", async () => {
  const host = harness()
  const { run, input } = await host.create()
  const question = await host.controller.ask(input)
  const row = (await host.controller.snapshot(run.runID, "owner")).run
  const event = (type: DagEvent["type"], nodeID = "child") => ({ type, nodeID, runID: run.runID, generation: 1, createdAt: 0 })
  for (const type of ["run.completed", "run.failed", "node.waiting", "node.waiting_input", "run.cancelled", "node.rescued"] as const) {
    const notice = noticeFor({ ...event(type), eventID: "event", sequence: 1 }, row, question)
    expect(notice?.resume).toBe(type !== "run.cancelled" && type !== "node.rescued")
    if (type === "node.waiting_input") {
      expect(notice?.text).toContain(`Node child asks question ${question.questionID}: ${JSON.stringify(question.question)}.`)
      expect(notice?.text).toContain("prefer the native question tool (when available) over plain-text prose")
      expect(notice?.text).toContain("answer if established by conversation context")
    }
  }
  const primary = new DagStore(host.databasePath, host.directory), secondary = new DagStore(host.databasePath, host.directory)
  disposers.push(() => { secondary.close(); primary.close() })
  const recorded = primary.saveRun(primary.getRun(run.runID)!, [event("run.completed")], [], true)[0]!
  const notice = primary.notice(recorded.eventID)!
  expect(primary.transitionNotice({ ...notice, state: "reserved" })).toBe(true)
  expect(secondary.transitionNotice({ ...notice, state: "reserved" })).toBe(false)
  expect(secondary.transitionNotice({ ...notice, state: "unresolved" })).toBe(true)
  expect(primary.transitionNotice({ ...notice, state: "admitted", receipt: { messageID: notice.messageID } })).toBe(true)
  expect(secondary.transitionNotice({ ...notice, state: "unresolved" })).toBe(false)
  expect(secondary.notice(notice.eventID)?.state).toBe("admitted")
})

test("loop exhaustion wakes the owner once with stop-and-rethink guidance, including legacy failure fallback", async () => {
  const host = harness(workspace(), { async wait() { return { payload: { text: "VERDICT: FAIL" } } } }, { defaultModel: () => "test/model" })
  const run = await host.controller.create(expandTemplate({ template: "goal-review", task: "t", gate: false, iterations: 1 }), "owner")
  const done = await host.controller.wait(run.runID, "owner")
  const events = (await host.controller.snapshot(run.runID, "owner")).events
  const exhausted = events.find((event) => event.type === "loop.exhausted")!
  const failed = events.find((event) => event.type === "run.failed")!
  expect(noticeFor(exhausted, done)).toBeUndefined()
  for (const event of [failed, { ...failed, payload: undefined, nodeID: undefined }]) {
    const notice = noticeFor(event, done)
    expect(notice?.resume).toBe(true)
    expect(notice?.text).toContain("1-round limit without passing (review node review)")
    expect(notice?.text).toContain("Stop patching and do NOT launch another fix loop")
    expect(notice?.text).toContain("root cause and alternative paths")
  }
  const broken = { ...done, nodes: done.nodes.map((node) => node.definition.id === "work" ? { ...node, status: "failed" as const } : node) }
  expect(noticeFor({ ...failed, payload: undefined }, broken)?.text).not.toContain("Stop patching")
})

test.each([true, false])("continuation STOP emits one waking rethink notice, gated=%s", async (gate) => {
  const host = harness(workspace(), { async wait(ref) { return { payload: { text: ref.nodeID === "review-judge" ? "DECISION: STOP" : "VERDICT: FAIL" } } } }, { defaultModel: () => "test/model" })
  const run = await host.controller.create(expandTemplate({ template: "goal-review", task: "t", gate }), "owner")
  const done = await host.controller.wait(run.runID, "owner")
  const events = (await host.controller.snapshot(run.runID, "owner")).events
  const failed = events.find((event) => event.type === "run.failed")!
  const notices = events.flatMap((event) => { const notice = noticeFor(event, done); return notice ? [notice] : [] })
  expect(notices).toHaveLength(1)
  expect(noticeFor(events.find((event) => event.type === "loop.exhausted")!, done)).toBeUndefined()
  for (const event of [failed, { ...failed, payload: undefined, nodeID: undefined }]) {
    const notice = noticeFor(event, done)
    expect(notice?.resume).toBe(true)
    expect(notice?.text).toContain("after 2 failed review rounds (review node review1), continuation judge review-judge decided NOT to enter round 3 of 3")
    expect(notice?.text).toContain("Stop patching and do NOT launch another fix loop")
    expect(notice?.text).toContain("flow_inspect with run_id and node_id (review-judge and review1)")
    expect(notice?.text).toContain("root cause and alternative paths")
  }
})

test("host prompt observer projects descendants, will not resurrect resolved permissions, and fences human replies", async () => {
  const host = harness()
  const { run, input } = await host.create()
  const descendant = "ses_descendant", origin = join(host.directory, "nested")
  const root = { id: input.sessionID, location: { directory: input.directory }, metadata: { iolaus_dag_run: run.runID, iolaus_dag_node: input.nodeID, iolaus_execution_token: input.token } }
  const child = { id: descendant, parentID: input.sessionID, location: { directory: origin } }
  const permission = { id: "per_real", sessionID: descendant, action: "edit", resources: ["file.txt"], metadata: { private: true } }
  const choices: unknown[] = [], changes: HostPromptChanged[] = []
  const listing = barrier<void>(), listed = barrier<readonly unknown[]>(), permissionAdded = barrier<void>(), permissionRemoved = barrier<void>()
  const formAdded = barrier<void>(), formRemoved = barrier<void>()
  const events = await runEffect(Queue.unbounded<unknown>())
  const sdk = { event: { subscribe: () => Stream.fromQueue(events) },
    session: {
      get: ({ sessionID }: { sessionID: string }) => Effect.succeed(sessionID === root.id ? root : sessionID === child.id ? child : sessionID === "owner" ? { id: "owner", location: root.location } : undefined).pipe(Effect.flatMap((info) => info ? Effect.succeed(info) : Effect.fail("unknown"))),
      list: ({ parentID }: { parentID: string }) => Effect.succeed({ data: parentID === root.id ? [child] : [], cursor: {} }),
    },
    permission: {
      list: ({ sessionID }: { sessionID: string }) => sessionID === descendant ? Effect.promise(() => { listing.resolve(); return listed.promise }) : Effect.succeed([]),
      get: () => Effect.succeed(permission),
      reply: (reply: unknown) => Effect.sync(() => { choices.push(reply) }),
    },
  } as unknown as Context
  const observer = createHostPromptObserver(sdk, host.effect, (event) => Effect.sync(() => {
    changes.push(event)
    if (event.kind === "permission" && event.change === "added") permissionAdded.resolve()
    if (event.kind === "permission" && event.change === "removed") permissionRemoved.resolve()
    if (event.kind === "form" && event.change === "added") formAdded.resolve()
    if (event.kind === "form" && event.change === "removed") formRemoved.resolve()
  }))
  await runEffect(Effect.scoped(Effect.gen(function* () {
    yield* observer.start
    yield* Effect.promise(() => listing.promise)
    yield* Queue.offer(events, { type: "permission.asked", data: permission })
    yield* Effect.promise(() => permissionAdded.promise)
    yield* Queue.offer(events, { type: "form.created", data: { form: { id: "frm_gate", sessionID: "owner", title: "Gate", metadata: { iolaus_gate_form: true } } } })
    yield* Queue.offer(events, { type: "form.created", data: { form: { id: "frm_a", sessionID: descendant, title: "Confirm", fields: [{ secret: true }] } } })
    yield* Effect.promise(() => formAdded.promise)
    const view = DagViewSchema.parse(yield* dagView(host.effect, "owner", observer))
    expect(view.runs[0]?.nodes[0]?.promptSessions).toContainEqual({ sessionID: descendant, directory: origin })
    expect(view.runs[0]?.nodes[0]?.hostPrompts).toEqual([
      { kind: "permission", id: "per_real", action: "edit", resources: ["file.txt"], sessionID: descendant, directory: origin },
      { kind: "form", id: "frm_a", title: "Confirm", sessionID: descendant, directory: origin },
    ])
    const target = { sessionID: "owner", runID: run.runID, generation: run.generation, nodeID: "child", promptSessionID: descendant, requestID: permission.id, decision: "once" as const }
    expect(yield* Effect.exit(observer.permissionReply({ ...target, sessionID: "wrong" }))).toMatchObject({ _tag: "Failure" })
    expect(yield* Effect.exit(observer.permissionReply({ ...target, generation: 99 }))).toMatchObject({ _tag: "Failure" })
    yield* observer.permissionReply(target)
    yield* Queue.offer(events, { type: "permission.replied", data: { sessionID: descendant, requestID: permission.id } })
    yield* Effect.promise(() => permissionRemoved.promise)
    yield* Queue.offer(events, { type: "form.cancelled", data: { sessionID: descendant, id: "frm_a" } })
    yield* Effect.promise(() => formRemoved.promise)
    listed.resolve([permission])
    const final = yield* dagView(host.effect, "owner", observer)
    expect(final.runs[0]?.nodes[0]?.hostPrompts).toBeUndefined()
  })))
  expect(choices).toEqual([{ sessionID: descendant, requestID: permission.id, decision: "once" }])
  expect(changes.map((change) => [change.kind, change.change, change.sessionID])).toEqual([
    ["permission", "added", "owner"], ["form", "added", "owner"], ["permission", "removed", "owner"], ["form", "removed", "owner"],
  ])
  expect((await host.controller.snapshot(run.runID, "owner")).questions).toEqual([])
})
