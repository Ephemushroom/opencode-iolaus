import { afterEach, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Effect } from "effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import { SessionStateStore } from "../src/state/database"
import { HomeRepoStore } from "../src/state/home-repo-store"
import { createDagController, type DagController, type DagControllerOptions } from "../src/dag/controller"
import { resolveDirectories, type DagReference } from "../src/dag/directory"
import { DagValidationError } from "../src/dag/errors"
import { validateDefinition } from "../src/dag/graph"
import { createOpenCodeDagRunner, runnerFromPromise, type DagRunnerStart } from "../src/dag/runner"
import { evaluate, type PermissionRule } from "../src/ast-grep/permissions"
import { ensureWorktree } from "../src/dag/worktree"
import type { DagDefinition } from "../src/dag/types"
import { parseOptions } from "../src/config/options"
import { admitAtlasReply, atlasTicketValid, verifyPlanTargets } from "../src/roles/authorization"
import { listPlans, loadPlan, resolvePlan, type Plan } from "../src/roles/plan"
import { plannerWritable, plannerWriteGlobs } from "../src/roles/guard"
import { readRole, registerRoles } from "../src/roles/register"
import { compilePlan, parseStartWork } from "../src/roles/startwork"
import { prepareStartWork, prepareStartWorkWithBaselines } from "../src/roles/targets"
import { tierSource, type TierSession, type TierSource } from "../src/roles/tier"

