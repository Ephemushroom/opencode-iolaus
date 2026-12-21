import { afterEach, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Scope } from "effect"
import { parseOptions } from "../src/config/options"
import { createDagController, type DagController } from "../src/dag/controller"
import { createOpenCodeDagRunner, initialMessageID } from "../src/dag/runner"
import type { DagNodeDefinition } from "../src/dag/types"
import { createSessionMemoryPolicy } from "../src/host/session-memory-policy"

const cleanup: (() => void)[] = []
afterEach(() => { while (cleanup.length) cleanup.pop()!() })
function temp() {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-memory-")))
  cleanup.push(() => rmSync(path, { recursive: true, force: true }))
  return path
}

type Info = { id: string; parentID?: string; fork?: unknown; agent: string; location: { directory: string; workspaceID?: string }; metadata?: Record<string, unknown> }
function install(policy: ReturnType<typeof createSessionMemoryPolicy>, controller: Pick<DagController, "sessionAssignment">) {
  const scope = Scope.makeUnsafe()
  const key = Symbol.for("opencode.session-memory-policy.v1")
  const registry: typeof globalThis & { [key]?: Set<(session: Info) => string | undefined> } = globalThis
  const previous = new Set(registry[key])
  Effect.runSync(Scope.provide(scope)(policy.register(controller)))
  const resolve = [...registry[key]!].find(fn => !previous.has(fn))!
  const close = () => Effect.runSync(Scope.close(scope, Exit.void))
  cleanup.push(close)
  return { resolve, close }
}

test("global opt-out is strict; native children use the current session, not metadata or agent-wide state", () => {
  expect(parseOptions({}).memoryPolicy).toBe(true)
  expect(parseOptions({ memoryPolicy: false }).memoryPolicy).toBe(false)
  for (const value of [null, 0, "off", {}]) expect(() => parseOptions({ memoryPolicy: value })).toThrow("memoryPolicy")
  const location = { directory: temp() }
  const { resolve, close } = install(createSessionMemoryPolicy(location), { sessionAssignment: () => undefined })
  const child = { id: "child", parentID: "parent", location, agent: "explore", metadata: { memory_policy: { version: 1, mode: "inherit" } } }
  for (const agent of ["explore", "librarian", "quick", "momus"]) expect(resolve({ ...child, agent })).toBe("isolated")
  for (const agent of ["oracle", "metis", "deep-low", "deep-high", "ultrabrain", "visual-engineering", "other"]) expect(resolve({ ...child, agent })).toBe("read-only")
  for (const agent of ["sisyphus", "atlas", "prometheus", "hephaestus"]) expect(resolve({ ...child, agent })).toBe("inherit")
  for (const parentID of [undefined, "", "  "]) expect(resolve({ ...child, parentID, metadata: { parentID: "spoof", owner_session_id: "spoof", memory_policy: { version: 1, mode: "isolated" } } })).toBe("inherit")
  expect(resolve({ ...child, location: { directory: temp() } })).toBeUndefined()
  expect(resolve({ ...child, location: { ...location, workspaceID: "other" } })).toBeUndefined()
  close()
  expect(resolve(child)).toBeUndefined()
  const broken = install(createSessionMemoryPolicy(location), { sessionAssignment: () => { throw new Error("unavailable") } })
  expect(broken.resolve({ ...child, parentID: undefined, metadata: { iolaus_dag_run: "run" } })).toBe("isolated")
})

const node = (id: string, agent: string, extra: Partial<DagNodeDefinition> = {}): DagNodeDefinition => ({ id, agent, model: "test/one", dependsOn: [], prompt: id, ...extra })

