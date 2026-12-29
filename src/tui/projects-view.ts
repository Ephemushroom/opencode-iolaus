import type { ProjectItem, ProjectTarget, ProjectView } from "../projects/schema"
import { formatDisplayPath } from "./view"

export type ProjectFilter = "all" | "open" | "closed"
export type ProjectMembershipKind = "joined" | "inferred" | "focus"
export type ProjectBadgeTone = "success" | "info" | "warning" | "error" | "muted" | "reference"

export interface ProjectBadge {
  readonly kind: ProjectMembershipKind | "closed"
  readonly label: string
  readonly tone: ProjectBadgeTone
}

export interface ProjectCounts {
  readonly all: number
  readonly open: number
  readonly closed: number
}

export interface ProjectSidebarRef {
  readonly id: string
  readonly title: string
}

export interface ProjectSidebarSummary {
  readonly total: number
  readonly open: number
  readonly joined?: ProjectSidebarRef
  readonly inferred?: ProjectSidebarRef
  readonly focus?: ProjectSidebarRef
}

export interface ProjectActionAvailability {
  readonly writable: boolean
  readonly nonHome: boolean
  readonly canCreate: boolean
  readonly canJoin: boolean
  readonly joinLabel: "join" | "switch"
  readonly canLeave: boolean
  readonly canFocus: boolean
  readonly canUnfocus: boolean
  readonly canClose: boolean
  readonly canReopen: boolean
  readonly reason?: string
}

export const PROJECT_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const PROJECT_ID_MAX = 56
export const PROJECT_TITLE_MAX = 160

