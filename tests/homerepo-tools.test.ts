import { afterEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import type { PermissionRule } from "../src/ast-grep/permissions"
import { createHomeRepoTools, type HomeRepoHost } from "../src/homerepo/tools"
import { inspectRepository, inspectWorktreeAt } from "../src/homerepo/git"
import { homerepoCreateSchema, homerepoResolveSchema, homerepoStatusSchema } from "../src/homerepo/schema"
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
  const host: HomeRepoHost = {
    worktrunk,
    homeDirectory: home, repositories: [{ homeRoot: home, repoRoot: main, prodBranch: "main", integrationBranch: "dev" }], listStatus: "ok",
    refreshReferences: async () => { refreshes++; store.syncReferences(home, refs, host.repositories, inspectRepository) },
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

test("strict schemas reject extra selectors, invalid paths, branches, bases and limits", () => {
  for (const input of [{ repo, branch: "main" }, { repo, branch: "task/new", extra: true }, { repo, branch: "task/new", baseRef: "HEAD~1" },
    { repo: { ...repo, self: true }, branch: "task/new" }, { repo, branch: "task/new", slug: "../bad" }]) expect(homerepoCreateSchema.safeParse(input).success).toBe(false)
  for (const path of ["relative", "/bad\npath", "/bad\x85path"]) expect(homerepoResolveSchema.safeParse({ repo, selector: { path } }).success).toBe(false)
  expect(homerepoResolveSchema.safeParse({ repo, selector: { branch: "main", path: "/repo" } }).success).toBe(false)
  expect(homerepoStatusSchema.safeParse({ limit: 201 }).success).toBe(false)
  expect(homerepoStatusSchema.safeParse({ cursor: "a".repeat(513) }).success).toBe(false)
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
  Object.assign(host, { refreshReferences: async () => {}, listStatus: "unavailable" })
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
