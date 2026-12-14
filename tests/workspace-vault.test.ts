import { afterEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
import { parse } from "yaml"
import { parseNote } from "../src/workspace/notes"
import { initialize, readVault, saveTask } from "../src/workspace/vault"
import { checkBoard } from "../src/workspace/obsidian"

const roots: string[] = []
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "iolaus workspace-"))
  roots.push(root)
  const read = (name: string) => readFileSync(join(root, name), "utf8")
  const run = (...args: string[]) => execFileSync(process.execPath, [resolve(import.meta.dir, "../src/workspace/cli.ts"), ...args], {
    cwd: root, encoding: "utf8", stdio: "pipe",
  }).trim()
  return { root, read, run }
}
afterEach(() => { for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true }) })

test("optional Obsidian queries pin the vault, reject other roots and check actual board membership", () => {
  const { root, run } = fixture()
  run("init", "tasks", "--apply")
  run("todo", "add", "Scheduled")
  run("todo", "schedule", "T-001", "2026-W51")
  run("todo", "add", "Inbox")
  const { notes } = readVault(root, false)
  const calls: string[][] = []
  const check = (cli: (args: string[]) => string) => checkBoard(root, notes, "2026-12-14", "QA home", cli)
  expect(() => check(args => { calls.push(args); return tmpdir() })).toThrow("does not match")
  expect(calls).toEqual([["vault=QA home", "vault", "info=path"]])
  expect(check(args => {
    if (args[1] === "vault") return `${root}\n`
    expect(args).toEqual(["vault=QA home", "base:query", "path=views/Tasks.base", expect.any(String), "format=paths"])
    return args[3] === "view=This week" ? "work/tasks/T-001.md\n" : "work/tasks/T-002.md\nwork/tasks/T-001.md\n"
  })).toContain("This week: 1 matching notes")
  expect(() => check(args => args[1] === "vault" ? root : "")).toThrow("paths differ")
})

test("opt-in preview, minimal modules, non-destructive upgrade and native Kanban grouping", () => {
  const { root, read, run } = fixture()
  expect(run("init", "knowledge")).not.toContain("commands/")
  expect(readdirSync(root)).toEqual([])
  expect(() => run("todo", "add", "nothing")).toThrow("Workspace.md")
  initialize(root, ["knowledge"], true)
  const home = read("Home.md")
  expect(home).not.toContain("Tasks.base")
  mkdirSync(join(root, ".opencode/commands"), { recursive: true })
  writeFileSync(join(root, ".opencode/commands/todo.md"), "User workflow")
  expect(run("init", "--apply")).toContain("preserve")
  expect(read(".opencode/commands/todo.md")).toBe("User workflow")
  expect(read("Home.md")).toBe(home)
  expect(run("init")).not.toContain("create:")
  const board = parse(read("views/Tasks.base"))
  expect(board.views[0]).toMatchObject({ type: "kanban", groupBy: { property: "note.status" } })
  expect(board.views[0].filters.and[0]).toContain("GGGG-[W]WW")
  expect(board.views[1].groupOrder).toContain("in-progress")
  expect(board.views[2].type).toBe("table")
  for (const name of ["Knowledge", "Journal"]) expect(parse(read(`views/${name}.base`)).views.length).toBeGreaterThan(0)
})

test("CLI edits preserve human notes, detect board drift and keep report snapshots immutable", () => {
  const { root, read, run } = fixture()
  run("init", "--apply")
  const task = "work/tasks/T-001.md"
  expect(run("todo", "--preview", "add", "处理退款")).toContain(task)
  expect(run("todo", "list")).toBe("No tasks.")
  run("todo", "add", "处理退款: #21")
  const human = read(task).replace("status: inbox", "status: blocked\ncustom: keep # handwritten") + "## Notes\n\n保留正文\n"
  writeFileSync(join(root, task), human)
  expect(run("todo", "drift")).toContain("T-001")
  expect(() => run("todo", "done", "T-001")).toThrow("Reconcile")
  run("todo", "reconcile", "T-001")
  run("todo", "start", "T-001")
  run("todo", "done", "T-001", "PR #21")
  expect(read(task)).toContain("custom: keep # handwritten")
  expect(parseNote(task, read(task)).body).toBe("## Notes\n\n保留正文\n")
  const path = run("weekly", "report", "--save")
  const saved = read(path)
  expect(saved).toContain("PR \\#21")
  run("todo", "reopen", "T-001")
  expect(run("daily", "report")).toContain("reopened")
  expect(() => run("weekly", "report", "--save")).toThrow("already exists")
  expect(read(path)).toBe(saved)
})

test("wiki traverses vault-root wikilinks, reports incomplete provenance without mutating notes", () => {
  const { root, read, run } = fixture()
  run("init", "--apply")
  run("todo", "add", "Review")
  const page = read("templates/Knowledge.md").replace("replace-with-stable-id", "refunds").replace("repos: []", "repos: [billing]")
  writeFileSync(join(root, "wiki/Refunds.md"), page)
  const task = "work/tasks/T-001.md"
  writeFileSync(join(root, task), read(task).replace("knowledge: []", 'knowledge: ["[[wiki/Refunds]]"]'))
  expect(run("wiki", "explore", "T-001")).toContain("refunds [unverified]")
  expect(run("wiki", "impact", "billing")).toContain("T-001")
  expect(run("wiki", "lint")).toContain("missing revision: billing")
  expect(read("wiki/Refunds.md")).toBe(page)
})

test("reject conflicting paths, unsafe YAML and stale write previews", () => {
  const { root, run } = fixture()
  const other = fixture()
  symlinkSync(other.root, join(root, "views"))
  expect(() => initialize(root, [], true)).toThrow("regular workspace path")
  expect(readdirSync(root)).toEqual(["views"])
  expect(readdirSync(other.root)).toEqual([])
  expect(() => parseNote("test.md", "---\nid: 1\nid: 2\n---\n")).toThrow()
  expect(() => parseNote("test.md", "---\nid: &id 1\nother: *id\n---\n")).toThrow()
  other.run("init", "--apply")
  other.run("todo", "add", "Review")
  const { notes, originals } = readVault(other.root, false)
  other.run("todo", "start", "T-001")
  expect(() => saveTask(other.root, notes[0], originals)).toThrow("Task changed")
  expect(() => run("init", "../elsewhere", "--apply")).toThrow("Choose modules")
})
