import type { Member, Task, TeamMessage, TeamView } from "../team/types"
import type { CapsuleTone } from "./view"

export type TeamTaskFilter = "all" | "open" | "blocked" | "done"
export type TeamBlockerKind = "interrupted" | "manual" | "dependency"

export interface TeamTaskBlocker {
  readonly kind: TeamBlockerKind
  readonly label: string
  readonly detail: string
  readonly deps: readonly string[]
}

export interface TeamTaskRow {
  readonly task: Task
  readonly blocker?: TeamTaskBlocker
  readonly glyph: string
  readonly label: string
  readonly tone: "success" | "warning" | "info" | "error" | "muted"
  readonly assigneeText: string
}

export interface TeamTaskCounts {
  readonly all: number
  readonly open: number
  readonly blocked: number
  readonly done: number
  readonly working: number
  readonly ready: number
  readonly attentionBlocked: number
}

export interface TeamMemberRow {
  readonly member: Member
  readonly taskID?: string
  readonly status: string
  readonly glyph: string
  readonly tone: "success" | "warning" | "info" | "error" | "muted"
}

export interface TeamRunRow {
  readonly runID: string
  readonly shortID: string
  readonly wave: number
  readonly status: string
  readonly glyph: string
  readonly tone: "success" | "warning" | "info" | "error" | "muted"
  readonly summary: string
  readonly members: TeamView["runs"][number]["members"]
}

export interface TeamMailboxRow {
  readonly from: string
  readonly to: string
  readonly text: string
  readonly at: number
  readonly age: string
}

export const TEAM_MAILBOX_LIMIT = 12

/** Collapse whitespace and strip terminal control bytes from untrusted board strings. */
export function sanitizePlainText(value: string, maxLength?: number): string {
  const cleaned = value
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
  if (maxLength !== undefined && cleaned.length > maxLength) {
    return `${cleaned.slice(0, Math.max(0, maxLength - 1))}…`
  }
  return cleaned
}

export function nextTeamTaskFilter(filter: TeamTaskFilter): TeamTaskFilter {
  if (filter === "all") return "blocked"
  if (filter === "blocked") return "open"
  if (filter === "open") return "done"
  return "all"
}

export function taskBlockerInfo(task: Task, taskByID: ReadonlyMap<string, Task>): TeamTaskBlocker | undefined {
  if (task.status !== "blocked") return undefined
  const deps = (task.dependsOn ?? []).filter((dep) => taskByID.get(dep)?.status !== "done")
  const report = task.report ? sanitizePlainText(task.report) : ""
  if (task.interrupted === true) {
    return {
      kind: "interrupted",
      label: "claim interrupted",
      detail: report ? sanitizePlainText(report, 180) : "claim interrupted",
      deps,
    }
  }
  if (report) {
    return {
      kind: "manual",
      label: sanitizePlainText(report, 72),
      detail: sanitizePlainText(report, 180),
      deps,
    }
  }
  if (deps.length > 0) {
    const joined = deps.join(", ")
    return {
      kind: "dependency",
      label: `waiting on ${joined}`,
      detail: `waiting on ${joined}`,
      deps,
    }
  }
  return { kind: "manual", label: "blocked", detail: "blocked", deps: [] }
}

export function teamTaskCounts(team: TeamView | undefined): TeamTaskCounts {
  if (!team) return { all: 0, open: 0, blocked: 0, done: 0, working: 0, ready: 0, attentionBlocked: 0 }
  const byID = new Map(team.tasks.map((task) => [task.id, task]))
  let working = 0, ready = 0, blocked = 0, done = 0, attentionBlocked = 0
  for (const task of team.tasks) {
    if (task.status === "done") done += 1
    else if (task.status === "working") working += 1
    else if (task.status === "ready") ready += 1
    else {
      blocked += 1
      const blocker = taskBlockerInfo(task, byID)
      if (blocker && blocker.kind !== "dependency") attentionBlocked += 1
    }
  }
  return { all: team.tasks.length, open: working + ready, blocked, done, working, ready, attentionBlocked }
}

export function teamProgressBadge(team: TeamView): { readonly text: string; readonly icon?: string; readonly tone: CapsuleTone } {
  const counts = teamTaskCounts(team)
  const text = `${counts.done}/${counts.all}`
  if (team.status === "cancelled" || counts.attentionBlocked > 0) return { text, icon: "✗", tone: "error" }
  if (team.status === "active") {
    if (team.runs.some((run) => run.status === "running")) return { text, icon: "▶", tone: "warning" }
    if (team.runs.some((run) => run.status === "paused")) return { text, icon: "⏸", tone: "info" }
    return { text, icon: "▶", tone: "info" }
  }
  return { text, tone: "neutral" }
}

export function teamStatusDisplay(status: TeamView["status"]): { readonly glyph: string; readonly label: string; readonly tone: "success" | "warning" | "error" } {
  if (status === "completed") return { glyph: "✓", label: "completed", tone: "success" }
  if (status === "cancelled") return { glyph: "×", label: "cancelled", tone: "error" }
  return { glyph: "▶", label: "active", tone: "warning" }
}

