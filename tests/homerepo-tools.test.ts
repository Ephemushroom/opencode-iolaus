import { afterEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import type { PermissionRule } from "../src/ast-grep/permissions"
import { createHomeRepoTools, type HomeRepoHost } from "../src/homerepo/tools"
import { parseOptions } from "../src/config/options"
import { buildHomeRepoView } from "../src/homerepo/view"
import { HomeRepoViewSchema } from "../src/dag/rpc"
import { Effect } from "effect"
import { inspectRepository, inspectWorktreeAt } from "../src/homerepo/git"
import { homerepoCreateSchema, homerepoCreateSetSchema, homerepoPruneSchema, homerepoRemoveSchema, homerepoResolveSchema, homerepoStatusSchema } from "../src/homerepo/schema"
import { HomeRepoStore } from "../src/state/home-repo-store"
import type { HomeRepoSession } from "../src/homerepo/ancestry"
import type { RoleRecord } from "../src/roles/guard"

const cleanup: (() => void)[] = []
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close() })
const git = (directory: string, ...args: string[]) => execFileSync("git", args, { cwd: directory, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } }).trim()

function fixture(worktrunk?: HomeRepoHost["worktrunk"]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-homerepo-tools-")))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, "home"), main = join(root, "repo"), container = join(root, "repo-wt")
  mkdirSync(home)
  mkdirSync(main)
  git(main, "init", "-b", "main")
  writeFileSync(join(main, "tracked"), "production")
  git(main, "add", ".")
  git(main, "-c", "user.name=QA", "-c", "user.email=qa@example.test", "commit", "-m", "initial")
  const prod = git(main, "rev-parse", "HEAD")
  git(main, "update-ref", "refs/remotes/origin/main", prod)
  git(main, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
  git(main, "switch", "-c", "dev")
  writeFileSync(join(main, "tracked"), "integration")
  git(main, "-c", "user.name=QA", "-c", "user.email=qa@example.test", "commit", "-am", "integration")
  const integration = git(main, "rev-parse", "HEAD")
  const common = join(main, ".git")
  const store = new HomeRepoStore(join(root, "iolaus.db"))
  cleanup.push(() => store.close())
  const sessions = new Map<string, HomeRepoSession>([["owner", { agent: "build", location: { directory: home } }]])
  const roles = new Map<string, RoleRecord>()
  let rules: readonly PermissionRule[] = [{ action: "*", resource: "*", effect: "allow" }]
  let refs = [{ name: "repo", path: main, source: { type: "local" as const } }]
  let refreshes = 0
  const host: HomeRepoHost & { repositories: import("../src/config/options").HomeRepoRepositoryConfig[]; listStatus: string } = {
    worktrunk,
    homeDirectory: home, repositories: [{ homeRoot: home, repoRoot: main, prodBranch: "main", integrationBranch: "dev" }], listStatus: "ok",
    snapshot: async mode => {
      if (mode !== "self" && host.listStatus !== "ok") throw new Error("Unavailable")
      if (mode === "refresh") { refreshes++; store.syncReferences(home, refs, host.repositories, inspectRepository) }
      return { refs, repositories: host.repositories, shadowed: false }
    },
    sessionInfo: async (id) => { const session = sessions.get(id); if (!session) throw new Error("lookup failed"); return session },
    rules: async () => rules, role: (id) => roles.get(id),
  }
  const tools = createHomeRepoTools(store, host)
  const call = async (name: string, input: unknown, agent = sessions.get("owner")?.agent ?? "build") => {
    const tool = tools.find((entry) => entry.name === name)!
    const result = await tool.execute(input, { sessionID: "owner", agent } as ToolContext)
    return result.output as { ok: boolean; error?: { code: string; message: string; details?: unknown }; [key: string]: unknown }
  }
  const worktree = (slug: string, branch = `task/${slug}`, detached = false) => {
    const path = join(container, slug)
    git(main, "worktree", "add", ...(detached ? ["--detach"] : ["-b", branch]), path, prod)
    return path
  }
  return { root, home, main, common, container, prod, integration, store, host, tools, sessions, roles, call, worktree,
    rules: (value: readonly PermissionRule[]) => { rules = value }, refs: (value: typeof refs) => { refs = value }, refreshes: () => refreshes }
}
const repo = { reference: "repo" }
const scope = { task: "test" }

test("mutation notifications follow set creation and cleanup, never reads or dry runs", async () => {
  const f = fixture()
  const changes: boolean[] = []
  f.host.onChanged = async () => { changes.push(Boolean(f.store.getActiveWorktreeSet(f.home, "notice"))) }
  expect((await f.call("create_set", { task: "notice", branch: "task/notice", repos: [{ repo }], hydrate: false })).ok).toBe(true)
  expect(changes).toEqual([true])
  expect((await f.call("status", {})).ok).toBe(true)
  expect((await f.call("remove", { task: "notice", dryRun: true })).ok).toBe(true)
  expect((await f.call("prune", {})).ok).toBe(true)
  expect(changes).toEqual([true])
  expect((await f.call("remove", { task: "notice", deleteBranch: false })).ok).toBe(true)
  expect(changes).toEqual([true, false])
  expect((await f.call("prune", { dryRun: false })).ok).toBe(true)
  expect(changes).toEqual([true, false, false])
})

function setFixture() {
  const first = fixture(), second = fixture(), third = fixture()
  const names = ["shared", "api", "web"], all = [first, second, third]
  first.refs(all.map((f, i) => ({ name: names[i], path: f.main, source: { type: "local" } })))
  Object.assign(first.host, { repositories: all.map((f, i) => ({ ...f.host.repositories[0], homeRoot: first.home, tags: i ? ["stack"] : ["stack", "seed"], dependsOn: [["web"], [first.common], ["api"]][i] })) })
  const request = { task: "feature", branch: "task/all", tag: "seed", includeDependents: true }
  return { ...first, all, names, second, request }
}

test("set schemas require selection, bound cardinality and exclusive removal forms", () => {
  const input = { task: "set", branch: "task/set" }
  for (const invalid of [{}, { tag: "a,b" }, { repos: [] }, { tag: "a", foo: true }, { repos: [{ repo, slug: "../x" }] }, { repos: Array(17).fill({ repo }) }]) expect(homerepoCreateSetSchema.safeParse({ ...input, ...invalid }).success).toBe(false)
  expect(homerepoCreateSetSchema.parse({ ...input, tag: "a" })).toMatchObject({ bind: true, replaceBindings: false, hydrate: true, fetch: false, includeDependents: false })
  for (const invalid of [{ task: "a", repo }, { task: "a", selector: { branch: "main" } }, { task: "a", repo, selector: { path: "/repo" } }]) expect(homerepoRemoveSchema.safeParse(invalid).success).toBe(false)
})

test("set selection follows reverse transitive dependencies once, applies overrides and bounds status visibility", async () => {
  const { names, all, store, home, call, request, rules } = setFixture()
  const made = await call("create_set", { ...request, repos: [{ repo: { reference: "shared" }, slug: "custom", branch: "fix/core", baseRef: "dev" }] })
  expect(made).toMatchObject({ ok: true, flowTargets: all.map((f, i) => ({ directory: join(f.container, i ? "feature" : "custom"), reference: names[i] })) })
  expect(store.getActiveWorktreeSet(home, "feature")?.members.map(m => m.branch)).toEqual(["fix/core", "task/all", "task/all"])
  expect(store.listBindings(home)).toHaveLength(3)
  expect((await call("create_set", request)).error?.code).toBe("SET_EXISTS")
  const { items } = await call("status", { tag: "seed", includeHealth: true })
  expect((items as Item[]).filter(i => i.type === "repository")).toMatchObject([{ reference: "shared", tags: ["stack", "seed"], dependsOn: ["web"], baseline: { prodBranch: "main", currentBranch: "dev", onProdBranch: false, detached: false, dirtyCount: 0, ahead: 1, behind: 0 } }])
  expect((items as Item[]).filter(i => i.type === "worktree").every(i => i.mergedInProd === false && i.ahead === 1)).toBe(true)
  expect((items as Item[]).some(i => i.type === "worktree_set")).toBe(true)
  expect((await call("status", { tag: "missing" })).items).toEqual([])
  rules([{ action: "*", resource: "*", effect: "allow" }, { action: "external_directory", resource: all[1].main, effect: "deny" }])
  expect(JSON.stringify((await call("status", { query: "feature" })).items)).not.toContain(all[1].common)
  rules([{ action: "*", resource: "*", effect: "allow" }])
  const opts = { task: request.task }, last = join(all[2].container, "feature", "dirty")
  writeFileSync(last, "keep")
  expect((await call("remove", opts)).error?.code).toBe("DIRTY_WORKTREE")
  expect(store.listActiveCreations()).toHaveLength(3)
  expect(existsSync(join(all[0].container, "custom"))).toBe(true)
  rmSync(last)
  expect(await call("remove", { ...opts, dryRun: true })).toMatchObject({ setID: made.setID, removed: false, items: all.map(() => ({ removed: false })) })
  expect(await call("remove", { ...opts, deleteBranch: false })).toMatchObject({ setID: made.setID, removed: true, items: all.map(() => ({ branchAction: "kept_requested" })) })
  expect(store.listBindings(home)).toEqual([]); expect(store.listActiveCreations()).toEqual([])
  expect((await call("remove", opts)).error?.code).toBe("NOT_FOUND")
}, 60000)

test("set preflight checks later claims, metadata permissions, bindings, jj, branches and bases before any reservation or Git creation", async () => {
  const { call, all, request, store, home, rules } = setFixture(), last = all[2], path = join(last.container, "feature")
  const check = async (input: object, code: string) => {
    expect((await call("create_set", input)).error?.code).toBe(code)
    expect(store.hasOpenSetTask(home, "feature")).toBe(false); expect(store.listActiveCreations()).toEqual([])
    expect(existsSync(all[0].container)).toBe(false)
  }
  await check({ ...request, tag: "no-match" }, "NOT_FOUND")
  await check({ ...request, repos: Array(2).fill({ repo: { reference: "api" } }) }, "DUPLICATE_REPOSITORY")
  store.reservePlanClaims([{ claimID: "claimed", plan: "plan", targetPath: path, homeRoot: home, commonDir: last.common }]); await check(request, "ACTIVE_PLAN_CLAIM"); store.releaseClaimsByClaim("claimed")
  for (const resource of [last.main, last.common, path]) {
    rules([{ action: "*", resource: "*", effect: "allow" }, { action: "edit", resource, effect: "deny" }]); await check(request, "PERMISSION_DENIED")
  }
  rules([{ action: "*", resource: "*", effect: "allow" }]); await check({ ...request, baseRef: "absent" }, "OPERATION_FAILED")
  mkdirSync(join(last.main, ".jj")); await check(request, "JJ_COLOCATED_UNSUPPORTED"); rmSync(join(last.main, ".jj"), { recursive: true })
  git(last.main, "branch", request.branch); await check(request, "BRANCH_EXISTS"); git(last.main, "branch", "-d", request.branch)
  expect(store.listRepositories(home)).toEqual([])
  const old = await call("bind", { repo: { reference: "web" }, scope: { task: "feature" }, selector: { branch: "dev" } }); expect(old.ok).toBe(true)
  await check(request, "BINDING_EXISTS")
  expect(await call("create_set", { ...request, replaceBindings: true, hydrate: false })).toMatchObject({ ok: true })
  expect(store.listBindings(home).every(b => b.branch === request.branch)).toBe(true)
}, 60000)

test("mid-set failure rolls back verified work, preserving ambiguous checkouts and independently changed members", async () => {
  const { call, all, second, request, store, home } = setFixture()
  git(second.main, "branch", "task") // refs/heads/task prevents Git from creating refs/heads/task/all.
  const failed = await call("create_set", request)
  expect(failed.error).toMatchObject({ code: "SET_CREATE_FAILED", details: { failed: join(second.container, "feature"), rolledBack: [join(all[0].container, "feature")], unresolved: [] } })
  expect(store.listActiveCreations()).toEqual([]); expect(store.listActiveWorktreeSets(home)).toEqual([])
  for (const f of all) { expect(existsSync(join(f.container, "feature"))).toBe(false); expect(git(f.main, "branch", "--list", request.branch)).toBe("") }
  git(second.main, "branch", "-d", "task")
  const hook = join(second.common, "hooks/post-checkout")
  writeFileSync(hook, `#!/bin/sh\ntouch '${join(all[0].container, "feature/dirty")}'\nexit 1\n`); chmodSync(hook, 0o755)
  expect((await call("create_set", request)).error).toMatchObject({ code: "SET_CREATE_FAILED", details: { rolledBack: [], unresolved: [join(all[0].container, "feature"), join(second.container, "feature")] } })
  expect(store.listActiveCreations().map(c => c.phase)).toEqual(["unresolved", "unresolved"]); expect(store.listBindings(home)).toEqual([])
}, 60000)

test("activation failure rolls back every materialized member but not a concurrent binding", async () => {
  const { call, store, common, main, home, all, request } = setFixture()
  const activate = store.activateWorktreeSet.bind(store)
  store.activateWorktreeSet = (...args) => {
    store.upsertBinding({ homeRoot: home, commonDir: common, scopeKind: "task", scopeKey: request.task, boundPath: main, branch: "dev", worktreeGitDir: common, boundBySession: "other", boundAt: 1 })
    return activate(...args)
  }
  expect((await call("create_set", request)).error).toMatchObject({ code: "SET_CREATE_FAILED", details: { failed: "activation", rolledBack: all.map(f => join(f.container, request.task)).reverse(), unresolved: [] } })
  expect(store.listBindings(home)).toMatchObject([{ boundPath: main, boundBySession: "other" }]); expect(store.listActiveCreations()).toEqual([])
  expect(store.hasOpenSetTask(home, request.task)).toBe(false)
}, 30000)

test("task cleanup falls back to bindings and a set can opt out of binding entirely", async () => {
  const { call, store, home } = fixture(), selector = { branch: "task/fallback" }
  await call("create", { repo, ...selector }); await call("bind", { repo, scope, selector })
  expect(await call("remove", { task: scope.task })).toMatchObject({ ok: true, removed: true, items: [{ removedBindings: 1 }] })
  expect(await call("create_set", { task: scope.task, branch: "task/unbound", bind: false, repos: [{ repo }] })).toMatchObject({ ok: true })
  expect(store.listBindings(home)).toEqual([])
  expect(await call("remove", { task: scope.task })).toMatchObject({ ok: true, removed: true, items: [{ removedBindings: 0 }] })
}, 30000)

test("create hydration is optional and failures preserve the authoritative creation receipt", async () => {
  let calls = 0
  const { call, store } = fixture({ binary: { path: "/nonexistent/iolaus-wt", version: "1.0.0", supportsCopyIgnoredJson: true },
    config: { mode: "copy-ignored", requireInclude: true, timeoutMs: 1000 }, trace: () => { calls++; throw new Error("trace unavailable") } })
  const created = await call("create", { repo, branch: "task/hydrated" })
  expect(created.ok).toBe(true)
  expect(created.hydration).toMatchObject({ status: "failed" })
  expect(store.getCreationByPath(String(created.directory))?.phase).toBe("created")
  expect(inspectWorktreeAt(String(created.directory))?.branch).toBe("task/hydrated")
  expect(calls).toBe(1)
  expect((await call("create", { repo, branch: "task/hydrated" })).ok).toBe(false)
  const skipped = await call("create", { repo, branch: "task/skipped", hydrate: false })
  expect(skipped.ok).toBe(true)
  expect("hydration" in skipped).toBe(false)
  expect(calls).toBe(1)
  expect(homerepoCreateSchema.safeParse({ repo, branch: "task/bad", hydrate: "false" }).success).toBe(false)
})
type Item = { type: string; branch?: string; stale?: boolean; dirtyCount?: number; path?: string; missing?: boolean; [key: string]: unknown }

test("status advertises and scopes reference shorthand before the host can strip it", async () => {
  const f = setFixture()
  const schema = f.tools.find(t => t.name === "status")!.input
  expect(schema).toMatchObject({ type: "object", properties: { reference: expect.anything() } })
  const result = await f.call("status", { reference: "api", includeHealth: true })
  expect(result.items).toHaveLength(2)
  expect((result.items as Item[]).every(item => item.reference === "api")).toBe(true)
  expect((await f.call("status", { reference: "missing" })).error?.code).toBe("NOT_FOUND")
  expect((await f.call("status", { reference: "api", repo: { reference: "web" } })).error?.code).toBe("INVALID_ARGUMENT")
  f.rules([{ action: "*", resource: "*", effect: "allow" }, { action: "external_directory", resource: f.second.main, effect: "deny" }])
  expect((await f.call("status", { reference: "api" })).error?.code).toBe("PERMISSION_DENIED")
}, 15000)

test("scoped reads use live references, coalesce equivalent selectors and keep a linked self's VCS", async () => {
  const f = fixture(), path = f.worktree("jj")
  mkdirSync(join(path, ".jj"))
  f.sessions.set("owner", { agent: "build", location: { directory: path } })
  const scoped = await f.call("status", { repo: { self: true } })
  expect(scoped.items).toContainEqual(expect.objectContaining({ type: "repository", vcs: "jj-colocated" }))
  let reads = 0
  const snapshot = f.host.snapshot
  f.host.snapshot = mode => { reads++; return snapshot(mode) }
  const results = await Promise.all([f.call("status", { repo, includeHealth: true }),
    f.call("status", { reference: "repo", limit: 50, includeHealth: true })])
  expect(reads).toBe(1)
  expect(results[0].ok).toBe(true)
  expect(results[1]).toEqual(results[0])
  expect(f.refreshes()).toBe(0)
  f.refs([])
  expect((await f.call("status", { repo })).error?.code).toBe("NOT_FOUND")
}, 15000)

test("aborting one shared status consumer leaves the other live; the final abort cancels refresh", async () => {
  const f = fixture()
  const status = f.tools.find(tool => tool.name === "status")!
  const start = (signal: AbortSignal) => status.execute({}, { sessionID: "owner", agent: "build", signal } as ToolContext)
  const snapshot = f.host.snapshot
  let refreshSignal: AbortSignal | undefined
  const wait = () => new Promise<void>(started => {
    f.host.snapshot = async (mode, signal) => {
      refreshSignal = signal
      started()
      await new Promise<void>(resolve => setTimeout(resolve, 20))
      signal!.throwIfAborted()
      return snapshot(mode)
    }
  })
  const ready = wait(), one = new AbortController(), two = new AbortController()
  const results = Promise.all([start(one.signal), start(two.signal)])
  await ready
  await Promise.resolve()
  one.abort()
  expect(refreshSignal?.aborted).toBe(false)
  const [aborted, live] = await results
  expect(aborted.output).toMatchObject({ ok: false })
  expect(live.output).toMatchObject({ ok: true })
  const next = wait(), last = new AbortController(), done = start(last.signal)
  await next
  last.abort()
  expect(refreshSignal?.aborted).toBe(true)
  expect((await done).output).toMatchObject({ ok: false })
  expect(f.refreshes()).toBe(1)
})

test("concurrent status yields, shares only pending scans and checks health on the requested live page", async () => {
  const f = fixture()
  const paths = [f.main, f.worktree("a"), f.worktree("b")].sort()
  const trace = join(f.root, "status.trace"), previous = process.env.GIT_TRACE
  process.env.GIT_TRACE = trace
  const scans = () => readFileSync(trace, "utf8").match(/git status --porcelain/g)?.length ?? 0
  try {
    let tick = false
    const timer = setTimeout(() => { tick = true }, 0)
    const results = await Promise.all(Array.from({ length: 3 }, () => f.call("status", { includeHealth: true })))
    clearTimeout(timer)
    expect(tick).toBe(true)
    expect(results.every(r => r.ok)).toBe(true)
    expect(f.refreshes()).toBe(1)
    expect(scans()).toBe(3)
    const first = await f.call("status", { includeHealth: true, limit: 1 })
    expect(first.items).toMatchObject([{ type: "repository", baseline: { dirtyCount: 0 } }])
    expect(scans()).toBe(4)
    writeFileSync(join(paths[0], "late"), "change")
    const second = await f.call("status", { includeHealth: true, limit: 1, cursor: first.nextCursor })
    expect(second.items).toMatchObject([{ type: "worktree", dirtyCount: 1, path: paths[0] }])
    expect(scans()).toBe(5)
    const filtered = await f.call("status", { dirtyOnly: true, includeHealth: true, query: "no-match" })
    expect(filtered.items).toEqual([])
    expect(scans()).toBe(5)
  } finally {
    if (previous === undefined) delete process.env.GIT_TRACE
    else process.env.GIT_TRACE = previous
  }
}, 15000)

test("pending status never bypasses another caller's permission checks or survives failed refresh", async () => {
  const f = fixture()
  const status = f.tools.find(tool => tool.name === "status")!
  f.sessions.set("other", f.sessions.get("owner")!)
  f.host.rules = async id => [{ action: "*", resource: "*", effect: id === "owner" ? "allow" : "deny" }]
  const [allowed, blocked] = await Promise.all([
    f.call("status", { repo }),
    status.execute({ repo }, { sessionID: "other", agent: "build" } as ToolContext),
  ])
  expect(allowed.ok).toBe(true)
  expect(blocked.output).toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } })
  f.host.listStatus = "unavailable"
  expect((await f.call("status", { repo })).error?.code).toBe("REFERENCES_UNAVAILABLE")
  f.host.listStatus = "ok"
  expect((await f.call("status", { repo })).ok).toBe(true)
}, 15000)

