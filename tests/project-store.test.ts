import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { ProjectStore } from "../src/state/project-store"

test("membership, independent focus, opt-out and verification survive restart and stay home-scoped", () => {
  const dir = mkdtempSync(".project-store-")
  const path = `${dir}/test.db`
  let store = new ProjectStore(path)
  try {
    expect(store.selection("a", "s")).toEqual({ left: false })
    store.select("a", "s", "join", "one")
    store.select("a", "s", "focus", "one")
    store.select("a", "s", "join", "two")
    expect(store.summary("a", "one").sessions).toBe(0)
    store.select("a", "s", "leave")
    store.select("a", "other", "join", "one")
    store.select("a", "other", "focus", "two")
    store.select("b", "s", "join", "one")
    store.verify("a", "one", "v1", "checked")
    store.adoptSession("a", "two", "other")
    store.adoptSession("a", "two", "other")
    store.close()
    store = new ProjectStore(path)
    expect(store.summary("a", "two")).toEqual({ sessions: 0, flows: 0, plans: [], history: ["Session other", "Session s"] })
    expect(store.summary("b", "two").history).toEqual([])
    expect(store.selection("a", "other")).toEqual({ joined: "one", focus: "two", left: false })
    expect(store.selection("a", "s")).toEqual({ focus: "two", left: true })
    expect(store.selection("a", "new")).toEqual({ focus: "two", left: false })
    store.select("a", "s", "close", "one")
    expect(store.selection("a", "s")).toEqual({ focus: "two", left: true })
    expect(store.selection("a", "other")).toEqual({ focus: "two", left: true })
    expect(store.selection("b", "s")).toEqual({ joined: "one", left: false })
    expect(store.closed("b", "one")).toBe(false)
    expect(store.evidence("b", "one")).toBeUndefined()
    for (const action of ["join", "focus"] as const) expect(() => store.select("a", "s", action, "one")).toThrow(/closed/)
    store.select("a", "s", "reopen", "one")
    expect(store.summary("a", "one").sessions).toBe(0)
    expect(store.evidence("a", "one")).toEqual({ revision: "v1", evidence: "checked" })
    store.select("a", "other", "join", "one")
    store.select("a", "other", "unfocus")
    expect(store.selection("a", "other")).toEqual({ joined: "one", left: false })
  } finally {
    store.close()
    rmSync(dir, { recursive: true })
  }
})

test("immutable links project live scheduled flows and observed calls without task text", () => {
  const store = new ProjectStore(":memory:")
  try {
    for (const [index, run] of ["flow", "calls", "unused"].entries()) {
      store.db.run(`INSERT INTO dag_runs VALUES (?, 'a', 'owner', 'private', ?, 'fp', 1, 'running', 0, ?)`,
        [run, JSON.stringify({ observed: run === "calls", prompt: "private", plan: "untrusted" }), index])
      store.track("a", "wrong", run, "one", "old")
      expect(store.run(run)).toBeUndefined()
      if (run !== "unused") store.track("a", "owner", run, "one", "v1")
    }
    store.track("b", "owner", "flow", "two", "v2")
    store.adoptSession("a", "two", "owner")
    expect(store.runIDs("a", "two")).toEqual([])
    expect(store.runIDs("a", "one")).toEqual(["calls", "flow"])
    expect(store.runIDs("b", "one")).toEqual([])
    expect(store.run("flow")).toEqual({ home: "a", id: "one", revision: "v1" })
    store.db.run("INSERT INTO dag_authorizations VALUES ('flow', 'approved', '{}')")
    store.db.run("UPDATE dag_runs SET status = 'completed', updated_at = 10 WHERE run_id = 'flow'")
    store.select("a", "owner", "close", "one")
    expect(store.summary("a", "one")).toEqual({ sessions: 0, flows: 1, plans: ["approved"],
      history: ["Flow flow · completed", "Calls calls · running"] })
    expect(store.summary("b", "two").history).toEqual([])
  } finally { store.close() }
})