function fixture() {
  const directory = temp(), foreign = join(temp(), "target"), databasePath = join(directory, "state.db")
  mkdirSync(foreign)
  const policy = createSessionMemoryPolicy({ directory })
  const sessions = new Map<string, Info & { model: unknown; outcome: string }>()
  const created: (string | undefined)[] = [], turns: { session: Info; mode?: string }[] = []
  const session = {
    create: (input: Info & { model: unknown }) => Effect.sync(() => {
      const current = { ...input, outcome: "succeeded" }
      sessions.set(input.id, current)
      created.push(resolve(current))
      return current
    }),
    get: ({ sessionID }: { sessionID: string }) => Effect.succeed(sessions.get(sessionID)!),
    update: ({ sessionID, ...fields }: { sessionID: string }) => Effect.sync(() => { Object.assign(sessions.get(sessionID)!, fields) }),
    switchModel: ({ sessionID, model }: { sessionID: string; model: unknown }) => Effect.sync(() => { sessions.get(sessionID)!.model = model }),
    switchAgent: ({ sessionID, agent }: { sessionID: string; agent: string }) => Effect.sync(() => { sessions.get(sessionID)!.agent = agent }),
    move: ({ sessionID, directory }: { sessionID: string; directory: string }) => Effect.sync(() => { sessions.get(sessionID)!.location = { directory } }),
    wait: () => Effect.void, list: () => Effect.succeed({ data: [] }), interrupt: () => Effect.void,
    prompt: ({ sessionID }: { sessionID: string }) => Effect.sync(() => {
      const current = sessions.get(sessionID)!
      turns.push({ session: structuredClone(current), mode: resolve(current) })
      const meta = current.metadata!
      current.outcome = meta.iolaus_dag_node === "resume" && meta.iolaus_dag_attempt === 1 ? "failed" : "succeeded"
      meta.memory_policy = { version: 1, mode: "inherit" }
    }),
    context: ({ sessionID }: { sessionID: string }) => Effect.succeed([
      { type: "user", id: initialMessageID(String(sessions.get(sessionID)!.metadata!.iolaus_execution_token)) },
      { type: "assistant", content: [{ type: "text", text: "VERDICT: PASS" }] },
    ]),
  }
  const runner = createOpenCodeDagRunner({ location: { directory }, session, experimental: { generate: { text: () => Effect.succeed({ text: "VERDICT: PASS" }) } } } as never)
  const open = (path: string) => {
    const controller = createDagController({ directory: path, databasePath, runner, reserveSession: policy.reserveSession,
      resolveReferences: () => Effect.succeed([{ name: "target", path: foreign, source: { type: "local" } }]) })
    cleanup.push(() => Effect.runSync(controller.close))
    return controller
  }
  const controller = open(directory)
  const { resolve, close } = install(policy, controller)
  return { directory, databasePath, foreign, controller, resolve, close, open, created, turns, sessions }
}

test("dispatch, repeated same-agent review and late events bind the newest execution, never a copied hint", async () => {
  const f = fixture()
  const run = await Effect.runPromise(f.controller.create({ name: "roles", nodes: [
    node("work", "sisyphus"), node("audit", "sisyphus", { dependsOn: ["work"], review: true, reference: "target" }),
    node("fix", "oracle", { dependsOn: ["audit"], sessionFrom: "work" }),
    node("review", "oracle", { dependsOn: ["fix"], review: true, reference: "target" }),
    node("judge", "momus", { dependsOn: ["review"], kind: "judge" }),
  ] }, "owner"))
  const done = await Effect.runPromise(f.controller.wait(run.runID, "owner"))
  expect(done.status).toBe("completed")
  expect(f.created).toEqual(["inherit"])
  const expected = ["inherit", "isolated", "read-only", "isolated"]
  expect(f.turns.map(t => t.mode)).toEqual(expected)
  expect(f.turns.map(t => t.session.metadata!.memory_policy)).toEqual(expected.map(mode => ({ version: 1, mode })))
  expect(f.turns.every(t => !Object.hasOwn(t.session, "parentID"))).toBe(true)
  const latest = f.sessions.get(f.turns[0]!.session.id)!
  expect(latest.location.directory).toBe(f.foreign)
  expect(f.resolve(latest)).toBe("isolated")
  expect(f.resolve(f.turns[0]!.session)).toBe("isolated")
  const target = install(createSessionMemoryPolicy({ directory: f.foreign }), f.open(f.foreign))
  f.close()
  Effect.runSync(f.controller.close)
  expect(target.resolve(latest)).toBe("isolated")
  expect(target.resolve({ ...latest, id: "fork", fork: { sessionID: latest.id } })).toBe("inherit")
  expect(target.resolve({ ...latest, id: "forgery" })).toBe("inherit")
})

