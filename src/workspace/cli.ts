#!/usr/bin/env node
import { initialize, inspect, readVault, requireWorkspace, saveSnapshot, saveTask } from "./vault"
import { planRoot, VISIBLE_PLANS } from "../config/plan-root"
import { plans } from "./plans"
import { isoWeek, todo } from "./tasks"
import { report } from "./reports"
import { weeklyEvidence, evidenceUsage } from "./weekly-evidence"
import { knowledge } from "./knowledge"
import { domains, knowledgeHealth, registryPath } from "./knowledge-domains"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { reviewKnowledge } from "./knowledge-review"
import { serializeNote } from "./notes"
import { checkViews, invoke, noteLinks } from "./obsidian"
import { managePlugins, type PluginID } from "./plugins"
import { fontHealth, readFonts } from "./fonts"
import { syncTaskNotes } from "./tasknotes-views"

const usage = `iolaus-workspace · run in the Home Repo root
  init [tasks reports knowledge lifecycle] [--profile minimal|recommended|custom] [--plugins IDS] [--theme minimal] [--fonts-from VAULT | --font-pack FILE] [--merge-settings] [--show PATH | --apply]
  plugins VAULT [--profile recommended|custom] [--plugins IDS] [--theme minimal] [--apply]   live audit; --apply installs & enables
  appearance inspect|export --from VAULT    read local font settings; export writes JSON to stdout
  IDS: comma-separated tasknotes,homepage,dataview,templater-obsidian,obsidian-icon-folder,obsidian-charts. Default init is offline, minimal and preview-only.
  todo [list [open|all|today|week|overdue|drift|STATUS]]
  todo add TITLE | start|review|block|done|cancel|reopen|reconcile ID [DETAIL]
  todo schedule|defer ID YYYY-Www | plan ID SLUG
  daily|weekly|retro [plan|progress|risk|report] [DATE|WEEK] [--save]
  ${evidenceUsage}
  wiki lint | health | explore ID | impact REPO
  wiki search [TERM] [--domain ID] [--kind KIND] [--repo ALIAS] [--type knowledge|task] [--status STATUS]
  wiki review [--repo ALIAS --checkout ABSOLUTE_GIT_ROOT]
  wiki candidate TITLE [--repo ALIAS] [--domain ID] [--source SOURCE] [--no-change]
  plans [visible|hidden [--apply]]   show the active root or preview a backed-up workspace migration
  tasknotes-views [--apply]   preview or back up and align existing TaskNotes default filters
  obsidian-check VAULT    compare tables and TaskNotes paths (live commands may launch Obsidian)
  obsidian-links VAULT wiki/TOPIC.md    read native links and backlinks
Use --preview immediately after todo to print a proposed task instead of writing.`

const allowed: PluginID[] = ["tasknotes", "homepage", "dataview", "templater-obsidian", "obsidian-icon-folder", "obsidian-charts"]

function setup(root: string, live: boolean, args: string[]) {
  const options = new Map<string, string>()
  const positional: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (!arg.startsWith("--")) { positional.push(arg); continue }
    if (options.has(arg)) throw new Error(`Duplicate option: ${arg}`)
    if (arg === "--apply" || arg === "--merge-settings") { options.set(arg, "yes"); continue }
    if (!["--profile", "--plugins", "--show", "--theme", "--fonts-from", "--font-pack"].includes(arg) || !args[i + 1] || args[i + 1].startsWith("--")) throw new Error(usage)
    options.set(arg, args[++i])
  }
  const profile = options.get("--profile") ?? "minimal"
  if (!["minimal", "recommended", "custom"].includes(profile) || (profile === "custom") !== options.has("--plugins"))
    throw new Error("Choose minimal, recommended, or custom with --plugins IDS")
  const plugins: PluginID[] = profile === "recommended" ? [...allowed] : []
  for (const name of options.get("--plugins")?.split(",") ?? []) {
    const id = allowed.find(value => value === name)
    if (!id || plugins.includes(id)) throw new Error(`Choose distinct plugins: ${allowed.join(",")}`)
    plugins.push(id)
  }
  const apply = options.has("--apply")
  const theme = options.get("--theme")
  if (theme !== undefined && theme !== "minimal") throw new Error("Only --theme minimal is supported")
  if (theme) plugins.push("obsidian-minimal-settings", "obsidian-style-settings")
  const source = options.get("--fonts-from") ?? options.get("--font-pack")
  if (source && (live || !theme || (options.has("--fonts-from") && options.has("--font-pack")))) throw new Error(usage)
  const merge = options.has("--merge-settings")
  if (merge && (live || !plugins.length || options.has("--show"))) throw new Error(usage)
  if (!live) {
    const show = options.get("--show")
    const tasks = !positional.length || positional.some(name => name === "tasks" || name === "reports")
    const output = initialize(root, positional, apply, plugins, show, merge,
      source ? readFonts(source, options.has("--font-pack")) : undefined)
    if (show || !tasks) return output
    const audit = syncTaskNotes(root, false)
    return [output, audit || (plugins.includes("tasknotes") ? "TaskNotes: check native defaults after plugin activation with tasknotes-views" : "")].filter(Boolean).join("\n")
  }
  if (positional.length !== 1 || !plugins.length || options.has("--show")) throw new Error(usage)
  requireWorkspace(root)
  const output = managePlugins(root, positional[0], plugins, apply, invoke)
  return [output, plugins.includes("tasknotes") && syncTaskNotes(root, false)].filter(Boolean).join("\n")
}

