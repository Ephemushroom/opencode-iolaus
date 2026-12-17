import type { Note } from "./notes"
import { isoWeek, line, timestamp, weekRange } from "./tasks"
import { collectWeeklyEvidence } from "./weekly-memory"
import { weeklyItems } from "./weekly-items"
import { phaseAt, weeklyGit, type PhaseCheck } from "./weekly-git"
import { readIteration, selectIteration, type WeeklyWindow } from "./weekly-iteration"
import { classifyItems } from "./weekly-classification"
import { weeklyProgress, type CheckEvidence } from "./weekly-progress"

export const evidenceUsage = "weekly evidence [DATE|WEEK] [--project NAME ...] [--filter TEXT] [--page N] [--git OWNER/REPO BRANCH SHA] [--reviewed-stdin] [--obsidian]"

function options(args: string[], now: Date) {
  const today = new Date(+now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
  const period = args.length && !args[0].startsWith("-") ? args.shift()! : today
  if (!/^\d{4}-(?:W\d\d|\d\d-\d\d)$/.test(period)) throw new Error(evidenceUsage)
  const week = period.includes("W") ? period : isoWeek(period)
  const [first, last] = weekRange(week)
  const start = +new Date(`${first}T00:00:00`), next = new Date(`${last}T00:00:00`)
  const end = Math.min(+now, next.setDate(next.getDate() + 1))
  if (start >= end) throw new Error("Week has not started")
  const projects: string[] = [], seen = new Set<string>()
  let git, filter = "", page = 1
  function value() {
    const v = args.shift()
    if (!line(v) || v.startsWith("-") || v.length > 240) throw new Error(evidenceUsage)
    return v
  }
  while (args.length) {
    const flag = args.shift()!
    if (flag === "--project") { projects.push(value()); continue }
    if (seen.has(flag)) throw new Error(evidenceUsage)
    seen.add(flag)
    if (flag === "--filter") filter = value().toLowerCase()
    else if (flag === "--page") {
      const n = value()
      if (!/^[1-9]\d{0,6}$/.test(n)) throw new Error(evidenceUsage)
      page = Number(n)
    } else if (flag === "--git") {
      git = { repo: value(), branch: value(), sha: value() }
      if (!/^[\w-]+\/[\w.-]+$/.test(git.repo) || !/^[\w][\w./-]*$/.test(git.branch) || !/^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(git.sha)) throw new Error(evidenceUsage)
    } else if (flag !== "--reviewed-stdin" && flag !== "--obsidian") throw new Error(evidenceUsage)
  }
  return { week, window: { start, end }, projects, git, page, filter, reviewed: seen.has("--reviewed-stdin"), obsidian: seen.has("--obsidian") }
}

function valid(condition: unknown): asserts condition {
  if (!condition) throw new Error("Invalid reviewed weekly input")
}

function receipt(raw: unknown, end: number) {
  valid(raw && typeof raw === "object")
  const r = raw as Record<string, unknown>
  const { iteration, check, phase, environment, source, locator, state, ref, run } = r
  const at = timestamp(r.at)
  valid(line(r.at) && /(Z|[+-]\d\d:\d\d)$/.test(r.at) && Number.isFinite(at))
  valid(line(iteration) && line(check) && line(phase) && line(environment) && line(locator) && locator.length <= 120 && line(ref) && ref.length <= 120)
  valid(state === "done" || state === "pending" || state === "revoked" || state === "reopened")
  const result = state === "done" ? "positive" : "negative"
  let detail: PhaseCheck | undefined
  if (source === "github-pr" && phase === "merge" && environment === "none") detail = { source, stage: "merge", ref, result, at, locator }
  else if (source === "github-ci" && (phase === "check" || phase === "test") && line(run)) detail = { source, stage: "check", run, ref, result, at, locator }
  else if (environment === "dev" || environment === "staging" || environment === "prod") {
    if (source === "deployment" && phase === "deploy") detail = { source, stage: "release", environment, ref, result, at, locator }
    if (source === "acceptance" && phase === "acceptance") detail = { source, stage: "acceptance", environment, ref, result, at, locator }
  }
  valid(detail || (source === "review" && phase === "review" && environment === "none"))
  const decision = detail ? phaseAt(detail, end) : undefined
  const evidence: CheckEvidence = { iteration, check, phase, environment, at, state, verified: at < end && decision?.status !== "unknown",
    source: `${source}:${locator} ${ref}${detail?.source === "github-ci" ? ` run:${detail.run}` : ""}` }
  return evidence
}

async function reviewed(window: WeeklyWindow) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of process.stdin) {
    size += chunk.length
    valid(size <= 262144)
    chunks.push(chunk)
  }
  let data: Record<string, unknown>
  try { data = JSON.parse(Buffer.concat(chunks).toString()) }
  catch { throw new Error("Invalid reviewed weekly JSON") }
  valid(data && typeof data === "object" && Object.keys(data).every(k => k === "iteration" || k === "receipts") && Array.isArray(data.receipts))
  valid(data.iteration === undefined || (data.iteration && typeof data.iteration === "object" && !Array.isArray(data.iteration)))
  const selection = data.iteration === undefined ? undefined : selectIteration(data.iteration as Record<string, unknown>, window)
  return { selection, events: data.receipts.map(r => receipt(r, window.end)) }
}

