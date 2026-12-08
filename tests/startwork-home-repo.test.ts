import { afterEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Effect } from "effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import { SessionStateStore } from "../src/state/database"
import { createDagController, type DagController, type DagControllerOptions } from "../src/dag/controller"
import { resolveDirectories, type DagReference } from "../src/dag/directory"
import { DagValidationError } from "../src/dag/errors"
import { validateDefinition } from "../src/dag/graph"
import { createOpenCodeDagRunner, runnerFromPromise, type DagRunnerStart } from "../src/dag/runner"
import { evaluate, type PermissionRule } from "../src/ast-grep/permissions"
import { ensureWorktree } from "../src/dag/worktree"
import type { DagDefinition } from "../src/dag/types"
import { parseOptions } from "../src/config/options"
import { admitAtlasReply, atlasTicketValid } from "../src/roles/authorization"
import { loadPlan, type Plan } from "../src/roles/plan"
import { readRole, registerRoles } from "../src/roles/register"
import { compilePlan, parseStartWork } from "../src/roles/startwork"
import { prepareStartWork } from "../src/roles/targets"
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
const node = (definition: DagDefinition, id: string) => definition.nodes.find((item) => item.id === id)!
function controller(fixture: Fixture, options: Partial<DagControllerOptions> = {}) {
  const controller = createDagController({ directory: fixture.home, databasePath: fixture.databasePath, defaultModel: () => "test/model",
    resolveReferences: () => Effect.succeed(fixture.references),
    runner: runnerFromPromise({
      async start(input) { return { nodeID: input.node.id, attempt: input.attempt, sessionID: `ses_${input.node.id}`, directory: input.node.directory ?? input.directory ?? fixture.home } },
      async wait(ref) { return { payload: { text: ref.nodeID.startsWith("review-") ? "VERDICT: PASS" : `${ref.nodeID} done` } } }, async cancel() {},
    }), ...options })
  cleanup.push(() => Effect.runSync(controller.close))
  return controller
}
type Hook = (event: unknown) => Effect.Effect<unknown, unknown>
function hooks(fixture: Fixture, controller: DagController, source: (id: string) => Effect.Effect<TierSource, DagValidationError>, sessions: Record<string, TierSession> = { owner: { agent: "atlas" } }, references?: readonly DagReference[]) {
  const state = new SessionStateStore(fixture.databasePath)
  cleanup.push(() => state.close())
  const registered = new Map<string, Hook>()
  const ctx = {
    session: { get: ({ sessionID }: { sessionID: string }) => Effect.succeed(sessions[sessionID]), hook: (name: string, hook: Hook) => Effect.sync(() => { registered.set(name, hook) }) },
    tool: { hook: (name: string, hook: Hook) => Effect.sync(() => { registered.set(name, hook) }) },
    ...(references ? { reference: { list: () => Effect.succeed({ data: references }) } } : {}),
  } as unknown as Context
  return { state, registered, setup: registerRoles(ctx, parseOptions({ agents: ["atlas"] }), {
    controller, state, source, directory: (id) => Effect.succeed(id === "owner" ? fixture.home : fixture.repoA), trace: () => {},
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
  expect(loadPlan(node(definition, "t01").directory!, "cross-sync").ok).toBe(true)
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