test("strict schemas reject extra selectors, invalid paths, branches, bases and limits", () => {
  for (const input of [{ repo, branch: "main" }, { repo, branch: "task/new", extra: true }, { repo, branch: "task/new", baseRef: "HEAD~1" },
    { repo: { ...repo, self: true }, branch: "task/new" }, { repo, branch: "task/new", slug: "../bad" }]) expect(homerepoCreateSchema.safeParse(input).success).toBe(false)
  for (const path of ["relative", "/bad\npath", "/bad\x85path"]) expect(homerepoResolveSchema.safeParse({ repo, selector: { path } }).success).toBe(false)
  expect(homerepoResolveSchema.safeParse({ repo, selector: { branch: "main", path: "/repo" } }).success).toBe(false)
  expect(homerepoStatusSchema.safeParse({ limit: 201 }).success).toBe(false)
  expect(homerepoStatusSchema.safeParse({ cursor: "a".repeat(513) }).success).toBe(false)
  expect(homerepoPruneSchema.parse({})).toEqual({ dryRun: true, includeMerged: false, minAgeHours: 24, retireOrphanReceipts: true, cleanStaleBindings: true })
  expect(homerepoRemoveSchema.parse({ repo, selector: { branch: "dev" } })).toMatchObject({ dryRun: false, branchPolicy: "safe", deleteBranch: true, allowUnmanaged: false, force: false })
  for (const input of [{ minAgeHours: -1 }, { minAgeHours: 8761 }, { force: true }, { dryRun: "false" }]) expect(homerepoPruneSchema.safeParse(input).success).toBe(false)
  expect(homerepoRemoveSchema.safeParse({ repo, selector: { branch: "dev" }, branchPolicy: "all" }).success).toBe(false)
})

