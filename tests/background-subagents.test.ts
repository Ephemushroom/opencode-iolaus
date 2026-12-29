import { afterEach, expect, test } from "bun:test"
import { DateTime, Effect, Queue, Stream } from "effect"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Context } from "@opencode/plugin/effect/plugin"
import { Session } from "@opencode/schema/session"
import { SessionStateStore } from "../src/state/database"
import { createDagController } from "../src/dag/controller"
import { registerSubagentObserver } from "../src/dag/observe"
import { createQuiescence, settlingWork } from "../src/dag/quiesce"
import { nodeDetailStatusLabel, nodeStatusLabel } from "../src/tui/view"
import { createOpenCodeDagRunner, runnerFromPromise } from "../src/dag/runner"
import { createGoalRuntime, readGoal, saveGoal, setGoal } from "../src/roles/goal"

let directory: string | undefined
afterEach(() => { if (directory) rmSync(directory, { recursive: true, force: true }); directory = undefined })

const tick = () => new Promise((done) => setTimeout(done, 5))

/** A host whose sessions go busy and idle on command, as the 2.3.0 host reports them: `time.busy`, `time.idle`, `wait`. */
function host() {
  let clock = 1000
  const sessions = new Map<string, { parentID?: string; busy?: number; idle?: number; done?: () => void; pending?: Promise<void> }>()
  const order: string[] = []
  const end = (id: string) => { const s = sessions.get(id)!; s.idle = ++clock; const done = s.done; s.done = undefined; s.pending = undefined; done?.() }
  return {
    order,
    add: (id: string, parentID?: string) => { sessions.set(id, { ...(parentID ? { parentID } : {}) }) },
    start: (id: string) => { const s = sessions.get(id)!; s.busy = ++clock; s.pending = new Promise((done) => { s.done = done }) },
    end,
    session: {
      list: (input: { parentID?: string }) => Effect.sync(() => ({ cursor: {}, data: [...sessions].filter(([, s]) => s.parentID === input.parentID)
        .map(([id, s]) => ({ id, time: { ...(s.busy ? { busy: DateTime.makeUnsafe(s.busy) } : {}), ...(s.idle ? { idle: DateTime.makeUnsafe(s.idle) } : {}) } })) })),
      wait: (input: { sessionID: string }) => Effect.promise(async () => { while (sessions.get(input.sessionID)?.pending) await sessions.get(input.sessionID)!.pending }),
      interrupt: (input: { sessionID: string }) => Effect.sync(() => {
        const interrupted = Boolean(sessions.get(input.sessionID)?.pending)
        order.push(input.sessionID)
        if (interrupted) end(input.sessionID)
        return { interrupted }
      }),
    },
  }
}

test("a session is settled only when it and the subagents below it are idle and the report's turn has ended", async () => {
  const h = host()
  const quiescence = createQuiescence(h.session as never)
  h.add("node"); h.add("child", "node"); h.add("grandchild", "child")
  h.start("node"); h.end("node")
  expect(await Effect.runPromise(quiescence.busy("node"))).toBe(false)
  h.start("child"); h.start("grandchild")
  expect(await Effect.runPromise(quiescence.busy("node"))).toBe(true)
  let settled = false
  const done = Effect.runPromise(quiescence.settle("node")).then(() => { settled = true })
  await tick(); expect(settled).toBe(false)
  h.end("grandchild")
  await tick(); expect(settled).toBe(false)
  // The host admits a child's report, and so wakes the parent, before the child's wait returns.
  h.start("node"); h.end("child")
  await tick(); expect(settled).toBe(false)
  h.end("node")
  await done
  expect(settled).toBe(true)
  expect(await Effect.runPromise(quiescence.busy("node"))).toBe(false)
})

test("stopping a session stops its subagents first, deepest first, and the session last", async () => {
  const h = host()
  h.add("node"); h.add("child", "node"); h.add("grandchild", "child")
  h.start("child"); h.start("grandchild")
  await Effect.runPromise(createQuiescence(h.session as never).stop("node"))
  expect(h.order.slice(0, 3)).toEqual(["grandchild", "child", "node"])
  expect(await Effect.runPromise(createQuiescence(h.session as never).busy("node"))).toBe(false)
})

