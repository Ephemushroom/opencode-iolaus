import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { createDagController } from "../src/dag/controller"
import { runnerFromPromise, type DagRunnerPromise } from "../src/dag/runner"
import type { DagChildIdentity } from "../src/dag/types"
import { createBoard } from "../src/team/board"
import { registerTeamPublisher } from "../src/team/events"
import { canonicalProject } from "../src/shared/paths"
import { enrollTeam, TeamStore } from "../src/team/store"
import { createTeamTools, teamWave } from "../src/team/tools"

const cleanup: (() => void)[] = []
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close() })

test("worktree changes reach only the live owner's dashboard, including after plugin replacement", () => {
  const seen: string[] = []
  const register = (db: string, dir: string, name: string) => {
    const events = registerTeamPublisher(db, dir, owner => Effect.sync(() => { seen.push(`${name}:${owner}`) }))
    cleanup.push(events.close)
    return events
  }
  const old = register("db", "project", "old")
  const child = register("db", "tree", "child")
  const current = register("db", "project", "current")
  register("other-db", "project", "other")
  old.close()
  Effect.runSync(child.emit("session", canonicalProject("project")))
  current.close()
  Effect.runSync(child.emit("session", canonicalProject("project")))
  expect(seen).toEqual(["current:session"])
})

function setup(overrides: Partial<DagRunnerPromise> = {}, lane = "quick") {
  const directory = mkdtempSync(join(tmpdir(), "iolaus-team-"))
  const databasePath = join(directory, "test.db")
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const connect = (project = directory) => {
    const store = new TeamStore(databasePath, project)
    cleanup.push(() => store.close())
    return store
  }
  const teams = connect(), second = connect()
  const board = createBoard("one", "Investigate", [{ id: "alice", agent: lane }, { id: "bob", agent: "quick" }], [{ id: "shared", title: "Find evidence" }])
  const target = { worktree: false }
  const definition = teamWave(board, target)
  const stopRecorded = Promise.withResolvers<void>()
  const identities = new Map<string, DagChildIdentity>()
  let resume!: () => void, ready!: () => void
  const active = new Promise<void>(resolve => { ready = resolve })
  const done = new Promise<void>(resolve => { resume = resolve })
  const controller = createDagController({ directory, databasePath, defaultModel: () => "test/mock", onManagedStop: () => Effect.sync(stopRecorded.resolve), runner: runnerFromPromise({
    async start({ runID, node, identity, attempt }) {
      const sessionID = `${runID}-${node.id}`
      identities.set(node.id, { runID: runID!, nodeID: node.id, sessionID, token: identity!.token, directory })
      return { nodeID: node.id, identity, sessionID, directory, attempt }
    },
    async wait() {
      if (teams.latest("owner")?.runs.at(-1)?.members.every(m => m.status === "running")) ready()
      await done
      return { payload: { text: "settled" } }
    },
    async cancel() {},
    ...overrides,
  }) })
  cleanup.push(() => { resume(); Effect.runSync(controller.close) })
  const wave = (previous?: string) => Effect.runPromise(controller.create(teamWave(board, target, previous), "owner", undefined, undefined, enrollTeam(board, target, previous)))
  return { directory, teams, second, connect, board, definition, identities, controller, active, resume, wave, stopRecorded: stopRecorded.promise }
}

