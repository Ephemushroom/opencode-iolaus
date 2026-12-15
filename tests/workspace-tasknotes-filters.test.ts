import { expect, test } from "bun:test"
import { analyzeFilters } from "../src/workspace/tasknotes-filters"

const tag = 'file.hasTag("task")'
const scope = 'file.folder == "work/tasks"\n    - file.ext == "md"\n    - note.type == "task"'
const tasks = `filters:
  and:
    - '${tag}' # identity
    - file.hasTag("archived") != true
    - file.inFolder("archive") != true
    - or:
        - ${tag}
        - not:
            - ${tag}
formulas:
  example: ${tag}
views:
  - type: tasknotesTaskList
    name: Today
    filters:
      and:
        - ${tag}
  - type: tasknotesTaskList
    name: "Archived"`

test("only direct task identity changes, preserving CRLF, comments and view filters", () => {
  for (const expression of [`'${tag}'`, 'list(note["type"]).contains("task")', JSON.stringify(tag), 'note.type == "task"']) {
    const raw = tasks.replaceAll("\n", "\r\n").replace(`'${tag}'`, expression)
    const text = tasks.replace(`'${tag}'`, scope).replaceAll("\n", "\r\n")
    expect(analyzeFilters("tasks", raw)).toEqual({ text, changes: 1, views: ["Today", "Archived"] })
    expect(analyzeFilters("tasks", text)).toEqual({ text, changes: 0, views: ["Today", "Archived"] })
  }
})

test("default view types and partial scope", () => {
  for (const [kind, type] of [["agenda", "Calendar"], ["calendar", "Calendar"], ["mini-calendar", "MiniCalendar"], ["kanban", "Kanban"]] as const) {
    const raw = `filters:\n  and:\n    - file.folder == "work/tasks"\n    - ${tag}\nviews:\n  - type: tasknotes${type}\n    name: Example`
    expect(analyzeFilters(kind, raw).text).toBe(raw.replace(tag, 'file.ext == "md"\n    - note.type == "task"'))
  }
})

test("relationships scope four named views, never Projects or custom views", () => {
  const names = ["Subtasks", "Occurrences", "Projects", "Blocked By", "Blocking", "Other"]
  const render = (aligned: boolean) => "views:\n" + names.map(name => `  - type: tasknotes${["Subtasks", "Blocking"].includes(name) ? "Kanban" : "TaskList"}
    name: ${name}
    filters:
      and:
        - ${aligned && !["Projects", "Other"].includes(name) ? scope.replaceAll("\n", "\n    ") : tag}
        - file.hasLink(this.file) && list(note.projects).contains(this.file.asLink())
`).join("")
  expect(analyzeFilters("relationships", render(false))).toEqual({ views: names, changes: 4, text: render(true) })
  expect(analyzeFilters("relationships", render(true)).changes).toBe(0)
  for (const bad of [render(false).replace("Blocking", "Unknown"), render(false).replace(tag, "false"), render(false).replace("tasknotesKanban", "table")]) {
    expect(() => analyzeFilters("relationships", bad)).toThrow()
  }
})

test("reject missing, malformed, ambiguous and conflicting filters", () => {
  for (const value of ["[", "status == 1", `&anchor ${tag}`, `${tag}\n    - ${tag}`, ...[
    'note.type == "project"', 'file.folder == "elsewhere"', 'file.ext != "md"', 'file.inFolder("work")', 'list(note["type"]).contains("other")',
  ].map(filter => `${tag}\n    - ${filter}`)]) {
    expect(() => analyzeFilters("tasks", tasks.replace(`'${tag}'`, value))).toThrow()
  }
  for (const raw of [tasks.replace("and:", "or:"), tasks.replace("Today", "Archived"), tasks.replace("tasknotesTaskList", "table"), tasks + "\nviews: []"]) {
    expect(() => analyzeFilters("tasks", raw)).toThrow()
  }
})
