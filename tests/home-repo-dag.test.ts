import { afterEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Effect, Stream } from "effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import { createDagController, type DagControllerOptions } from "../src/dag/controller"
import { parseOptions } from "../src/config/options"
import { resolveDirectories, type DagReference } from "../src/dag/directory"
import { fingerprint, fingerprintNodes, graphFingerprint, nodeFingerprint } from "../src/dag/fingerprint"
import { compileFlowInput } from "../src/dag/compile"
import { flowAmendSchema, flowDefinitionSchema, flowInputSchema, flowNodeSchema } from "../src/dag/flow-schema"
import { HomeRepoStore } from "../src/state/home-repo-store"
import { validateDefinition } from "../src/dag/graph"
import { createHostPromptObserver } from "../src/dag/host-prompts"
import { promiseController } from "../src/dag/promise"
import { dagView } from "../src/dag/register-rpc"
import { DagViewSchema } from "../src/dag/rpc"
import { createOpenCodeDagRunner, runnerFromPromise, type DagRunnerStart } from "../src/dag/runner"
import { DagStore } from "../src/dag/store"
import { ensureWorktree, gitWorktreeMeta, sameRepository } from "../src/dag/worktree"
import type { DagDefinition, DagNodeDefinition } from "../src/dag/types"
import { formatDisplayPath, nodeCardLocation, nodeDetailLocation, nodeLocationLabel } from "../src/tui/view"
import { expandTemplate } from "../src/dag/templates"
import type { WorktreeHydrator } from "../src/homerepo/worktrunk"

