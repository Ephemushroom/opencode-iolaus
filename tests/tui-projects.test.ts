import { expect, test } from "bun:test"
import type { ProjectItem, ProjectView } from "../src/projects/schema"
import { createProjectsQuery, type ProjectsState } from "../src/tui/data"
import { measureCellWidth, truncateCellWidth } from "../src/tui/measure"
import { formatProjectTarget, orderProjects, projectActionAvailability, projectDelivery, projectHomeLabel, projectNotePreview, projectRowJoinAction, projectSelection, projectSummaryRows, sidebarProjectSummary } from "../src/tui/projects-view"

const row = (id: string): ProjectItem => ({ id, title: id, sessions: 1, flows: 0, branch: `feat/${id}`, closed: false,
  targets: [], blockers: [], plans: [], tasks: [], revision: "r1", verification: "unknown" })
const view: ProjectView = { items: [row("cf"), row("studio"), row("gateway")], focus: "cf", joined: "studio", writable: true }

test("Projects: combine matching IDs only, retaining the distinction between inferred and joined", () => {
  const studio = { id: "studio", title: "Studio" }, other = { ...studio, id: "gateway" }
  const base = { total: 2, open: 2, focus: studio }
  expect(projectSummaryRows(base)).toEqual([{ ...studio, kinds: ["focus"] }])
  expect(projectSummaryRows({ ...base, joined: studio })).toEqual([{ ...studio, kinds: ["joined", "focus"] }])
  expect(projectSummaryRows({ ...base, inferred: studio })).toEqual([{ ...studio, kinds: ["inferred", "focus"] }])
  expect(projectSummaryRows({ ...base, joined: other })).toEqual([{ ...other, kinds: ["joined"] }, { ...studio, kinds: ["focus"] }])
})

test("Projects: sidebar shortens CJK, combining sequences and emoji by terminal cells", () => {
  for (const name of ["图片", "e\u0301", "👩‍💻"]) {
    expect(truncateCellWidth(name, measureCellWidth(name))).toBe(name)
    expect(truncateCellWidth(`${name}视频`, measureCellWidth(name) + 1)).toBe(`${name}…`)
  }
  expect(truncateCellWidth("工作区", 1)).toBe("…")
  expect(truncateCellWidth("工作区", 0)).toBe("")
})

test("Projects: preview hides duplicate H1, resolves vault labels and respects literal code", () => {
  const preview = projectNotePreview("# 项目\n\n**进展** [[work/tasks/T-005|双仓差异]] `[[raw]]`\n```md\n[[example]]\n```\n\u001b[31m完成\u001b[0m", "项目")
  expect(preview.content).toBe("**进展** `T-005 · 双仓差异` `[[raw]]`\n```md\n[[example]]\n```\n完成")
  expect(projectNotePreview("# Other title\n" + "row\n".repeat(90), "项目")).toMatchObject({ truncated: 11, content: expect.stringContaining("# Other title") })
})

test("Projects: suppress only the exact local change warning shown by a live target", () => {
  const target = { reference: "api", branch: "feat/studio", head: "abcdef123", directory: "/code/" + "a".repeat(125), dirty: 140, stale: false }
  const item = { ...row("studio"), targets: [target], blockers: ["api: 140 local changes", "api: active plan claim", "Incomplete target coverage"] }
  const result = projectDelivery(item, true)
  expect(result.sharedBranch).toBe(true)
  expect(result.targets[0]).toMatchObject({ statusText: "140 local changes", directory: target.directory, statusTone: "warning" })
  expect(result.blockers).toEqual(item.blockers.slice(1))
  expect(projectDelivery(item, false).blockers).toEqual(item.blockers)
  expect(projectDelivery({ ...item, targets: [{ ...target, stale: true }] }, true).blockers).toEqual(item.blockers)
  expect(projectDelivery({ ...item, targets: [target, { ...target, branch: "fix/other" }] }, true).sharedBranch).toBe(false)
})

test("Projects: keyboard selection follows ID through reordering and separates focus from membership", () => {
  expect(sidebarProjectSummary({items:[], writable:true})).toBeUndefined()
  expect(sidebarProjectSummary(view)).toMatchObject({joined: {id:"studio"}, focus:{id:"cf"}})
  expect(orderProjects(view).map(p=>p.id)).toEqual(["studio", "cf", "gateway"])
  expect(projectSelection(orderProjects(view), view, undefined)).toBe("studio")
  expect(projectSelection(orderProjects(view), view, "gateway")).toBe("gateway")
  expect(projectActionAvailability({...view,writable:false}, row("cf")).canJoin).toBe(false)
  expect(projectActionAvailability({...view,linked:"studio"}, row("cf")).canJoin).toBe(false)
  expect(formatProjectTarget({reference:"cf",branch:"feat/cf",directory:"/test",stale:false,head:"abcdef"},true).statusText).toBe("unknown")
})

