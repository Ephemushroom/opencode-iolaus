import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { createDagController, type DagControllerOptions } from "../src/dag/controller"
import { handoff } from "../src/dag/handoff"
import { managedReuseSource } from "../src/dag/managed-reuse"
import { createOpenCodeDagRunner, initialMessageID, type DagRunnerStart } from "../src/dag/runner"
import { DagStore } from "../src/dag/store"
import { createBoard } from "../src/team/board"
import { enrollTeam, TeamStore } from "../src/team/store"
import { teamWave } from "../src/team/tools"

const cleanup: (() => void)[] = []
afterEach(() => { while (cleanup.length) cleanup.pop()!() })

type Child = {
  id: string; agent: string; model: unknown; location: { directory: string }; metadata: Record<string, unknown>
  permissions?: unknown[]; outcome: string; messages: unknown[]; time?: { busy: number; idle: number }
}
type Address = { sessionID: string }

function setup(options: Partial<DagControllerOptions> = {}) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-wave-")))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const databasePath = join(directory, "state.db"), store = new DagStore(databasePath, directory), teams = new TeamStore(databasePath, directory)
  cleanup.push(() => { teams.close(); store.close() })
  const board = createBoard("team", "Check", [{ id: "alice", agent: "quick" }, { id: "bob", agent: "quick" }], [{ id: "task", title: "Check" }])
  const sessions = new Map<string, Child>()
  let serial = 0
  const prompts: (Address & { id: string; text: string })[] = [], updates: (Address & Partial<Child>)[] = []
  const starts: DagRunnerStart[] = [], changes: string[] = []
  const session = {
    create: (input: Child) => Effect.sync(() => {
      const child = { ...input, id: `ses_${serial++}`, outcome: "succeeded", messages: [] }
      sessions.set(child.id, child)
      return child
    }),
    get: ({ sessionID }: Address) => sessions.has(sessionID) ? Effect.succeed(sessions.get(sessionID)!) : Effect.fail(new Error("missing session")),
    context: ({ sessionID }: Address) => Effect.succeed(sessions.get(sessionID)!.messages.slice()),
    wait: () => Effect.void, list: () => Effect.succeed({ data: [] }),
    move: () => Effect.sync(() => { changes.push("move") }),
    interrupt: () => Effect.sync(() => { changes.push("interrupt") }),
    switchAgent: () => Effect.sync(() => { changes.push("agent") }),
    switchModel: ({ sessionID, model }: Address & { model: unknown }) => Effect.sync(() => {
      changes.push("model"); sessions.get(sessionID)!.model = model
    }),
    update: (input: Address & Partial<Child>) => Effect.sync(() => {
      updates.push(input)
      Object.assign(sessions.get(input.sessionID)!, input)
    }),
    prompt: (input: Address & { id: string; text: string }) => Effect.sync(() => {
      const child = sessions.get(input.sessionID)!
      prompts.push(input)
      child.messages.push({ type: "user", id: input.id, text: input.text },
        { type: "assistant", id: `answer_${input.id}`, content: [{ type: "text", text: `answer ${input.id}` }] })
      return { id: input.id }
    }),
  }
  const host = { location: { directory }, session: { ...session, update: (input: Address & Partial<Child>) => session.update(input),
    prompt: (input: Address & { id: string; text: string }) => session.prompt(input) }, experimental: {} }
  const runner = createOpenCodeDagRunner(host as never)
  const start = runner.start
  runner.start = input => { starts.push(input); return start(input) }
  const controller = createDagController({ directory, databasePath, defaultModel: () => "test/first", runner, ...options })
  cleanup.push(() => Effect.runSync(controller.close))
  const launch = (previous?: string, worktree = false, wake?: string) => {
    const target = { worktree }
    return Effect.runPromise(controller.create(teamWave(board, target, previous, wake), "owner", undefined, undefined, enrollTeam(board, target, previous, wake)))
  }
  const wave = async (...args: Parameters<typeof launch>) => Effect.runPromise(controller.wait((await launch(...args)).runID, "owner"))
  return { directory, databasePath, store, teams, controller, runner, sessions, session, prompts, updates, starts, changes, launch, wave }
}