test("status bounds combined pages, filters query and dirty checkouts, and marks stale bindings", async () => {
  const fixtureData = fixture()
  const { call, main, worktree } = fixtureData
  const path = worktree("one")
  expect((await call("bind", { repo, scope, selector: { path } })).ok).toBe(true)
  const all = await call("status", {})
  expect(all.ok).toBe(true)
  expect((all.items as Item[]).map((item) => item.type).sort()).toEqual(["binding", "repository", "worktree", "worktree"])
  expect((all.items as Item[]).find((item) => item.type === "binding")?.stale).toBe(false)
  expect((all.items as Item[]).filter((item) => item.type === "worktree").every((item) => item.dirtyCount === undefined)).toBe(true)
  const paged: unknown[] = []
  let cursor: unknown
  do {
    const page = await call("status", { limit: 1, ...(cursor ? { cursor } : {}) })
    expect(page.ok).toBe(true)
    expect(page.items).toHaveLength(1)
    paged.push(...page.items as unknown[])
    cursor = page.nextCursor
  } while (cursor)
  const identities = (items: Item[]) => items.map(({ observedAt, ...item }) => item)
  expect(identities(paged as Item[])).toEqual(identities(all.items as Item[]))
  expect((await call("status", { cursor: "bogus" })).error?.code).toBe("INVALID_CURSOR")
  expect((await call("status", { query: "no-such-text" })).items).toEqual([])
  expect(((await call("status", { query: "task/one" })).items as Item[]).filter((item) => item.type === "worktree")).toHaveLength(1)
  writeFileSync(join(main, "dirty"), "dirty")
  const dirty = (await call("status", { dirtyOnly: true })).items as Item[]
  expect(dirty.filter((item) => item.type === "worktree")).toMatchObject([{ path: main, dirtyCount: 1 }])
  git(path, "switch", "-c", "task/replaced")
  expect(((await call("status", {})).items as Item[]).find((item) => item.type === "binding")?.stale).toBe(true)
  expect((await call("resolve", { repo, selector: { binding: scope } })).error).toMatchObject({ code: "STALE_BINDING", details: { bound: { branch: "task/one" }, actual: [{ branch: "task/replaced" }] } })
}, 30000)

