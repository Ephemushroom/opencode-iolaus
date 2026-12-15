#!/usr/bin/env node
import { initialize, readVault, requireWorkspace, saveSnapshot, saveTask } from "./vault"
import { isoWeek, todo } from "./tasks"
import { report } from "./reports"
import { knowledge } from "./knowledge"
import { serializeNote } from "./notes"
import { checkViews, invoke, noteLinks } from "./obsidian"
import { managePlugins, type PluginID } from "./plugins"
import { fontHealth, readFonts } from "./fonts"

const usage = `iolaus-workspace · run in the Home Repo root
  init [tasks reports knowledge lifecycle] [--profile minimal|recommended|custom] [--plugins IDS] [--theme minimal] [--fonts-from VAULT | --font-pack FILE] [--merge-settings] [--show PATH | --apply]
  plugins VAULT [--profile recommended|custom] [--plugins IDS] [--theme minimal] [--apply]   live audit; --apply installs & enables
  appearance inspect|export --from VAULT    read local font settings; export writes JSON to stdout
  IDS: comma-separated tasknotes,homepage,dataview,templater-obsidian,obsidian-icon-folder. Default init is offline, minimal and preview-only.
  todo [list [open|all|today|week|overdue|drift|STATUS]]
  todo add TITLE | start|review|block|done|cancel|reopen|reconcile ID [DETAIL]
  todo schedule|defer ID YYYY-Www | plan ID SLUG
  daily|weekly|retro [plan|progress|risk|report] [DATE|WEEK] [--save]
  wiki lint | search TERM | explore ID | impact REPO
  obsidian-check VAULT    compare native table paths (live commands may launch Obsidian)
  obsidian-links VAULT wiki/TOPIC.md    read native links and backlinks
Use --preview immediately after todo to print a proposed task instead of writing.`

const allowed: PluginID[] = ["tasknotes", "homepage", "dataview", "templater-obsidian", "obsidian-icon-folder"]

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
  if (!live) return initialize(root, positional, apply, plugins, options.get("--show"), merge,
    source ? readFonts(source, options.has("--font-pack")) : undefined)
  if (positional.length !== 1 || !plugins.length || options.has("--show")) throw new Error(usage)
  requireWorkspace(root)
  return managePlugins(root, positional[0], plugins, apply, invoke)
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
  const now = new Date()
  const today = new Date(+now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
  const { notes, originals } = readVault(root, action === "wiki" || action === "obsidian-links")
  if (action === "obsidian-links") {
    if (args.length !== 2) throw new Error(usage)
    return noteLinks(root, notes, args[0], args[1])
  }
  if (action === "wiki") return knowledge(notes, args)
  if (action === "obsidian-check") {
    if (args.length !== 1) throw new Error("Specify exactly one vault name or ID")
    return checkViews(root, notes, today, args[0])
  }
  if (action === "todo") {
    const preview = args[0] === "--preview"
    const result = todo(notes, preview ? args.slice(1) : args, today)
    if (typeof result === "string") return result
    if (preview) return `${result.path}\n${serializeNote(result, originals.get(result.path))}`
    saveTask(root, result, originals)
    return `${result.path} · ${result.data.status} · ${result.data.title || result.path.slice(11, -3)}`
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
