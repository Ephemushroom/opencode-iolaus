import { basename } from "node:path"
import type { HomeRepoSelectableRow } from "./homerepo-view"
import type { WorktreeIconKind } from "./worktree-icon"

export type WorktreeSymbol = WorktreeIconKind
export type DetailField = { label: string; value: string; icon?: WorktreeSymbol }

export const worktreeLegend: readonly DetailField[] = [
  { icon: "repo", label: "Repository", value: "The count is the number of entries matching the current filter in this repository." },
  { icon: "home", label: "@root", value: "Main worktree. Its checked-out branch may differ from production." },
  { icon: "branch", label: "Linked", value: "An additional checkout of the same repository, with its own working files." },
  { icon: "file-diff", label: "Local changes", value: "Uncommitted file entries, including staged, unstaged and non-ignored untracked files. A rename or a file changed in both areas counts once." },
  { icon: "warn", label: "Warnings", value: "Local changes, root off production, detached HEAD, locked, missing, prunable, outside the container or stale binding. Not an error count." },
  { icon: "error", label: "Stale binding", value: "The recorded target no longer matches a live checkout. Unbinding removes metadata only." },
  { icon: "commit", label: "HEAD", value: "Current commit. Compare with the locally known origin/<production branch>, not a live remote or deployment." },
  { icon: "ahead", label: "Ahead", value: "Commits unique to HEAD. Both directions can be positive." },
  { icon: "behind", label: "Behind", value: "Commits unique to the production reference. Zero counts are omitted; an unavailable comparison is unknown." },
  { icon: "merge", label: "HEAD included", value: "Production history contains HEAD. This does not confirm a PR merge, deployment or absence of local changes." },
  { icon: "link", label: "Task binding", value: "A named task associated with this checkout, not a completed task. Bindings may also refer to a plan or session." },
  { icon: "layers", label: "Worktree set", value: "Checkouts grouped for one task across repositories. Removing a binding does not remove membership." },
  { icon: "clipboard", label: "Plan claim", value: "A preparing or active plan reserves this checkout. Not a persistent binding or a Git lock." },
  { label: "Bound", value: "Entries with bindings (including stale ones), plan claims or active set membership. Each row counts once and may also have warnings." },
  { icon: "layers-ready", label: "Worktrunk", value: "Ready means Worktrunk is available, enabled and .worktreeinclude exists. It does not confirm that files were copied." },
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
