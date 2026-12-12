import { basename } from "node:path"
import type { HomeRepoBindingView, HomeRepoRepoView, HomeRepoView, HomeRepoWorktreeView } from "../dag/rpc"
import { formatDisplayPath } from "./view"

export type HomeRepoFilter = "all" | "warnings" | "bound"

export type HomeRepoTagTone = "muted" | "warning" | "error" | "info" | "reference" | "set" | "task" | "drift"

export interface HomeRepoTag {
  readonly label: string
  readonly tone: HomeRepoTagTone
}

export interface HomeRepoWorktreeRow {
  readonly kind: "worktree"
  readonly id: string
  readonly repo: HomeRepoRepoView
  readonly worktree: HomeRepoWorktreeView
  readonly warning: boolean
  readonly bound: boolean
  readonly tags: readonly HomeRepoTag[]
}

export interface HomeRepoStaleRow {
  readonly kind: "stale"
  readonly id: string
  readonly repo: HomeRepoRepoView
  readonly binding: HomeRepoBindingView
  readonly warning: true
  readonly bound: true
  readonly tags: readonly HomeRepoTag[]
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
  repo?: Pick<HomeRepoRepoView, "mainOffProd" | "mainDirtyCount">,
): boolean {
  if (wt.role === "main" && (repo?.mainOffProd || (repo?.mainDirtyCount ?? 0) > 0)) return true
  return Boolean(
    (wt.dirtyCount ?? 0) > 0
    || wt.detached
    || wt.prunable
    || wt.locked
    || wt.missing
    || (wt.role === "linked" && wt.outsideContainer),
  )
}

export function hasRepoWarning(repo: HomeRepoRepoView): boolean {
  if (repo.error || repo.mainOffProd || (repo.mainDirtyCount ?? 0) > 0 || repo.staleBindings.length > 0) return true
  return repo.worktrees.some((wt) => hasWorktreeWarning(wt, repo))
}

export function isWorktreeBound(wt: HomeRepoWorktreeView): boolean {
  return wt.bindings.length > 0 || wt.claims.length > 0 || Boolean(wt.worktreeSet)
}

function bindingTag(binding: HomeRepoBindingView): HomeRepoTag {
  return binding.scopeKind === "task" ? { label: `✓ ${binding.scopeKey}`, tone: "task" }
    : { label: bindingScopeLabel(binding), tone: "reference" }
}

/** Fit in urgency order; visible assignments move before health in the rendered row. */
export function worktreeTags(
  wt: HomeRepoWorktreeView,
  repo?: Pick<HomeRepoRepoView, "mainDirtyCount">,
): HomeRepoTag[] {
  const tags: HomeRepoTag[] = []
  if (wt.missing) tags.push({ label: "missing", tone: "error" })
  if (wt.prunable) tags.push({ label: "prunable", tone: "error" })
  for (const binding of wt.bindings) if (binding.stale) tags.push({ label: "stale", tone: "error" })
  const dirty = wt.dirtyCount ?? (wt.role === "main" ? repo?.mainDirtyCount : undefined)
  if (dirty) tags.push({ label: `dirty ${dirty}`, tone: "warning" })
  if (wt.detached) tags.push({ label: "detached", tone: "warning" })
  if (wt.locked) tags.push({ label: "locked", tone: "warning" })
  if (wt.role === "linked" && wt.outsideContainer) tags.push({ label: "outside", tone: "warning" })
  if (wt.worktreeSet) tags.push({ label: `▦ ${wt.worktreeSet}`, tone: "set" })
  for (const binding of wt.bindings) {
    if (binding.stale || (binding.scopeKind === "task" && binding.scopeKey === wt.worktreeSet)) continue
    tags.push(bindingTag(binding))
  }
  for (const claim of wt.claims) {
    tags.push({ label: `claim:${claim.plan}`, tone: "info" })
  }
  if (wt.role === "linked" && wt.mergedInProd) tags.push({ label: "merged", tone: "muted" })
  const drift = `${(wt.ahead ?? 0) > 0 ? `↑${wt.ahead}` : ""}${(wt.behind ?? 0) > 0 ? `↓${wt.behind}` : ""}`
  if (drift) tags.push({ label: drift, tone: "drift" })
  return tags
}

export function staleBindingTags(binding: HomeRepoBindingView): HomeRepoTag[] {
  return [
    { label: "stale", tone: "error" },
    bindingTag(binding),
  ]
}