test("live claims serialize across connections; stale credentials, foreign directories and closed runs cannot mutate the team", async () => {
  const { directory, teams, second, connect, identities, controller, active, resume, wave, definition } = setup()
  const run = await wave()
  await active
  expect(connect(join(directory, "another")).latest("owner")).toBeUndefined()
  expect(teams.latest("stranger")).toBeUndefined()
  expect(() => teams.lead("stranger", "one", { action: "cancel" })).toThrow("Unknown team")
  const alice = identities.get("alice")!, bob = identities.get("bob")!
  for (const wrong of [{ token: "fake" }, { nodeID: "bob" }, { sessionID: "fake" }, { directory: "/other" }]) {
    expect(() => teams.member({ ...alice, ...wrong }, "quick", { action: "status" })).toThrow("membership")
  }
  expect(() => teams.member(alice, "deep-low", { action: "status" })).toThrow("membership")
  teams.member(alice, "quick", { action: "claim", task: "shared" })
  expect(() => second.member(bob, "quick", { action: "claim", task: "shared" })).toThrow("unavailable")
  teams.member(alice, "quick", { action: "send", to: "lead", text: "private" })
  teams.member(alice, "quick", { action: "send", to: "bob", text: "found" })
  expect(second.pending("owner")).toBe(true)
  expect(second.pending(bob.sessionID, bob)).toBe(true)
  expect(second.pending(alice.sessionID, alice)).toBe(false)
  expect(second.leadStatus("owner").pendingMail).toEqual(["bob"])
  expect(second.pending("owner")).toBe(false)
  expect(second.member(bob, "quick", { action: "status" }).team.messages.map(m => m.text)).toEqual(["found"])
  expect(second.pending(bob.sessionID, bob)).toBe(false)
  expect(() => teams.lead("owner", "one", { action: "cancel" })).toThrow("still active")
  await expect(wave(run.runID)).rejects.toThrow("still active")
  resume()
  await Effect.runPromise(controller.wait(run.runID, "owner"))
  expect(() => teams.member(alice, "quick", { action: "done", task: "shared", report: "late" })).toThrow("membership")
  expect(connect().latest("owner")?.tasks[0]).toMatchObject({ status: "blocked", owner: "alice", interrupted: true })
  await expect(Effect.runPromise(controller.retry(run.runID, "owner", "alice"))).rejects.toThrow("team")
  await expect(Effect.runPromise(controller.amend(run.runID, "owner", definition))).rejects.toThrow("team")
  teams.lead("owner", "one", { action: "reopen", task: "shared" })
  expect(teams.latest("owner")?.tasks[0].interrupted).toBeUndefined()
  const next = await wave(run.runID)
  await Effect.runPromise(controller.wait(next.runID, "owner"))
  await expect(wave(run.runID)).rejects.toThrow("Stale wave")
  await expect(wave()).rejects.toThrow("active team")
  expect(await Effect.runPromise(controller.countRuns("owner"))).toBe(2)
  expect(second.latest("owner")?.runs.map(r => r.runID)).toEqual([run.runID, next.runID])
  expect(second.lead("owner", "one", { action: "cancel" }).status).toBe("cancelled")
})

test("a targeted wake needs pending mail, an idle wave and the current run id; no peer gets scheduled", async () => {
  const { teams, controller, board, identities, resume, wave, active } = setup()
  const run = await wave()
  await active
  const target = { worktree: false }
  const wake = (id: string) => Effect.runPromise(controller.create(teamWave(board, target, run.runID, id), "owner", undefined, undefined,
    enrollTeam(board, target, run.runID, id)))
  teams.member(identities.get("bob")!, "quick", { action: "send", to: "alice", text: "Please review" })
  await expect(wake("alice")).rejects.toThrow("active")
  resume()
  await Effect.runPromise(controller.wait(run.runID, "owner"))
  await expect(wake("bob")).rejects.toThrow()
  expect(teams.leadStatus("owner").pendingMail).toEqual(["alice"])
  const next = await wake("alice")
  expect(next.nodes.map(n => n.definition.id)).toEqual(["alice"])
  await Effect.runPromise(controller.wait(next.runID, "owner"))
  await expect(wake("alice")).rejects.toThrow("Stale wave")
  expect(teams.latest("owner")?.runs).toHaveLength(2)
})

