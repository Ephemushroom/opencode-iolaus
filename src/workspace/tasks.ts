import type { Note } from "./notes"

const states = ["open", "inbox", "backlog", "ready", "in-progress", "blocked", "review", "done", "cancelled"]
export const closed = (status: string) => status === "done" || status === "cancelled"

export function date(value: string) {
  const d = new Date(`${value}T00:00:00Z`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(+d) || d.toISOString().slice(0, 10) !== value)
    throw new Error(`Invalid date: ${value}`)
  return d
}

function shift(d: Date, days: number) {
  return new Date(+d + days * 86400000).toISOString().slice(0, 10)
}

export function isoWeek(day: string) {
  const d = date(day)
  const thursday = shift(d, 4 - (d.getUTCDay() || 7))
  const year = thursday.slice(0, 4)
  const n = Math.floor((+date(thursday) - +date(`${year}-01-01`)) / 604800000) + 1
  return `${year}-W${String(n).padStart(2, "0")}`
}

export function weekRange(week: string) {
  if (!/^\d{4}-W\d{2}$/.test(week)) throw new Error(`Invalid ISO week: ${week}`)
  const fourth = date(`${week.slice(0, 4)}-01-04`)
  const start = shift(fourth, 1 - (fourth.getUTCDay() || 7) + 7 * (Number(week.slice(-2)) - 1))
  if (isoWeek(start) !== week) throw new Error(`Invalid ISO week: ${week}`)
  return [start, shift(date(start), 6)]
}

export function line(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(value)
}

