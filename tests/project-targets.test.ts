import { afterEach, beforeEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { inspectRepository } from "../src/homerepo/git"
import { ProjectTargets } from "../src/projects/targets"
import { HomeRepoStore } from "../src/state/home-repo-store"

let home: string, repo: string, directory: string, store: HomeRepoStore, targets: ProjectTargets
const allow = () => true
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: {
  PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null"
} }).trim()
const branch = "feature/one"
const adopt = (name = "api", topic = branch) => targets.adopt(home, "one", name, topic, "session", allow)
function create(name: string) {
  const path = join(home, name)
  mkdirSync(path)
  git(path, "init", "-q", "-b", "main")
  git(path, "-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "initial", "--allow-empty")
  git(path, "worktree", "add", "-q", "-b", branch, `${path}-wt`)
  return path
}
function sync(root: string, ...names: string[]) {
  store.syncReferences(root, names.map(name => ({ name, path: join(home, name), source: { type: "local" } })), [], inspectRepository)
}
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "project-targets-")))
  store = new HomeRepoStore(join(home, "test.db"))
  targets = new ProjectTargets(store)
  repo = create("api")
  directory = `${repo}-wt`
  sync(home, "api")
})
afterEach(() => {
  store.close()
  rmSync(home, { recursive: true, force: true })
})

test("incremental adoption reuses the original binding and reports live changes", () => {
  adopt()
  const original = store.listBindings(home)[0]
  expect(original.scopeKey).toBe("prj-one")
  store.upsertBinding({ ...original, scopeKey: "old-task" })
  targets.adopt(home, "one", "api", branch, "another", allow)
  expect(store.listBindings(home)).toEqual([{ ...original, scopeKey: "old-task" }, original])
  writeFileSync(join(directory, "dirty"), "change")
  const target = { reference: "api", directory, branch, stale: false }
  expect(targets.list(home, "one", allow, false)).toEqual([target])
  expect(targets.list(home, "one", allow, true)).toEqual([{ ...target, busy: false, head: git(directory, "rev-parse", "HEAD"), dirty: 1 }])
  create("web")
  sync(home, "api", "web")
  adopt("web")
  expect(targets.list(home, "one", allow, true).map(t => t.reference).sort()).toEqual(["api", "web"])
  expect(targets.infer(directory, allow)).toEqual({ home, id: "one" })
  expect(targets.infer(directory, path => path !== home)).toBeUndefined()
  expect(targets.infer(repo, allow)).toBeUndefined()
  mkdirSync(join(directory, "child"))
  expect(targets.infer(join(directory, "child"), allow)).toBeUndefined()
})

test("reject main, inaccessible, locked, claimed and conflicting worktrees without replacement", () => {
  expect(() => adopt("api", "main")).toThrow()
  expect(() => targets.adopt(home, "one", "api", branch, "s", path => path !== directory)).toThrow()
  git(repo, "worktree", "lock", directory)
  expect(() => adopt()).toThrow()
  git(repo, "worktree", "unlock", directory)
  expect(store.listBindings(home)).toHaveLength(0)
  adopt()
  const [old] = store.listBindings(home)
  git(repo, "worktree", "add", "-q", "-b", "topic/other", join(home, "other"))
  expect(() => adopt("api", "topic/other")).toThrow()
  expect(() => targets.adopt(home, "two", "api", branch, "s", allow)).toThrow()
  store.reservePlanClaims([{ claimID: "claim", homeRoot: home, plan: "plan", commonDir: old.commonDir, targetPath: directory }])
  expect(() => adopt()).toThrow()
  expect(targets.list(home, "one", allow, true)[0].busy).toBe(true)
  expect(store.listBindings(home)).toEqual([old])
})

test("metadata inference fails closed on cross-home ambiguity, branch drift and lost references", () => {
  adopt()
  const second = join(home, "second")
  mkdirSync(second)
  sync(second, "api")
  const duplicate = { ...store.listBindings(home)[0], homeRoot: second }
  store.upsertBinding(duplicate)
  expect(targets.infer(directory, allow)).toBeUndefined()
  store.deleteMatchingBinding(duplicate)
  git(directory, "switch", "-q", "-c", "topic/drift")
  expect(targets.infer(directory, allow)).toBeUndefined()
  expect(() => targets.workspaceReference(directory, allow)).toThrow(/ambiguous/)
  expect(targets.list(home, "one", allow, true)[0].stale).toBe(true)
  git(directory, "switch", "-q", branch)
  expect(targets.infer(directory, allow)).toEqual({ home, id: "one" })
  sync(home)
  expect(targets.infer(directory, allow)).toBeUndefined()
  expect(targets.list(home, "one", allow, false)[0].stale).toBe(true)
})

test("an unbound sibling can discover its unique Home without acquiring any delivery identity", () => {
  adopt()
  const scratch = join(home, "scratch")
  git(repo, "worktree", "add", "-q", "-b", "qa/visual", scratch)
  const original = store.listBindings(home)
  expect(targets.workspaceReference(scratch, allow)).toMatchObject({ homeRoot: home, alias: "api", referencePath: repo })
  expect(targets.infer(scratch, allow)).toBeUndefined()
  expect(targets.workspaceReference(repo, allow)).toBeUndefined()
  expect(() => targets.workspaceReference(scratch, p => p !== home)).toThrow(/inaccessible/)
  expect(() => targets.workspaceReference(scratch, p => p !== join(home, "work/projects"))).toThrow(/inaccessible/)
  git(repo, "worktree", "lock", scratch)
  expect(() => targets.workspaceReference(scratch, allow)).toThrow(/checkout/)
  git(repo, "worktree", "unlock", scratch)
  const other = join(home, "other")
  mkdirSync(other)
  sync(other, "api")
  expect(() => targets.workspaceReference(scratch, allow)).toThrow(/Multiple Home/)
  sync(other)
  expect(store.listBindings(home)).toEqual(original)
  mkdirSync(join(scratch, "work/projects"), { recursive: true })
  expect(targets.workspaceReference(scratch, allow)).toBeUndefined()
})