const cleanup: (() => void)[] = []
afterEach(() => { while (cleanup.length) cleanup.pop()!() })
const git = (directory: string, ...args: string[]) => execFileSync("git", args, { cwd: directory, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
function fixture() {
  const parent = join(process.cwd(), ".iolaus/evidence")
  mkdirSync(parent, { recursive: true })
  const root = realpathSync(mkdtempSync(join(parent, "startwork-unit-")))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const [home, repoA, repoB] = ["home", "repo-a", "repo-b"].map((name) => {
    const directory = join(root, name)
    mkdirSync(directory)
    git(directory, "init", "-q", "-b", "main")
    writeFileSync(join(directory, "file.txt"), name)
    if (name === "home") writeFileSync(join(directory, ".gitignore"), ".iolaus/\n")
    git(directory, "add", ".")
    git(directory, "-c", "user.name=QA", "-c", "user.email=qa@example.test", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture")
    return directory
  })
  const references: DagReference[] = [repoA, repoB].map((path, index) => ({ name: `repo-${index ? "b" : "a"}`, path, source: { type: "local" } }))
  return { root, home, repoA, repoB, references, databasePath: join(root, "state.db") }
}
type Fixture = ReturnType<typeof fixture>

test("start-work hydrates new checkouts only and returns nonfatal hydration for tracing", () => {
  const f = fixture()
  writePlan(f.home, [ticketText("repo-a")])
  let calls = 0
  const hydrateWorktree = (target: string, main: string) => {
    calls++; expect(main).toBe(f.repoA); expect(git(target, "branch", "--show-current")).toBe("iolaus/cross-sync")
    return { provider: "worktrunk" as const, status: "partial" as const, durationMs: 1, hooks: { preStart: { ok: false, error: "approval needed" } } }
  }
  const run = () => prepareStartWork(plan(f.home), f.home, args("--worktree"), f.references, { hydrateWorktree })
  const first = run()
  expect(first.hydrations.get(first.deliveries[0].directory)?.status).toBe("partial")
  expect(run().hydrations.size).toBe(0)
  writePlan(f.home, [`${ticketText("repo-a")}**Worktree:** branch:iolaus/cross-sync\n`])
  expect(prepareStartWork(plan(f.home), f.home, args(), f.references, { hydrateWorktree }).hydrations.size).toBe(0)
  expect(calls).toBe(1)
})
const ticketText = (repo?: string, blocked = "None") => `# Slice\n**Blocked by:** ${blocked}\n${repo === undefined ? "" : `**Repo:** ${repo}\n`}- [ ] works\n`
function writePlan(directory: string, tickets: readonly string[], slug = "cross-sync"): void {
  const path = join(directory, ".iolaus/plans", slug)
  mkdirSync(join(path, "tickets"), { recursive: true })
  writeFileSync(join(path, "spec.md"), "# Spec\nSync repositories.\n")
  tickets.forEach((text, index) => writeFileSync(join(path, "tickets", `${String(index + 1).padStart(2, "0")}-slice.md`), text))
}
function plan(directory: string): Plan {
  const result = loadPlan(directory, "cross-sync")
  if (!result.ok) throw new Error(result.errors.join("\n"))
  return result.plan
}
function args(flags = "") {
  const parsed = parseStartWork(`cross-sync ${flags}`)
  if (!parsed.ok) throw new Error(parsed.error)
  return parsed.args
}
const prepare = (fixture: Fixture, flags = "") => prepareStartWork(plan(fixture.home), fixture.home, args(flags), fixture.references)

for (const flags of ["--worktree", "--base-ref origin/main"]) test(`strict start-work ${flags} verifies before pinning and authorizes its exact receipt`, async () => {
  const f = fixture(), store = new HomeRepoStore(f.databasePath), remote = join(f.root, "origin.git")
  cleanup.push(() => store.close())
  writePlan(f.home, [ticketText("repo-a")])
  git(f.root, "clone", "--bare", f.repoA, remote)
  git(f.repoA, "remote", "add", "origin", remote)
  git(f.repoA, "switch", "-c", "feature/current")
  git(f.repoA, "-c", "user.name=QA", "-c", "user.email=qa@example.test", "commit", "--allow-empty", "-qm", "not production")
  const prod = git(remote, "rev-parse", "main")
  const { repositories } = parseOptions({ homeRepo: { baseline: true, homes: [{ root: f.home, repositories: [{ path: f.repoA, prodBranch: "main" }] }] } }).homeRepo
  await expect(prepareStartWorkWithBaselines(plan(f.home), f.home, args(flags), f.references, { store, repositories, baselineAccess: () => false })).rejects.toThrow("edit permission")
  expect(store.listActiveClaims()).toHaveLength(0)
  expect(store.listActiveCreations()).toHaveLength(0)
  const result = await prepareStartWorkWithBaselines(plan(f.home), f.home, args(flags), f.references, { store, repositories })
  expect(result.manifests[0].reviewBaseOid).toBe(prod)
  expect(result.manifests[0].creationID).toBeTruthy()
  expect(git(result.deliveries[0].directory, "rev-parse", "HEAD")).toBe(prod)
  expect(verifyPlanTargets("cross-sync", f.home, result.manifests, undefined, store, true)).toBe(true)
  result.releaseClaims()
}, 15000)

function visiblePlan(home: string) {
  writePlan(home, [`---\nstatus: proposed\nrepo: ghost\nblocked_by: [99]\n---\n${ticketText()}`])
  mkdirSync(join(home, "work"))
  renameSync(join(home, ".iolaus/plans"), join(home, "work/plans"))
  writeFileSync(join(home, "Workspace.md"), "# Workspace")
  writeFileSync(join(home, ".iolaus/plan-root"), "work/plans\n")
}

test("only active plan bodies supply selectors; invalid markers and unsafe plan paths fail closed", () => {
  const { home } = fixture()
  visiblePlan(home)
  writePlan(home, [ticketText()], "hidden")
  expect(listPlans(home)).toEqual(["cross-sync"])
  expect(loadPlan(home, "hidden").ok).toBe(false)
  expect(plannerWriteGlobs(home)).toContain("work/plans/*")
  expect(plannerWritable(home, "work/plans/new/spec.md")).toBe(true)
  expect(plannerWritable(home, ".iolaus/plans/hidden/GLOSSARY.md")).toBe(false)
  const ticket = join(home, "work/plans/cross-sync/tickets/01-slice.md")
  const metadata = "\uFEFF---\r\nstatus: approved\r\n# Not a title\r\n**Repo:** ghost\r\n**Worktree:** branch:bad\r\n**Base ref:** bogus\r\n**Blocked by:** 99\r\n---\r\n"
  writeFileSync(ticket, metadata + ticketText())
  expect(plan(home).tickets).toEqual([{ id: "01", path: "work/plans/cross-sync/tickets/01-slice.md", title: "Slice", blockedBy: [] }])
  writeFileSync(ticket, metadata)
  expect(resolvePlan(home, "cross-sync").ok).toBe(false)
  rmSync(ticket)
  symlinkSync(join(home, ".iolaus/plans/hidden/tickets/01-slice.md"), ticket)
  expect(plannerWritable(home, ticket)).toBe(false)
  expect(resolvePlan(home, "").ok).toBe(false)
  writeFileSync(join(home, ".iolaus/plan-root"), "../other")
  expect(plannerWriteGlobs(home)).toEqual([])
  expect(plannerWritable(home, "GLOSSARY.md")).toBe(false)
  expect(listPlans(home)).toEqual([])
  expect(resolvePlan(home, "").ok).toBe(false)
  expect(loadPlan(home, "hidden").ok).toBe(false)
})

test("visible single-repo worktrees pin the owner across reload and revoke nested Atlas on identical-slug root switches", async () => {
  const f = fixture()
  visiblePlan(f.home)
  writePlan(f.home, [ticketText()])
  const prepared = prepare(f, "--worktree --no-review")
  const external = prepared.deliveries[0].directory
  expect(prepared.definition.directory).toBeUndefined()
  expect(existsSync(join(external, "work/plans"))).toBe(false)
  const planDirectory = join(f.home, "work/plans/cross-sync")
  expect(node(prepared.definition, "t01").prompt).toContain(join(planDirectory, "spec.md"))
  expect(verifyPlanTargets("cross-sync", f.home, prepared.manifests.map(({ planRoot, ...legacy }) => legacy))).toBe(false)
  const paused = Promise.withResolvers<void>(), calls: DagRunnerStart[] = []
  const host = controller(f, { runner: runnerFromPromise({
    async start(input) { calls.push(input); return { nodeID: input.node.id, attempt: input.attempt, sessionID: "ses_t01", directory: external } },
    async wait() { return { payload: { text: "done" } } }, async cancel() {},
  }), onEvent: (event) => { if (event.type === "node.waiting") paused.resolve() } })
  const run = await Effect.runPromise(host.create(prepared.definition, "owner", "cross-sync", prepared))
  await paused.promise
  expect(calls[0].planDirectory).toBe(planDirectory)
  await Effect.runPromise(host.close)
  const restored = controller(f, { directory: external })
  const sessions: Record<string, TierSession> = { owner: { agent: "atlas" }, ses_t01: { agent: "atlas", metadata: { iolaus_dag_run: run.runID, iolaus_dag_node: "t01" } }, nested: { agent: "atlas", parentID: "ses_t01" } }
  const source = (id: string) => tierSource(id, (key) => Effect.succeed(sessions[key]), restored.lineage)
  const role = { role: "ticket", plan: "cross-sync" } as const
  const nested = await Effect.runPromise(source("nested"))
  expect(nested.atlasTargets?.[0].planRoot).toBe("work/plans")
  expect(atlasTicketValid(role, nested)).toBe(true)
  rmSync(join(f.home, ".iolaus/plan-root"))
  expect(loadPlan(f.home, "cross-sync").ok).toBe(true)
  expect(atlasTicketValid(role, nested)).toBe(false)
  const owner = controller(f)
  const record = await Effect.runPromise(owner.node(run.runID, "owner", "t01"))
  await expect(Effect.runPromise(admitAtlasReply(run, record, () => role, source))).rejects.toThrow("authorization")
  await expect(Effect.runPromise(owner.approve(run.runID, "owner", "accept"))).rejects.toThrow("no longer valid")
  await expect(Effect.runPromise(owner.create(prepared.definition, "owner", "cross-sync", prepared))).rejects.toThrow("no longer valid")
})
const node = (definition: DagDefinition, id: string) => definition.nodes.find((item) => item.id === id)!
function controller(fixture: Fixture, options: Partial<DagControllerOptions> = {}) {
  const controller = createDagController({ directory: fixture.home, databasePath: fixture.databasePath, defaultModel: () => "test/model",
    verifyPlanTargets: (plan, directory, targets, preparing) => verifyPlanTargets(plan, directory, targets, undefined, options.homeRepoStore, preparing),
    resolveReferences: () => Effect.succeed(fixture.references),
    runner: runnerFromPromise({
      async start(input) { return { nodeID: input.node.id, attempt: input.attempt, sessionID: `ses_${input.node.id}`, directory: input.node.directory ?? input.directory ?? fixture.home } },
      async wait(ref) { return { payload: { text: ref.nodeID.startsWith("review-") ? "VERDICT: PASS" : `${ref.nodeID} done` } } }, async cancel() {},
    }), ...options })
  cleanup.push(() => Effect.runSync(controller.close))
  return controller
}
type Hook = (event: unknown) => Effect.Effect<unknown, unknown>
function hooks(fixture: Fixture, controller: DagController, source: (id: string) => Effect.Effect<TierSource, DagValidationError>, sessions: Record<string, TierSession> = { owner: { agent: "atlas" } }, references?: readonly DagReference[], homeRepoStore?: HomeRepoStore) {
  const state = new SessionStateStore(fixture.databasePath)
  cleanup.push(() => state.close())
  const registered = new Map<string, Hook>()
  const ctx = {
    session: { get: ({ sessionID }: { sessionID: string }) => Effect.succeed(sessions[sessionID]), hook: (name: string, hook: Hook) => Effect.sync(() => { registered.set(name, hook) }) },
    tool: { hook: (name: string, hook: Hook) => Effect.sync(() => { registered.set(name, hook) }) },
    ...(references ? { reference: { list: () => Effect.succeed({ data: references }) } } : {}),
  } as unknown as Context
  return { state, registered, setup: registerRoles(ctx, parseOptions({ agents: ["atlas"] }), {
    controller, state, source, homeRepoStore, directory: (id) => Effect.succeed(id === "owner" ? fixture.home : fixture.repoA), trace: () => {},
  }) }
}

test("Repo metadata accepts one alias, preserves omission, and rejects blank, multiple, repeated or malformed aliases", () => {
  const fixtureData = fixture()
  writePlan(fixtureData.home, [ticketText(), ticketText("  Repo.A_1-2  ")])
  expect(plan(fixtureData.home).tickets.map((ticket) => ticket.repo)).toEqual([undefined, "Repo.A_1-2"])
  for (const value of ["", "   ", "a b", "a,b", "../repo", "-repo", "a".repeat(65), "repo-a\n**Repo:** repo-b"]) {
    writePlan(fixtureData.home, [ticketText(value), ticketText("repo-b")])
    const result = loadPlan(fixtureData.home, "cross-sync")
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.errors.join()).toContain('"**Repo:**" must name one')
  }
})

test("single-repo compilation and worktree paths stay compatible; --parallel is opt-in and requires distinct repositories", () => {
  const fixtureData = fixture()
  writePlan(fixtureData.home, [ticketText(), ticketText(undefined, "01")])
  const plain = prepare(fixtureData).definition
  expect(plain).toEqual(compilePlan(plan(fixtureData.home), git(fixtureData.home, "rev-parse", "HEAD")))
  expect(parseStartWork("cross-sync")).toEqual({ ok: true, args: { plan: "cross-sync", worktree: false, makePr: false, ship: false } })
  expect(args("--parallel").parallel).toBe(true)
  for (const flags of ["--parallel", "--parallel --worktree", "--parallel --ship"]) expect(() => prepare(fixtureData, flags)).toThrow("single-repo")
  expect(existsSync(`${fixtureData.home}-wt`)).toBe(false)
  const shipped = prepare(fixtureData, "--ship").definition
  expect(shipped.directory).toBe(`${fixtureData.home}-wt/cross-sync`)
  expect(shipped.maxParallel).toBe(1)
  expect(shipped.nodes.map((item) => item.id)).toEqual(["t01", "t02", "review-standards", "review-spec", "fix", "accept", "pr", "ship"])
  expect(shipped.nodes.every((item) => item.directory === undefined && item.worktree === undefined)).toBe(true)
  expect(node(shipped, "t01").prompt).toContain("Read the spec .iolaus/plans/cross-sync/spec.md")
  expect(loadPlan(shipped.directory!, "cross-sync").ok).toBe(true)
})

test("tickets select one exact checkout or base; a command base implies isolation", () => {
  const { home } = fixture()
  writePlan(home, [ticketText() + "**Worktree:** branch:feat/a\n", ticketText() + "**Worktree:** path:/two words/tree\n", ticketText() + "**Base ref:** origin/main\n"])
  expect(plan(home).tickets).toMatchObject([{ worktree: { kind: "branch", value: "feat/a" } }, { worktree: { kind: "path", value: "/two words/tree" } }, { baseRef: "origin/main" }])
  for (const metadata of ["Worktree:**", "Worktree:** feat/a", "Worktree:** path:~/a", "Worktree:** path:/a/*", "Worktree:** path:/a/\tbad", "Worktree:** branch:foo..bar",
    "Worktree:** branch:a\n**Worktree:** branch:a", "Base ref:** main\n**Base ref:** main", "Base ref:** origin/main~2", "Base ref:** HEAD\n**Worktree:** branch:a"]) {
    writePlan(home, [ticketText() + `**${metadata}\n`]); expect(loadPlan(home, "cross-sync").ok).toBe(false)
  }
  expect(args("--base-ref origin/main")).toMatchObject({ baseRef: "origin/main", worktree: true })
  for (const flags of ["--base-ref", "--base-ref --ship", "--base-ref main --base-ref main", "--base-ref main^2"]) expect(parseStartWork(flags).ok).toBe(false)
})

const commit = (directory: string) => git(directory, "-c", "user.name=QA", "-c", "user.email=qa@example.test", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "topic work")
const selector = (metadata: string, repo?: string) => ticketText(repo) + `**${metadata}\n`
function storeFor(fixture: Fixture) {
  const store = new HomeRepoStore(fixture.databasePath)
  cleanup.push(() => store.close())
  return store
}

test("borrowed branch and path selectors share one checkout, pin both review diffs and never authorize cleanup", () => {
  const data = fixture(), path = join(data.root, "borrower's tree"), base = git(data.home, "rev-parse", "HEAD")
  git(data.home, "update-ref", "refs/remotes/origin/main", base)
  git(data.home, "worktree", "add", "-qb", "feat/actual", path)
  commit(path)
  const head = git(path, "rev-parse", "HEAD")
  writePlan(data.home, [selector("Worktree:** branch:feat/actual"), selector(`Worktree:** path:${path}`), ticketText()])
  for (const flags of ["", "--worktree", "--make-pr", "--ship --light"]) {
    const { definition, deliveries, manifests } = prepare(data, flags)
    expect(deliveries).toHaveLength(1)
    expect(deliveries[0]).toMatchObject({ directory: path, branch: "feat/actual", ownership: "borrowed", cleanupEligible: false, reviewBaseOid: head })
    expect(manifests[0].ticketIDs).toEqual(["01", "02", "03"])
    expect(node(definition, "t03").directory).toBe(path)
    expect(node(definition, "t01").prompt).toContain(join(data.home, ".iolaus/plans"))
    expect(node(definition, "accept").prompt).toContain("borrowed checkout will not be removed")
    for (const review of definition.nodes.filter((node) => node.id.startsWith("review"))) {
      expect(review.prompt).toContain(`git -C '${path.replaceAll("'", "'\\''")}' diff ${head}`)
      if (flags.includes("--make-pr") || flags.includes("--ship")) expect(review.prompt).toContain(`diff ${base}`)
    }
    if (node(definition, "pr")) {
      expect(node(definition, "pr").prompt).toContain("git push -u origin 'feat/actual'")
      expect(node(definition, "pr").prompt).toContain("gh pr create --base 'main'")
      expect(node(definition, "accept").prompt).toContain("1 pre-existing topic commit")
    }
    if (node(definition, "ship")) {
      expect(node(definition, "ship").prompt).toContain(`Do NOT remove ${path}; it is a borrowed worktree.`)
      expect(node(definition, "ship").prompt).not.toContain("worktree remove")
    }
  }
  expect(git(data.home, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(2)
  expect(existsSync(join(path, ".iolaus"))).toBe(false)
})

test.each(["--base-ref origin/main", "ticket"])('pinned creation from %s leaves the dirty source and authoritative plan untouched', (mode) => {
  const data = fixture(), store = storeFor(data), base = git(data.home, "rev-parse", "HEAD")
  git(data.home, "update-ref", "refs/remotes/origin/main", base)
  git(data.home, "switch", "-qc", "feature/current"); commit(data.home)
  const head = git(data.home, "rev-parse", "HEAD")
  writeFileSync(join(data.home, "file.txt"), "unfinished work")
  writePlan(data.home, [mode === "ticket" ? selector("Base ref:** origin/main") : ticketText()])
  const prepare = () => prepareStartWork(plan(data.home), data.home, args(mode === "ticket" ? "" : mode), [], { store })
  const prepared = prepare(), delivery = prepared.deliveries[0]
  expect(delivery).toMatchObject({ ownership: "created", cleanupEligible: true, reviewBaseOid: base })
  expect(store.getCreationByPath(delivery.directory)).toMatchObject({ creationID: delivery.creationID, ownerKind: "plan", requestedBaseRef: "origin/main", baseOid: base, phase: "created" })
  expect(git(delivery.directory, "rev-parse", "HEAD")).toBe(base)
  expect(git(data.home, "rev-parse", "HEAD")).toBe(head)
  expect(git(data.home, "branch", "--show-current")).toBe("feature/current")
  expect(readFileSync(join(data.home, "file.txt"), "utf8")).toBe("unfinished work")
  expect(existsSync(join(delivery.directory, ".iolaus/plans"))).toBe(false)
  expect(prepared.definition.directory).toBeUndefined()
  expect(verifyPlanTargets("cross-sync", data.home, prepared.manifests, undefined, store)).toBe(true)
  expect(() => prepare()).toThrow("absent")
  prepared.releaseClaims()
  expect(verifyPlanTargets("cross-sync", data.home, prepared.manifests, undefined, store)).toBe(false)
})

test("preflight rejects missing, main, foreign, detached, locked, prunable, dirty and conflicting borrowed checkouts", () => {
  const data = fixture(), tree = join(data.root, "topic"), other = join(data.root, "other")
  git(data.repoB, "worktree", "add", "-qb", "feat/a", tree)
  git(data.repoB, "worktree", "add", "-qb", "feat/b", other)
  const reject = (value: string, error: RegExp = /linked worktree/) => {
    writePlan(data.home, [ticketText("repo-a"), selector(`Worktree:** ${value}`, "repo-b")])
    expect(() => prepare(data, "--worktree")).toThrow(error)
    expect(existsSync(`${data.repoA}-wt`)).toBe(false)
  }
  for (const value of ["branch:missing", "branch:main", `path:${data.repoB}`, `path:${data.repoA}`]) reject(value)
  writePlan(data.home, [selector("Worktree:** branch:feat/a", "repo-b"), selector("Worktree:** branch:feat/b", "repo-b")])
  expect(() => prepare(data)).toThrow(/01 and 02/)
  git(data.repoB, "worktree", "lock", tree); reject("branch:feat/a"); git(data.repoB, "worktree", "unlock", tree)
  writeFileSync(join(tree, "wip"), "keep"); reject("branch:feat/a", /clean/)
  expect(readFileSync(join(tree, "wip"), "utf8")).toBe("keep")
  git(other, "switch", "--detach", "HEAD"); reject(`path:${other}`)
  renameSync(tree, tree + "-moved"); reject("branch:feat/a")
}, 20_000)

test("conflicting options, missing production refs, protected heads and unrelated history fail before creation", () => {
  const data = fixture(), tree = join(data.root, "integration"), head = git(data.repoA, "rev-parse", "HEAD")
  git(data.repoA, "worktree", "add", "-qb", "release/integration", tree)
  const config = { homeRoot: data.home, repoRoot: data.repoA, prodBranch: "production", integrationBranch: "origin/release/integration", guardIntegrationAncestry: true }
  const run = (flags: string) => prepareStartWork(plan(data.home), data.home, args(flags), data.references, { repositories: [config] })
  writePlan(data.home, [selector("Worktree:** branch:release/integration", "repo-a")])
  expect(() => run("--base-ref HEAD")).toThrow("cannot be combined")
  expect(() => run("--worktree ./override")).toThrow("conflicts")
  expect(() => run("--make-pr")).toThrow("Missing commit")
  expect(() => prepare(data, "--make-pr")).toThrow("Cannot determine PR base")
  git(data.repoA, "update-ref", "refs/remotes/origin/production", head)
  expect(() => run("--ship")).toThrow("protected branch")
  git(tree, "switch", "--orphan", "topic/unrelated"); commit(tree)
  writePlan(data.home, [selector(`Worktree:** path:${tree}`, "repo-a")])
  expect(() => run("--ship")).toThrow("unrelated histories")
  writePlan(data.home, [selector("Base ref:** topic/unrelated", "repo-a")])
  expect(() => run("")).toThrow("ancestor of production")
  expect(() => run("--base-ref HEAD")).toThrow("Conflicting base refs")
  writePlan(data.home, [selector("Base ref:** main", "repo-a"), selector("Base ref:** HEAD", "repo-a")])
  expect(() => run("")).toThrow("Conflicting base refs")
  writePlan(data.home, [selector("Base ref:** main", "repo-a"), selector(`Worktree:** path:${tree}`, "repo-a")])
  expect(() => run("")).toThrow("cannot be combined")
  writePlan(data.home, [ticketText("repo-a"), ticketText("repo-b")])
  expect(() => run("--base-ref HEAD")).toThrow("single repository")
  expect(existsSync(`${data.repoA}-wt`)).toBe(false)
})

test("preparing and active claims fence a second Home Repo before materialization; terminal retry must reacquire the checkout", async () => {
  const data = fixture(), store = storeFor(data), tree = join(data.root, "shared"), otherHome = join(data.root, "second-home")
  git(data.repoA, "worktree", "add", "-qb", "topic/shared", tree)
  writePlan(data.home, [selector("Worktree:** branch:topic/shared", "repo-a")])
  writePlan(otherHome, [selector("Base ref:** HEAD", "repo-b"), selector(`Worktree:** path:${tree}`, "repo-a")])
  const reserve = (home: string) => prepareStartWork(plan(home), home, args("--no-review"), data.references, { store })
  const prepared = reserve(data.home), paused = Promise.withResolvers<void>()
  const host = controller(data, { homeRepoStore: store, onEvent: (event) => { if (event.type === "node.waiting") paused.resolve() } })
  const blocked = () => { expect(() => reserve(otherHome)).toThrow(/claim/i); expect(existsSync(`${data.repoB}-wt`)).toBe(false) }
  blocked()
  const run = await Effect.runPromise(host.create(prepared.definition, "owner", "cross-sync", prepared))
  await paused.promise
  prepared.releaseClaims()
  expect(store.getPlanTargets(run.runID).map((row) => row.target)).toEqual([...prepared.manifests])
  blocked()
  await Effect.runPromise(host.approve(run.runID, "owner", "accept"))
  expect((await Effect.runPromise(host.wait(run.runID, "owner"))).status).toBe("completed")
  const next = reserve(otherHome)
  await expect(Effect.runPromise(host.retry(run.runID, "owner", "t01"))).rejects.toThrow(/claim/i)
  expect((await Effect.runPromise(host.snapshot(run.runID, "owner"))).run.status).toBe("completed")
  next.releaseClaims()
  await Effect.runPromise(host.retry(run.runID, "owner", "t01"))
  expect(() => reserve(data.home)).toThrow(/claim/i)
  await Effect.runPromise(host.cancel(run.runID, "owner"))
  reserve(data.home).releaseClaims()
}, 15_000)

test("claim activation and run creation roll back together, and the prompt hook releases preparation after failed create", async () => {
  const data = fixture(), store = storeFor(data), host = controller(data, { homeRepoStore: store }), tree = join(data.root, "borrowed")
  git(data.repoA, "worktree", "add", "-qb", "feat/a", tree)
  writePlan(data.home, [selector("Worktree:** branch:feat/a", "repo-a")])
  const reserve = () => prepareStartWork(plan(data.home), data.home, args(), data.references, { store })
  const prepared = reserve()
  await expect(Effect.runPromise(host.create(prepared.definition, "owner", "cross-sync", { ...prepared, claimIDs: [...prepared.claimIDs, "absent"] }))).rejects.toThrow()
  writeFileSync(join(tree, "late-wip"), "keep")
  await expect(Effect.runPromise(host.create(prepared.definition, "owner", "cross-sync", prepared))).rejects.toThrow("plan target")
  expect(readFileSync(join(tree, "late-wip"), "utf8")).toBe("keep")
  rmSync(join(tree, "late-wip"))
  expect(await Effect.runPromise(host.list())).toEqual([])
  prepared.releaseClaims()
  const failing: DagController = { ...host, create: () => Effect.fail(new DagValidationError("admission refused")) }
  const harness = hooks(data, failing, () => Effect.succeed({ agent: "atlas", native: false, primaryAllowed: true, atlasTicket: false }), undefined, data.references, store)
  await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    yield* harness.setup
    const request = { sessionID: "owner", prompt: { text: "/start-work cross-sync" } }
    yield* harness.registered.get("prompt")!(request)
    expect(request.prompt.text).toContain("admission refused")
  })))
  reserve().releaseClaims()
  expect(git(tree, "branch", "--show-current")).toBe("feat/a")
})

