import { expect, test } from "bun:test"
import { createDagListQuery, createDagQuery, createProjectsQuery, dagTarget, matchesDagEvent, matchesProjectEvent, type DagListState, type DagState } from "../src/tui/data"
import type { DagListView, DagView } from "../src/dag/rpc"

const a = { sessionID: "session-a", directory: "/project-a" }
const b = { sessionID: "session-b", directory: "/project-b" }

test("project changes refresh sibling views and mutations pin the displayed Home, not the session route", async () => {
  const remoteHome = "/home"
  const event = { data: { homeRoot: remoteHome }, location: { directory: b.directory } }
  expect(matchesProjectEvent(a, event, remoteHome)).toBe(true)
  expect(matchesProjectEvent(a, event, "/other")).toBe(false)
  expect(matchesProjectEvent(a, event)).toBe(false)
  const calls: unknown[] = []
  const query = createProjectsQuery(async (input, opts) => {
    calls.push({ input, opts })
    return { remoteHome, items: [], writable: true }
  }, () => {})
  await query.refresh(a)
  await query.mutate(a, { action: "join", id: "studio" })
  expect(calls.at(-1)).toEqual({ input: { sessionID: a.sessionID, action: "join", id: "studio", expectedHome: remoteHome }, opts: { location: { directory: a.directory } } })
})
const view = (name: string, total = 1): DagView => ({ total, runs: [{ runID: name, name, generation: 1, status: "running", createdAt: 1, updatedAt: 1, nodes: [] }] })

test("an unverifiable Home drops cached project rows and recovers on refresh", async () => {
  const view = { remoteHome: "/home", items: [], writable: true, joined: "studio" }
  const denied = { items: [], writable: false, error: "Verify Home", scopeUnavailable: true }
  let available = true
  const states: import("../src/tui/data").ProjectsState[] = []
  const query = createProjectsQuery(async () => available ? view : denied, state => states.push(state))
  for (const action of ["list", "status", "join"]) {
    await query.refresh(a)
    expect(states.at(-1)?.view).toBe(view)
    available = false
    if (action === "list") await query.refresh(a)
    else if (action === "status") await query.loadDetail(a, "studio")
    else await query.mutate(a, { action: "join", id: "studio" })
    expect(states.at(-1)).toMatchObject({ status: "error", scopeUnavailable: true })
    expect(states.at(-1)?.view).toBeUndefined()
    available = true
  }
})

test("the viewed session location wins over plugin and server defaults without changing ownership", () => {
  const context = { location: { directory: "/plugin" }, data: {
    session: { get: (id: string) => id === "child" ? { location: { directory: "/child-project" } } : undefined },
    location: { default: () => ({ directory: "/server-default" }) },
  } }
  expect(dagTarget(context, "child")).toEqual({ sessionID: "child", directory: "/child-project" })
  expect(dagTarget(context, "unknown")).toEqual({ sessionID: "unknown", directory: "/plugin" })
  expect(dagTarget({ data: context.data }, "unknown")).toEqual({ sessionID: "unknown", directory: "/server-default" })
})

test("snapshot routes explicitly to each project's controller", async () => {
  const calls: unknown[] = []
  const states: DagState[] = []
  const query = createDagQuery(async (input, options) => {
    calls.push({ input, options })
    return view(options.location.directory)
  }, (state) => states.push(state))
  await query.refresh(a)
  await query.refresh(b)
  expect(calls).toEqual([
    { input: { sessionID: a.sessionID }, options: { location: { directory: a.directory } } },
    { input: { sessionID: b.sessionID }, options: { location: { directory: b.directory } } },
  ])
  expect(states.map((state) => state.status)).toEqual(["loading", "ready", "loading", "ready"])
  expect(states.at(-1)?.runs[0].name).toBe(b.directory)
})

test("a late reply cannot replace the newly selected session", async () => {
  const first = Promise.withResolvers<DagView>()
  const states: DagState[] = []
  const query = createDagQuery((input) => input.sessionID === a.sessionID ? first.promise : Promise.resolve(view("B")), (state) => states.push(state))
  const pending = query.refresh(a)
  await query.refresh(b)
  first.resolve(view("A"))
  await pending
  expect(states.at(-1)?.runs[0].name).toBe("B")
  expect(states.filter((state) => state.status === "ready")).toHaveLength(1)
})