test("Projects: old detail responses and changed session targets cannot operate on a new selection", async () => {
  const a = {sessionID:"a",directory:"/workspace"}, b = {...a,sessionID:"b"}
  let state!: ProjectsState
  const pending = Promise.withResolvers<ProjectView>()
  const query = createProjectsQuery(async input=>input.action==="status" ? pending.promise : view, next=>{state=next})
  await query.refresh(a)
  const detail = query.loadDetail(a,"cf")
  await query.refresh(b)
  pending.resolve({...view,joined:"cf"})
  await detail
  expect(state.view?.joined).toBe("studio")
  expect((await query.mutate(a,{action:"leave"})).ok).toBe(false)
  query.dispose()
  expect((await query.mutate(b,{action:"leave"})).ok).toBe(false)
})

test("Projects: remoteHome short label, row join/switch eligibility, linked constraints and busy states", () => {
  const closed: ProjectItem = { ...row("old"), closed: true }
  const remoteView: ProjectView = { items: [row("cf"), row("studio"), row("gateway"), closed], remoteHome: "/repos/alpha-home/", writable: true }

  expect(projectHomeLabel(undefined)).toBeUndefined()
  expect(projectHomeLabel("   ")).toBeUndefined()
  expect(projectHomeLabel("/")).toBeUndefined()
  expect(projectHomeLabel("/repos/alpha-home///")).toBe("alpha-home")
  expect(projectHomeLabel("/tmp/\u001b[31mteam home")).toBe("team home")

  // Non-bound remoteHome worktree: any open item can join/switch, Home management stays blocked.
  for (const candidate of [remoteView.items[0], remoteView.items[1], remoteView.items[2]]) {
    const actions = projectActionAvailability(remoteView, candidate)
    expect(actions).toMatchObject({
      writable: true,
      nonHome: true,
      canJoin: true,
      joinLabel: "join",
      canCreate: false,
      canFocus: false,
      canUnfocus: false,
      canClose: false,
      canReopen: false,
      reason: "Manage from owning Home",
    })
  }
  expect(projectActionAvailability(remoteView, closed).canJoin).toBe(false)
  expect(projectActionAvailability({ ...remoteView, joined: "studio" }, row("studio")).canJoin).toBe(false)
  expect(projectActionAvailability({ ...remoteView, joined: "studio" }, row("studio")).canLeave).toBe(true)
  expect(projectActionAvailability({ ...remoteView, joined: "studio" }, row("cf"))).toMatchObject({ canJoin: true, joinLabel: "switch" })

  // Linked remoteHome worktree restricts joining to the linked ID only.
  const linkedRemote: ProjectView = { ...remoteView, linked: "studio", joined: "cf" }
  expect(projectActionAvailability(linkedRemote, row("studio"))).toMatchObject({ canJoin: true, joinLabel: "switch", nonHome: true, canCreate: false })
  expect(projectActionAvailability(linkedRemote, row("gateway")).canJoin).toBe(false)
  expect(projectActionAvailability(linkedRemote, row("cf")).canJoin).toBe(false)

  // Read-only and busy suppress actions; blank remoteHome does not downgrade a local Home.
  expect(projectActionAvailability({ ...remoteView, writable: false }, row("cf"))).toMatchObject({ canJoin: false, canLeave: false, reason: "Read-only session" })
  expect(projectActionAvailability({ ...remoteView, remoteHome: "   " }, row("cf"))).toMatchObject({ nonHome: false, canCreate: true, canJoin: true })

  // Row Join / Switch / busy rendering states.
  expect(projectRowJoinAction(remoteView, row("cf"))).toEqual({ label: "Join", enabled: true, busy: false })
  expect(projectRowJoinAction(remoteView, closed)).toBeUndefined()
  expect(projectRowJoinAction({ ...remoteView, writable: false }, row("cf"))).toBeUndefined()
  expect(projectRowJoinAction({ ...remoteView, joined: "studio" }, row("studio"))).toBeUndefined()
  expect(projectRowJoinAction({ ...remoteView, joined: "studio" }, row("cf"))).toEqual({ label: "Switch", enabled: true, busy: false })
  expect(projectRowJoinAction(linkedRemote, row("studio"))).toEqual({ label: "Switch", enabled: true, busy: false })
  expect(projectRowJoinAction(linkedRemote, row("gateway"))).toBeUndefined()
  expect(projectRowJoinAction({ ...remoteView, joined: "studio" }, row("cf"), "join", "cf")).toEqual({ label: "Switching…", enabled: false, busy: true })
  expect(projectRowJoinAction({ ...remoteView, joined: "studio" }, row("gateway"), "join", "cf")).toEqual({ label: "Switch", enabled: false, busy: false })
  expect(projectRowJoinAction(remoteView, row("cf"), "join", "cf")).toEqual({ label: "Joining…", enabled: false, busy: true })
  expect(projectRowJoinAction(remoteView, row("gateway"), "leave")).toEqual({ label: "Join", enabled: false, busy: false })
})
