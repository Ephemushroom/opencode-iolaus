import { describe, expect, test } from "bun:test"
import type { TeamResponse } from "../src/dag/rpc"
import type { TeamView } from "../src/team/types"
import { createTeamQuery, matchesDagEvent, type TeamState } from "../src/tui/data"
import {
  formatMessageAge,
  nextTeamMemberFocus,
  partitionTeamMembers,
  teamConversationRows,
  teamThreadSummaries,
  nextTeamTaskFilter,
  sanitizePlainText,
  taskBlockerInfo,
  teamGoalSummary,
  teamMemberRows,
  teamProgressBadge,
  teamRunRows,
  teamRunSelection,
  teamStatusDisplay,
  teamTaskCounts,
  teamTaskRows,
} from "../src/tui/team-view"

const a = { sessionID: "ses-a", directory: "/repo-a" }
const b = { sessionID: "ses-b", directory: "/repo-b" }

function sampleTeam(overrides: Partial<TeamView> = {}): TeamView {
  return {
    id: "team-1234abcd",
    goal: "Ship team coordination dashboard",
    status: "active",
    members: [
      { id: "alpha", agent: "quick" },
      { id: "beta", agent: "deep-low" },
    ],
    tasks: [
      { id: "done-task", title: "Done step", status: "done", assignee: "alpha", report: "verified" },
      { id: "work-task", title: "Working step", status: "working", assignee: "alpha", owner: "alpha", runID: "run-2", attempt: 1 },
      { id: "ready-task", title: "Ready step", status: "ready", assignee: "beta" },
      { id: "dep-task", title: "Waiting step", status: "blocked", dependsOn: ["done-task", "work-task"] },
      { id: "manual-task", title: "Manual block", status: "blocked", assignee: "beta", report: "missing API key" },
      { id: "int-task", title: "Interrupted claim", status: "blocked", owner: "beta", interrupted: true, report: "Claim interrupted. Inspect the previous execution and any partial changes before reopening." },
    ],
    messages: [
      { from: "lead", to: "alpha", text: "Start work", at: 1000 },
      { from: "alpha", to: "beta", text: "Line1\n\u001b[31mLine2", at: 61_000 },
    ],
    runs: [
      {
        runID: "run-wave-0001",
        status: "completed",
        members: [{ id: "alpha", status: "completed" }, { id: "beta", status: "failed" }],
      },
      {
        runID: "run-wave-0002",
        status: "running",
        members: [{ id: "alpha", status: "running" }, { id: "beta", status: "pending" }],
      },
    ],
    ...overrides,
  }
}

describe("createTeamQuery", () => {
  test("routes explicitly by sessionID and directory and handles empty responses", async () => {
    const calls: unknown[] = []
    const states: TeamState[] = []
    const query = createTeamQuery(async (input, options) => {
      calls.push({ input, options })
      return input.sessionID === a.sessionID ? { team: sampleTeam() } : {}
    }, (state) => states.push(state))

    await query.refresh(a)
    await query.refresh(b)
    expect(calls).toEqual([
      { input: { sessionID: a.sessionID }, options: { location: { directory: a.directory } } },
      { input: { sessionID: b.sessionID }, options: { location: { directory: b.directory } } },
    ])
    expect(states.map((s) => s.status)).toEqual(["loading", "ready", "loading", "ready"])
    expect(states[1].team?.id).toBe("team-1234abcd")
    expect(states[3].team).toBeUndefined()
  })

  test("discards stale replies, stale errors, and updates after dispose", async () => {
    const first = Promise.withResolvers<TeamResponse>()
    const second = Promise.withResolvers<TeamResponse>()
    const states: TeamState[] = []
    let count = 0
    const query = createTeamQuery(() => ++count === 1 ? first.promise : second.promise, (state) => states.push(state))

    const p1 = query.refresh(a)
    const p2 = query.refresh(a)
    second.resolve({ team: sampleTeam({ id: "latest" }) })
    await p2
    first.reject(new Error("stale failure"))
    await p1
    expect(states.at(-1)).toEqual({ status: "ready", team: sampleTeam({ id: "latest" }), refreshing: false })

    const pending = Promise.withResolvers<TeamResponse>()
    const disposed = createTeamQuery(() => pending.promise, (state) => states.push(state))
    const p3 = disposed.refresh(b)
    const before = states.length
    disposed.dispose()
    pending.resolve({ team: sampleTeam({ id: "disposed" }) })
    await p3
    expect(states).toHaveLength(before)
  })

  test("clears previous team when session or directory switches and retains state on same-target refresh failure", async () => {
    const states: TeamState[] = []
    let fail = false
    const query = createTeamQuery(async (input, options) => {
      if (fail) throw new Error("rpc offline")
      return options.location.directory === a.directory ? { team: sampleTeam({ id: input.sessionID }) } : {}
    }, (state) => states.push(state))

    await query.refresh(a)
    expect(states.at(-1)?.team?.id).toBe(a.sessionID)

    fail = true
    await query.refresh(a)
    expect(states.at(-1)).toEqual({ status: "ready", team: sampleTeam({ id: a.sessionID }), refreshing: false, error: "rpc offline" })

    await query.refresh({ sessionID: a.sessionID, directory: b.directory })
    expect(states.at(-1)).toEqual({ status: "error", refreshing: false, error: "rpc offline" })
  })

  test("matchesDagEvent filters teamChanged payloads by both sessionID and directory", () => {
    const event = { type: "rpc.iolaus-dag.teamChanged", data: { sessionID: a.sessionID }, location: { directory: a.directory } }
    expect(matchesDagEvent(a, event)).toBe(true)
    expect(matchesDagEvent(b, event)).toBe(false)
    expect(matchesDagEvent(a, { ...event, location: { directory: b.directory } })).toBe(false)
    expect(matchesDagEvent(a, { ...event, data: { sessionID: "other" } })).toBe(false)
  })
})

