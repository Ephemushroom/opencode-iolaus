import { afterEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { syncLocalBranch } from "../src/homerepo/local-sync"
import { HomeRepoStore } from "../src/state/home-repo-store"

const cleanup: (() => void)[] = []
afterEach(() => { for (const close of cleanup.splice(0)) close() })

function fixture() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "local-sync-")))
  const store = new HomeRepoStore(join(base, "store.db"))
  cleanup.push(() => { store.close(); rmSync(base, { recursive: true, force: true }) })
  const directory = join(base, "repo")
  const commonDir = join(directory, ".git")
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.org",
    "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], { cwd: directory, encoding: "utf8" }).trim()
  execFileSync("git", ["init", "-q", "-b", "main", directory])
  writeFileSync(join(directory, ".gitignore"), "artifact\n")
  git("add", ".")
  git("commit", "-qm", "initial")
  const old = git("rev-parse", "HEAD")
  git("switch", "-qc", "incoming")
  const artifact = join(directory, "artifact")
  writeFileSync(artifact, "remote")
  git("add", "-f", "artifact")
  git("commit", "-qm", "incoming")
  const oid = git("rev-parse", "HEAD")
  git("switch", "-q", "main")
  const input = { directory, commonDir, oid, branch: "main", store }
  return { input, old, git, artifact, base, sync: () => syncLocalBranch(input) }
}

test("clean main advances without hooks; current and ahead remain unchanged", async () => {
  const { input, old, git, artifact, sync } = fixture()
  writeFileSync(join(input.commonDir, "hooks/post-merge"), "#!/bin/sh\ntouch hook-ran\n", { mode: 0o755 })
  expect(await sync()).toBe("fast-forwarded")
  expect(readFileSync(artifact, "utf8")).toBe("remote")
  expect(git("status", "--porcelain")).toBe("")
  expect(await sync()).toBe("current")
  expect(await syncLocalBranch({ ...input, oid: old })).toBe("ahead")
  expect(git("rev-parse", "main")).toBe(input.oid)
})

test("unchecked main advances without changing topic HEAD, index or files", async () => {
  const { git, input, old, sync } = fixture()
  git("switch", "-qc", "topic")
  writeFileSync(join(input.directory, "local"), "mine")
  git("add", "local")
  expect(await sync()).toBe("fast-forwarded")
  expect(git("rev-parse", "main")).toBe(input.oid)
  expect(git("rev-parse", "HEAD")).toBe(old)
  expect(git("status", "--porcelain")).toBe("A  local")
})

test("ignored collisions and dirty files survive even with autostash enabled", async () => {
  const { git, input, artifact, old, sync } = fixture()
  git("config", "merge.autoStash", "true")
  writeFileSync(artifact, "mine")
  expect(await sync()).toStartWith("skipped-")
  expect(readFileSync(artifact, "utf8")).toBe("mine")
  writeFileSync(join(input.directory, "untracked"), "mine")
  expect(await sync()).toBe("skipped-dirty")
  expect(git("stash", "list")).toBe("")
  expect(git("rev-parse", "main")).toBe(old)
})

test("claims from another home and in-progress operations protect the checkout", async () => {
  const { input, base, git, sync, old } = fixture()
  const { commonDir, directory, store } = input
  const merge = join(commonDir, "MERGE_HEAD")
  writeFileSync(merge, `${old}\n`)
  expect(await sync()).toBe("skipped-busy")
  rmSync(merge)
  store.reservePlanClaims([{ commonDir, homeRoot: base, targetPath: directory, claimID: "claim", plan: "active" }])
  expect(await sync()).toBe("skipped-busy")
  expect(git("rev-parse", "main")).toBe(old)
})

