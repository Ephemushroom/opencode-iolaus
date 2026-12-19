import { basename } from "node:path"
import type { HomeRepoSelectableRow } from "./homerepo-view"
import type { WorktreeIconKind } from "./worktree-icon"

export type WorktreeSymbol = WorktreeIconKind
export type DetailField = { label: string; value: string; icon?: WorktreeSymbol }

export const worktreeLegend: readonly DetailField[] = [
  { icon: "repo", label: "Repository", value: "The number next to the repo shows how many rows match the current filter." },
  { icon: "home", label: "@root", value: "This is the repo's main folder. It stays @root even on another branch." },
  { icon: "branch", label: "Linked", value: "An extra checkout with its own files. It can be on a branch or detached." },
  { icon: "file-diff", label: "Local changes", value: "For example, 2 means 2 uncommitted files, not lines. Each file counts once." },
  { icon: "warn", label: "Warnings", value: "Flags rows to check, such as uncommitted files, detached HEAD, or a stale binding." },
  { icon: "error", label: "Stale binding", value: "Saved binding no longer matches its checkout or branch. Unbinding removes the record only." },
  { icon: "commit", label: "HEAD", value: "This checkout's current commit, compared against a local ref like origin/main without fetching." },
  { icon: "ahead", label: "Ahead", value: "For example, ↑3 means 3 commits here are not in local origin/main yet." },
  { icon: "behind", label: "Behind", value: "Against local origin/main, ↓18 means 18 commits there are not here yet. Blank is 0, ? is unknown." },
  { icon: "merge", label: "HEAD included", value: "Your local ref, such as origin/main, already includes HEAD. This cannot confirm a merged PR." },
  { icon: "link", label: "Task binding", value: "Marks a checkout bound to a task like alerts, a plan, or a session. It tracks ownership only." },
  { icon: "layers", label: "Worktree set", value: "Worktrees grouped across repos for one task. Unbinding does not remove a worktree from the set." },
  { icon: "clipboard", label: "Plan claim", value: "A preparing or active plan has reserved this worktree. This is separate from a Git lock." },
  { label: "Bound", value: "Filters to rows with a binding, plan claim, or active worktree set." },
  { icon: "layers-ready", label: "Worktrunk", value: "Ready means Worktrunk is set up for new worktrees, not that files were copied." },
]

const codes: Record<string, string> = { M: "Modified", T: "Type change", A: "Added", D: "Deleted", R: "Renamed", C: "Copied", U: "Unmerged" }

export function changeLabel(status: string) {
  if (status === "??") return "Untracked"
  if (status.includes("U") || status === "AA" || status === "DD") return "Conflict"
  const [index, tree] = status
  if (index === " ") return codes[tree] ?? status
  const staged = `Staged ${(codes[index] ?? index).toLowerCase()}`
  return tree === " " ? staged : `${staged} + ${(codes[tree] ?? tree).toLowerCase()}`
}

export function commitAge(time: number, now: number): string {
  const seconds = (now - time) / 1000
  if (seconds < 0) return "future date"
  if (seconds < 60) return "just now"
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} hr ago`
  return `${Math.floor(seconds / 86400)}d ago`
}

export function worktreeDetail(row: HomeRepoSelectableRow, preview: boolean) {
  const { repo } = row
  const repository = repo.alias ? `@${repo.alias}` : basename(repo.mainRoot)
  const comparison: DetailField[] = []
  const assignments: DetailField[] = []
  const scope = { plan: "Plan binding", session: "Session", task: "Task binding" }
  if (row.kind === "stale") {
    assignments.push({ label: scope[row.binding.scopeKind], value: row.binding.scopeKey, icon: "link" })
    return { repository, status: "Stale binding", comparison, assignments }
  }
  const wt = row.worktree
  const root = wt.role === "main"
  const count = wt.dirtyCount ?? (root ? repo.mainDirtyCount : undefined)
  const status = preview ? "Unverified" : wt.missing ? "Missing" : count === undefined ? "Changes unknown"
    : count ? `${count} local change${count === 1 ? "" : "s"}` : "No local changes"
  if (repo.prodBranch) comparison.push({ label: "Compare with", value: `origin/${repo.prodBranch}` })
  if (!preview) {
    if (wt.mergedInProd === undefined || !repo.prodBranch) comparison.push({ label: "Commits", value: "Unknown" })
    else if (!wt.ahead && !wt.behind) comparison.push({ label: "Commits", value: "Same commit" })
    else {
      comparison.push({ label: "Commits", value: `↑${wt.ahead ?? 0} ahead  ↓${wt.behind ?? 0} behind` })
      comparison.push(wt.mergedInProd ? { label: "History", value: "HEAD included", icon: "merge" } : { label: "History", value: "HEAD not included" })
    }
    const health = repo.baseline
    if (health) {
      comparison.push({ label: "Baseline", value: [health.freshness, health.remoteOid?.slice(0, 10)].filter(Boolean).join(" · ") })
      if (health.verifiedAt) comparison.push({ label: "Verified", value: new Date(health.verifiedAt).toISOString().replace("T", " ").slice(0, 19) + " UTC" })
      if (health.error) comparison.push({ label: health.rewritten ? "Rewritten" : "Fetch failed", value: health.error, icon: "warn" })
      if (health.localSync) comparison.push({ label: "Local sync", value: health.localSync })
      if (health.integrationSync) comparison.push({ label: "Integration", value: `${repo.integrationBranch} · ${health.integrationSync}` })
    }
    if (wt.createdFrom) comparison.push({ label: "Created from", value: `${wt.createdFrom.ref.replace(/^refs\/remotes\//, "")} @ ${wt.createdFrom.oid.slice(0, 10)}` })
    for (const binding of wt.bindings) assignments.push({
      label: scope[binding.scopeKind], value: `${binding.scopeKey}${binding.stale ? " (stale)" : ""}`, icon: "link",
    })
    if (wt.worktreeSet) assignments.push({ label: "Worktree set", value: wt.worktreeSet, icon: "layers" })
    for (const claim of wt.claims) assignments.push({ label: "Plan claim", value: `${claim.plan} · ${claim.status}`, icon: "clipboard" })
    if (!assignments.length) assignments.push({ label: "Assignments", value: "None" })
    if (repo.worktrunkReady) assignments.push({ label: "Worktrunk", value: "Ready", icon: "layers-ready" })
    if (repo.colocatedJj) assignments.push({ label: "VCS", value: "jj (colocated)" })
  }
  assignments.push({ label: "Checkout", value: root ? "Main worktree" : "Linked worktree" })
  if (wt.detached) assignments.push({ label: "Branch", value: "Detached HEAD" })
  if (root && repo.mainOffProd) assignments.push({ label: "@root", value: "Not on production branch", icon: "warn" })
  if (!root && wt.outsideContainer) assignments.push({ label: "Location", value: "Outside container", icon: "warn" })
  if (wt.locked) assignments.push({ label: "Locked", value: wt.locked === true ? "Yes" : wt.locked, icon: "warn" })
  if (wt.prunable) assignments.push({ label: "Prunable", value: wt.prunable === true ? "Yes" : wt.prunable, icon: "error" })
  return { repository, status, comparison, assignments }
}
