import { afterEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { nodeWorktree } from "../src/dag/worktree"
import { inspectWorktreeAt } from "../src/homerepo/git"
import { ProjectDelivery } from "../src/projects/delivery"
import { openDatabase } from "../src/state/database"
import { HomeRepoStore } from "../src/state/home-repo-store"

const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()!() })

function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "project-delivery-")))
  cleanups.push(() => rmSync(home, { recursive: true, force: true }))
  const path = join(home, "state.db")
  const db = openDatabase(path)
  cleanups.push(() => db.close())
  const delivery = new ProjectDelivery(db)
  const repo = join(home, "repo")
  const directory = join(home, "delivery")
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.org",
    "-c", "commit.gpgSign=false", ...args], { cwd, stdio: "pipe" })
  git(home, "init", "-b", "main", repo)
  git(repo, "commit", "--allow-empty", "-m", "base")
  git(repo, "worktree", "add", "-b", "project", directory)
  const target = { directory, branch: "project", reference: "app", stale: false }
  return { home, path, db, delivery, target, repo, git }
}

test("durable writer exclusion crosses homes and aliases, release is scoped to the owner", () => {
  const { home, path, delivery, target, repo } = fixture()
  const alias = join(home, "alias")
  symlinkSync(target.directory, alias)
  delivery.reserve(home, "one", "a", target)
  delivery.reserve(home, "one", "a", target)
  const otherDB = openDatabase(path)
  cleanups.push(() => otherDB.close())
  const other = new ProjectDelivery(otherDB)
  expect(other.busy(alias, "a")).toBe(false)
  expect(other.busy(alias, "b")).toBe(true)
  expect(() => other.reserve(repo, "two", "b", { ...target, directory: alias })).toThrow(/conflict/)
  expect(other.conflicts([join(alias, "new", "file")], "b")).toBe(true)
  expect(other.conflicts([join(alias, "new")], "a")).toBe(false)
  expect(other.conflicts([target.directory + "-other"], "b")).toBe(false)
  other.release(home, "one", "b")
  other.release(home, "one", "a", "wrong")
  other.release(repo, "one", "a")
  expect(delivery.held(home, "one")).toBe(true)
  delivery.release(home, "one", "a", "app")
  expect(other.held(home, "one")).toBe(false)
  other.reserve(home, "two", "b", target)
})

test("session cleanup releases only its own writers and restores binding mutations", () => {
  const { home, db, path, delivery, target, repo } = fixture()
  const store = new HomeRepoStore(path, db)
  const live = inspectWorktreeAt(target.directory)!
  store.syncReferences(home, [{ name: target.reference, path: repo, source: { type: "local" } }], [],
    () => ({ commonDir: live.commonDir, mainRoot: repo, detectedDefaultBranch: "main" }))
  const binding = { homeRoot: home, commonDir: live.commonDir, scopeKind: "task" as const, scopeKey: "one",
    boundPath: target.directory, branch: target.branch, worktreeGitDir: live.worktreeGitDir!, boundBySession: "a", boundAt: 1 }
  store.upsertBinding(binding)
  delivery.reserve(home, "one", "a", target)
  delivery.releaseSession("b")
  const claim = { claimID: "project-conflict", homeRoot: home, plan: "delivery", commonDir: live.commonDir, targetPath: target.directory }
  expect(() => store.reservePlanClaims([claim])).toThrow(/writer/)
  expect(() => store.deleteMatchingBinding(binding)).toThrow(/writer/)
  expect(() => store.deleteBindingsForPath(home, live.commonDir, target.directory)).toThrow(/writer/)
  expect(() => store.upsertBinding({ ...binding, boundPath: repo })).toThrow(/writer/)
  expect(() => store.upsertBinding({ ...binding, scopeKey: "two" })).toThrow(/writer/)
  expect(store.findBinding(binding)).toEqual(binding)
  delivery.releaseSession("a")
  delivery.releaseSession("a")
  store.reservePlanClaims([claim])
  db.run(`INSERT INTO dag_runs VALUES ('plan-run', ?, 'a', 'delivery', '{}', 'hash', 1, 'running', 1, 1)`, [home])
  store.activatePlanClaims([claim.claimID], "plan-run")
  store.releaseClaimsByRun("plan-run")
  expect(store.deleteMatchingBinding(binding)).toBe(true)
  delivery.reserve(home, "two", "b", target)
  expect(() => store.reacquireRunClaims("plan-run")).toThrow(/writer/)
})

test("stale, main, switched and plan-claimed targets cannot be reserved", () => {
  const { db, delivery, home, target, repo } = fixture()
  for (const changes of [{ stale: true }, { busy: true }, { branch: "other" }, { directory: repo, branch: "main" }])
    expect(() => delivery.reserve(home, "one", "a", { ...target, ...changes })).toThrow()
  db.run(`INSERT INTO plan_target_claims VALUES ('claim', ?, ?, ?, NULL, 'plan', 'preparing', 1, 1)`, [home, join(repo, ".git"), target.directory])
  expect(() => delivery.reserve(home, "one", "a", target)).toThrow(/busy/)
  expect(delivery.held(home, "one")).toBe(false)
})

test("audit checks only linked run IDs, live ancestry and dirtiness with or without a pinned receipt", () => {
  const { db, delivery, home, target, repo, git } = fixture()
  const run = "12345678-flow"
  const tree = nodeWorktree(repo, run, "build")
  git(repo, "worktree", "add", "-b", tree.branch, tree.path)
  const live = inspectWorktreeAt(tree.path)!
  db.run(`INSERT INTO dag_runs VALUES (?, ?, 'a', 'test', '{}', 'hash', 1, 'completed', 1, 1)`, [run, home])
  db.run(`INSERT INTO dag_worktree_sources VALUES (?, 'build', ?, NULL, 1)`, [run, repo])
  const audit = (ids = [run], allowed = (_path: string) => true) => delivery.audit(home, "one", [target, { ...target, reference: "alias" }], ids, allowed)
  expect(audit()).toEqual([])
  git(tree.path, "commit", "--allow-empty", "-m", "work")
  expect(audit().join()).toMatch(/unintegrated/i)
  db.run(`INSERT INTO worktree_creations VALUES ('receipt', ?, ?, ?, 'flow', ?, 'main', ?, 'created', ?, 1, 1)`,
    [live.commonDir, tree.path, tree.branch, `${run}:build`, live.headOid!, live.worktreeGitDir])
  writeFileSync(join(tree.path, "untracked"), "dirty")
  expect(audit(["12345678"])).toEqual([])
  expect(audit([run], path => path !== tree.path).join()).toMatch(/cannot verify/i)
  expect(audit()).toHaveLength(2)
  git(target.directory, "merge", "--ff-only", tree.branch)
  expect(audit().join()).toMatch(/dirty/i)
  rmSync(join(tree.path, "untracked"))
  expect(audit()).toEqual([])
  expect(audit([run], path => path !== target.directory).join()).not.toMatch(/unintegrated/i)
  git(repo, "worktree", "remove", tree.path)
  expect(audit()).toEqual([`Missing historical Flow worktree ${run}:build`])
  expect(audit([])).toEqual([])
})
