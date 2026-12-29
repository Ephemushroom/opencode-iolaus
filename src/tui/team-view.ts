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

export type TeamMemberGroup = "attention" | "active" | "standby"

export interface TeamMemberRow {
  readonly member: Member
  readonly taskID?: string
  readonly taskTitle?: string
  readonly taskStatus?: "working" | "blocked" | "interrupted"
  readonly group: TeamMemberGroup
  readonly blockedCount: number
  readonly readyCount: number
  readonly doneCount: number
  readonly messageCount: number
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
  readonly memberCount: number
  readonly doneCount: number
  readonly activeCount: number
  readonly failedCount: number
  readonly members: TeamView["runs"][number]["members"]
}

export interface TeamConversationRow {
  readonly fromID: string
  readonly toID: string
  readonly from: string
  readonly to: string
  readonly text: string
  readonly at: number
  readonly age: string
}

export interface TeamThreadSummary {
  readonly aID: string
  readonly bID: string
  readonly a: string
  readonly b: string
  readonly bidirectional: boolean
  readonly count: number
  readonly lastAt: number
}

export const TEAM_CONVERSATION_LIMIT = 50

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

/** Strip terminal control bytes while preserving readable line breaks for long messages and reports. */
export function sanitizeMultilineText(value: string, maxLength?: number): string {
  const cleaned = value
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "  ")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, "")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
  if (maxLength !== undefined && cleaned.length > maxLength) {
    return `${cleaned.slice(0, Math.max(0, maxLength - 1))}…`
  }
  return cleaned
}

export function taskHasReport(task: Pick<Task, "report">): boolean {
  return Boolean(task.report && sanitizeMultilineText(task.report))
}

export function taskMatchesMember(task: Task, memberID: string): boolean {
  return task.owner === memberID || task.assignee === memberID
}