export function teamTaskRows(team: TeamView | undefined, filter: TeamTaskFilter = "all"): TeamTaskRow[] {
  if (!team) return []
  const byID = new Map(team.tasks.map((task) => [task.id, task]))
  const rows: TeamTaskRow[] = team.tasks.map((task) => {
    const blocker = taskBlockerInfo(task, byID)
    const person = task.status === "working" || task.status === "done"
      ? task.owner || task.assignee
      : task.assignee || task.owner
    const assigneeText = person ? `@${person}` : "unassigned"
    if (task.status === "done") {
      return { task, glyph: "✓", label: "done", tone: "success", assigneeText }
    }
    if (task.status === "working") {
      return { task, glyph: "▶", label: "working", tone: "warning", assigneeText }
    }
    if (task.status === "ready") {
      return { task, glyph: "○", label: "ready", tone: "info", assigneeText }
    }
    if (blocker?.kind === "dependency") {
      return { task, blocker, glyph: "·", label: "waiting", tone: "muted", assigneeText }
    }
    return {
      task, blocker, glyph: "!",
      label: blocker?.kind === "interrupted" ? "interrupted" : "blocked",
      tone: "error", assigneeText,
    }
  })
  const rank = (row: TeamTaskRow) => {
    if (row.task.status === "blocked" && row.blocker?.kind !== "dependency") return 0
    if (row.task.status === "working") return 1
    if (row.task.status === "ready") return 2
    if (row.task.status === "blocked") return 3
    return 4
  }
  const filtered = rows.filter((row) => {
    if (filter === "blocked") return row.task.status === "blocked"
    if (filter === "open") return row.task.status === "working" || row.task.status === "ready"
    if (filter === "done") return row.task.status === "done"
    return true
  })
  return filtered.sort((left, right) => rank(left) - rank(right))
}

export function teamMemberRows(team: TeamView | undefined): TeamMemberRow[] {
  if (!team) return []
  const latestRun = team.runs.at(-1)
  return team.members.map((member) => {
    const activeTask = team.tasks.find((task) => task.status === "working" && task.owner === member.id)
    const runState = latestRun?.members.find((entry) => entry.id === member.id)?.status
    const status = activeTask && runState === "running" ? "working" : runState ?? "idle"
    const glyph = status === "completed" ? "✓"
      : status === "running" || status === "starting" || status === "working" ? "▶"
      : status === "waiting_input" ? "?"
      : status === "waiting_approval" || status === "paused" ? "⏸"
      : status === "failed" || status === "cancelled" || status === "interrupted" ? "✗"
      : "·"
    const tone: TeamMemberRow["tone"] = status === "completed" ? "success"
      : status === "running" || status === "starting" || status === "working" ? "warning"
      : status === "waiting_input" ? "info"
      : status === "waiting_approval" || status === "paused" ? "info"
      : status === "failed" || status === "cancelled" || status === "interrupted" ? "error"
      : "muted"
    return { member, ...(activeTask ? { taskID: activeTask.id } : {}), status, glyph, tone }
  })
}

/** Waves listed newest-first so the current run stays at the top and selected by default. */
export function teamRunRows(team: TeamView | undefined): TeamRunRow[] {
  if (!team) return []
  return team.runs.map((run, index) => {
    const done = run.members.filter((member) => ["completed", "reused", "skipped"].includes(member.status)).length
    const failed = run.members.filter((member) => ["failed", "cancelled", "interrupted"].includes(member.status)).length
    const glyph = run.status === "completed" ? "✓"
      : run.status === "running" || run.status === "starting" ? "▶"
      : run.status === "paused" ? "⏸"
      : run.status === "failed" || run.status === "interrupted" ? "✗"
      : run.status === "cancelled" ? "×"
      : "·"
    const tone: TeamRunRow["tone"] = run.status === "completed" ? "success"
      : run.status === "running" || run.status === "starting" ? "warning"
      : run.status === "paused" ? "info"
      : run.status === "failed" || run.status === "interrupted" || run.status === "cancelled" ? "error"
      : "muted"
    const summary = failed > 0 ? `${done}/${run.members.length} · ${failed} fail` : `${done}/${run.members.length}`
    return {
      runID: run.runID,
      shortID: run.runID.slice(-8),
      wave: index + 1,
      status: run.status,
      glyph,
      tone,
      summary,
      members: run.members,
    }
  }).reverse()
}

export function teamRunSelection(rows: readonly Pick<TeamRunRow, "runID">[], selectedRunID: string | undefined): string | undefined {
  if (selectedRunID && rows.some((row) => row.runID === selectedRunID)) return selectedRunID
  return rows[0]?.runID
}

export function formatMessageAge(at: number, now: number): string {
  const seconds = (now - at) / 1000
  if (!Number.isFinite(seconds) || seconds < 0) return "now"
  if (seconds < 60) return `${Math.floor(seconds)}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`
  return `${Math.floor(seconds / 86400)}d`
}

/** Newest-first bounded slice of mailbox messages. */
export function teamMailboxRows(team: TeamView | undefined, now: number, limit = TEAM_MAILBOX_LIMIT): {
  readonly rows: TeamMailboxRow[]
  readonly total: number
  readonly hidden: number
} {
  if (!team || !team.messages.length) return { rows: [], total: 0, hidden: 0 }
  const slice = team.messages.slice(-Math.max(1, limit)).reverse()
  const rows: TeamMailboxRow[] = slice.map((message: TeamMessage) => ({
    from: sanitizePlainText(message.from, 24),
    to: sanitizePlainText(message.to, 24),
    text: sanitizePlainText(message.text, 220),
    at: message.at,
    age: formatMessageAge(message.at, now),
  }))
  return { rows, total: team.messages.length, hidden: Math.max(0, team.messages.length - rows.length) }
}

export function teamGoalSummary(goal: string, maxLength = 240): string {
  return sanitizePlainText(goal, maxLength)
}
