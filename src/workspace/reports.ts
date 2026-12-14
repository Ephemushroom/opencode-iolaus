import type { Note } from "./notes"
import { closed, date, escapeText, isoWeek, line, tasks, timestamp, weekRange } from "./tasks"

function tracked(intervals: [number, number][], gaps: string[]) {
  let total = 0, until = -Infinity, overlap = false
  for (const [start, end] of intervals.sort((a, b) => a[0] - b[0])) {
    if (start < until) overlap = true
    total += Math.max(0, end - Math.max(start, until))
    until = Math.max(until, end)
  }
  if (overlap) gaps.push("Overlapping time entries counted once")
  return `Tracked time: ${Math.round(total / 60000)} min (local time)`
}

export function report(notes: Note[], kind: "daily" | "weekly" | "retro", args: string[], today: string): string {
  date(today)
  const modes = ["report", "progress", "risk", "plan"]
  const mode = args.find(a => modes.includes(a)) ?? "report"
  const periods = args.filter(a => !modes.includes(a))
  if (periods.length > 1 || args.length - periods.length > 1) throw new Error("Expected one report mode and one period")
  const value = periods[0] ?? today
  const week = value.includes("-W") ? value : isoWeek(value)
  const [monday, sunday] = weekRange(week)
  if (kind === "daily") date(value)
  const [start, end] = kind === "daily" ? [value, value] : [monday, sunday]
  const cutoff = end < today ? end : today
  const intervals: [number, number][] = []
  const from = Date.parse(`${start}T00:00:00`)
  const endDay = date(cutoff)
  const to = +new Date(endDay.getUTCFullYear(), endDay.getUTCMonth(), endDay.getUTCDate() + 1)
  const progress: string[] = [], risks: string[] = [], plans: string[] = [], gaps: string[] = [], outcomes: string[] = []
  for (const t of tasks(notes)) {
    const entries = t.note.data.timeEntries
    if (entries != null && !Array.isArray(entries)) gaps.push(`${t.label} · invalid timeEntries`)
    if (Array.isArray(entries)) for (const entry of entries) {
      const a = timestamp(entry?.startTime), b = timestamp(entry?.endTime)
      if (!(b > a)) {
        gaps.push(`${t.label} · invalid or unfinished time entry excluded`)
        continue
      }
      const left = Math.max(from, a), right = Math.min(to, b)
      if (left < right) intervals.push([left, right])
    }
    if (t.created && t.created > end) continue
    const history = t.events.filter(e => e.day <= cutoff)
    const changes = history.filter(e => e.action !== "planned")
    const last = changes.at(-1)
    const planned = history.filter(e => e.action === "planned")
    const assigned = planned.at(-1)?.detail
    const inWeek = planned.some(e => e.detail === week)
    const snapshot = cutoff === today
    const status = snapshot ? t.status : last?.action
    const active = !!status && !closed(status)
    const scheduled = snapshot ? t.week : assigned
    const moved = inWeek && scheduled !== week
    const placement = t.scheduled && t.scheduled >= start && t.scheduled <= end ? t.scheduled : undefined
    const committed = (scheduled === week || moved || !!placement) && !(last && closed(last.action) && last.day < start)
    if (committed)
      plans.push(`${t.label}${placement ? ` · scheduled ${placement}` : ""} · ${moved ? `rescheduled → ${scheduled ?? "unknown"}` : status ?? "unknown"}`)
    if (placement && !snapshot) gaps.push(`${t.label} · scheduled date is current metadata, not historical evidence`)
    if (t.drift || t.events.some(e => e.day > today)) gaps.push(`${t.label} · inconsistent status evidence; check activity / reconcile`)
    else if (!last && start <= cutoff) gaps.push(`${t.label} · missing status history`)
    if (t.completed && t.status === "done" && t.completed >= start && t.completed <= cutoff && !t.events.some(e => e.action === "done" && e.day === t.completed))
      gaps.push(`${t.label} · completion date ${t.completed} without matching activity`)
    const missingPlan = t.week !== t.events.findLast(e => e.action === "planned")?.detail
    if (missingPlan)
      gaps.push(`${t.label} · planned week lacks matching history`)
    if (start > cutoff) continue
    const recent = changes.filter(e => e.day >= start)
    if (kind === "retro" && (committed || recent.length)) {
      const outcome = !last || (snapshot && t.drift) ? "unknown" : closed(last.action) ? last.action : "carry-over"
      outcomes.push(`${t.label} · ${committed ? "planned" : missingPlan ? "plan unknown" : "unplanned"} · ${outcome}`)
    }
    if (recent.length) {
      const timeline = recent.map(e => `${e.day} ${e.action}${e.detail ? ` ${escapeText(e.detail)}` : ""}`)
      const reopened = changes.some((e, i) => e.day >= start && i > 0 && closed(changes[i - 1].action) && !closed(e.action))
      const extra = !inWeek && !placement && !missingPlan ? " · unplanned" : ""
      progress.push(`${t.label} · ${timeline.join(" → ")}${reopened ? " · reopened" : ""}${extra}`)
      if (recent.some(e => e.detail.startsWith("reconciled"))) gaps.push(`${t.label} · reconciliation records observation, not transition date`)
      const sources = t.note.data.sources
      if (recent.some(e => e.action === "done" && !e.detail) && !(Array.isArray(sources) && sources.some(line)))
        gaps.push(`${t.label} · completion without detail or source`)
    }
    if (active && status === "blocked") risks.push(`${t.label} · blocked`)
    if (active && scheduled && (scheduled < week || (scheduled === week && sunday < today))) risks.push(`${t.label} · delayed from ${scheduled}`)
    if (active && snapshot && t.due && t.due < cutoff) risks.push(`${t.label} · overdue ${t.due}`)
  }
  const sections = [`# ${kind} · ${kind === "daily" ? value : week} · ${mode}`]
  function section(title: string, rows: string[]) {
    sections.push(`## ${title}\n${rows.map(row => `- ${row}`).join("\n") || "No recorded items."}`)
  }
  if (kind === "retro" && mode === "report") section("Outcomes at cutoff", outcomes)
  if (mode === "report" || mode === "progress") {
    section("Progress (recorded activity)", progress)
    if (intervals.length) sections.push(tracked(intervals, gaps))
  }
  if (mode === "report" || mode === "risk") section("Risks", risks)
  if (mode === "report" || mode === "plan") section("Weekly plan", plans)
  section("Evidence gaps", gaps)
  return sections.join("\n\n") + "\n"
}
