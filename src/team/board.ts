import type { Member, Task, TaskSpec, TeamBoard } from "./types"

export type BoardAction =
  | { action: "add"; tasks: TaskSpec[] }
  | { action: "assign"; task: string; to: string }
  | { action: "send"; to: string; text: string }
  | { action: "claim"; task: string }
  | { action: "done" | "block"; task: string; report: string }
  | { action: "reopen"; task: string }
  | { action: "complete" | "cancel" }

function text(value: string, field: string, limit: number) {
  if (typeof value !== "string" || value.length > limit || !value.trim()) {
    throw new Error(`${field} must be nonblank and at most ${limit} characters`)
  }
  return value
}

function identifier(id: string) {
  if (typeof id !== "string" || !/^[a-z][a-z0-9-]{0,31}$/.test(id) || id === "lead") {
    throw new Error("Invalid or reserved id")
  }
  return id
}

function member(board: TeamBoard, id: string) {
  if (!board.members.some(m => m.id === id)) throw new Error("Unknown team member")
  return id
}

function refresh(board: TeamBoard) {
  const done = new Set(board.tasks.filter(t => t.status === "done").map(t => t.id))
  for (const task of board.tasks) {
    // Only a manual block has a report. Dependency completion cannot release it.
    if (task.status === "blocked" && !task.report && !task.dependsOn?.some(id => !done.has(id))) {
      task.status = "ready"
    }
  }
}

function add(board: TeamBoard, specs: TaskSpec[]) {
  if (!Array.isArray(specs) || !specs.length || board.tasks.length + specs.length > 100) {
    throw new Error("Add at least one task and keep the board within 100 tasks")
  }
  const tasks = new Map(board.tasks.map(t => [t.id, t]))
  for (const spec of specs) {
    const id = identifier(spec.id)
    if (tasks.has(id)) throw new Error(`Duplicate task: ${id}`)
    const task: Task = { id, title: text(spec.title, "title", 2000), status: "blocked" }
    if (spec.assignee !== undefined) task.assignee = member(board, spec.assignee)
    const deps = spec.dependsOn
    if (deps !== undefined) {
      if (!Array.isArray(deps) || deps.length >= 100 || new Set(deps).size !== deps.length) {
        throw new Error(`Invalid dependencies: ${id}`)
      }
      task.dependsOn = deps.map(identifier)
    }
    tasks.set(id, task)
  }
  const visiting = new Set<string>()
  const visited = new Set<string>()
  function visit(id: string) {
    if (visited.has(id)) return
    if (visiting.has(id)) throw new Error(`Dependency cycle: ${id}`)
    const task = tasks.get(id)
    if (!task) throw new Error("Unknown dependency")
    visiting.add(id)
    for (const dep of task.dependsOn ?? []) visit(dep)
    visiting.delete(id)
    visited.add(id)
  }
  for (const id of tasks.keys()) visit(id)
  board.tasks = [...tasks.values()]
  refresh(board)
}

export function createBoard(id: string, goal: string, members: Member[], tasks: TaskSpec[]): TeamBoard {
  if (!Array.isArray(members) || members.length < 2 || members.length > 8) throw new Error("Expected 2–8 members")
  const board: TeamBoard = {
    id: text(id, "board id", 128), goal: text(goal, "goal", 16000), status: "active",
    members: members.map(m => ({ id: identifier(m.id), agent: text(m.agent, "agent", 128) })),
    tasks: [], messages: [],
  }
  if (new Set(board.members.map(m => m.id)).size !== members.length) throw new Error("Duplicate member")
  add(board, tasks)
  return board
}

export function applyAction(board: TeamBoard, actor: { id: string; runID?: string; attempt?: number }, action: BoardAction): TeamBoard {
  if (board.status !== "active") throw new Error("Team is closed")
  const { id, runID, attempt } = actor
  if (id !== "lead") member(board, id)
  if (action.action === "send") {
    if (action.to !== "lead") member(board, action.to)
    const body = text(action.text, "message", 2000)
    board.messages.push({ from: id, to: action.to, text: body, at: Date.now() })
    if (board.messages.length > 200) board.messages.shift()
    return board
  }
  if (action.action === "claim" || action.action === "done" || action.action === "block") {
    if (id === "lead" || !runID || !Number.isSafeInteger(attempt) || !attempt || attempt < 1) {
      throw new Error("Expected a live member attempt")
    }
    text(runID, "runID", 128)
    const task = findTask(board, action.task)
    if (action.action === "claim") {
      if (task.status !== "ready" || (task.assignee && task.assignee !== id)) throw new Error("Task unavailable")
      if (board.tasks.some(t => t.status === "working" && t.owner === id)) throw new Error("Already working on a task")
      Object.assign(task, { status: "working", owner: id, runID, attempt })
    } else {
      if (task.status !== "working" || task.owner !== id || task.runID !== runID || task.attempt !== attempt) {
        throw new Error("No matching live claim")
      }
      task.report = text(action.report, "report", 4000)
      task.status = action.action === "done" ? "done" : "blocked"
      refresh(board)
    }
    return board
  }
  if (id !== "lead") throw new Error("Lead only")
  switch (action.action) {
    case "add":
      add(board, action.tasks)
      break
    case "assign": {
      const task = findTask(board, action.task)
      if (task.status === "working" || task.status === "done") throw new Error("Cannot reassign claimed or finished task")
      task.assignee = member(board, action.to)
      break
    }
    case "reopen": {
      const task = findTask(board, action.task)
      if (task.status !== "blocked" || !task.report) throw new Error("Only manually blocked tasks can reopen")
      delete task.report
      delete task.interrupted
      delete task.owner
      delete task.runID
      delete task.attempt
      refresh(board)
      break
    }
    case "complete":
      if (board.tasks.some(t => t.status !== "done")) throw new Error("Unfinished tasks")
      board.status = "completed"
      break
    case "cancel":
      board.status = "cancelled"
      break
    default:
      throw new Error("Unknown board action")
  }
  return board
}

function findTask(board: TeamBoard, id: string) {
  const task = board.tasks.find(t => t.id === id)
  if (!task) throw new Error("Unknown task")
  return task
}