test("a pending background report fences recovery and waits for its wake, with a transient settling projection", async () => {
  const h = host()
  h.add("node"); h.start("node"); h.end("node")
  const release = Promise.withResolvers<void>(), waiting = Promise.withResolvers<void>()
  let pending = true, answer = "interim", result: unknown
  const work = settlingWork({ pending: () => pending ? ["shell", "shell"] : [],
    wait: () => Effect.promise(async () => { waiting.resolve(); await release.promise }) })
  const runner = createOpenCodeDagRunner({location:{directory:"/p"}, session:{ ...h.session,
    get:()=>Effect.succeed({outcome:"succeeded"}), context:()=>Effect.succeed([{type:"user"},{type:"assistant",content:[{type:"text",text:answer}]}]) }} as never, undefined, {work})
  const done = Effect.runPromise(runner.reattach({sessionID:"node",nodeID:"a",attempt:1})).then(value=>{result=value})
  await waiting.promise
  const summary = {status:"running",settling:work.reasons("node")}
  expect(nodeStatusLabel(summary)).toBe("Settling")
  expect(nodeDetailStatusLabel(summary)).toBe("Settling · shell")
  expect(await Effect.runPromise(createQuiescence(h.session as never, work).busy("node"))).toBe(true)
  h.start("node"); pending = false; release.resolve()
  await tick(); expect(result).toBeUndefined()
  answer = "final"; h.end("node"); await done
  expect(result).toEqual({payload:{text:"final"}})
  expect(work.reasons("node")).toEqual([])
})

test("unchanged idle children require no redundant waits after Join", async () => {
  const h = host(), calls: string[] = []
  h.add("node")
  for (let i = 0; i < 10; i++) { h.add(`child${i}`, "node"); h.start(`child${i}`); h.end(`child${i}`) }
  await Effect.runPromise(createQuiescence({...h.session,wait:({sessionID}:{sessionID:string})=>Effect.sync(()=>{calls.push(sessionID)})} as never).settle("node"))
  expect(calls).toEqual(["node","node"])
})

test("reattach refuses a compacted unfinished shell, never resends, then accepts a confirmed report", async () => {
  const h = host()
  h.add("worker")
  const messages: unknown[] = [{type:"user",id:"first"}, {type:"compaction",status:"completed",metadata:{background:[
    {kind:"shell",sessionID:"worker",shellID:"check"}]}}, {type:"assistant",content:[{type:"text",text:"interim"}]}]
  const runner = createOpenCodeDagRunner({location:{directory:"/p"}, session:{ ...h.session,
    get:()=>Effect.succeed({outcome:"succeeded"}), context:()=>Effect.succeed(messages), prompt:()=>{throw new Error("unexpected replay")} }} as never,
    undefined, {work:{pending:()=>[],wait:()=>Effect.void}})
  const ref = {sessionID:"worker",nodeID:"a",attempt:1,turnMessageID:"first"}
  await expect(Effect.runPromise(runner.reattach(ref))).rejects.toThrow("unconfirmed after recovery")
  messages.push({type:"synthetic",metadata:{source:"shell",shellID:"check"}}, {type:"assistant",content:[{type:"text",text:"final"}]})
  expect(await Effect.runPromise(runner.reattach(ref))).toEqual({payload:{text:"final"}})
})

test("the native runner returns a node's reply after its subagents reported, and cancels them with the node", async () => {
  const h = host()
  h.add("ses_node"); h.add("ses_sub", "ses_node")
  let messages: unknown[] = [{ type: "user" }, { type: "assistant", content: [{ type: "text", text: "delegated, waiting" }] }]
  const runner = createOpenCodeDagRunner({
    location: { directory: "/p" },
    experimental: { generate: { text: () => Effect.succeed({ text: "" }) } },
    session: { ...h.session, create: () => Effect.succeed({ id: "ses_node" }), prompt: () => Effect.void, get: () => Effect.succeed({ outcome: "succeeded" }), context: () => Effect.succeed(messages) },
  } as never)
  h.start("ses_sub")
  const ref = { nodeID: "work", attempt: 1, sessionID: "ses_node" }
  let result: unknown
  const waiting = Effect.runPromise(runner.wait(ref)).then((value) => { result = value })
  await tick(); expect(result).toBeUndefined()
  h.start("ses_node")
  h.end("ses_sub")
  messages = [...messages, { type: "synthetic" }, { type: "assistant", content: [{ type: "text", text: "final with the subagent's answer" }] }]
  h.end("ses_node")
  await waiting
  expect(result).toEqual({ payload: { text: "final with the subagent's answer" } })

  h.start("ses_sub")
  await Effect.runPromise(runner.cancel(ref))
  // One pass stops the subagent before the node; a second pass confirms nothing below it started again.
  expect(h.order).toEqual(["ses_sub", "ses_node", "ses_sub", "ses_node"])
  expect(await Effect.runPromise(createQuiescence(h.session as never).busy("ses_node"))).toBe(false)
})

test("managed cancellation waits for host quiescence even after interrupt acknowledges", async () => {
  const h = host()
  h.add("member"); h.start("member")
  const interrupted = Promise.withResolvers<void>()
  const runner = createOpenCodeDagRunner({ location: { directory: "/p" }, session: {
    ...h.session, interrupt: () => Effect.sync(() => { interrupted.resolve(); return { interrupted: true } }),
  } } as never)
  let settled = false
  const stopping = Effect.runPromise(runner.cancel({ nodeID: "alice", attempt: 1, sessionID: "member" }, true)).then(() => { settled = true })
  await interrupted.promise
  await tick()
  expect(settled).toBe(false)
  h.end("member")
  await stopping
  expect(settled).toBe(true)
})

