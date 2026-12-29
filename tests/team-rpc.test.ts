import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { createDagController } from "../src/dag/controller"
import { dagListView, dagView, registerDagRpc } from "../src/dag/register-rpc"
import { DagListViewSchema, DagViewSchema, IOLAUS_DAG_RPC, TeamResponseSchema, TeamTaskSchema, TeamViewSchema } from "../src/dag/rpc"
import { runnerFromPromise } from "../src/dag/runner"
import { DagStore } from "../src/dag/store"
import { applyAction, createBoard } from "../src/team/board"

import { enrollTeam, TeamStore } from "../src/team/store"
import { teamWave } from "../src/team/tools"
import type { TeamView } from "../src/team/types"

const cleanup: (() => void)[] = []
afterEach(() => { while (cleanup.length) cleanup.pop()!() })

const runner = runnerFromPromise({
  async start() { throw new Error("No runnable nodes in this fixture") },
  async wait() { throw new Error("No running nodes in this fixture") },
  async cancel() {},
})

function makeController(directory: string, databasePath: string) {
  const controller = createDagController({ directory, databasePath, runner })
  cleanup.push(() => Effect.runSync(controller.close))
  return controller
}

function registerWithTeam(
  directory: string,
  databasePath: string,
  team?: (sessionID: string, runID?: string) => TeamView | undefined,
) {
  const { team: teamMethod } = IOLAUS_DAG_RPC.methods
  type Handlers = {
    team(input: ReturnType<typeof teamMethod.input.parse>): Effect.Effect<ReturnType<typeof teamMethod.output.parse>>
  }
  let handlers!: Handlers
  const rpc = { register: (_schema: unknown, methods: Handlers) => { handlers = methods; return Effect.void } }
  const controller = makeController(directory, databasePath)
  Effect.runSync(Effect.scoped(registerDagRpc({ rpc, session: {}, location: { directory } } as never, controller, undefined, undefined, team)))
  return async (input: unknown) => {
    const raw = await Effect.runPromise(handlers.team(teamMethod.input.parse(input)))
    const parsed = teamMethod.output.parse(raw)
    expect(JSON.parse(JSON.stringify(raw))).toStrictEqual(raw)
    return parsed
  }
}

const sampleTeam: TeamView = {
  id: "team-alpha",
  goal: "Coordinate parallel checks",
  status: "active",
  members: [
    { id: "alpha", agent: "quick" },
    { id: "beta", agent: "deep-low" },
  ],
  tasks: [
    {
      id: "first",
      title: "Audit API",
      status: "working",
      assignee: "alpha",
      owner: "alpha",
      runID: "run-1",
      attempt: 1,
      dependsOn: undefined,
      report: undefined,
      interrupted: undefined,
    },
    {
      id: "second",
      title: "Verify UI",
      status: "blocked",
      dependsOn: ["first"],
      assignee: undefined,
      owner: undefined,
      report: undefined,
      runID: undefined,
      attempt: undefined,
    },
  ],
  messages: [
    { from: "lead", to: "alpha", text: "Start with auth", at: 1000 },
  ],
  runs: [
    {
      runID: "run-1",
      status: "running",
      members: [
        { id: "alpha", status: "running" },
        { id: "beta", status: "pending" },
      ],
    },
  ],
}

test("team RPC schema enforces strict input, output, and teamChanged event payload", () => {
  const { team } = IOLAUS_DAG_RPC.methods
  expect(team.input.safeParse({ sessionID: "owner" }).success).toBe(true)
  expect(team.input.safeParse({ sessionID: "" }).success).toBe(false)
  expect(team.input.safeParse({ sessionID: "owner", directory: "/other" }).success).toBe(false)

  expect(TeamResponseSchema.safeParse({}).success).toBe(true)
  expect(TeamResponseSchema.safeParse({ team: undefined }).success).toBe(true)
  expect(TeamViewSchema.safeParse({ ...sampleTeam, extra: true }).success).toBe(false)
  expect(TeamTaskSchema.safeParse({ id: "t1", title: "Task", status: "blocked" }).success).toBe(true)
  expect(TeamTaskSchema.safeParse({ id: "t1", title: "Task", status: "blocked", interrupted: undefined }).success).toBe(true)
  expect(TeamTaskSchema.safeParse({ id: "t1", title: "Task", status: "blocked", interrupted: true }).success).toBe(true)
  expect(TeamTaskSchema.safeParse({ id: "t1", title: "Task", status: "blocked", interrupted: false }).success).toBe(false)
  expect(TeamTaskSchema.safeParse({ id: "t1", title: "Task", status: "blocked", interrupted: "true" }).success).toBe(false)

  const event = IOLAUS_DAG_RPC.events.teamChanged.schema
  expect(event.safeParse({ sessionID: "owner" }).success).toBe(true)
  expect(event.safeParse({ sessionID: "" }).success).toBe(false)
  expect(event.safeParse({}).success).toBe(false)
})

