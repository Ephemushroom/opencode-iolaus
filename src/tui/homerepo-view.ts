import { basename } from "node:path"
import type { HomeRepoBindingView, HomeRepoRepoView, HomeRepoView, HomeRepoWorktreeView } from "../dag/rpc"
import { formatDisplayPath } from "./view"

export type HomeRepoFilter = "all" | "warnings" | "bound"

export interface HomeRepoWorktreeRow {
  readonly kind: "worktree"
  readonly id: string
  readonly repo: HomeRepoRepoView
  readonly worktree: HomeRepoWorktreeView
  readonly warning: boolean
  readonly bound: boolean
}

export interface HomeRepoStaleRow {
  readonly kind: "stale"
  readonly id: string
  readonly repo: HomeRepoRepoView
  readonly binding: HomeRepoBindingView
  readonly warning: true
  readonly bound: true
}

export type HomeRepoSelectableRow = HomeRepoWorktreeRow | HomeRepoStaleRow

export interface HomeRepoSection {
  readonly commonDir: string
  readonly repo: HomeRepoRepoView
  readonly label: string
  readonly statusText: string
  readonly statusTone: "muted" | "warning" | "error"
  readonly hasWarning: boolean
  readonly rows: readonly HomeRepoSelectableRow[]
}

export interface HomeRepoCounts {
  readonly all: number
  readonly warnings: number
  readonly bound: number
}

export function nextHomeRepoFilter(filter: HomeRepoFilter): HomeRepoFilter {
  return filter === "all" ? "warnings" : filter === "warnings" ? "bound" : "all"
}

export function bindingScopeLabel(binding: Pick<HomeRepoBindingView, "scopeKind" | "scopeKey">): string {
  if (binding.scopeKind === "session") return "session"
  return `${binding.scopeKind}:${binding.scopeKey}`
}

export function hasWorktreeWarning(
  wt: HomeRepoWorktreeView,
  repo?: Pick<HomeRepoRepoView, "mainOffProd" | "mainDirtyCount" | "baseline">,
): boolean {
  if (wt.role === "main" && (repo?.mainOffProd || (repo?.mainDirtyCount ?? 0) > 0)) return true
  if (wt.role === "main" && baselineWarning(repo?.baseline)) return true
  return Boolean(
    (wt.dirtyCount ?? 0) > 0
    || wt.detached
    || wt.prunable
    || wt.locked
    || wt.missing
    || (wt.role === "linked" && wt.outsideContainer),
  )
}

function baselineWarning(health: HomeRepoRepoView["baseline"]) {
  if (health?.error) return health.rewritten ? "History rewritten" : "Baseline fetch failed"
  if (health?.localSync === "diverged") return "Production diverged"
  if (health?.integrationSync === "diverged") return "Integration diverged"
  if (health?.integrationSync?.includes("rewritten")) return "Integration rewritten"
}

export function hasRepoWarning(repo: HomeRepoRepoView): boolean {
  if (repo.error || repo.mainOffProd || (repo.mainDirtyCount ?? 0) > 0 || repo.staleBindings.length > 0) return true
  return repo.worktrees.some((wt) => hasWorktreeWarning(wt, repo))
}

export function isWorktreeBound(wt: HomeRepoWorktreeView): boolean {
  return wt.bindings.length > 0 || wt.claims.length > 0 || Boolean(wt.worktreeSet)
}

export function repoHeader(repo: HomeRepoRepoView, rootVisible = repo.worktrees.some(wt => wt.role === "main")): {
  readonly label: string
  readonly statusText: string
  readonly statusTone: "muted" | "warning" | "error"
} {
  const name = repo.alias ? `@${repo.alias}` : basename(repo.mainRoot)
  const label = name
  if (repo.error) {
    const compact = repo.error.replace(/\s+/g, " ").trim()
    return { label, statusText: `✗ ${compact}`, statusTone: "error" }
  }
  const warnings: string[] = []
  const warning = baselineWarning(repo.baseline)
  if (warning) warnings.push(warning)
  if (!rootVisible && repo.mainOffProd) warnings.push(`@root on ${repo.mainBranch ?? "detached"}`)
  if (!rootVisible && (repo.mainDirtyCount ?? 0) > 0) warnings.push(`@root changes ${repo.mainDirtyCount}`)
  if (warnings.length > 0) {
    return { label, statusText: `⚠ ${warnings.join(" · ")}`, statusTone: "warning" }
  }
  return { label, statusText: "", statusTone: "muted" }
}

