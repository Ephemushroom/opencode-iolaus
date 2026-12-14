import { expect, test } from "bun:test"
import { parseNote, serializeNote, type Note } from "../src/workspace/notes"
import { pluginFiles } from "../src/workspace/plugins"
import { closed, tasks, todo } from "../src/workspace/tasks"

const config = JSON.parse(pluginFiles(["tasknotes"])[".obsidian/plugins/tasknotes/data.json"])
const day = "2026-12-14"

function change(notes: Note[], ...args: string[]) {
  const result = todo(notes, args, day)
  if (typeof result === "string") throw new Error(result)
  return result
}

test("TaskNotes identifies new tasks, excludes templates and agrees on terminal states", () => {
  const note = change([], "add", "Review API")
  expect(config.excludedFolders).toBe("templates")
  expect(note.path).toBe(`${config.tasksFolder}/${note.data.id}.md`)
  expect(note.data[config.taskPropertyName]).toBe(config.taskPropertyValue)
  expect(note.data).toMatchObject({ status: config.defaultTaskStatus, priority: config.defaultTaskPriority, projects: [] })
  for (const { value, isCompleted } of config.customStatuses) {
    const data = { type: "task", status: value, ...(isCompleted && { completedDate: day }) }
    expect(closed(value)).toBe(isCompleted)
    expect(tasks([{ ...note, data }])[0].drift).toBe(false)
  }
  expect(change([note], "cancel", "T-001").data.completedDate).toBe(day)
})

test("external cancellation and CLI reconciliation preserve calendar placement and rich fields", () => {
  const note = change([], "add", "Review API")
  const planned = change([note], "schedule", "T-001", "2026-W52")
  const data = { ...planned.data, status: "cancelled", completedDate: day, scheduled: `${day}T16:00`,
    dateCreated: `${day}T08:00:00+08:00`, projects: ["[[App]]"], timeEntries: [{ startTime: "2026-12-13T23:00:00Z" }] }
  const text = serializeNote({ ...planned, data, body: "Keep me" })
  const updated = change([parseNote(note.path, text)], "reconcile", "T-001")
  const saved = parseNote(note.path, serializeNote(updated, text))
  expect(saved).toMatchObject({ body: "Keep me", data: { ...data, activity: updated.data.activity } })
  expect(tasks([saved])[0]).toMatchObject({ drift: false, scheduled: day, week: "2026-W52" })
})
