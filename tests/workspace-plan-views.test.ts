import { expect, test } from "bun:test"
import { parse } from "yaml"
import { parseNote, serializeNote, type Note } from "../src/workspace/notes"
import { planHomeSection, planInsightsSection, planViewFiles } from "../src/workspace/plan-views"
import { scaffold } from "../src/workspace/scaffold"
import { todo } from "../src/workspace/tasks"

test("plan navigation is opt-in and does not require Dataview or change task tables", () => {
  const original = scaffold(["tasks"])
  const visible = scaffold(["tasks"], [], true)
  expect(original["views/Specs.base"]).toBeUndefined()
  expect(original["Home.md"]).not.toContain("views/Tickets.base")
  expect(visible["views/Tasks.base"]).toBe(original["views/Tasks.base"])
  expect(visible["views/Insights.md"]).toBeUndefined()
  expect(visible["Home.md"]).toContain(planHomeSection)
  expect(scaffold(["knowledge"], ["dataview"])["views/Insights.md"]).not.toContain(planInsightsSection)
  expect(scaffold(["knowledge"], ["dataview"], true)["views/Insights.md"]).toContain(planInsightsSection)
  for (const [path, content] of Object.entries(planViewFiles())) {
    expect(visible[path]).toBe(content)
    for (const view of parse(content).views.slice(0, 3)) expect(planHomeSection).toContain(`${path}#${view.name}`)
  }
})

test("native views scope plan notes, link titles and derive relations from the vault", () => {
  const files = planViewFiles()
  const specs = parse(files["views/Specs.base"]), tickets = parse(files["views/Tickets.base"])
  for (const [base, type, pending] of [[specs, "spec", "proposed"], [tickets, "ticket", "pending"]] as const) {
    expect(base.filters.and).toContain(`note.type == "${type}"`)
    expect(base.filters.and.join(" ")).toContain("work/plans/")
    expect(base.formulas.Title).toBe("file.asLink(note.title)")
    expect(base.views[0].name).toBe(`All ${type}s`)
    expect(base.views[0].filters).toBeUndefined()
    expect(base.views[1].filters.and).toEqual([`note.status == "${pending}"`])
    expect(base.views[2].filters.and).toEqual(['note.status == "in-progress"'])
  }
  expect(specs.formulas.LinkedTasks).toContain("work/tasks")
  expect(specs.formulas.Tickets).toContain("file.backlinks")
  expect(tickets.views[0].order).toContain("note.spec")
})

test("todo plan only adds the spec link in visible mode and preserves custom edits", () => {
  const source = "---\ntype: task\nstatus: ready\ncustom: keep # comment\n---\nBody\n"
  const task = parseNote("work/tasks/T-001.md", source)
  const args = ["plan", "T-001", "new-plan"]
  const day = "2026-12-15"
  const original = todo([task], args, day) as Note
  expect(original.data.plan).toBe("new-plan")
  expect(original.data.spec).toBeUndefined()
  const visible = todo([task], args, day, true) as Note
  expect(visible.data).toEqual({ ...original.data, spec: "[[work/plans/new-plan/spec]]" })
  expect(serializeNote(visible, source)).toContain("custom: keep # comment\n")
  expect(visible.body).toBe(task.body)
  expect(task.data.plan).toBeUndefined()
  expect(() => todo([task], ["plan", "T-001", "../bad"], day, true)).toThrow("Invalid plan slug")
})
