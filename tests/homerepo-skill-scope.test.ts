import { afterEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { createDagController } from "../src/dag/controller"
import { runnerFromPromise } from "../src/dag/runner"
import { DagStore } from "../src/dag/store"
import type { DagNodeRecord } from "../src/dag/types"
import { inspectRepository } from "../src/homerepo/git"
import { createHomeSkillScope } from "../src/homerepo/skill-scope"
import { resolveHomePolicy } from "../src/config/home-policy"
import { parseHomeRepo } from "../src/config/options"
import { HomeRepoStore, type ReferenceObservation } from "../src/state/home-repo-store"

const cleanup: (() => void)[] = []
afterEach(() => { while (cleanup.length) cleanup.pop()!() })

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "home-scope-")))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, "home"), repo = join(root, "repo"), other = join(root, "other")
  for (const directory of [home, repo, other]) mkdirSync(directory)
  const databasePath = join(root, "state.db")
  const store = new HomeRepoStore(databasePath), dag = new DagStore(databasePath, home)
  cleanup.push(() => store.close(), () => dag.close())
  const controller = createDagController({ directory: repo, databasePath, runner: runnerFromPromise({
    async start() { throw Error("unexpected start") }, async wait() { throw Error("unexpected wait") }, async cancel() {},
  }) })
  cleanup.push(() => Effect.runSync(controller.close))
  const refs: ReferenceObservation[] = [{ name: "repo", path: repo, source: { type: "local" } }]
  store.syncReferences(home, refs, [], inspectRepository)
  const sessions = new Map<string, { id: string; location: { directory: string }; parentID?: string; metadata?: Record<string, unknown>; agent: string }>()
  function add(id: string, directory: string, parentID?: string, metadata?: Record<string, unknown>) {
    const session = { id, location: { directory }, parentID, metadata, agent: "atlas" }
    sessions.set(id, session)
    return session
  }
  const owner = add("owner", home)
  function dispatch(sessionID: string) {
    const definition = { id: "native", agent: "atlas", prompt: "work", dependsOn: [] }
    dag.createRun({ runID: `dispatch-${sessionID}`, ownerSessionID: "owner", name: "native", generation: 1,
      status: "running", fingerprint: sessionID, createdAt: 1, updatedAt: 1,
      nodes: [{ definition, status: "running", fingerprint: sessionID, attempt: 1, execution: { sessionID, nodeID: "native", attempt: 1 } }],
      definition: { name: "native", observed: true, nodes: [definition] } })
  }
  const host = { location: undefined as string | undefined, lists: 0 }
  const scope = createHomeSkillScope({
    session: { get: ({ sessionID }: { sessionID: string }) => Effect.succeed(sessions.get(sessionID)) },
  } as never, controller, store, (root) => root !== home && root !== other ? undefined : {
    list: () => {
      host.lists++
      return Effect.succeed({ location: { directory: host.location ?? root }, data: refs } as never)
    },
  }, (root, refs) => resolveHomePolicy(root, parseHomeRepo({}), refs).config.inheritSkills)
  return { root, home, repo, other, refs, store, host, dag, add, owner, dispatch, resolve: (id: string) => Effect.runPromise(scope(id)) }
}

test("dispatched skills honor the owner's local restriction, not the target's file", async () => {
  const f = fixture()
  f.add("child", f.repo, "owner")
  f.dispatch("child")
  const restrict = JSON.stringify({ homeRepo: { inheritSkills: false, repositories: {} } })
  writeFileSync(join(f.repo, "iolaus.json"), restrict)
  expect(await f.resolve("child")).toBe(f.home)
  writeFileSync(join(f.home, "iolaus.json"), restrict)
  expect(await f.resolve("child")).toBeUndefined()
  writeFileSync(join(f.home, "iolaus.json"), "{")
  expect(await f.resolve("child")).toBeUndefined()
})