test("a materialization failure releases the entire batch, records unresolved creations and leaves borrowed work intact", () => {
  const data = fixture(), store = storeFor(data), borrowed = join(data.root, "borrowed")
  git(data.home, "worktree", "add", "-qb", "topic/keep", borrowed)
  commit(borrowed)
  const before = git(borrowed, "rev-parse", "HEAD")
  writePlan(data.home, [selector("Base ref:** main", "repo-a"), selector("Worktree:** branch:topic/keep"), selector("Base ref:** main", "repo-b")])
  const hook = join(data.repoB, ".git/hooks/post-checkout")
  writeFileSync(hook, "#!/bin/sh\nexit 1\n"); chmodSync(hook, 0o755)
  expect(() => prepareStartWork(plan(data.home), data.home, args(), data.references, { store })).toThrow()
  for (const repo of [data.repoA, data.repoB]) expect(store.getCreationByPath(`${repo}-wt/iolaus-cross-sync`)?.phase).toBe("unresolved")
  expect(git(borrowed, "rev-parse", "HEAD")).toBe(before)
  writePlan(data.home, [selector("Worktree:** branch:topic/keep"), ticketText(), ticketText()])
  prepareStartWork(plan(data.home), data.home, args(), [], { store }).releaseClaims()
})

test("startup reconciles an interrupted run's claims without stealing an unattached preparation", async () => {
  const data = fixture(), store = storeFor(data), paused = Promise.withResolvers<void>()
  writePlan(data.home, [ticketText()])
  const reserve = () => prepareStartWork(plan(data.home), data.home, args("--no-review"), [], { store })
  const prepared = reserve(), host = controller(data, { onEvent: (event) => { if (event.type === "node.waiting") paused.resolve() } })
  const run = await Effect.runPromise(host.create(prepared.definition, "owner", "cross-sync", prepared))
  await paused.promise
  await Effect.runPromise(host.close)
  const db = new Database(data.databasePath)
  try { db.run("UPDATE dag_runs SET status = 'interrupted' WHERE run_id = ?", [run.runID]) } finally { db.close() }
  expect(() => reserve()).toThrow(/claim/i)
  store.reservePlanClaims([{ claimID: "other", homeRoot: data.home, commonDir: data.repoA, targetPath: data.repoA, plan: "other" }])
  controller(data)
  reserve().releaseClaims()
  expect(store.releaseClaimsByClaim("other")).toBe(1)
})

