import { afterEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { initialize, readVault } from "../src/workspace/vault"
import { checkViews } from "../src/workspace/obsidian"

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

const dir = "TaskNotes/Views"
const board = `${dir}/kanban-default.base`
const data = ".obsidian/plugins/tasknotes/data.json"
const old = `filters:
  and:
    - file.hasTag("task") # keep
    - file.hasTag("archived") != true
views:
  - type: tasknotesKanban
    name: Kanban Board
    columnWidth: 333
    collapsedColumns: '{"note.status":["done","in-progress"]}'
`

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "tasknotes views-"))
  roots.push(root)
  const run = (...args: string[]) => execFileSync(process.execPath, [resolve(import.meta.dir, "../src/workspace/cli.ts"), ...args], { cwd: root, encoding: "utf8", stdio: "pipe" }).trim()
  const read = (name: string) => readFileSync(join(root, name), "utf8")
  const write = (name: string, text: string) => {
    mkdirSync(join(root, dirname(name)), { recursive: true })
    writeFileSync(join(root, name), text)
  }
  initialize(root, ["tasks"], true, ["tasknotes"])
  write(board, old)
  return { root, read, write, run }
}

test("init reports legacy filters; only explicit apply backs up and patches; rerun does nothing", () => {
  const { root, read, write, run } = fixture()
  const ignored = `${dir}/pomodoro-stats.base`
  write(ignored, old)
  run("todo", "add", "Untimed")
  const original = read("work/tasks/T-001.md")
  expect(run("init", "tasks")).toContain(board)
  expect(run("init", "tasks", "--apply")).toContain("tasknotes-views --apply")
  expect(run("tasknotes-views")).toContain(board)
  expect(read(board)).toBe(old)
  expect(readdirSync(root)).not.toContain(".iolaus")
  const applied = run("tasknotes-views", "--apply")
  const backup = applied.match(/\.iolaus\/tasknotes-view-backup\.[\w-]+/)![0]
  expect(read(`${backup}/kanban-default.base`)).toBe(old)
  expect(read(board)).toEqual(old.replace('file.hasTag("task")', 'file.folder == "work/tasks"\n    - file.ext == "md"\n    - note.type == "task"'))
  expect(read(ignored)).toBe(old)
  expect(read("work/tasks/T-001.md")).toBe(original)
  expect(run("tasknotes-views", "--apply")).not.toContain("backup.")
  expect(readdirSync(join(root, ".iolaus"))).toHaveLength(1)
})

test("profile upgrades preserve legacy navigation, custom Base and disabled default creation", () => {
  const { read, write, run } = fixture()
  expect(read("Home.md")).toContain("TaskNotes/Views/tasks-default.base#Inbox")
  const legacy = "views/TaskNotes.base"
  const home = "[[views/TaskNotes.base#Open work]]\n"
  const settings = JSON.stringify({ ...JSON.parse(read(data)), autoCreateDefaultBasesFiles: false })
  write("Home.md", home)
  write(legacy, old)
  write(data, settings)
  const args = ["init", "tasks", "--profile", "custom", "--plugins", "tasknotes", "--merge-settings"]
  for (const flags of [[], ["--apply"]]) {
    const output = run(...args, ...flags)
    expect(output).toContain("missing default files")
    expect(output).toContain("tasknotes-views --apply")
    expect(read(board)).toBe(old)
    expect(read(data)).toBe(settings)
  }
  run("tasknotes-views", "--apply")
  expect(read("Home.md")).toBe(home)
  expect(read(legacy)).toBe(old)
  expect(read(data)).toBe(settings)
})