test("a native dispatch cannot switch Homes when its owner moves, even before first discovery", async () => {
  const f = fixture()
  f.store.syncReferences(f.other, f.refs, [], inspectRepository)
  f.add("child", f.repo, "owner")
  f.add("nested", f.repo, "child")
  expect(await f.resolve("child")).toBeUndefined()
  f.dispatch("child")
  f.owner.location.directory = f.other
  expect(await f.resolve("nested")).toBeUndefined()
  f.owner.location.directory = f.home
  expect(await f.resolve("child")).toBe(f.home)
  f.owner.location.directory = f.other
  expect(await f.resolve("child")).toBeUndefined()
})

test("an exact local reference inside a checkout uses its nearest enclosing Git marker", async () => {
  const f = fixture(), nested = join(f.repo, "src")
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: f.repo })
  mkdirSync(nested)
  f.refs[0] = { ...f.refs[0], path: nested }
  f.store.syncReferences(f.home, f.refs, [], inspectRepository)
  expect(f.store.listReferences(f.home)[0].commonDir).toBe(join(f.repo, ".git"))
  f.add("child", nested, "owner")
  f.dispatch("child")
  expect(await f.resolve("child")).toBe(f.home)
  mkdirSync(join(nested, ".git"))
  expect(await f.resolve("child")).toBeUndefined()
})

test("native ancestry is bounded and requires a synchronized live local reference, never owner metadata", async () => {
  const f = fixture()
  const session = f.add("child", f.repo, undefined, { owner_session_id: "owner" })
  expect(await f.resolve("child")).toBeUndefined()
  session.parentID = "owner"
  f.dispatch("child")
  expect(await f.resolve("child")).toBe(f.home)
  f.add("nested", f.repo, "child")
  expect(await f.resolve("nested")).toBe(f.home)
  session.parentID = "nested"
  expect(await f.resolve("nested")).toBeUndefined()
  session.parentID = "missing"
  expect(await f.resolve("child")).toBeUndefined()
  for (let i = 1; i <= 9; i++) f.add(String(i), f.repo, i === 1 ? "owner" : String(i - 1))
  f.dispatch("1")
  expect(await f.resolve("8")).toBe(f.home)
  expect(await f.resolve("9")).toBeUndefined()
  const local = f.refs.pop()!
  expect(await f.resolve("8")).toBeUndefined()
  f.refs.push({ ...local, source: { type: "git" } })
  expect(await f.resolve("8")).toBeUndefined()
  f.refs[0] = local
  f.store.syncReferences(f.home, [], [], inspectRepository)
  expect(await f.resolve("8")).toBeUndefined()
})

test("linked worktrees must have a reciprocal Git registration", async () => {
  const f = fixture(), linked = join(f.root, "linked")
  const git = (...args: string[]) => execFileSync("git", args, { cwd: f.repo, stdio: "pipe" })
  git("init", "-q", "-b", "main")
  git("worktree", "add", "--orphan", "-b", "topic", linked)
  f.store.syncReferences(f.home, f.refs, [], inspectRepository)
  const child = f.add("child", linked, "owner")
  f.dispatch("child")
  expect(await f.resolve("child")).toBe(f.home)
  copyFileSync(join(linked, ".git"), join(f.other, ".git"))
  child.location.directory = f.other
  expect(await f.resolve("child")).toBeUndefined()
})

