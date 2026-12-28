import { afterEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { canonicalProject, canonicalTargetPath, inside, realpathStrict } from "../src/shared/paths"
import { createWorktreeFromOid, fetchOrigin, inspectRepository, inspectWorktreeAt, listWorktrees, resolveBaseRef, resolveCreateBase, validateBaseRef, validateBranchName } from "../src/homerepo/git"
import { aheadBehind, deleteLocalBranch, isCommitReachableOnRemote, lsRemoteRefs, observeRepository, pruneWorktreeMetadata, readDirtyCount, removeWorktree, withGitReads } from "../src/homerepo/git"

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function temporary(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-home-git-")))
  roots.push(root)
  return root
}

function git(directory: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: directory, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 10000,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" } }).trim()
}

function fixture() {
  const root = temporary(), repo = join(root, "repo"), container = join(root, "repo-wt")
  mkdirSync(repo)
  git(repo, "init", "-b", "main")
  git(repo, "config", "user.name", "QA")
  git(repo, "config", "user.email", "qa@example.test")
  writeFileSync(join(repo, "tracked"), "initial\n")
  git(repo, "add", ".")
  git(repo, "commit", "-m", "initial")
  const main = git(repo, "rev-parse", "HEAD")
  git(repo, "update-ref", "refs/remotes/origin/main", main)
  git(repo, "switch", "-c", "feature/current")
  writeFileSync(join(repo, "tracked"), "integration\n")
  git(repo, "commit", "-am", "integration")
  const integration = git(repo, "rev-parse", "HEAD")
  git(repo, "branch", "dev", integration)
  git(repo, "update-ref", "refs/remotes/origin/master", integration)
  git(repo, "update-ref", "refs/remotes/origin/dev", integration)
  git(repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
  writeFileSync(join(repo, "tracked"), "dirty main checkout\n")
  return { root, repo, container, main, integration }
}

test("target paths resolve existing ancestors through symlinks without changing legacy path helpers", () => {
  const root = temporary(), actual = join(root, "actual"), alias = join(root, "alias")
  mkdirSync(actual)
  symlinkSync(actual, alias)
  expect(canonicalTargetPath(join(alias, "new", "task"))).toBe(join(actual, "new", "task"))
  expect(canonicalTargetPath(alias)).toBe(actual)
  expect(canonicalProject(join(alias, "new"))).toBe(join(alias, "new"))
  expect(realpathStrict(join(alias, "new"))).toBeUndefined()
  expect(realpathStrict(alias)).toBe(actual)
  writeFileSync(join(actual, "file"), "")
  expect(realpathStrict(join(actual, "file", "child"))).toBeUndefined()
  expect(() => canonicalTargetPath(join(actual, "file", "child"))).toThrow()
  expect(inside(actual, join(actual, "..notes"))).toBe(true)
})

test("branch and base validators reject option injection, revision expressions and invalid namespaces", () => {
  for (const branch of ["main", "feature/task-1", "release/v2.0", "A_b"]) expect(() => validateBranchName(branch, "select")).not.toThrow()
  for (const branch of ["", "-bad", "a..b", "a@{b", "a//b", "a/", "a.", "a.lock", "refs/heads/x", "x/.bad", "x.lock/y", "a b", "a\nb", "é", "a".repeat(121)]) {
    expect(() => validateBranchName(branch, "select")).toThrow()
  }
  for (const branch of ["main", "master", "dev", "develop", "prod", "production", "HEAD", "topic"]) expect(() => validateBranchName(branch, "create")).toThrow()
  expect(() => validateBranchName("task/fix", "create")).not.toThrow()
  for (const ref of ["HEAD", "topic/fix", "origin/main", "refs/heads/main", "refs/remotes/origin/main", "a".repeat(40), "b".repeat(64)]) expect(() => validateBaseRef(ref)).not.toThrow()
  for (const ref of ["HEAD~1", "HEAD^", "main:path", "main..dev", "-HEAD", " main", "refs/tags/v1", "refs/remotes/upstream/main", "origin/", "refs/heads/"]) expect(() => validateBaseRef(ref)).toThrow()
})

test("repository identity comes from Git metadata, not the dirty checkout's current feature branch", () => {
  const { repo, main, integration } = fixture()
  const info = inspectRepository(repo)!
  expect(info).toMatchObject({ commonDir: join(repo, ".git"), mainRoot: repo, topLevel: repo, worktreeGitDir: join(repo, ".git"), detectedDefaultBranch: "main", hasCommits: true })
  expect(info.originCandidates).toEqual(["origin/main", "origin/master"])
  expect(inspectWorktreeAt(repo)).toMatchObject({ role: "main", branch: "feature/current", headOid: integration, dirtyCount: 1, detached: false })
  expect(resolveBaseRef(repo, "origin/main")).toBe(main)
  mkdirSync(join(repo, "nested"))
  expect(inspectRepository(join(repo, "nested"))?.topLevel).toBe(repo)
  expect(inspectWorktreeAt(join(repo, "nested"))).toBeUndefined()
})

test("base resolution uses exact namespaces even with colliding local branches and tags", () => {
  const { repo, main, integration } = fixture()
  git(repo, "branch", "origin/main", integration)
  git(repo, "tag", "main", integration)
  git(repo, "tag", "only-tag", main)
  git(repo, "update-ref", "refs/remotes/upstream/remote-only", main)
  expect(resolveBaseRef(repo, "main")).toBe(main)
  expect(resolveBaseRef(repo, "origin/main")).toBe(main)
  expect(resolveBaseRef(repo, "refs/heads/origin/main")).toBe(integration)
  expect(resolveBaseRef(repo, "refs/remotes/origin/main")).toBe(main)
  expect(resolveBaseRef(repo, "HEAD")).toBe(integration)
  expect(resolveBaseRef(repo, integration)).toBe(integration)
  expect(() => resolveBaseRef(repo, "only-tag")).toThrow("Missing commit")
  expect(() => resolveBaseRef(repo, "upstream/remote-only")).toThrow("refs/heads/upstream/remote-only")
  expect(() => resolveBaseRef(repo, "refs/remotes/upstream/remote-only")).toThrow("Invalid base")
  expect(() => resolveBaseRef(repo, "missing")).toThrow("Missing commit")
})

test("async observations match the live identity and default branch of linked and nested directories", async () => {
  const { repo, container, main } = fixture()
  const linked = join(container, "topic"), nested = join(linked, "nested")
  git(repo, "worktree", "add", "--detach", linked, main)
  mkdirSync(nested)
  const compare = async (path: string) => {
    const { commonDir, mainRoot, detectedDefaultBranch, colocatedJj } = inspectRepository(path)!
    expect(await observeRepository(path)).toMatchObject({ commonDir, mainRoot, detectedDefaultBranch, colocatedJj, worktreeRoots: [repo, linked] })
  }
  await compare(nested)
  git(repo, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD")
  await compare(repo)
  git(repo, "update-ref", "-d", "refs/remotes/origin/master")
  await compare(linked)
  git(repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/missing")
  await compare(repo)
}, 15000)

test("cancelling bulk Git reads terminates active processes and discards queued probes", async () => {
  if (process.platform === "win32") return
  const root = temporary(), ready = join(root, "pids"), previous = process.env.PATH
  writeFileSync(join(root, "git"), "#!/bin/sh\necho $$ >> pids\nexec /bin/sleep 6\n", { mode: 0o755 })
  const controller = new AbortController()
  process.env.PATH = root
  try {
    const reads = withGitReads(controller.signal, false, () => Promise.all(Array.from({ length: 6 }, () => readDirtyCount(root))))
    const deadline = Date.now() + 3000
    while ((!existsSync(ready) || readFileSync(ready, "utf8").trim().split("\n").length < 3) && Date.now() < deadline) await Bun.sleep(10)
    controller.abort()
    expect(await reads).toEqual(Array(6).fill(undefined))
    const pids = readFileSync(ready, "utf8").trim().split("\n").map(Number)
    expect(pids).toHaveLength(3)
    for (const pid of pids) {
      while (Date.now() < deadline) {
        try { process.kill(pid, 0) } catch { break }
        await Bun.sleep(10)
      }
      expect(() => process.kill(pid, 0)).toThrow()
    }
  } finally {
    controller.abort()
    if (previous === undefined) delete process.env.PATH
    else process.env.PATH = previous
  }
}, 10000)

test("create-base priority is explicit, configured production, origin HEAD, then unique origin default", () => {
  const { repo, main, integration } = fixture()
  expect(resolveCreateBase(repo, { baseRef: "HEAD", prodBranch: "main" })).toMatchObject({ baseOid: integration, source: "explicit", requestedBaseRef: "HEAD" })
  expect(resolveCreateBase(repo, { prodBranch: "master" })).toMatchObject({ baseOid: integration, source: "configured_prod" })
  expect(resolveCreateBase(repo)).toMatchObject({ baseOid: main, source: "origin_head" })
  git(repo, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD")
  expect(() => resolveCreateBase(repo)).toThrow("unambiguous")
  git(repo, "update-ref", "-d", "refs/remotes/origin/master")
  expect(resolveCreateBase(repo)).toMatchObject({ baseOid: main, source: "unique_origin_default" })
  git(repo, "update-ref", "-d", "refs/remotes/origin/main")
  expect(() => resolveCreateBase(repo, { prodBranch: "main" })).toThrow("refs/remotes/origin/main")
  expect(() => resolveCreateBase(repo)).toThrow("unambiguous")
})

test("broken origin HEAD fails closed, and ancestry guards reject integration-only bases", () => {
  const { repo, main, integration } = fixture()
  expect(resolveCreateBase(repo, { baseRef: "main", integrationBranch: "origin/dev", guardIntegrationAncestry: true })).toMatchObject({ baseOid: main, integrationAncestor: false })
  expect(resolveCreateBase(repo, { baseRef: "dev", integrationBranch: "dev" })).toMatchObject({ baseOid: integration, integrationAncestor: true })
  expect(() => resolveCreateBase(repo, { baseRef: "dev", prodBranch: "main", guardIntegrationAncestry: true })).toThrow("not an ancestor of production")
  expect(resolveCreateBase(repo, { baseRef: "main", prodBranch: "master", guardIntegrationAncestry: true }).baseOid).toBe(main)
  git(repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/missing")
  expect(() => resolveCreateBase(repo)).toThrow("Missing commit")
})

test("linked, detached, locked, missing and prunable checkouts keep raw NUL-delimited paths", () => {
  const { repo, container, root, main, integration } = fixture()
  const linked = join(container, "task\nwith tab\tand space"), detached = join(container, "detached"), outside = join(root, "elsewhere")
  const missing = join(container, "missing"), broken = join(container, "broken")
  git(repo, "worktree", "add", "-b", "task/linked", linked, main)
  git(repo, "worktree", "lock", "--reason", "keep\nthis", linked)
  git(repo, "worktree", "add", "--detach", detached, integration)
  git(repo, "worktree", "add", "-b", "task/outside", outside, main)
  git(repo, "worktree", "add", "-b", "task/missing", missing, main)
  git(repo, "worktree", "add", "-b", "task/broken", broken, main)
  rmSync(missing, { recursive: true })
  rmSync(join(broken, ".git"))
  const entries = listWorktrees(repo, { prodRef: "origin/main", containerDir: container, includeDirty: true })
  expect(entries.find((entry) => entry.path === repo)).toMatchObject({ role: "main", branch: "feature/current", dirtyCount: 1, outsideContainer: true, mergedInProd: false })
  expect(entries.find((entry) => entry.path === linked)).toMatchObject({ canonicalPath: linked, role: "linked", locked: "keep\nthis", accessible: true, dirtyCount: 0, mergedInProd: true, outsideContainer: false, branch: "task/linked" })
  expect(entries.find((entry) => entry.path === detached)).toMatchObject({ detached: true, mergedInProd: false, headOid: integration })
  expect(entries.find((entry) => entry.path === outside)?.outsideContainer).toBe(true)
  const absent = entries.find((entry) => entry.path === missing)!
  expect(absent).toMatchObject({ missing: true, accessible: false })
  expect(absent.prunable).toBeTruthy()
  expect(absent.dirtyCount).toBeUndefined()
  expect(absent.mergedInProd).toBeUndefined()
  const invalid = entries.find((entry) => entry.path === broken)!
  expect(invalid).toMatchObject({ missing: false, accessible: false })
  expect(invalid.dirtyCount).toBeUndefined()
  expect(invalid.mergedInProd).toBeUndefined()
  expect(inspectRepository(linked)?.mainRoot).toBe(repo)
  expect(inspectWorktreeAt(linked)).toMatchObject({ role: "linked", commonDir: join(repo, ".git"), branch: "task/linked" })
  expect(listWorktrees(repo).every((entry) => entry.dirtyCount === undefined)).toBe(true)
})

test("inaccessible checkout data stays unknown instead of clean or unmerged", () => {
  if (process.getuid?.() === 0) return
  const { repo, container, main } = fixture()
  const target = join(container, "private")
  git(repo, "worktree", "add", "-b", "task/private", target, main)
  chmodSync(target, 0)
  try {
    const entry = listWorktrees(repo, { includeDirty: true, prodRef: "origin/main", containerDir: container }).find((value) => value.path === target)!
    expect(entry.accessible).toBe(false)
    expect(entry.missing).toBe(false)
    expect(entry.dirtyCount).toBeUndefined()
    expect(entry.mergedInProd).toBeUndefined()
    expect(realpathStrict(join(target, "tracked"))).toBeUndefined()
  } finally { chmodSync(target, 0o755) }
})

test("dirty counts handle renamed paths and newline filenames without double-counting", () => {
  const { repo } = fixture()
  renameSync(join(repo, "tracked"), join(repo, "renamed\nfile"))
  git(repo, "add", "-A")
  writeFileSync(join(repo, "untracked\nfile"), "new")
  expect(inspectWorktreeAt(repo)?.dirtyCount).toBe(3)
  git(repo, "commit", "-m", "renamed")
  renameSync(join(repo, "renamed\nfile"), join(repo, "again"))
  git(repo, "add", "-A")
  expect(inspectWorktreeAt(repo)?.dirtyCount).toBe(2)
})

test("unborn repositories have identity without invented commits or detached HEAD", () => {
  const repo = temporary()
  git(repo, "init", "-b", "unborn")
  expect(inspectRepository(repo)).toMatchObject({ mainRoot: repo, commonDir: join(repo, ".git"), hasCommits: false, originCandidates: [] })
  expect(inspectWorktreeAt(repo)).toMatchObject({ branch: "unborn", detached: false, dirtyCount: 0 })
  expect(inspectWorktreeAt(repo)?.headOid).toBeUndefined()
  expect(listWorktrees(repo)[0]?.headOid).toBeUndefined()
  expect(() => resolveBaseRef(repo, "HEAD")).toThrow("Missing commit")
  expect(() => resolveCreateBase(repo)).toThrow("unambiguous")
  expect(inspectRepository(temporary())).toBeUndefined()
})

test("OID worktree creation verifies canonical target, branch and commit while preserving dirty main", () => {
  const { repo, root, container, main, integration } = fixture()
  mkdirSync(container)
  const alias = join(root, "alias")
  symlinkSync(container, alias)
  const result = createWorktreeFromOid(repo, join(alias, "nested", "task"), "task/new", main)
  expect(result).toMatchObject({ targetPath: join(container, "nested", "task"), branch: "task/new", headOid: main })
  expect(result.worktreeGitDir).toBe(inspectWorktreeAt(result.targetPath)!.worktreeGitDir)
  expect(inspectWorktreeAt(repo)).toMatchObject({ headOid: integration, dirtyCount: 1 })
  expect(() => createWorktreeFromOid(repo, result.targetPath, "task/other", main)).toThrow("already exists")
  expect(() => createWorktreeFromOid(repo, join(container, "other"), "task/new", main)).toThrow("Branch already exists")
  expect(() => createWorktreeFromOid(repo, join(container, "other"), "main", main)).toThrow("topic branch")
  expect(() => createWorktreeFromOid(repo, join(container, "other"), "task/other", "HEAD")).toThrow("full commit OID")
  const dangling = join(container, "dangling")
  symlinkSync(join(root, "absent"), dangling)
  expect(() => createWorktreeFromOid(repo, dangling, "task/dangling", main)).toThrow("already exists")
})

test("fetch updates only origin without pruning stale tracking refs", () => {
  const { repo, root, main } = fixture()
  const remote = join(root, "remote.git")
  git(root, "clone", "--bare", repo, remote)
  git(repo, "remote", "add", "origin", remote)
  git(repo, "update-ref", "refs/remotes/origin/stale", main)
  fetchOrigin(repo)
  expect(resolveBaseRef(repo, "origin/main")).toBe(main)
  expect(resolveBaseRef(repo, "origin/stale")).toBe(main)
  git(repo, "remote", "set-url", "origin", join(root, "absent.git"))
  expect(() => fetchOrigin(repo)).toThrow("git fetch origin failed")
})

test("post-creation identity changes are reported rather than accepted as verified worktrees", () => {
  const { repo, container, main } = fixture()
  const hook = join(repo, ".git", "hooks", "post-checkout")
  writeFileSync(hook, "#!/bin/sh\ngit symbolic-ref HEAD refs/heads/dev\n")
  chmodSync(hook, 0o755)
  const target = join(container, "changed")
  expect(() => createWorktreeFromOid(repo, target, "task/changed", main)).toThrow("could not be verified")
  expect(inspectWorktreeAt(target)?.branch).toBe("dev")
})

test("main checkout identity does not assume the common directory is named .git", () => {
  const root = temporary(), repo = join(root, "checkout"), metadata = join(root, "metadata")
  git(root, "init", "--separate-git-dir", metadata, "-b", "main", repo)
  expect(inspectRepository(repo)).toMatchObject({ commonDir: metadata, mainRoot: repo, topLevel: repo, worktreeGitDir: metadata, hasCommits: false })
  expect(inspectWorktreeAt(repo)).toMatchObject({ role: "main", branch: "main", detached: false })
})

test("live heads and peeled tags prove reachability without modifying local tracking refs", () => {
  const { repo, root, main, integration } = fixture()
  git(root, "init", "--bare", "remote.git")
  git(repo, "remote", "add", "origin", join(root, "remote.git"))
  git(repo, "tag", "-a", "published", integration, "-m", "published")
  git(repo, "push", "origin", "refs/tags/published")
  const before = git(repo, "show-ref"), observed = lsRemoteRefs(repo)
  expect(observed.ok).toBe(true)
  if (!observed.ok) throw new Error(observed.error)
  expect(observed.refs.get("refs/tags/published^{}")).toBe(integration)
  expect(observed.refs.get("refs/tags/published")).toBe(git(repo, "rev-parse", "refs/tags/published"))
  for (const commit of [main, integration]) expect(isCommitReachableOnRemote(repo, commit, observed.refs)).toBe(true)
  expect(isCommitReachableOnRemote(repo, main, new Map([["refs/heads/other", "f".repeat(40)]]))).toBe(false)
  expect(isCommitReachableOnRemote(repo, main, new Map())).toBe(false)
  expect(lsRemoteRefs(repo, join(root, "absent")).ok).toBe(false)
  expect(git(repo, "show-ref")).toBe(before)
  expect(aheadBehind(repo, "main")).toEqual({ ahead: 1, behind: 0 })
  expect(aheadBehind(repo, "HEAD", "main")).toEqual({ ahead: 0, behind: 1 })
  expect(aheadBehind(repo, "missing")).toBeUndefined()
})

test("both checkout roots detect .jj; removal and branch deletion are independent", () => {
  const { repo, container, main } = fixture(), path = join(container, "test")
  createWorktreeFromOid(repo, path, "task/test", main)
  expect(inspectRepository(path)?.colocatedJj).toBe(false)
  for (const dir of [path, repo]) {
    mkdirSync(join(dir, ".jj"))
    expect(inspectRepository(path)?.colocatedJj).toBe(true)
    expect(inspectWorktreeAt(path)?.colocatedJj).toBe(true)
    rmSync(join(dir, ".jj"), { recursive: true })
  }
  writeFileSync(join(path, "untracked"), "work")
  expect(() => removeWorktree(repo, path)).toThrow()
  removeWorktree(repo, path, true)
  expect(resolveBaseRef(repo, "task/test")).toBe(main)
  for (const branch of ["main", "master", "dev", "develop", "prod", "production", "HEAD", "--help"]) expect(() => deleteLocalBranch(repo, branch, true)).toThrow()
  deleteLocalBranch(repo, "task/test")
  expect(() => resolveBaseRef(repo, "task/test")).toThrow()
  git(repo, "worktree", "add", "--detach", path, main)
  rmSync(path, { recursive: true })
  pruneWorktreeMetadata(repo)
  expect(listWorktrees(repo)).toHaveLength(1)
})