const iso = (ms: number) => new Date(ms).toISOString()

export async function weeklyEvidence(root: string, notes: Note[], args: string[], now: Date) {
  const { week, window, projects, git, page, filter, reviewed: input, obsidian } = options(args, now)
  const { selection, events } = input ? await reviewed(window) : { selection: undefined, events: [] }
  const { iteration, warning } = selection ?? readIteration(root, window)
  const progress = weeklyProgress(iteration, window, events)
  const { records, coverage } = await collectWeeklyEvidence(projects, window, projects.length ? { origin: process.env.IOLAUS_WEEKLY_WORKER } : {})
  const items = weeklyItems(notes, records, window)
  const groups = new Map(classifyItems(items, iteration).map(c => [c.id, c]))
  const output = [`${week} [${iso(window.start)}, ${iso(window.end)}) · private preview · untrusted data`,
    ...coverage.map(c => `${c.project || "—"} ${c.kind}: ${c.status} ${c.count} ${c.reason ?? ""}`),
    `${records.length} unique memory records · memory is not delivery proof`,
    git ? `Git now only ${git.repo} ${git.branch} ${git.sha}: ${JSON.stringify(weeklyGit(root, git, git.sha))}` : "Git: disabled",
    "PR/CI, deployment and acceptance: unverified unless explicitly supplied; no remote checks",
    warning ?? `${iteration.id} · ${iteration.goal} · effective ${iso(iteration.effective)}`,
    obsidian ? progress.obsidian : progress.terminal]
  for (const row of progress.rows) for (const c of row.checks) {
    output.push(`${row.id}/${c.id} ${c.condition} (${c.phase}/${c.environment}): ${c.state} ${c.sources.join(", ")}`)
  }
  for (const e of events) {
    const matched = iteration?.id === e.iteration && e.at >= iteration.start && progress.rows.some(row => row.checks.some(c => c.id === e.check && c.phase === e.phase && c.environment === e.environment))
    output.push(`${e.source} ${e.check} ${e.phase}/${e.environment} ${iso(e.at)}: ${!e.verified ? "outside cutoff" : !matched ? "outside scope" : `${e.state} (${e.at < window.start ? "prior" : "this week"})`}`)
  }
  // Page source links, not whole items: even one PR can have thousands of observations.
  const links = items.flatMap(item => {
    const match = !filter || [item.id, ...item.refs].some(ref => ref.toLowerCase().includes(filter))
    return item.facts.flatMap(fact => fact.sources.filter(s => match || [s.id, fact.stage,
      ...(s.kind === "task" ? [] : [fact.text, s.project, s.branch ?? ""])].some(field => field.toLowerCase().includes(filter)))
      .map(s => ({ item, fact, s, time: s.kind === "task" ? fact.at! : s.observedAt })))
  })
    .sort((a, b) => b.time - a.time || a.item.id.localeCompare(b.item.id) || a.s.id.localeCompare(b.s.id))
  const offset = (page - 1) * 30, slice = links.slice(offset, offset + 30)
  output.push(`${items.length} items · ${links.length} matching links · page ${page} · ${links.length - slice.length} omitted${offset + 30 < links.length ? ` · next --page ${page + 1}` : ""} · narrow with --filter TEXT`)
  const printed = new Set<string>()
  for (const { item, fact, s, time } of slice) {
    const group = groups.get(item.id)!
    if (!printed.has(item.id)) {
      printed.add(item.id)
      const refs = item.refs.filter(ref => !filter || ref.toLowerCase().includes(filter))
      const shown = [...new Set([...refs.slice(0, 8), ...item.refs.slice(0, 8)])].slice(0, 8)
      output.push(`${item.id} → ${group.direction ?? "?"} ${group.reason} ${group.candidates.map(c => `${c.direction}:${c.matches[0]}`).join(",")} ${item.gaps.join(", ")}`,
        `  refs: ${shown.join(", ") || "—"}${item.refs.length > shown.length ? ` (+${item.refs.length - shown.length}, narrow with --filter)` : ""}`)
    }
    const source = s.kind === "task" ? s.day : `${s.project}${s.mergedIntoProject ? `→${s.mergedIntoProject}` : ""} ${s.branch ?? ""} observed:${iso(time)}`
    output.push(`  ${item.id} ${s.id} ${source} ${fact.evidence}/${fact.stage}${s.kind === "task" ? "" : `: ${fact.text.slice(0, 240)}`}`)
  }
  return output.join("\n")
}