test("resolve supports branch, canonical path and scope, rejects ambiguous and prunable entries", async () => {
  const { root, main, prod, worktree, call } = fixture()
  const path = worktree("one")
  const alias = join(root, "alias")
  symlinkSync(path, alias)
  for (const selector of [{ branch: "task/one" }, { path: alias }]) {
    expect(await call("resolve", { repo, selector })).toMatchObject({ ok: true, directory: path, branch: "task/one", headOid: prod, role: "linked", dirtyCount: 0 })
  }
  expect((await call("resolve", { repo, selector: { branch: "missing" } })).error?.code).toBe("NOT_FOUND")
  expect((await call("resolve", { repo, selector: { binding: scope } })).error?.code).toBe("NOT_FOUND")
  const other = join(root, "duplicate")
  git(main, "worktree", "add", "--force", other, "task/one")
  expect((await call("resolve", { repo, selector: { branch: "task/one" } })).error?.code).toBe("AMBIGUOUS")
  rmSync(other, { recursive: true })
  expect((await call("resolve", { repo, selector: { path: other } })).error?.code).toBe("PRUNABLE")
  const absent = ((await call("status", {})).items as Item[]).find((item) => item.path === other)!
  expect(absent).toMatchObject({ missing: true, accessible: false })
  expect(absent.dirtyCount).toBeUndefined()
}, 30000)

test("detached checkouts resolve by path but cannot be bound or selected by an old branch", async () => {
  const { call, worktree } = fixture()
  const path = worktree("detached", "unused", true)
  expect(await call("resolve", { repo, selector: { path } })).toMatchObject({ ok: true, directory: path })
  expect((await call("bind", { repo, scope, selector: { path } })).error?.code).toBe("DETACHED")
  expect((await call("resolve", { repo, selector: { branch: "unused" } })).error?.code).toBe("NOT_FOUND")
})

test("create pins production, records reservations, respects explicit base and never reuses a branch", async () => {
  const { call, prod, integration, store, container, common } = fixture()
  const first = await call("create", { repo, branch: "task/one" })
  expect(first).toMatchObject({ ok: true, directory: join(container, "task-one"), baseOid: prod, baseSource: "configured_prod", integrationAncestor: false })
  expect(store.getCreationByBranch(common, "task/one")).toMatchObject({ phase: "created", ownerKind: "manual", ownerKey: "owner", baseOid: prod })
  expect((await call("create", { repo, branch: "task/one" })).error?.code).toBe("BRANCH_EXISTS")
  expect(await call("create", { repo, branch: "task/two", slug: "two", baseRef: "dev" })).toMatchObject({ ok: true, directory: join(container, "two"), baseOid: integration, baseSource: "explicit", integrationAncestor: true })
  expect((await call("create", { repo, branch: "task/three", slug: "two" })).error?.code).toBe("CREATION_EXISTS")
}, 30000)

test("fetch failure and ancestry rejection happen before reservation", async () => {
  const { call, host, common, store } = fixture()
  expect((await call("create", { repo, branch: "task/fetch", fetch: true })).error?.message).toContain("fetch origin failed")
  expect(store.getCreationByBranch(common, "task/fetch")).toBeUndefined()
  Object.assign(host, { repositories: host.repositories.map((config) => ({ ...config, guardIntegrationAncestry: true })) })
  expect((await call("create", { repo, branch: "task/guard", baseRef: "dev" })).error?.message).toContain("not an ancestor of production")
  expect(store.getCreationByBranch(common, "task/guard")).toBeUndefined()
})

