import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { parseNote, serializeNote, type Note } from "./notes"
import { scaffold } from "./scaffold"
import type { PluginID } from "./plugins"
import { appearanceFiles } from "./appearance"
import type { FontPack } from "./fonts"
import { planRoot, VISIBLE_PLANS } from "../config/plan-root"

// Only fixed workspace roots and generated IDs become filenames. A vault may
// contain symlinks to other repos; those are never part of a workspace scan.
export function inspect(root: string, path: string, directory = false) {
  let target = root
  const parts = path.split("/")
  for (const [i, part] of parts.entries()) {
    if (!part || part === "." || part === ".." || part.includes("\\")) throw new Error(`Invalid path: ${path}`)
    target = join(target, part)
    const stat = lstatSync(target, { throwIfNoEntry: false })
    if (!stat) return undefined
    const folder = directory || i < parts.length - 1
    if (folder ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)
      throw new Error(`Not a regular workspace path: ${target}`)
    if (i === parts.length - 1) return stat
  }
}

export function create(root: string, path: string, content: string) {
  if (inspect(root, path)) throw new Error(`${path} already exists; refusing to overwrite`)
  const target = join(root, path)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, content, { flag: "wx", mode: 0o600 })
}

// Traverse only trusted seed keys. Arrays (including status lists and commands)
// are indivisible; different values need a human decision, never replacement.
function missingSettings(path: string, original: string, seed: string) {
  const current = JSON.parse(original)
  const iconize = path === ".obsidian/plugins/obsidian-icon-folder/data.json"
  if (iconize && (current?.settings?.migrated !== 6 || current.settings.lucideIconPackType !== "native"))
    throw new Error("Review the existing Iconize version and icon pack before merging native icons")
  const changes: string[] = []
  function add(target: Record<string, unknown>, defaults: Record<string, unknown>, prefix: string) {
    if (!target || typeof target !== "object" || Array.isArray(target)) throw new Error(`Invalid plugin settings: ${path}`)
    for (const [key, value] of Object.entries(defaults)) {
      if (!Object.hasOwn(target, key)) {
        target[key] = value
        changes.push(prefix + key)
      } else if (iconize && !prefix && key !== "settings") {
        continue // Existing icon strings and custom color objects both belong to the user.
      } else if (value && typeof value === "object" && !Array.isArray(value)) {
        add(target[key] as Record<string, unknown>, value as Record<string, unknown>, `${prefix}${key}.`)
      }
    }
  }
  add(current, JSON.parse(seed), "")
  return { changes, content: JSON.stringify(current, null, 2) + "\n" }
}

export function initialize(root: string, modules: string[], apply: boolean, plugins: readonly PluginID[] = [], show?: string, merge = false, fonts?: FontPack) {
  const visible = planRoot(root) === VISIBLE_PLANS
  const files = scaffold(modules, plugins, visible)
  if (plugins.includes("obsidian-minimal-settings")) Object.assign(files, appearanceFiles(fonts?.appearance))
  if (show !== undefined) {
    if (apply || !Object.hasOwn(files, show)) throw new Error("--show requires one generated path without --apply")
    return files[show]
  }
  // Daily Notes requires the configured folder to exist before the first open.
  const folders: string[] = []
  if (files[".obsidian/daily-notes.json"]) folders.push("journal/notes", "journal/weekly-plans", "journal/drafts")
  if (plugins.includes("templater-obsidian")) folders.push("work/meetings", "work/projects", "work/ideas", "work/proposals", "docs/adr")
  const missing = folders.filter(folder => !inspect(root, folder, true))
  const rows = Object.entries(files).map(([path, content]) => {
    const exists = inspect(root, path)
    if (!exists && path.startsWith(".obsidian/plugins/") && inspect(root, `${path}.bak`) &&
        readFileSync(join(root, `${path}.bak`), "utf8") !== content)
      throw new Error(`${path}: existing backup differs; recover settings manually`)
    if (!exists) return { path, content, status: "create" }
    const original = readFileSync(join(root, path), "utf8")
    if (merge && path.startsWith(".obsidian/") && path.endsWith(".json") && original !== content && path !== ".obsidian/plugins/templater-obsidian/data.json") {
      const patch = missingSettings(path, original, content)
      if (patch.changes.length) return { path, content: patch.content, original, status: `add missing keys (${patch.changes.join(", ")})` }
    }
    return { path, content, status: original === content ? "keep" : "preserve (review differences)" }
  })
  if (apply) for (const folder of missing) mkdirSync(join(root, folder), { recursive: true })
  if (apply) for (const row of rows) {
    if (row.status === "create") create(root, row.path, row.content)
    else if (row.original !== undefined) replaceUnchanged(root, row.path, row.original, row.content)
  }
  return [apply ? "Applied" : "Preview only", ...missing.map(folder => `create: ${folder}/`), ...rows.map(r => `${r.status}: ${r.path}`),
    visible ? "Plans: work/plans (visible)" : "Plans: .iolaus/plans (hidden). After init, preview Obsidian integration with: plans visible",
    ...(plugins.length ? [`Selected: ${plugins.join(", ")}. No plugins installed by init. Check first: plugins VAULT with the same profile and theme flags.`] : []),
    ...(rows.some(r => r.status.startsWith("preserve")) ? ["Compare preserved files with init --show PATH using the same options. Merge only approved changes."] : [])].join("\n")
}