test("coordinated shipping retains every checkout until the final merged-repo cleanup; borrowed paths never enter removal commands", () => {
  const data = fixture(), borrowed = join(data.root, "keep")
  git(data.repoA, "worktree", "add", "-qb", "topic/keep", borrowed)
  git(data.repoA, "update-ref", "refs/remotes/origin/main", "HEAD")
  writePlan(data.home, [selector("Worktree:** branch:topic/keep", "repo-a"), ticketText("repo-b")])
  const { definition } = prepare(data, "--ship")
  validateDefinition(definition)
  expect(node(definition, "ship-repo-a").prompt).toContain(`Do NOT remove ${borrowed}`)
  expect(node(definition, "ship-repo-b").prompt).toContain("after all repositories finish shipping")
  const cleanup = node(definition, "cleanup")
  expect(cleanup.dependsOn).toEqual(["ship-repo-a", "ship-repo-b"])
  expect(cleanup.prompt).not.toContain(borrowed)
  expect(cleanup.prompt).toContain(`git -C ${data.repoB} worktree remove ${data.repoB}-wt/iolaus-cross-sync`)
})

test.each(["selector", "checkout"])('%s drift revokes ticket, tool, reply, downstream launch and retry authority', async (drift) => {
  const data = fixture(), store = storeFor(data), tree = join(data.root, "topic"), paused = Promise.withResolvers<void>()
  git(data.repoA, "worktree", "add", "-qb", "feat/a", tree)
  git(data.repoA, "update-ref", "refs/remotes/origin/main", git(data.repoA, "rev-parse", "HEAD"))
  writePlan(data.home, [selector("Worktree:** branch:feat/a", "repo-a")])
  const prepared = prepareStartWork(plan(data.home), data.home, args("--make-pr --no-review"), data.references, { store })
  const host = controller(data, { homeRepoStore: store, onEvent: (event) => { if (event.type === "node.waiting") paused.resolve() } })
  const run = await Effect.runPromise(host.create(prepared.definition, "owner", "cross-sync", prepared))
  await paused.promise
  const sessions = { owner: { agent: "atlas" }, ses_t01: { agent: "atlas", metadata: { iolaus_dag_run: run.runID, iolaus_dag_node: "t01" } } } satisfies Record<string, TierSession>
  const source = (id: string) => tierSource(id, (key) => Effect.succeed(sessions[key as keyof typeof sessions]), host.lineage)
  const harness = hooks(data, host, source, sessions, data.references, store), record = await Effect.runPromise(host.node(run.runID, "owner", "t01"))
  const role = { role: "ticket", plan: "cross-sync" } as const
  await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    yield* harness.setup
    yield* harness.registered.get("prompt")!({ sessionID: "ses_t01", prompt: { text: "continue" } })
    const call = () => harness.registered.get("execute.before")!({ sessionID: "ses_t01", agent: "atlas", tool: "patch", input: {} })
    const before = yield* source("ses_t01")
    expect(before).toMatchObject({ atlasNodeID: "t01", atlasTargets: prepared.manifests })
    expect(atlasTicketValid(role, before, store)).toBe(true)
    yield* call()
    if (drift === "selector") writePlan(data.home, [selector("Worktree:** branch:feat/b", "repo-a")])
    else git(tree, "switch", "-qc", "feat/b")
    expect(atlasTicketValid(role, yield* source("ses_t01"), store)).toBe(false)
    expect((yield* Effect.exit(call()))._tag).toBe("Failure")
    expect((yield* Effect.exit(admitAtlasReply(run, record, () => role, source, store)))._tag).toBe("Failure")
  })))
  await Effect.runPromise(host.approve(run.runID, "owner", "accept"))
  const failed = await Effect.runPromise(host.wait(run.runID, "owner"))
  expect(failed.status).toBe("failed")
  expect(failed.nodes.find((entry) => entry.definition.id === "pr")).toMatchObject({ status: "failed", error: expect.stringContaining("plan target") })
  await expect(Effect.runPromise(host.retry(run.runID, "owner", "pr"))).rejects.toThrow("plan target")
})

