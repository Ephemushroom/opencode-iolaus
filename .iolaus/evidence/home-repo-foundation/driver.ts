import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseOptions } from "../../../src/config/options"
import { createWorktreeFromOid, inspectRepository, inspectWorktreeAt, listWorktrees, resolveCreateBase } from "../../../src/homerepo/git"
import { HomeRepoStore } from "../../../src/state/home-repo-store"

const root = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-foundation-qa-")))
const home = join(root, "home"), repo = join(root, "repo"), target = join(root, "repo-wt", "delivery")
mkdirSync(home)
mkdirSync(repo)
process.env.HOME = home
process.env.XDG_CONFIG_HOME = join(home, "config")
process.env.XDG_DATA_HOME = join(home, "data")
process.env.IOLAUS_HOME = join(home, ".iolaus")
process.env.GIT_CONFIG_GLOBAL = "/dev/null"
process.env.GIT_CONFIG_NOSYSTEM = "1"
const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 10000 }).trim()
const store = new HomeRepoStore(join(home, "iolaus.db"))
const checks: string[] = []
try {
  git("init", "-b", "main")
  git("config", "user.name", "QA")
  git("config", "user.email", "qa@example.test")
  writeFileSync(join(repo, "file"), "production")
  git("add", ".")
  git("commit", "-m", "production")
  const production = git("rev-parse", "HEAD")
  git("update-ref", "refs/remotes/origin/main", production)
  git("switch", "-c", "feature/current")
  writeFileSync(join(repo, "file"), "integration")
  git("commit", "-am", "integration")
  writeFileSync(join(repo, "file"), "uncommitted")
  const options = parseOptions({ homeRepo: { repositories: [{ homeRoot: home, repoRoot: repo, prodBranch: "main" }] } })
  store.syncReferences(home, [{ name: "app", path: repo, source: { type: "local" } }], options.homeRepo.repositories, inspectRepository)
  const info = store.listRepositories(home)[0]!
  assert.equal(info.configuredProdBranch, "main")
  const base = resolveCreateBase(repo, { prodBranch: info.configuredProdBranch, guardIntegrationAncestry: true })
  assert.equal(base.baseOid, production)
  checks.push("configured production used instead of dirty feature HEAD")
  store.reserveCreation({ creationID: "qa", commonDir: info.commonDir, targetPath: target, branch: "task/qa", ownerKind: "manual", ownerKey: "qa", requestedBaseRef: base.requestedBaseRef, baseOid: base.baseOid })
  const created = createWorktreeFromOid(repo, target, "task/qa", base.baseOid)
  assert.equal(store.markCreationCreated("qa", created.worktreeGitDir), true)
  store.upsertBinding({ homeRoot: home, commonDir: info.commonDir, scopeKind: "task", scopeKey: "qa", boundPath: target, branch: created.branch, worktreeGitDir: created.worktreeGitDir, boundBySession: "qa", boundAt: 1 })
  assert.equal(store.listBindings(home)[0]?.boundPath, target)
  assert.equal(inspectWorktreeAt(target)?.headOid, production)
  assert.equal(inspectWorktreeAt(repo)?.dirtyCount, 1)
  assert.equal(listWorktrees(repo, { prodRef: "origin/main", includeDirty: true }).find((entry) => entry.path === target)?.mergedInProd, true)
  checks.push("reservation -> verified worktree -> binding -> live enumeration")
  assert.throws(() => store.reserveCreation({ creationID: "collision", commonDir: info.commonDir, targetPath: target, branch: "task/other", ownerKind: "manual", ownerKey: "qa", requestedBaseRef: "main", baseOid: production }), /UNIQUE/)
  assert.throws(() => resolveCreateBase(repo, { baseRef: "HEAD", prodBranch: "main", guardIntegrationAncestry: true }), /not an ancestor/)
  assert.throws(() => createWorktreeFromOid(repo, target, "task/other", production), /already exists/)
  checks.push("negative: active path collision, integration-only base, existing target")
  store.syncReferences(home, [], [], inspectRepository)
  assert.equal(store.listReferences(home).length, 0)
  assert.equal(store.listBindings(home).length, 1)
  checks.push("empty live references clear aliases and preserve bindings")
} finally {
  store.close()
  rmSync(root, { recursive: true, force: true })
}
const files = ["src/homerepo/git.ts", "src/homerepo/sync.ts", "src/state/home-repo-store.ts", "src/state/database.ts", "src/config/options.ts", "src/shared/paths.ts", "dist/index.js", "dist/prompts.js", "dist/tui.js"]
const receipt = { verdict: "PASS", surface: "direct module driver with real Git and SQLite", bun: Bun.version, git: execFileSync("git", ["--version"], { encoding: "utf8" }).trim(),
  checks, isolation: "temporary HOME/XDG/IOLAUS_HOME; no user session database; synchronous child processes only", cleanup: "all QA fixtures removed; database closed", hostSession: "not run: Wave 1 intentionally has no plugin wiring",
  hashes: Object.fromEntries(files.map((file) => [file, createHash("sha256").update(readFileSync(file)).digest("hex")])) }
writeFileSync(new URL("./receipt.json", import.meta.url), `${JSON.stringify(receipt, null, 2)}\n`)
console.log(JSON.stringify(receipt, null, 2))
