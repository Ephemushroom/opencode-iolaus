import { afterEach, expect, spyOn, test } from "bun:test"
import * as childProcess from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { createDagController } from "../src/dag/controller"
import { dagListView, dagView, registerDagRpc } from "../src/dag/register-rpc"
import { DagViewSchema, HomeRepoViewSchema, IOLAUS_DAG_RPC } from "../src/dag/rpc"
import { runnerFromPromise } from "../src/dag/runner"
import { DagStore } from "../src/dag/store"
import type { DagNodeRecord, DagRunRecord, PlanTargetManifest } from "../src/dag/types"
import { inspectRepository, inspectWorktreeAt } from "../src/homerepo/git"
import { buildHomeRepoView, unbindHomeRepoBinding } from "../src/homerepo/view"
import { HomeRepoStore, type WorktreeBinding } from "../src/state/home-repo-store"

const cleanup: (() => void)[] = []
afterEach(() => { while (cleanup.length) cleanup.pop()!() })
const git = (directory: string, ...args: string[]) => childProcess.execFileSync("git", args, { cwd: directory, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
const runner = runnerFromPromise({
  async start() { throw new Error("No runnable nodes in this fixture") },
  async wait() { throw new Error("No running nodes in this fixture") },
  async cancel() {},
})

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-home-rpc-")))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const homeRoot = join(root, "home"), mainRoot = join(root, "repo"), commonDir = join(mainRoot, ".git")
  const containerDir = join(root, "repo-wt"), databasePath = join(root, "state.db")
  mkdirSync(homeRoot); mkdirSync(mainRoot)
  const store = new HomeRepoStore(databasePath)
  cleanup.push(() => store.close())
  const config = { homeRoot, repoRoot: mainRoot, prodBranch: "main", integrationBranch: "dev", containerDir }
  const references = [{ name: "repo", path: mainRoot, source: { type: "local" as const } }]
  const options = { homeRoot, enabled: true, store, repositories: [config] }
  return { root, homeRoot, mainRoot, commonDir, containerDir, databasePath, store, config, references, options }
}

function node(id: string, directory?: string): DagNodeRecord {
  return { definition: { id, agent: "atlas", model: "test/model", prompt: "Work", dependsOn: [], ...(directory ? { directory } : {}) },
    fingerprint: id, status: "completed", attempt: 1 }
}

function run(runID: string, nodes: DagNodeRecord[] = []): DagRunRecord {
  return { runID, ownerSessionID: "owner", name: runID, generation: 1, status: "completed", fingerprint: runID,
    createdAt: 1, updatedAt: 1, nodes, definition: { name: runID, nodes: nodes.map((entry) => entry.definition) } }
}

function controllerFor(fixtureData: ReturnType<typeof fixture>) {
  const controller = createDagController({ directory: fixtureData.homeRoot, databasePath: fixtureData.databasePath, runner })
  cleanup.push(() => Effect.runSync(controller.close))
  return controller
}

function seedBinding(fixtureData: ReturnType<typeof fixture>, scopeKey: string, boundPath: string): WorktreeBinding {
  const live = inspectWorktreeAt(boundPath, false)!
  const binding: WorktreeBinding = { homeRoot: fixtureData.homeRoot, commonDir: fixtureData.commonDir, scopeKind: "task", scopeKey,
    boundPath, branch: live.branch!, worktreeGitDir: live.worktreeGitDir, boundBySession: "owner", boundAt: 1 }
  fixtureData.store.upsertBinding(binding)
  return binding
}

function gitFixture() {
  const fixtureData = fixture()
  const { mainRoot, containerDir, store, homeRoot, references, config } = fixtureData
  git(mainRoot, "init", "-q", "-b", "main")
  writeFileSync(join(mainRoot, "tracked.txt"), "initial\n")
  git(mainRoot, "add", ".")
  git(mainRoot, "-c", "user.name=QA", "-c", "user.email=qa@example.test", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture")
  const baseOid = git(mainRoot, "rev-parse", "HEAD")
  git(mainRoot, "update-ref", "refs/remotes/origin/main", baseOid)
  git(mainRoot, "switch", "-c", "feature/main")
  git(mainRoot, "-c", "user.name=QA", "-c", "user.email=qa@example.test", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "ahead")
  const linked = join(containerDir, "clean"), outside = join(fixtureData.root, "outside")
  git(mainRoot, "worktree", "add", "-b", "task/clean", linked, baseOid)
  git(mainRoot, "worktree", "add", "-b", "task/outside", outside, baseOid)
  writeFileSync(join(mainRoot, "tracked.txt"), "dirty\n")
  store.syncReferences(homeRoot, references, [config], inspectRepository)
  return { ...fixtureData, linked, outside, baseOid }
}

test("DagView summary is SQLite-only, home-scoped and omitted without local references or when disabled", async () => {
  const fixtureData = fixture(), { root, homeRoot, mainRoot, commonDir, store, references, options } = fixtureData
  const controller = controllerFor(fixtureData)
  expect((await Effect.runPromise(dagView(controller, "owner", undefined, undefined, options)))).not.toHaveProperty("homeRepo")
  store.syncReferences(homeRoot, references, [], () => ({ mainRoot, commonDir }))
  const binding: WorktreeBinding = { homeRoot, commonDir, scopeKind: "session", scopeKey: "owner", boundPath: mainRoot,
    branch: "main", worktreeGitDir: commonDir, boundBySession: "owner", boundAt: 1 }
  store.upsertBinding(binding)
  store.syncReferences(join(root, "other-home"), references, [], () => ({ mainRoot, commonDir }))
  const alias = join(root, "alias")
  symlinkSync(homeRoot, alias)
  const bin = join(root, "bin"), called = join(root, "git-called")
  mkdirSync(bin)
  writeFileSync(join(bin, "git"), `#!/bin/sh\nprintf called > '${called}'\nexit 1\n`)
  chmodSync(join(bin, "git"), 0o755)
  const previous = process.env.PATH
  process.env.PATH = bin
  try {
    const sync = { listStatus: "ok" as const, refresh: () => { throw new Error("Snapshot must not refresh Git") } }
    expect(store.homeSummary(alias)).toEqual({ references: 1, bindings: 1 })
    const view = await Effect.runPromise(dagView(controller, "owner", undefined, undefined, { ...options, sync }))
    expect(DagViewSchema.parse(view).homeRepo).toEqual({ references: 1, bindings: 1 })
    expect((await Effect.runPromise(dagListView(controller, "owner", undefined, options))).homeRepo).toEqual(view.homeRepo)
    expect(await Effect.runPromise(dagView(controller, "owner"))).not.toHaveProperty("homeRepo")
    expect(await Effect.runPromise(dagView(controller, "owner", undefined, undefined, { ...options, enabled: false }))).not.toHaveProperty("homeRepo")
    expect(existsSync(called)).toBe(false)
  } finally { process.env.PATH = previous }
  store.syncReferences(homeRoot, [], [], () => undefined)
  expect(store.homeSummary(homeRoot)).toBeUndefined()
  expect(store.listBindings(homeRoot)).toHaveLength(1)
})

test("snapshot and overview project authorized plan targets by ticket and directory alongside creation provenance", async () => {
  const fixtureData = fixture(), { homeRoot, root, databasePath, store } = fixtureData
  const borrowed: PlanTargetManifest = { commonDir: join(root, "borrowed/.git"), directory: join(root, "borrowed"),
    workingDirectory: join(root, "borrowed/nested"), ownership: "borrowed", cleanupEligible: false, ticketIDs: ["1"], selectors: {},
    baseRef: "origin/main", reviewBaseOid: "a".repeat(40), prBaseBranch: "main" }
  const created: PlanTargetManifest = { ...borrowed, commonDir: join(root, "created/.git"), directory: join(root, "created"),
    workingDirectory: undefined, ownership: "created", cleanupEligible: true, ticketIDs: ["2"], baseRef: "origin/dev", prBaseBranch: "dev" }
  const current: PlanTargetManifest = { commonDir: join(root, "current/.git"), directory: join(root, "current"), ownership: "current",
    cleanupEligible: false, ticketIDs: ["3"], selectors: {} }
  const nodes = [node("t1"), { ...node("t2"), execution: { nodeID: "t2", attempt: 1, sessionID: "child",
    createdFromRef: "origin/dev", createdFromOid: "b".repeat(40) } }, node("review", borrowed.workingDirectory),
    node("pr", created.directory), node("t3"), node("unmatched", homeRoot)]
  const dagStore = new DagStore(databasePath, homeRoot)
  dagStore.createRun({ ...run("authorized", nodes), authorizedPlan: "plan", authorizedAtlasNodes: {} })
  dagStore.createRun(run("ordinary", [node("t1")]))
  store.savePlanTargets("authorized", [borrowed, created, current].map((target) => ({ commonDir: target.commonDir, target })))
  store.savePlanTargets("ordinary", [{ commonDir: borrowed.commonDir, target: borrowed }])
  dagStore.close()
  const controller = controllerFor(fixtureData)
  const previous = process.env.PATH
  process.env.PATH = ""
  try {
    for (const view of [await Effect.runPromise(dagView(controller, "owner")), await Effect.runPromise(dagListView(controller, "owner"))]) {
      expect(JSON.parse(JSON.stringify(view))).toStrictEqual(view)
      const projected = DagViewSchema.parse(view).runs.find((item) => item.runID === "authorized")!.nodes
      expect(projected[0].planTarget).toEqual({ ownership: "borrowed", cleanupEligible: false, baseRef: "origin/main", reviewBaseOid: borrowed.reviewBaseOid, prBaseBranch: "main" })
      expect(projected[1]).toMatchObject({ createdFromRef: "origin/dev", createdFromOid: "b".repeat(40),
        planTarget: { ownership: "created", cleanupEligible: true, baseRef: "origin/dev", prBaseBranch: "dev", reviewBaseOid: borrowed.reviewBaseOid } })
      expect(projected[2].planTarget).toEqual(projected[0].planTarget)
      expect(projected[3].planTarget).toEqual(projected[1].planTarget)
      expect(projected[4].planTarget).toEqual({ ownership: "current", cleanupEligible: false })
      expect(projected[5]).not.toHaveProperty("planTarget")
      expect(view.runs.find((item) => item.runID === "ordinary")!.nodes[0]).not.toHaveProperty("planTarget")
    }
    expect(controller.planTargets!("authorized")).toHaveLength(3)
  } finally { process.env.PATH = previous }
  await Effect.runPromise(controller.close)
  expect(controller.planTargets!("authorized")).toEqual([])
})

test("separate Git directory preserves main and linked rows in preview and full health", async () => {
  const f = fixture()
  git(f.mainRoot, "init", "-q", "-b", "main", "--separate-git-dir", join(f.root, "metadata"))
  git(f.mainRoot, "-c", "user.name=QA", "-c", "user.email=qa@example.test", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "initial")
  const linked = join(f.containerDir, "one")
  git(f.mainRoot, "worktree", "add", "-b", "task/one", linked)
  writeFileSync(join(linked, "dirty.txt"), "change")
  f.store.syncReferences(f.homeRoot, f.references, [f.config], inspectRepository)
  for (const preview of [true, false]) {
    const view = await Effect.runPromise(buildHomeRepoView({ ...f.options, preview }))
    const repo = view.repositories[0]
    expect(repo.error).toBeUndefined()
    expect(repo.worktrees.map(tree => [tree.role, tree.branch])).toEqual([["main", "main"], ["linked", "task/one"]])
    expect(repo.worktrees[1].dirtyCount).toBe(preview ? undefined : 1)
  }
})

test("cached checkout without Git metadata never lists its parent repository", async () => {
  const f = gitFixture()
  git(f.root, "init", "-q", "-b", "parent")
  renameSync(f.commonDir, join(f.root, "old-metadata"))
  for (const preview of [true, false]) {
    const view = await Effect.runPromise(buildHomeRepoView({ ...f.options, preview }))
    expect(view.repositories[0].error).toContain("Not a Git repository")
    expect(view.repositories[0].worktrees).toEqual([])
  }
})

test("cold preview lists real rows asynchronously without refreshing or guessing binding health", async () => {
  const f = gitFixture()
  seedBinding(f, "live", f.linked)
  let refreshes = 0
  const sync = { listStatus: "unavailable" as const, refresh: () => Effect.sync(() => { refreshes++; return [] }) }
  const input = IOLAUS_DAG_RPC.methods.homeRepo.input.parse({ sessionID: "owner", preview: true })
  // Observe the real asynchronous Git read: a fast child can finish before a zero-delay timer.
  const asyncGit = spyOn(childProcess, "execFile")
  cleanup.push(() => asyncGit.mockRestore())
  const view = await Effect.runPromise(buildHomeRepoView({ ...f.options, sync, preview: input.preview }))
  expect(asyncGit).toHaveBeenCalledWith("git", expect.arrayContaining(["worktree", "list"]),
    expect.objectContaining({ cwd: f.mainRoot }), expect.any(Function))
  expect(refreshes).toBe(0)
  expect(HomeRepoViewSchema.parse(view)).toMatchObject({ syncStatus: "unavailable", repositories: [{ staleBindings: [] }] })
  const trees = view.repositories[0].worktrees
  expect(trees.find(tree => tree.path === f.linked)).toMatchObject({ branch: "task/clean", bindings: [] })
  for (const tree of trees) {
    expect(tree).not.toHaveProperty("dirtyCount")
    expect(tree).not.toHaveProperty("mergedInProd")
  }
})

test("automatic health reuses only a populated, available registry; explicit refresh always synchronizes", async () => {
  const f = gitFixture()
  let refreshes = 0
  const sync = { listStatus: "ok" as const, refresh: () => Effect.sync(() => { refreshes++; return [] }) }
  const input = IOLAUS_DAG_RPC.methods.homeRepo.input.parse({ sessionID: "owner", cachedRegistry: true })
  const options = { ...f.options, sync, cachedRegistry: input.cachedRegistry }
  const view = await Effect.runPromise(buildHomeRepoView(options))
  expect(view.repositories[0].mainDirtyCount).toBe(1)
  expect(refreshes).toBe(0)
  await Effect.runPromise(buildHomeRepoView({ ...f.options, sync }))
  expect(refreshes).toBe(1)
  await Effect.runPromise(buildHomeRepoView({ ...options, sync: { ...sync, listStatus: "unavailable" } }))
  expect(refreshes).toBe(2)
  f.store.syncReferences(f.homeRoot, [], [], inspectRepository)
  await Effect.runPromise(buildHomeRepoView(options))
  expect(refreshes).toBe(3)
})

test("live Git view joins clean, dirty, outside, deleted and switched worktrees with bindings and active claims", async () => {
  const fixtureData = gitFixture(), { mainRoot, linked, outside, containerDir, store, homeRoot, commonDir, databasePath, options } = fixtureData
  seedBinding(fixtureData, "live", linked)
  const deleted = join(containerDir, "deleted"), switched = join(containerDir, "switched")
  git(mainRoot, "worktree", "add", "-b", "task/deleted", deleted, "main")
  git(mainRoot, "worktree", "add", "-b", "task/switched", switched, "main")
  seedBinding(fixtureData, "deleted", deleted)
  seedBinding(fixtureData, "switched", switched)
  rmSync(deleted, { recursive: true, force: true })
  git(switched, "switch", "-c", "task/replacement")
  const dagStore = new DagStore(databasePath, homeRoot)
  dagStore.createRun({ ...run("active"), status: "paused" })
  dagStore.createRun(run("finished"))
  dagStore.close()
  store.reservePlanClaims([{ claimID: "active", homeRoot, commonDir, targetPath: linked, plan: "active-plan" }], 10)
  store.activatePlanClaims(["active"], "active", 11)
  store.reservePlanClaims([{ claimID: "finished", homeRoot, commonDir, targetPath: outside, plan: "finished-plan" }], 12)
  store.activatePlanClaims(["finished"], "finished", 13)
  store.reservePlanClaims([{ claimID: "preparing", homeRoot, commonDir, targetPath: switched, plan: "preparing-plan" }], 14)
  const view = await Effect.runPromise(buildHomeRepoView(options))
  expect(JSON.parse(JSON.stringify(view))).toStrictEqual(view)
  expect(HomeRepoViewSchema.parse(JSON.parse(JSON.stringify(view)))).toStrictEqual(view)
  expect(view).toMatchObject({ homeRoot, isHomeRepo: true, syncStatus: "ok" })
  const repo = view.repositories[0]
  expect(repo).toMatchObject({ alias: "repo", prodBranch: "main", integrationBranch: "dev", mainBranch: "feature/main", mainOffProd: true, mainDirtyCount: 1 })
  expect(repo.worktrees.find((tree) => tree.path === mainRoot)).toMatchObject({ role: "main", dirtyCount: 1, mergedInProd: false })
  expect(repo.worktrees.find((tree) => tree.path === linked)).toMatchObject({ role: "linked", dirtyCount: 0, outsideContainer: false, mergedInProd: true,
    bindings: [{ scopeKey: "live", stale: false }], claims: [{ plan: "active-plan", status: "active", homeRoot }] })
  expect(repo.worktrees.find((tree) => tree.path === outside)).toMatchObject({ outsideContainer: true, claims: [] })
  expect(repo.worktrees.find((tree) => tree.path === deleted)).toMatchObject({ missing: true, bindings: [] })
  expect(repo.worktrees.find((tree) => tree.path === switched)).toMatchObject({ branch: "task/replacement", bindings: [], claims: [{ status: "preparing" }] })
  expect(repo.staleBindings.map((binding) => [binding.scopeKey, binding.stale])).toEqual([["deleted", true], ["switched", true]])
  expect(store.listActiveClaims().map((claim) => claim.claimID)).toEqual(["preparing", "active"])
  expect(store.listActiveClaims([`${commonDir}/../.git`])).toHaveLength(2)
  expect(store.listActiveClaims([])).toEqual([])
  expect(store.listActiveClaims([join(homeRoot, ".git")])).toEqual([])
  const clean = await Effect.runPromise(buildHomeRepoView({ ...options, includeDirty: false }))
  expect(clean.repositories[0]).not.toHaveProperty("mainDirtyCount")
  for (const tree of clean.repositories[0].worktrees) expect(tree).not.toHaveProperty("dirtyCount")
  git(mainRoot, "switch", "--detach")
  expect((await Effect.runPromise(buildHomeRepoView(options))).repositories[0]).toMatchObject({ mainOffProd: true })
})

test("view degrades on sync or repository failure, omits missing production ancestry and preserves sorting", async () => {
  const fixtureData = gitFixture(), { options, store, homeRoot, mainRoot, root, references, config } = fixtureData
  const gone = join(root, "gone")
  store.ensureRepository(homeRoot, { mainRoot: gone, commonDir: join(gone, ".git") })
  const sync = { listStatus: "unavailable" as const, refresh: () => Effect.fail(new Error("Offline registry")) }
  git(mainRoot, "update-ref", "-d", "refs/remotes/origin/main")
  const view = await Effect.runPromise(buildHomeRepoView({ ...options, sync }))
  expect(view.syncStatus).toBe("unavailable")
  expect(view.repositories.map((repo) => repo.alias ?? repo.mainRoot.split("/").at(-1))).toEqual(["gone", "repo"])
  expect(view.repositories[0].error).toContain("Not a Git repository")
  expect(view.repositories[1].worktrees).toHaveLength(3)
  for (const tree of view.repositories[1].worktrees) expect(tree).not.toHaveProperty("mergedInProd")
  expect(HomeRepoViewSchema.parse(JSON.parse(JSON.stringify(view)))).toStrictEqual(view)
  let refreshes = 0
  const restored = { listStatus: "unavailable" as const, refresh: () => Effect.sync(() => { refreshes++; return [] }) }
  expect((await Effect.runPromise(buildHomeRepoView({ ...options, sync: restored }))).syncStatus).toBe("ok")
  for (const extra of [{ enabled: false }, { store: undefined }]) {
    expect(await Effect.runPromise(buildHomeRepoView({ ...options, sync: restored, ...extra }))).toMatchObject({ isHomeRepo: false, syncStatus: "disabled", repositories: [] })
  }
  expect(refreshes).toBe(1)
  store.syncReferences(homeRoot, references.map((reference) => ({ ...reference, source: { type: "git" } })), [config], inspectRepository)
  expect(await Effect.runPromise(buildHomeRepoView(options))).toMatchObject({ isHomeRepo: false, repositories: [] })
})

test("Worktrees RPC checks policy again before unbinding a cached row", async () => {
  const f = gitFixture(), binding = seedBinding(f, "guarded", f.linked)
  const input = { sessionID: "owner", commonDir: f.commonDir, scopeKind: binding.scopeKind, scopeKey: binding.scopeKey,
    expectedPath: binding.boundPath, expectedBranch: binding.branch }
  let invalid = true
  const sync = { listStatus: "ok" as const, refresh: () => invalid ? Effect.fail(new Error("invalid iolaus.json")) : Effect.succeed(f.references) }
  type Handlers = { homeRepoUnbind: (args: typeof input, call: { error: (code: string, reason: string) => Error }) => Effect.Effect<unknown, Error> }
  let handlers!: Handlers
  const rpc = { register: (_schema: unknown, methods: Handlers) => { handlers = methods; return Effect.void } }
  await Effect.runPromise(Effect.scoped(registerDagRpc({ rpc } as never, controllerFor(f), undefined, { ...f.options, sync })))
  const unbind = () => Effect.runPromise(handlers.homeRepoUnbind(input, { error: (_, reason) => new Error(reason) }))
  await expect(unbind()).rejects.toThrow("invalid iolaus.json")
  expect(f.store.findBinding(binding)).toEqual(binding)
  invalid = false
  await unbind()
  expect(f.store.findBinding(binding)).toBeUndefined()
  expect(existsSync(f.linked)).toBe(true)
})

test("Home Repo unbind requires exact scope, canonical path and branch and never deletes a worktree", () => {
  const fixtureData = gitFixture(), { store, homeRoot, linked, root, commonDir } = fixtureData
  const binding = seedBinding(fixtureData, "unbind", linked)
  const input = { commonDir, scopeKind: binding.scopeKind, scopeKey: binding.scopeKey, expectedPath: linked, expectedBranch: binding.branch }
  expect(() => unbindHomeRepoBinding(store, homeRoot, { ...input, expectedPath: root })).toThrow("binding_mismatch")
  expect(() => unbindHomeRepoBinding(store, homeRoot, { ...input, expectedBranch: "wrong" })).toThrow("binding_mismatch")
  expect(() => unbindHomeRepoBinding(store, root, input)).toThrow("binding_not_found")
  expect(store.findBinding(binding)).toEqual(binding)
  const alias = join(root, "alias")
  symlinkSync(linked, alias)
  unbindHomeRepoBinding(store, homeRoot, { ...input, expectedPath: alias })
  expect(store.findBinding(binding)).toBeUndefined()
  expect(inspectWorktreeAt(linked, false)?.branch).toBe(binding.branch)
  expect(() => unbindHomeRepoBinding(store, homeRoot, input)).toThrow("binding_not_found")
  expect(IOLAUS_DAG_RPC.id).toBe("iolaus-dag")
  expect(IOLAUS_DAG_RPC.methods.homeRepo.input.safeParse({ sessionID: "owner", includeDirty: false }).success).toBe(true)
  expect(IOLAUS_DAG_RPC.methods.homeRepoUnbind.input.safeParse({ sessionID: "owner", ...input }).success).toBe(true)
  expect(IOLAUS_DAG_RPC.methods.homeRepoUnbind.input.safeParse({ sessionID: "owner", ...input, homeRoot: root }).success).toBe(false)
})

test("on-demand view projects sets, drift, home-scoped tags, jj and effective Worktrunk readiness without zero defaults", async () => {
  const f = gitFixture()
  const binding = seedBinding(f, "rollout", f.linked)
  f.store.reserveWorktreeSet({ setID: "set", homeRoot: f.homeRoot, taskKey: "rollout", branch: binding.branch, createdBySession: "owner" }, [{
    creationID: "creation", commonDir: f.commonDir, targetPath: f.linked, branch: binding.branch,
    ownerKind: "manual", ownerKey: "rollout", requestedBaseRef: "origin/main", baseOid: f.baseOid,
  }])
  f.store.markCreationCreated("creation", binding.worktreeGitDir)
  f.store.activateWorktreeSet("set", [binding])
  mkdirSync(join(f.mainRoot, ".jj"))
  writeFileSync(join(f.mainRoot, ".worktreeinclude"), "node_modules\n")
  const worktrunk = { binary: { path: "/unused/wt", version: "0.84.0", supportsCopyIgnoredJson: true },
    config: { mode: "copy-ignored" as const, requireInclude: true, timeoutMs: 60000 } }
  const options = { ...f.options, worktrunk, repositories: [{ ...f.config, tags: ["api"] }, { ...f.config, homeRoot: f.root, tags: ["wrong-home"] }] }
  const view = await Effect.runPromise(buildHomeRepoView(options))
  expect(HomeRepoViewSchema.parse(view)).toStrictEqual(view)
  expect(JSON.parse(JSON.stringify(view))).toStrictEqual(view)
  expect(view.repositories[0]).toMatchObject({ tags: ["api"], colocatedJj: true, worktrunkReady: true })
  expect(view.repositories[0].worktrees.find(wt => wt.path === f.mainRoot)).toMatchObject({ ahead: 1 })
  const linked = view.repositories[0].worktrees.find(wt => wt.path === f.linked)!
  expect(linked.worktreeSet).toBe("rollout")
  expect(linked).not.toHaveProperty("ahead")
  expect(linked).not.toHaveProperty("behind")
  git(f.mainRoot, "update-ref", "refs/remotes/origin/main", git(f.mainRoot, "rev-parse", "HEAD"))
  const behind = await Effect.runPromise(buildHomeRepoView(options))
  expect(behind.repositories[0].worktrees.find(wt => wt.path === f.linked)).toMatchObject({ behind: 1 })
  for (const override of [
    { worktrunk: { config: worktrunk.config } },
    { worktrunk: { ...worktrunk, config: { ...worktrunk.config, mode: "off" as const } } },
    { repositories: [{ ...f.config, worktrunk: false as const }] },
  ]) expect((await Effect.runPromise(buildHomeRepoView({ ...options, ...override }))).repositories[0]).not.toHaveProperty("worktrunkReady")
  expect((await Effect.runPromise(buildHomeRepoView({ ...options,
    worktrunk: { ...worktrunk, config: { ...worktrunk.config, mode: "off" } },
    repositories: [{ ...f.config, worktrunk: "copy-ignored" }],
  }))).repositories[0].worktrunkReady).toBe(true)
  rmSync(join(f.mainRoot, ".jj"), { recursive: true })
  rmSync(join(f.mainRoot, ".worktreeinclude"))
  const plain = (await Effect.runPromise(buildHomeRepoView({ ...f.options, worktrunk }))).repositories[0]
  for (const field of ["tags", "colocatedJj", "worktrunkReady"]) expect(plain).not.toHaveProperty(field)
}, 30000)