test("foreign Atlas Flow identity is rechecked for descendants and cannot fall back to native ancestry", async () => {
  const f = fixture()
  const identity = { agent: "atlas", model: "test/model", token: "current" }
  const definition = { id: "ticket", agent: identity.agent, model: identity.model, directory: f.repo, prompt: "work", dependsOn: [] }
  const node: DagNodeRecord = { definition, status: "running", attempt: 2, fingerprint: "ticket",
    execution: { identity, nodeID: definition.id, sessionID: "child", directory: f.repo, attempt: 2 },
    runtime: { identity, initial: "admitted", inputRevision: 0 } }
  for (const runID of ["flow", "observed", "finished", "handoff"]) {
    const record: DagNodeRecord = runID !== "handoff" ? node : { ...node, status: "starting", runtime: { ...node.runtime!, handoff: {
      sourceNodeID: "previous", sourceSessionID: "child", sourceToken: "previous", targetDirectory: f.repo, phase: "reserved" } } }
    f.dag.createRun({ runID, ownerSessionID: "owner", authorizedPlan: "plan", authorizedAtlasNodes: {}, name: runID, generation: 1,
      status: runID === "finished" ? "completed" : "running", fingerprint: runID, createdAt: 1, updatedAt: 1, nodes: [record],
      definition: { name: runID, nodes: [definition], ...(runID === "observed" ? { observed: true } : {}) } })
  }
  const metadata = { iolaus_dag_run: "flow", iolaus_dag_node: "ticket", iolaus_execution_token: "current", iolaus_dag_attempt: 2 }
  const child = f.add("child", f.repo, "owner", metadata)
  f.add("nested", f.repo, "child")
  expect(await f.resolve("child")).toBe(f.home)
  expect(await f.resolve("nested")).toBe(f.home)
  f.add("copy", f.repo, "owner", metadata)
  expect(await f.resolve("copy")).toBeUndefined()
  const intermediate = f.add("native", f.repo, "child", { ...metadata })
  f.add("leaf", f.repo, "native", { ...metadata }).agent = "quick"
  expect(await f.resolve("leaf")).toBe(f.home)
  for (const mismatch of [{ iolaus_dag_run: "other" }, { iolaus_dag_node: "other" }, { iolaus_execution_token: "old" }, { iolaus_dag_attempt: 1 }]) {
    intermediate.metadata = { ...metadata, ...mismatch }
    expect(await f.resolve("leaf")).toBeUndefined()
  }
  intermediate.metadata = undefined
  expect(await f.resolve("leaf")).toBeUndefined()
  intermediate.metadata = metadata
  for (const invalid of [{ iolaus_execution_token: "old" }, { iolaus_dag_attempt: 1 }, { iolaus_dag_node: undefined },
    { iolaus_dag_run: "observed" }, { iolaus_dag_run: "finished" }, { iolaus_dag_run: "handoff" }]) {
    child.metadata = { ...metadata, ...invalid }
    expect(await f.resolve("nested")).toBeUndefined()
    expect(await f.resolve("leaf")).toBeUndefined()
  }
  child.metadata = metadata
  child.agent = "quick"
  expect(await f.resolve("nested")).toBeUndefined()
  child.agent = "atlas"
  child.location.directory = f.other
  expect(await f.resolve("nested")).toBeUndefined()
})

test("a host that ignores the requested reference location fails closed, and unrelated checkouts are not listed", async () => {
  const f = fixture()
  f.add("child", f.repo, "owner")
  f.add("stray", f.other, "owner")
  f.dispatch("child")
  f.dispatch("stray")
  expect(await f.resolve("stray")).toBeUndefined()
  expect(f.host.lists).toBe(0)
  expect(await f.resolve("child")).toBe(f.home)
  f.host.location = f.other
  expect(await f.resolve("child")).toBeUndefined()
})

test("the first prompt window: a running child with a pending admission is inherited, a starting one without execution is not", async () => {
  const f = fixture()
  const identity = { agent: "quick", model: "test/model", token: "tok" }
  const definition = { id: "work", agent: "quick", model: "test/model", directory: f.repo, prompt: "work", dependsOn: [] }
  const base: DagNodeRecord = { definition, status: "running", attempt: 1, fingerprint: "work",
    execution: { identity, nodeID: "work", sessionID: "child", directory: f.repo, attempt: 1 },
    runtime: { identity, initial: "pending", inputRevision: 0 } }
  const create = (runID: string, record: DagNodeRecord) => f.dag.createRun({ runID, ownerSessionID: "owner", name: runID, generation: 1,
    status: "running", fingerprint: runID, createdAt: 1, updatedAt: 1, nodes: [record], definition: { name: runID, nodes: [definition] } })
  create("running", base)
  create("starting", { ...base, status: "starting", execution: undefined })
  const meta = (runID: string) => ({ iolaus_dag_run: runID, iolaus_dag_node: "work", iolaus_execution_token: "tok", iolaus_dag_attempt: 1 })
  const child = f.add("child", f.repo, "owner", meta("running"))
  child.agent = "quick"
  expect(await f.resolve("child")).toBe(f.home)
  child.metadata = meta("starting")
  expect(await f.resolve("child")).toBeUndefined()
})