test("registerDagRpc stays backwards-compatible when team callback is omitted", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-team-rpc-none-")))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const callTeam = registerWithTeam(root, join(root, "state.db"))
  expect(await callTeam({ sessionID: "owner" })).toEqual({})
})

test("team RPC calls synchronous provider, scopes by sessionID, and strips undefined fields", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-team-rpc-proj-")))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const seen: string[] = []
  const callTeam = registerWithTeam(root, join(root, "state.db"), (sessionID) => {
    seen.push(sessionID)
    return sessionID === "owner-a" ? sampleTeam : undefined
  })

  const resultA = await callTeam({ sessionID: "owner-a" })
  expect(seen).toEqual(["owner-a"])
  expect(resultA.team).toBeDefined()
  expect(resultA.team!.tasks[0]).not.toHaveProperty("dependsOn")
  expect(resultA.team!.tasks[0]).not.toHaveProperty("report")
  expect(resultA.team!.tasks[0]).not.toHaveProperty("interrupted")
  expect(resultA.team!.tasks[1]).not.toHaveProperty("assignee")
  expect(resultA.team!.tasks[1]).not.toHaveProperty("attempt")
  expect(resultA.team!.tasks[1]).not.toHaveProperty("interrupted")
  expect(resultA.team).toMatchObject({
    id: "team-alpha",
    goal: "Coordinate parallel checks",
    status: "active",
  })

  const resultB = await callTeam({ sessionID: "owner-b" })
  expect(resultB).toEqual({})
  expect(seen).toEqual(["owner-a", "owner-b"])
  expect(await callTeam({ sessionID: "owner-a", summaryOnly: true })).toEqual({ summary: { done: 0, total: 2 } })
})

test("sidebar keeps a fully reported active board until the lead closes it, without exposing mail or reports", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-team-summary-")))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const team = structuredClone(sampleTeam)
  for (const task of team.tasks) { task.status = "done"; task.report = "Private report" }
  const call = registerWithTeam(root, join(root, "state.db"), () => team)
  const request = { sessionID: "owner", summaryOnly: true }
  expect(await call(request)).toEqual({ summary: { done: 2, total: 2 } })
  team.status = "completed"
  expect(await call(request)).toEqual({})
})