test("orphan conflict markers on an attached linked topic survive main sync", async () => {
  const { base, git, old, sync, input } = fixture()
  const linked = join(base, "linked")
  git("worktree", "add", "-q", "-b", "topic", linked)
  git("-C", linked, "cherry-pick", input.oid)
  const dir = git("-C", linked, "rev-parse", "--absolute-git-dir")
  const tree = git("rev-parse", "incoming^{tree}")
  writeFileSync(join(dir, "AUTO_MERGE"), `${tree}\n`)
  writeFileSync(join(dir, "REBASE_HEAD"), `${old}\n`)
  expect(await sync()).toBe("fast-forwarded")
  expect(git("rev-parse", "main")).toBe(input.oid)
  expect(readFileSync(join(dir, "AUTO_MERGE"), "utf8")).toBe(`${tree}\n`)
  expect(readFileSync(join(dir, "REBASE_HEAD"), "utf8")).toBe(`${old}\n`)
})

test("standalone markers in main do not bypass untracked protection or get deleted", async () => {
  const { input, git, old, sync } = fixture()
  const marker = join(input.commonDir, "AUTO_MERGE")
  const tree = git("rev-parse", "HEAD^{tree}")
  writeFileSync(marker, `${tree}\n`)
  const local = join(input.directory, "local")
  writeFileSync(local, "mine")
  expect(await sync()).toBe("skipped-dirty")
  expect(git("rev-parse", "main")).toBe(old)
  rmSync(local)
  expect(await sync()).toBe("fast-forwarded")
  expect(readFileSync(marker, "utf8")).toBe(`${tree}\n`)
})

test("linked operation state, locks and detached conflict markers still block sync", async () => {
  const { base, git, old, sync } = fixture()
  const linked = join(base, "linked")
  git("worktree", "add", "-q", "-b", "topic", linked)
  const dir = git("-C", linked, "rev-parse", "--absolute-git-dir")
  writeFileSync(join(dir, "REBASE_HEAD"), `${old}\n`)
  for (const name of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "index.lock", "rebase-merge", "rebase-apply"]) {
    const path = join(dir, name)
    writeFileSync(path, `${old}\n`)
    expect(await sync()).toBe("skipped-busy")
    rmSync(path)
  }
  git("-C", linked, "switch", "-q", "--detach")
  writeFileSync(join(dir, "REBASE_HEAD"), `${old}\n`)
  expect(await sync()).toBe("skipped-busy")
  expect(git("rev-parse", "main")).toBe(old)
})

test("linked checkout protects main from both entry points", async () => {
  const { base, input, git, old, sync } = fixture()
  git("switch", "-qc", "topic")
  const directory = join(base, "linked")
  git("worktree", "add", "-q", directory, "main")
  expect(await sync()).toBe("skipped-linked")
  expect(await syncLocalBranch({ ...input, directory })).toStartWith("skipped-")
  expect(git("rev-parse", "main")).toBe(old)
})

test("rechecks busy state and rejects symbolic refs, identity mismatch and divergence", async () => {
  const { input, git, old, sync, base } = fixture()
  expect(await syncLocalBranch({ ...input, commonDir: base })).toBe("skipped-identity")
  git("symbolic-ref", "refs/heads/alias", "refs/heads/main")
  expect(await syncLocalBranch({ ...input, branch: "alias" })).toBe("skipped-ref")
  let calls = 0
  const lock = join(input.commonDir, "index.lock")
  expect(await syncLocalBranch({ ...input, allowed: () => {
    if (++calls === 2) writeFileSync(lock, "")
    return true
  } })).toBe("skipped-busy")
  rmSync(lock)
  expect(git("rev-parse", "main")).toBe(old)
  git("commit", "--allow-empty", "-qm", "local")
  expect(await sync()).toBe("diverged")
})

test("denied changed paths abort the named ref transaction without modifying files", async () => {
  const { input, git, old, artifact } = fixture()
  expect(await syncLocalBranch({ ...input, allowed: path => path !== artifact })).toBe("skipped-denied")
  expect(git("rev-parse", "HEAD")).toBe(old)
  expect(git("status", "--porcelain")).toBe("")
  expect(await syncLocalBranch(input)).toBe("fast-forwarded")
})
