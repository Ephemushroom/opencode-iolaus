import { expect, test } from "bun:test"
import type { ProjectItem, ProjectView } from "../src/projects/schema"
import { createProjectsQuery, type ProjectsState } from "../src/tui/data"
import { formatProjectTarget, orderProjects, projectActionAvailability, projectSelection, sidebarProjectSummary } from "../src/tui/projects-view"

const row = (id: string): ProjectItem => ({ id, title: id, sessions: 1, flows: 0, branch: `feat/${id}`, closed: false,
  targets: [], blockers: [], plans: [], tasks: [], revision: "r1", verification: "unknown" })
const view: ProjectView = { items: [row("cf"), row("studio"), row("gateway")], focus: "cf", joined: "studio", writable: true }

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