const ESC_OSC = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g
const ESC_CSI = /\u001b\[[0-?]*[ -/]*[@-~]/g
const CONTROLS_INLINE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g
const CONTROLS_NOTE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/

/** Strip terminal escapes, control bytes, and bidi overrides; collapse whitespace for single-line UI slots. */
export function sanitizeProjectText(value: string, maxLength?: number): string {
  const cleaned = value
    .replace(ESC_OSC, "")
    .replace(ESC_CSI, "")
    .replace(CONTROLS_INLINE, "")
    .replace(/\s+/g, " ")
    .trim()
  if (maxLength !== undefined && cleaned.length > maxLength) {
    return `${cleaned.slice(0, Math.max(0, maxLength - 1))}…`
  }
  return cleaned
}

/** Strip terminal escapes, control bytes, and bidi overrides while preserving Markdown line breaks. */
export function sanitizeProjectContext(value: string, maxLines = 80): { readonly lines: string[]; readonly truncated: number } {
  const normalized = value
    .replace(ESC_OSC, "")
    .replace(ESC_CSI, "")
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n")
    .replace(CONTROLS_INLINE, "")
    .replace(/\t/g, "  ")
    .trimEnd()
  if (!normalized.trim()) return { lines: [], truncated: 0 }
  const all = normalized.split("\n")
  if (all.length <= maxLines) return { lines: all, truncated: 0 }
  return { lines: all.slice(0, maxLines), truncated: all.length - maxLines }
}

export function validateNewProjectID(raw: string): { readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: string } {
  const value = raw.trim()
  if (!value) return { ok: false, error: "Project ID is required." }
  if (value.length > PROJECT_ID_MAX) return { ok: false, error: `Project ID must be at most ${PROJECT_ID_MAX} characters.` }
  if (!PROJECT_ID_PATTERN.test(value)) {
    return { ok: false, error: "Use lowercase letters, digits, and single hyphens (e.g. billing-api)." }
  }
  return { ok: true, value }
}

export function validateNewProjectTitle(
  raw: string,
  fallbackID: string,
): { readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: string } {
  const value = raw.trim() || fallbackID
  if (value.length > PROJECT_TITLE_MAX) {
    return { ok: false, error: `Project title must be at most ${PROJECT_TITLE_MAX} characters.` }
  }
  if (CONTROLS_NOTE.test(value) || /[\r\n]|<%/.test(value)) {
    return { ok: false, error: "Title cannot contain control characters, newlines, or <%." }
  }
  return { ok: true, value }
}

export function nextProjectFilter(filter: ProjectFilter): ProjectFilter {
  if (filter === "all") return "open"
  if (filter === "open") return "closed"
  return "all"
}

export function projectCounts(view: ProjectView | undefined): ProjectCounts {
  if (!view) return { all: 0, open: 0, closed: 0 }
  let closed = 0
  for (const item of view.items) if (item.closed) closed += 1
  return { all: view.items.length, open: view.items.length - closed, closed }
}

function membershipRank(item: ProjectItem, view: ProjectView | undefined): number {
  if (item.closed) return 4
  if (view?.joined === item.id) return 0
  if (view?.inferred === item.id) return 1
  if (view?.focus === item.id) return 2
  return 3
}

export function orderProjects(view: ProjectView | undefined, filter: ProjectFilter = "all"): ProjectItem[] {
  if (!view) return []
  return view.items
    .filter((item) => {
      if (filter === "open") return !item.closed
      if (filter === "closed") return item.closed
      return true
    })
    .slice()
    .sort((left, right) => membershipRank(left, view) - membershipRank(right, view) || left.id.localeCompare(right.id))
}

export function projectSelection(
  items: readonly ProjectItem[],
  view: ProjectView | undefined,
  selectedID: string | undefined,
): string | undefined {
  if (selectedID && items.some((item) => item.id === selectedID)) return selectedID
  if (view?.joined && items.some((item) => item.id === view.joined)) return view.joined
  if (view?.inferred && items.some((item) => item.id === view.inferred)) return view.inferred
  if (view?.focus && items.some((item) => item.id === view.focus)) return view.focus
  return items[0]?.id
}

export function projectBadges(item: ProjectItem, view: ProjectView | undefined): ProjectBadge[] {
  const badges: ProjectBadge[] = []
  if (view?.joined === item.id) badges.push({ kind: "joined", label: "Joined", tone: "success" })
  if (view?.inferred === item.id) badges.push({ kind: "inferred", label: "Inferred", tone: "info" })
  if (view?.focus === item.id) badges.push({ kind: "focus", label: "Focus", tone: "reference" })
  if (item.closed) badges.push({ kind: "closed", label: "Closed", tone: "muted" })
  return badges
}

export function sidebarProjectSummary(view: ProjectView | undefined): ProjectSidebarSummary | undefined {
  if (!view || view.items.length === 0) return undefined
  const open = view.items.filter((item) => !item.closed).length
  const pick = (id: string | undefined): ProjectSidebarRef | undefined => {
    if (!id) return undefined
    const item = view.items.find((entry) => entry.id === id && !entry.closed)
    if (!item) return undefined
    return { id: item.id, title: sanitizeProjectText(item.title, 48) || item.id }
  }
  const joined = pick(view.joined)
  const inferred = pick(view.inferred)
  const focus = pick(view.focus)
  return {
    total: view.items.length,
    open,
    ...(joined ? { joined } : {}),
    ...(inferred ? { inferred } : {}),
    ...(focus ? { focus } : {}),
  }
}

export function verificationDisplay(
  verification: ProjectItem["verification"],
  detailed: boolean,
): { readonly glyph: string; readonly label: string; readonly tone: "success" | "warning" | "muted" } {
  if (!detailed) return { glyph: "·", label: "not loaded", tone: "muted" }
  if (verification === "recorded") return { glyph: "✓", label: "recorded", tone: "success" }
  if (verification === "outdated") return { glyph: "!", label: "outdated", tone: "warning" }
  return { glyph: "?", label: "unverified", tone: "muted" }
}

export function formatProjectTarget(target: ProjectTarget, detailed: boolean): {
  readonly reference: string
  readonly branch: string
  readonly directory: string
  readonly head?: string
  readonly statusText: string
  readonly statusTone: "success" | "warning" | "error" | "muted"
} {
  const reference = sanitizeProjectText(target.reference, 32)
  const branch = sanitizeProjectText(target.branch, 48)
  const directory = sanitizeProjectText(formatDisplayPath(target.directory), 120)
  if (target.stale) return { reference, branch, directory, statusText: "stale", statusTone: "error" }
  if (!detailed) return { reference, branch, directory, statusText: "cached", statusTone: "muted" }
  const flags: string[] = []
  if ((target.dirty ?? 0) > 0) flags.push(`${target.dirty} dirty`)
  if (target.busy) flags.push("busy")
  if (flags.length > 0) {
    return {
      reference,
      branch,
      directory,
      ...(target.head ? { head: target.head.slice(0, 7) } : {}),
      statusText: flags.join(" · "),
      statusTone: "warning",
    }
  }
  if (target.head && target.dirty === 0) {
    return { reference, branch, directory, head: target.head.slice(0, 7), statusText: "clean", statusTone: "success" }
  }
  return { reference, branch, directory, statusText: "unknown", statusTone: "muted" }
}

export function projectActionAvailability(
  view: ProjectView | undefined,
  item: ProjectItem | undefined,
  busy?: string,
): ProjectActionAvailability {
  const writable = Boolean(view?.writable)
  const nonHome = Boolean(view?.linked ?? view?.inferred)
  const active = writable && !busy
  const canCreate = active && !nonHome
  const canJoin = active && Boolean(item && !item.closed && view?.joined !== item.id && (!nonHome || item.id === (view?.linked ?? view?.inferred)))
  const canLeave = active && Boolean(view?.joined || view?.inferred)
  const canFocus = active && !nonHome && Boolean(item && !item.closed && view?.focus !== item.id)
  const canUnfocus = active && !nonHome && Boolean(view?.focus)
  const canClose = active && !nonHome && Boolean(item && !item.closed)
  const canReopen = active && !nonHome && Boolean(item && item.closed)
  const reason = view && !writable
    ? "Read-only session"
    : nonHome
      ? "Manage from owning Home"
      : undefined
  return {
    writable,
    nonHome,
    canCreate,
    canJoin,
    joinLabel: view?.joined ? "switch" : "join",
    canLeave,
    canFocus,
    canUnfocus,
    canClose,
    canReopen,
    ...(reason ? { reason } : {}),
  }
}

export function projectShortRevision(revision: string): string {
  return revision.length > 12 ? revision.slice(0, 12) : revision
}