test("shared checkout waves hand off only each member's latest successful session and start a new turn", async () => {
  let model = "test/first"
  const f = setup({ defaultModel: () => model })
  const first = await f.wave()
  expect(first.status).toBe("completed")
  for (const child of f.sessions.values()) child.messages.push({ type: "idle" })
  model = "test/second"
  const second = await f.wave(first.runID)
  const third = await f.wave(second.runID)
  expect(f.sessions.size).toBe(2)
  expect(f.prompts).toHaveLength(6)
  expect(f.changes).toEqual(["model", "model"])
  expect(f.updates).toHaveLength(4)
  expect(f.updates.every(update => !("permissions" in update))).toBe(true)
  for (const [previous, current] of [[first, second], [second, third]]) {
    expect(current.status).toBe("completed")
    expect(current.definition.managedPrevious).toBe(previous.runID)
    expect(handoff(current, "owner", current.generation)?.sources.map(s => s.nodeID)).toEqual(["alice", "bob"])
    for (const node of current.nodes) {
      const id = node.definition.id, ref = node.execution!, old = previous.nodes.find(n => n.definition.id === id)!.execution!
      expect(ref.sessionID).toBe(old.sessionID)
      expect(ref.identity!.token).not.toBe(old.identity!.token)
      expect(ref.turnMessageID).toBe(initialMessageID(ref.identity!.token))
      expect(node.definition.sessionFrom).toBeUndefined()
      expect(node.runtime?.handoff).toBeUndefined()
      expect(node.result?.payload).toEqual({ text: `answer ${ref.turnMessageID}` })
      expect(node.result?.provenance.sessionReusedFrom).toMatchObject({ nodeID: `${id}@${previous.runID}`, sessionID: old.sessionID })
      expect(f.prompts.filter(p => p.id === ref.turnMessageID)).toHaveLength(1)
      expect(f.updates.find(u => u.metadata?.iolaus_execution_token === ref.identity!.token)?.metadata).toMatchObject({
        iolaus_dag_run: current.runID, iolaus_dag_node: id, iolaus_dag_attempt: 1, owner_session_id: "owner",
      })
      if (current === third) {
        expect(f.controller.sessionAssignment(ref.sessionID, false)).toMatchObject({ runID: third.runID, token: ref.identity!.token })
        expect(await Effect.runPromise(f.runner.verifyTurn!(ref, `answer_${old.turnMessageID}`))).toBe(false)
        expect(await Effect.runPromise(f.runner.verifyTurn!(ref, `answer_${ref.turnMessageID}`))).toBe(true)
        await expect(Effect.runPromise(f.runner.verify!(old))).rejects.toThrow("token")
      }
    }
    expect(f.store.events(current.runID).filter(event => event.type === "node.session_reused")).toHaveLength(2)
  }
  expect(f.store.getRun(first.runID)?.nodes).toEqual(first.nodes)
})

test("a targeted wake reuses just the recipient; an absent member cannot reach back to an older dispatch", async () => {
  const f = setup(), first = await f.wave()
  f.teams.lead("owner", "team", { action: "send", to: "bob", text: "Please check" })
  const wake = await f.wave(first.runID, false, "bob")
  expect(wake.nodes).toHaveLength(1)
  expect(wake.nodes[0].execution?.sessionID).toBe(first.nodes[1].execution!.sessionID)
  const next = await f.wave(wake.runID)
  expect(next.nodes[1].execution?.sessionID).toBe(first.nodes[1].execution!.sessionID)
  expect(next.nodes[0].execution?.reuseFallback).toBe("missing_source")
  expect(next.nodes[0].execution?.sessionID).not.toBe(first.nodes[0].execution!.sessionID)
})

test("a source must be local, owned, and still the latest dispatch even when the old execution record survives", async () => {
  const f = setup(), first = await f.wave(), node = first.nodes[0]
  const next = { ...first, runID: "next", definition: { ...first.definition, managedPrevious: first.runID } }
  const target = { ...node, runtime: undefined, execution: undefined, result: undefined }
  const otherProject = new DagStore(f.databasePath, join(f.directory, "other"))
  cleanup.push(() => otherProject.close())
  expect(managedReuseSource(otherProject, f.directory, next, target)).toBeUndefined()
  expect(managedReuseSource(f.store, f.directory, { ...next, ownerSessionID: "other" }, target)).toBeUndefined()
  const source = managedReuseSource(f.store, f.directory, next, target)!
  expect(source.managed.current()).toBe(true)
  await f.wave(first.runID)
  expect(source.managed.current()).toBe(false)
  expect(managedReuseSource(f.store, f.directory, next, target)).toBeUndefined()
})

test("worktree waves are never offered another run's session", async () => {
  const f = setup()
  // Record the controller's launch requests without asking Git to materialize worktrees.
  const start = f.runner.start, requests: DagRunnerStart[] = []
  f.runner.start = input => {
    requests.push(input)
    return start({ ...input, node: { ...input.node, worktree: false } })
  }
  const first = await f.wave(undefined, true), second = await f.wave(first.runID, true)
  expect(second.status).toBe("completed")
  expect(requests).toHaveLength(4)
  expect(requests.every(r => r.node.worktree && !r.continueFrom && !r.reuseSession)).toBe(true)
  expect(f.sessions.size).toBe(4)
  expect(second.nodes.every(n => !n.execution?.reuseFallback)).toBe(true)
})

