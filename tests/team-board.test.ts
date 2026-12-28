import { expect, test } from "bun:test"
import { applyAction, createBoard, type BoardAction } from "../src/team/board"
import type { TaskSpec } from "../src/team/types"

const lead = { id: "lead" }
const a = { id: "alice", runID: "r1", attempt: 1 }
const b = { ...a, id: "bob" }
const members = [a, b].map(({ id }) => ({ id, agent: "quick" }))
const first = { id: "first", title: "First" }
const second = { id: "second", title: "Second" }
const board = (tasks: TaskSpec[] = [first, second]) => createBoard("team", "Goal", members, tasks)
const claim = { action: "claim", task: first.id } as const
const done = { action: "done", task: first.id, report: "finished" } as const
const assign = { action: "assign", task: first.id, to: b.id } as const
const reopen = { action: "reopen", task: first.id } as const

test("forward references and fan-in wait for every dependency, including on add", () => {
  const team = board([{ ...second, dependsOn: [first.id] }, first])
  expect(() => applyAction(team, lead, reopen)).toThrow()
  expect(() => applyAction(team, lead, { ...reopen, task: second.id })).toThrow()
  applyAction(team, a, claim)
  applyAction(team, a, done)
  applyAction(team, lead, { action: "add", tasks: [{ id: "join", title: "Join", dependsOn: [first.id, second.id] }] })
  expect(team.tasks.map(t => t.status)).toEqual(["ready", "done", "blocked"])
  applyAction(team, a, { ...claim, task: second.id })
  applyAction(team, a, { ...done, task: second.id })
  expect(team.tasks[2]?.status).toBe("ready")
  applyAction(team, b, { ...claim, task: "join" })
  applyAction(team, b, { ...done, task: "join" })
  expect(applyAction(team, lead, { action: "complete" }).status).toBe("completed")
  expect(() => applyAction(team, lead, { action: "cancel" })).toThrow()
})

test("assignment, exclusive claims and settlement are fenced by member, run and attempt", () => {
  const team = board()
  applyAction(team, lead, assign)
  for (const actor of [a, lead, { id: b.id }, { ...b, attempt: 0 }, { ...b, runID: " " }]) {
    expect(() => applyAction(team, actor, claim)).toThrow()
  }
  applyAction(team, b, claim)
  expect(() => applyAction(team, b, { ...claim, task: second.id })).toThrow()
  expect(() => applyAction(team, lead, assign)).toThrow()
  for (const actor of [a, lead, { ...b, attempt: 2 }, { ...b, runID: "r2" }]) {
    for (const action of ["done", "block"] as const) expect(() => applyAction(team, actor, { ...done, action })).toThrow()
  }
  applyAction(team, b, done)
  expect(() => applyAction(team, b, done)).toThrow()
  expect(() => applyAction(team, lead, reopen)).toThrow()
})

test("manual block persists across other completions until lead reopens", () => {
  const team = board()
  applyAction(team, a, claim)
  applyAction(team, a, { ...done, action: "block", report: "missing input" })
  applyAction(team, a, { ...claim, task: second.id })
  applyAction(team, a, { ...done, task: second.id })
  expect(team.tasks[0]).toMatchObject({ status: "blocked", report: "missing input" })
  expect(() => applyAction(team, b, claim)).toThrow()
  const restricted: BoardAction[] = [assign, reopen, { action: "add", tasks: [{ ...first, id: "new" }] }, { action: "complete" }, { action: "cancel" }]
  for (const action of restricted) expect(() => applyAction(team, a, action)).toThrow()
  expect(() => applyAction(team, lead, { action: "complete" })).toThrow()
  applyAction(team, lead, reopen)
  expect(team.tasks[0]).toEqual({ ...first, status: "ready" })
  applyAction(team, b, claim)
  expect(applyAction(team, lead, { action: "cancel" }).status).toBe("cancelled")
  expect(() => applyAction(team, b, done)).toThrow()
})

test("messages require named endpoints, retain the latest 200 and respect size limits", () => {
  const team = board()
  const send = (actor: { id: string }, to: string, text: string) => applyAction(team, actor, { action: "send", to, text })
  send(lead, a.id, "hello")
  send(a, b.id, "x".repeat(2000))
  for (let i = 0; i < 199; i++) send(b, lead.id, String(i))
  expect(team.messages).toHaveLength(200)
  expect(team.messages[0]).toMatchObject({ from: a.id, to: b.id })
  expect(team.messages.at(-1)).toMatchObject({ from: b.id, to: lead.id, text: "198" })
  expect(() => send({ id: "unknown" }, a.id, "hello")).toThrow()
  expect(() => send(a, "unknown", "hello")).toThrow()
  for (const body of [" ", "x".repeat(2001)]) expect(() => send(a, b.id, body)).toThrow()
})

test("reject invalid roster, task identity, assignment, dependencies and cycles", () => {
  for (const id of ["lead", "0test", "A", "x_y", "a".repeat(33)]) {
    expect(() => board([{ ...first, id }])).toThrow()
    expect(() => createBoard("team", "Goal", [...members, { id, agent: "quick" }], [first])).toThrow()
  }
  for (const roster of [members.slice(1), [...members, ...members], Array.from({ length: 9 }, (_, i) => ({ id: `a${i}`, agent: "quick" }))]) {
    expect(() => createBoard("team", "Goal", roster, [first])).toThrow()
  }
  for (const specs of [[], [first, first], [{ ...first, assignee: "lead" }], [{ ...first, dependsOn: ["missing"] }],
    [{ ...first, dependsOn: [first.id] }], [first, { ...second, dependsOn: [first.id, first.id] }],
    [{ ...first, dependsOn: [second.id] }, { ...second, dependsOn: [first.id] }]]) {
    expect(() => board(specs)).toThrow()
  }
  const team = board()
  expect(() => applyAction(team, lead, { ...assign, to: "unknown" })).toThrow()
  expect(() => applyAction(team, lead, { action: "add", tasks: [first] })).toThrow()
})

test("enforce total task and content bounds", () => {
  const team = createBoard("team", "x".repeat(16000), members, Array.from({ length: 100 }, (_, i) => ({ id: `task-${i}`, title: "x".repeat(2000) })))
  expect(() => applyAction(team, lead, { action: "add", tasks: [first] })).toThrow()
  expect(() => createBoard("team", "x".repeat(16001), members, [first])).toThrow()
  expect(() => board([{ ...first, title: "x".repeat(2001) }])).toThrow()
  applyAction(team, a, { ...claim, task: "task-0" })
  for (const report of [" ", "x".repeat(4001)]) expect(() => applyAction(team, a, { ...done, task: "task-0", report })).toThrow()
  applyAction(team, a, { ...done, task: "task-0", report: "x".repeat(4000) })
})
