import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { basename, join, relative } from "node:path"
import { settings } from "./plugin-settings"
import { analyzeFilters } from "./tasknotes-filters"
import { inspect, replaceUnchanged } from "./vault"

const config = ".obsidian/plugins/tasknotes/data.json"
const manifest = ".obsidian/plugins/tasknotes/manifest.json"
const folder = "TaskNotes/Views"
const defaults = [
  ["tasks", "open-tasks-view"], ["kanban", "open-kanban-view"],
  ["calendar", "open-advanced-calendar-view"], ["agenda", "open-agenda-view"],
  ["mini-calendar", "open-calendar-view"], ["relationships", "relationships"],
] as const

type NativeFile = ReturnType<typeof analyzeFilters> & {
  kind: typeof defaults[number][0]; path: string; original: string
}

// Never use a path supplied by a vault as a write target. Custom command mappings
// may intentionally refer to another Base, even inside the same directory.
export function inspectTaskNotes(root: string) {
  const files: NativeFile[] = [], missing: string[] = [], problems: string[] = []
  const configured = !!inspect(root, config)
  if (!configured && !inspect(root, folder, true) && !inspect(root, manifest)) return undefined
  const raw = configured ? readFileSync(join(root, config), "utf8") : ""
  let mapping: Record<string, string> = {}
  if (!configured) problems.push(`missing ${config}; initialize the TaskNotes profile first`)
  else {
    const data = JSON.parse(raw)
    for (const key of ["tasksFolder", "taskIdentificationMethod", "taskPropertyName", "taskPropertyValue"] as const) {
      if (data?.[key] !== settings.tasknotes[key]) problems.push(`expected ${key}: ${settings.tasknotes[key]}`)
    }
    if (data?.fieldMapping?.archiveTag !== undefined && data.fieldMapping.archiveTag !== "archived") problems.push("custom archive tag")
    if (data?.fieldMapping?.status !== undefined && data.fieldMapping.status !== "status") problems.push("custom status mapping")
    if (data?.excludedFolders && data.excludedFolders !== "templates") problems.push("custom excluded folders; verify work/tasks is included")
    if (data?.commandFileMapping !== undefined) {
      if (!data.commandFileMapping || typeof data.commandFileMapping !== "object" || Array.isArray(data.commandFileMapping)) problems.push("invalid commandFileMapping")
      else {
        mapping = data.commandFileMapping
        for (const [command, target] of Object.entries(mapping)) {
          if (defaults.some(([, id]) => id === command)) continue
          if (command !== "pomodoro-stats-base" || target !== `${folder}/pomodoro-stats.base`)
            problems.push(`${command}: custom commandFileMapping; check for shared files manually`)
        }
      }
    }
  }
  if (inspect(root, manifest)) {
    const plugin = JSON.parse(readFileSync(join(root, manifest), "utf8"))
    if (plugin?.id !== "tasknotes" || plugin.version !== "5.2.0") problems.push("expected TaskNotes 5.2.0")
  }
  for (const [kind, command] of defaults) {
    const path = `${folder}/${kind}${kind === "relationships" ? "" : "-default"}.base`
    if (Object.hasOwn(mapping, command) && mapping[command] !== path) {
      problems.push(`${command}: custom commandFileMapping; check manually`)
      continue
    }
    const stat = inspect(root, path)
    if (!stat) { missing.push(path); continue }
    if (stat.size > 2 ** 20) { problems.push(`${path}: exceeds 1 MiB`); continue }
    try {
      const original = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(join(root, path)))
      const analysis = analyzeFilters(kind, original)
      if (analysis.changes && analyzeFilters(kind, analysis.text).changes) throw new Error("unstable filter conversion")
      files.push({ kind, path, original, ...analysis })
    } catch (error) {
      problems.push(`${path}: ${error instanceof Error ? error.message : "invalid view"}`)
    }
  }
  return { files, missing, problems, raw }
}

export function syncTaskNotes(root: string, apply: boolean) {
  const plan = inspectTaskNotes(root)
  if (!plan) {
    if (apply) throw new Error("No TaskNotes settings or defaults; initialize the TaskNotes profile first")
    return ""
  }
  const edits = plan.files.filter(file => file.changes)
  const summary = ["TaskNotes: work/tasks/*.md · type: task", ...plan.files.map(file =>
    `${file.changes ? `align ${file.changes} filter(s)` : "aligned"}: ${file.path}`)]
  if (plan.missing.length) summary.push(`Missing: ${plan.missing.join(", ")}. Enable TaskNotes creation of missing default files and reload, then recheck. Do not overwrite existing views.`)
  if (plan.problems.length) {
    summary.push(`Manual review required: ${plan.problems.join("; ")}`)
    if (apply) throw new Error(summary.join("\n"))
  } else if (edits.length && !apply) summary.push("Preview only. After approval run: tasknotes-views --apply")
  else if (edits.length) {
    if (!inspect(root, ".iolaus", true)) mkdirSync(join(root, ".iolaus"), { mode: 0o700 })
    const backup = mkdtempSync(join(root, ".iolaus/tasknotes-view-backup."))
    const location = relative(root, backup)
    for (const file of edits) writeFileSync(join(backup, basename(file.path)), file.original, { flag: "wx", mode: 0o600 })
    try {
      if (!inspect(root, config) || readFileSync(join(root, config), "utf8") !== plan.raw) throw new Error("TaskNotes settings changed")
      for (const file of edits) replaceUnchanged(root, file.path, file.original, file.text)
    } catch (error) {
      throw new Error(`Sync interrupted; inspect ${location} before retrying: ${error}`)
    }
    summary.push(`Applied ${edits.length} file(s); backup: ${location}`)
  }
  return summary.join("\n")
}
