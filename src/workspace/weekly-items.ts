import type { Note } from "./notes"
import { closed, line, taskKey, tasks } from "./tasks"
import type { WeeklyRecord } from "./weekly-memory"

export interface WeeklyFact {
  stage: string
  text: string
  at?: number
  evidence: "activity" | "memory" | "undated"
  sources: (Omit<WeeklyRecord, "text"> | { kind: "task"; id: string; day: string })[]
}

export interface WeeklyItem {
  id: string
  refs: string[]
  facts: WeeklyFact[]
  gaps: string[]
}

const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
const unique = (values: string[]) => [...new Set(values)].sort(order)

function references(text: string) {
  const prs = [...text.matchAll(/(?:https:\/\/github\.com\/|(?<![\w./-]))([\w-]+\/[\w.-]+)(?:#|\/pull\/|\s+PR\s*#)([1-9]\d*)\b/gi)]
    .map(m => `${m[1].toLowerCase()}#${m[2]}`)
  const shas = [...text.matchAll(/\b(?:[a-f\d]{40}|[a-f\d]{64})\b/gi)].map(m => m[0].toLowerCase())
  return unique([...prs, ...shas])
}

function stage(text: string) {
  if (/\b(?:ci|checks?|tests?)\b|检查|测试/i.test(text)) return "check"
  if (/\bmerged?\b|合并/i.test(text)) return "merge"
  if (/deploy|发布|上线/i.test(text)) return "deployment"
  if (/evaluat|benchmark|评测/i.test(text)) return "evaluation"
  if (/research|调研/i.test(text)) return "research"
  if (/decision|决策/i.test(text)) return "decision"
  return "work"
}

// One invocation represents one Home and Worker. References are links, not union edges.
export function weeklyItems(notes: Note[], records: readonly WeeklyRecord[], window: { start: number; end: number }, home = "local"): WeeklyItem[] {
  const items = new Map<string, WeeklyItem>()
  function item(id: string, refs: string[]) {
    const row: WeeklyItem = items.get(id) ?? { id, refs: [], facts: [], gaps: [] }
    row.refs = unique([...row.refs, ...refs])
    items.set(id, row)
    return row
  }
  const localDay = (day: string) => Date.parse(`${day}T00:00:00`)
  const taskID = (id: string) => `task:${encodeURIComponent(home)}:${taskKey(id)}`
  const known = new Map<string, string>()
  for (const t of tasks(notes)) {
    if (t.created && localDay(t.created) >= window.end) continue
    known.set(taskKey(t.id), t.id)
    const sources = t.note.data.sources
    const links = Array.isArray(sources) ? sources.filter(line).filter(s =>
      /^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/(?:pull\/[1-9]\d*|commit\/[a-f\d]{40})\/?$/i.test(s)).flatMap(references) : []
    let previous: string | undefined
    for (const e of t.events) {
      const at = localDay(e.day)
      if (at >= window.end) break
      const reopened = previous && closed(previous) && !closed(e.action) && e.action !== "planned"
      if (e.action !== "planned") previous = e.action
      if (at < window.start) continue
      const row = item(taskID(t.id), [t.id, ...links, ...references(e.detail)])
      if (links.length) row.gaps.push("task sources are current links, not dated evidence")
      row.facts.push({ stage: e.action, text: `${reopened ? "reopened · " : ""}${e.detail}`, evidence: "activity", at,
        sources: [{ kind: "task", id: t.id, day: e.day }] })
      if (e.detail.startsWith("reconciled")) row.gaps.push("observation, not transition date")
    }
  }

  const seen = new Set<string>()
  const key = (r: WeeklyFact["sources"][number]) => r.id.startsWith(`${r.kind}:`) ? r.id : `${r.kind}:${r.id}`
  const sorted = [...records].sort((a, b) => order(key(a), key(b)) || a.observedAt - b.observedAt || order(a.project, b.project)
    || order(a.text, b.text) || (a.occurredAt ?? -1) - (b.occurredAt ?? -1))
  for (const r of sorted) {
    const when = r.occurredAt ?? r.observedAt
    if (!(r.observedAt < window.end && when >= window.start && when < window.end) || seen.has(key(r))) continue
    seen.add(key(r))
    const { kind, id, project, observedAt, occurredAt, mergedIntoProject, branch } = r
    const source = { kind, id, project, observedAt, occurredAt, mergedIntoProject, branch }
    const parts = r.text.split(kind === "observation" ? /[;；。\n]+/ : /[;；。\n]+|\.\s+|，/).map(s => s.trim()).filter(Boolean)
    const links = (text: string) => {
      const ids = [...text.matchAll(/(?<![\w:/-])T-\d+\b/gi)].map(m => known.get(taskKey(m[0]))).filter(v => v !== undefined)
      return unique([...references(text), ...ids])
    }
    const primary = (refs: string[]) => {
      const prs = refs.filter(ref => ref.includes("#"))
      if (prs.length) return prs
      const commits = refs.filter(ref => /^[a-f\d]{40,64}$/.test(ref))
      return commits.length ? commits : refs.map(taskID)
    }
    const all = links(r.text)
    for (const [index, part] of parts.entries()) {
      const refs = links(part)
      const phase = stage(part)
      // Only stage details can inherit a single subject; unrelated work stays separate.
      const context = ["evaluation", "merge", "check", "deployment"].includes(phase) ? all : []
      const candidates = primary(refs.length ? refs : context)
      const identity = candidates.length === 1 ? candidates[0] : `${r.id.startsWith(`${r.kind}:`) ? r.id : key(r)}:${index}`
      const row = item(identity, refs.length ? refs : candidates.length === 1 ? all : [])
      if (candidates.length !== 1) row.gaps.push("confirm association")
      if (occurredAt === undefined) row.gaps.push("event date unknown")
      const existing = row.facts.find(f => f.text === part && f.at === occurredAt && f.evidence !== "activity")
      if (existing) {
        if (!existing.sources.some(s => key(s) === key(r))) existing.sources.push(source)
      } else row.facts.push({ stage: phase, text: part, at: occurredAt,
        evidence: occurredAt === undefined ? "undated" : "memory", sources: [source] })
    }
  }
  for (const row of items.values()) {
    row.gaps = unique(row.gaps)
    row.facts.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity))
  }
  return [...items.values()].sort((a, b) => order(a.id, b.id))
}