export function requireWorkspace(root: string) {
  if (!inspect(root, "Workspace.md")) throw new Error("Run from the initialized Home Repo root (missing Workspace.md)")
}

export function readVault(root: string, includeKnowledge: boolean) {
  requireWorkspace(root)
  const originals = new Map<string, string>()
  const notes: Note[] = []
  function visit(folder: string) {
    if (!inspect(root, folder, true)) return
    for (const file of readdirSync(join(root, folder), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (file.name.startsWith(".")) continue
      const path = `${folder}/${file.name}`
      if (file.isSymbolicLink()) throw new Error(`Not a regular workspace path: ${path}`)
      if (file.isDirectory()) { if (folder !== "work/tasks") visit(path); continue }
      if (!path.endsWith(".md") || path === "wiki/Index.md" || path === "wiki/Log.md") continue
      if (!inspect(root, path)) throw new Error(`Missing note: ${path}`)
      const raw = readFileSync(join(root, path), "utf8")
      originals.set(path, raw)
      notes.push(parseNote(path, raw))
    }
  }
  visit("work/tasks")
  if (includeKnowledge) visit("wiki")
  return { notes, originals }
}

export function saveTask(root: string, note: Note, originals: Map<string, string>) {
  const old = originals.get(note.path)
  const valid = old === undefined ? /^work\/tasks\/T-\d+\.md$/ : /^work\/tasks\/[^.\/\\\x00-\x1f][^\/\\\x00-\x1f]*\.md$/
  if (!valid.test(note.path)) throw new Error("Invalid task path")
  const text = serializeNote(note, old)
  if (old === undefined) return create(root, note.path, text)
  replaceUnchanged(root, note.path, old, text)
}

export function replaceUnchanged(root: string, path: string, old: string, text: string) {
  const target = join(root, path)
  const stat = inspect(root, path)
  if (!stat) throw new Error(`${path} removed; reload first`)
  // Exclusive staging serializes competing CLI edits before the stale-read check.
  const temp = `${target}.lock`
  writeFileSync(temp, text, { flag: "wx", mode: stat.mode & 0o777 })
  try {
    if (readFileSync(target, "utf8") !== old) throw new Error(`${path} changed; reload first`)
    renameSync(temp, target)
  } finally {
    if (lstatSync(temp, { throwIfNoEntry: false })) unlinkSync(temp)
  }
}

export function saveSnapshot(root: string, folder: "daily" | "weekly" | "retro", period: string, content: string) {
  if (!/^\d{4}-(?:W\d\d|\d\d-\d\d)$/.test(period)) throw new Error("Invalid snapshot period")
  const path = `journal/${folder === "retro" ? "retrospectives" : folder}/${period}.md`
  create(root, path, content)
  return path
}
