import { afterEach, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { managePlugins, pluginFiles, type PluginID } from "../src/workspace/plugins"

const all: PluginID[] = ["tasknotes", "homepage", "dataview", "templater-obsidian", "obsidian-icon-folder", "obsidian-charts"]
const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function fixture(afterInstall?: (file: string) => void) {
  const root = mkdtempSync(join(tmpdir(), "workspace plugins-"))
  roots.push(root)
  for (const path of ["templates/tasknotes/Task-Body.md", "templates/templater/engineering/Meeting.md"]) {
    mkdirSync(join(root, dirname(path)), { recursive: true })
    writeFileSync(join(root, path), "## Test")
  }
  for (const [path, data] of Object.entries(pluginFiles(all))) {
    mkdirSync(join(root, dirname(path)), { recursive: true })
    writeFileSync(join(root, path), data)
  }
  const path = (id: string, file = "data.json") => join(root, ".obsidian/plugins", id, file)
  const installed = new Set<string>(), enabled = new Set<string>()
  const mutations: string[][] = []
  const replies: Record<string, string> = { vault: root, version: "1.13.1", "plugins:restrict": "Restricted mode: off", eval: "=> [false,false,false]" }
  function install(id: string, version = "5.2.0") {
    installed.add(id)
    writeFileSync(path(id, "manifest.json"), JSON.stringify({ id, version }))
    writeFileSync(path(id, "main.js"), "")
  }
  function cli([target, command, ...args]: string[]) {
    expect(target).toBe("vault=My Vault")
    if (command in replies) return replies[command]
    if (command === "plugins" || command === "plugins:enabled") {
      expect(args).toEqual(["filter=community", "format=json"])
      return JSON.stringify(command === "plugins" ? [...installed].map(id => ({ id })) : [...enabled])
    }
    mutations.push([command, ...args])
    const id = args[0].slice(3)
    if (command === "plugin:install") {
      install(id, id === "templater-obsidian" ? "2.27.0" : id === "obsidian-charts" ? "3.9.0" : "5.2.0")
      afterInstall?.(path(id))
    }
    else if (command === "plugin:enable") enabled.add(id)
    else throw new Error(command)
    return "OK"
  }
  const run = (apply = true, ids = all) => managePlugins(root, "My Vault", ids, apply, cli)
  return { root, run, path, mutations, replies, install, enabled }
}

test("only selected fresh settings; TaskNotes creates its native defaults, no executable queries or startup commands", () => {
  expect(pluginFiles([])).toEqual({})
  expect(() => pluginFiles(["../other" as PluginID])).toThrow()
  const data = (id: PluginID) => JSON.parse(pluginFiles([id])[`.obsidian/plugins/${id}/data.json`])
  const tasks = data("tasknotes")
  expect(tasks).toMatchObject({ tasksFolder: "work/tasks", taskIdentificationMethod: "property", taskPropertyName: "type",
    taskPropertyValue: "task", storeTitleInFilename: false, autoCreateDefaultBasesFiles: true, enableMdbaseSpec: false })
  expect(tasks.customStatuses.map((row: { value: string }) => row.value)).toEqual(["inbox", "backlog", "ready", "in-progress", "blocked", "review", "done", "cancelled", "open"])
  expect(data("homepage").homepages["Main Homepage"]).toMatchObject({ value: "Home.md", openMode: "Keep open notes", commands: [] })
  expect(data("dataview")).toEqual({ enableDataviewJs: false, enableInlineDataviewJs: false })
})

test("Charts honors existing color preferences and verifies installation last", () => {
  const id = "obsidian-charts"
  for (const data of ['{"themeable":false}', '{}']) {
    const f = fixture()
    writeFileSync(f.path(id), data)
    expect(f.run(false)).toContain(`${id}: not installed; settings OK`)
    expect(f.mutations).toEqual([])
    expect(f.run()).toContain(`${id}: enabled (3.9.0)`)
    f.run(true, [id])
    expect(f.mutations).toEqual(all.flatMap(name => [["plugin:install", `id=${name}`], ["plugin:enable", `id=${name}`, "filter=community"]]))
    expect(readFileSync(f.path(id), "utf8")).toBe(data)
  }
  const partial = fixture(file => { if (file.includes(id)) writeFileSync(file, "{}") })
  expect(() => partial.run()).toThrow("settings changed during installation")
  expect([...partial.enabled]).toEqual(all.slice(0, -1))
})

test("preflight refuses remapped task history and time tracking fields without editing settings", () => {
  const f = fixture()
  const file = f.path("tasknotes")
  const seed = JSON.parse(readFileSync(file, "utf8"))
  const fields = ["id", "title", "status", "priority", "due", "scheduled", "projects", "completedDate", "dateCreated", "timeEntries"]
  const mapping = Object.fromEntries(fields.map(key => [key, key]))
  for (const key of fields) {
    const bytes = JSON.stringify({ ...seed, fieldMapping: { ...mapping, [key]: "other" } })
    writeFileSync(file, bytes)
    expect(() => f.run()).toThrow(`fieldMapping.${key}`)
    expect(readFileSync(file, "utf8")).toBe(bytes)
  }
  expect(f.mutations).toEqual([])
})

test("preview, selective install, enable and idempotent verification never update installed plugins", () => {
  const f = fixture()
  f.install("homepage")
  f.replies.version = "1.15.1 (installer 1.15.1)"
  f.replies["plugins:restrict"] = "off"
  expect(f.run(false)).toContain("homepage: installed, disabled")
  expect(f.mutations).toEqual([])
  const ids: PluginID[] = ["homepage", "tasknotes"]
  expect(f.run(true, ids)).toContain("tasknotes: enabled (5.2.0)")
  f.run(true, ids)
  expect(f.mutations).toEqual([["plugin:enable", "id=homepage", "filter=community"], ["plugin:install", "id=tasknotes"], ["plugin:enable", "id=tasknotes", "filter=community"]])
})

test("unsafe or ambiguous environment, installation, or configuration blocks the entire selection", () => {
  for (const [command, reply] of [["vault", tmpdir()], ["version", "1.13.0"], ["plugins:restrict", "on"], ["plugins:restrict", "?"], ["plugins", "{}"], ["plugins:enabled", '["unknown"]']]) {
    const f = fixture()
    f.replies[command] = reply
    expect(() => f.run()).toThrow()
    expect(f.mutations).toEqual([])
  }
  const f = fixture()
  writeFileSync(f.path("dataview"), '{"enableDataviewJs":true}')
  expect(f.run(false)).toContain("merge data.json manually")
  expect(() => f.run()).toThrow(/enableDataviewJs/)
  expect(readFileSync(f.path("dataview"), "utf8")).toBe('{"enableDataviewJs":true}')
  f.install("tasknotes", "5.1.0")
  expect(() => f.run()).toThrow(/5.2.0/)
  symlinkSync(f.root, f.path("homepage", "main.js"))
  expect(() => f.run()).toThrow(/Unsafe/)
  expect(f.mutations).toEqual([])
})

test("a successful-looking command cannot replace read-back verification", () => {
  const f = fixture()
  f.replies["plugin:install"] = "OK"
  expect(() => f.run()).toThrow(/install not verified/)
  expect(f.enabled.size).toBe(0)
})

test("explicit theme activation checks the vault and never reinstalls a local theme", () => {
  const f = fixture()
  const id = "obsidian-minimal-settings"
  const path = f.path(id)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, pluginFiles([id])[`.obsidian/plugins/${id}/data.json`])
  writeFileSync(join(f.root, ".obsidian/appearance.json"), "{}")
  f.replies.version = "1.15.1"
  expect(f.run(false, [id])).toContain("Minimal: not installed")
  expect(f.mutations).toEqual([])
  const dir = join(f.root, ".obsidian/themes/Minimal")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "manifest.json"), '{"name":"Minimal"}')
  expect(() => f.run(true, [id])).toThrow("Incomplete Minimal")
  writeFileSync(join(dir, "theme.css"), "")
  f.replies.theme = "Minimal"
  expect(f.run(true, [id])).toContain("Minimal: active")
  expect(f.mutations.map(m => m[0])).toEqual(["plugin:install", "plugin:enable"])
})