test.each(["missing identity", "mismatched result", "other agent", "other checkout", "worktree source", "unadmitted"])(
  "a stale stored source (%s) is never offered to the runner", async scenario => {
    const f = setup(), first = await f.wave()
    const previous = f.store.getRun(first.runID)!, [alice, bob] = previous.nodes
    const source = { ...alice }
    if (scenario === "missing identity") source.execution = { ...alice.execution!, identity: undefined }
    if (scenario === "mismatched result") source.result = { ...alice.result!, provenance: bob.result!.provenance }
    if (scenario === "other agent") source.definition = { ...alice.definition, agent: "deep-high" }
    if (scenario === "other checkout") source.definition = { ...alice.definition, directory: tmpdir() }
    if (scenario === "worktree source") source.definition = { ...alice.definition, worktree: true }
    if (scenario === "unadmitted") source.runtime = { ...alice.runtime!, initial: "unresolved" }
    f.store.saveRun({ ...previous, nodes: [source, bob] })
    const second = await f.wave(first.runID)
    expect(second.status).toBe("completed")
    expect(second.nodes[0].execution?.reuseFallback).toBe("missing_source")
    expect(f.starts.find(input => input.node.id === "alice" && input.runID === second.runID)?.reuseSession).toBeUndefined()
    expect(second.nodes[1].execution?.sessionID).toBe(bob.execution!.sessionID)
  })

test.each(["owner", "run", "node", "attempt", "token", "agent", "permission", "unknown permissions", "cwd", "busy", "later idle", "missing turn", "later user", "other reply", "budget", "removed"])(
  "an unsafe live source (%s) falls back independently without touching the previous session", async scenario => {
    const f = setup(), first = await f.wave()
    const old = first.nodes[0].execution!, child = f.sessions.get(old.sessionID)!
    if (scenario === "owner") child.metadata.owner_session_id = "foreign"
    if (scenario === "run") child.metadata.iolaus_dag_run = "foreign"
    if (scenario === "node") child.metadata.iolaus_dag_node = "bob"
    if (scenario === "attempt") child.metadata.iolaus_dag_attempt = 2
    if (scenario === "token") child.metadata.iolaus_execution_token = "newer"
    if (scenario === "agent") child.agent = "deep-high"
    if (scenario === "permission") child.permissions = [{ action: "*", resource: "*", effect: "allow" }]
    if (scenario === "unknown permissions") delete child.permissions
    if (scenario === "cwd") child.location.directory = tmpdir()
    if (scenario === "busy") child.time = { busy: 2, idle: 1 }
    if (scenario === "later idle") child.time = { busy: 1, idle: Date.now() + 10000 }
    if (scenario === "missing turn") child.messages.shift()
    if (scenario === "later user") child.messages.push({ type: "user", id: "other" })
    if (scenario === "other reply") child.messages.push({ type: "assistant", content: [{ type: "text", text: "later" }] })
    if (scenario === "budget") child.messages.push({ type: "assistant", tokens: { input: 400_000 } })
    if (scenario === "removed") f.sessions.delete(child.id)
    const before = structuredClone(child)
    const second = await f.wave(first.runID)
    expect(second.status).toBe("completed")
    expect(second.nodes[0].execution?.sessionID).not.toBe(old.sessionID)
    expect(second.nodes[0].result?.provenance.sessionReuseFallback).toBe(scenario === "budget" ? "context_budget_exceeded" : "session_unavailable")
    expect(second.nodes[1].execution?.sessionID).toBe(first.nodes[1].execution!.sessionID)
    expect(f.updates.map(u => u.sessionID)).toEqual([first.nodes[1].execution!.sessionID])
    expect(f.changes).toEqual([])
    expect(child).toEqual(before)
  })

test("role denial and unavailable turn verification keep the prior dispatch intact", async () => {
  const f = setup({ reuseRoleAllowed: (_, node) => Effect.succeed(node.id !== "alice") })
  const first = await f.wave(), second = await f.wave(first.runID)
  expect(second.nodes[0].execution?.reuseFallback).toBe("session_unavailable")
  expect(second.nodes[1].execution?.sessionID).toBe(first.nodes[1].execution!.sessionID)
  delete f.runner.verifyTurn
  const third = await f.wave(second.runID)
  expect(third.nodes.every(n => n.execution?.reuseFallback === "session_unavailable")).toBe(true)
  expect(f.starts.slice(-2).every(input => !input.reuseSession && !input.continueFrom)).toBe(true)
  expect(f.updates).toHaveLength(1)
})