function run([action, ...args]: string[]) {
  const root = process.cwd()
  if (!action || action === "--help") return usage
  if (action === "appearance") {
    if (args.length !== 3 || args[1] !== "--from" || !["inspect", "export"].includes(args[0])) throw new Error(usage)
    const fonts = readFonts(args[2])
    const portable = JSON.stringify(fonts, null, 2)
    return args[0] === "export" ? portable : `${portable}\n${fontHealth(fonts)}`
  }
  if (action === "init" || action === "plugins") return setup(root, action === "plugins", args)
  if (action === "plans") return plans(root, args)
  if (action === "tasknotes-views") {
    if (args.length > 1 || (args.length && args[0] !== "--apply")) throw new Error(usage)
    requireWorkspace(root)
    return syncTaskNotes(root, args.length === 1) || "No TaskNotes settings or native defaults detected."
  }
  const now = new Date()
  const today = new Date(+now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
  const { notes, originals } = readVault(root, action === "wiki" || action === "obsidian-links")
  if (action === "obsidian-links") {
    if (args.length !== 2) throw new Error(usage)
    return noteLinks(root, notes, args[0], args[1])
  }
  if (action === "wiki") {
    const read = (path: string) => inspect(root, path) ? readFileSync(join(root, path), "utf8") : ""
    if (args[0] === "review") return reviewKnowledge(notes, args, today)
    if (args[0] === "health" && args.length === 1) {
      return knowledgeHealth(notes, read("wiki/Index.md"), domains(read(registryPath)))
    }
    const i = args.indexOf("--domain")
    if (["search", "candidate"].includes(args[0]) && i !== -1 && args[i + 1] && !args[i + 1].startsWith("--")) {
      const registry = domains(read(registryPath))
      if (registry.issues.length) throw new Error(registry.issues.join("; "))
      args[i + 1] = registry.resolve(args[i + 1]) ?? args[i + 1]
      for (const { data } of notes) if (data.type === "knowledge") data.domain = registry.resolve(data.domain) ?? data.domain
    }
    if (args[0] === "candidate") return reviewKnowledge(notes, args, today)
    return knowledge(notes, args)
  }
  if (action === "obsidian-check") {
    if (args.length !== 1) throw new Error("Specify exactly one vault name or ID")
    return checkViews(root, notes, today, args[0])
  }
  if (action === "todo") {
    const preview = args[0] === "--preview"
    const input = preview ? args.slice(1) : args
    const visible = input[0] === "plan" && planRoot(root) === VISIBLE_PLANS
    const result = todo(notes, input, today, visible)
    if (typeof result === "string") return result
    if (visible && !inspect(root, `${VISIBLE_PLANS}/${result.data.plan}/spec.md`)) throw new Error("Missing visible spec; check the plan slug first")
    if (preview) return `${result.path}\n${serializeNote(result, originals.get(result.path))}`
    saveTask(root, result, originals)
    return `${result.path} · ${result.data.status} · ${result.data.title || result.path.slice(11, -3)}`
  }
  if (action === "weekly" && args[0] === "evidence") return weeklyEvidence(root, notes, args.slice(1), now)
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

try { console.log(await run(process.argv.slice(2))) }
catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