test("same-session fallback refreshes the hint, checks identity and ignores observed batches", async () => {
  const f = fixture()
  const run = await Effect.runPromise(f.controller.create({ name: "fallback", nodes: [node("resume", "deep-high", { fallbackModels: ["test/two"] })] }, "owner"))
  const done = await Effect.runPromise(f.controller.wait(run.runID, "owner"))
  expect(done.status).toBe("completed")
  expect(f.created).toEqual(["read-only"])
  expect(f.turns.map(t => t.mode)).toEqual(["read-only", "read-only"])
  const [old, current] = f.turns.map(t => t.session)
  expect(current.metadata!.memory_policy).toEqual({ version: 1, mode: "read-only" })
  expect(current.metadata!.iolaus_dag_attempt).toBe(2)
  expect(f.resolve(old)).toBe("isolated")
  expect(f.resolve(f.sessions.get(current.id)!)).toBe("read-only")
  for (const patch of [{ agent: "sisyphus" }, { location: { directory: f.foreign } }, { metadata: undefined }, ...["iolaus_dag_run", "iolaus_dag_node", "iolaus_dag_attempt", "iolaus_execution_token"].map(key => ({ metadata: { ...current.metadata, [key]: "bad" } }))]) {
    expect(f.resolve({ ...current, ...patch })).toBe("isolated")
  }
  const observed = await Effect.runPromise(f.controller.observe({ ownerSessionID: "owner", agent: "quick", sessionID: "native", title: "scan", prompt: "scan" }))
  await Effect.runPromise(f.controller.observed(observed.runID, observed.nodeID, { status: "completed", text: "done" }))
  expect(f.resolve({ ...current, id: "native", parentID: "owner", agent: "quick" })).toBe("isolated")
  expect(f.resolve({ ...current, id: "native", agent: "quick" })).toBe("inherit")
})

test("an unmarked loop reviewer overrides a primary, even at create time", async () => {
  const f = fixture()
  const run = await Effect.runPromise(f.controller.create({ name: "loop", nodes: [
    node("ticket", "atlas"), node("audit", "atlas", { dependsOn: ["ticket"], sessionFrom: false }),
  ], loop: { review: "audit", fix: "ticket", maxRounds: 2, executorPrompt: "fix", reviewerPrompt: "review", passIncludes: "VERDICT: PASS", failIncludes: "VERDICT: FAIL" } }, "owner"))
  expect((await Effect.runPromise(f.controller.wait(run.runID, "owner"))).status).toBe("completed")
  expect(f.created).toEqual(["inherit", "isolated"])
  expect(f.turns.map(t => t.mode)).toEqual(f.created)
  // Simulate a pre-index database with pre-policy Session.Info objects.
  const db = new Database(f.databasePath)
  try { db.run("DELETE FROM dag_session_dispatches") } finally { db.close() }
  for (const { session, mode } of f.turns) {
    const { memory_policy, ...legacy } = session.metadata!
    expect(f.resolve({ ...session, metadata: legacy })).toBe(mode)
    expect(f.resolve({ ...session, id: "copy", metadata: legacy })).toBe("inherit")
  }
})

test("a linked worktree uses the actual execution directory; retry cannot release the previous child", async () => {
  const f = fixture()
  const git = (...args: string[]) => execFileSync("git", args, { cwd: f.foreign, stdio: "ignore" })
  git("init", "-q", "-b", "main")
  git("-c", "user.name=QA", "-c", "user.email=qa@example.test", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "fixture")
  const run = await Effect.runPromise(f.controller.create({ name: "tree", nodes: [node("work", "oracle", { reference: "target", worktree: true })] }, "owner"))
  const done = await Effect.runPromise(f.controller.wait(run.runID, "owner"))
  expect(done.status).toBe("completed")
  expect(f.created).toEqual(["read-only"])
  const child = f.turns[0].session
  expect(child.location.directory).not.toBe(f.foreign)
  const alias = join(f.directory, "alias")
  symlinkSync(child.location.directory, alias, "dir")
  const target = install(createSessionMemoryPolicy({ directory: alias }), f.open(alias))
  expect(target.resolve(child)).toBe("read-only")
  expect(f.resolve({ ...child, location: { directory: alias } })).toBe("read-only")
  expect(f.resolve({ ...child, location: { directory: f.foreign } })).toBe("isolated")
  await Effect.runPromise(f.controller.retry(run.runID, "owner", "work"))
  expect((await Effect.runPromise(f.controller.wait(run.runID, "owner"))).status).toBe("completed")
  expect(f.turns[1].session.id).not.toBe(child.id)
  expect(target.resolve(child)).toBe("isolated")
  expect(f.resolve(child)).toBe("isolated")
  expect(f.resolve(f.turns[1].session)).toBe("read-only")
})
