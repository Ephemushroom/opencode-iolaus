import { afterEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
import { parse } from "yaml"
import { parseNote } from "../src/workspace/notes"
import { initialize, readVault, saveTask } from "../src/workspace/vault"
import { checkViews, noteLinks } from "../src/workspace/obsidian"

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

test("knowledge health diagnoses names and navigation; domain aliases filter local topics without writes", () => {
  const { root, run, read } = fixture()
  run("init", "knowledge", "--apply")
  const registry = "docs/knowledge-domains.md"
  const data = read(registry) + "| billing | Billing | 计费 | Refunds |\n"
  writeFileSync(join(root, registry), data)
  mkdirSync(join(root, "wiki/billing"))
  writeFileSync(join(root, "wiki/Index.md"), "[[wiki/billing/Refunds\\|Refunds]]")
  for (const id of ["Refunds", "Invoices"]) writeFileSync(join(root, `wiki/billing/${id}.md`), `---
type: knowledge
id: ${id}
domain: Billing
aliases: [Fees]
related: ["[[wiki/billing/Refunds]]"]
---
# ${id}\n`)
  const health = run("wiki", "health")
  expect(health).toContain("Topics: 2; needs review: 2")
  expect(health).toContain("Invoices.md: not linked")
  expect(health).not.toContain("Refunds.md: not linked")
  expect(health).toContain("duplicate name or alias")
  expect(health).toContain("depends_on")
  expect(run("wiki", "search", "--domain", "计费").split("\n")).toHaveLength(2)
  expect(read(registry)).toBe(data)
  writeFileSync(join(root, registry), data + "| ledger | Ledger | 计费 | |\n")
  expect(() => run("wiki", "search", "--domain", "计费")).toThrow("Ambiguous domain")
})

test("Charts alone prepares settings and a readable trend without activation or overwrites", () => {
  const { root, run, read } = fixture()
  const args = ["init", "reports", "--profile", "custom", "--plugins", "obsidian-charts"]
  const file = ".obsidian/plugins/obsidian-charts/data.json"
  expect(run("init")).not.toContain(file)
  expect(run("init", "--theme", "minimal")).not.toContain(file)
  expect(JSON.parse(run(...args, "--show", file))).toEqual({ themeable: true })
  expect(readdirSync(root)).toEqual([])
  run(...args, "--apply")
  expect(readdirSync(join(root, ".obsidian/plugins"))).toEqual(["obsidian-charts"])
  expect(readdirSync(join(root, ".obsidian/plugins/obsidian-charts"))).toEqual(["data.json"])
  expect(readdirSync(join(root, ".obsidian"))).not.toContain("community-plugins.json")
  const trend = "templates/native/Weekly-Trend.md"
  expect(read(trend)).toContain("| 40 | 80 |\n^weekly-trend")
  expect(read(trend)).toContain("id: weekly-trend\nlayout: rows")
  expect(read("Home.md")).toContain("Weekly-Trend")
  for (const marker of " /x->?!") expect(read("templates/native/Weekly-Checklist.md")).toContain(`- [${marker}] `)
  writeFileSync(join(root, file), '{"themeable":false}')
  writeFileSync(join(root, trend), "keep")
  run(...args, "--apply", "--merge-settings")
  expect(read(file)).toBe('{"themeable":false}')
  expect(read(trend)).toBe("keep")
})

test("optional Obsidian queries pin the vault, reject other roots and check actual table membership", () => {
  const { root, run } = fixture()
  run("init", "tasks", "--apply")
  run("todo", "add", "Scheduled")
  run("todo", "schedule", "T-001", "2026-W51")
  run("todo", "add", "Inbox")
  const { notes } = readVault(root, false)
  const calls: string[][] = []
  const check = (cli: (args: string[]) => string) => checkViews(root, notes, "2026-12-14", "QA home", cli)
  expect(() => check(args => { calls.push(args); return tmpdir() })).toThrow("does not match")
  expect(calls).toEqual([["vault=QA home", "vault", "info=path"]])
  expect(check(args => {
    if (args[1] === "vault") return `${root}\n`
    expect(args).toEqual(["vault=QA home", "base:query", "path=views/Tasks.base", expect.any(String), "format=paths"])
    return args[3] === "view=This week" ? "work/tasks/T-001.md\n" : "work/tasks/T-002.md\nwork/tasks/T-001.md\n"
  })).toContain("This week: 1 matching notes")
  expect(() => check(args => args[1] === "vault" ? root : "")).toThrow("paths differ")
})

test("opt-in preview, minimal modules, non-destructive upgrade and native task tables", () => {
  const { root, read, run } = fixture()
  expect(run("init", "knowledge")).not.toContain("commands/")
  expect(readdirSync(root)).toEqual([])
  expect(() => run("todo", "add", "nothing")).toThrow("Workspace.md")
  initialize(root, ["knowledge"], true)
  const home = read("Home.md")
  expect(home).not.toContain("Tasks.base")
  mkdirSync(join(root, ".opencode/commands"), { recursive: true })
  writeFileSync(join(root, ".opencode/commands/todo.md"), "User workflow")
  const existingGuide = "# Home Repo workspace\n\nReview changes before writing.\n\nLocal review policy\n"
  writeFileSync(join(root, "Workspace.md"), existingGuide)
  expect(run("init", "--apply")).toContain("preserve")
  expect(read("Workspace.md")).toBe(existingGuide)
  expect(read(".opencode/commands/todo.md")).toBe("User workflow")
  expect(read("Home.md")).toBe(home)
  expect(run("init")).not.toContain("create:")
  const { views } = parse(read("views/Tasks.base"))
  expect(views.map((v: { type: string }) => v.type)).toEqual(Array(5).fill("table"))
  expect(views[0].filters.or[0]).toContain("GGGG-[W]WW")
  expect(views[0].filters.or[1]).toContain("scheduled")
  expect(views[2].name).toBe("Today")
  for (const name of ["Knowledge", "Journal"]) expect(parse(read(`views/${name}.base`)).views.length).toBeGreaterThan(0)
})

test("CLI edits preserve human notes, detect external drift and keep report snapshots immutable", () => {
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

test("offline profiles generate only requested settings, views and DQL; existing customizations survive", () => {
  const { root, read, run } = fixture()
  const recommended = ["init", "--profile", "recommended"]
  expect(run(...recommended)).toContain("Selected: tasknotes, homepage, dataview, templater-obsidian, obsidian-icon-folder, obsidian-charts.")
  expect(readdirSync(root)).toEqual([])
  expect(() => run("init", "--profile", "custom", "--plugins", "homepage,other", "--apply")).toThrow()
  expect(() => run("init", "--plugins", "dataview", "--apply")).toThrow()
  expect(() => run(...recommended, "--show", "Home.md", "--apply")).toThrow()
  expect(() => run(...recommended, "--show", "../notes.md")).toThrow()
  expect(() => run("plugins", "--profile", "recommended", "--apply")).toThrow()
  expect(readdirSync(root)).toEqual([])
  run("init", "--profile", "custom", "--plugins", "homepage,dataview", "--apply")
  expect(readdirSync(join(root, ".obsidian/plugins")).sort()).toEqual(["dataview", "homepage"])
  expect(read("views/Insights.md").match(/```dataview\n/g)).toHaveLength(3)
  expect(read("views/Insights.md")).not.toContain("dataviewjs")
  expect(read("Home.md")).not.toContain("TaskNotes.base")
  const path = ".obsidian/plugins/dataview/data.json"
  writeFileSync(join(root, path), '{"custom":true}')
  run(...recommended, "--apply")
  const task = JSON.parse(read(".obsidian/plugins/tasknotes/data.json")).taskCreationDefaults
  expect(task.useBodyTemplate).toBe(true)
  expect(read(task.bodyTemplate)).toContain("{{details}}")
  expect(read(task.bodyTemplate)).not.toMatch(/<%|^---|T-001/)
  expect(JSON.parse(read(".obsidian/daily-notes.json")).folder).toBe("journal/notes")
  expect(readdirSync(join(root, "journal/notes"))).toEqual([])
  expect(readdirSync(join(root, "journal"))).not.toContain("weekly")
  expect(JSON.parse(read(".obsidian/templates.json")).folder).toBe("templates/native")
  expect(read("templates/templater/knowledge/Concept.md")).toContain("type: knowledge")
  expect(parse(read("views/Journal.base")).views[0].filters.or.join(" ")).not.toContain("journal/notes")
  expect(read(path)).toBe('{"custom":true}')
  expect(JSON.parse(run(...recommended, "--show", path))).toMatchObject({ enableDataviewJs: false })
  const home = run(...recommended, "--show", "Home.md")
  for (const name of ["tasks", "kanban", "agenda", "calendar"]) expect(home).toContain(`TaskNotes/Views/${name}-default.base`)
  expect(readdirSync(join(root, "views"))).not.toContain("TaskNotes.base")
  expect(read("views/Tasks.base")).not.toContain("tasknotes")
  expect(run(...recommended, "--apply")).not.toContain("create:")
  const merge = [...recommended, "--merge-settings"]
  expect(run(...merge)).toContain("add missing keys")
  expect(read(path)).toBe('{"custom":true}')
  run(...merge, "--apply")
  expect(JSON.parse(read(path))).toMatchObject({ custom: true, enableDataviewJs: false })
  writeFileSync(join(root, path), '{"custom":true,"enableDataviewJs":true}')
  run(...merge, "--apply")
  expect(JSON.parse(read(path))).toMatchObject({ custom: true, enableDataviewJs: true })
})

test("TaskNotes-created task is updated in its original file and tracked in both directions", () => {
  const { root, read, run } = fixture()
  run("init", "--profile", "recommended", "--apply")
  run("todo", "add", "From CLI")
  const id = "fd21887d-9fae-4e4e-9ad0-a41d25ffeef3"
  const file = "work/tasks/2612141p1a.md"
  writeFileSync(join(root, file), `---\ntitle: Prepare release\nstatus: inbox\npriority: normal\nscheduled: 2020-12-14T16:00\ndateCreated: 2020-12-14T21:58:22.240+08:00\ntype: task\nid: ${id}\n---\nBody`)
  expect(run("todo", "list")).toContain(id)
  expect(run("todo", "start", id)).toContain(file)
  run("todo", "done", id)
  expect(parseNote(file, read(file)).data.completedDate).toBeTruthy()
  run("todo", "reopen", id)
  expect(read(file)).toContain("scheduled: 2020-12-14T16:00")
  expect(read(file)).toEndWith("Body")
  expect(run("wiki", "lint")).toBe("OK")
  expect(readdirSync(join(root, "work/tasks"))).toHaveLength(2)
})

test("Minimal is independent from the integration profile; only portable fonts cross vaults", () => {
  const source = fixture(), destination = fixture()
  const { run, root, read } = destination
  mkdirSync(join(source.root, ".obsidian/plugins/obsidian-style-settings"), { recursive: true })
  const appearance = ".obsidian/appearance.json"
  const raw = JSON.stringify({ cssTheme: "Other", interfaceFontFamily: "测试字体, Arial", baseFontSize: 20, enabledCssSnippets: ["secret"] })
  writeFileSync(join(source.root, appearance), raw)
  writeFileSync(join(source.root, ".obsidian/plugins/obsidian-style-settings/data.json"), JSON.stringify({
    "blue-topaz-theme@@h1-font": "Noto Serif SC Black", extra: "private",
  }))
  const pack = run("appearance", "export", "--from", source.root)
  expect(pack).not.toMatch(/Other|secret|private|blue-topaz-theme|Noto Serif/)
  const path = join(source.root, "fonts.json")
  writeFileSync(path, pack)
  const flags = ["init", "--theme", "minimal", "--profile", "recommended"]
  expect(run(...flags, "--fonts-from", source.root, "--show", appearance)).toEqual(run(...flags, "--font-pack", path, "--show", appearance))
  expect(readdirSync(root)).toEqual([])
  expect(() => run("init", "--fonts-from", source.root, "--apply")).toThrow()
  expect(() => run(...flags, "--fonts-from", source.root, "--font-pack", path, "--apply")).toThrow()
  mkdirSync(join(root, ".obsidian"))
  writeFileSync(join(root, appearance), JSON.stringify({ showRibbon: false, enabledCssSnippets: ["local"] }))
  run(...flags, "--fonts-from", source.root, "--merge-settings", "--apply")
  expect(JSON.parse(read(appearance))).toMatchObject({ cssTheme: "Minimal", baseFontSize: 20, showRibbon: false,
    interfaceFontFamily: "测试字体, Arial", enabledCssSnippets: ["local"] })
  expect(readdirSync(join(root, ".obsidian"))).not.toContain("snippets")
  expect(read("Home.md")).toContain("[wide, table-100]")
  expect(read("templates/native/Knowledge.md")).not.toContain("cssclasses")
  expect(read(".obsidian/plugins/obsidian-minimal-settings/data.json")).toContain("minimal-default-dark")
  expect(readdirSync(join(root, ".obsidian/plugins"))).toHaveLength(8)
  expect(read("views/Insights.md")).toContain("Weekly-Trend")
  expect(source.read(appearance)).toEqual(raw)
  expect(run(...flags, "--fonts-from", source.root, "--merge-settings")).not.toContain("add missing keys")
})

test("Iconize uses native Lucide and preserves custom file and folder assignments on upgrade", () => {
  const { run, root, read } = fixture()
  const file = ".obsidian/plugins/obsidian-icon-folder/data.json"
  const args = ["init", "--profile", "custom", "--plugins", "obsidian-icon-folder"]
  run(...args, "--apply")
  const seed = JSON.parse(read(file))
  expect(seed.settings).toEqual({ migrated: 6, lucideIconPackType: "native", fontSize: 16 })
  expect(seed.wiki).toMatchObject({ iconName: "LiLibrary" })
  expect(seed).toMatchObject({ "views/Specs.base": "LiFileText", "views/Tickets.base": "LiTickets", "work/plans": "LiClipboardList" })
  expect(seed).toEqual(JSON.parse(run("init", "--profile", "recommended", "--show", file)))
  const custom = { settings: { ...seed.settings, fontSize: 18 }, wiki: "LiStar", work: { iconName: "LiPen" }, "other.md": "LiBook" }
  writeFileSync(join(root, file), JSON.stringify(custom))
  run(...args, "--merge-settings", "--apply")
  expect(JSON.parse(read(file))).toEqual({ ...seed, ...custom })
  expect(run(...args, "--merge-settings")).not.toContain("add missing keys")
  const previous = JSON.stringify({ settings: { migrated: 5 }, "Home.md": "LiStar" })
  writeFileSync(join(root, file), previous)
  expect(() => run(...args, "--merge-settings", "--apply")).toThrow("Review the existing Iconize")
  expect(read(file)).toBe(previous)
})

test("wiki traverses vault-root wikilinks, reports incomplete provenance without mutating notes", () => {
  const { root, read, run } = fixture()
  run("init", "--apply")
  run("todo", "add", "Review")
  const page = read("templates/native/Knowledge.md").replace(/^id: .*$/m, "id: refunds").replace("repos: []", "repos: [billing]")
  writeFileSync(join(root, "wiki/Refunds.md"), page)
  const task = "work/tasks/T-001.md"
  writeFileSync(join(root, task), read(task).replace("knowledge: []", 'knowledge: ["[[wiki/Refunds]]"]'))
  expect(run("wiki", "explore", "T-001")).toContain("refunds [unverified]")
  expect(run("wiki", "impact", "billing")).toContain("T-001")
  expect(run("wiki", "lint")).toContain("missing revision: billing")
  const { notes } = readVault(root, true)
  const calls: string[][] = []
  const links = (path: string) => noteLinks(root, notes, "QA", path, args => { calls.push(args); return args[1] === "vault" ? root : "wiki/Flow.md" })
  expect(() => links("wiki/../Home.md")).toThrow()
  expect(calls).toHaveLength(0)
  expect(links("wiki/Refunds.md")).toContain("backlinks:\nwiki/Flow.md")
  expect(calls.map(args => args[1])).toEqual(["vault", "links", "vault", "backlinks"])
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
  expect(() => saveTask(other.root, notes[0], originals)).toThrow("T-001.md changed")
  expect(() => run("init", "../elsewhere", "--apply")).toThrow("Choose modules")
  mkdirSync(join(other.root, ".obsidian/plugins/homepage"), { recursive: true })
  writeFileSync(join(other.root, ".obsidian/plugins/homepage/data.json.bak"), '{"old":true}')
  expect(() => other.run("init", "--profile", "recommended", "--apply")).toThrow("backup differs")
})