test("fixed team seats cannot escalate to a lane outside the roster", async () => {
  const { controller, wave } = setup({ async wait() { return { payload: { text: "ESCALATE: deep-high" } } } }, "deep-low")
  const run = await wave()
  const result = await Effect.runPromise(controller.wait(run.runID, "owner"))
  expect(result.nodes[0].definition.agent).toBe("deep-low")
  expect(result.nodes[0].attempt).toBe(1)
})

test("steering cannot release dependent tasks from a reserved, stale, or superseded member turn", async () => {
  const reservation = Promise.withResolvers<void>(), delivery = Promise.withResolvers<void>()
  const { teams, controller, identities, active, resume, wave } = setup({
    async admit() {}, async verify() {},
    async steer(_, request) { reservation.resolve(); await delivery.promise; return { messageID: request.messageID } },
    async verifyTurn(_, caller, requests) { return !requests?.length || caller === "after" },
  })
  const run = await wave()
  await active
  const alice = identities.get("alice")!
  teams.lead("owner", "one", { action: "add", tasks: [{ id: "downstream", title: "Verify", dependsOn: ["shared"] }] })
  teams.member(alice, "quick", { action: "claim", task: "shared" })
  const stale = await Effect.runPromise(controller.activeChild(alice, "before"))
  expect(stale?.node.runtime?.inputRevision).toBe(0)
  const steer = Effect.runPromise(controller.steer(run.runID, "owner", "alice", "new requirement", "r1"))
  await reservation.promise
  const done = { action: "done", task: "shared", report: "verified" } as const
  expect(await Effect.runPromise(controller.activeChild(alice, "before"))).toBeUndefined()
  expect(() => teams.member(alice, "quick", done, stale!.node.runtime!.inputRevision)).toThrow("membership")
  delivery.resolve()
  await steer
  expect(await Effect.runPromise(controller.activeChild(alice, "before"))).toBeUndefined()
  expect(teams.latest("owner")?.tasks[1].status).toBe("blocked")
  const current = await Effect.runPromise(controller.activeChild(alice, "after"))
  expect(current?.node.runtime?.inputRevision).toBe(1)
  teams.member(alice, "quick", done, current!.node.runtime!.inputRevision)
  expect(teams.latest("owner")?.tasks[1].status).toBe("ready")
  resume()
  await Effect.runPromise(controller.wait(run.runID, "owner"))
})

test.each(["failed admission", "failed wait", "confirmed stop"])("internal steering shutdown fences subsequent waves and team closure: %s", async scenario => {
  const cancelling = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
  const fail = scenario !== "confirmed stop"
  const initial = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  let started = 0
  const { controller, teams, connect, wave, stopRecorded, identities } = setup({
    async admit() {}, async verify() {},
    async steer(_, req) {
      if (scenario === "failed wait") return { messageID: req.messageID }
      throw new Error("no receipt")
    },
    async wait(_, requests) {
      if (requests?.length) throw new Error("lost quiescence proof")
      if (++started === 2) initial.resolve()
      await release.promise
      return { payload: "done" }
    },
    async cancel(ref) {
      if (ref.nodeID !== "alice") return
      cancelling.resolve()
      await finish.promise
      if (fail) throw new Error("still running")
    },
  })
  const run = await wave()
  await initial.promise
  teams.member(identities.get("alice")!, "quick", { action: "claim", task: "shared" })
  const steering = Effect.runPromise(controller.steer(run.runID, "owner", "alice", "updated request", "change"))
  await cancelling.promise
  expect(() => teams.lead("owner", "one", { action: "reopen", task: "shared" })).toThrow("active")
  release.resolve()
  await Effect.runPromise(controller.wait(run.runID, "owner"))
  expect(connect().latest("owner")?.runs[0].status).toBe("stop_pending")
  expect(() => teams.lead("owner", "one", { action: "reopen", task: "shared" })).toThrow("stop_pending")
  expect(() => teams.lead("owner", "one", { action: "cancel" })).toThrow("stop_pending")
  finish.resolve()
  await steering
  await stopRecorded
  expect((await Effect.runPromise(controller.snapshot(run.runID, "owner"))).steering?.[0].state).toBe("unresolved")
  if (fail) {
    expect(connect().latest("owner")?.runs[0].status).toBe("stop_unconfirmed")
    await expect(wave(run.runID)).rejects.toThrow("stop_unconfirmed")
    expect(() => teams.lead("owner", "one", { action: "cancel" })).toThrow("stop_unconfirmed")
  } else expect(teams.lead("owner", "one", { action: "cancel" }).status).toBe("cancelled")
})