test("Git failure and post-creation mismatch retain unresolved audit records", async () => {
  const { call, store, container, main, common } = fixture()
  mkdirSync(container)
  mkdirSync(join(container, "collision"))
  const failed = await call("create", { repo, branch: "task/collision", slug: "collision" })
  expect(failed.error?.code).toBe("CREATION_UNRESOLVED")
  expect(store.getCreationByPath(join(container, "collision"))?.phase).toBe("unresolved")
  expect((await call("create", { repo, branch: "task/retry", slug: "collision" })).error?.code).toBe("CREATION_EXISTS")
  const hook = join(common, "hooks/post-checkout")
  writeFileSync(hook, "#!/bin/sh\ngit symbolic-ref HEAD refs/heads/dev\n")
  chmodSync(hook, 0o755)
  expect((await call("create", { repo, branch: "task/changed" })).error?.code).toBe("CREATION_UNRESOLVED")
  expect(store.getCreationByBranch(common, "task/changed")?.phase).toBe("unresolved")
  expect(git(main, "branch", "--show-current")).toBe("dev")
})

test("bindings are idempotent, explicit on replacement, plan validated, and unbind is expected-value fenced", async () => {
  const { call, worktree, home, store } = fixture()
  const first = worktree("one"), second = worktree("two")
  const bound = await call("bind", { repo, scope, selector: { path: first } })
  expect(await call("bind", { repo, scope, selector: { path: first } })).toEqual(bound)
  expect((await call("bind", { repo, scope, selector: { path: second } })).error?.code).toBe("BINDING_EXISTS")
  expect((await call("bind", { repo, scope, selector: { path: second }, replace: true })).ok).toBe(true)
  expect((await call("unbind", { repo, scope, expectedPath: first, expectedBranch: "task/one" })).error?.code).toBe("BINDING_MISMATCH")
  expect((await call("unbind", { repo, scope, expectedPath: second, expectedBranch: "task/two" })).ok).toBe(true)
  expect((await call("unbind", { repo, scope, expectedPath: second, expectedBranch: "task/two" })).error?.code).toBe("NOT_FOUND")
  expect((await call("bind", { repo, scope: { session: true }, selector: { path: first } })).ok).toBe(true)
  expect(store.listBindings(home)[0]?.scopeKey).toBe("owner")
  expect((await call("bind", { repo, scope: { plan: "plan" }, selector: { path: first } })).error?.code).toBe("INVALID_PLAN")
  const plan = join(home, ".iolaus/plans/plan")
  mkdirSync(join(plan, "tickets"), { recursive: true })
  writeFileSync(join(plan, "spec.md"), "# Valid spec")
  writeFileSync(join(plan, "tickets/01-one.md"), "# Ticket\n**Blocked by:** None")
  expect((await call("bind", { repo, scope: { plan: "plan" }, selector: { path: first } })).ok).toBe(true)
}, 30000)

test("reference refresh fails closed and empty status does not auto-register self", async () => {
  const { call, refs, host, store, home, sessions, main, refreshes } = fixture()
  refs([])
  expect((await call("status", {})).items).toEqual([])
  expect(store.listRepositories(home)).toEqual([])
  sessions.set("owner", { agent: "build", location: { directory: main } })
  expect((await call("resolve", { repo: { self: true }, selector: { path: main } })).ok).toBe(true)
  expect(refreshes()).toBe(1)
  host.listStatus = "unavailable"
  expect((await call("status", {})).error?.code).toBe("REFERENCES_UNAVAILABLE")
  expect((await call("resolve", { repo, selector: { path: main } })).error?.code).toBe("REFERENCES_UNAVAILABLE")
  expect((await call("status", { repo: { self: true } })).ok).toBe(true)
})

test("external ask/deny filters status and refuses explicit reads and every mutation", async () => {
  const { call, rules, worktree, store, common } = fixture()
  const path = worktree("one")
  for (const effect of ["ask", "deny"] as const) {
    rules([{ action: "*", resource: "*", effect: "allow" }, { action: "external_directory", resource: "*", effect }])
    expect((await call("status", {})).items).toEqual([])
    expect((await call("status", { repo })).error?.code).toBe("PERMISSION_DENIED")
    for (const [name, input] of [["resolve", { repo, selector: { path } }], ["create", { repo, branch: "task/new" }], ["bind", { repo, scope, selector: { path } }],
      ["unbind", { repo, scope, expectedPath: path, expectedBranch: "task/one" }]] as const) expect((await call(name, input)).error?.code).toBe("PERMISSION_DENIED")
    expect(store.getCreationByBranch(common, "task/new")).toBeUndefined()
  }
})

test("edit ask/deny refuses create, bind and unbind while preserving reads", async () => {
  const { call, rules, worktree } = fixture()
  const path = worktree("one")
  await call("bind", { repo, scope, selector: { path } })
  for (const effect of ["ask", "deny"] as const) {
    rules([{ action: "*", resource: "*", effect: "allow" }, { action: "edit", resource: "*", effect }])
    expect((await call("resolve", { repo, selector: { path } })).ok).toBe(true)
    for (const [name, input] of [["create", { repo, branch: "task/new" }], ["bind", { repo, scope, selector: { path } }],
      ["unbind", { repo, scope, expectedPath: path, expectedBranch: "task/one" }]] as const) expect((await call(name, input)).error?.code).toBe("PERMISSION_DENIED")
  }
}, 30000)

test("symlink target, common metadata and specific checkout denials cannot be bypassed", async () => {
  const { call, rules, root, host, main, common, worktree } = fixture()
  const path = worktree("hidden")
  rules([{ action: "*", resource: "*", effect: "allow" }, { action: "external_directory", resource: path, effect: "deny" }])
  expect(((await call("status", {})).items as Item[]).some((item) => item.path === path)).toBe(false)
  expect((await call("resolve", { repo, selector: { branch: "task/hidden" } })).error?.code).toBe("PERMISSION_DENIED")
  const outside = join(root, "outside"), link = join(root, "link")
  mkdirSync(outside)
  symlinkSync(outside, link)
  Object.assign(host, { repositories: [{ ...host.repositories[0], containerDir: link }] })
  rules([{ action: "*", resource: "*", effect: "allow" }, { action: "external_directory", resource: `${outside}/*`, effect: "deny" }])
  expect((await call("create", { repo, branch: "task/escape" })).error?.code).toBe("PERMISSION_DENIED")
  rules([{ action: "*", resource: "*", effect: "allow" }, { action: "external_directory", resource: common, effect: "deny" }])
  expect((await call("resolve", { repo, selector: { path: main } })).error?.code).toBe("PERMISSION_DENIED")
})

test("in-process mutation gates reject restrictive roles, Flow ancestors, cycles, depth and identity errors", async () => {
  const { call, roles, sessions, home, refreshes } = fixture()
  const initial = { agent: "build", location: { directory: home } }
  for (const [agent, role] of [["prometheus", undefined], ["build", { role: "planning" }], ["atlas", undefined], ["atlas", { role: "orchestrator" }]] as const) {
    sessions.set("owner", { ...initial, agent })
    roles.clear()
    if (role) roles.set("owner", role)
    expect((await call("create", { repo, branch: "task/new" })).error?.code).toBe("ROLE_DENIED")
  }
  roles.clear()
  for (const metadata of [{ iolaus_dag_node: "work" }, { iolaus_dag_run: "run" }]) {
    sessions.set("owner", { ...initial, metadata })
    expect((await call("create", { repo, branch: "task/new" })).error?.code).toBe("IDENTITY_DENIED")
    sessions.set("owner", { ...initial, parentID: "parent" })
    sessions.set("parent", { ...initial, metadata })
    expect((await call("bind", { repo, scope, selector: { branch: "dev" } })).error?.code).toBe("IDENTITY_DENIED")
    expect((await call("unbind", { repo, scope, expectedPath: home, expectedBranch: "dev" })).error?.code).toBe("IDENTITY_DENIED")
    expect((await call("prune", {})).error?.code).toBe("IDENTITY_DENIED")
    expect((await call("remove", { repo, selector: { branch: "dev" }, dryRun: true })).error?.code).toBe("IDENTITY_DENIED")
  }
  sessions.delete("parent")
  expect((await call("create", { repo, branch: "task/new" })).error?.code).toBe("IDENTITY_DENIED")
  sessions.set("parent", { ...initial, parentID: "owner" })
  expect((await call("create", { repo, branch: "task/new" })).error?.message).toContain("cycle")
  sessions.set("owner", { ...initial, parentID: "0" })
  for (let index = 0; index < 9; index++) sessions.set(String(index), { ...initial, parentID: String(index + 1) })
  expect((await call("create", { repo, branch: "task/new" })).error?.message).toContain("eight")
  sessions.set("owner", initial)
  expect((await call("create", { repo, branch: "task/new" }, "other")).error?.code).toBe("IDENTITY_DENIED")
  expect(refreshes()).toBe(0)
})