test("late errors, superseded refreshes and disposed slots cannot publish stale state", async () => {
  const first = Promise.withResolvers<DagView>()
  const second = Promise.withResolvers<DagView>()
  const states: DagState[] = []
  let count = 0
  const query = createDagQuery(() => ++count === 1 ? first.promise : second.promise, (state) => states.push(state))
  const one = query.refresh(a)
  const two = query.refresh(a)
  second.resolve(view("latest"))
  await two
  first.reject(new Error("old failure"))
  await one
  expect(states.at(-1)?.runs[0].name).toBe("latest")
  const pending = Promise.withResolvers<DagView>()
  const disposed = createDagQuery(() => pending.promise, (state) => states.push(state))
  const three = disposed.refresh(b)
  const before = states.length
  disposed.dispose()
  pending.resolve(view("disposed"))
  await three
  expect(states).toHaveLength(before)
})

test("RPC failure is distinct from loaded-empty and a subsequent event can recover", async () => {
  const states: DagState[] = []
  let fail = true
  const query = createDagQuery(async () => {
    if (fail) throw new Error("RPC unavailable")
    return { runs: [], total: 0 }
  }, (state) => states.push(state))
  await query.refresh(a)
  expect(states.at(-1)).toEqual({ status: "error", runs: [], total: 0, error: "RPC unavailable" })
  fail = false
  await query.refresh(a)
  expect(states.at(-1)).toEqual({ status: "ready", runs: [], total: 0 })
})

test("RPC event filtering reads the payload owner and matches the project location", () => {
  const event = { type: "rpc.iolaus-dag.updated", data: { sessionID: a.sessionID, type: "node.waiting" }, location: { directory: a.directory } }
  expect(matchesDagEvent(a, event)).toBe(true)
  expect(matchesDagEvent(b, event)).toBe(false)
  expect(matchesDagEvent(a, { ...event, location: { directory: b.directory } })).toBe(false)
  expect(matchesDagEvent(a, { ...event, data: { sessionID: "other" } })).toBe(false)
})

test("dagTarget and createDagQuery forward an explicit runID for older runs", async () => {
  const context = { location: { directory: "/plugin" }, data: {
    session: { get: () => undefined },
    location: { default: () => ({ directory: "/server" }) },
  } }
  const target = dagTarget(context, "session-a", "run-older-51")
  expect(target).toEqual({ sessionID: "session-a", directory: "/plugin", runID: "run-older-51" })
  const calls: unknown[] = []
  const states: DagState[] = []
  const query = createDagQuery(async (input, options) => {
    calls.push({ input, options })
    return view(input.runID ?? "none", 501)
  }, (state) => states.push(state))
  await query.refresh(target)
  expect(calls).toEqual([
    { input: { sessionID: "session-a", runID: "run-older-51" }, options: { location: { directory: "/plugin" } } },
  ])
  expect(states.at(-1)).toEqual({ status: "ready", runs: view("run-older-51").runs, total: 501 })
})

test("createDagListQuery publishes the next cursor, handles errors, and discards stale replies", async () => {
  const states: DagListState[] = []
  const first = Promise.withResolvers<DagListView>()
  const second = Promise.withResolvers<DagListView>()
  let count = 0
  const query = createDagListQuery(() => (++count === 1 ? first.promise : second.promise), (state) => states.push(state))
  const pending1 = query.refresh(a)
  const pending2 = query.refresh(a)
  const nextCursor = { updatedAt: 1, runID: "newest" }
  second.resolve({ ...view("newest", 2), more: true, nextCursor })
  await pending2
  first.resolve(view("stale"))
  await pending1
  expect(states.at(-1)).toEqual({ status: "ready", runs: view("newest").runs, total: 2, nextCursor, pageCount: 1, loadingOlder: false })

  const failing = createDagListQuery(async () => { throw new Error("list failed") }, (state) => states.push(state))
  await failing.refresh(a)
  expect(states.at(-1)).toEqual({ status: "error", runs: [], total: 0, pageCount: 0, loadingOlder: false, error: "list failed" })

  const disposedPending = Promise.withResolvers<DagListView>()
  const disposed = createDagListQuery(() => disposedPending.promise, (state) => states.push(state))
  const pending3 = disposed.refresh(b)
  const len = states.length
  disposed.dispose()
  disposedPending.resolve(view("disposed"))
  await pending3
  expect(states).toHaveLength(len)
})

