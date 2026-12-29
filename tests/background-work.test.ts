import { expect, test } from "bun:test"
import type { Context } from "@opencode/plugin/effect/plugin"
import { Effect, Fiber, Queue, Stream } from "effect"
import { createBackgroundWork } from "../src/host/background-work"

function host(directory: string, database: string) {
  const events = Effect.runSync(Queue.unbounded<unknown>())
  let idle!: (event: unknown) => Effect.Effect<void>
  const work = createBackgroundWork({
    location: { directory },
    event: { subscribe: () => Stream.fromQueue(events) },
    session: { context: () => Effect.succeed([{ id: "promoted" }]), hook: (name: string, hook: typeof idle) => Effect.sync(() => {
      expect(name).toBe("experimental.idle")
      idle = hook
    }) },
  } as unknown as Context, database)
  const emit = (type: string, data: unknown) => Effect.gen(function* () {
    yield* Queue.offer(events, { type, data, location: { directory } })
    yield* Effect.yieldNow
  })
  return {
    ...work, emit,
    idle: (background: unknown[], sessionID = "root") => idle({ sessionID, background }),
    job: (info: object, status = "running") => emit("experimental.job.updated", {
      info: { sessionID: "child", time: { started: 1 }, status, ...info },
    }),
    report: (inboxID: string, metadata: object) => emit("session.inbox.enqueued", {
      sessionID: "child", inboxID, item: { type: "synthetic", payload: { metadata } },
    }),
  }
}

test("Home waits across locations for a descendant shell report; persistence is structural", () => Effect.runPromise(Effect.scoped(Effect.gen(function* () {
  const home = host("Home", "one"), worker = host("checkout", "one"), other = host("Home", "two")
  yield* home.register
  yield* worker.register
  yield* other.register
  yield* worker.emit("session.created", { sessionID: "child", parentID: "root" })
  const shell = { kind: "shell", id: "j", shellID: "s", command: "server --persistent" }
  yield* worker.job(shell)
  yield* worker.job({ ...shell, id: "p", shellID: "p", persistent: true })
  yield* worker.idle([{ ...shell, sessionID: "child", shellID: "p" }])
  expect(home.pending("root")).toEqual(["shell"])
  expect(other.pending("root")).toEqual([])
  expect(home.hasBlockingShell("child", "s")).toBe(true)
  expect(home.hasBlockingShell("child", "p")).toBe(false)
  expect(home.hasBlockingShell("root", "s")).toBe(false)
  const waiter = yield* Effect.forkChild(home.wait("root"))
  yield* worker.job(shell, "completed")
  yield* worker.report("notice", { source: "shell", jobID: "j", state: "completed" })
  yield* worker.emit("session.inbox.delivered", { sessionID: "child", inboxID: "other" })
  expect(home.pending("root")).toEqual(["shell"])
  yield* worker.emit("session.inbox.delivered", { sessionID: "child", inboxID: "notice" })
  yield* Fiber.join(waiter)
  expect(home.pending("root")).toEqual([])
}))))

test("parallel jobs, subagent report before terminal, cancellation and interruption", () => Effect.runPromise(Effect.scoped(Effect.gen(function* () {
  const h = host("worker", "batch")
  yield* h.register
  const sub = { kind: "subagent", id: "a", childSessionID: "leaf" }
  yield* h.job(sub)
  yield* h.job({ kind: "video", path: "v", id: "v", sessionID: "leaf" })
  yield* h.job({ kind: "image", path: "i", id: "i" })
  yield* h.job({ kind: "codemode", id: "c" })
  expect(h.pending("child")).toEqual(["subagent", "video", "image", "codemode"])
  yield* h.report("a1", { source: "subagent", childID: "leaf", state: "completed" })
  yield* h.emit("session.inbox.delivered", { sessionID: "child", inboxID: "a1" })
  yield* h.job(sub, "completed")
  yield* h.job({ kind: "codemode", id: "c" }, "cancelled")
  yield* h.job({ kind: "image", path: "i", id: "i" }, "error")
  yield* h.report("i1", { source: "generate_image", jobID: "i", state: "error" })
  yield* h.emit("session.inbox.cancelled", { sessionID: "child", inboxID: "i1" })
  expect(h.pending("child")).toEqual(["video"])
  const waiter = yield* Effect.forkChild(h.wait("child"))
  yield* Fiber.interrupt(waiter)
  yield* h.emit("session.deleted", { sessionID: "leaf" })
  expect(h.pending("child")).toEqual([])
}))))