export function buildRepoRows(repo: HomeRepoRepoView): HomeRepoSelectableRow[] {
  const worktrees: HomeRepoWorktreeRow[] = repo.worktrees.map((worktree) => ({
    kind: "worktree",
    id: `wt:${repo.commonDir}:${worktree.path}`,
    repo,
    worktree,
    warning: hasWorktreeWarning(worktree, repo),
    bound: isWorktreeBound(worktree),
  }))
  const stale: HomeRepoStaleRow[] = repo.staleBindings.map((binding) => ({
    kind: "stale",
    id: `stale:${repo.commonDir}:${binding.scopeKind}:${binding.scopeKey}`,
    repo,
    binding,
    warning: true,
    bound: true,
  }))
  return [...worktrees, ...stale]
}

export function matchesHomeRepoFilter(row: HomeRepoSelectableRow, filter: HomeRepoFilter): boolean {
  if (filter === "warnings") return row.warning
  if (filter === "bound") return row.bound
  return true
}

export function homeRepoCounts(view: HomeRepoView | undefined): HomeRepoCounts {
  if (!view) return { all: 0, warnings: 0, bound: 0 }
  let all = 0, warnings = 0, bound = 0
  for (const repo of view.repositories) {
    for (const row of buildRepoRows(repo)) {
      all += 1
      if (row.warning) warnings += 1
      if (row.bound) bound += 1
    }
  }
  return { all, warnings, bound }
}

export function homeRepoSections(view: HomeRepoView | undefined, filter: HomeRepoFilter = "all"): HomeRepoSection[] {
  if (!view) return []
  const sections: HomeRepoSection[] = []
  for (const repo of view.repositories) {
    const rows = buildRepoRows(repo).filter((row) => matchesHomeRepoFilter(row, filter))
    if (rows.length === 0 && !(repo.error && filter !== "bound")) continue
    const header = repoHeader(repo, rows.some(row => row.kind === "worktree" && row.worktree.role === "main"))
    sections.push({
      commonDir: repo.commonDir,
      repo,
      label: header.label,
      statusText: header.statusText,
      statusTone: header.statusTone,
      hasWarning: hasRepoWarning(repo),
      rows,
    })
  }
  return sections
}

export function homeRepoSelectableRows(sections: readonly HomeRepoSection[]): HomeRepoSelectableRow[] {
  return sections.flatMap((section) => section.rows)
}

export function homeRepoSelection(
  rows: readonly Pick<HomeRepoSelectableRow, "id">[] | undefined,
  selectedID: string | undefined,
): string | undefined {
  return !rows || rows.some((row) => row.id === selectedID) ? selectedID : rows[0]?.id
}

export function rowIcon(row: HomeRepoSelectableRow) {
  if (row.kind === "stale" || row.worktree.missing || row.worktree.prunable) return "error"
  if (row.warning) return "warn"
  return row.worktree.role === "main" ? "home" : "branch"
}

export function rowPrimaryLabel(row: HomeRepoSelectableRow): string {
  if (row.kind === "stale") return row.binding.branch || bindingScopeLabel(row.binding)
  if (row.worktree.branch) return row.worktree.branch
  const short = row.worktree.headOid?.slice(0, 7)
  if (row.worktree.detached) return short ? `(detached ${short})` : "(detached)"
  return short ? `(${short})` : "(no branch)"
}

export function rowSecondaryLine(row: HomeRepoSelectableRow): { readonly path: string; readonly detail?: string } {
  if (row.kind === "stale") {
    return { path: formatDisplayPath(row.binding.boundPath), detail: "stale binding" }
  }
  const path = formatDisplayPath(row.worktree.path)
  if (typeof row.worktree.locked === "string" && row.worktree.locked.trim()) {
    return { path, detail: `locked: ${row.worktree.locked.trim()}` }
  }
  if (typeof row.worktree.prunable === "string" && row.worktree.prunable.trim()) {
    return { path, detail: `prunable: ${row.worktree.prunable.trim()}` }
  }
  return { path }
}

export function rowUnbindableBindings(row: HomeRepoSelectableRow | undefined): readonly HomeRepoBindingView[] {
  if (!row) return []
  return row.kind === "stale" ? [row.binding] : row.worktree.bindings
}

export interface WorktreeBadge {
  readonly kind: "link" | "layers" | "clipboard" | "file-diff" | "merge" | "error"
  readonly text: string
}

/** Status is an upper bound. Ahead and behind stay anchored even when the list needs less space. */
export function worktreeColumns(width: number) {
  const prefix = width >= 48 ? 6 : width >= 38 ? 5 : 4
  const digits = width >= 54 ? 4 : 3
  const drift = width >= 31 ? digits + (width >= 48 ? 3 : 2) : 0
  const gap = drift && width < 48 ? 1 : 0
  const status = Math.max(0, Math.min(width >= 61 ? 13 : width >= 48 ? 11 : 8, width - prefix - 2 * drift - gap - 12))
  return { prefix, digits, drift, gap, status }
}

