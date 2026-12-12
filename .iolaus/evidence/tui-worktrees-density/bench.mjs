// Run with Bun from the checkout. Times view construction, not the terminal or plugin startup.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { parseOptions } from "../../../src/config/options"
import { registerHomeRepoSync } from "../../../src/homerepo/sync"
import { buildHomeRepoView } from "../../../src/homerepo/view"
import { HomeRepoStore } from "../../../src/state/home-repo-store"

const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-density-")))
const store = new HomeRepoStore(join(sandbox, "state.db"))
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
try {
  const data = Array.from({ length: 10 }, (_, i) => {
    const name = `repo-${i}`, path = join(sandbox, name)
    mkdirSync(path)
    git(path, "init", "-q", "-b", "main")
    git(path, "-c", "user.name=QA", "-c", "user.email=qa@example.test", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "fixture")
    git(path, "update-ref", "refs/remotes/origin/main", "HEAD")
    for (let j = 0; j < (i < 2 ? 5 : 4); j++) {
      const tree = join(`${path}-wt`, `topic-${j}`)
      git(path, "worktree", "add", "-q", "-b", `topic/${j}`, tree)
      if (j < 2) writeFileSync(join(tree, "untracked"), "dirty")
    }
    return { name, path, source: { type: "local", path } }
  })
  const config = parseOptions({ homeRepo: { homes: [{ root: sandbox, repositories: data.map(({ path }) => ({ path, prodBranch: "main" })) }] } })
  const host = { location: { directory: sandbox }, reference: { list: () => Effect.succeed({ data }) } }
  await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    const sync = yield* registerHomeRepoSync(host, store, config)
    const options = { sync, store, homeRoot: sandbox, enabled: true, repositories: config.homeRepo.repositories }
    const baseline = process.argv.includes("--baseline")
    for (const preview of baseline ? [false] : [true, false]) {
      const start = performance.now()
      let firstYieldMs
      const timer = setTimeout(() => { firstYieldMs = Math.round(performance.now() - start) }, 0)
      const view = yield* buildHomeRepoView({ ...options, preview, cachedRegistry: !preview && !baseline })
      clearTimeout(timer)
      const ms = Math.round(performance.now() - start)
      const trees = view.repositories.flatMap(repo => repo.worktrees)
      const dirty = trees.filter(tree => tree.dirtyCount > 0).length
      console.log(JSON.stringify({ preview, ms, firstYieldMs: firstYieldMs ?? null, repos: view.repositories.length, worktrees: trees.length, dirty }))
      assert.equal(view.repositories.length, 10)
      assert.equal(trees.length, 52)
      assert.equal(dirty, preview ? 0 : 20)
      if (preview) assert.ok(trees.every(tree => tree.dirtyCount === undefined))
    }
  })))
} finally {
  store.close()
  rmSync(sandbox, { recursive: true, force: true })
}
