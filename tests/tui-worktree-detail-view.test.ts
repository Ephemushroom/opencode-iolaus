import { expect, test } from "bun:test"
import type { HomeRepoRepoView, HomeRepoWorktreeView } from "../src/dag/rpc"
import { buildRepoRows } from "../src/tui/homerepo-view"
import { changeLabel, commitAge, worktreeDetail } from "../src/tui/worktree-detail-view"

function details(tree: Partial<HomeRepoWorktreeView>, preview = false, overrides: Partial<HomeRepoRepoView> = {}) {
  const repo: HomeRepoRepoView = {
    mainRoot: "/repo", commonDir: "/repo/.git", containerDir: "/repo-wt", prodBranch: "main", staleBindings: [],
    worktrees: [{ role: "linked", path: "/repo-wt/feat", bindings: [], claims: [], ...tree }], ...overrides,
  }
  return worktreeDetail(buildRepoRows(repo)[0], preview)
}

test("local changes and HEAD inclusion are independent; comparison is against the tracking ref", () => {
  const result = details({ mergedInProd: true, behind: 183, dirtyCount: 1 })
  expect(result.status).toBe("1 local change")
  expect(result.comparison.map(field => field.value)).toEqual(["origin/main", "↑0 ahead  ↓183 behind", "HEAD included"])
  expect(details({ mergedInProd: true, dirtyCount: 0 }).comparison.at(-1)?.value).toBe("Same commit")
  expect(details({ mergedInProd: false, ahead: 4, behind: 3 }).comparison.at(-1)?.value).toBe("HEAD not included")
  expect(details({}).comparison.at(-1)?.value).toBe("Unknown")
  expect(details({}).status).toBe("Changes unknown")
  expect(details({ role: "main" }, false, { mainOffProd: true }).assignments).toContainEqual({ label: "@root", value: "Not on production branch", icon: "warn" })
})

test("verification and original creation are distinct from local comparisons and hidden in preview", () => {
  const tree = { createdFrom: { ref: "refs/remotes/origin/main", oid: "1234567890abcdef" } }
  const overrides = { baseline: { freshness: "stale" as const, remoteOid: "abcdef012345", verifiedAt: 1000, localSync: "diverged", rewritten: true, error: "history changed" } }
  expect(details(tree, false, overrides).comparison.map(field => field.value)).toEqual(["origin/main", "Unknown", "stale · abcdef0123", "1970-01-01 00:00:01 UTC", "history changed", "diverged", "origin/main @ 1234567890"])
  expect(details(tree, true, overrides).comparison.map(field => field.label)).toEqual(["Compare with"])
})

test("a set, binding and plan claim retain separate names and semantics, unlike preview", () => {
  const tree: Partial<HomeRepoWorktreeView> = {
    worktreeSet: "billing", claims: [{ plan: "rollout", status: "preparing", homeRoot: "/home" }],
    bindings: [{ scopeKind: "task", scopeKey: "alerts", boundPath: "/repo-wt/feat", branch: "feat", worktreeGitDir: "/repo/.git/worktrees/feat", stale: false }],
  }
  const fields = details(tree).assignments
  expect(fields.map(field => [field.label, field.value])).toEqual([
    ["Task binding", "alerts"], ["Worktree set", "billing"], ["Plan claim", "rollout · preparing"], ["Checkout", "Linked worktree"],
  ])
  const preview = details(tree, true)
  expect(preview.status).toBe("Unverified")
  expect(preview.assignments.map(field => field.label)).toEqual(["Checkout"])
  expect(preview.comparison.map(field => field.label)).toEqual(["Compare with"])
})

test("Git status preserves staged/unstaged combinations and never presents a conflict as a deletion", () => {
  expect(["??", " M", "R ", "AM", "UU", "AA", "DD", " D"].map(changeLabel))
    .toEqual(["Untracked", "Modified", "Staged renamed", "Staged added + modified", "Conflict", "Conflict", "Conflict", "Deleted"])
  expect(commitAge(1000, 91000)).toBe("1 min ago")
  expect(commitAge(1000, 0)).toBe("future date")
})