test("older pages append in place, refresh from the head to the same depth, and restore that depth on return", async () => {
  const states: DagListState[] = []
  const calls: (string | undefined)[] = []
  const cursor = { updatedAt: 1, runID: "first" }
  let head = "first"
  const list = async (input: { cursor?: typeof cursor }) => {
    calls.push(input.cursor?.runID)
    return input.cursor ? view("oldest", 2) : { ...view(head, 2), nextCursor: { ...cursor, runID: head } }
  }
  const query = createDagListQuery(list, (state) => states.push(state))
  await query.refresh(a)
  const first = states.at(-1)?.runs[0]
  const loaded = await query.loadOlder(a)
  expect(loaded?.runs.map((run) => run.runID)).toEqual(["first", "oldest"])
  expect(loaded?.runs[0]).toBe(first)
  expect(loaded?.nextCursor).toBeUndefined()
  expect(await query.loadOlder(a)).toBeUndefined()
  expect(calls).toEqual([undefined, "first"])
  head = "updated"
  await query.refresh(a)
  expect(calls.slice(2)).toEqual([undefined, "updated"])
  expect(states.at(-1)?.runs.map((run) => run.runID)).toEqual(["updated", "oldest"])
  const reopened = createDagListQuery(list, (state) => states.push(state), { pageCount: loaded?.pageCount })
  await reopened.refresh(a)
  expect(calls.slice(4)).toEqual([undefined, "updated"])
  expect(states.at(-1)?.runs.at(-1)?.runID).toBe("oldest")
  await reopened.refresh(b)
  expect(calls.slice(6)).toEqual([undefined])
})

test("the returning list follows a selected run pushed past the original page boundary", async () => {
  const states: DagListState[] = []
  const cursor = (runID: string) => ({ updatedAt: 1, runID })
  const query = createDagListQuery(async (input) => {
    if (!input.cursor) return { ...view("head", 3), nextCursor: cursor("head") }
    if (input.cursor.runID === "head") return { ...view("middle", 3), nextCursor: cursor("middle") }
    return view("selected", 3)
  }, (state) => states.push(state), { pageCount: 2, selectedRunID: () => "selected" })
  await query.refresh(a)
  expect(states.map((state) => state.pageCount)).toEqual([0, 3])
  expect(states.at(-1)?.runs.map((run) => run.runID)).toEqual(["head", "middle", "selected"])
})

test("a refresh during paging retains loaded history, and a page error keeps the cursor for retry", async () => {
  const states: DagListState[] = []
  const cursor = { updatedAt: 1, runID: "first" }
  const held = Promise.withResolvers<DagListView>()
  const refreshed = Promise.withResolvers<DagListState>()
  let olderCalls = 0, headCalls = 0
  const query = createDagListQuery(async (input) => {
    if (!input.cursor) {
      headCalls += 1
      return { ...view("first", 2), nextCursor: cursor }
    }
    olderCalls += 1
    if (olderCalls === 1) throw new Error("page failed")
    return olderCalls === 2 ? held.promise : view("oldest", 2)
  }, (state) => {
    states.push(state)
    if (headCalls === 2 && state.pageCount === 2) refreshed.resolve(state)
  })
  await query.refresh(a)
  await query.loadOlder(a)
  expect(states.at(-1)).toMatchObject({ status: "ready", nextCursor: cursor, pageCount: 1, loadingOlder: false, error: "page failed" })
  const pending = query.loadOlder(a)
  expect(await query.loadOlder(a)).toBeUndefined()
  await query.refresh(a)
  expect(headCalls).toBe(1)
  held.resolve(view("oldest", 2))
  await pending
  expect((await refreshed.promise).runs.map((run) => run.runID)).toEqual(["first", "oldest"])
  expect(olderCalls).toBe(3)
})
