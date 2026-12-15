import { execFileSync } from "node:child_process"
import { realpathSync } from "node:fs"
import { isAbsolute } from "node:path"
import { parse } from "yaml"
import { closed, isoWeek, tasks } from "./tasks"
import type { Note } from "./notes"
import { taskFilters } from "./task-filter"
import { planRoot, VISIBLE_PLANS } from "../config/plan-root"
import { planDocuments } from "./plans"
import { inspectTaskNotes } from "./tasknotes-views"

export function invoke(args: string[]) {
  try {
    // The CLI client can ignore TERM while waiting for a desktop operation.
    return execFileSync("obsidian", args, { encoding: "utf8", timeout: 60000, killSignal: "SIGKILL", stdio: "pipe" })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("Obsidian CLI not found on PATH. Offline commands remain available.")
    if ((error as NodeJS.ErrnoException).code === "ETIMEDOUT") throw new Error("Obsidian CLI timed out. Desktop changes may have completed; inspect plugin state and backups before retrying.")
    throw error
  }
}

function pinned(root: string, vault: string, cli: typeof invoke) {
  if (!vault?.trim() || vault !== vault.trim() || /[\x00-\x1f]/.test(vault)) throw new Error("Specify an open Obsidian vault name or ID")
  const target = `vault=${vault}`
  return (...args: string[]) => {
    const path = cli([target, "vault", "info=path"]).trim()
    if (!isAbsolute(path) || realpathSync(path) !== realpathSync(root)) throw new Error("Obsidian vault does not match this Home Repo")
    return cli([target, ...args]).trim()
  }
}

export function noteLinks(root: string, notes: Note[], vault: string, name: string, cli = invoke) {
  const note = notes.find(n => n.path === name && n.data.type === "knowledge" && n.path.startsWith("wiki/"))
  if (!note || /[\x00-\x1f]/.test(name)) throw new Error("Specify an existing wiki topic path including .md")
  const run = pinned(root, vault, cli)
  return ["links", "backlinks"].map(command => `${command}:\n${run(command, `path=${note.path}`)}`).join("\n")
}

// Fixed read-only probe, never interpolate note content, view names or CLI input into code.
const indexQuery = `code=JSON.stringify(await (async()=>{
  const p=app.plugins.plugins.tasknotes
  if(p?.manifest.version!=="5.2.0") return null
  const paths=[...p.cacheManager.getAllTaskPaths()].filter(path=>/^work\\/tasks\\/[^/]+\\.md$/.test(path))
  return Promise.all(paths.map(async path=>{
    const task=await p.cacheManager.getTaskInfo(path)
    return [path,task?.archived,task?.status]
  }))
})())`

function taskIndex(output: string, all: ReturnType<typeof tasks>) {
  const error = new Error("TaskNotes index differs from /todo or is unavailable; check plugin version, activation, properties and indexing")
  let rows: unknown
  try { rows = JSON.parse(output.replace(/^=> /, "")) } catch { throw error }
  if (!Array.isArray(rows) || rows.length !== all.length) throw error
  const remaining = new Map(all.map(t => [t.note.path, t.status]))
  const archived = new Set<string>()
  for (const row of rows) {
    if (!Array.isArray(row) || typeof row[1] !== "boolean" || !remaining.has(row[0]) || remaining.get(row[0]) !== row[2]) throw error
    if (row[1]) archived.add(row[0])
    remaining.delete(row[0])
  }
  return all.filter(t => !archived.has(t.note.path))
}

// Additional business filters can narrow the stock source. Never interpret a
// user expression, or count its omissions as verified matches.
function hasExtraFilters(raw: string, view: string) {
  const base = parse(raw)
  const stock = [...taskFilters.and, 'file.inFolder("templates") != true', 'file.hasTag("archived") != true']
  if (base.filters.and.some((filter: unknown) => typeof filter !== "string" || !stock.includes(filter))) return true
  const filters = base.views.find((entry: { name: string }) => entry.name === view)?.filters
  if (!filters) return false
  if (view !== "Inbox") return true
  // TaskNotes' stock Inbox has four predicates and a recurrence group.
  return !Array.isArray(filters.and) || filters.and.length !== 5 || !Array.isArray(filters.and[4]?.or)
}

