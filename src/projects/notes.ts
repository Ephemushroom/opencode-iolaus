import { createHash } from "node:crypto"
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, opendirSync, openSync, readSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { assertPlanPath, PLAN_ROOT_MARKER, planRoot, planSlug } from "../config/plan-root"
import { parseNote, serializeNote, type Note } from "../workspace/notes"
import { projectSections } from "../workspace/templates"
import { projectID } from "./schema"

export type ProjectNote = { id: string, title: string, context: string, revision: string }
type Allowed = (path: string) => boolean
const projects = "work/projects"
const limit = 128 * 1024
const controls = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/

function safe(home: string, path: string) {
  if (!lstatSync(home).isDirectory()) throw new Error("Unsafe workspace")
  assertPlanPath(home, path)
  return join(home, path)
}

function names(home: string, folder: string) {
  const path = safe(home, folder)
  if (!lstatSync(path, { throwIfNoEntry: false })) return []
  const dir = opendirSync(path)
  const entries: string[] = []
  try {
    for (let entry; (entry = dir.readSync());) {
      if (entries.length >= 2048) throw new Error("Too many workspace entries")
      entries.push(entry.name)
    }
  } finally { dir.closeSync() }
  return entries.sort()
}

function load(home: string, relative: string, allowed: Allowed) {
  try {
    if (!allowed(join(home, relative))) return
    const path = safe(home, relative)
    const before = lstatSync(path)
    if (!before.isFile() || before.size > limit) return
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit || stat.dev !== before.dev || stat.ino !== before.ino) return
      const bytes = Buffer.alloc(stat.size + 1)
      let count = 0
      while (count < bytes.length) {
        const n = readSync(fd, bytes, count, bytes.length - count, null)
        if (!n) break
        count += n
      }
      if (count !== stat.size) return
      const raw = bytes.subarray(0, count)
      const text = new TextDecoder("utf-8", { fatal: true }).decode(raw).replaceAll("\r\n", "\n")
      if (controls.test(text) || text.includes("\r")) return
      let note: Note = { path: relative, data: {}, body: text }
      if (/^\s*---/.test(text)) {
        if (!/^---[ \t]*$/m.test(text.slice(4, 16384))) return
        note = parseNote(relative, text)
      }
      return { ...note, revision: createHash("sha256").update(raw).digest("hex") }
    } finally { closeSync(fd) }
  } catch { return undefined }
}