test("cancelling a wave revokes claims but preserves the goal until the lead explicitly closes it", async () => {
  const { teams, second, controller, identities, wave, active, board } = setup()
  const run = await wave()
  await active
  const bob = identities.get("bob")!
  second.member(bob, "quick", { action: "claim", task: "shared" })
  await Effect.runPromise(controller.cancel(run.runID, "owner"))
  expect(teams.active("owner")).toBe(true)
  expect(teams.latest("owner")?.tasks[0]).toMatchObject({ status: "blocked", runID: run.runID })
  expect(() => second.member(bob, "quick", { action: "send", to: "alice", text: "late" })).toThrow("membership")
  expect(() => teams.lead("owner", board.id, { action: "complete" })).toThrow("Unfinished")
  teams.lead("owner", board.id, { action: "cancel" })
  expect(second.active("owner")).toBe(false)
  const followUp = createBoard("two", "Separate objective", board.members, [{ id: "next", title: "Check again" }])
  const target = { worktree: false }
  const next = await Effect.runPromise(controller.create(teamWave(followUp, target), "owner", undefined, undefined, enrollTeam(followUp, target)))
  expect(second.latest("owner")?.runs.map(r => r.runID)).toEqual([next.runID])
  expect(second.latest("owner", "one")?.status).toBe("cancelled")
  expect(() => second.member(bob, "quick", { action: "claim", task: "next" })).toThrow("membership")
})

test("team tools deny non-owners, role or permission drift, unknown lanes and forged actions before any run starts", async () => {
  const { directory, teams, controller, board } = setup()
  const rules = [{ action: "*", resource: "*", effect: "allow" }]
  const session = { id: "owner", agent: "sisyphus", location: { directory }, metadata: {}, parentID: undefined as string | undefined }
  const host = { location: { directory }, session: { get: () => Effect.succeed(session) }, agent: { get: () => Effect.succeed({ data: { permissions: rules } }) } }
  let restricted = false
  const [lead, member] = createTeamTools(host as never, controller, teams, () => restricted, () => Effect.void)
  const call = (tool: typeof lead, data: unknown) => Effect.runPromise(tool.execute(data as never, { sessionID: "owner", agent: session.agent } as never))
  const start = { action: "start", goal: board.goal, members: board.members, tasks: [{ id: "shared", title: "Find" }], worktree: false }
  await expect(call(member, { action: "status" })).rejects.toThrow()
  await expect(call(lead, { ...start, owner: "victim" })).rejects.toThrow()
  session.parentID = "parent"
  await expect(call(lead, start)).rejects.toThrow()
  session.parentID = undefined
  for (const agent of ["prometheus", "atlas", "quick", "momus"]) {
    session.agent = agent
    await expect(call(lead, start)).rejects.toThrow()
  }
  session.agent = "sisyphus"
  restricted = true
  await expect(call(lead, start)).rejects.toThrow()
  restricted = false
  await expect(call(lead, { ...start, members: [board.members[0], { id: "other", agent: "atlas" }] })).rejects.toThrow()
  for (const action of ["subagent", "iolaus_flow"]) {
    rules.push({ action, resource: "*", effect: "deny" })
    await expect(call(lead, start)).rejects.toThrow()
    rules.pop()
  }
  expect(teams.latest("owner")).toBeUndefined()
  expect(await Effect.runPromise(controller.countRuns("owner"))).toBe(0)
})