const cleanup: (() => void)[] = []
afterEach(() => { while (cleanup.length) cleanup.pop()!() })
const git = (directory: string, ...args: string[]) => execFileSync("git", args, { cwd: directory, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
function fixture() {
  const parent = join(process.cwd(), ".iolaus/evidence")
  mkdirSync(parent, { recursive: true })
  const root = realpathSync(mkdtempSync(join(parent, "home-repo-unit-")))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const repos = ["home", "repo-a", "repo-b", "outside"].map((name) => {
    const path = join(root, name)
    mkdirSync(path)
    git(path, "init", "-q", "-b", "main")
    writeFileSync(join(path, "file.txt"), name)
    git(path, "add", ".")
    git(path, "-c", "user.name=QA", "-c", "user.email=qa@example.test", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture")
    return path
  })
  const [home, repoA, repoB, outside] = repos
  const references: DagReference[] = [repoA, repoB].map((path, index) => ({ name: `repo-${index ? "b" : "a"}`, path, source: { type: "local" } }))
  return { root, home, repoA, repoB, outside, references, databasePath: join(root, "state.db") }
}
const node = (id: string, extra: Partial<DagNodeDefinition> = {}): DagNodeDefinition => ({ id, agent: "quick", model: "test/model", prompt: id, dependsOn: [], ...extra })
const definition = (nodes: DagNodeDefinition[], extra: Partial<DagDefinition> = {}): DagDefinition => ({ name: "Home Repo", nodes, ...extra })

function pinnedFixture(hydrateWorktree?: WorktreeHydrator) {
  const f = fixture(), repo = f.repoA, main = git(repo, "rev-parse", "HEAD")
  git(repo, "update-ref", "refs/remotes/origin/main", main)
  git(repo, "switch", "-c", "feature/current")
  git(repo, "-c", "user.name=QA", "-c", "user.email=qa@example.test", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "feature only")
  writeFileSync(join(repo, "file.txt"), "unfinished work")
  const store = new HomeRepoStore(f.databasePath)
  cleanup.push(() => store.close())
  const prompts: string[] = [], sessions = new Map<string, Record<string, unknown>>()
  const native = createOpenCodeDagRunner({ location: { directory: f.home }, experimental: { generate: { text: () => Effect.succeed({ text: "VERDICT: PASS" }) } }, session: {
    create: (input: Record<string, unknown>) => { const session = { ...input, id: `ses_${sessions.size}` }; sessions.set(session.id, session); return Effect.succeed(session) },
    get: ({ sessionID }: { sessionID: string }) => Effect.succeed(sessions.get(sessionID)),
    prompt: ({ text }: { text: string }) => Effect.sync(() => { prompts.push(text) }),
  } } as never, undefined, { hydrateWorktree })
  const runner = { ...native, wait: () => Effect.succeed({ payload: "VERDICT: PASS" }) }
  return { ...f, repo, main, feature: git(repo, "rev-parse", "HEAD"), store, runner, prompts }
}

test("Flow checks metadata permissions before fetching, and an implicit pin cannot follow a repository move", async () => {
  const f = pinnedFixture(), origin = join(f.root, "origin.git")
  git(f.root, "clone", "--bare", f.repo, origin)
  git(f.repo, "remote", "add", "origin", origin)
  let allowed = false
  const baselineRepositories = parseOptions({ homeRepo: { baseline: true, homes: [{ root: f.home, repositories: [{ path: f.repo, prodBranch: "main" }] }] } }).homeRepo.repositories
  const host = controller(f, { runner: f.runner, baselineRepositories, baselineAccess: () => Effect.succeed(() => allowed) })
  const spec = definition([node("hold", { kind: "gate", agent: undefined, model: undefined }), node("work", { worktree: true, dependsOn: ["hold"] })], { reference: "repo-a" })
  await expect(host.api.create(spec, "owner")).rejects.toThrow("edit permission")
  expect(f.store.baseline(join(f.repo, ".git"), "main")).toBeNull()
  allowed = true
  const { runID } = await host.api.create(spec, "owner")
  expect((await host.api.node(runID, "owner", "work")).definition.basePin?.implicit).toBe(true)
  await host.api.amend(runID, "owner", { ...spec, reference: "repo-b" })
  expect((await host.api.node(runID, "owner", "work")).definition.basePin).toBeUndefined()
  await host.api.cancel(runID, "owner")
}, 15000)

test("automatic team pins share a verified head, retain it offline and reject a new offline Flow", async () => {
  const f = pinnedFixture(), origin = join(f.root, "origin.git"), trace = join(f.root, "git.trace")
  git(f.root, "clone", "--bare", f.repo, origin)
  git(f.repo, "remote", "add", "origin", origin)
  const baselineRepositories = parseOptions({ homeRepo: { baseline: true, homes: [{ root: f.home, repositories: [{ path: f.repo, prodBranch: "main" }] }] } }).homeRepo.repositories
  const host = controller(f, { runner: f.runner, baselineRepositories, defaultModel: () => "test/model" })
  const spec = expandTemplate({ template: "team", task: "test baseline", reference: "repo-a", gate: false })
  const prior = process.env.GIT_TRACE
  process.env.GIT_TRACE = trace
  try {
    const run = await host.api.create(spec, "owner")
    const pinned = run.nodes.filter(n => n.definition.worktree)
    expect(pinned.length).toBeGreaterThan(1)
    expect(pinned.every(n => n.definition.basePin?.oid === f.main)).toBe(true)
    expect(readFileSync(trace, "utf8").match(/built-in: git fetch /g)).toHaveLength(1)
    git(f.repo, "remote", "set-url", "origin", `${origin}.missing`)
    expect((await host.api.wait(run.runID, "owner")).status).toBe("completed")
    await host.api.amend(run.runID, "owner", spec)
    await host.api.retry(run.runID, "owner", pinned[0].definition.id)
    expect((await host.api.wait(run.runID, "owner")).status).toBe("completed")
    expect(readFileSync(trace, "utf8").match(/built-in: git fetch /g)).toHaveLength(1)
    await expect(host.api.create(spec, "owner")).rejects.toThrow("fetch origin failed")
  } finally {
    if (prior === undefined) delete process.env.GIT_TRACE
    else process.env.GIT_TRACE = prior
  }
}, 30000)

test("Flow hydration is projected through execution and cached result RPC provenance", async () => {
  let calls = 0
  const f = pinnedFixture(() => { calls++; return { provider: "worktrunk", status: "ok", durationMs: 1, copyIgnored: { outcome: "copied", files: 2, reflinked: 2 } } })
  const host = controller(f, { runner: f.runner })
  const spec = definition([node("work", { worktree: true })], { reference: "repo-a", baseRef: "origin/main" })
  const { runID } = await host.api.create(spec, "owner")
  await host.api.wait(runID, "owner")
  const summary = { provider: "worktrunk" as const, status: "ok" as const, files: 2, reflinked: 2 }
  for (const cached of [false, true]) {
    if (cached) await host.api.amend(runID, "owner", spec)
    const view = await Effect.runPromise(dagView(host.effect, "owner"))
    expect(DagViewSchema.safeParse(view).success).toBe(true)
    expect(view.runs[0].nodes[0].worktreeHydration).toEqual(summary)
    expect(JSON.stringify(view)).not.toContain('"hooks"')
  }
  await host.api.retry(runID, "owner", "work")
  await host.api.wait(runID, "owner")
  expect(calls).toBe(1)
})

test("ensureWorktree hydrates only fresh creations and isolates callback exceptions from receipts", () => {
  const f = pinnedFixture(), path = join(f.root, "hydrated")
  let calls = 0
  const hydrate: WorktreeHydrator = (target, root) => { expect(target).toBe(path); expect(root).toBe(f.repo); calls++; throw new Error("optional failure") }
  const options = { hydrate, store: f.store, basePin: { ref: "origin/main", oid: f.main, commonDir: join(f.repo, ".git") }, ownerKind: "flow" as const, ownerKey: "run:work" }
  expect(ensureWorktree(f.repo, path, "iolaus/hydrated", options).outcome).toBe("created")
  expect(f.store.getCreationByPath(path)?.phase).toBe("created")
  expect(ensureWorktree(f.repo, path, "iolaus/hydrated", options).outcome).toBe("reused")
  git(f.repo, "branch", "iolaus/legacy", f.main)
  expect(ensureWorktree(f.repo, join(f.root, "legacy"), "iolaus/legacy", { hydrate }).outcome).toBe("attached_legacy")
  expect(calls).toBe(1)
})

test("baseRef is validated for worktree nodes and team templates; pins are never authorable", () => {
  const work = node("work", { worktree: true }), pin = { ref: "main", oid: "a".repeat(40), commonDir: "/repo/.git" }
  for (const extra of [{ baseRef: "origin/main" }, { basePin: pin }]) {
    for (const kind of ["judge", "gate", "agent"] as const) expect(() => validateDefinition(definition([node("bad", { ...extra, kind })]))).toThrow()
  }
  for (const basePin of [{ ...pin, oid: "abc" }, { ...pin, ref: "HEAD~1" }, { ...pin, commonDir: "relative" }])
    expect(() => validateDefinition(definition([{ ...work, basePin }]))).toThrow()
  for (const baseRef of ["origin/", "-b", "HEAD^", "refs/tags/latest"]) {
    expect(() => compileFlowInput({ name: "bad", nodes: [work], baseRef })).toThrow()
    expect(() => validateDefinition(definition([{ ...work, baseRef }]))).toThrow()
  }
  expect(() => compileFlowInput({ name: "bad", nodes: [node("plain")], baseRef: "HEAD" })).toThrow("worktree: true")
  expect(() => expandTemplate({ template: "ultrawork", task: "work", baseRef: "HEAD" })).toThrow("worktree: true")
  expect(flowNodeSchema.safeParse({ ...work, basePin: pin }).success).toBe(false)
  for (const invalid of [{ name: "bad", nodes: [{ ...work, basePin: pin }] }, { name: "bad", nodes: [work], basePin: pin }]) {
    expect(flowInputSchema.safeParse(invalid).success).toBe(false)
    expect(flowAmendSchema.safeParse({ ...invalid, run_id: "run" }).success).toBe(false)
  }
  expect(flowDefinitionSchema.safeParse(definition([{ ...work, basePin: pin }], { baseRef: "main" })).success).toBe(true)
  const nodes = [work, node("override", { worktree: true, baseRef: "HEAD" }), node("join", { dependsOn: ["work"] })]
  const first = fingerprintNodes(definition(nodes, { baseRef: "main" })), second = fingerprintNodes(definition(nodes, { baseRef: "HEAD" }))
  expect(first.get("work")).not.toBe(second.get("work"))
  expect(first.get("join")).not.toBe(second.get("join"))
  expect(first.get("override")).toBe(second.get("override"))
  expect(nodeFingerprint({ ...work, basePin: pin })).not.toBe(nodeFingerprint({ ...work, basePin: { ...pin, oid: "b".repeat(40) } }))
})

test("node overrides, inherited bases and team workers start at the pinned OID, preserving a dirty feature checkout", async () => {
  const f = pinnedFixture(), host = controller(f, { defaultModel: () => "test/model", runner: f.runner })
  for (const spec of [compileFlowInput({ name: "pins", baseRef: "origin/main", reference: "repo-a", nodes: [node("work", { worktree: true }), node("override", { worktree: true, baseRef: "HEAD" })] }),
    expandTemplate({ template: "team", task: "test pins", baseRef: "origin/main", reference: "repo-a", gate: false })]) {
    const run = await host.api.create(spec, "owner"), done = await host.api.wait(run.runID, "owner")
    expect(done.status).toBe("completed")
    const view = (await Effect.runPromise(dagView(host.effect, "owner"))).runs.find((item) => item.runID === run.runID)!
    for (const item of done.nodes) {
      if (!item.definition.worktree) { expect(item.definition.basePin).toBeUndefined(); continue }
      const ref = item.definition.id === "override" ? "HEAD" : "origin/main", oid = ref === "HEAD" ? f.feature : f.main
      expect(item.definition.basePin).toEqual({ ref, oid, commonDir: join(f.repo, ".git") })
      expect(item.definition.baseRef).toBe(item.definition.id === "override" ? "HEAD" : undefined)
      expect(item.result?.provenance.execution).toMatchObject({ createdFromRef: ref, createdFromOid: oid })
      expect(view.nodes.find((entry) => entry.id === item.definition.id)).toMatchObject({ createdFromRef: ref, createdFromOid: oid })
      expect(git(item.execution!.directory!, "rev-parse", "HEAD")).toBe(oid)
      expect(f.store.getFlowCreation(run.runID, item.definition.id)).toMatchObject({ baseOid: oid, phase: "created", ownerKind: "flow" })
      expect(f.prompts.some((text) => text.includes(`created from ${ref} (${oid}) in ${f.repo}`))).toBe(true)
    }
  }
  expect(git(f.repo, "branch", "--show-current")).toBe("feature/current")
  expect(readFileSync(join(f.repo, "file.txt"), "utf8")).toBe("unfinished work")
}, 20000)

test("unmaterialized amend retains an unchanged pin but repins a changed base; retry and remove/re-add do not retarget", async () => {
  const f = pinnedFixture(), host = controller(f, { runner: f.runner })
  const spec = definition([node("hold", { kind: "gate", agent: undefined, model: undefined }), node("work", { worktree: true, dependsOn: ["hold"] })], { reference: "repo-a", baseRef: "origin/main" })
  const { runID } = await host.api.create(spec, "owner")
  git(f.repo, "update-ref", "refs/remotes/origin/main", f.feature)
  const amend = (graph: DagDefinition) => host.api.amend(runID, "owner", graph)
  const read = () => host.api.node(runID, "owner", "work")
  await amend(spec)
  expect((await read()).definition.basePin?.oid).toBe(f.main)
  await amend({ ...spec, baseRef: "HEAD" })
  expect((await read()).definition.basePin?.oid).toBe(f.feature)
  await amend(spec)
  expect((await read()).definition.basePin?.oid).toBe(f.feature)
  git(f.repo, "update-ref", "refs/remotes/origin/main", f.main)
  await host.api.approve(runID, "owner", "hold")
  await host.api.wait(runID, "owner")
  const receipt = f.store.getFlowCreation(runID, "work")!
  expect(receipt.baseOid).toBe(f.feature)
  await host.api.retry(runID, "owner", "work")
  const done = await host.api.wait(runID, "owner")
  expect(f.store.getFlowCreation(runID, "work")).toEqual(receipt)
  await expect(amend({ ...spec, baseRef: "HEAD" })).rejects.toThrow("already-materialized")
  expect((await host.api.snapshot(runID, "owner")).run.generation).toBe(done.generation)
  await amend(spec)
  expect(await read()).toMatchObject({ status: "reused" })
  expect((await read()).execution).toBeUndefined()
  const savedPath = process.env.PATH
  process.env.PATH = ""
  try {
    const view = await Effect.runPromise(dagView(host.effect, "owner"))
    expect(view.runs[0].nodes[1]).toMatchObject({ createdFromRef: "origin/main", createdFromOid: f.feature })
  } finally { process.env.PATH = savedPath }
  await amend(definition([node("temporary")]))
  await host.api.wait(runID, "owner")
  const another = join(f.root, "source-tree")
  ensureWorktree(f.repo, another, "iolaus/other")
  for (const extra of [{ baseRef: "HEAD" }, { baseRef: undefined }, { directory: another }, { reference: "repo-b" }])
    await expect(amend({ ...spec, ...extra })).rejects.toThrow("already-materialized")
  await amend(spec)
  expect((await read()).definition.basePin?.oid).toBe(f.feature)
  await host.api.approve(runID, "owner", "hold")
  expect((await host.api.wait(runID, "owner")).status).toBe("completed")
  expect(f.store.getFlowCreation(runID, "work")).toEqual(receipt)
}, 20000)

test("an explicit reservation fences amend after remove/re-add even without an execution or result", async () => {
  const f = pinnedFixture(), host = controller(f)
  const spec = definition([node("hold", { kind: "gate", agent: undefined, model: undefined }), node("work", { worktree: true, dependsOn: ["hold"] })], { reference: "repo-a", baseRef: "origin/main" })
  const { runID } = await host.api.create(spec, "owner"), branch = `iolaus/${runID.slice(0, 8)}-work`
  f.store.reserveCreation({ creationID: "interrupted", ownerKey: `${runID}:work`, ownerKind: "flow", branch, targetPath: `${f.repo}-wt/${branch.replace("/", "-")}`,
    requestedBaseRef: "origin/main", baseOid: f.main, commonDir: join(f.repo, ".git") })
  await host.api.amend(runID, "owner", definition([node("elsewhere")]))
  await host.api.wait(runID, "owner")
  await expect(host.api.amend(runID, "owner", { ...spec, reference: "repo-b", baseRef: "HEAD" })).rejects.toThrow("already-materialized")
  expect(f.store.getFlowCreation(runID, "work")?.phase).toBe("reserved")
})

test("amend cannot evade an active reservation for the previous target branch by switching repositories", async () => {
  const f = pinnedFixture(), host = controller(f)
  const spec = definition([node("hold", { kind: "gate", agent: undefined, model: undefined }), node("work", { worktree: true, dependsOn: ["hold"] })], { reference: "repo-a", baseRef: "origin/main" })
  const { runID } = await host.api.create(spec, "owner"), branch = `iolaus/${runID.slice(0, 8)}-work`
  f.store.reserveCreation({ creationID: "collision", ownerKey: "other-owner", ownerKind: "manual", targetPath: join(f.root, "other"),
    branch, baseOid: f.main, requestedBaseRef: "origin/main", commonDir: join(f.repo, ".git") })
  await expect(host.api.amend(runID, "owner", { ...spec, reference: "repo-b", baseRef: "HEAD" })).rejects.toThrow("already-materialized")
  expect((await host.api.snapshot(runID, "owner")).run.generation).toBe(1)
})

for (const automatic of [false, true]) test(`recovery reattaches without replay and loop growth copies the original base to a separately owned fix (automatic=${automatic})`, async () => {
  const f = pinnedFixture(), started = Promise.withResolvers<void>()
  const baselineRepositories = automatic ? parseOptions({ homeRepo: { baseline: true, homes: [{ root: f.home, repositories: [{ path: f.repo, prodBranch: "main" }] }] } }).homeRepo.repositories : undefined
  if (automatic) {
    git(f.root, "clone", "--bare", f.repo, join(f.root, "origin.git"))
    git(f.repo, "remote", "add", "origin", join(f.root, "origin.git"))
  }
  const host = controller(f, { baselineRepositories, runner: { ...f.runner, wait: () => { started.resolve(); return Effect.never } } })
  const spec = definition([node("work", { reference: "repo-a", worktree: true, baseRef: automatic ? undefined : "origin/main" }), node("review", { dependsOn: ["work"] })], {
    loop: { fix: "work", review: "review", maxRounds: 2, executorPrompt: "fix", reviewerPrompt: "review", failIncludes: "FAIL", passIncludes: "PASS" } })
  const { runID } = await host.api.create(spec, "owner")
  await started.promise
  host.api.close()
  const original = f.store.getFlowCreation(runID, "work")!
  if (automatic) git(f.repo, "remote", "set-url", "origin", join(f.root, "absent.git"))
  git(f.repo, "update-ref", "-d", "refs/remotes/origin/main")
  const attached: string[] = []
  const resumed = controller(f, { baselineRepositories, runner: { ...f.runner, reattach: (ref) => { attached.push(ref.nodeID); return Effect.succeed({ payload: "recovered" }) },
    wait: (ref) => Effect.succeed({ payload: ref.nodeID === "review" ? "FAIL" : "PASS" }) } })
  const done = await resumed.api.wait(runID, "owner")
  expect(done.status).toBe("completed")
  expect(attached).toEqual(["work"])
  expect(f.store.getFlowCreation(runID, "work")).toEqual(original)
  const repair = done.nodes.find((item) => item.definition.id === "work1")!
  expect(repair.definition.basePin).toEqual(done.definition.nodes[0].basePin)
  expect(repair.result?.provenance.execution?.createdFromOid).toBe(f.main)
  expect(f.store.getFlowCreation(runID, "work1")).toMatchObject({ ownerKey: `${runID}:work1`, baseOid: f.main, phase: "created" })
  expect(f.store.getFlowCreation(runID, "work1")?.creationID).not.toBe(original.creationID)
}, 15000)

test("explicit creation refuses unowned branches, paths and ambiguous reservations without adopting or replaying", () => {
  const f = pinnedFixture(), commonDir = join(f.repo, ".git"), basePin = { commonDir, ref: "origin/main", oid: f.main }
  const owner = { store: f.store, ownerKind: "flow" as const, ownerKey: "run:work", basePin }
  const path = join(f.root, "target"), branch = "iolaus/test"
  git(f.repo, "branch", branch, f.feature)
  expect(() => ensureWorktree(f.repo, path, branch, owner)).toThrow("existing-worktree selection")
  expect(existsSync(path)).toBe(false)
  const existing = ensureWorktree(f.repo, path, branch)
  expect(existing.outcome).toBe("attached_legacy")
  expect(git(path, "rev-parse", "HEAD")).toBe(f.feature)
  expect(() => ensureWorktree(f.repo, path, branch, owner)).toThrow("existing-worktree selection")
  expect(() => ensureWorktree(f.repo, path, "iolaus/absent", owner)).toThrow("existing-worktree selection")
  expect(f.store.getCreationByPath(path)).toBeUndefined()
  const target = join(f.root, "reserved"), reserved = "iolaus/reserved"
  const receipt = f.store.reserveCreation({ creationID: "busy", ownerKey: owner.ownerKey, ownerKind: "flow", targetPath: target,
    branch: reserved, baseOid: f.main, requestedBaseRef: basePin.ref, commonDir })
  expect(() => ensureWorktree(f.repo, target, reserved, owner)).toThrow("reserved")
  f.store.markCreationUnresolved(receipt.creationID)
  expect(() => ensureWorktree(f.repo, join(f.root, "elsewhere"), reserved, owner)).toThrow("unresolved")
  expect(() => ensureWorktree(f.repo, target, "iolaus/another", owner)).toThrow("unresolved")
  expect(f.store.getCreationByPath(target)?.phase).toBe("unresolved")
  expect(existsSync(target)).toBe(false)
  expect(git(f.repo, "branch", "--list", reserved)).toBe("")
  const missing = { ...owner, ownerKey: "run:missing", basePin: { ...basePin, oid: "1".repeat(40) } }
  const bad = join(f.root, "bad")
  expect(() => ensureWorktree(f.repo, bad, "iolaus/bad", missing)).toThrow("Missing commit")
  expect(f.store.getCreationByPath(bad)?.phase).toBe("unresolved")
  expect(() => ensureWorktree(f.repoB, bad, "iolaus/bad", missing)).toThrow("Pinned repository")
})

test("reuse verifies ownership, checkout identity and ancestry, not equality to a branch tip", () => {
  const f = pinnedFixture(), target = join(f.root, "target"), branch = "iolaus/owned"
  const owner = { store: f.store, ownerKind: "flow" as const, ownerKey: "run:work", basePin: { ref: "HEAD", oid: f.feature, commonDir: join(f.repo, ".git") } }
  const created = ensureWorktree(f.repo, target, branch, owner)
  expect(created).toMatchObject({ path: target, outcome: "created", baseRef: "HEAD", baseOid: f.feature, branch })
  git(target, "-c", "user.name=QA", "-c", "user.email=qa@example.test", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "own work")
  expect(ensureWorktree(f.repo, target, branch, owner)).toEqual({ ...created, outcome: "reused" })
  expect(() => ensureWorktree(f.repo, target, branch, { ...owner, ownerKey: "run:other" })).toThrow("ownership")
  expect(() => ensureWorktree(f.repo, target, branch, { ...owner, ownerKind: "manual" })).toThrow("ownership")
  expect(() => ensureWorktree(f.repo, target, branch, { ...owner, basePin: { ...owner.basePin, oid: f.main } })).toThrow("base mismatch")
  git(target, "switch", "--detach")
  expect(() => ensureWorktree(f.repo, target, branch, owner)).toThrow("no longer matches")
  git(target, "switch", "-C", branch, f.main)
  expect(() => ensureWorktree(f.repo, target, branch, owner)).toThrow("no longer matches")
  expect(git(target, "rev-parse", "HEAD")).toBe(f.main)
})

test.each([false, true])("legacy materialization survives removal (session creation fails: %s) without claiming an explicit receipt", async (failCreate) => {
  const f = pinnedFixture()
  const failing = createOpenCodeDagRunner({ location: { directory: f.repo }, experimental: { generate: {} }, session: {
    create: () => Effect.fail(new Error("Host unavailable")),
  } } as never)
  const host = controller(f, { runner: failCreate ? failing : f.runner })
  const spec = definition([node("work", { worktree: true })], { reference: "repo-a" })
  const { runID } = await host.api.create(spec, "owner")
  const done = await host.api.wait(runID, "owner")
  expect(done.status).toBe(failCreate ? "failed" : "completed")
  if (failCreate) expect(done.nodes[0].execution).toBeUndefined()
  expect(done.nodes[0].execution?.createdFromRef).toBeUndefined()
  expect(f.store.getFlowCreation(runID, "work")).toBeUndefined()
  await host.api.amend(runID, "owner", definition([node("hold", { kind: "gate", agent: undefined, model: undefined })]))
  await expect(host.api.amend(runID, "owner", { ...spec, baseRef: "HEAD" })).rejects.toThrow("already-materialized")
})

test("worktree continuation cannot recreate a missing checkout or switch a session in a different directory", async () => {
  const f = pinnedFixture(), switches: string[] = [], prompts: string[] = []
  let location = f.repo
  const native = createOpenCodeDagRunner({ location: { directory: f.repo }, experimental: { generate: {} }, session: {
    create: () => Effect.succeed({ id: "ses_work" }), wait: () => Effect.void,
    list: () => Effect.succeed({ data: [], cursor: {} }),
    get: () => Effect.succeed({ agent: "quick", metadata: { iolaus_execution_token: switches.length ? "next" : "first" }, location: { directory: location }, outcome: "failed", model: { providerID: "test", id: "model" } }),
    switchModel: () => Effect.sync(() => { switches.push("switch") }), update: () => Effect.void,
    prompt: ({ text }: { text: string }) => Effect.sync(() => { prompts.push(text) }),
  } } as never)
  const basePin = { ref: "origin/main", oid: f.main, commonDir: join(f.repo, ".git") }
  const input = { runID: "test", node: node("work", { worktree: true, baseRef: basePin.ref, basePin }), homeRepoStore: f.store,
    prompt: "work", attempt: 1, identity: { agent: "quick", model: "test/model", token: "first" } }
  const from = await Effect.runPromise(native.start(input)), next = { ...input, continueFrom: from, attempt: 2, identity: { ...input.identity, token: "next" } }
  await expect(Effect.runPromise(native.start({ ...next, continueFrom: { ...from, directory: f.repo } }))).rejects.toThrow("does not match worktree")
  await expect(Effect.runPromise(native.start(next))).rejects.toThrow("not in its worktree")
  expect(switches).toEqual([])
  location = from.directory!
  const continued = await Effect.runPromise(native.start(next))
  await Effect.runPromise(native.admit!(continued))
  expect(continued).toMatchObject({ sessionID: from.sessionID, createdFromRef: basePin.ref, createdFromOid: f.main })
  expect(prompts.at(-1)).toContain(`reused from origin/main (${f.main})`)
  git(f.repo, "worktree", "remove", location)
  await expect(Effect.runPromise(native.start(next))).rejects.toThrow("no longer matches")
  expect(existsSync(location)).toBe(false)
  expect(switches).toHaveLength(1)
})
function controller(f: ReturnType<typeof fixture>, options: Partial<DagControllerOptions> = {}, reply = (input: DagRunnerStart) => input.node.id) {
  const calls: DagRunnerStart[] = []
  const effect = createDagController({ directory: f.home, databasePath: f.databasePath,
    resolveReferences: () => Effect.promise(async () => f.references),
    runner: runnerFromPromise({
      async start(input) { calls.push(input); return { nodeID: input.node.id, attempt: input.attempt, sessionID: `ses_${calls.length}`, directory: input.node.directory ?? input.directory ?? f.home } },
      async wait(ref) { return { payload: { text: reply(calls.findLast((input) => input.node.id === ref.nodeID)!) } } },
      async cancel() {},
    }), ...options })
  const api = promiseController(effect)
  cleanup.push(api.close)
  return { effect, api, calls }
}

test("aliases resolve asynchronously once per preparation; node defaults, amend, and persisted labels survive", async () => {
  const f = fixture(), host = controller(f)
  const graph = definition([node("a", { reference: "repo-a" }), node("b"), node("join", { dependsOn: ["a", "b"], inputs: [{ node: "*" }] })], { reference: "repo-b" })
  const run = await host.api.create(graph, "owner")
  const done = await host.api.wait(run.runID, "owner")
  expect(done.status).toBe("completed")
  expect(done.definition).toMatchObject({ reference: "repo-b", directory: f.repoB })
  expect(done.nodes[0].definition).toMatchObject({ reference: "repo-a", directory: f.repoA })
  expect(host.calls.find((input) => input.node.id === "join")?.inputs).toContain('"node":"a"')
  const store = new DagStore(f.databasePath, f.home)
  expect(store.getRun(run.runID)?.definition).toEqual(done.definition)
  store.close()
  await host.api.amend(run.runID, "owner", { ...done.definition, nodes: done.definition.nodes.map((item) => item.id === "a" ? { ...item, reference: "repo-b", directory: f.repoB } : item) })
  const amended = await host.api.wait(run.runID, "owner")
  expect(amended.nodes.find((item) => item.definition.id === "a")?.definition.directory).toBe(f.repoB)
  expect(host.calls.filter((input) => input.node.id === "a")).toHaveLength(2)
})

test("ultrawork and team templates resolve reference defaults and team worktrees branch from the reference", async () => {
  const fixtureData = fixture()
  const host = controller(fixtureData, { defaultModel: () => "test/model" }, () => "VERDICT: PASS")
  const native = createOpenCodeDagRunner({ location: { directory: fixtureData.home }, experimental: { generate: {} }, session: {
    create: (input: Record<string, unknown>) => Effect.succeed({ ...input, id: "ses_template" }),
  } } as never)
  for (const template of ["ultrawork", "team"]) {
    const run = await host.api.create(expandTemplate({ template, task: "work", reference: "repo-a", gate: false, iterations: 1 }), "owner")
    const done = await host.api.wait(run.runID, "owner")
    expect(done.status).toBe("completed")
    expect(done.definition).toMatchObject({ reference: "repo-a", directory: fixtureData.repoA })
    for (const input of host.calls.filter((input) => input.runID === run.runID)) {
      expect(input.directory).toBe(fixtureData.repoA)
      if (!input.node.worktree) continue
      const execution = await Effect.runPromise(native.start(input))
      expect(sameRepository(execution.directory!, fixtureData.repoA)).toBe(true)
      expect(sameRepository(execution.directory!, fixtureData.home)).toBe(false)
    }
  }
})

test("unknown/git references, unrelated targets, mismatched pairs and non-agent routing fail closed", async () => {
  const f = fixture(), host = controller(f)
  f.references.push({ name: "remote", path: f.outside, source: { type: "git" } })
  for (const [target, message] of [[{ reference: "missing" }, "Unknown reference"], [{ reference: "remote" }, "git reference"], [{ directory: f.outside }, "not a worktree"], [{ reference: "repo-a", directory: f.repoB }, "does not match"], [{ directory: "relative" }, "absolute"], [{ reference: " " }, "nonempty alias"]] as const) {
    await expect(host.api.create(definition([node("a", target)]), "owner")).rejects.toThrow(message)
    await expect(host.api.create(definition([node("a")], target), "owner")).rejects.toThrow(message)
  }
  for (const kind of ["gate", "judge"] as const) expect(() => validateDefinition(definition([node("a", { kind, reference: "repo-a", ...(kind === "gate" ? { agent: undefined, model: undefined } : {}) })]))).toThrow("Only agent nodes")
  expect(await host.api.list()).toEqual([])
})

test("directory validation canonicalizes symlinks and accepts a paired alias/worktree without retargeting", () => {
  const f = fixture(), tree = join(f.root, "tree"), alias = join(f.root, "alias")
  ensureWorktree(f.repoA, tree, "iolaus/test")
  symlinkSync(f.repoA, alias)
  const resolved = resolveDirectories(definition([node("a", { reference: "repo-a", directory: tree }), node("b", { directory: alias })]), f.home, f.references)
  expect(resolved.nodes[0].directory).toBe(tree)
  expect(resolved.nodes[1].directory).toBe(f.repoA)
  expect(resolveDirectories(definition([node("a")], { directory: tree }), f.home, f.references).directory).toBe(tree)
  expect(resolveDirectories(definition([node("a", { directory: f.outside })]), f.home, [], () => true).nodes[0].directory).toBe(f.outside)
})

test("native worktree runner branches from each node's effective base, not Home Repo, and verifies location", async () => {
  const f = fixture(), sessions = new Map<string, Record<string, unknown>>()
  const native = createOpenCodeDagRunner({ location: { directory: f.home }, experimental: { generate: {} }, session: {
    create: (input: Record<string, unknown>) => { const session = { ...input, id: `ses_${sessions.size}` }; sessions.set(session.id, session); return Effect.succeed(session) },
    get: ({ sessionID }: { sessionID: string }) => Effect.succeed(sessions.get(sessionID)),
  } } as never)
  for (const [id, directory] of [["a", f.repoA], ["b", f.repoB]]) {
    const identity = { token: id, agent: "quick", model: "test/model" }
    const input = { runID: "12345678-flow", node: node(id, { directory, worktree: true }), prompt: "work", attempt: 1, directory: f.home, identity }
    const ref = await Effect.runPromise(native.start(input))
    expect(ref.directory).toBe(`${directory}-wt/iolaus-12345678-${id}`)
    expect(sameRepository(directory, ref.directory!)).toBe(true)
    expect(sameRepository(f.home, ref.directory!)).toBe(false)
    expect(git(ref.directory!, "branch", "--show-current")).toBe(`iolaus/12345678-${id}`)
    await Effect.runPromise(native.verify!(ref))
    sessions.get(ref.sessionID)!.location = { directory: f.home }
    await expect(Effect.runPromise(native.verify!(ref))).rejects.toThrow("identity drift")
    expect((await Effect.runPromise(native.start({ ...input, attempt: 2 }))).directory).toBe(ref.directory)
  }
})

test("loop growth preserves resolved fix/review routing and retry keeps pinned aliases", async () => {
  const f = fixture(), tree = join(f.root, "review-tree")
  ensureWorktree(f.repoB, tree, "iolaus/review")
  const host = controller(f, {}, (input) => input.node.id === "review" ? "VERDICT: FAIL" : "VERDICT: PASS")
  const run = await host.api.create(definition([node("work", { reference: "repo-a" }), node("review", { reference: "repo-b", directory: tree, dependsOn: ["work"] })], {
    loop: { fix: "work", review: "review", maxRounds: 2, executorPrompt: "fix", reviewerPrompt: "review", failIncludes: "VERDICT: FAIL", passIncludes: "VERDICT: PASS" },
  }), "owner")
  const done = await host.api.wait(run.runID, "owner")
  expect(done.status).toBe("completed")
  expect(done.definition.nodes.find((item) => item.id === "work1")).toMatchObject({ reference: "repo-a", directory: f.repoA })
  expect(done.definition.nodes.find((item) => item.id === "review1")).toMatchObject({ reference: "repo-b", directory: tree })
  f.references[0] = { ...f.references[0], path: f.outside }
  await host.api.retry(run.runID, "owner", "work1")
  const retried = await host.api.wait(run.runID, "owner")
  expect(retried.nodes.find((item) => item.definition.id === "work1")?.definition.directory).toBe(f.repoA)
})

test("cross-location activeChild detects drift, lineage is session-bound, and recovery retains the original directory", async () => {
  const f = fixture(), waiting = Promise.withResolvers<void>()
  const host = controller(f, { runner: runnerFromPromise({
    async start(input) { return { nodeID: input.node.id, attempt: input.attempt, sessionID: "ses_child" } },
    async wait() { waiting.resolve(); return new Promise(() => {}) }, async cancel() {},
  }) })
  const run = await host.api.create(definition([node("a", { reference: "repo-a" })]), "owner")
  await waiting.promise
  const child = await host.api.node(run.runID, "owner", "a")
  const identity = { runID: run.runID, nodeID: "a", sessionID: "ses_child", token: child.execution!.identity!.token, directory: f.repoA }
  const foreign = createDagController({ directory: f.repoA, databasePath: f.databasePath, runner: runnerFromPromise({ async start() { throw new Error("unexpected") }, async wait() { return { payload: "ok" } }, async cancel() {} }) })
  cleanup.push(() => Effect.runSync(foreign.close))
  expect(await Effect.runPromise(foreign.activeChild(identity))).toMatchObject({ owned: false, directoryDrift: undefined })
  expect((await Effect.runPromise(foreign.activeChild({ ...identity, directory: f.home })))?.directoryDrift).toContain("directory drift")
  expect((await Effect.runPromise(foreign.lineage(run.runID, "a", "ses_child")))?.runID).toBe(run.runID)
  expect(await Effect.runPromise(foreign.lineage(run.runID, "a", "forged"))).toBeUndefined()
  host.api.close()
  f.references.length = 0
  const recovered = controller(f, { runner: runnerFromPromise({ async start() { throw new Error("must not replay") }, async reattach() { return { payload: "recovered" } }, async wait() { return { payload: "unexpected" } }, async cancel() {} }) })
  expect((await recovered.api.wait(run.runID, "owner")).definition.nodes[0]).toMatchObject({ reference: "repo-a", directory: f.repoA })
})

test("fingerprints remain byte-for-byte compatible without routing fields and change when routing changes", () => {
  const plain = node("a")
  const normalized = { id: "a", kind: "agent", agent: "quick", model: "test/model", prompt: "a", when: null, dependsOn: [], inputs: [], maxAttempts: 1 }
  expect(nodeFingerprint(plain)).toBe(fingerprint({ node: normalized, upstream: [] }))
  expect(graphFingerprint(definition([plain]))).toBe(fingerprint({ name: "Home Repo", maxParallel: 4, nodes: [normalized] }))
  expect(nodeFingerprint({ ...plain, directory: undefined, reference: undefined })).toBe(nodeFingerprint(plain))
  for (const extra of [{ directory: "/repo" }, { reference: "repo" }]) {
    expect(nodeFingerprint({ ...plain, ...extra })).not.toBe(nodeFingerprint(plain))
    expect(graphFingerprint(definition([plain], extra))).not.toBe(graphFingerprint(definition([plain])))
  }
})

test("RPC omits undefined routing and card/detail labels show alias and full base path", async () => {
  const f = fixture(), host = controller(f)
  const run = await host.api.create(definition([node("a", { reference: "repo-a" }), node("b")]), "owner")
  await host.api.wait(run.runID, "owner")
  const view = await Effect.runPromise(dagView(host.effect, "owner"))
  expect(DagViewSchema.safeParse(view).success).toBe(true)
  const [first, second] = view.runs[0].nodes
  expect(first).toMatchObject({ reference: "repo-a", directory: f.repoA })
  expect(Object.hasOwn(second, "reference")).toBe(false)
  expect(second.directory).toBe(f.home)
  expect(nodeLocationLabel(first)).toBe("@repo-a")
  expect(nodeLocationLabel(first, true)).toBe(`@repo-a: ${formatDisplayPath(f.repoA)}`)
  expect(nodeCardLocation(first)?.reference).toBe("@repo-a")
  expect(nodeDetailLocation(first)?.badge).toBeUndefined()
  expect(nodeDetailLocation(first, undefined, { narrow: true })?.badge).toEqual({ label: "Branch", text: "⎇ main" })
  expect(nodeLocationLabel({ directory: f.repoB })).toBe(formatDisplayPath(f.repoB))
  expect(nodeLocationLabel(second, false, f.home)).toBeUndefined()
  expect(JSON.parse(JSON.stringify(view))).toStrictEqual(view)
})

test("git metadata reads main, linked, relative gitdir, detached and non-git locations without commands", () => {
  const f = fixture(), tree = join(f.root, "tree"), plain = join(f.root, "plain")
  mkdirSync(plain)
  writeFileSync(join(f.root, ".git"), "non-git boundary\n")
  expect(gitWorktreeMeta(plain)).toBeUndefined()
  ensureWorktree(f.repoA, tree, "iolaus/meta")
  mkdirSync(join(tree, "nested"))
  const path = process.env.PATH
  process.env.PATH = ""
  try {
    expect(gitWorktreeMeta(f.repoA)).toEqual({ worktree: false, branch: "main" })
    expect(gitWorktreeMeta(join(tree, "nested"))).toEqual({ worktree: true, branch: "iolaus/meta" })
  } finally {
    process.env.PATH = path
  }
  writeFileSync(join(tree, ".git"), "gitdir: ../repo-a/.git/worktrees/tree\n")
  expect(gitWorktreeMeta(tree)).toEqual({ worktree: true, branch: "iolaus/meta" })
  writeFileSync(join(f.repoA, ".git/worktrees/tree/HEAD"), "0123456789012345678901234567890123456789\n")
  expect(gitWorktreeMeta(tree)).toEqual({ worktree: true })
  mkdirSync(join(plain, ".git"))
  expect(gitWorktreeMeta(plain)).toBeUndefined()
  writeFileSync(join(plain, ".git/HEAD"), "ref: refs/heads/separate\n")
  const separate = join(f.root, "separate")
  mkdirSync(separate)
  writeFileSync(join(separate, ".git"), "gitdir: ../plain/.git\n")
  expect(gitWorktreeMeta(separate)).toEqual({ worktree: false, branch: "separate" })
  writeFileSync(join(separate, ".git"), "malformed\n")
  expect(gitWorktreeMeta(separate)).toBeUndefined()
})

test("host permission projection follows referenced children and rejects directory drift", async () => {
  const f = fixture(), waiting = Promise.withResolvers<void>()
  const host = controller(f, { runner: runnerFromPromise({
    async start(input) { return { nodeID: input.node.id, attempt: input.attempt, sessionID: "ses_reference" } },
    async wait() { waiting.resolve(); return new Promise(() => {}) }, async cancel() {},
  }) })
  const run = await host.api.create(definition([node("a", { reference: "repo-a" })]), "owner")
  await waiting.promise
  const record = await host.api.node(run.runID, "owner", "a")
  const root = { id: "ses_reference", location: { directory: f.repoA }, metadata: { iolaus_dag_run: run.runID, iolaus_dag_node: "a", iolaus_execution_token: record.execution!.identity!.token } }
  const child = { id: "ses_nested", parentID: root.id, location: { directory: f.repoA } }
  const permission = { id: "per_reference", sessionID: child.id, action: "edit", resources: ["file.txt"] }
  const added = Promise.withResolvers<void>(), replies: unknown[] = []
  const sdk = { event: { subscribe: () => Stream.empty }, session: {
    get: ({ sessionID }: { sessionID: string }) => Effect.succeed(sessionID === root.id ? root : child),
    list: ({ parentID }: { parentID: string }) => Effect.succeed({ data: parentID === root.id ? [child] : [], cursor: {} }),
  }, permission: {
    list: ({ sessionID }: { sessionID: string }) => Effect.succeed(sessionID === child.id ? [permission] : []),
    get: () => Effect.succeed(permission), reply: (value: unknown) => Effect.sync(() => { replies.push(value) }),
  } } as unknown as Context
  const observer = createHostPromptObserver(sdk, host.effect, () => Effect.sync(() => added.resolve()))
  await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    yield* observer.start
    yield* Effect.promise(() => added.promise)
    const view = yield* dagView(host.effect, "owner", observer)
    expect(view.runs[0].nodes[0].hostPrompts).toEqual([{ kind: "permission", ...permission, directory: f.repoA }])
    root.location.directory = f.home
    expect((yield* observer.project(run, record)).promptSessions).toEqual([])
    expect(yield* Effect.exit(observer.permissionReply({ sessionID: "owner", runID: run.runID, nodeID: "a", generation: run.generation, promptSessionID: child.id, requestID: permission.id, decision: "once" }))).toMatchObject({ _tag: "Failure" })
    expect(replies).toEqual([])
  })))
})

test("loop growth refuses alias retargeting instead of moving existing work", async () => {
  const f = fixture()
  const host = controller(f, {}, (input) => {
    if (input.node.id === "review") { f.references[0] = { ...f.references[0], path: f.outside }; return "VERDICT: FAIL" }
    return "worked"
  })
  const run = await host.api.create(definition([node("work", { reference: "repo-a" }), node("review", { dependsOn: ["work"] })], {
    loop: { fix: "work", review: "review", maxRounds: 2, executorPrompt: "fix", reviewerPrompt: "review", failIncludes: "VERDICT: FAIL", passIncludes: "VERDICT: PASS" },
  }), "owner")
  const done = await host.api.wait(run.runID, "owner")
  expect(done.status).toBe("failed")
  expect(done.definition.nodes[0].directory).toBe(f.repoA)
  expect(done.definition.nodes.map((item) => item.id)).toEqual(["work", "review"])
  expect((await host.api.snapshot(run.runID, "owner")).events.find((event) => event.type === "run.failed")?.payload).toMatchObject({ message: expect.stringContaining("does not match reference") })
})
