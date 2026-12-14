#!/usr/bin/env node
import { initialize, readVault, saveSnapshot, saveTask } from "./vault"
import { isoWeek, todo } from "./tasks"
import { report } from "./reports"
import { knowledge } from "./knowledge"
import { serializeNote } from "./notes"
import { checkBoard } from "./obsidian"

const usage = `iolaus-workspace · run in the Home Repo root
  init [tasks reports knowledge lifecycle] [--apply]   preview missing files by default
  todo [list [open|all|today|week|overdue|drift|STATUS]]
  todo add TITLE | start|review|block|done|cancel|reopen|reconcile ID [DETAIL]
  todo schedule|defer ID YYYY-Www | plan ID SLUG
  daily|weekly|retro [plan|progress|risk|report] [DATE|WEEK] [--save]
  wiki lint | search TERM | explore ID | impact REPO
  obsidian-check VAULT    compare native board paths (may launch Obsidian)
Use --preview immediately after todo to print a proposed task instead of writing.`

function run([action, ...args]: string[]) {
  const root = process.cwd()
  if (!action || action === "--help") return usage
  if (action === "init") return initialize(root, args.filter(a => a !== "--apply"), args.includes("--apply"))
  const now = new Date()
  const today = new Date(+now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
  const { notes, originals } = readVault(root, action === "wiki")
  if (action === "wiki") return knowledge(notes, args)
  if (action === "obsidian-check") {
    if (args.length !== 1) throw new Error("Specify exactly one vault name or ID")
    return checkBoard(root, notes, today, args[0])
  }
  if (action === "todo") {
    const preview = args[0] === "--preview"
    const result = todo(notes, preview ? args.slice(1) : args, today)
    if (typeof result === "string") return result
    if (preview) return `${result.path}\n${serializeNote(result, originals.get(result.path))}`
    saveTask(root, result, originals)
    return `${result.path} · ${result.data.status} · ${result.data.title}`
  }
  if (action === "daily" || action === "weekly" || action === "retro") {
    const save = args.at(-1) === "--save"
    if (save) args.pop()
    const output = report(notes, action, args, today)
    if (!save) return output
    if (args.some(arg => ["plan", "progress", "risk"].includes(arg))) throw new Error("Only full reports can be saved as snapshots")
    const period = args.find(arg => arg !== "report") ?? today
    return saveSnapshot(root, action, action === "daily" || period.includes("-W") ? period : isoWeek(period), output)
  }
  throw new Error(usage)
}

try { console.log(run(process.argv.slice(2))) }
catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
