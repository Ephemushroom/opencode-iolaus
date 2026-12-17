import { expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { phaseAt, weeklyGit, type PhaseCheck } from "../src/workspace/weekly-git"

test("only explicitly selected local branch ancestry at collection time", () => {
  const cwd = mkdtempSync(join(tmpdir(), "weekly-"))
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Other", "-c", "user.email=test@example.invalid", ...args], {
    cwd, encoding: "utf8", env: { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: "1" },
  }).trim()
  const scope = { repo: "org/app", branch: "main" }
  try {
    expect(weeklyGit(cwd, scope, "a".repeat(40)).status).toBe("unknown")
    git("init", "-q", "-b", "main")
    git("remote", "add", "origin", "git@github.com:org/app.git")
    git("commit", "-qm", "base", "--allow-empty")
    git("checkout", "-qb", "topic")
    git("commit", "-qm", "feature", "--allow-empty")
    const sha = git("rev-parse", "HEAD")
    const before = [git("show-ref"), git("status", "--porcelain")]
    expect(weeklyGit(cwd, scope, sha).status).toBe("not-reachable")
    expect(weeklyGit(cwd, { ...scope, branch: "topic" }, sha).status).toBe("reachable")
    expect(weeklyGit(cwd, undefined, sha).status).toBe("unknown")
    expect(weeklyGit(cwd, { ...scope, repo: "other/app" }, sha).status).toBe("unknown")
    for (const branch of ["missing", "--help", "../main", "/main"]) expect(weeklyGit(cwd, { ...scope, branch }, sha).status).toBe("unknown")
    for (const bad of [sha.slice(0, 7), "--help", "a".repeat(40)]) expect(weeklyGit(cwd, scope, bad).status).toBe("unknown")
    mkdirSync(join(cwd, "nested"))
    expect(weeklyGit(join(cwd, "nested"), scope, sha).status).toBe("unknown")
    expect([git("show-ref"), git("status", "--porcelain")]).toEqual(before)
    git("branch", "-f", "main", sha)
    expect(weeklyGit(cwd, scope, sha)).toEqual({ status: "reachable", asOf: "now", tip: sha })
    writeFileSync(join(cwd, ".git/shallow"), `${sha}\n`)
    expect(weeklyGit(cwd, scope, sha)).toMatchObject({ status: "unknown", reason: "shallow history" })
  } finally { rmSync(cwd, { recursive: true, force: true }) }
})

test("independent receipts cannot promote merge to prod, dev to acceptance or later events to history", () => {
  const receipt = { ref: "org/app#88", at: 10, locator: "receipt", result: "positive" } as const
  const checks: PhaseCheck[] = [
    { ...receipt, source: "github-pr", stage: "merge" },
    { ...receipt, source: "deployment", stage: "release", environment: "dev" },
    { ...receipt, source: "deployment", stage: "release", environment: "prod", at: 20 },
    { ref: receipt.ref, source: "acceptance", stage: "acceptance", environment: "dev", result: "unknown", reason: "missing" },
    { ref: receipt.ref, source: "github-ci", stage: "check", run: "2", result: "unknown", reason: "denied" },
  ]
  expect(checks.map(c => phaseAt(c, 20).status)).toEqual(["positive", "positive", "unknown", "unknown", "unknown"])
  expect(phaseAt(checks[0], 10).reason).toBe("outside cutoff")
  expect(phaseAt(checks[4], 20).reason).toBe("denied")
})
