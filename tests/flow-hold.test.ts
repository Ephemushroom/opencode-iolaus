import { expect, test } from "bun:test"
import { Effect, Fiber } from "effect"
import { createFlowHold, createFlowHoldState, type FlowHoldState } from "../src/dag/hold"

const tick = () => new Promise((done) => setTimeout(done, 5))

function setup(initial: { eligible?: boolean; running?: boolean; shared?: FlowHoldState; delivered?: string[] } = {}) {
  const state = { eligible: initial.eligible ?? true, running: initial.running ?? true }
  const traces: { event: string; data?: Record<string, unknown> }[] = []
  const delivered = new Set(initial.delivered ?? [])
  // Each test gets its own state unless it is about two plugin instances sharing one.
  const hold = createFlowHold({
    eligible: () => Effect.succeed(state.eligible),
    running: () => Effect.succeed(state.running),
    delivered: (_sessionID, ids) => Effect.succeed(new Set(ids.filter((id) => delivered.has(id)))),
    trace: (event, data) => { traces.push({ event, data }) },
  }, initial.shared ?? createFlowHoldState())
  const start = (sessionID = "owner") => {
    let done = false
    const promise = Effect.runPromise(hold.hold(sessionID)).then(() => { done = true })
    return { promise, done: () => done }
  }
  return { state, traces, hold, start, delivered }
}

test("a session that owns no running flow, or is not top-level, is never held", async () => {
  const idle = setup({ running: false })
  await idle.start().promise
  expect(idle.traces).toEqual([])
  const child = setup({ eligible: false })
  await child.start().promise
  expect(child.traces).toEqual([])
})

test("the hold lasts while a flow runs and ends when the flow settles or pauses", async () => {
  const { state, traces, hold, start } = setup()
  const held = start()
  await tick()
  expect(held.done()).toBe(false)
  // A run event that leaves the flow running re-checks and keeps holding.
  hold.changed("owner"); await tick()
  expect(held.done()).toBe(false)
  // Another session's events do not touch this hold.
  hold.changed("other"); hold.enqueued("other", "msg_x"); await tick()
  expect(held.done()).toBe(false)
  state.running = false
  hold.changed("owner")
  await held.promise
  expect(traces.map((entry) => [entry.event, entry.data?.reason])).toEqual([["iolaus.flow.hold", undefined], ["iolaus.flow.released", "settled"]])
})

test("input reaching the inbox ends the hold, and the hold resumes once the host has read it", async () => {
  const { traces, hold, start } = setup()
  const held = start()
  await tick()
  hold.enqueued("owner", "msg_1")
  await held.promise
  expect(traces.at(-1)).toEqual({ event: "iolaus.flow.released", data: { sessionID: "owner", reason: "input" } })
  // The host runs the hook again only after it read that input, so the session is held again, delivery event or not.
  const again = start()
  await tick()
  expect(again.done()).toBe(false)
  hold.enqueued("owner", "msg_2"); hold.settled("owner", "msg_2")
  await again.promise
})

test("input that arrives in the instant before the hook is not slept through", async () => {
  const { traces, hold, start } = setup()
  hold.enqueued("owner", "msg_early")
  // Not delivered as far as the host says: the session has something to read, so it is not held.
  await start().promise
  expect(traces).toEqual([])
  const later = start()
  await tick()
  expect(later.done()).toBe(false)
  hold.changed("owner")
  expect(later.done()).toBe(false)
})

test("a delivery this process never heard of does not stop later holds", async () => {
  const { hold, start, delivered } = setup()
  // Enqueued, then delivered without the delivery event ever arriving.
  hold.enqueued("owner", "msg_lost")
  delivered.add("msg_lost")
  const held = start()
  await tick()
  expect(held.done()).toBe(false)
  hold.enqueued("owner", "msg_next")
  await held.promise
})

test("an owner in one location is held and released by the flow and inbox events of another", async () => {
  const shared = createFlowHoldState()
  // The flow was created where the session used to be; the session's idle hook now runs in another location.
  const origin = setup({ shared }), moved = setup({ shared })
  const held = moved.start()
  await tick()
  expect(held.done()).toBe(false)
  // The origin's controller reports the run changed; the moved owner checks again and is still held.
  origin.hold.changed("owner"); await tick()
  expect(held.done()).toBe(false)
  // The inbox event of a user message reaches the origin's plugin instance.
  origin.hold.enqueued("owner", "msg_user")
  await held.promise
  expect(moved.traces.at(-1)).toEqual({ event: "iolaus.flow.released", data: { sessionID: "owner", reason: "input" } })
  const again = moved.start()
  await tick()
  expect(again.done()).toBe(false)
  // The flow settles in the origin: the moved owner goes idle.
  moved.state.running = false
  origin.hold.changed("owner")
  await again.promise
  expect(moved.traces.at(-1)).toEqual({ event: "iolaus.flow.released", data: { sessionID: "owner", reason: "settled" } })
})

test("closing one plugin instance ends its own holds and makes the others check again", async () => {
  const shared = createFlowHoldState()
  const origin = setup({ shared }), moved = setup({ shared })
  const here = origin.start("a"), there = moved.start("b")
  await tick()
  origin.hold.close()
  await here.promise
  expect(origin.traces.at(-1)).toEqual({ event: "iolaus.flow.released", data: { sessionID: "a", reason: "closed" } })
  expect(there.done()).toBe(false)
  // The origin's controller is gone, so nobody is left to finish the flow the moved owner waits on.
  moved.state.running = false
  origin.hold.recheck()
  await there.promise
  expect(moved.traces.at(-1)).toEqual({ event: "iolaus.flow.released", data: { sessionID: "b", reason: "settled" } })
})

test("closing the plugin scope releases every hold and refuses new ones", async () => {
  const { hold, start } = setup()
  const first = start("a"), second = start("b")
  await tick()
  hold.close()
  await Promise.all([first.promise, second.promise])
  await start("c").promise
})

test("an interrupted hold unregisters its waiter and records why it ended", async () => {
  const { hold, start, traces } = setup()
  const fiber = Effect.runFork(hold.hold("owner"))
  await tick()
  await Effect.runPromise(Fiber.interrupt(fiber))
  expect(traces.at(-1)).toEqual({ event: "iolaus.flow.released", data: { sessionID: "owner", reason: "interrupted" } })
  // A later signal for the same session finds nothing stale to wake, and a fresh hold still works.
  hold.changed("owner")
  const held = start()
  await tick()
  expect(held.done()).toBe(false)
  hold.enqueued("owner", "msg")
  await held.promise
})