test("a failed wave is not a reuse source and dispatch never skips back over it", async () => {
  const f = setup(), first = await f.wave()
  const original = f.session.prompt
  f.session.prompt = input => {
    if (input.sessionID === first.nodes[0].execution!.sessionID) f.sessions.get(input.sessionID)!.outcome = "failed"
    return original(input)
  }
  const failed = await f.wave(first.runID)
  expect(failed.status).toBe("failed")
  const next = await f.wave(failed.runID)
  expect(next.status).toBe("completed")
  expect(next.nodes.every(n => n.execution?.reuseFallback === "missing_source")).toBe(true)
  expect(f.sessions.size).toBe(4)
})

test("model fallback after a handoff continues the new attempt, not the prior wave", async () => {
  const f = setup({ fallbackModels: () => ["test/backup"] }), first = await f.wave()
  const original = f.session.prompt
  f.session.prompt = input => {
    const child = f.sessions.get(input.sessionID)!
    if (child.metadata.iolaus_dag_node === "alice") child.outcome = child.metadata.iolaus_dag_attempt === 1 ? "failed" : "succeeded"
    return original(input)
  }
  const second = await f.wave(first.runID)
  expect(second.status).toBe("completed")
  const [handoff, retry] = f.starts.filter(s => s.runID === second.runID && s.node.id === "alice")
  expect(handoff.reuseSession?.ref).toEqual(first.nodes[0].execution!)
  expect(retry.reuseSession).toBeUndefined()
  expect(retry.continueFrom?.identity?.token).toBe(handoff.identity!.token)
  expect(second.nodes[0].execution?.sessionID).toBe(first.nodes[0].execution!.sessionID)
  expect(new Set(f.prompts.map(p => p.id)).size).toBe(5)
})

test("a partial handoff cannot publish a dispatch, retry or send the next prompt", async () => {
  const f = setup(), first = await f.wave()
  const old = first.nodes[0].execution!, update = f.session.update
  f.session.update = input => update(input.sessionID !== old.sessionID ? input : { ...input, metadata: { ...input.metadata, iolaus_dag_run: first.runID } })
  const second = await f.wave(first.runID)
  expect(second.nodes[0].status).toBe("failed")
  expect(second.nodes[1].status).toBe("completed")
  expect(second.nodes[0].runtime?.handoff?.phase).toBe("mutated")
  expect(second.nodes[0].error).toContain("nothing was replayed")
  expect(f.controller.sessionAssignment(old.sessionID, false)).toMatchObject({ runID: first.runID })
  expect(f.sessions.size).toBe(2)
  expect(f.prompts.filter(p => p.sessionID === old.sessionID)).toHaveLength(1)
})

test("a runner returning the previous execution without a verified handoff cannot redispatch it", async () => {
  const f = setup(), first = await f.wave()
  f.runner.start = input => Effect.succeed(input.reuseSession!.ref)
  const second = await f.wave(first.runID)
  expect(second.status).toBe("failed")
  expect(second.nodes.every(n => n.error?.includes("Unverified team session") && !n.execution)).toBe(true)
  expect(f.store.events(second.runID).some(event => event.type === "node.started")).toBe(false)
  for (const node of first.nodes) expect(f.controller.sessionAssignment(node.execution!.sessionID, false)).toMatchObject({ runID: first.runID })
  expect(f.prompts).toHaveLength(2)
  expect(f.changes).toEqual([])
})

test.each(["reserved", "mutated"])("recovery at the %s handoff never replays the previous wave", async phase => {
  const f = setup(), first = await f.wave()
  const entered = Promise.withResolvers<void>()
  f.teams.lead("owner", "team", { action: "send", to: "alice", text: "Follow up" })
  f.runner.start = input => Effect.gen(function* () {
    if (phase === "mutated") yield* input.reuseSession!.onMutationStarted!()
    entered.resolve()
    return yield* Effect.never
  })
  const next = await f.launch(first.runID, false, "alice")
  await entered.promise
  const starting = f.store.getRun(next.runID)!.nodes[0], ref = first.nodes[0].execution!
  expect(starting.execution).toBeUndefined()
  expect(starting.runtime?.handoff).toMatchObject({ phase, sourceSessionID: ref.sessionID, sourceToken: ref.identity!.token })
  const identity = { sessionID: ref.sessionID, runID: next.runID, nodeID: ref.nodeID, token: starting.runtime!.identity.token, directory: f.directory }
  expect((await Effect.runPromise(f.controller.activeChild(identity)))?.directoryDrift).toContain("handoff in progress")
  Effect.runSync(f.controller.close)
  let starts = 0
  f.runner.start = () => { starts++; return Effect.die("unexpected replay") }
  const restored = createDagController({ directory: f.directory, databasePath: f.databasePath, runner: f.runner })
  cleanup.push(() => Effect.runSync(restored.close))
  const settled = await Effect.runPromise(restored.wait(next.runID, "owner"))
  expect(settled.nodes[0].status).toBe("interrupted")
  expect(starts).toBe(0)
  expect(f.prompts).toHaveLength(2)
  expect(f.changes).toEqual([])
})