test("idle recovers identifiable work without blocking the hook or guessing shell persistence", () => Effect.runPromise(Effect.scoped(Effect.gen(function* () {
  const h = host("worker", "idle")
  yield* h.register
  yield* h.idle([{ kind: "shell", sessionID: "child", shellID: "s" }, { kind: "codemode", sessionID: "child", jobID: "j" }])
  expect(h.pending("root")).toEqual(["codemode"])
  yield* h.job({ kind: "codemode", id: "j" }, "cancelled")
  expect(h.pending("root")).toEqual([])
  yield* h.job({ kind: "image", id: "i", path: "img" })
  const waiter = yield* Effect.forkChild(h.wait("root"))
  yield* h.emit("location.shutdown", {})
  yield* Fiber.join(waiter)
}))))

test("agent.start worker shell cannot require a non-waking report turn", () => Effect.runPromise(Effect.scoped(Effect.gen(function* () {
  const h = host("worker", "worker-shell")
  yield* h.register
  yield* h.emit("session.created", { sessionID: "child", parentID: "root", metadata: {
    codemodeAgent: { childID: "child", kind: "worker", structured: false },
  } })
  const shell = { kind: "shell", id: "j", shellID: "s" }
  yield* h.job(shell)
  expect(h.pending("root")).toEqual(["shell"])
  yield* h.job(shell, "completed")
  expect(h.pending("root")).toEqual([])
}))))

test("reports are one to one across follow-ups, delayed delivery and execution failures", () => Effect.runPromise(Effect.scoped(Effect.gen(function* () {
  const h = host("worker", "sequence")
  yield* h.register
  const sub = { kind: "subagent", id: "leaf", childSessionID: "leaf" }
  yield* h.job(sub)
  yield* h.job(sub, "completed")
  yield* h.job({ ...sub, time: { started: 2 } })
  yield* h.report("first", { source: "subagent", childID: "leaf" })
  yield* h.report("first", { source: "subagent", childID: "leaf" })
  yield* h.emit("session.execution.failed", {sessionID:"child"})
  expect(h.pending("child")).toEqual(["subagent", "subagent"])
  yield* h.emit("session.inbox.delivered", {sessionID:"child", inboxID:"first"})
  expect(h.pending("child")).toEqual(["subagent"])
  yield* h.report("second", { source: "subagent", childID: "leaf" })
  yield* h.emit("session.inbox.delivered", {sessionID:"child", inboxID:"second"})
  yield* h.job({kind:"shell", id:"current", shellID:"sh"})
  yield* h.report("old", {source:"shell", shellID:"sh", jobID:"old"})
  yield* h.emit("session.inbox.delivered", {sessionID:"child", inboxID:"old"})
  expect(h.pending("child")).toEqual(["shell"])
}))))

test("lost delivery reconciles by inbox ID; last observing checkout closing releases Home", () => Effect.runPromise(Effect.scoped(Effect.gen(function* () {
  const h = host("Home", "reload"), worker = host("checkout", "reload")
  yield* h.register
  yield* worker.register
  yield* worker.idle([{ kind: "video", sessionID: "child", path: "out" }])
  yield* worker.job({ kind: "video", id: "v", path: "out" }, "completed")
  expect(h.pending("root")).toEqual(["video"])
  yield* worker.report("promoted", { source: "generate_video", jobID: "v", state: "completed" })
  yield* worker.idle([], "child")
  expect(h.pending("root")).toEqual([])
  yield* worker.job({ kind: "codemode", id: "c" })
  const waiter = yield* Effect.forkChild(h.wait("root"))
  yield* worker.emit("location.shutdown", {})
  yield* Fiber.join(waiter)
  expect(h.pending("root")).toEqual([])
}))))