describe("team-view helpers", () => {
  test("distinguishes manual, interrupted, and dependency blockers and counts attention separately", () => {
    const team = sampleTeam()
    const byID = new Map(team.tasks.map((task) => [task.id, task]))
    expect(taskBlockerInfo(byID.get("manual-task")!, byID)).toEqual({
      kind: "manual", label: "missing API key", detail: "missing API key", deps: [],
    })
    expect(taskBlockerInfo(byID.get("int-task")!, byID)?.kind).toBe("interrupted")
    expect(taskBlockerInfo(byID.get("dep-task")!, byID)).toEqual({
      kind: "dependency", label: "waiting on work-task", detail: "waiting on work-task", deps: ["work-task"],
    })
    expect(taskBlockerInfo(byID.get("done-task")!, byID)).toBeUndefined()

    expect(teamTaskCounts(team)).toEqual({
      all: 6, open: 2, blocked: 3, done: 1, working: 1, ready: 1, attentionBlocked: 2,
    })
    expect(teamProgressBadge(team)).toEqual({ text: "1/6", icon: "✗", tone: "error" })
    expect(teamProgressBadge(sampleTeam({
      tasks: [{ id: "t1", title: "Done", status: "done" }, { id: "t2", title: "Run", status: "working" }],
    }))).toEqual({ text: "1/2", icon: "▶", tone: "warning" })
    expect(teamProgressBadge(sampleTeam({
      status: "completed",
      tasks: [{ id: "t1", title: "Done", status: "done" }],
    }))).toEqual({ text: "1/1", tone: "neutral" })
  })

  test("orders and filters tasks cleanly and cycles filters", () => {
    const team = sampleTeam()
    expect(nextTeamTaskFilter("all")).toBe("blocked")
    expect(nextTeamTaskFilter("blocked")).toBe("open")
    expect(nextTeamTaskFilter("open")).toBe("done")
    expect(nextTeamTaskFilter("done")).toBe("all")

    expect(teamTaskRows(team, "all").map((r) => r.task.id)).toEqual([
      "manual-task", "int-task", "work-task", "ready-task", "dep-task", "done-task",
    ])
    expect(teamTaskRows(team, "blocked").map((r) => r.task.id)).toEqual(["manual-task", "int-task", "dep-task"])
    expect(teamTaskRows(team, "open").map((r) => r.task.id)).toEqual(["work-task", "ready-task"])
    expect(teamTaskRows(team, "done").map((r) => r.task.id)).toEqual(["done-task"])
  })

  test("detects interruption from explicit flag only and shows new assignee on reassigned blocked tasks", () => {
    const team = sampleTeam({
      tasks: [
        { id: "done-1", title: "Finished", status: "done", owner: "alpha", assignee: "beta" },
        { id: "work-1", title: "Active", status: "working", owner: "alpha", assignee: "beta" },
        { id: "ready-1", title: "Ready", status: "ready", owner: "alpha", assignee: "beta" },
        { id: "reassigned-int", title: "Reassigned interrupted", status: "blocked", owner: "alpha", assignee: "beta", interrupted: true, report: "Worker stopped mid-wave", dependsOn: ["work-1"] },
        { id: "bare-int", title: "Interrupted without report", status: "blocked", owner: "beta", interrupted: true },
        { id: "prefix-manual", title: "Manual prefix report", status: "blocked", owner: "alpha", assignee: "beta", report: "Claim interrupted. Waiting for token" },
        { id: "owner-only", title: "Unreassigned block", status: "blocked", owner: "beta", report: "Needs review" },
      ],
    })
    const byID = new Map(team.tasks.map((task) => [task.id, task]))
    expect(taskBlockerInfo(byID.get("reassigned-int")!, byID)).toEqual({
      kind: "interrupted",
      label: "claim interrupted",
      detail: "Worker stopped mid-wave",
      deps: ["work-1"],
    })
    expect(taskBlockerInfo(byID.get("bare-int")!, byID)).toEqual({
      kind: "interrupted",
      label: "claim interrupted",
      detail: "claim interrupted",
      deps: [],
    })
    expect(taskBlockerInfo(byID.get("prefix-manual")!, byID)).toEqual({
      kind: "manual",
      label: "Claim interrupted. Waiting for token",
      detail: "Claim interrupted. Waiting for token",
      deps: [],
    })

    const rows = new Map(teamTaskRows(team, "all").map((row) => [row.task.id, row]))
    expect(rows.get("reassigned-int")).toMatchObject({ label: "interrupted", assigneeText: "@beta" })
    expect(rows.get("bare-int")).toMatchObject({ label: "interrupted", assigneeText: "@beta" })
    expect(rows.get("prefix-manual")).toMatchObject({ label: "blocked", assigneeText: "@beta" })
    expect(rows.get("owner-only")).toMatchObject({ label: "blocked", assigneeText: "@beta" })
    expect(rows.get("ready-1")).toMatchObject({ label: "ready", assigneeText: "@beta" })
    expect(rows.get("work-1")).toMatchObject({ label: "working", assigneeText: "@alpha" })
    expect(rows.get("done-1")).toMatchObject({ label: "done", assigneeText: "@alpha" })
  })

  test("focus follows attention order, scopes tasks and retains quiet members' earlier messages", () => {
    const team = sampleTeam()
    team.members.push({ id: "quiet", agent: "quick" })
    const rows = teamMemberRows(team)
    expect(partitionTeamMembers(rows).standby.map(row => row.member.id)).toEqual(["quiet"])
    expect(nextTeamMemberFocus(rows, undefined)).toBe("beta")
    expect(nextTeamMemberFocus(rows, "quiet")).toBeUndefined()
    expect(teamTaskCounts(team, "beta")).toMatchObject({ all: 3, ready: 1, attentionBlocked: 2 })
    expect(teamTaskRows(team, "open", "alpha").map(row => row.task.id)).toEqual(["work-task"])
    team.messages.push({ from: "beta", to: "alpha", text: "confirmed", at: 62_000 })
    const threads = teamThreadSummaries(team.messages)
    expect(threads.items[0]).toMatchObject({ aID: "alpha", bID: "beta", count: 2, bidirectional: true })
    expect(teamConversationRows(team, 70_000, { memberID: "lead", limit: 1 }).rows[0].text).toBe("Start work")
    expect(teamConversationRows(team, 70_000, { memberID: "beta" }).rows[1].text).toBe("Line1\nLine2")
  })

  test("projects members, newest-first runs, run selection, and bounded sanitized mailbox", () => {
    const team = sampleTeam({
      messages: Array.from({ length: 15 }, (_, i) => ({
        from: "alpha",
        to: "beta",
        text: `msg ${i}\n\u001b[31m!`,
        at: i * 1000,
      })),
    })
    expect(teamMemberRows(team)).toMatchObject([
      { member: { id: "beta", agent: "deep-low" }, group: "attention", blockedCount: 2, taskStatus: "interrupted", status: "pending", glyph: "·", tone: "muted" },
      { member: { id: "alpha", agent: "quick" }, group: "active", taskID: "work-task", status: "working", glyph: "▶", tone: "warning", doneCount: 1, messageCount: 15 },
    ])
    expect(teamRunRows(team)).toMatchObject([
      {
        runID: "run-wave-0002",
        shortID: "ave-0002",
        wave: 2,
        status: "running",
        glyph: "▶", tone: "warning",
        summary: "0/2 members · 1 live",
        members: [{ id: "alpha", status: "running" }, { id: "beta", status: "pending" }],
      },
      {
        runID: "run-wave-0001",
        shortID: "ave-0001",
        wave: 1,
        status: "completed",
        glyph: "✓", tone: "success",
        summary: "1/2 members · 1 fail",
        members: [{ id: "alpha", status: "completed" }, { id: "beta", status: "failed" }],
      },
    ])
    expect(teamRunSelection(teamRunRows(team), undefined)).toBe("run-wave-0002")
    expect(teamRunSelection(teamRunRows(team), "run-wave-0001")).toBe("run-wave-0001")
    expect(teamRunSelection(teamRunRows(team), "missing")).toBe("run-wave-0002")

    const mailbox = teamConversationRows(team, 120_000, { limit: 12 })
    expect(mailbox.total).toBe(15)
    expect(mailbox.hidden).toBe(3)
    expect(mailbox.rows[0].from).toBe("alpha")
    expect(mailbox.rows[0].text).not.toContain("\u001b")
    expect(mailbox.rows[0].text).toBe("msg 14\n!")
    expect(formatMessageAge(119_000, 120_000)).toBe("1s")
    expect(formatMessageAge(10_000, 120_000)).toBe("1m")
    expect(formatMessageAge(0, 120_000)).toBe("2m")
    expect(formatMessageAge(5000, 1000)).toBe("now")
    expect(formatMessageAge(0, 3_600_000)).toBe("1h")
    expect(formatMessageAge(0, 86_400_000)).toBe("1d")
    expect(sanitizePlainText("  a\u0007\n\tb  ", 5)).toBe("a b")
    expect(teamGoalSummary("a\n\tb\u001b[0m")).toBe("a b")
    expect(teamStatusDisplay("active")).toEqual({ glyph: "▶", label: "active", tone: "warning" })
    expect(teamStatusDisplay("completed")).toEqual({ glyph: "✓", label: "completed", tone: "success" })
    expect(teamStatusDisplay("cancelled")).toBeDefined()
  })
})