function taskPrimaryMember(task: Task): string | undefined {
  return task.status === "working" || task.status === "done"
    ? task.owner || task.assignee
    : task.assignee || task.owner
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

export function teamTaskCounts(team: TeamView | undefined, memberID?: string): TeamTaskCounts {
  if (!team) return { all: 0, open: 0, blocked: 0, done: 0, working: 0, ready: 0, attentionBlocked: 0 }
  const byID = new Map(team.tasks.map((task) => [task.id, task]))
  const tasks = memberID ? team.tasks.filter((task) => taskMatchesMember(task, memberID)) : team.tasks
  let working = 0, ready = 0, blocked = 0, done = 0, attentionBlocked = 0
  for (const task of tasks) {
    if (task.status === "done") done += 1
    else if (task.status === "working") working += 1
    else if (task.status === "ready") ready += 1
    else {
      blocked += 1
      const blocker = taskBlockerInfo(task, byID)
      if (blocker && blocker.kind !== "dependency") attentionBlocked += 1
    }
  }
  return { all: tasks.length, open: working + ready, blocked, done, working, ready, attentionBlocked }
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

export function teamTaskRows(team: TeamView | undefined, filter: TeamTaskFilter = "all", memberID?: string): TeamTaskRow[] {
  if (!team) return []
  const byID = new Map(team.tasks.map((task) => [task.id, task]))
  const scoped = memberID ? team.tasks.filter((task) => taskMatchesMember(task, memberID)) : team.tasks
  const rows: TeamTaskRow[] = scoped.map((task) => {
    const blocker = taskBlockerInfo(task, byID)
    const person = taskPrimaryMember(task)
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

const MEMBER_ATTENTION_STATES = new Set(["failed", "cancelled", "interrupted", "waiting_input", "waiting_approval", "paused"])
const MEMBER_ACTIVE_STATES = new Set(["running", "starting"])

export function teamMemberRows(team: TeamView | undefined): TeamMemberRow[] {
  if (!team) return []
  const byID = new Map(team.tasks.map((task) => [task.id, task]))
  const latestRun = team.runs.at(-1)
  const rows: TeamMemberRow[] = team.members.map((member) => {
    const activeTask = team.tasks.find((task) => task.status === "working" && task.owner === member.id)
    const blockedTasks = team.tasks.filter((task) => {
      if (task.status !== "blocked" || taskPrimaryMember(task) !== member.id) return false
      const blocker = taskBlockerInfo(task, byID)
      return Boolean(blocker && blocker.kind !== "dependency")
    }).sort((a, b) => Number(b.interrupted === true) - Number(a.interrupted === true))
    const readyCount = team.tasks.filter((task) => task.status === "ready" && taskPrimaryMember(task) === member.id).length
    const doneCount = team.tasks.filter((task) => task.status === "done" && taskPrimaryMember(task) === member.id).length
    const messageCount = team.messages.filter((message) => message.from === member.id || message.to === member.id).length
    const runState = latestRun?.members.find((entry) => entry.id === member.id)?.status
    const status = activeTask && runState === "running" ? "working" : runState ?? "idle"
    const primaryBlocked = blockedTasks[0]
    const task = activeTask ?? primaryBlocked
    const taskStatus: TeamMemberRow["taskStatus"] = activeTask ? "working"
      : primaryBlocked ? (primaryBlocked.interrupted === true ? "interrupted" : "blocked")
      : undefined
    const group: TeamMemberGroup = blockedTasks.length > 0 || MEMBER_ATTENTION_STATES.has(status)
      ? "attention"
      : activeTask || MEMBER_ACTIVE_STATES.has(status)
        ? "active"
        : "standby"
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
    return {
      member,
      ...(task ? { taskID: task.id, taskTitle: sanitizePlainText(task.title), taskStatus } : {}),
      group,
      blockedCount: blockedTasks.length,
      readyCount,
      doneCount,
      messageCount,
      status,
      glyph,
      tone,
    }
  })
  const rank = (row: TeamMemberRow) => row.group === "attention" ? 0 : row.group === "active" ? 1 : 2
  return rows.sort((left, right) => rank(left) - rank(right))
}

export function partitionTeamMembers(rows: readonly TeamMemberRow[]): {
  readonly active: TeamMemberRow[]
  readonly standby: TeamMemberRow[]
} {
  return {
    active: rows.filter((row) => row.group !== "standby"),
    standby: rows.filter((row) => row.group === "standby"),
  }
}

export function nextTeamMemberFocus(
  rows: readonly Pick<TeamMemberRow, "member">[],
  current: string | undefined,
): string | undefined {
  if (!rows.length) return undefined
  if (!current) return rows[0]!.member.id
  const index = rows.findIndex((row) => row.member.id === current)
  if (index < 0) return rows[0]!.member.id
  return index + 1 < rows.length ? rows[index + 1]!.member.id : undefined
}

/** Waves listed newest-first so the current run stays at the top and selected by default. */
export function teamRunRows(team: TeamView | undefined): TeamRunRow[] {
  if (!team) return []
  return team.runs.map((run, index) => {
    const doneCount = run.members.filter((member) => ["completed", "reused", "skipped"].includes(member.status)).length
    const failedCount = run.members.filter((member) => ["failed", "cancelled", "interrupted"].includes(member.status)).length
    const activeCount = run.members.filter((member) => ["running", "starting", "waiting_input", "waiting_approval", "paused"].includes(member.status)).length
    const glyph = run.status === "completed" ? "✓"
      : run.status === "running" || run.status === "starting" ? "▶"
      : run.status === "paused" || run.status === "stop_pending" ? "⏸"
      : run.status === "failed" || run.status === "interrupted" || run.status === "stop_failed" || run.status === "stop_unconfirmed" ? "✗"
      : run.status === "cancelled" ? "×"
      : "·"
    const tone: TeamRunRow["tone"] = run.status === "completed" ? "success"
      : run.status === "running" || run.status === "starting" || run.status === "stop_pending" ? "warning"
      : run.status === "paused" ? "info"
      : run.status === "failed" || run.status === "interrupted" || run.status === "cancelled" || run.status === "stop_failed" || run.status === "stop_unconfirmed" ? "error"
      : "muted"
    const parts = [`${doneCount}/${run.members.length} members`]
    if (activeCount > 0 && (run.status === "running" || run.status === "starting" || run.status === "paused")) {
      parts.push(`${activeCount} live`)
    }
    if (failedCount > 0) parts.push(`${failedCount} fail`)
    return {
      runID: run.runID,
      shortID: run.runID.slice(-8),
      wave: index + 1,
      status: run.status,
      glyph,
      tone,
      summary: parts.join(" · "),
      memberCount: run.members.length,
      doneCount,
      activeCount,
      failedCount,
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

/** Filter messages by raw member ID before slicing so quiet members retain older threads. */
export function teamConversationRows(
  team: TeamView | undefined,
  now: number,
  options?: { readonly memberID?: string; readonly limit?: number },
): {
  readonly rows: TeamConversationRow[]
  readonly total: number
  readonly matched: number
  readonly hidden: number
} {
  if (!team || !team.messages.length) return { rows: [], total: 0, matched: 0, hidden: 0 }
  const limit = Math.max(1, options?.limit ?? TEAM_CONVERSATION_LIMIT)
  const memberID = options?.memberID
  const filtered = memberID
    ? team.messages.filter((message) => message.from === memberID || message.to === memberID)
    : team.messages
  const slice = filtered.slice(-limit).reverse()
  const rows: TeamConversationRow[] = slice.map((message: TeamMessage) => ({
    fromID: message.from,
    toID: message.to,
    from: sanitizePlainText(message.from, 32),
    to: sanitizePlainText(message.to, 32),
    text: sanitizeMultilineText(message.text),
    at: message.at,
    age: formatMessageAge(message.at, now),
  }))
  return {
    rows,
    total: team.messages.length,
    matched: filtered.length,
    hidden: Math.max(0, filtered.length - rows.length),
  }
}

/** Compact summary of who is communicating with whom, sorted by most recent message. */
export function teamThreadSummaries(messages: readonly TeamMessage[], limit = 6): {
  readonly items: TeamThreadSummary[]
  readonly hidden: number
} {
  if (!messages.length) return { items: [], hidden: 0 }
  const pairs = new Map<string, { aID: string; bID: string; a: string; b: string; forward: number; backward: number; lastAt: number }>()
  for (const message of messages) {
    const [firstID, secondID] = message.from <= message.to ? [message.from, message.to] : [message.to, message.from]
    const key = `${firstID}\u0000${secondID}`
    let entry = pairs.get(key)
    if (!entry) {
      entry = {
        aID: message.from,
        bID: message.to,
        a: sanitizePlainText(message.from, 24),
        b: sanitizePlainText(message.to, 24),
        forward: 0,
        backward: 0,
        lastAt: message.at,
      }
      pairs.set(key, entry)
    }
    if (message.from === entry.aID && message.to === entry.bID) entry.forward += 1
    else entry.backward += 1
    if (message.at > entry.lastAt) entry.lastAt = message.at
  }
  const all = [...pairs.values()]
    .sort((left, right) => right.lastAt - left.lastAt || (right.forward + right.backward) - (left.forward + left.backward))
    .map((entry): TeamThreadSummary => {
      const bidirectional = entry.forward > 0 && entry.backward > 0
      const count = entry.forward + entry.backward
      return { aID: entry.aID, bID: entry.bID, a: entry.a, b: entry.b, bidirectional, count, lastAt: entry.lastAt }
    })
  const cap = Math.max(1, limit)
  return { items: all.slice(0, cap), hidden: Math.max(0, all.length - cap) }
}

export function teamGoalSummary(goal: string, maxLength = 240): string {
  return sanitizePlainText(goal, maxLength)
}