export function repoHeader(repo: HomeRepoRepoView, rootVisible = repo.worktrees.some(wt => wt.role === "main")): {
  readonly label: string
  readonly statusText: string
  readonly statusTone: "muted" | "warning" | "error"
} {
  const name = repo.alias ? `@${repo.alias}` : basename(repo.mainRoot)
  const label = [repo.prodBranch ? `${name} · ⎇ ${repo.prodBranch}` : name,
    ...(repo.colocatedJj ? ["jj"] : []), ...(repo.worktrunkReady ? ["wt"] : [])].join(" · ")
  if (repo.error) {
    const compact = repo.error.replace(/\s+/g, " ").trim()
    return { label, statusText: `✗ ${compact}`, statusTone: "error" }
  }
  const warnings: string[] = []
  if (!rootVisible && repo.mainOffProd) warnings.push(`ROOT on ${repo.mainBranch ?? "detached"}`)
  if (!rootVisible && (repo.mainDirtyCount ?? 0) > 0) warnings.push(`ROOT dirty ${repo.mainDirtyCount}`)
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
    tags: worktreeTags(worktree, repo),
  }))
  const stale: HomeRepoStaleRow[] = repo.staleBindings.map((binding) => ({
    kind: "stale",
    id: `stale:${repo.commonDir}:${binding.scopeKind}:${binding.scopeKey}`,
    repo,
    binding,
    warning: true,
    bound: true,
    tags: staleBindingTags(binding),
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

export function rowStatusDisplay(
  row: HomeRepoSelectableRow,
): { readonly glyph: string; readonly tone: "worktree" | "root" | "warning" | "error" } {
  if (row.kind === "stale") return { glyph: "×", tone: "error" }
  if (row.worktree.role === "main") return { glyph: "◆ ROOT", tone: "root" }
  if (row.worktree.missing || row.worktree.prunable) return { glyph: "×", tone: "error" }
  if (row.warning) return { glyph: "⚠", tone: "warning" }
  return { glyph: "⎇", tone: "worktree" }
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

function clipTagLabel(text: string, maxCells: number, measure: (value: string) => number): string {
  if (measure(text) <= maxCells) return text
  if (maxCells <= 1) return "…"
  let out = ""
  for (const ch of text) {
    if (measure(`${out}${ch}…`) > maxCells) break
    out += ch
  }
  return `${out}…`
}

export interface FittedWorktreeTags {
  readonly visible: readonly (HomeRepoTag & { readonly width: number })[]
  readonly hidden: number
  readonly showHidden: boolean
}

export function fitWorktreeTags(
  tags: readonly HomeRepoTag[],
  maxWidth: number,
  measure: (text: string) => number,
): FittedWorktreeTags {
  if (tags.length === 0 || maxWidth <= 0) return { visible: [], hidden: tags.length, showHidden: false }
  const visible: (HomeRepoTag & { readonly width: number })[] = []
  let used = 0
  for (let index = 0; index < tags.length; index++) {
    const tag = tags[index]
    const tagWidth = measure(tag.label) + (tag.tone === "drift" ? 0 : 2)
    const gap = visible.length > 0 ? 1 : 0
    const remainingAfter = tags.length - index - 1
    const overflowReserve = remainingAfter > 0 ? 1 + measure(`+${remainingAfter}`) : 0
    if (used + gap + tagWidth + overflowReserve <= maxWidth) {
      visible.push({ ...tag, width: tagWidth })
      used += gap + tagWidth
      continue
    }
    if (visible.length === 0 && tag.tone !== "drift" && !tag.label.startsWith("dirty ")) {
      const clippedBudget = maxWidth - overflowReserve - 2
      if (clippedBudget >= 4) {
        const clipped = clipTagLabel(tag.label, clippedBudget, measure)
        visible.push({ ...tag, label: clipped, width: measure(clipped) + 2 })
      }
    }
    break
  }
  const hidden = tags.length - visible.length
  const showHidden = hidden > 0 && (visible.length > 0 || measure(`+${hidden}`) <= maxWidth)
  const assignment = (tag: HomeRepoTag) => Number(tag.tone === "set" || tag.tone === "task")
  visible.sort((a, b) => assignment(b) - assignment(a))
  return { visible, hidden, showHidden }
}