test("multi-repo worktrees are shared per repository, with absolute plan paths, evidence bindings and per-repo delivery", () => {
  const fixtureData = fixture()
  writePlan(fixtureData.home, [ticketText("repo-a"), ticketText("repo-b"), ticketText("repo-a")])
  const { definition, deliveries } = prepare(fixtureData, "--parallel --ship")
  validateDefinition(definition)
  resolveDirectories(definition, fixtureData.home, fixtureData.references)
  expect(definition.directory).toBeUndefined()
  expect(definition.maxParallel).toBe(2)
  expect(deliveries).toHaveLength(2)
  for (const [alias, repository, ticket] of [["repo-a", fixtureData.repoA, "t01"], ["repo-b", fixtureData.repoB, "t02"]]) {
    const path = `${repository}-wt/iolaus-cross-sync`
    expect(node(definition, ticket)).toMatchObject({ reference: alias, directory: path, dependsOn: [] })
    expect(node(definition, ticket).prompt).toContain(join(fixtureData.home, ".iolaus/plans/cross-sync/spec.md"))
    expect(node(definition, ticket).prompt).toContain(join(fixtureData.home, ".iolaus/plans/cross-sync/tickets/03-slice.md"))
    expect(git(path, "branch", "--show-current")).toBe("iolaus/cross-sync")
    expect(existsSync(join(path, ".iolaus"))).toBe(false)
    expect(node(definition, `pr-${alias}`)).toMatchObject({ reference: alias, directory: path, dependsOn: ["accept"] })
    expect(node(definition, `ship-${alias}`)).toMatchObject({ directory: path, dependsOn: [`pr-${alias}`], inputs: [{ node: `pr-${alias}` }] })
    for (const id of ["review-standards", "review-spec", "fix"]) expect(node(definition, id).prompt).toContain(path)
    for (const id of ["review-standards", "review-spec"]) expect(node(definition, id).prompt).toContain(`git -C '${path}' diff ${git(path, "rev-parse", "HEAD")}`)
    const pr = node(definition, `pr-${alias}`)
    expect(pr.inputs?.map((input) => input.node)).toEqual(["t01", "t02", "t03", "review-standards", "review-spec", "fix"])
    for (const contract of ["show-me", "gh pr create", "PR: <url>", "Do not commit .iolaus/ unless it is already tracked", "Never fabricate evidence", "rollback", "cross-link"]) expect(pr.prompt).toContain(contract)
  }
  expect(node(definition, "t03")).toMatchObject({ directory: node(definition, "t01").directory, dependsOn: ["t01"] })
  for (const id of ["review-standards", "review-spec", "fix"]) expect(node(definition, id).directory).toBeUndefined()
  expect(prepare(fixtureData, "--parallel --ship").deliveries).toEqual(deliveries)
})