/** Explicit opt-in only: even a read-only Obsidian CLI call can launch the desktop app. */
export function checkViews(root: string, notes: Note[], today: string, vault: string, cli = invoke) {
  const run = pinned(root, vault, cli)
  const all = tasks(notes)
  const week = isoWeek(today)
  const result: string[] = []
  function compare(path: string, view: string, expected: typeof all, raw?: string, skip = new Set<string>()) {
    const output = run("base:query", `path=${path}`, `view=${view}`, "format=paths")
    const actual = output.split(/\r?\n/).filter(name => name && !skip.has(name)).sort()
    const wanted = expected.map(t => t.note.path).sort()
    if (actual.length !== wanted.length || actual.some((name, i) => name !== wanted[i])) {
      const allowed = new Set(wanted)
      if (raw && actual.length < wanted.length && actual.every(name => allowed.delete(name)) && hasExtraFilters(raw, view)) {
        result.push(`${view}: ${actual.length}/${wanted.length} source notes; check additional filters manually`)
        return
      }
      throw new Error(`${path} / ${view}: Obsidian paths differ from local notes; check the view filters, index and CLI output`)
    }
    result.push(`${view}: ${actual.length} matching notes${skip.size ? `; ${skip.size} recurring tasks require manual occurrence checks` : ""}`)
  }
  compare("views/Tasks.base", "All tasks", all)
  compare("views/Tasks.base", "This week", all.filter(t => t.week === week || (t.scheduled && isoWeek(t.scheduled) === week)))
  if (planRoot(root) === VISIBLE_PLANS) {
    const { specs, tickets } = planDocuments(root)
    for (const [base, view, expected] of [["Specs", "All specs", specs], ["Tickets", "All tickets", tickets]] as const) {
      const output = run("base:query", `path=views/${base}.base`, `view=${view}`, "format=paths")
      const actual = output.split(/\r?\n/).filter(Boolean).sort()
      if (actual.length !== expected.length || actual.some((path, i) => path !== expected[i]))
        throw new Error(`${view}: Obsidian paths differ from work/plans; check frontmatter, views and indexing`)
      result.push(`${view}: ${actual.length} matching notes`)
    }
  }
  const native = inspectTaskNotes(root)
  if (!native) return result.join("\n")
  const drift = native.files.filter(file => file.changes).map(file => file.path)
  if (native.problems.length || drift.length || native.missing.length) {
    const issues = [...native.problems, ...drift, ...native.missing.map(path => `missing ${path}`)]
    throw new Error(`TaskNotes: ${issues.join("; ")}. Preview tasknotes-views before repairing.`)
  }
  const active = taskIndex(run("eval", indexQuery), all)
  result.push(`TaskNotes index: ${all.length} matching notes and statuses`)
  for (const { kind, path, views, original } of native.files) {
    if (kind === "relationships") {
      result.push("Relationships: task filters aligned (membership depends on current note)")
    } else if (kind === "tasks") {
      const list = views.find(name => ["All Tasks", "所有任务"].includes(name))
      if (!list || !views.includes("Inbox")) throw new Error(`${path}: cannot identify All Tasks or Inbox; check manually`)
      compare(path, list, all, original)
      const inbox = active.filter(t => !t.due && !t.scheduled && !closed(t.status) &&
        !t.note.data.recurrence && !String(t.note.data.projects ?? "").trim())
      // Recurring tasks have per-occurrence completion rules owned by TaskNotes.
      compare(path, "Inbox", inbox, original, new Set(active.filter(t => t.note.data.recurrence).map(t => t.note.path)))
    } else {
      // Calendar views filter dates at render time; query the underlying Base, not the visible day.
      for (const view of views) compare(path, view, active, original)
    }
  }
  return result.join("\n")
}