test("do not apply partial changes on ambiguous defaults, mismatched settings, remapping or symlinks", () => {
  for (const conflict of ["yaml", "settings", "redirect", "shared", "symlink", "hardlink", "backup", "version"]) {
    const { root, read, write, run } = fixture()
    const path = `${dir}/agenda-default.base`
    if (conflict === "yaml") write(path, "filters: [")
    if (conflict === "settings") write(data, JSON.stringify({ ...JSON.parse(read(data)), taskIdentificationMethod: "tag" }))
    if (conflict === "redirect") write(data, JSON.stringify({ ...JSON.parse(read(data)), commandFileMapping: { "open-kanban-view": "../other.base" } }))
    if (conflict === "shared") write(data, JSON.stringify({ ...JSON.parse(read(data)), commandFileMapping: { "pomodoro-stats-base": board } }))
    if (conflict === "version") write(".obsidian/plugins/tasknotes/manifest.json", '{"id":"tasknotes","version":"4.0.0"}')
    if (conflict === "symlink") symlinkSync(join(root, board), join(root, path))
    if (conflict === "hardlink") linkSync(join(root, board), join(root, path))
    if (conflict === "backup") symlinkSync(join(root, dir), join(root, ".iolaus"))
    expect(() => run("tasknotes-views", "--apply")).toThrow()
    expect(read(board)).toBe(old)
    expect(readdirSync(join(root, dir)).some(name => name.startsWith("tasknotes-view-backup"))).toBe(false)
  }
})

test("live checks catch the old invisible inbox, stale plugin index and a divergent native query", () => {
  const { root, read, write, run } = fixture()
  for (const [file, kind, name] of [["calendar", "Calendar", "Calendar"], ["agenda", "Calendar", "Agenda"], ["mini-calendar", "MiniCalendar", "Due"]]) {
    write(`${dir}/${file}-default.base`, old.replace("tasknotesKanban", `tasknotes${kind}`).replace("Kanban Board", name))
  }
  write(`${dir}/tasks-default.base`, `filters:\n  and:\n    - file.hasTag("task")\nviews:\n  - type: tasknotesTaskList\n    name: All Tasks\n  - type: tasknotesTaskList\n    name: Inbox\n`)
  write(`${dir}/relationships.base`, "views:\n" + ["Subtasks", "Occurrences", "Blocked By", "Blocking"].map(name =>
    `  - type: tasknotes${["Subtasks", "Blocking"].includes(name) ? "Kanban" : "TaskList"}\n    name: ${name}\n    filters:\n      and:\n        - file.hasTag("task")\n`).join(""))
  run("todo", "add", "Inbox task")
  const external = "work/tasks/External.md"
  write(external, "---\ntype: task\nid: external-123\ntitle: From TaskNotes\nstatus: done\ntags: [archived]\n---\n")
  const { notes } = readVault(root, false)
  const task = "work/tasks/T-001.md"
  const paths = `${task}\n${external}`
  let index = `=> ${JSON.stringify([[task, false, "inbox"], [external, true, "done"]])}`
  let omit = ""
  const check = () => checkViews(root, notes, "2026-12-15", "Example", args => {
    expect(args[0]).toBe("vault=Example")
    if (args[1] === "vault") return root
    if (args[1] === "eval") return index
    if (args[3] === "view=This week" || args[3] === `view=${omit}`) return ""
    return args[3].toLowerCase() === "view=all tasks" ? paths : task
  })
  expect(() => check()).toThrow("tasknotes-views")
  run("tasknotes-views", "--apply")
  expect(check()).toContain("Kanban Board: 1")
  expect(check()).toContain("Inbox: 1")
  for (omit of ["Kanban Board", "Inbox", "All Tasks", "Calendar", "Agenda", "Due"]) expect(() => check()).toThrow(omit)
  write(board, read(board).replace("views:", '    - priority == "high"\nviews:'))
  omit = "Kanban Board"
  expect(check()).toContain("Kanban Board: 0/1 source notes; check additional filters manually")
  omit = ""
  index = index.replace('"inbox"', '"done"')
  expect(() => check()).toThrow("TaskNotes index")
  index = '=> []'
  expect(() => check()).toThrow("TaskNotes index")
  index = '=> null'
  expect(() => check()).toThrow("TaskNotes")
})