test("forward dependencies remain acyclic, and transitive same-repo ordering needs no redundant edge", () => {
  const fixtureData = fixture()
  writePlan(fixtureData.home, [ticketText("repo-a", "02"), ticketText("repo-b", "03"), ticketText("repo-a")])
  const forward = prepare(fixtureData, "--parallel").definition
  validateDefinition(forward)
  expect(node(forward, "t03").dependsOn).toEqual([])
  expect(node(forward, "t01").dependsOn).toEqual(["t02"])
  writePlan(fixtureData.home, [ticketText("repo-a"), ticketText("repo-b", "01"), ticketText("repo-a", "02")])
  expect(node(prepare(fixtureData, "--parallel").definition, "t03").dependsOn).toEqual(["t02"])
  expect(prepare(fixtureData).definition.maxParallel).toBe(1)
})

test("one external repository routes reviews, fixes and delivery there without changing plan authority", () => {
  const fixtureData = fixture()
  writePlan(fixtureData.home, [ticketText("repo-a"), ticketText("repo-a", "01")])
  const definition = prepare(fixtureData, "--ship --worktree ./external-tree").definition
  expect(definition.directory).toBeUndefined()
  expect(definition.maxParallel).toBe(1)
  expect(node(definition, "pr")).toBeDefined()
  expect(node(definition, "ship")).toBeDefined()
  for (const item of definition.nodes.filter((item) => item.kind !== "gate")) expect(item).toMatchObject({ directory: join(fixtureData.home, "external-tree"), reference: "repo-a" })
  expect(existsSync(join(fixtureData.home, "external-tree/.iolaus"))).toBe(false)
  expect(node(definition, "review-spec").prompt).toContain(join(fixtureData.home, ".iolaus/plans/cross-sync/spec.md"))
  expect(() => prepare(fixtureData, "--parallel")).toThrow("single-repo")
})

test("omitted Repo targets Home Repo; alias normalization cannot collide in delivery IDs", () => {
  const fixtureData = fixture()
  fixtureData.references[0] = { ...fixtureData.references[0], name: "Home" }
  fixtureData.references[1] = { ...fixtureData.references[1], name: "home-2" }
  writePlan(fixtureData.home, [ticketText(), ticketText("Home"), ticketText("home-2"), ticketText()])
  const definition = prepare(fixtureData, "--parallel --make-pr").definition
  expect(definition.maxParallel).toBe(3)
  expect(definition.nodes.filter((item) => item.id.startsWith("pr-")).map((item) => item.id)).toEqual(["pr-home", "pr-home-2", "pr-home-2-2"])
  expect(node(definition, "t01").directory).toBe(`${fixtureData.home}-wt/iolaus-cross-sync`)
  expect(node(definition, "t04").dependsOn).toEqual(["t01"])
  expect(existsSync(join(node(definition, "t01").directory!, ".iolaus/plans"))).toBe(false)
  expect(node(definition, "t01").prompt).toContain(join(fixtureData.home, ".iolaus/plans/cross-sync/spec.md"))
})