test("Templater requires both a manual-only configuration and safe local device permissions", () => {
  const id = "templater-obsidian"
  const f = fixture()
  const file = f.path(id)
  mkdirSync(dirname(file), { recursive: true })
  const seed = pluginFiles([id])[`.obsidian/plugins/${id}/data.json`]
  writeFileSync(file, seed)
  for (const answer of ["=> [true,false,false]", "=> [false,true,false]", "=> [false,false,true]", "unknown"]) {
    f.replies.eval = answer
    expect(() => f.run(true, [id])).toThrow("Templater")
  }
  f.replies.eval = "=> [false,false,false]"
  for (const bad of [{ startup_templates: ["unsafe"] }, { user_scripts_folder: "scripts" }, { templates_pairs: [["bad", "bad"]] }, { enable_system_commands: true }]) {
    writeFileSync(file, JSON.stringify({ ...JSON.parse(seed), ...bad }))
    expect(() => f.run(true, [id])).toThrow("merge data.json manually")
  }
  expect(f.mutations).toEqual([])
  writeFileSync(file, seed)
  expect(f.run(true, [id])).toContain("enabled (2.27.0)")
})

test("restore only an exact installer backup before enable and preserve it across reruns", () => {
  const f = fixture(file => renameSync(file, `${file}.bak`))
  const file = f.path("tasknotes")
  const seed = readFileSync(file)
  f.run(true, ["tasknotes"])
  f.run(true, ["tasknotes"])
  expect(readFileSync(file)).toEqual(seed)
  expect(readFileSync(`${file}.bak`)).toEqual(seed)
  expect(f.mutations.length).toBe(2)
})

test("preexisting, changed or linked backups and replacement files never authorize restore or enable", () => {
  const prior = fixture()
  writeFileSync(`${prior.path("homepage")}.bak`, "keep")
  expect(() => prior.run()).toThrow(/existing data.json.bak/)
  expect(prior.mutations).toEqual([])
  for (const mode of ["changed", "linked", "replacement"]) {
    const f = fixture(file => {
      renameSync(file, `${file}.bak`)
      if (mode === "changed") writeFileSync(`${file}.bak`, "different")
      if (mode === "linked") symlinkSync(`${file}.bak`, file)
      if (mode === "replacement") writeFileSync(file, "keep")
    })
    expect(() => f.run()).toThrow()
    expect(f.enabled.size).toBe(0)
    if (mode === "changed") expect(existsSync(f.path("tasknotes"))).toBe(false)
    if (mode === "replacement") expect(readFileSync(f.path("tasknotes"), "utf8")).toBe("keep")
  }
})