test("status and resolve remain available to planning sessions", async () => {
  const { sessions, home, call, main } = fixture()
  sessions.set("owner", { agent: "prometheus", location: { directory: home } })
  expect((await call("status", {})).ok).toBe(true)
  expect((await call("resolve", { repo, selector: { path: main } })).ok).toBe(true)
  expect(inspectWorktreeAt(main)?.branch).toBe("dev")
})

test("dirty status inspection is opt-in and limited to matching repositories and query results", async () => {
  const { call, root, main, refs } = fixture()
  const other = fixture()
  refs([{ name: "repo", path: main, source: { type: "local" } }, { name: "other", path: other.main, source: { type: "local" } }])
  writeFileSync(join(main, "dirty"), "dirty")
  writeFileSync(join(other.main, "dirty"), "dirty")
  const trace = join(root, "git.trace"), previous = process.env.GIT_TRACE
  process.env.GIT_TRACE = trace
  try {
    for (const input of [{}, { dirtyOnly: true, query: "no-match" }]) {
      writeFileSync(trace, "")
      expect((await call("status", input)).ok).toBe(true)
      expect(readFileSync(trace, "utf8")).not.toContain("git status")
    }
    for (const input of [{ repo, dirtyOnly: true }, { query: main, dirtyOnly: true }]) {
      writeFileSync(trace, "")
      expect((await call("status", input)).ok).toBe(true)
      expect(readFileSync(trace, "utf8").match(/git status --porcelain/g)).toHaveLength(1)
    }
  } finally {
    if (previous === undefined) delete process.env.GIT_TRACE
    else process.env.GIT_TRACE = previous
  }
}, 30000)

function enableBaseline(f: ReturnType<typeof fixture>) {
  const remote = join(f.root, "remote.git")
  git(f.root, "clone", "--bare", f.main, remote)
  git(f.main, "remote", "add", "origin", remote)
  git(remote, "update-ref", "refs/heads/main", f.integration)
  const baseline = parseOptions({ homeRepo: { baseline: { syncLocal: { production: "ff-only" } }, homes: [{ root: f.home, repositories: [{ path: f.main }] }] } }).homeRepo.repositories[0].baseline
  Object.assign(f.host.repositories[0], { baseline })
  return remote
}

test("strict creation verifies production, preserves dirty feature, and persists health and created-from independently of tracking", async () => {
  const f = fixture(), remote = enableBaseline(f)
  writeFileSync(join(f.main, "tracked"), "WIP")
  const created = await f.call("create", { repo, branch: "task/strict", fetch: false })
  expect(created).toMatchObject({ ok: true, baseOid: f.integration, baseSource: "configured_prod" })
  expect(git(f.main, "rev-parse", "main")).toBe(f.integration)
  expect(readFileSync(join(f.main, "tracked"), "utf8")).toBe("WIP")
  const view = async (preview = false) => HomeRepoViewSchema.parse(await Effect.runPromise(buildHomeRepoView({ homeRoot: f.home, store: f.store, enabled: true, repositories: f.host.repositories, preview }))).repositories[0]
  const current = await view()
  expect(current.baseline).toMatchObject({ freshness: "fresh", remoteOid: f.integration, localSync: "fast-forwarded" })
  expect(current.worktrees.find(w => w.branch === "task/strict")?.createdFrom?.oid).toBe(f.integration)
  expect((await view(true)).baseline).toBeUndefined()
  git(remote, "update-ref", "refs/heads/main", f.prod)
  for (const branch of ["task/rewrite", "task/still-blocked"]) expect((await f.call("create", { repo, branch })).error?.message).toContain("history rewritten")
  expect(git(f.main, "rev-parse", "origin/main")).toBe(f.integration)
  expect((await view()).baseline).toMatchObject({ freshness: "stale", rewritten: true, remoteOid: f.integration })
  git(f.main, "fetch", "origin")
  expect(git(f.main, "rev-parse", "origin/main")).toBe(f.prod)
  expect((await f.call("refresh", { repo })).error?.message).toContain("history rewritten")
  git(f.main, "update-ref", `refs/iolaus/accepted/${f.integration}/main`, f.prod)
  expect(await f.call("refresh", { repo })).toMatchObject({ ok: true, remoteOid: f.prod })
  expect(git(f.main, "for-each-ref", "refs/iolaus/verify")).toBe("")
  git(remote, "update-ref", "-d", "refs/heads/main")
  expect((await f.call("create", { repo, branch: "task/deleted" })).ok).toBe(false)
  expect((await f.call("create", { repo, branch: "task/deleted", fetch: true })).ok).toBe(false)
  expect(f.store.listActiveCreations()).toHaveLength(1)
}, 30000)

test("refresh needs mutation authority and never moves local refs; resolve only reports drift", async () => {
  const f = fixture(), remote = enableBaseline(f)
  f.sessions.set("owner", { agent: "prometheus", location: { directory: f.home } })
  expect((await f.call("refresh", { repo })).error?.code).toBe("ROLE_DENIED")
  f.sessions.set("owner", { agent: "build", location: { directory: f.home } })
  expect(await f.call("refresh", { repo })).toMatchObject({ ok: true, remoteOid: f.integration, freshness: "fresh" })
  expect(git(f.main, "rev-parse", "main")).toBe(f.prod)
  git(f.main, "remote", "set-url", "origin", `${remote}.missing`)
  f.worktree("reuse")
  expect(await f.call("resolve", { repo, selector: { branch: "task/reuse" } })).toMatchObject({ behind: 1, ahead: 0, headOid: f.prod })
  expect((await f.call("create", { repo, branch: "task/offline" })).ok).toBe(false)
  expect((await f.call("status", { repo, includeHealth: true })).items).toContainEqual(expect.objectContaining({ baseline: expect.objectContaining({ freshness: "stale", remoteOid: f.integration }) }))
}, 30000)

test("strict creation advances clean checked-out production and independent integration, and reports integration rewrites", async () => {
  const f = fixture(), remote = enableBaseline(f)
  const config = f.host.repositories[0]
  config.baseline!.syncLocal.integration = "ff-only"
  config.integrationBranch = "origin/dev"
  git(f.main, "switch", "main")
  git(f.main, "update-ref", "refs/heads/dev", f.prod)
  expect(await f.call("create", { repo, branch: "task/both" })).toMatchObject({ ok: true, baseline: { localSync: "fast-forwarded", integrationSync: "fast-forwarded" } })
  expect(git(f.main, "rev-parse", "HEAD")).toBe(f.integration)
  expect(git(f.main, "rev-parse", "dev")).toBe(f.integration)
  expect(readFileSync(join(f.main, "tracked"), "utf8")).toBe("integration")
  git(remote, "update-ref", "refs/heads/dev", f.prod)
  expect(await f.call("create", { repo, branch: "task/warn" })).toMatchObject({ ok: true, baseOid: f.integration, baseline: { integrationSync: expect.stringContaining("history rewritten") } })
  expect(git(f.main, "rev-parse", "dev")).toBe(f.integration)
}, 20000)