test("alias, path and git preflight errors create no worktrees; all invalid aliases are reported", () => {
  const fixtureData = fixture()
  fixtureData.references.push({ name: "remote", path: fixtureData.repoB, source: { type: "git" } })
  writePlan(fixtureData.home, [ticketText("repo-a"), ticketText("ghost"), ticketText("remote")])
  expect(() => prepare(fixtureData, "--worktree")).toThrow(/ghost[\s\S]*remote/)
  writePlan(fixtureData.home, [ticketText("repo-a"), ticketText("repo-b"), ticketText("repo-a")])
  expect(() => prepare(fixtureData, "--worktree ./shared")).toThrow("applies to a single repository")
  rmSync(join(fixtureData.repoB, ".git"), { recursive: true })
  writeFileSync(join(fixtureData.repoB, ".git"), "gitdir: ./missing\n")
  expect(() => prepare(fixtureData, "--worktree")).toThrow("every target")
  expect(existsSync(`${fixtureData.repoA}-wt`)).toBe(false)
  expect(existsSync(`${fixtureData.repoB}-wt`)).toBe(false)
  expect(existsSync(join(fixtureData.home, "shared"))).toBe(false)
})

test("aliases, symlinks and existing worktrees of one repository share one delivery and one serial lane", () => {
  const fixtureData = fixture()
  const alias = join(fixtureData.root, "alias"), tree = join(fixtureData.root, "other-tree")
  symlinkSync(fixtureData.repoA, alias)
  ensureWorktree(fixtureData.repoA, tree, "iolaus/other")
  fixtureData.references.push({ name: "alias", path: alias, source: { type: "local" } }, { name: "tree", path: tree, source: { type: "local" } })
  writePlan(fixtureData.home, [ticketText("repo-a"), ticketText("alias"), ticketText("tree")])
  expect(() => prepare(fixtureData, "--parallel --worktree")).toThrow("single-repo")
  writePlan(fixtureData.home, [ticketText("repo-a"), ticketText("alias"), ticketText("tree"), ticketText("repo-b")])
  expect(() => prepare(fixtureData, "--parallel")).toThrow("different working directories")
  const prepared = prepare(fixtureData, "--parallel --ship")
  expect(prepared.deliveries).toHaveLength(2)
  expect(prepared.definition.maxParallel).toBe(2)
  expect(node(prepared.definition, "t02").dependsOn).toEqual(["t01"])
  expect(node(prepared.definition, "t03").dependsOn).toEqual(["t02"])
  expect(node(prepared.definition, "t03").directory).toBe(node(prepared.definition, "t01").directory)
  resolveDirectories(prepared.definition, fixtureData.home, fixtureData.references)
})

test("the scheduler runs different repositories together and never overlaps the same repository", async () => {
  const fixtureData = fixture()
  writePlan(fixtureData.home, [ticketText("repo-a"), ticketText("repo-b"), ticketText("repo-a")])
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), paused = Promise.withResolvers<void>()
  const running = new Set<string>(), calls: string[] = []
  const host = controller(fixtureData, {
    runner: runnerFromPromise({
      async start(input) { calls.push(input.node.id); return { nodeID: input.node.id, attempt: input.attempt, sessionID: `ses_${input.node.id}` } },
      async wait(ref) {
        if (["t01", "t02"].includes(ref.nodeID)) { running.add(ref.nodeID); if (running.size === 2) entered.resolve(); await release.promise; running.delete(ref.nodeID) }
        if (ref.nodeID === "t03") expect(running.has("t01")).toBe(false)
        return { payload: { text: ref.nodeID.startsWith("review-") ? "VERDICT: PASS" : "done" } }
      }, async cancel() {},
    }), onEvent: (event) => { if (event.type === "node.waiting") paused.resolve() },
  })
  const run = await Effect.runPromise(host.create(prepare(fixtureData, "--parallel").definition, "owner", "cross-sync"))
  await entered.promise
  expect(calls).toEqual(["t01", "t02"])
  release.resolve()
  await paused.promise
  expect((await Effect.runPromise(host.node(run.runID, "owner", "fix"))).status).toBe("skipped")
  await Effect.runPromise(host.approve(run.runID, "owner", "accept"))
  expect((await Effect.runPromise(host.wait(run.runID, "owner"))).status).toBe("completed")
})

test("authorized runs pass authoritative plan access scoped to exactly one plan to foreign sessions", async () => {
  const fixtureData = fixture(), calls: DagRunnerStart[] = []
  writePlan(fixtureData.home, [ticketText("repo-a")])
  const paused = Promise.withResolvers<void>()
  const host = controller(fixtureData, {
    runner: runnerFromPromise({ async start(input) { calls.push(input); return { nodeID: input.node.id, attempt: 1, sessionID: `ses_${input.node.id}` } }, async wait() { return { payload: { text: "VERDICT: PASS" } } }, async cancel() {} }),
    onEvent: (event) => { if (event.type === "node.waiting") paused.resolve() },
  })
  await Effect.runPromise(host.create(prepare(fixtureData).definition, "owner", "cross-sync"))
  await paused.promise
  const planDirectory = join(fixtureData.home, ".iolaus/plans/cross-sync")
  expect(calls.length).toBeGreaterThan(0)
  expect(calls.every((input) => input.planDirectory === planDirectory)).toBe(true)
  const sessions: { permissions?: PermissionRule[] }[] = []
  const runner = createOpenCodeDagRunner({ location: { directory: fixtureData.home }, experimental: { generate: {} }, session: {
    create: (input: { permissions?: PermissionRule[] }) => { sessions.push(input); return Effect.succeed({ id: "ses_plan" }) },
  } } as never)
  const input = calls[0]
  await Effect.runPromise(runner.start(input))
  const rules: PermissionRule[] = [{ action: "external_directory", resource: "*", effect: "deny" }, ...sessions[0].permissions ?? []]
  for (const path of [planDirectory, join(planDirectory, "spec.md"), join(planDirectory, "tickets/01-slice.md")]) expect(evaluate("external_directory", path, rules)).toBe("allow")
  for (const path of [`${planDirectory}-other/spec.md`, join(fixtureData.home, "file.txt")]) expect(evaluate("external_directory", path, rules)).toBe("deny")
  expect(evaluate("edit", join(planDirectory, "spec.md"), rules)).toBe("ask")
  for (const extra of [{ planDirectory: undefined }, { runID: undefined }, { node: { ...input.node, directory: fixtureData.home } }]) {
    await Effect.runPromise(runner.start({ ...input, ...extra }))
    expect(sessions.at(-1)?.permissions?.some((rule) => rule.action === "external_directory")).not.toBe(true)
  }
})

