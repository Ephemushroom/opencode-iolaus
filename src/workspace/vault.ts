import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { parseNote, serializeNote, type Note } from "./notes"
import { scaffold } from "./scaffold"

// Only fixed workspace roots and generated IDs become filenames. A vault may
// contain symlinks to other repos; those are never part of a workspace scan.
function inspect(root: string, path: string, directory = false) {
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

function create(root: string, path: string, content: string) {
  if (inspect(root, path)) throw new Error(`${path} already exists; refusing to overwrite`)
  const target = join(root, path)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, content, { flag: "wx", mode: 0o600 })
}

export function initialize(root: string, modules: string[], apply: boolean) {
  const files = scaffold(modules)
  const rows = Object.entries(files).map(([path, content]) => {
    const exists = inspect(root, path)
    const status = !exists ? "create" : readFileSync(join(root, path), "utf8") === content ? "keep" : "preserve (review differences)"
    return { path, content, status }
  })
  if (apply) for (const row of rows) if (row.status === "create") create(root, row.path, row.content)
  return [apply ? "Applied (existing files untouched)" : "Preview only", ...rows.map(r => `${r.status}: ${r.path}`)].join("\n")
}

export function readVault(root: string, includeKnowledge: boolean) {
  if (!inspect(root, "Workspace.md")) throw new Error("Run from the initialized Home Repo root (missing Workspace.md)")
  const originals = new Map<string, string>()
  const notes: Note[] = []
  function visit(folder: string) {
    if (!inspect(root, folder, true)) return
    for (const file of readdirSync(join(root, folder), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (file.name.startsWith(".")) continue
      const path = `${folder}/${file.name}`
      if (file.isSymbolicLink()) throw new Error(`Not a regular workspace path: ${path}`)
      if (file.isDirectory()) { visit(path); continue }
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
  if (!/^work\/tasks\/T-\d+\.md$/.test(note.path)) throw new Error("Invalid task path")
  const old = originals.get(note.path)
  const text = serializeNote(note, old)
  if (old === undefined) return create(root, note.path, text)
  const target = join(root, note.path)
  const stat = inspect(root, note.path)
  if (!stat) throw new Error("Task removed; reload first")
  // Exclusive staging serializes competing CLI edits before the stale-read check.
  const temp = `${target}.lock`
  writeFileSync(temp, text, { flag: "wx", mode: stat.mode & 0o777 })
  try {
    if (readFileSync(target, "utf8") !== old) throw new Error("Task changed; reload first")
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
