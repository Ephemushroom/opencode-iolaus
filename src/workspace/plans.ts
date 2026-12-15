import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import { planRoot, planSlug, VISIBLE_PLANS } from "../config/plan-root"
import { migratePlans } from "./plan-migration"
import { planHomeSection, planInsightsSection, planViewFiles } from "./plan-views"
import { create, inspect, replaceUnchanged, requireWorkspace } from "./vault"

export function planDocuments(root: string) {
  const specs: string[] = [], tickets: string[] = []
  const folder = planRoot(root)
  if (!inspect(root, folder, true)) return { specs, tickets }
  for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
    if (!planSlug(entry.name) || entry.isFile()) continue
    const base = `${folder}/${entry.name}`
    if (inspect(root, `${base}/spec.md`)) specs.push(`${base}/spec.md`)
    if (!inspect(root, `${base}/tickets`, true)) continue
    for (const file of readdirSync(join(root, base, "tickets"))) {
      const path = `${base}/tickets/${file}`
      if (/^\d{2,3}-.+\.md$/.test(file) && inspect(root, path)) tickets.push(path)
    }
  }
  return { specs: specs.sort(), tickets: tickets.sort() }
}

// Only append missing navigation after an explicit preview. Never regenerate a
// customized dashboard or overwrite an existing Base.
function navigation(root: string) {
  const missing: Record<string, string> = {}, changes: { path: string; original: string; text: string }[] = []
  const report: string[] = []
  for (const [path, content] of Object.entries(planViewFiles())) {
    if (!inspect(root, path)) { missing[path] = content; report.push(`create: ${path}`) }
    else report.push(`keep: ${path}`)
  }
  for (const [path, section] of [["Home.md", planHomeSection], ["views/Insights.md", planInsightsSection]]) {
    if (!inspect(root, path)) continue
    const original = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(join(root, path)))
    if (original.includes("views/Specs.base") || original.includes("views/Tickets.base") || original.includes(section.trim())) {
      report.push(`keep existing plan navigation: ${path}`)
      continue
    }
    const newline = original.includes("\r\n") ? "\r\n" : "\n"
    const text = original + (original.endsWith("\n") ? newline : newline.repeat(2)) + section.trim().replace(/\r?\n/g, newline) + newline
    changes.push({ path, original, text })
    report.push(`append plan section: ${path}`)
  }
  return { report, apply() {
    let backup: string | undefined
    try {
      if (changes.length) {
        if (!inspect(root, ".iolaus", true)) mkdirSync(join(root, ".iolaus"), { mode: 0o700 })
        backup = mkdtempSync(join(root, ".iolaus/plan-navigation-backup."))
        for (const { path, original } of changes) writeFileSync(join(backup, path.replace("/", "-")), original, { flag: "wx", mode: 0o600 })
        report.push(`Navigation backup: ${relative(root, backup)}`)
      }
      for (const [path, content] of Object.entries(missing)) create(root, path, content)
      for (const { path, original, text } of changes) replaceUnchanged(root, path, original, text)
    } catch (error) {
      throw new Error(`Plan storage switched; navigation incomplete. Inspect ${backup ?? "the views"} and rerun plans visible: ${error}`)
    }
  } }
}

export function plans(root: string, args: string[]) {
  if (!args.length) return planRoot(root)
  const [to, flag] = args
  if ((to !== "visible" && to !== "hidden") || args.length > 2 || (flag !== undefined && flag !== "--apply"))
    throw new Error("Usage: plans [visible|hidden [--apply]]")
  requireWorkspace(root)
  const apply = flag === "--apply"
  const nav = to === "visible" ? navigation(root) : undefined
  const output = migratePlans(root, to, apply)
  if (apply) nav?.apply()
  return [output, ...(nav?.report ?? []), to === "visible"
    ? "Check Git ignores and Obsidian sync: work/plans is visible. Confirm no active plan runs before switching."
    : "Review any existing plan links and dashboards manually; they are not removed.",
    "Reload OpenCode after switching and confirm the active root with: plans"].join("\n")
}
