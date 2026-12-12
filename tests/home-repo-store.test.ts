import { Database } from "bun:sqlite"
import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseOptions } from "../src/config/options"
import { loadGlobalConfig } from "../src/config/global-config"
import { openDatabase } from "../src/state/database"
import { HomeRepoStore, type RepositoryObservation, type WorktreeBinding } from "../src/state/home-repo-store"

const roots: string[] = []
const connections: { close(): void }[] = []
afterEach(() => {
  for (const connection of connections.splice(0)) connection.close()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-home-store-")))
  roots.push(root)
  const path = join(root, "iolaus.db"), home = join(root, "home"), main = join(root, "repo"), common = join(main, ".git")
  mkdirSync(home)
  mkdirSync(common, { recursive: true })
  const store = new HomeRepoStore(path), raw = new Database(path)
  connections.push(store, raw)
  const info: RepositoryObservation = { commonDir: common, mainRoot: main, detectedDefaultBranch: "main" }
  const local = (name = "repo", target = main) => ({ name, path: target, source: { type: "local" as const } })
  const binding: WorktreeBinding = { homeRoot: home, commonDir: common, scopeKind: "task", scopeKey: "task-1", boundPath: join(root, "repo-wt", "one"),
    branch: "task/one", worktreeGitDir: join(common, "worktrees", "one"), boundBySession: "owner", boundAt: 10 }
  const creation = { creationID: "creation-1", commonDir: common, targetPath: binding.boundPath, branch: binding.branch,
    ownerKind: "manual" as const, ownerKey: "owner", requestedBaseRef: "origin/main", baseOid: "a".repeat(40) }
  const claim = { claimID: "claim-1", homeRoot: home, commonDir: common, targetPath: binding.boundPath, plan: "plan.md" }
  const run = (runID: string, status = "running") => raw.run("INSERT INTO dag_runs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [runID, home, "owner", runID, "{}", "f", 1, status, 1, 1])
  return { root, path, home, main, common, store, raw, info, local, binding, creation, claim, run }
}

test("opening an existing database adds Home Repo tables without changing stored runs or session state", () => {
  const { raw, path, run } = fixture()
  run("existing")
  raw.run("INSERT INTO session_state VALUES (?, ?, ?, ?)", ["owner", "goal", '{"goal":"keep"}', 1])
  const before = raw.query("SELECT * FROM dag_runs").all()
  const reopened = openDatabase(path)
  connections.push(reopened)
  expect(raw.query("SELECT * FROM dag_runs").all()).toEqual(before)
  expect(raw.query("SELECT value_json FROM session_state").get()).toEqual({ value_json: '{"goal":"keep"}' })
  const tables = raw.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name)
  for (const table of ["home_repos", "home_repositories", "home_references", "home_worktree_bindings", "worktree_creations", "worktree_sets", "worktree_set_members", "dag_plan_targets", "plan_target_claims"]) expect(tables).toContain(table)
  expect(reopened.query("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 })
})

test("reference synchronization is lazy, clears live aliases but preserves repository identity and bindings", () => {
  const { store, home, raw, info, local, binding } = fixture()
  store.syncReferences(home, [], [], () => { throw new Error("must not inspect") }, 1)
  expect(raw.query("SELECT * FROM home_repos").all()).toEqual([])
  store.syncReferences(home, [{ ...local(), source: { type: "git" } }], [], () => { throw new Error("must not inspect") }, 2)
  expect(raw.query("SELECT * FROM home_repos").all()).toEqual([])
  store.syncReferences(home, [local(), local("second")], [], () => info, 3)
  expect(store.listRepositories(home)).toHaveLength(1)
  expect(store.listReferences(home).map((ref) => ref.alias)).toEqual(["repo", "second"])
  store.upsertBinding(binding)
  store.syncReferences(home, [], [], () => undefined, 4)
  expect(store.listReferences(home)).toEqual([])
  expect(store.listRepositories(home)).toHaveLength(1)
  expect(store.findBinding(binding)).toEqual(binding)
  expect(raw.query("SELECT first_seen_at, refs_seen_at FROM home_repos").get()).toEqual({ first_seen_at: 3, refs_seen_at: 4 })
})

test("first open with worktree history preserves materialized legacy sources without claiming Git ownership", () => {
  const { raw, path, run, main } = fixture()
  run("old")
  raw.run("UPDATE dag_runs SET definition_json = ? WHERE run_id = 'old'", [JSON.stringify({ directory: main })])
  raw.run("INSERT INTO dag_nodes VALUES ('old','work',?, 'digest','completed',1,?,NULL,NULL,1,1)",
    [JSON.stringify({ id: "work", worktree: true }), JSON.stringify({ payload: "done" })])
  raw.exec("DROP TABLE dag_worktree_sources")
  const upgraded = openDatabase(path)
  connections.push(upgraded)
  expect(upgraded.query("SELECT * FROM dag_worktree_sources").all()).toEqual([
    { run_id: "old", node_id: "work", directory: main, pin_json: null, materialized: 1 },
  ])
  expect(upgraded.query("SELECT * FROM worktree_creations").all()).toEqual([])
})

test("alias reassignment and non-Git references are reconciled without erasing older repositories", () => {
  const { store, home, root, info, local, binding } = fixture()
  store.syncReferences(home, [local()], [], () => info, 1)
  store.upsertBinding(binding)
  const other = { commonDir: join(root, "other", ".git"), mainRoot: join(root, "other") }
  store.syncReferences(home, [local("repo", other.mainRoot), local("docs", join(root, "docs"))], [], (path) => path === other.mainRoot ? other : undefined, 2)
  expect(store.listReferences(home)).toEqual([
    { homeRoot: home, alias: "docs", referencePath: join(root, "docs"), commonDir: undefined, observedAt: 2 },
    { homeRoot: home, alias: "repo", referencePath: other.mainRoot, commonDir: other.commonDir, observedAt: 2 },
  ])
  expect(store.listRepositories(home)).toHaveLength(2)
  expect(store.findBinding(binding)).toEqual(binding)
})

test("Git inspection happens before the transaction and a failed reconciliation rolls back all aliases", () => {
  const { store, home, raw, local, info } = fixture()
  raw.exec("CREATE TABLE inspection_log (path TEXT)")
  store.syncReferences(home, [local()], [], (path) => {
    raw.run("INSERT INTO inspection_log VALUES (?)", [path])
    return info
  }, 1)
  expect(raw.query("SELECT * FROM inspection_log").all()).toHaveLength(1)
  expect(() => store.syncReferences(home, [local("duplicate"), local("duplicate")], [], () => info, 2)).toThrow()
  expect(store.listReferences(home).map((ref) => ref.alias)).toEqual(["repo"])
  expect(raw.query("SELECT refs_seen_at FROM home_repos").get()).toEqual({ refs_seen_at: 1 })
  expect(() => store.syncReferences(home, [local()], [], () => { throw new Error("inspection failed") }, 3)).toThrow("inspection failed")
  expect(store.listReferences(home)[0]?.observedAt).toBe(1)
})

test("configuration resolves linked aliases by common directory and self-targets initialize lazily", () => {
  const { store, home, root, main, common, info, local } = fixture()
  const linked = join(root, "repo-wt", "existing")
  const config = { homeRoot: home, repoRoot: linked, prodBranch: "production", integrationBranch: "origin/dev", containerDir: join(root, "tasks") }
  const inspect = (path: string) => [main, linked].includes(path) ? info : undefined
  store.syncReferences(home, [local()], [config], inspect, 5)
  expect(store.getRepository(home, common)).toMatchObject({ configuredProdBranch: "production", integrationBranch: "origin/dev", containerDir: config.containerDir })
  store.syncReferences(home, [local()], [], inspect, 6)
  expect(store.getRepository(home, common)?.configuredProdBranch).toBeUndefined()
  expect(store.getRepository(home, common)?.containerDir).toBe(join(root, "repo-wt"))
  const secondHome = join(root, "self")
  expect(store.ensureRepository(secondHome, info, undefined, 7)).toMatchObject({ homeRoot: secondHome, commonDir: common, observedAt: 7 })
  expect(store.listReferences(secondHome)).toEqual([])
  expect(() => store.syncReferences(home, [local()], [config, { ...config, repoRoot: main }], inspect, 8)).toThrow("Multiple configurations")
})

test("binding lookup is scope-specific and stale unbind cannot remove a replacement", () => {
  const { store, home, info, binding } = fixture()
  store.ensureRepository(home, info)
  store.upsertBinding(binding)
  const session = { ...binding, scopeKind: "session" as const, scopeKey: "owner" }
  store.upsertBinding(session)
  expect(store.listBindings(home)).toHaveLength(2)
  expect(store.listBindings(home, { scopeKind: "task", scopeKey: "task-1" })).toEqual([binding])
  const replacement = { ...binding, boundAt: 11, boundBySession: "second" }
  store.upsertBinding(replacement)
  expect(store.deleteMatchingBinding(binding)).toBe(false)
  expect(store.findBinding(binding)).toEqual(replacement)
  expect(store.deleteMatchingBinding(replacement)).toBe(true)
  expect(store.deleteMatchingBinding(replacement)).toBe(false)
  expect(store.findBinding(binding)).toBeUndefined()
  expect(store.findBinding(session)).toEqual(session)
})

test("creation reservations fence active branch and canonical path across database connections", () => {
  const { root, path, store, creation, common } = fixture()
  const second = new HomeRepoStore(path)
  connections.push(second)
  const alias = join(root, "alias")
  symlinkSync(root, alias)
  store.reserveCreation(creation, 1)
  expect(() => second.reserveCreation({ ...creation, creationID: "branch-collision", targetPath: join(root, "other") })).toThrow("UNIQUE")
  expect(() => second.reserveCreation({ ...creation, creationID: "path-collision", branch: "task/other", targetPath: join(alias, "repo-wt", "one") })).toThrow("UNIQUE")
  expect(second.getCreationByBranch(common, creation.branch)).toMatchObject({ phase: "reserved", createdAt: 1, updatedAt: 1 })
  expect(store.markCreationUnresolved(creation.creationID, 2)).toBe(true)
  expect(second.getCreationByPath(creation.targetPath)?.phase).toBe("unresolved")
  expect(() => second.reserveCreation({ ...creation, creationID: "still-blocked" })).toThrow("UNIQUE")
  expect(store.markCreationCreated(creation.creationID, join(common, "worktrees", "one"), 3)).toBe(true)
  expect(second.getCreationByPath(creation.targetPath)).toMatchObject({ phase: "created", updatedAt: 3, worktreeGitDir: join(common, "worktrees", "one") })
  expect(store.markCreationUnresolved(creation.creationID, 4)).toBe(true)
  expect(store.retireCreation(creation.creationID, 5)).toBe(true)
  expect(store.markCreationCreated(creation.creationID, common, 6)).toBe(false)
  expect(store.markCreationUnresolved(creation.creationID, 6)).toBe(false)
  expect(store.retireCreation(creation.creationID, 6)).toBe(false)
  expect(store.getCreationByPath(creation.targetPath)).toBeUndefined()
  expect(second.reserveCreation({ ...creation, creationID: "replacement" }, 7).phase).toBe("reserved")
})

test("plan targets are replaced atomically and cascade with their run", () => {
  const { store, run, raw, common } = fixture()
  run("plan-run")
  const targets = [{ commonDir: common, target: { branch: "task/one", paths: ["a", "b"], enabled: true, nullable: null } }]
  store.savePlanTargets("plan-run", targets)
  expect(store.getPlanTargets("plan-run")).toEqual(targets)
  expect(() => store.savePlanTargets("plan-run", [...targets, ...targets])).toThrow("UNIQUE")
  expect(store.getPlanTargets("plan-run")).toEqual(targets)
  expect(() => store.savePlanTargets("missing", targets)).toThrow("FOREIGN KEY")
  raw.exec("PRAGMA foreign_keys = ON")
  raw.run("DELETE FROM dag_runs WHERE run_id = ?", ["plan-run"])
  expect(store.getPlanTargets("plan-run")).toEqual([])
})

test("set reservation, activation and path lookup fence conflicts and keep history", () => {
  const { store, home, raw, creation, binding, info, claim } = fixture()
  const set = { homeRoot: home, taskKey: binding.scopeKey, branch: binding.branch, setID: "set", createdBySession: "owner" }
  const member = { ...creation, repository: info }
  expect(() => store.reserveWorktreeSet(set, [member, member])).toThrow()
  expect(raw.query("SELECT * FROM worktree_sets").all()).toEqual([])
  expect(store.listActiveCreations()).toEqual([])
  store.reservePlanClaims([claim]); expect(() => store.reserveWorktreeSet(set, [member])).toThrow("claims"); store.releaseClaimsByClaim(claim.claimID)
  store.reserveWorktreeSet(set, [member], 10)
  expect(() => store.reservePlanClaims([{ ...claim, claimID: "late" }])).toThrow("preparing")
  expect(store.findActiveSetForPath(binding.boundPath)).toBeUndefined()
  expect(store.hasOpenSetTask(home, binding.scopeKey)).toBe(true)
  expect(() => store.reserveWorktreeSet({ ...set, setID: "duplicate" }, [member])).toThrow("UNIQUE")
  expect(() => store.activateWorktreeSet(set.setID, [binding])).toThrow("reservation changed")
  store.markCreationCreated(creation.creationID, binding.worktreeGitDir)
  expect(() => store.activateWorktreeSet(set.setID, [binding, { ...binding, commonDir: home }])).toThrow("FOREIGN KEY")
  expect(store.findBinding(binding)).toBeUndefined()
  store.activateWorktreeSet(set.setID, [binding], 20)
  expect(store.listActiveWorktreeSets(home)).toEqual([store.getActiveWorktreeSet(home, binding.scopeKey)!])
  expect(store.getActiveWorktreeSet(home, binding.scopeKey)).toMatchObject({ ...set, status: "active", createdAt: 10, updatedAt: 20, members: [{ creationID: creation.creationID, phase: "created" }] })
  expect(store.findActiveSetForPath(binding.boundPath)).toEqual({ setID: "set", taskKey: binding.scopeKey, branch: binding.branch })
  store.retireCreation(creation.creationID); expect(store.findActiveSetForPath(binding.boundPath)).toBeUndefined()
  store.markWorktreeSetStatus(set.setID, "removed"); expect(store.listActiveWorktreeSets(home)).toEqual([])
  store.reserveWorktreeSet({ ...set, setID: "new" }, [{ ...member, creationID: "new-receipt" }]); store.markWorktreeSetStatus("new", "rolled_back")
  expect(raw.query("SELECT status FROM worktree_sets ORDER BY rowid").all()).toEqual([{ status: "removed" }, { status: "rolled_back" }])
})

test("cleanup scopes receipts and bindings, checks cross-repository claims and fences concurrent reservations", () => {
  const { store, raw, home, common, info, binding, creation, claim, root, run } = fixture()
  store.ensureRepository(home, info)
  store.upsertBinding(binding)
  store.upsertBinding({ ...binding, scopeKind: "session" })
  store.upsertBinding({ ...binding, scopeKey: "other", boundPath: join(root, "other") })
  expect(store.deleteBindingsForPath(home, common, binding.boundPath)).toBe(2)
  expect(store.listBindings(home)).toHaveLength(1)
  store.reserveCreation(creation, 20)
  store.reserveCreation({ ...creation, creationID: "earlier", branch: "other", targetPath: root, commonDir: root }, 10)
  expect(store.listActiveCreations().map((c) => c.creationID)).toEqual(["earlier", creation.creationID])
  expect(store.listActiveCreations(common)).toHaveLength(1)
  store.retireCreation(creation.creationID)
  expect(store.listActiveCreations(common)).toEqual([])
  raw.exec("PRAGMA busy_timeout = 0")
  store.withCleanupFence(() => expect(() => raw.exec("BEGIN IMMEDIATE")).toThrow(/lock|busy/i))
  store.reservePlanClaims([claim]); run("active"); expect(store.hasActivePlanClaim(root, claim.targetPath)).toBe(true)
  store.activatePlanClaims([claim.claimID], "active"); expect(store.hasActivePlanClaim(common, claim.targetPath)).toBe(true)
  store.releaseClaimsByRun("active"); expect(store.hasActivePlanClaim(common, claim.targetPath)).toBe(false)
})

test("plan claim reservations are atomic and cannot be stolen by another home or plan", () => {
  const { store, path, claim, root, raw } = fixture()
  const second = new HomeRepoStore(path)
  connections.push(second)
  store.reservePlanClaims([claim], 1)
  expect(() => second.reservePlanClaims([{ ...claim, claimID: "conflict", homeRoot: join(root, "other-home"), plan: "other.md" }])).toThrow("UNIQUE")
  expect(() => second.reservePlanClaims([{ ...claim, claimID: "rolled-back", targetPath: join(root, "new") }, { ...claim, claimID: "collision" }])).toThrow("UNIQUE")
  expect(raw.query("SELECT claim_id FROM plan_target_claims").all()).toEqual([{ claim_id: claim.claimID }])
  expect(store.releaseClaimsByClaim(claim.claimID, 2)).toBe(1)
  expect(store.releaseClaimsByClaim(claim.claimID, 2)).toBe(0)
  expect(second.reservePlanClaims([{ ...claim, claimID: "next" }], 3)[0]?.status).toBe("preparing")
})

test("claims activate atomically and reconcile only terminal attached runs, not abandoned preparations", () => {
  const { store, claim, root, run, raw } = fixture()
  const other = { ...claim, claimID: "other", targetPath: join(root, "other") }
  const orphan = { ...claim, claimID: "orphan", targetPath: join(root, "orphan") }
  store.reservePlanClaims([claim, other, orphan], 1)
  run("active")
  run("paused", "paused")
  expect(() => store.activatePlanClaims([claim.claimID, "missing"], "active", 2)).toThrow("not preparing")
  expect(raw.query("SELECT status, run_id FROM plan_target_claims WHERE claim_id = ?").get(claim.claimID)).toEqual({ status: "preparing", run_id: null })
  expect(() => store.activatePlanClaims([claim.claimID], "missing", 2)).toThrow("FOREIGN KEY")
  store.activatePlanClaims([claim.claimID], "active", 3)
  store.activatePlanClaims([other.claimID], "paused", 3)
  expect(() => store.activatePlanClaims([claim.claimID], "paused", 4)).toThrow("not preparing")
  expect(store.reconcileClaims(5)).toBe(0)
  raw.run("UPDATE dag_runs SET status = 'completed' WHERE run_id = ?", ["active"])
  expect(store.reconcileClaims(6)).toBe(1)
  expect(store.releaseClaimsByRun("paused", 7)).toBe(1)
  expect(raw.query("SELECT status FROM plan_target_claims WHERE claim_id = 'orphan'").get()).toEqual({ status: "preparing" })
  expect(store.reconcileClaims(8)).toBe(0)
})

test("homeRepo homes normalize relative and absolute paths into repository policy", () => {
  const { root, home, main } = fixture()
  const alias = join(root, "alias")
  symlinkSync(root, alias)
  mkdirSync(join(root, "links"))
  const homeAlias = join(root, "links", "home")
  symlinkSync(home, homeAlias)
  const repo = { path: "../repo", prodBranch: "main", integrationBranch: "origin/dev", containerDir: "../future/tasks", guardIntegrationAncestry: true }
  const expected = { homeRoot: home, repoRoot: main, prodBranch: "main", integrationBranch: "origin/dev", containerDir: join(root, "future", "tasks"), guardIntegrationAncestry: true }
  const worktrunk = { mode: "copy-ignored" as const, requireInclude: true, timeoutMs: 60_000 }, off = { ...worktrunk, mode: "off" as const }
  const defaults = { enabled: true, inheritSkills: true, repositories: [], worktrunk }
  const disabled = { enabled: false, inheritSkills: false, repositories: [], worktrunk: off }
  expect(parseOptions({}).homeRepo).toEqual(defaults)
  expect(parseOptions({ homeRepo: false }).homeRepo).toEqual(disabled)
  expect(parseOptions({ homeRepo: {} }).homeRepo).toEqual(defaults)
  expect(parseOptions({ homeRepo: { enabled: false } }).homeRepo).toEqual(disabled)
  expect(parseOptions({ homeRepo: { enabled: false, inheritSkills: true } }).homeRepo).toEqual(disabled)
  expect(parseOptions({ homeRepo: { inheritSkills: false } }).homeRepo).toEqual({ ...defaults, inheritSkills: false })
  expect(parseOptions({ homeRepo: { homes: [] } }).homeRepo).toEqual(defaults)
  expect(parseOptions({ homeRepo: { homes: [{ root: home }] } }).homeRepo).toEqual(defaults)
  expect(parseOptions({ homeRepo: { homes: [{ root: home, repositories: [] }] } }).homeRepo).toEqual(defaults)
  expect(parseOptions({ homeRepo: { homes: [{ root: homeAlias, repositories: [repo] }] } }).homeRepo).toEqual({ ...defaults, repositories: [expected] })
  expect(parseOptions({ homeRepo: { enabled: false, homes: [{ root: home, repositories: [{ ...repo, path: join(alias, "repo"), containerDir: join(alias, "future", "tasks") }] }] } }).homeRepo).toEqual({ ...disabled, repositories: [expected] })
  expect(parseOptions({ homeRepo: { homes: [{ root: home, repositories: [{ path: main }] }, { root, repositories: [{ path: "repo", guardIntegrationAncestry: false }] }] } }).homeRepo.repositories).toEqual([
    { homeRoot: home, repoRoot: main },
    { homeRoot: root, repoRoot: main, guardIntegrationAncestry: false },
  ])
})

test("homeRepo homes reject duplicate canonical home roots and repository paths", () => {
  const { root, home, main } = fixture()
  const alias = join(root, "alias")
  symlinkSync(root, alias)
  for (const duplicate of [home, join(alias, "home"), `${home}/../home`]) {
    expect(() => parseOptions({ homeRepo: { homes: [{ root: home }, { root: duplicate }] } })).toThrow("Duplicate Iolaus homeRepo home root")
  }
  for (const duplicate of ["../repo", main, join(alias, "repo")]) {
    expect(() => parseOptions({ homeRepo: { homes: [{ root: home, repositories: [{ path: "../repo" }, { path: duplicate }] }] } })).toThrow("Duplicate Iolaus homeRepo repository")
  }
})

test("homeRepo homes reject malformed fields and unknown keys at every level", () => {
  const { home, main } = fixture()
  const parseHome = (value: unknown) => parseOptions({ homeRepo: { homes: [value] } })
  const parseRepo = (value: unknown) => parseHome({ root: home, repositories: [value] })
  for (const value of [true, null, [], "on", { unknown: true }, { enabled: "yes" }, { enabled: null }, { homes: {} }, { homes: null }]) expect(() => parseOptions({ homeRepo: value })).toThrow()
  expect(() => parseOptions({ homeRepo: { repositories: [] } })).toThrow("Unknown Iolaus homeRepo option")
  for (const inheritSkills of [null, 0, "false", {}, []]) expect(() => parseOptions({ homeRepo: { inheritSkills } })).toThrow("homeRepo.inheritSkills must be a boolean")
  for (const value of [null, [], false, "home", {}, { root: home, unknown: true }, { root: home, homeRoot: home }, { root: home, repositories: {} }, { root: home, repositories: null }]) expect(() => parseHome(value)).toThrow()
  for (const invalid of [undefined, null, "", " ", "relative", "/bad\npath", "/bad\x00path", "/bad\x7fpath", "/bad\x85path", 2]) {
    expect(() => parseHome({ root: invalid })).toThrow("absolute path without control characters")
  }
  for (const value of [null, [], false, "repo", {}, { path: main, unknown: true }, { path: main, homeRoot: home }, { path: main, repoRoot: main }]) expect(() => parseRepo(value)).toThrow()
  for (const field of ["path", "containerDir"]) for (const invalid of [null, "", " ", "bad\npath", "/bad\x00path", "/bad\x7fpath", "/bad\x85path", 2]) {
    expect(() => parseRepo({ path: main, [field]: invalid })).toThrow("path without control characters")
  }
  for (const field of ["prodBranch", "integrationBranch"]) for (const invalid of ["", "-branch", "main..dev", "main dev", "main\n", "refs/heads/main", "x//y", "x/.bad", "x.lock/y", "origin/-bad", 2]) {
    expect(() => parseRepo({ path: main, [field]: invalid })).toThrow("short branch name")
  }
  expect(() => parseRepo({ path: main, prodBranch: "origin/main" })).toThrow("short branch name")
  for (const invalid of ["yes", null, 0]) expect(() => parseRepo({ path: main, guardIntegrationAncestry: invalid })).toThrow("must be a boolean")
})

test("loadGlobalConfig validates and round-trips nested homeRepo policy", () => {
  const { root, home, main } = fixture()
  writeFileSync(join(home, "iolaus.json"), JSON.stringify({ enabled: false, homeRepo: { homes: [{ root: "relative" }] } }))
  expect(() => loadGlobalConfig(home)).toThrow("Invalid Iolaus global config")
  writeFileSync(join(home, "iolaus.json"), JSON.stringify({ homeRepo: { repositories: [] } }))
  expect(() => loadGlobalConfig(home)).toThrow("Unknown Iolaus homeRepo option")
  const config = { homeRepo: { enabled: true, inheritSkills: false, homes: [{ root: home, repositories: [{ path: "../repo", prodBranch: "main", integrationBranch: "dev", containerDir: "../repo-wt", guardIntegrationAncestry: true }] }] } }
  writeFileSync(join(home, "iolaus.json"), JSON.stringify(config))
  expect(loadGlobalConfig(home)).toEqual(config)
  expect(parseOptions(loadGlobalConfig(home)).homeRepo).toEqual({ enabled: true, inheritSkills: false, worktrunk: { mode: "copy-ignored", requireInclude: true, timeoutMs: 60_000 }, repositories: [
    { homeRoot: home, repoRoot: main, prodBranch: "main", integrationBranch: "dev", containerDir: join(root, "repo-wt"), guardIntegrationAncestry: true },
  ] })
})

test("deleting a repository cascades references and bindings without nulling the home root", () => {
  const { store, raw, home, common, info, local, binding } = fixture()
  store.syncReferences(home, [local()], [], () => info)
  store.upsertBinding(binding)
  raw.exec("PRAGMA foreign_keys = ON")
  raw.run("DELETE FROM home_repositories WHERE home_root = ? AND common_dir = ?", [home, common])
  expect(store.listReferences(home)).toEqual([])
  expect(store.listBindings(home)).toEqual([])
  expect(raw.query("SELECT home_root FROM home_repos").all()).toEqual([{ home_root: home }])
})
