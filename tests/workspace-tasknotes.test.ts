import { expect, test } from "bun:test"
import { knowledge } from "../src/workspace/knowledge"
import { parseNote, serializeNote, type Note } from "../src/workspace/notes"
import { report } from "../src/workspace/reports"
import { tasks, todo } from "../src/workspace/tasks"

const day = "2026-12-14"
const uuid = "019b5a54-c2c0-78b5-bfa6-2b5722d6b136"
function external(data: Note["data"] = {}, stem = "核对 API (2)"): Note {
  return { path: `work/tasks/${stem}.md`, body: "Body", data: { type: "task", status: "open", ...data } }
}
function edit(note: Note, ...args: string[]) {
  const result = todo([note], args, day)
  if (typeof result === "string") throw new Error(result)
  return result
}

test("TaskNotes UUID and path remain distinct; edits preserve rich frontmatter", () => {
  const note = external({ id: uuid, title: "Check", scheduled: `${day}T09:00`, due: `${day}T12:00:00+08:00`,
    dateCreated: `${day}T02:00:00Z`, projects: ["[[App]]"], reminders: [{ offset: "-PT1H" }], priority: "high" })
  const original = serializeNote(note)
  expect(todo([note], ["today"], day)).toContain(`[[work/tasks/核对 API (2)|${uuid}]]`)
  expect(todo([note], ["week"], day)).toContain(uuid)
  expect(todo([note], ["overdue"], "2026-12-15")).toContain(uuid)
  const planned = edit(note, "schedule", uuid, "2026-W52")
  const done = edit(planned, "done", uuid)
  expect(done.path).toBe(note.path)
  expect(parseNote(done.path, serializeNote(done, original))).toMatchObject({ body: note.body, data: {
    ...note.data, status: "done", planned_week: "2026-W52", completed: day, completedDate: day,
    activity: [`${day} planned 2026-W52`, `${day} done`],
  } })
  expect(edit(done, "reopen", uuid).data.completedDate).toBeUndefined()
})

test("missing ID uses the stem without inventing activity or requiring optional links", () => {
  const task = external({ status: "done", completedDate: "2026-12-12" })
  expect(knowledge([task], ["lint"])).toBe("OK")
  expect(knowledge([task], ["explore", "核对 API (2)"])).toContain(task.path)
  expect(tasks([task])[0]).toMatchObject({ drift: false, events: [] })
  const reopened = edit(task, "reopen", "核对 API (2)")
  expect(reopened.data.activity).toEqual([`${day} ready reopened`])
  expect(reopened.data.id).toBeUndefined()
  expect(reopened.data.completedDate).toBeUndefined()
})

test("identity reserves filenames as well as IDs, including numeric aliases", () => {
  for (const stem of ["../escape", "a/b", "unsafe#heading", "x|alias", "x]]", "x\\y", ".hidden", "x\ny"])
    expect(() => tasks([external({}, stem)])).toThrow()
  const note = external({ id: uuid }, "T-009")
  for (const other of [external({ id: uuid.toUpperCase() }), external({}, "t-9"), external({ id: "T-9" })])
    expect(() => tasks([note, other])).toThrow()
  expect(edit(note, "add", "another").data.id).toBe("T-010")
  expect(() => tasks([external({ scheduled: "2026-02-29T09:00" })])).toThrow()
})

test("calendar placement, local clipping, overlap across tasks, invalid and running entries", () => {
  const utc = (local: string) => new Date(local).toISOString()
  const a = external({ scheduled: `${day}T11:00`, totalTrackedTime: 999, timeEntries: [
    { startTime: utc("2026-12-13T23:30:00"), endTime: utc(`${day}T01:00:00`) },
    { startTime: utc(`${day}T23:50:00`), endTime: utc("2026-12-15T00:30:00") },
    { startTime: `${day}T09:00` }, { startTime: "bad", endTime: "wrong" },
    { startTime: `${day}T10:00`, endTime: `${day}T09:00` },
  ] })
  const b = external({ timeEntries: [{ startTime: `${day}T00:30`, endTime: utc(`${day}T01:30`) }] }, "Other")
  for (const kind of ["daily", "weekly"] as const) {
    const output = report([a, b], kind, [day], "2026-12-21")
    expect(output).toContain(`scheduled ${day}`)
    expect(output).toContain(`Tracked time: ${kind === "daily" ? 100 : 130} min`)
    expect(output).toContain("counted once")
    expect(output).toContain("unfinished")
    expect(output).toContain("missing status history")
  }
})
