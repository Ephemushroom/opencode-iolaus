import { afterEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Effect, Stream } from "effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import { createDagController, type DagControllerOptions } from "../src/dag/controller"
import { resolveDirectories, type DagReference } from "../src/dag/directory"
import { fingerprint, graphFingerprint, nodeFingerprint } from "../src/dag/fingerprint"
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
