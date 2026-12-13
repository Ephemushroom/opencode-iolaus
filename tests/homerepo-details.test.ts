import { expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { HomeRepoViewSchema } from "../src/dag/rpc"
import { inspectRepository } from "../src/homerepo/git"
import { buildHomeRepoView } from "../src/homerepo/view"
import { HomeRepoStore } from "../src/state/home-repo-store"

test("full worktree rows join bounded status and HEAD details only for verified checkouts", async () => {
  const homeRoot = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-details-")))
  const repoRoot = join(homeRoot, "repo"), containerDir = join(homeRoot, "repo-wt"), linked = join(containerDir, "linked")
  const store = new HomeRepoStore(join(homeRoot, "state.db"))
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=QA", "-c", "user.email=qa@example.test",
    "-c", "commit.gpgsign=false", ...args], { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
  const rows = async (preview = false) => HomeRepoViewSchema.parse(await Effect.runPromise(
    buildHomeRepoView({ homeRoot, store, enabled: true, preview }))).repositories[0].worktrees
  try {
    mkdirSync(repoRoot)
    git("init", "-q", "-b", "main")
    writeFileSync(join(repoRoot, "old name"), "initial")
    git("add", ".")
    git("commit", "-qm", "first")
    git("worktree", "add", "-b", "task", linked)
    git("update-ref", "refs/remotes/origin/main", "HEAD")
    git("commit", "--allow-empty", "-qm", "second\x1b[31m")
    const time = Number(git("show", "-s", "--format=%ct")) * 1000
    git("mv", "old name", "new\nname")
    writeFileSync(join(repoRoot, "staged"), "one")
    git("add", "staged")
    writeFileSync(join(repoRoot, "staged"), "two more")
    writeFileSync(join(repoRoot, " untracked\t"), "x")
    store.syncReferences(homeRoot, [{ name: "repo", path: repoRoot, source: { type: "local" } }],
      [{ homeRoot, repoRoot, containerDir, prodBranch: "main" }], inspectRepository)
    const [main, task] = await rows()
    expect(main).toMatchObject({ dirtyCount: 3, commitSubject: "second�[31m", commitTime: time, ahead: 1, mergedInProd: false })
    expect(main.changes).toEqual([{ status: "R ", path: "new�name", from: "old name" },
      { status: "AM", path: "staged" }, { status: "??", path: " untracked�" }])
    expect(task).toMatchObject({ changes: [], dirtyCount: 0, commitSubject: "first", mergedInProd: true })
    for (const row of await rows(true)) {
      expect(row).not.toHaveProperty("changes")
      expect(row).not.toHaveProperty("commitSubject")
      expect(row).not.toHaveProperty("commitTime")
    }
    git("update-ref", "-d", "refs/remotes/origin/main")
    for (let i = 0; i < 35; i++) writeFileSync(join(repoRoot, `extra-${i}`), "x")
    renameSync(linked, join(homeRoot, "moved"))
    const [many, missing] = await rows()
    expect(many.dirtyCount).toBe(38)
    expect(many.changes).toHaveLength(30)
    expect(many.changes?.slice(0, 3)).toEqual(main.changes)
    expect(many.mergedInProd).toBeUndefined()
    expect(many.commitTime).toBe(time)
    expect(missing.missing).toBe(true)
    expect(missing.changes).toBeUndefined()
    expect(missing.commitTime).toBeUndefined()
    expect(missing.commitSubject).toBeUndefined()
  } finally {
    store.close()
    rmSync(homeRoot, { recursive: true, force: true })
  }
})