export function escapeText(text: string) {
  return text.replace(/[\\`*_{}[\]<>#!|~$]/g, "\\$&")
}

export function timestamp(value: unknown) {
  if (!line(value) || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?$/.test(value)) return NaN
  try { date(value.slice(0, 10)) } catch { return NaN }
  return Date.parse(value)
}

function calendar(value: unknown) {
  if (value == null || value === "") return undefined
  if (!line(value)) throw new Error("Invalid task date")
  if (!Number.isFinite(timestamp(value))) date(value)
  return value.slice(0, 10)
}

export function taskIdentity(note: Note, reserved: Set<string>) {
  const stem = /^work\/tasks\/([^/]+)\.md$/.exec(note.path)?.[1]
  const id = note.data.id === "" ? stem : note.data.id ?? stem
  if (!line(stem) || stem.startsWith(".") || stem.trim() !== stem || /[\\:*?"<>|#\[\]^]/.test(stem)
    || !line(id) || (id !== stem && !/^[a-z0-9][a-z0-9_-]*$/i.test(id))) throw new Error(`Invalid task identity: ${note.path}`)
  let number = 0
  for (const key of new Set([taskKey(id), taskKey(stem)])) {
    if (reserved.has(key)) throw new Error(`Invalid or duplicate task: ${note.path}`)
    reserved.add(key)
    if (/^t-\d+$/.test(key)) number = Math.max(number, Number(key.slice(2)))
  }
  if (!Number.isSafeInteger(number)) throw new Error(`Invalid task number: ${note.path}`)
  return { stem, id, number }
}

export function taskKey(value: string) {
  return value.normalize().toLowerCase().replace(/^t-0+(?=\d+$)/, "t-")
}

export function tasks(notes: Note[]) {
  const ids = new Set<string>()
  return notes.filter(n => n.path.startsWith("work/tasks/")).map(note => {
    const { stem, id, number } = taskIdentity(note, ids)
    const { status, planned_week, activity = [] } = note.data
    const title = note.data.title === "" ? stem : note.data.title ?? stem
    const invalid = () => new Error(`Invalid or duplicate task: ${note.path}`)
    if (note.data.type !== "task"
      || !line(title) || !line(status) || !states.includes(status) || !Array.isArray(activity)) throw invalid()
    const created = calendar(note.data.created) ?? calendar(note.data.dateCreated)
    const due = calendar(note.data.due), scheduled = calendar(note.data.scheduled)
    const legacy = calendar(note.data.completed), external = calendar(note.data.completedDate)
    const completed = external ?? legacy
    calendar(note.data.started)
    const optional = (v: unknown) => line(v) ? v : undefined
    if (planned_week != null) {
      if (!line(planned_week)) throw invalid()
      weekRange(planned_week)
    }
    let previous = ""
    const events = activity.map(raw => {
      if (!line(raw)) throw invalid()
      const [day, action, ...rest] = raw.split(" ")
      date(day)
      if (day < previous || (action !== "planned" && !states.includes(action))) throw invalid()
      previous = day
      const detail = rest.join(" ")
      if (action === "planned") weekRange(detail)
      return { day, action, detail }
    })
    const last = events.findLast(e => e.action !== "planned")
    const observed = last && /^reconciled(?: |$)/.test(last.detail) && (completed == null || (line(completed) && completed <= last.day))
    const drift = !!(legacy && external && legacy !== external) || (!closed(status) && completed != null)
      || !!last && (last.action !== status || (status === "done" && completed !== last.day && !observed))
    const label = `[[work/tasks/${stem}|${id}]] ${escapeText(title)}`
    return { note, id, number, status, events, drift, label, activity: activity.map(String),
      week: optional(planned_week), due, scheduled, created, completed }
  }).sort((a, b) => a.number - b.number)
}

const transitions = new Map(Object.entries({ start: "in-progress", done: "done", reopen: "ready", review: "review",
  block: "blocked", cancel: "cancelled", defer: "backlog" }))

export function todo(notes: Note[], args: string[], today: string, visiblePlans = false): string | Note {
  const week = isoWeek(today)
  const all = tasks(notes)
  const [command = "list", target, ...rest] = args
  if (command === "add") {
    const title = args.slice(1).join(" ").trim()
    const next = (all.at(-1)?.number ?? 0) + 1
    if (!line(title) || !Number.isSafeInteger(next)) throw new Error("Invalid title or exhausted task IDs")
    const id = `T-${String(next).padStart(3, "0")}`
    return { path: `work/tasks/${id}.md`, body: "", data: { type: "task", id, title, status: "inbox", priority: "normal",
      project: "", projects: [], repos: [], knowledge: [], sources: [], created: today, activity: [`${today} inbox`] } }
  }
  if (!transitions.has(command) && !["plan", "schedule", "reconcile"].includes(command)) {
    const filter = command === "list" ? target ?? "open" : command
    if (args.length > (command === "list" ? 2 : 1) || ![...states, "open", "all", "today", "week", "overdue", "drift"].includes(filter))
      throw new Error("Invalid task filter or arguments")
    return all.filter(t => {
      if (filter === "all" || filter === t.status) return true
      if (filter === "drift") return t.drift
      if (closed(t.status)) return filter === "open" && t.drift
      return filter === "open" || (filter === "week" && (t.week === week || (t.scheduled && isoWeek(t.scheduled) === week))) || (filter === "overdue" && !!t.due && t.due < today)
        || (filter === "today" && (t.scheduled === today || t.status === "in-progress" || (!!t.due && t.due <= today)))
    }).map(t => `- ${t.label} · ${t.status}${t.week ? ` · ${t.week}` : ""}${t.drift ? " · reconcile required" : ""}`).join("\n") || "No tasks."
  }
  const task = target && all.find(t => taskKey(t.id) === taskKey(target))
  if (!task) throw new Error("Unknown task ID")
  const { note, status, events, drift } = task
  const detail = rest.join(" ").trim()
  if (rest.length && !line(detail)) throw new Error("Invalid detail")
  if ((events.at(-1)?.day ?? "") > today || (task.created && task.created > today)) throw new Error("Future task history")
  if (drift !== (command === "reconcile")) throw new Error(drift ? "Reconcile status first" : "Already reconciled")
  const activity = [...task.activity]
  const result: Note = { ...note, data: { ...note.data, activity } }
  if (command === "plan") {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(detail)) throw new Error("Invalid plan slug")
    result.data.plan = detail
    if (visiblePlans) result.data.spec = `[[work/plans/${detail}/spec]]`
    return result
  }
  const next = transitions.get(command) ?? status
  if (command === "reopen" && task.completed && task.completed > today) throw new Error("Future completion date")
  if (command !== "reconcile" && (closed(status) !== (command === "reopen") || (next === status && !["schedule", "defer"].includes(command))))
    throw new Error(`Invalid transition from ${status}`)
  const schedule = command === "schedule" || (command === "defer" && detail.includes("-W"))
  if (schedule) {
    weekRange(detail)
    result.data.planned_week = detail
    activity.push(`${today} planned ${detail}`)
    if (command === "schedule") return result
  }
  result.data.status = next
  if (command === "start") result.data.started ??= today
  if (!closed(next)) {
    delete result.data.completed
    delete result.data.completedDate
  } else if (command === "cancel") result.data.completedDate = today
  else if (command === "done") result.data.completed = result.data.completedDate = today
  else if (task.completed && task.completed > today) throw new Error("Future completion date")
  else if (result.data.completedDate && result.data.completed && calendar(result.data.completed) !== task.completed)
    throw new Error("Conflicting completion dates")
  const marker = command === "reconcile" ? "reconciled" : command === "reopen" && !events.some(e => closed(e.action)) ? "reopened" : ""
  const suffix = schedule ? "" : [marker, detail].filter(Boolean).join(" ")
  activity.push(`${today} ${next}${suffix ? ` ${suffix}` : ""}`)
  return result
}