test("foreign lineage anchors Atlas and nested Atlas to Home Repo, including tool and reply admission and revocation", async () => {
  const fixtureData = fixture()
  writePlan(fixtureData.home, [ticketText("repo-a"), ticketText("repo-b")])
  const paused = Promise.withResolvers<void>()
  const host = controller(fixtureData, { onEvent: (event) => { if (event.type === "node.waiting") paused.resolve() } })
  const definition = prepare(fixtureData, "--parallel --make-pr").definition
  const run = await Effect.runPromise(host.create(definition, "owner", "cross-sync"))
  await paused.promise
  const external = node(definition, "t01").directory!
  const childHost = controller(fixtureData, { directory: external })
  expect((await Effect.runPromise(childHost.lineage(run.runID, "t01", "ses_t01")))?.atlasPlanDirectory).toBe(fixtureData.home)
  expect(await Effect.runPromise(childHost.lineage(run.runID, "t01", "forged"))).toBeUndefined()
  expect(await Effect.runPromise(childHost.lineage(run.runID, "t02", "ses_t02"))).toBeUndefined()
  const sessions: Record<string, TierSession> = { owner: { agent: "atlas" }, ses_t01: { agent: "atlas", metadata: { iolaus_dag_run: run.runID, iolaus_dag_node: "t01" } }, nested: { agent: "atlas", parentID: "ses_t01" }, unbound: { agent: "atlas" } }
  const source = (id: string) => tierSource(id, (id) => Effect.succeed(sessions[id]), childHost.lineage)
  const role = { role: "ticket", plan: "cross-sync" } as const
  for (const id of ["ses_t01", "nested"]) expect(await Effect.runPromise(source(id))).toMatchObject({ atlasPlan: "cross-sync", atlasPlanDirectory: fixtureData.home, atlasTicket: true })
  const harness = hooks(fixtureData, childHost, source, sessions)
  const record = await Effect.runPromise(host.node(run.runID, "owner", "t01"))
  await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    yield* harness.setup
    for (const id of ["ses_t01", "nested"]) {
      yield* harness.registered.get("prompt")!({ sessionID: id, prompt: { text: "continue" } })
      expect(readRole(harness.state, id)).toEqual(role)
      yield* harness.registered.get("execute.before")!({ sessionID: id, agent: "atlas", tool: "patch", input: {} })
    }
    yield* admitAtlasReply(run, record, (id) => readRole(harness.state, id), source)
    writeFileSync(join(fixtureData.home, ".iolaus/plans/cross-sync/tickets/01-slice.md"), ticketText("repo-a repo-b"))
    expect(atlasTicketValid(role, yield* source("nested"))).toBe(false)
    expect((yield* Effect.exit(admitAtlasReply(run, record, () => role, source)))._tag).toBe("Failure")
    writeFileSync(join(fixtureData.home, ".iolaus/plans/cross-sync/tickets/01-slice.md"), ticketText("repo-a"))
    expect((yield* Effect.exit(harness.registered.get("execute.before")!({ sessionID: "unbound", agent: "atlas", tool: "patch", input: {} })))._tag).toBe("Failure")
    writePlan(external, [ticketText()])
    rmSync(join(fixtureData.home, ".iolaus/plans/cross-sync/spec.md"))
    for (const id of ["ses_t01", "nested"]) {
      expect(atlasTicketValid(role, yield* source(id))).toBe(false)
      expect((yield* Effect.exit(harness.registered.get("execute.before")!({ sessionID: id, agent: "atlas", tool: "patch", input: {} })))._tag).toBe("Failure")
    }
    expect((yield* Effect.exit(admitAtlasReply(run, record, () => role, source)))._tag).toBe("Failure")
  })))
  await expect(Effect.runPromise(host.amend(run.runID, "owner", { ...definition, directory: external }))).rejects.toThrow("plan directory cannot be amended")
})

test("single-repo worktree plan deletion cannot fall back to the owner's valid copy, across reload", async () => {
  const fixtureData = fixture()
  writePlan(fixtureData.home, [ticketText()])
  const prepared = prepare(fixtureData, "--worktree"), paused = Promise.withResolvers<void>()
  const host = controller(fixtureData, { onEvent: (event) => { if (event.type === "node.waiting") paused.resolve() } })
  const run = await Effect.runPromise(host.create(prepared.definition, "owner", "cross-sync"))
  await paused.promise
  const external = prepared.definition.directory!
  const foreign = controller(fixtureData, { directory: external })
  await Effect.runPromise(foreign.close)
  const restored = controller(fixtureData, { directory: external })
  const link = await Effect.runPromise(restored.lineage(run.runID, "t01", "ses_t01"))
  expect(link?.atlasPlanDirectory).toBe(external)
  const source = await Effect.runPromise(tierSource("ses_t01", (id) => Effect.succeed(id === "owner" ? { agent: "atlas" } : { agent: "atlas", metadata: { iolaus_dag_run: run.runID, iolaus_dag_node: "t01" } }), restored.lineage))
  const role = { role: "ticket", plan: "cross-sync" } as const
  expect(atlasTicketValid(role, source)).toBe(true)
  rmSync(join(external, ".iolaus/plans/cross-sync"), { recursive: true })
  expect(loadPlan(fixtureData.home, "cross-sync").ok).toBe(true)
  expect(atlasTicketValid(role, source)).toBe(false)
})

test("the prompt hook supports absent reference mocks for legacy plans and rejects missing registries or aliases before creating runs", async () => {
  const fixtureData = fixture(), host = controller(fixtureData)
  const source = () => Effect.succeed({ agent: "atlas", primaryAllowed: true, atlasTicket: false, native: false })
  for (const references of [undefined, fixtureData.references]) {
    const harness = hooks(fixtureData, host, source, undefined, references)
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      yield* harness.setup
      writePlan(fixtureData.home, [ticketText("ghost")])
      const rejected = { sessionID: "owner", prompt: { text: "/start-work cross-sync --worktree" } }
      yield* harness.registered.get("prompt")!(rejected)
      expect(rejected.prompt.text).toContain(references ? "Unknown repo alias: ghost" : "Reference registry is unavailable")
      expect(yield* host.list()).toEqual([])
      writePlan(fixtureData.home, [ticketText()])
      const parallel = { sessionID: "owner", prompt: { text: "/start-work cross-sync --parallel --worktree" } }
      yield* harness.registered.get("prompt")!(parallel)
      expect(parallel.prompt.text).toContain("single-repo")
      expect(yield* host.list()).toEqual([])
    })))
  }
  const harness = hooks(fixtureData, host, source)
  await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    yield* harness.setup
    const accepted = { sessionID: "owner", prompt: { text: "/start-work cross-sync" } }
    yield* harness.registered.get("prompt")!(accepted)
    expect(accepted.prompt.text).toContain("Iolaus started run")
    expect(yield* host.list()).toHaveLength(1)
  })))
})