function context(body: string) {
  const sections = body.trim().split(/(?=^#{1,6}[ \t]+)/m)
  const priority = /^#{1,6}[ \t]+[^\n]{0,60}(?:决策|决定|约束|验收|目标|范围|共识|decisions?|constraints?|acceptance|goals?|scope)/i
  const shared = sections.filter(s => priority.test(s))
  if (body.length <= 4000 || !shared.length) return body.trim().slice(0, 4000)
  const cap = Math.max(200, Math.floor(4000 / shared.length) - 2)
  return [...shared.map(s => s.trim().slice(0, cap)), ...sections.filter(s => !priority.test(s))].join("\n\n").slice(0, 4000)
}

function project(home: string, id: string, allowed: Allowed) {
  const note = load(home, `${projects}/${id}.md`, allowed)
  if (!note) return
  const { data, body, revision } = note
  if (("type" in data && data.type !== "project") || ("id" in data && data.id !== id)) return
  if (data.title != null && typeof data.title !== "string") return
  const title = data.title?.trim() || /^#[ \t]+(.+)$/m.exec(body)?.[1].trim() || id
  if (controls.test(title) || /[\r\n]/.test(title)) return
  return { note, item: { id, title: title.slice(0, 160), context: context(body), revision } }
}

function unique(entries: string[], id: string) {
  const matches = entries.filter(name => name.toLowerCase() === `${id}.md`)
  return matches.length === 1 && matches[0] === `${id}.md`
}

export function projectNote(home: string, id: string, allowed: Allowed): ProjectNote | undefined {
  try {
    if (projectID.safeParse(id).success && allowed(join(home, projects)) && unique(names(home, projects), id)) return project(home, id, allowed)?.item
  } catch { return undefined }
}

export function projectNotes(home: string, allowed: Allowed): ProjectNote[] {
  try {
    if (!allowed(join(home, projects))) return []
    const entries = names(home, projects)
    const uniqueNames = new Set<string>(), duplicates = new Set<string>()
    for (const name of entries) {
      const folded = name.toLowerCase()
      if (uniqueNames.has(folded)) duplicates.add(folded)
      uniqueNames.add(folded)
    }
    const items: ProjectNote[] = []
    for (const name of entries) {
      const id = name.slice(0, -3)
      if (!name.endsWith(".md") || !projectID.safeParse(id).success || duplicates.has(name)) continue
      const found = project(home, id, allowed)
      if (found) items.push(found.item)
    }
    return items
  } catch { return [] }
}

export function createProjectNote(home: string, id: string, title: string, allowed: Allowed): ProjectNote {
  projectID.parse(id)
  title = title.trim()
  if (!title || title.length > 160 || controls.test(title) || /[\r\n]|<%/.test(title)) throw new Error("Invalid project title")
  const relative = `${projects}/${id}.md`
  if (!allowed(join(home, relative))) throw new Error("Project write denied")
  const path = safe(home, relative)
  if (names(home, projects).some(name => name.toLowerCase() === `${id}.md`)) throw new Error("Project already exists")
  mkdirSync(join(home, projects), { recursive: true })
  safe(home, relative)
  const body = `# ${title}${projectSections()}`
  const text = serializeNote({ path, data: { type: "project", id, title }, body })
  writeFileSync(path, text, { flag: "wx" })
  return { id, title, context: context(body), revision: createHash("sha256").update(text).digest("hex") }
}

function values(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === "string")
}

function target(link: string) {
  return /^\[\[([^\[\]|#\n]+)(?:[|#][^\[\]\n]*)?\]\]$/.exec(link)?.[1].replace(/\.md$/, "")
}

export function projectLinks(home: string, id: string, allowed: Allowed): { tasks: string[], plans: string[] } {
  const tasks = new Set<string>(), plans = new Set<string>()
  try {
    if (!projectID.safeParse(id).success || !unique(names(home, projects), id)) return { tasks: [], plans: [] }
    const found = project(home, id, allowed)
    if (!found) return { tasks: [], plans: [] }
    const links = new Set<string>()
    function collect(data: Note["data"]) {
      for (const value of [data.plan, data.plans, data.spec]) {
        for (const link of values(value)) {
          if (link.length <= 256 && links.size < 256) links.add(link)
        }
      }
    }
    collect(found.note.data)
    for (const [link] of found.note.body.matchAll(/\[\[(?:work|\.iolaus)\/plans\/[^\[\]\n]{1,240}\]\]/g)) {
      if (links.size < 256) links.add(link)
    }
    for (const name of names(home, "work/tasks")) {
      if (!name.endsWith(".md") || controls.test(name)) continue
      const data = load(home, `work/tasks/${name}`, allowed)?.data
      if (!data || (data.type !== undefined && data.type !== "task")) continue
      if (!values(data.projects).some(link => target(link) === `${projects}/${id}`)) continue
      const key = data.id ?? name.slice(0, -3)
      if (typeof key !== "string" || !key || key.length > 160 || controls.test(key) || /[\r\n/\\]/.test(key)) continue
      tasks.add(key)
      collect(data)
    }
    if (!allowed(join(home, PLAN_ROOT_MARKER))) return { tasks: [...tasks], plans: [] }
    const root = planRoot(home)
    const candidates = new Set<string>()
    for (const link of links) {
      const path = target(link) ?? link.replace(/\.md$/, "")
      const slug = path.startsWith(`${root}/`) && path.endsWith("/spec") ? path.slice(root.length + 1, -5) : link
      if (planSlug(slug)) candidates.add(slug)
    }
    for (const slug of candidates) {
      if (load(home, `${root}/${slug}/spec.md`, allowed)) plans.add(slug)
    }
  } catch { /* An unavailable index or unsafe plan selection grants no additional links. */ }
  return { tasks: [...tasks].sort(), plans: [...plans].sort() }
}
