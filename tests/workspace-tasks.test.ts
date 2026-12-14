import { expect, test } from "bun:test"
import type { Note } from "../src/workspace/notes"
import { todo } from "../src/workspace/tasks"
import { report } from "../src/workspace/reports"

const day = "2026-12-31"
function change(note: Note, command: string, detail = "", today = day) {
  const result = todo([note], [command, "T-001", ...(detail ? [detail] : [])], today)
  if (typeof result === "string") throw new Error(result)
  return result
}
function add() {
  const note = todo([], ["add", "Ship", "it"], day)
  if (typeof note === "string") throw new Error(note)
  return note
}

test("edits preserve custom metadata, body and original history", () => {
  const note = add()
  note.body = "Keep me"
  note.data.extra = [42]
  const planned = change(note, "plan", "ship-it")
  const started = change(planned, "start")
  const blocked = change(started, "block", "needs approval")
  expect(blocked.body).toBe(note.body)
  expect(blocked.data).toMatchObject({ extra: [42], plan: "ship-it", started: day, status: "blocked" })
  expect(note.data.activity).toEqual([`${day} inbox`])
  expect(todo([started], ["today"], day)).toContain("Ship it")
  expect(todo([blocked], ["blocked"], day)).toContain("T-001")
  expect(change(change(blocked, "review"), "cancel").data.status).toBe("cancelled")
})

test("weekly snapshots use event dates across ISO years, not today's status", () => {
  const scheduled = change(add(), "schedule", "2026-W53")
  expect(todo([scheduled], ["week"], "2027-01-01")).toContain("T-001")
  const done = change(scheduled, "done", "PR #21", "2027-01-01")
  const reopened = change(done, "reopen", "regression", "2027-01-04")
  expect(reopened.data.completed).toBeUndefined()
  const previous = report([reopened], "weekly", ["2026-W53"], "2027-01-05")
  expect(previous).toContain("2027-01-01 done PR")
  expect(previous).not.toContain("regression")
  expect(previous).not.toContain("delayed")
  expect(report([reopened], "retro", ["progress"], "2027-01-05")).toContain("reopened")
  expect(report([reopened], "daily", ["risk"], "2027-01-05")).toContain("delayed")
})

test("manual status edit requires explicit observation, not backdated completion", () => {
  const note = add()
  note.data.status = "done"
  expect(todo([note], [], day)).toContain("reconcile")
  expect(() => change(note, "reopen")).toThrow(/Reconcile/)
  const fixed = change(note, "reconcile", "", "2027-01-04")
  expect(fixed.data.completed).toBeUndefined()
  expect(todo([fixed], ["drift"], "2027-01-04")).toBe("No tasks.")
  const dragged = { ...note, data: { ...note.data, status: "in-progress" } }
  expect(change(dragged, "reconcile", "", "2027-01-04").data.started).toBeUndefined()
  expect(fixed.data.activity).toEqual([`${day} inbox`, "2027-01-04 done reconciled"])
  expect(report([fixed], "weekly", ["2026-W53"], "2027-01-04")).not.toContain("done")
  expect(report([fixed], "daily", [], "2027-01-04")).toContain("observation")
})

test("delayed, moved, unplanned and unsupported completions", () => {
  const moved = change(change(add(), "schedule", "2026-W53"), "defer", "2027-W01")
  expect(report([moved], "weekly", ["plan"], day)).toContain("rescheduled")
  const result = report([change(add(), "done")], "retro", [], day)
  expect(result).toContain("unplanned")
  expect(result).toContain("unplanned · done")
  expect(result).toContain("without detail")
  const note = add()
  note.data.due = day
  expect(todo([note], ["overdue"], "2027-01-01")).toContain("T-001")
})

test("reject ambiguous or invalid input", () => {
  expect(() => todo([add(), add()], [], day)).toThrow()
  expect(() => change(add(), "schedule", "2027-W53")).toThrow()
  expect(() => change(add(), "plan", "../x")).toThrow()
  expect(() => change(add(), "block", "why\n# heading")).toThrow()
  expect(() => change(add(), "reopen")).toThrow()
  expect(() => report([], "weekly", ["risk", "plan"], day)).toThrow()
  expect(() => report([], "daily", ["2026-02-29"], day)).toThrow()
})
