import fs, { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { assertPlanPath, HIDDEN_PLANS, PLAN_MIGRATION_LOCK, PLAN_ROOT_MARKER, planRoot, planSelection, planSlug, VISIBLE_PLANS } from "../config/plan-root"
import { loadPlan, type PlanTicket } from "../roles/plan"
import { parseNote } from "./notes"
import { inspect, requireWorkspace } from "./vault"

function entries(root: string, path: string) {
  return inspect(root, path, true) ? readdirSync(join(root, path)).sort() : []
}

function markdown(root: string, path: string, bytes: Buffer, slug: string, visible: boolean, ticket?: PlanTicket) {
  const stat = inspect(root, path)
  if (!stat) throw new Error(`Missing ${path}`)
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
  const opening = text.match(/^\uFEFF?---\r?\n/)?.[0]
  if (text.includes("\0") || (!opening && /^\uFEFF?---\s*$/m.test(text.split("\n", 1)[0]))) throw new Error(`Invalid ${path}`)
  const { body, data } = opening ? parseNote(path, text) : { body: text.replace(/^\uFEFF/, ""), data: {} as Record<string, unknown> }
  if (!body.trim()) throw new Error(`Empty ${path}`)
  const title = body.match(/^#[ \t]+(.+)$/m)?.[1].trim() || (ticket ? ticket.path.split("/").pop()! : slug)
  const pending = /^(?:\*\*Status:\*\*|Status:)[ \t]*(?:pending|proposed|pending proposal)[ \t]*$/im.test(body)
    || (!ticket && /^>[ \t]*状态[：:][ \t]*提案[，,][ \t]*待确认/m.test(body))
  const identity: Record<string, unknown> = ticket ? {
    type: "ticket", id: ticket.id, plan: slug, repo: ticket.repo ?? null, blocked_by: ticket.blockedBy,
    spec: `[[${VISIBLE_PLANS}/${slug}/spec]]`,
  } : { type: "spec", id: slug }
  for (const [key, value] of Object.entries(identity)) {
    if (Object.hasOwn(data, key) && JSON.stringify(data[key]) !== JSON.stringify(value)) throw new Error(`${path}: incompatible ${key}`)
  }
  for (const key of ["title", "status", ...ticket ? [] : ["created", "updated"]]) {
    if (Object.hasOwn(data, key) && (typeof data[key] !== "string" || !data[key].trim())) throw new Error(`${path}: invalid ${key}`)
  }
  if (!ticket) for (const key of ["tasks", "knowledge"]) {
    if (Object.hasOwn(data, key) && !Array.isArray(data[key])) throw new Error(`${path}: invalid ${key}`)
  }
  if (!visible) return text
  const fields = { ...identity, title, status: pending ? (ticket ? "pending" : "proposed") : "unknown",
    ...ticket ? {} : { created: stat.birthtime.toISOString().slice(0, 10), updated: stat.mtime.toISOString().slice(0, 10), tasks: [], knowledge: [] } }
  const nl = text.includes("\r\n") ? "\r\n" : "\n"
  const additions = Object.entries(fields).filter(([key]) => !Object.hasOwn(data, key))
    .map(([key, value]) => `${key}: ${JSON.stringify(value)}${nl}`).join("")
  const result = opening ? opening + additions + text.slice(opening.length)
    : (text.startsWith("\uFEFF") ? "\uFEFF" : "") + `---${nl}${additions}---${nl}${body}`
  if (parseNote(path, result).body !== body) throw new Error(`${path}: cannot safely extend frontmatter`)
  return result
}

export function migratePlans(root: string, to: "visible" | "hidden", apply: boolean): string {
  if (!lstatSync(root).isDirectory() || !["visible", "hidden"].includes(to)) throw new Error("Invalid workspace or plan storage")
  requireWorkspace(root)
  const source = planRoot(root)
  const target = to === "visible" ? VISIBLE_PLANS : HIDDEN_PLANS
  const skipped: string[] = []
  const plans: string[] = []
  const files = new Map<string, string | Buffer>()
  const originals = new Map<string, Buffer>()
  const folders = new Map<string, string[]>()
  const roots = new Map<string, string[]>()
  for (const base of [HIDDEN_PLANS, VISIBLE_PLANS]) roots.set(base, entries(root, base))
  for (const [base, names] of roots) for (const name of names) {
    const path = `${base}/${name}`
    assertPlanPath(root, path)
    if (name === ".DS_Store" || (base === HIDDEN_PLANS && name.endsWith(".md") && lstatSync(join(root, path)).isFile())) {
      inspect(root, path)
      skipped.push(path)
      continue
    }
    if (base !== source || !planSlug(name)) throw new Error(`Plan storage conflict: ${path}`)
    inspect(root, path, true)
    plans.push(name)
  }
  for (const slug of plans) {
    const base = `${source}/${slug}`
    if (target !== source && lstatSync(join(root, target, slug), { throwIfNoEntry: false })) throw new Error(`Conflict: ${target}/${slug}`)
    const tickets: string[] = []
    function scan(dir: string) {
      const names = entries(root, `${source}/${dir}`)
      folders.set(dir, names)
      for (const name of names) {
        const relative = `${dir}/${name}`
        const path = `${source}/${relative}`
        assertPlanPath(root, path)
        if (dir === slug && name === "tickets") { scan(relative); continue }
        inspect(root, path)
        const bytes = readFileSync(join(root, path))
        originals.set(relative, bytes)
        if (name === ".DS_Store") files.set(relative, bytes)
        else if (dir !== slug && /^\d{2,3}-.+\.md$/.test(name)) tickets.push(path)
        else if (dir !== slug || name !== "spec.md") throw new Error(`Unexpected plan file: ${path}`)
      }
    }
    scan(slug)
    const spec = originals.get(`${slug}/spec.md`)
    if (!spec) throw new Error(`Missing ${base}/spec.md`)
    files.set(`${slug}/spec.md`, markdown(root, `${base}/spec.md`, spec, slug, to === "visible"))
    if (tickets.length) {
      const result = loadPlan(root, slug)
      if (!result.ok) throw new Error(result.errors.join("\n"))
      for (const path of tickets) {
        const ticket = result.plan.tickets.find(item => item.path === path)
        if (!ticket) throw new Error(`Unrecognized ticket: ${path}`)
        const relative = path.slice(source.length + 1)
        files.set(relative, markdown(root, path, originals.get(relative)!, slug, to === "visible", ticket))
      }
    }
  }
  const summary = [`${source} -> ${target}: ${plans.length} plans`, ...plans, `Skipped ${skipped.length}: ${skipped.join(", ")}`]
  if (target === source) return ["Already active; no changes", ...summary].join("\n")
  if (!apply) return ["Preview only; stop all plan writers before --apply", ...summary].join("\n")

  function unchanged(base: string, path: string, names: string[]) {
    if (JSON.stringify(entries(base, path)) !== JSON.stringify(names)) throw new Error(`Changed directory: ${path}`)
  }
  function verify(base: string, folder: string, expected: ReadonlyMap<string, string | Buffer>) {
    for (const [dir, names] of folders) unchanged(base, `${folder}/${dir}`, names)
    for (const [path, bytes] of expected) {
      inspect(base, `${folder}/${path}`)
      const actual = readFileSync(join(base, folder, path))
      if (!actual.equals(typeof bytes === "string" ? Buffer.from(bytes) : bytes)) throw new Error(`Changed file: ${path}`)
    }
  }
  const lock = join(root, PLAN_MIGRATION_LOCK)
  assertPlanPath(root, PLAN_MIGRATION_LOCK)
  mkdirSync(join(root, ".iolaus"), { recursive: true, mode: 0o700 })
  const backup = mkdtempSync(join(root, ".iolaus/plan-backup-"))
  const stage = join(backup, "stage")
  const undo: (() => void)[] = []
  function move(from: string, dest: string) {
    if (lstatSync(dest, { throwIfNoEntry: false })) throw new Error(`Conflict: ${dest}`)
    fs.renameSync(from, dest)
    undo.push(() => {
      if (lstatSync(from, { throwIfNoEntry: false })) throw new Error(`Conflict restoring ${from}`)
      fs.renameSync(dest, from)
    })
  }
  let needsRecovery = false
  mkdirSync(lock, { mode: 0o700 })
  try {
    mkdirSync(join(backup, source), { recursive: true })
    mkdirSync(stage)
    for (const dir of folders.keys()) mkdirSync(join(stage, dir))
    for (const [path, content] of files) writeFileSync(join(stage, path), content, { flag: "wx", mode: 0o600 })
    const marker = join(root, PLAN_ROOT_MARKER)
    const next = join(backup, "next-marker")
    if (to === "visible") writeFileSync(next, `${VISIBLE_PLANS}\n`, { flag: "wx", mode: 0o600 })
    if (planSelection(root) !== source) throw new Error("Changed plan root")
    for (const [path, names] of roots) unchanged(root, path, names)
    verify(root, source, originals)
    mkdirSync(join(root, target), { recursive: true })
    for (const slug of plans) move(join(root, source, slug), join(backup, source, slug))
    verify(backup, source, originals)
    for (const slug of plans) move(join(stage, slug), join(root, target, slug))
    unchanged(root, source, roots.get(source)!.filter(name => !plans.includes(name)))
    unchanged(root, target, [...roots.get(target)!, ...plans].sort())
    verify(root, target, files)
    verify(backup, source, originals)
    if (planSelection(root) !== source) throw new Error("Changed plan root")
    if (to === "visible") move(next, marker)
    else {
      mkdirSync(dirname(join(backup, PLAN_ROOT_MARKER)), { recursive: true })
      move(marker, join(backup, PLAN_ROOT_MARKER))
    }
  } catch (error) {
    const failures: unknown[] = []
    for (const restore of undo.reverse()) try { restore() } catch (failure) { failures.push(failure) }
    needsRecovery = failures.length > 0
    throw new Error(`${failures.length ? `Incomplete rollback: ${failures.join("; ")}` : "Rolled back"}; inspect ${backup}: ${error}`)
  } finally { if (!needsRecovery) rmdirSync(lock) }
  return ["Applied", ...summary, `Backup: ${backup}`].join("\n")
}