test("strict origin/HEAD follows the remote default independently of configured production", async () => {
  const f = fixture(), remote = enableBaseline(f)
  git(remote, "update-ref", "refs/heads/main", f.prod)
  git(remote, "symbolic-ref", "HEAD", "refs/heads/dev")
  expect(await f.call("create", { repo, branch: "task/default-head", baseRef: "origin/HEAD" })).toMatchObject({ ok: true, baseOid: f.integration })
  expect(git(f.main, "rev-parse", "main")).toBe(f.prod)
}, 15000)

test("strict set preflights all remotes before worktrees, reservations or local fast-forward", async () => {
  const f = setFixture()
  const origins = f.all.map(enableBaseline)
  for (const config of f.host.repositories) config.baseline = f.all[1].host.repositories[0].baseline
  git(origins[2], "update-ref", "-d", "refs/heads/main")
  expect((await f.call("create_set", f.request)).ok).toBe(false)
  expect(f.store.listActiveCreations()).toHaveLength(0)
  for (const member of f.all) {
    expect(git(member.main, "rev-parse", "main")).toBe(member.prod)
    expect(existsSync(member.container)).toBe(false)
  }
  git(origins[2], "update-ref", "refs/heads/main", f.all[2].integration)
  expect(await f.call("create_set", f.request)).toMatchObject({ ok: true })
  for (const member of f.all) expect(git(join(member.container, f.request.task), "rev-parse", "HEAD")).toBe(member.integration)
}, 30000)

test("successful fetch uses updated production while missing config uses origin default", async () => {
  const { root, main, call, host, prod } = fixture()
  const remote = join(root, "remote.git")
  git(root, "clone", "--bare", main, remote)
  git(main, "remote", "add", "origin", remote)
  expect(await call("create", { repo, branch: "task/fetched", fetch: true })).toMatchObject({ ok: true, baseOid: prod, baseSource: "configured_prod" })
  Object.assign(host, { repositories: [] })
  expect(await call("create", { repo, branch: "task/default" })).toMatchObject({ ok: true, baseOid: prod, baseSource: "origin_head" })
}, 30000)

test("bindings detect detached and deleted checkouts but matching unbind can clear stale records", async () => {
  const { call, main, worktree } = fixture()
  const path = worktree("one")
  await call("bind", { repo, scope, selector: { path } })
  git(path, "switch", "--detach")
  expect((await call("resolve", { repo, selector: { binding: scope } })).error?.code).toBe("STALE_BINDING")
  git(path, "switch", "task/one")
  git(main, "worktree", "remove", path)
  expect((await call("resolve", { repo, selector: { binding: scope } })).error?.code).toBe("STALE_BINDING")
  expect(((await call("status", {})).items as Item[]).find((item) => item.type === "binding")?.stale).toBe(true)
  expect((await call("unbind", { repo, scope, expectedPath: path, expectedBranch: "task/one" })).ok).toBe(true)
}, 30000)

test("in-root edit checks are session-relative and metadata denial precedes dirty inspection", async () => {
  const { main, common, sessions, call, rules, root, worktree } = fixture()
  sessions.set("owner", { agent: "build", location: { directory: root } })
  rules([{ action: "external_directory", resource: "*", effect: "deny" }, { action: "edit", resource: "repo-wt/*", effect: "allow" }])
  expect((await call("create", { repo, branch: "task/relative" })).ok).toBe(true)
  const path = worktree("metadata")
  sessions.set("owner", { agent: "build", location: { directory: main } })
  rules([{ action: "*", resource: "*", effect: "allow" }, { action: "edit", resource: ".", effect: "deny" }])
  expect((await call("bind", { repo, scope, selector: { path: main } })).error?.code).toBe("PERMISSION_DENIED")
  sessions.set("owner", { agent: "build", location: { directory: path } })
  rules([{ action: "*", resource: "*", effect: "allow" }, { action: "external_directory", resource: common, effect: "deny" }])
  expect((await call("resolve", { repo: { self: true }, selector: { path } })).error?.code).toBe("PERMISSION_DENIED")
}, 30000)

test("remove previews live remote proof, distrusts stale tracking refs, retires only on apply", async () => {
  const { call, store, main, root, common, prod } = fixture()
  const remote = join(root, "origin.git")
  git(root, "init", "--bare", remote); git(main, "remote", "add", "origin", remote)
  const branch = "task/remove", selector = { branch }, request = { repo, selector }
  const created = await call("create", { repo, branch, baseRef: "dev" }), directory = String(created.directory)
  expect((await call("bind", { repo, scope, selector })).ok).toBe(true)
  git(main, "update-ref", `refs/remotes/origin/${branch}`, git(directory, "rev-parse", "HEAD"))
  const preview = (options = {}) => call("remove", { ...request, dryRun: true, ...options })
  expect(await preview()).toMatchObject({ removed: false, branchAction: "kept_unpushed" })
  expect(await preview({ branchPolicy: "merged-only" })).toMatchObject({ branchAction: "kept_unmerged" })
  expect(await preview({ deleteBranch: false })).toMatchObject({ branchAction: "kept_requested" })
  expect(await preview({ branchPolicy: "force", force: true })).toMatchObject({ branchAction: "deleted_forced" })
  expect((await preview({ branchPolicy: "force" })).error?.code).toBe("INVALID_ARGUMENT")
  git(main, "remote", "set-url", "origin", join(root, "missing"))
  expect(await preview()).toMatchObject({ branchAction: "kept_remote_unreachable" })
  git(main, "remote", "set-url", "origin", remote); git(main, "push", "origin", `${branch}:published`)
  expect(await preview()).toMatchObject({ branchAction: "deleted_pushed" })
  expect(store.getCreationByPath(directory)?.phase).toBe("created")
  expect(await call("remove", { repo, selector: { binding: scope } })).toMatchObject({ ok: true, removed: true, branchAction: "deleted_pushed", removedBindings: 1, retiredCreationID: created.creationID })
  expect(store.getCreationByBranch(common, branch)).toBeUndefined()
  expect(() => git(main, "rev-parse", "--verify", `refs/heads/${branch}`)).toThrow()
  expect(git(main, "rev-parse", "origin/main")).toBe(prod)
}, 60000)