export function worktreeBadgeWidth(badge: WorktreeBadge, measure: (text: string) => number) {
  // The pixel pill and its padded text fallback must fit the same slot.
  return badge.kind === "file-diff" && badge.text !== "?" ? measure(` ± ${badge.text} `) : measure(badge.text) + 2
}

export function compactBadges(row: HomeRepoSelectableRow): WorktreeBadge[] {
  if (row.kind === "stale") return [{ kind: "link", text: "stale" }]
  const wt = row.worktree
  const badges: WorktreeBadge[] = []
  const changes = wt.dirtyCount ?? (wt.role === "main" ? row.repo.mainDirtyCount : undefined)
  if (wt.bindings.some(binding => binding.stale)) badges.push({ kind: "error", text: "stale" })
  if (changes !== 0) badges.push({ kind: "file-diff", text: String(changes ?? "?") })
  const active = wt.bindings.filter(binding => !binding.stale).length
  if (active) badges.push({ kind: "link", text: active > 1 ? String(active) : "" })
  if (wt.worktreeSet) badges.push({ kind: "layers", text: "" })
  if (wt.claims.length) badges.push({ kind: "clipboard", text: wt.claims.length > 1 ? String(wt.claims.length) : "" })
  if (wt.role === "linked" && wt.mergedInProd && !wt.ahead) badges.push({ kind: "merge", text: "" })
  return badges
}

function displayOrder(badges: WorktreeBadge[]) {
  const assignment = (tag: WorktreeBadge) => Number(["link", "layers", "clipboard"].includes(tag.kind))
  return badges.sort((a, b) => assignment(b) - assignment(a))
}

export function fitWorktreeBadges(
  tags: readonly WorktreeBadge[],
  maxWidth: number,
  measure: (text: string) => number,
  spacing = 1,
) {
  const visible = [...tags]
  const used = () => visible.reduce((sum, tag) => sum + worktreeBadgeWidth(tag, measure), Math.max(0, visible.length - 1) * spacing)
  const reserve = () => visible.length < tags.length ? spacing + measure(`+${tags.length - visible.length}`) : 0
  while (visible.length && used() + reserve() > maxWidth) {
    // Keep the change count when even a compact overflow marker would displace it.
    if (visible.length === 1 && visible[0].kind === "file-diff" && used() <= maxWidth) break
    visible.pop()
  }
  const hidden = tags.length - visible.length
  const showHidden = hidden > 0 && used() + (visible.length ? spacing : 0) + measure(`+${hidden}`) <= maxWidth
  return { visible: displayOrder(visible), hidden, showHidden }
}

type BadgeFit = ReturnType<typeof fitWorktreeBadges>
export type WorktreeStatus = BadgeFit & { readonly pixelWidth: number; readonly spacing: number }

/** Measure once per filtered list, not per scroll position or selection. */
export function worktreeStatusLayout(
  rows: readonly HomeRepoSelectableRow[],
  limit: number,
  measure: (text: string) => number,
  pixelColumns?: (badges: readonly WorktreeBadge[]) => number,
) {
  const items = new Map<HomeRepoSelectableRow, WorktreeStatus>()
  let widest = 0
  for (const row of rows) {
    const badges = compactBadges(row)
    const renderable = badges.length && badges.every(badge => !badge.text || /^(?:\d+|\?)$/.test(badge.text))
    const pixelWidth = renderable && pixelColumns ? pixelColumns(badges) : 0
    if (pixelWidth && pixelWidth <= limit) {
      items.set(row, { visible: displayOrder(badges), hidden: 0, showHidden: false, pixelWidth, spacing: 0 })
      widest = Math.max(widest, pixelWidth)
      continue
    }
    // Text icons already include a trailing cell. Only a label can run into the next mark.
    const spacing = badges.some(b => b.kind !== "file-diff" && b.text) && limit > 8 ? 1 : 0
    const fit = fitWorktreeBadges(badges, limit, measure, spacing)
    const used = fit.visible.reduce((sum, badge) => sum + worktreeBadgeWidth(badge, measure), 0)
    const gaps = Math.max(0, fit.visible.length + Number(fit.showHidden) - 1)
    widest = Math.max(widest, used + gaps * spacing + (fit.showHidden ? measure(`+${fit.hidden}`) : 0))
    items.set(row, { ...fit, pixelWidth: 0, spacing })
  }
  return { width: widest ? Math.min(limit, widest + 1) : 0, items }
}

export function driftText(wt: HomeRepoWorktreeView, direction: "ahead" | "behind", digits: number) {
  const count = wt[direction]
  // The RPC omits zero counts but always supplies inclusion for a known comparison.
  if (count === undefined && wt.mergedInProd === undefined) return "?"
  if (!count) return ""
  return String(count).length <= digits ? String(count) : `${"9".repeat(digits - 1)}+`
}
