import { expect, test } from "bun:test"
import { knowledge } from "../src/workspace/knowledge"
import type { Note } from "../src/workspace/notes"
import { report } from "../src/workspace/reports"
import { todo } from "../src/workspace/tasks"

const page: Note = {
  path: "wiki/billing/refunds.md", body: "", data: {
    type: "knowledge", id: "refunds", kind: "flow", domain: "billing", status: "verified",
    repos: ["api"], revisions: ["api@abcdef1"], last_verified: "2026-12-14",
    sources: ["api:src/refunds.ts#validate"], related: [],
  },
}

function edit(task: Note | undefined, day: string, ...args: string[]) {
  const result = todo(task ? [page, task] : [page], args, day)
  if (typeof result === "string") throw new Error(result)
  return result
}

test("refund fix retains knowledge evidence and its original weekly outcome after reopening", () => {
  const task = edit(undefined, "2026-12-14", "add", "Prevent duplicate refunds")
  task.data.knowledge = ["[[wiki/billing/refunds#Validation|Refund rules]]"]
  const planned = edit(task, "2026-12-14", "schedule", "T-001", "2026-W51")
  const started = edit(planned, "2026-12-15", "start", "T-001")
  const done = edit(started, "2026-12-18", "done", "T-001", "PR #21")
  const reopened = edit(done, "2026-12-21", "reopen", "T-001", "race detected")
  const notes = [page, reopened]
  expect(knowledge(notes, ["lint"])).toBe("OK")
  expect(knowledge(notes, ["explore", "T-001"])).toContain("-> knowledge: wiki/billing/refunds.md\nrefunds [verified] (wiki/billing/refunds.md)\n  -> source: api:src/refunds.ts#validate")
  expect(knowledge(notes, ["impact", "api"])).toContain("<- task: work/tasks/T-001.md\nT-001 Prevent duplicate refunds [ready]")
  const past = report(notes, "weekly", ["2026-W51"], "2026-12-21")
  expect(past).toContain("2026-12-18 done PR \\#21")
  expect(past).toEqual(report([page, done], "weekly", ["2026-W51"], "2026-12-20"))
  expect(report(notes, "weekly", [], "2026-12-21")).toContain("race detected · reopened")
})

test("reconciling an observed completion preserves its recorded date and clears drift", () => {
  const task = edit(undefined, "2026-12-01", "add", "Audit refunds")
  task.data.status = "done"
  task.data.completed = "2026-12-02"
  const fixed = edit(task, "2026-12-20", "reconcile", "T-001", "manual update")
  expect(fixed.data.completed).toBe("2026-12-02")
  expect(fixed.data.activity).toEqual(["2026-12-01 inbox", "2026-12-20 done reconciled manual update"])
  expect(todo([fixed], ["drift"], "2026-12-20")).toBe("No tasks.")
  expect(report([fixed], "weekly", [], "2026-12-20")).toContain("observation")
  expect(edit(fixed, "2026-12-21", "reopen", "T-001").data.completed).toBeUndefined()
})

test("malformed task sources cannot substitute for completion evidence", () => {
  const task = edit(undefined, "2026-12-14", "add", "Audit refunds")
  task.data.knowledge = ["[[wiki/billing/refunds]]"]
  task.data.sources = ["invalid\nsource"]
  const notes = [page, edit(task, "2026-12-14", "done", "T-001")]
  expect(report(notes, "weekly", [], "2026-12-14")).toContain("completion without detail or source")
})