test("remove guards main, claimed, caller, locked, unmanaged, dirty, .jj and all four edit resources", async () => {
  const { call, sessions, main, home, store, common, worktree, rules } = fixture()
  const unmanaged = worktree("borrowed"), opts = { repo, force: true, allowUnmanaged: true }
  const remove = (path: string, extra = {}) => call("remove", { ...opts, selector: { path }, ...extra })
  expect((await remove(main)).error?.code).toBe("MAIN_WORKTREE_FORBIDDEN")
  expect((await remove(unmanaged, { allowUnmanaged: false })).error?.code).toBe("UNMANAGED_WORKTREE")
  const made = await call("create", { repo, branch: "task/guards" }), path = String(made.directory)
  for (const resource of [path, main, common, String(made.worktreeGitDir)]) {
    rules([{ action: "*", resource: "*", effect: "allow" }, { action: "edit", resource, effect: "deny" }])
    expect((await remove(path)).error?.code).toBe("PERMISSION_DENIED")
  }
  rules([{ action: "*", resource: "*", effect: "allow" }])
  store.reservePlanClaims([{ claimID: "plan", homeRoot: home, commonDir: common, targetPath: path, plan: "example" }]); expect((await remove(path)).error?.code).toBe("ACTIVE_PLAN_CLAIM")
  store.releaseClaimsByClaim("plan")
  mkdirSync(join(path, "sub")); sessions.set("owner", { agent: "build", location: { directory: join(path, "sub") } }); expect((await remove(path)).error?.code).toBe("ACTIVE_SESSION_DIRECTORY")
  sessions.set("owner", { agent: "build", location: { directory: home } }); git(main, "worktree", "lock", path); expect((await remove(path)).error?.code).toBe("LOCKED_WORKTREE")
  git(main, "worktree", "unlock", path); writeFileSync(join(path, "dirty"), "work"); expect((await remove(path, { force: false })).error?.code).toBe("DIRTY_WORKTREE")
  mkdirSync(join(path, ".jj")); expect((await remove(path)).error?.code).toBe("JJ_COLOCATED_UNSUPPORTED")
  mkdirSync(join(main, ".jj")); expect((await call("create", { repo, branch: "task/jj" })).error?.code).toBe("JJ_COLOCATED_UNSUPPORTED")
  expect((await call("status", { repo })).items).toContainEqual(expect.objectContaining({ type: "repository", vcs: "jj-colocated" }))
  expect(await call("prune", { dryRun: false, includeMerged: true, minAgeHours: 0 })).toMatchObject({ repositories: [], skipped: [{ commonDir: common, reason: "jj_colocated" }] })
}, 60000)

test("remove hooks cannot transfer a verified decision to a different tip; branch failure is partial success", async () => {
  const { call, root, host, store, main } = fixture(), script = join(root, "wt"), branch = "task/hook", selector = { branch }
  const made = await call("create", { repo, branch }), path = String(made.directory)
  Object.assign(host, { worktrunk: { config: { mode: "hooks", requireInclude: true, timeoutMs: 1000 }, binary: { path: script } } })
  writeFileSync(script, '#!/bin/sh\n[ "$*" = "hook pre-remove" ] && git -c user.name=qa -c user.email=qa@example.test commit --allow-empty -qm newer\n'); chmodSync(script, 0o755)
  expect((await call("remove", { repo, selector })).error?.code).toBe("WORKTREE_CHANGED")
  expect(store.getCreationByPath(path)?.phase).toBe("created")
  writeFileSync(script, `#!/bin/sh\nprintf '%s:%s\\n' "$PWD" "$*" >> '${root}/calls'\nexit 1\n`)
  git(main, "worktree", "add", "--force", join(root, "duplicate"), branch)
  expect(await call("remove", { repo, selector: { path }, branchPolicy: "force", force: true })).toMatchObject({ removed: true, branchAction: "delete_failed", branchError: expect.any(String), hooks: { preRemove: { ok: false }, postRemove: { ok: false } } })
  expect(readFileSync(join(root, "calls"), "utf8").split("\n").filter(Boolean)).toEqual([`${path}:hook pre-remove`, `${main}:hook post-remove --foreground`])
  expect(store.getCreationByPath(path)).toBeUndefined()
}, 30000)

test("unmanaged opt-in does not override protected branch policy or invent a branch for detached HEAD", async () => {
  const { main, host, prod, call, worktree } = fixture()
  const release = worktree("release", "release/stable"), integration = worktree("integration", "integration/line")
  git(main, "update-ref", "refs/remotes/origin/release/stable", prod)
  Object.assign(host, { repositories: [{ ...host.repositories[0], prodBranch: "release/stable", integrationBranch: "origin/integration/line" }] })
  for (const path of [release, integration]) {
    expect(await call("remove", { repo, selector: { path }, allowUnmanaged: true, branchPolicy: "force", force: true })).toMatchObject({ ok: true, removed: true, branchAction: "kept_protected" })
  }
  expect(git(main, "rev-parse", "refs/heads/release/stable")).toBe(prod)
  expect(git(main, "rev-parse", "refs/heads/integration/line")).toBe(prod)
  const path = worktree("detached", "unused", true)
  expect(await call("remove", { repo, selector: { path }, allowUnmanaged: true })).toMatchObject({ ok: true, removed: true, branchAction: "none" })
}, 30000)

test("prune previews, enforces age, protects claimed metadata and clears orphan and merged bindings", async () => {
  const { call, main, store, common, home } = fixture()
  const create = async (slug: string) => String((await call("create", { repo, branch: `task/${slug}` })).directory)
  const live = await create("live"), missing = await create("missing"), claimed = await create("claimed")
  for (const [task, path] of [["live", live], ["missing", missing]]) expect((await call("bind", { repo, scope: { task }, selector: { path } })).ok).toBe(true)
  store.reservePlanClaims([{ claimID: "protect", commonDir: common, homeRoot: home, targetPath: claimed, plan: "plan" }])
  rmSync(missing, { recursive: true }); rmSync(claimed, { recursive: true })
  expect(await call("prune", { repo, dryRun: false, retireOrphanReceipts: false, cleanStaleBindings: false })).toMatchObject({ repositories: [{ merged: [], metadata: "none", orphans: [], staleBindings: [] }] })
  expect(await call("prune", { repo, includeMerged: true })).toMatchObject({ dryRun: true, repositories: [{ merged: [], metadata: "skipped", orphans: [{ directory: missing, retired: false }], staleBindings: [{ directory: missing, removed: false }] }] })
  expect(store.listActiveCreations(common)).toHaveLength(3)
  expect(await call("prune", { repo, dryRun: false, includeMerged: true, minAgeHours: 0 })).toMatchObject({ repositories: [{ metadata: "skipped", merged: [{ directory: live, branchAction: "deleted_merged", removedBindings: 1 }], orphans: [{ retired: true }], staleBindings: [{ removed: true }] }] })
  expect(store.listBindings(home)).toEqual([])
  expect(store.listActiveCreations(common).map((c) => c.targetPath)).toEqual([claimed])
  expect(git(main, "worktree", "list")).toContain(claimed)
  store.releaseClaimsByClaim("protect")
  expect(await call("prune", { repo, dryRun: false })).toMatchObject({ repositories: [{ metadata: "pruned", orphans: [{ directory: claimed, retired: true }] }] })
  expect(git(main, "worktree", "list")).not.toContain(claimed)
}, 60000)

test("batch prune skips a jj repository but processes independent Git worktrees", async () => {
  const { call, main, refs } = fixture(), other = fixture()
  refs([{ name: "repo", path: main, source: { type: "local" } }, { name: "jj", path: other.main, source: { type: "local" } }])
  const created = await call("create", { repo, branch: "task/merged" })
  mkdirSync(join(other.main, ".jj"))
  expect(await call("prune", { includeMerged: true, minAgeHours: 0 })).toMatchObject({ dryRun: true,
    repositories: [{ reference: "repo", merged: [{ directory: created.directory, removed: false, branchAction: "deleted_merged" }] }],
    skipped: [{ commonDir: other.common, reference: "jj", reason: "jj_colocated" }] })
})