test("an observed call settles with its child's final answer and reopens when the child runs again", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-background-"))
  const controller = createDagController({ directory, databasePath: join(directory, "iolaus.db"), runner: runnerFromPromise({
    async start() { throw new Error("not scheduled") }, async wait() { throw new Error("not scheduled") }, async cancel() {},
  }) })
  const h = host()
  h.add("owner"); h.add("ses_child", "owner"); h.add("ses_grandchild", "ses_child")
  const hooks = new Map<string, (event: unknown) => Effect.Effect<unknown, unknown>>()
  const events = Effect.runSync(Queue.unbounded<{ type: string; data: Record<string, unknown> }>())
  let reply = "interim: delegated"
  const ctx = {
    tool: { hook: (name: string, hook: (event: unknown) => Effect.Effect<unknown, unknown>) => Effect.sync(() => { hooks.set(name, hook) }) },
    session: { ...h.session, get: () => Effect.succeed({}), context: (input: { sessionID: string }) => Effect.succeed(input.sessionID === "owner"
      ? [{ id: "request", type: "user" }, { id: "assistant", type: "assistant" }] : [{ type: "assistant", content: [{ type: "text", text: reply }] }]) },
    event: { subscribe: () => Stream.fromQueue(events) },
  } as unknown as Context
  const emit = async (type: string, data: Record<string, unknown>) => { Queue.offerUnsafe(events, { type, data }); await tick() }
  const node = async () => (await Effect.runPromise(controller.list("owner")))[0]!.nodes[0]!
  try {
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      yield* registerSubagentObserver(ctx, controller, () => {})
      const call = { id: "call", sessionID: "owner", messageID: "assistant", agent: "sisyphus", tool: "subagent", codemode: false, input: { agent: "metis", description: "Analyse", prompt: "go" } }
      yield* hooks.get("execute.before")!(call)
      yield* hooks.get("execute.after")!({ ...call, status: "completed", result: { content: [], output: { sessionID: "ses_child", status: "running", output: "The subagent is working in the background" } } })
      yield* Effect.promise(async () => {
        expect((await node()).status).toBe("running")
        // The child goes idle while its own subagent still works: not the answer yet.
        h.start("ses_grandchild")
        await emit("session.execution.succeeded", { sessionID: "ses_child" })
        expect((await node()).status).toBe("running")
        h.start("ses_child"); h.end("ses_grandchild")
        await emit("session.execution.started", { sessionID: "ses_child" })
        reply = "final: grandchild said 42"
        h.end("ses_child")
        await emit("session.execution.succeeded", { sessionID: "ses_child" })
        let settled = await node()
        expect([settled.status, settled.attempt, settled.result?.payload]).toEqual(["completed", 1, { text: "final: grandchild said 42" }])
        // Its own background work wakes a settled child: the node follows it.
        h.start("ses_child")
        await emit("session.execution.started", { sessionID: "ses_child" })
        expect((await node()).status).toBe("running")
        reply = "after the wake"
        h.end("ses_child")
        await emit("session.execution.succeeded", { sessionID: "ses_child" })
        settled = await node()
        expect([settled.status, settled.attempt, settled.result?.payload]).toEqual(["completed", 2, { text: "after the wake" }])
      })
    })))
  } finally {
    await Effect.runPromise(controller.close)
  }
})

test("the goal loop waits for running subagents and counts the delegating turn's tool calls", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-goal-wait-"))
  const state = new SessionStateStore(join(directory, "iolaus.db"))
  const owner = Session.ID.make("ses_owner")
  const dispatched: string[] = []
  const runtime = createGoalRuntime({
    hasBlockingShell: (_, shell) => shell === "ordinary",
    read: (s) => readGoal(state, s), save: (g) => saveGoal(state, g), isGoalSession: () => Effect.succeed(true),
    dispatch: (s) => Effect.sync(() => { dispatched.push(s) }),
  })
  const idle = (background: NonNullable<Parameters<typeof runtime.idle>[1]>) => Effect.runPromise(runtime.idle(owner, background))
  setGoal(state, owner, "ship it")
  await idle([{kind:"shell",sessionID:owner,shellID:"ordinary",command:"test"}])
  expect(dispatched).toHaveLength(0)
  for (let round = 1; round <= 4; round++) {
    // A turn that delegated and went idle: the subagent is still running, so nothing continues yet.
    await Effect.runPromise(runtime.toolCalled(owner))
    await idle([{ kind: "subagent", sessionID: owner, childSessionID: Session.ID.make("ses_child"), agent: "explore", description: "scan" }])
    expect(dispatched).toHaveLength(round - 1)
    // Its report wakes the session; that turn only reads the report, but the delegating turn's call still counts.
    await idle([{kind:"shell",sessionID:owner,shellID:"persistent",command:"server"}])
    expect(dispatched).toHaveLength(round)
  }
  expect(readGoal(state, owner)).toMatchObject({ status: "active", continuations: 4, stagnant: 0 })
  state.close()
})