test("team RPC isolates results by both owner session and project directory using TeamStore", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-team-rpc-store-")))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const dirA = join(root, "project-a")
  const dirB = join(root, "project-b")
  mkdirSync(dirA)
  mkdirSync(dirB)
  const db = join(root, "iolaus.db")

  const dagA = new DagStore(db, dirA)
  const teamStoreA = new TeamStore(db, dirA)
  const teamStoreB = new TeamStore(db, dirB)
  cleanup.push(() => { teamStoreB.close(); teamStoreA.close(); dagA.close() })

  const board = createBoard(
    "team-dir-a",
    "Ship dashboard",
    [{ id: "alpha", agent: "quick" }, { id: "beta", agent: "quick" }],
    [{ id: "t1", title: "Write RPC" }, { id: "t2", title: "Write TUI", dependsOn: ["t1"] }],
  )
  const target = { worktree: false }
  const def = teamWave(board, target)
  // Same owner, same goal and same member IDs. Only the wave identifies the right team.
  const older = { ...board, id: "older-team" }
  dagA.createRun({
    runID: "old-wave", ownerSessionID: "owner-a", name: def.name, generation: 1, status: "completed",
    fingerprint: "fp-old", createdAt: 0, updatedAt: 0, definition: def,
    nodes: def.nodes.map(definition => ({ definition, fingerprint: definition.id, status: "completed", attempt: 1 })),
  }, [], false, undefined, enrollTeam(older, target))
  teamStoreA.lead("owner-a", older.id, { action: "cancel" })
  dagA.createRun({
    runID: "run-a1",
    ownerSessionID: "owner-a",
    name: def.name,
    generation: 1,
    status: "running",
    fingerprint: "fp-a1",
    createdAt: 1,
    updatedAt: 1,
    nodes: def.nodes.map((node) => ({
      definition: node,
      fingerprint: node.id,
      status: "running",
      attempt: 1,
    })),
    definition: def,
  }, [], false, undefined, enrollTeam(board, target))

  dagA.createRun({
    runID: "run-plain",
    ownerSessionID: "owner-a",
    name: "Plain flow",
    generation: 1,
    status: "completed",
    fingerprint: "fp-plain",
    createdAt: 2,
    updatedAt: 2,
    nodes: [],
    definition: { name: "Plain flow", nodes: [] },
  })

  const callA = registerWithTeam(dirA, db, (sessionID, runID) => teamStoreA.dashboard(sessionID, runID))
  const callB = registerWithTeam(dirB, db, (sessionID, runID) => teamStoreB.dashboard(sessionID, runID))

  const own = await callA({ sessionID: "owner-a" })
  expect(own.team?.id).toBe("team-dir-a")
  expect(own.team?.runs).toEqual([{
    runID: "run-a1",
    status: "running",
    members: [
      { id: "alpha", status: "running" },
      { id: "beta", status: "running" },
    ],
  }])
  expect(await callA({ sessionID: "other-session" })).toEqual({})
  expect(await callB({ sessionID: "owner-a" })).toEqual({})
  expect(await callA({ sessionID: "owner-a", runID: "run-a1" })).toEqual(own)
  expect((await callA({ sessionID: "owner-a", runID: "old-wave" })).team).toMatchObject({ id: older.id, status: "cancelled" })
  expect(await callA({ sessionID: "owner-a", runID: "old-wave", summaryOnly: true })).toEqual({})
  expect(await callA({ sessionID: "owner-a", runID: "run-plain" })).toEqual({})
  expect(await callA({ sessionID: "other-session", runID: "run-a1" })).toEqual({})
  expect(await callB({ sessionID: "owner-a", runID: "run-a1" })).toEqual({})

  const controllerA = makeController(dirA, db)
  const snap = DagViewSchema.parse(await Effect.runPromise(dagView(controllerA, "owner-a")))
  const listed = DagListViewSchema.parse(await Effect.runPromise(dagListView(controllerA, "owner-a")))
  expect(snap.runs.find((r) => r.runID === "run-a1")?.managed).toBe(true)
  expect(snap.runs.find((r) => r.runID === "run-plain")).not.toHaveProperty("managed")
  expect(listed.runs.find((r) => r.runID === "run-a1")?.managed).toBe(true)
  expect(listed.runs.find((r) => r.runID === "run-plain")).not.toHaveProperty("managed")
  expect(DagViewSchema.safeParse({ total: 1, runs: [{ ...snap.runs[0], managed: false }] }).success).toBe(false)
})

test("team RPC projects interrupted true strictly and omits it once reopened", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-team-rpc-int-")))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const board = createBoard(
    "team-int",
    "Track interrupted claims",
    [{ id: "alpha", agent: "quick" }, { id: "beta", agent: "quick" }],
    [{ id: "t1", title: "Recover task" }],
  )
  board.tasks[0] = {
    ...board.tasks[0],
    status: "blocked",
    owner: "alpha",
    assignee: "beta",
    interrupted: true,
    report: "Claim interrupted. Inspect changes.",
    runID: "run-1",
    attempt: 1,
  }
  let view: TeamView = { ...board, runs: [] }
  const callTeam = registerWithTeam(root, join(root, "state.db"), () => view)

  const blocked = await callTeam({ sessionID: "owner" })
  expect(blocked.team?.tasks[0]).toMatchObject({
    id: "t1",
    status: "blocked",
    owner: "alpha",
    assignee: "beta",
    interrupted: true,
  })

  view = { ...applyAction(structuredClone(board), { id: "lead" }, { action: "reopen", task: "t1" }), runs: [] }
  const reopened = await callTeam({ sessionID: "owner" })
  expect(reopened.team?.tasks[0]).toMatchObject({ id: "t1", status: "ready", assignee: "beta" })
  expect(reopened.team?.tasks[0]).not.toHaveProperty("interrupted")
  expect(reopened.team?.tasks[0]).not.toHaveProperty("owner")

  view = {
    ...board,
    tasks: [{ ...board.tasks[0], interrupted: false as unknown as true }],
    runs: [],
  }
  const nonTrue = await callTeam({ sessionID: "owner" })
  expect(nonTrue.team?.tasks[0]).not.toHaveProperty("interrupted")
})
