import { RGBA, type TerminalCapabilities } from "@opentui/core"
import { homedir } from "node:os"
import { sep } from "node:path"
import type { DagView, HostPrompt } from "../dag/rpc"
import { resolveModelFamily } from "./model-icons"
import { inlinePartsText, type InlineMarkdownPart } from "./inline-markdown.ts"

export type DagViewRun = DagView["runs"][number]
export type DagViewNode = DagViewRun["nodes"][number]
export type DagQuestionSummary = NonNullable<DagViewNode["question"]>
export type ThemeMode = "light" | "dark"

export function nodeWorktreeBaseLabel(node: Pick<DagViewNode, "worktree" | "createdFromRef" | "createdFromOid">): string | undefined {
  if (!node.worktree) return undefined
  const ref = node.createdFromRef, oid = node.createdFromOid
  if (!oid) return ref || undefined
  if (!ref || (/^[a-f0-9]{4,64}$/i.test(ref) && oid.toLowerCase().startsWith(ref.toLowerCase()))) return oid.slice(0, 7)
  return `${ref} @ ${oid.slice(0, 7)}`
}

export function nodeWorktreeHydrationSummary(node: DagViewNode): { text: string; tone: "success" | "warning" | "muted" } | undefined {
  const hydration = node.worktreeHydration
  if (!hydration) return undefined
  const parts: string[] = []
  if (hydration.files) parts.push(`${hydration.files} ${hydration.files === 1 ? "file" : "files"}${hydration.reflinked ? ` (${hydration.reflinked} reflinked)` : ""}`)
  if (hydration.hooks) parts.push(`hooks ${hydration.hooks}`)
  if (hydration.status !== "ok") {
    if (hydration.error) parts.push(hydration.error)
    return { text: `worktrunk · ${hydration.status}${parts.length ? ` (${parts.join("; ")})` : ""}`, tone: "warning" }
  }
  if (!parts.length) return undefined
  return { text: `worktrunk · ${parts.join(" · ")}`, tone: "success" }
}

export function runLabel(run: DagViewRun): string {
  if (!run.observed) return `Flow · ${run.name}`
  const batch = run.observedBatch
  if (!batch) return "Calls · historical aggregate"
  return `Calls · ${batch.kind} ${batch.id.slice(-8)}`
}

export function runObservedSuffix(run: DagViewRun, width: number): string {
  return width >= 100 && run.observed && run.observedBatch && !runDisplayTitle(run).includes(run.observedBatch.id.slice(-8))
    ? ` · ${run.observedBatch.id.slice(-8)}` : ""
}

export function runHeaderTitle(run: DagViewRun, width = 0): { kind: "calls" | "flow"; parts: InlineMarkdownPart[]; suffix: string } {
  return { kind: run.observed ? "calls" : "flow", parts: runDisplayTitleParts(run), suffix: runObservedSuffix(run, width) }
}

export function runDialogHeaderLayout(width: number, titleWidth: number, metadataWidth: number, worktreeWidth = 0) {
  const singleRow = titleWidth + 2 + metadataWidth + (worktreeWidth && width >= 72 ? 11 : 0) <= width
  const remaining = width - metadataWidth - (singleRow ? titleWidth + 5 : 2)
  const capsuleWidth = worktreeWidth && width >= 72 && remaining >= 8 ? Math.min(worktreeWidth, remaining) : 0
  const resolvedTitleWidth = singleRow ? titleWidth : width
  const resolvedMetadataWidth = Math.min(width, metadataWidth)
  return { singleRow, capsuleWidth, titleWidth: resolvedTitleWidth, metadataWidth: resolvedMetadataWidth }
}

export function runComposerLayout(width: number, titleWidth: number, progressWidth: number, activityWidth: number, clockWidth: number, worktreeWidth = 0, kindWidth = 8) {
  const available = Math.max(0, width - clockWidth - 2 - 2 - kindWidth - 1 - progressWidth - (clockWidth ? 1 : 0))
  const title = Math.min(titleWidth, width < 60 ? available : Math.max(Math.min(titleWidth, 24), Math.floor(available * 0.65)), available)
  const activity = width < 60 ? 0 : Math.min(activityWidth, Math.max(0, available - title - 1))
  const remaining = available - title - (activity ? activity + 1 : 0) - 3
  const capsuleWidth = worktreeWidth && width >= 88 && remaining >= 10 ? Math.min(worktreeWidth, remaining) : 0
  return { titleWidth: title, activityWidth: activity, capsuleWidth }
}

/** The semantic tokens consumed from the host's resolved theme. */
export interface DagTheme {
  readonly markdown?: {
    readonly code?: RGBA
    readonly strong?: RGBA
    readonly emphasis?: RGBA
    readonly link?: RGBA
    readonly linkText?: RGBA
  }
  readonly text: {
    readonly base: RGBA
    readonly muted: RGBA
    readonly faint?: RGBA
    readonly action: { readonly primary: { readonly base: RGBA } }
    readonly feedback: {
      readonly success: { readonly base: RGBA }
      readonly warning: { readonly base: RGBA }
      readonly error: { readonly base: RGBA }
      readonly info?: { readonly base: RGBA }
    }
  }
  readonly background?: {
    readonly base: RGBA
    readonly raised?: { readonly base: RGBA; readonly high?: RGBA }
    readonly feedback?: {
      readonly success?: { readonly base: RGBA }
      readonly warning?: { readonly base: RGBA }
      readonly error?: { readonly base: RGBA }
      readonly info?: { readonly base: RGBA }
    }
  }
  readonly border?: { readonly base: RGBA }
  readonly increase?: (color: RGBA, amount?: number) => RGBA
  readonly decrease?: (color: RGBA, amount?: number) => RGBA
}

const WHITE_RGB: readonly [number, number, number] = [255, 255, 255]
const DARK_FALLBACK_RGB: readonly [number, number, number] = [18, 18, 18]
const BLACK_RGBA = RGBA.fromInts(0, 0, 0, 255)
const WHITE_RGBA = RGBA.fromInts(255, 255, 255, 255)

function linearizeChannel(byte: number): number {
  const c = Math.max(0, Math.min(255, byte)) / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

function compositeRgb(fg: RGBA, backdrop: readonly [number, number, number]): readonly [number, number, number] {
  const [r, g, b, a] = fg.toInts()
  if (a >= 255) return [r, g, b]
  const alpha = a / 255
  return [
    Math.round(r * alpha + backdrop[0] * (1 - alpha)),
    Math.round(g * alpha + backdrop[1] * (1 - alpha)),
    Math.round(b * alpha + backdrop[2] * (1 - alpha)),
  ]
}

function resolveBackdrop(theme: DagTheme, mode?: ThemeMode): RGBA | undefined {
  const fallback = mode === "light" ? WHITE_RGB : mode === "dark" ? DARK_FALLBACK_RGB : undefined
  const bg = theme.background?.base
  if (bg) {
    const [, , , a] = bg.toInts()
    if (a >= 255) return bg
    if (a > 0 && fallback) {
      const [r, g, b] = compositeRgb(bg, fallback)
      return RGBA.fromInts(r, g, b, 255)
    }
  }
  if (!fallback) return undefined
  return RGBA.fromInts(fallback[0], fallback[1], fallback[2], 255)
}

/** WCAG 2.x relative luminance for an RGBA color (composited over an optional opaque backdrop). */
export function relativeLuminance(color: RGBA, backdrop?: RGBA): number {
  const [r, g, b] = backdrop ? compositeRgb(color, backdrop.toInts().slice(0, 3) as [number, number, number]) : color.toInts()
  return 0.2126 * linearizeChannel(r) + 0.7152 * linearizeChannel(g) + 0.0722 * linearizeChannel(b)
}

/** WCAG 2.x contrast ratio between a foreground color and an opaque background color. */
export function contrastRatio(fg: RGBA, bg: RGBA): number {
  const lFg = relativeLuminance(fg, bg)
  const lBg = relativeLuminance(bg)
  return (Math.max(lFg, lBg) + 0.05) / (Math.min(lFg, lBg) + 0.05)
}

function mixOpaque(base: readonly [number, number, number], target: RGBA, t: number): RGBA {
  const [tr, tg, tb] = target.toInts()
  return RGBA.fromInts(
    Math.round(base[0] + (tr - base[0]) * t),
    Math.round(base[1] + (tg - base[1]) * t),
    Math.round(base[2] + (tb - base[2]) * t),
    255,
  )
}

/**
 * Calibrate a semantic color to reach `minContrast` against the theme's resolved surface background without mutating
 * the input `RGBA`. Steps along the theme's hue scale in both directions first (handling both light-to-dark and
 * dark-to-light scales), then falls back to smooth hue-preserving mixing toward black/white in 1/32 increments.
 */
export function calibrateColor(base: RGBA, theme: DagTheme, mode?: ThemeMode, minContrast = 4.5): RGBA {
  const bg = resolveBackdrop(theme, mode)
  if (!bg) return base
  if (contrastRatio(base, bg) >= minContrast) return base

  const seen = new Set<string>([base.toInts().join(",")])
  for (let d = 1; d <= 8; d++) {
    const candidates: RGBA[] = []
    for (const next of [theme.decrease?.(base, d), theme.increase?.(base, d)]) {
      if (!next) continue
      const key = next.toInts().join(",")
      if (seen.has(key)) continue
      seen.add(key)
      candidates.push(next)
    }
    const passing = candidates
      .map((color) => ({ color, ratio: contrastRatio(color, bg) }))
      .filter((item) => item.ratio >= minContrast)
      .sort((a, b) => b.ratio - a.ratio)
    if (passing[0]) return passing[0].color
  }

  const bgInts = bg.toInts()
  const opaque = compositeRgb(base, [bgInts[0], bgInts[1], bgInts[2]])
  for (let k = 1; k <= 32; k++) {
    const t = k / 32
    const dark = mixOpaque(opaque, BLACK_RGBA, t)
    const light = mixOpaque(opaque, WHITE_RGBA, t)
    const darkRatio = contrastRatio(dark, bg)
    const lightRatio = contrastRatio(light, bg)
    const darkOk = darkRatio >= minContrast
    const lightOk = lightRatio >= minContrast
    if (darkOk && lightOk) return darkRatio >= lightRatio ? dark : light
    if (darkOk) return dark
    if (lightOk) return light
  }
  return contrastRatio(BLACK_RGBA, bg) >= contrastRatio(WHITE_RGBA, bg) ? BLACK_RGBA : WHITE_RGBA
}

const paletteCache = new WeakMap<DagTheme, Map<string, DagTheme>>()

export function detailMetaBackdrop(theme: DagTheme, mode: ThemeMode): RGBA {
  const raised = theme.background?.raised?.base ?? RGBA.fromHex(mode === "light" ? "#efeff0" : "#232329")
  const resolved = resolveBackdrop({ ...theme, background: { base: raised } }, mode)!
  const surface = resolveBackdrop(theme, mode)!
  if (contrastRatio(resolved, surface) >= 1.05) return resolved
  const [red, green, blue] = surface.toInts()
  return mixOpaque([red, green, blue], mode === "light" ? BLACK_RGBA : WHITE_RGBA, 0.08)
}

export function detailChipColors(theme: DagTheme, mode: ThemeMode, tone: "neutral" | "primary" | "success" | "error" | "info" | "warning" | "tab" | "close" | "collapseHover") {
  const raised = detailMetaBackdrop(theme, mode)
  const semantic = tone === "success" || tone === "error" || tone === "info" || tone === "warning"
  const background = tone === "tab" ? theme.text.action.primary.base
    : tone === "close" ? raised
    : semantic ? theme.background?.feedback?.[tone]?.base ?? raised
    : theme.background?.raised?.high ?? raised
  const surface = { ...theme, background: { base: background } }
  let bg = resolveBackdrop(surface, mode)!
  const foreground = tone === "tab" ? resolveBackdrop(theme, mode)!
    : tone === "close" ? theme.text.muted
    : tone === "neutral" || tone === "collapseHover" ? theme.text.base
    : semantic ? theme.text.feedback[tone]?.base ?? theme.text.action.primary.base
    : theme.text.action.primary.base
  const backdrop = resolveBackdrop(theme, mode)!
  if (tone !== "tab" && tone !== "close" && contrastRatio(bg, backdrop) < 1.05) {
    const [red, green, blue] = backdrop.toInts()
    bg = semantic ? mixOpaque([red, green, blue], foreground, 0.12) : raised
  }
  if (tone === "collapseHover") {
    const [red, green, blue] = raised.toInts()
    const target = mode === "light" ? BLACK_RGBA : WHITE_RGBA
    if (contrastRatio(bg, raised) < 1.05 || contrastRatio(bg, backdrop) < 1.05) {
      bg = mixOpaque([red, green, blue], target, 0.1)
    }
  }
  return { bg, fg: calibrateColor(foreground, { ...surface, background: { base: bg } }, mode) }
}

function rgbaKey(color: RGBA | undefined): string {
  return color ? color.toInts().join(",") : ""
}

const ROUNDED_TERMINALS = /(?:wezterm|ghostty|kitty|iterm|alacritty|warp|rio|tabby|hyper|vscode)/i

export function supportsRoundedCapsules(
  capabilities?: Pick<TerminalCapabilities, "terminal" | "multiplexer"> | null,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  if (capabilities?.multiplexer === "tmux" || capabilities?.multiplexer === "screen" || env.TMUX || env.STY) return false
  return ROUNDED_TERMINALS.test(capabilities?.terminal?.name ?? "") || ROUNDED_TERMINALS.test(env.TERM_PROGRAM ?? "") ||
    Boolean(env.WEZTERM_EXECUTABLE || env.KITTY_WINDOW_ID || env.GHOSTTY_RESOURCES_DIR)
}

export type CapsuleTone = "worktree" | "reference" | "neutral" | "flow" | "calls" | "success" | "warning" | "error" | "info"

function calibrateCapsuleFill(base: RGBA, surface: RGBA, mode: ThemeMode, minContrast: number): RGBA {
  const [red, green, blue] = surface.toInts()
  const opaque = compositeRgb(base, [red, green, blue])
  const target = mode === "light" ? BLACK_RGBA : WHITE_RGBA
  const luminance = relativeLuminance(surface)
  for (let step = 0; step <= 32; step++) {
    const fill = mixOpaque(opaque, target, step / 32)
    const directional = mode === "light" ? relativeLuminance(fill) < luminance : relativeLuminance(fill) > luminance
    if (directional && contrastRatio(fill, surface) >= minContrast) return fill
  }
  return target
}

export function reviewSuccessColors(theme: DagTheme, mode: ThemeMode) {
  const light = mode === "light"
  const bg = calibrateCapsuleFill(RGBA.fromHex(light ? "#d7e9de" : "#253f34"), resolveBackdrop(theme, mode)!, mode, 1.08)
  const fg = calibrateColor(RGBA.fromHex(light ? "#226140" : "#a0dfb7"), { text: theme.text, background: { base: bg } }, mode)
  return { bg, fg }
}

export function capsuleColors(theme: DagTheme, mode: ThemeMode, tone: CapsuleTone) {
  const light = mode === "light"
  const tint = {
    flow: ["#e9e6f3", "#282436", "#504273", "#beb0dc", "#655392", "#a995d8"],
    calls: ["#e8ecea", "#1e2928", "#455852", "#9fc2b9", "#386b5c", "#6eb5a2"],
    success: ["#d7e9de", "#253f34", "#226140", "#a0dfb7"],
    warning: ["#f6ebd8", "#2e2618"], error: ["#f7e2e2", "#321c1d"], info: ["#e1eef6", "#182733"],
  }
  if (tone === "flow" || tone === "calls" || tone === "success" || tone === "warning" || tone === "error" || tone === "info") {
    const colors = tint[tone]
    const surface = { text: theme.text, background: { base: resolveBackdrop(theme, mode)! } }
    const bg = calibrateCapsuleFill(RGBA.fromHex(colors[light ? 0 : 1]), surface.background.base, mode, 1.08)
    const filled = { ...surface, background: { base: bg } }
    const kind = tone === "flow" || tone === "calls"
    const fg = kind || tone === "success" ? RGBA.fromHex(colors[light ? 2 : 3]) : theme.text.feedback[tone]?.base ?? theme.text.action.primary.base
    return { bg, fg: calibrateColor(fg, filled, mode), ...(kind ? { iconFg: calibrateColor(RGBA.fromHex(colors[light ? 4 : 5]), filled, mode) } : {}) }
  }
  const bg = RGBA.fromHex(tone === "worktree" ? light ? "#ecece8" : "#24242c"
    : tone === "reference" ? light ? "#efebf5" : "#272430"
    : light ? "#d5d5d5" : "#3a3a3a")
  const fg = RGBA.fromHex(tone === "worktree" ? light ? "#52535a" : "#a8abb6"
    : tone === "reference" ? light ? "#5e4e7e" : "#b1a4cc" : light ? "#525252" : "#b6b6b6")
  const surface = { text: theme.text, background: { base: resolveBackdrop(theme, mode)! } }
  const contrast = tone === "neutral" ? 1.10 : 1.08
  const background = calibrateCapsuleFill(bg, surface.background.base, mode, contrast)
  const filled = { ...surface, background: { base: background } }
  return {
    bg: background,
    fg: calibrateColor(fg, filled, mode),
    ...(tone === "worktree" ? { iconFg: calibrateColor(RGBA.fromHex(light ? "#3b6b9b" : "#7ba6ce"), filled, mode) } : {}),
  }
}

export function worktreeIdentityColors(theme: DagTheme, mode: ThemeMode, tone: "root" | "set" | "task") {
  const [fill, ink] = {
    root: mode === "light" ? ["#e2dcf7", "#574486"] : ["#38304f", "#c9b9ee"],
    set: mode === "light" ? ["#d9efe6", "#14604d"] : ["#173c35", "#93e5ca"],
    task: mode === "light" ? ["#dfecfa", "#245884"] : ["#203853", "#a7ceff"],
  }[tone]
  const bg = calibrateCapsuleFill(RGBA.fromHex(fill), resolveBackdrop(theme, mode)!, mode, 1.08)
  return { bg, fg: calibrateColor(RGBA.fromHex(ink), { text: theme.text, background: { base: bg } }, mode) }
}

export function worktreeTeal(theme: DagTheme, mode: ThemeMode) {
  return calibrateColor(RGBA.fromHex(mode === "light" ? "#126f60" : "#7cd8bf"), theme, mode)
}

export function worktreeColors(theme: DagTheme, mode: ThemeMode, tone: "selection" | "changes" | "hover") {
  const light = mode === "light"
  const surface = resolveBackdrop(theme, mode)!
  const fill = tone === "changes" ? (light ? "#ffedc6" : "#4b361c")
    : tone === "hover" ? (light ? "#d9e8fb" : "#2c4868") : (light ? "#e8f0fb" : "#253953")
  const ink = tone === "changes" ? (light ? "#905506" : "#ffce81") : (light ? "#295ba7" : "#a8caff")
  const bg = calibrateCapsuleFill(RGBA.fromHex(fill), surface, mode, tone === "selection" ? 1.05 : 1.08)
  return { bg, fg: calibrateColor(RGBA.fromHex(ink), { text: theme.text, background: { base: bg } }, mode) }
}

/** Return a palette whose semantic feedback/action colors meet WCAG AA contrast (4.5:1), memoized per palette/surface. */
export function calibratedTheme<T extends DagTheme>(theme: T, mode?: ThemeMode): T {
  const bg = resolveBackdrop(theme, mode)
  if (!bg) return theme
  const key = [
    mode ?? "",
    rgbaKey(bg),
    rgbaKey(theme.text.feedback.success.base),
    rgbaKey(theme.text.feedback.warning.base),
    rgbaKey(theme.text.feedback.error.base),
    rgbaKey(theme.text.feedback.info?.base),
    rgbaKey(theme.text.action.primary.base),
  ].join("|")
  let byKey = paletteCache.get(theme)
  if (!byKey) {
    byKey = new Map()
    paletteCache.set(theme, byKey)
  }
  const hit = byKey.get(key)
  if (hit) return hit as T

  const success = calibrateColor(theme.text.feedback.success.base, theme, mode, 4.5)
  const warning = calibrateColor(theme.text.feedback.warning.base, theme, mode, 4.5)
  const error = calibrateColor(theme.text.feedback.error.base, theme, mode, 4.5)
  const info = theme.text.feedback.info ? calibrateColor(theme.text.feedback.info.base, theme, mode, 4.5) : undefined
  const primary = calibrateColor(theme.text.action.primary.base, theme, mode, 4.5)

  const unchanged =
    success === theme.text.feedback.success.base &&
    warning === theme.text.feedback.warning.base &&
    error === theme.text.feedback.error.base &&
    info === theme.text.feedback.info?.base &&
    primary === theme.text.action.primary.base

  const calibrated: T = unchanged
    ? theme
    : {
        ...theme,
        text: {
          ...theme.text,
          action: {
            ...theme.text.action,
            primary: { ...theme.text.action.primary, base: primary },
          },
          feedback: {
            ...theme.text.feedback,
            success: { ...theme.text.feedback.success, base: success },
            warning: { ...theme.text.feedback.warning, base: warning },
            error: { ...theme.text.feedback.error, base: error },
            ...(info ? { info: { ...theme.text.feedback.info, base: info } } : {}),
          },
        },
      }
  byKey.set(key, calibrated)
  return calibrated
}

export function hasPendingQuestion(node: DagViewNode): boolean {
  return node.question?.phase === "awaiting_answer"
}

export function hasHostPrompts(node: DagViewNode): boolean {
  return (node.hostPrompts?.length ?? 0) > 0
}

export function isActionableNode(node: DagViewNode): boolean {
  return node.status === "waiting_approval" || node.status === "waiting_input" || hasPendingQuestion(node) || hasHostPrompts(node)
}

export function pendingQuestionCount(run: DagViewRun): number {
  return run.nodes.filter((node) => node.status === "waiting_input" || hasPendingQuestion(node)).length
}

export function pendingGateCount(run: DagViewRun): number {
  return run.nodes.filter((node) => node.status === "waiting_approval").length
}

export function hostPromptCount(run: DagViewRun): number {
  return run.nodes.reduce((sum, node) => sum + (node.hostPrompts?.length ?? 0), 0)
}

export function hasActionableRun(run: DagViewRun): boolean {
  return run.status === "paused" || run.nodes.some(isActionableNode)
}

export function statusGlyph(status: string): string {
  switch (status) {
    case "completed": case "reused": return "✓"
    case "running": case "starting": return "▶"
    case "waiting_input": return "?"
    case "waiting_approval": return "⏸"
    case "paused": return "⏸"
    case "skipped": return "↷"
    case "failed": case "blocked": case "rejected": return "✗"
    case "cancelled": return "×"
    case "interrupted": case "needs_retry": return "!"
    default: return "·"
  }
}

export function statusColor(status: string, theme: DagTheme, mode?: ThemeMode): RGBA {
  const palette = calibratedTheme(theme, mode)
  switch (status) {
    case "completed": case "reused": return palette.text.feedback.success.base
    case "running": case "starting": case "ready": case "interrupted": case "needs_retry": return palette.text.feedback.warning.base
    case "waiting_input": return palette.text.feedback.info?.base ?? palette.text.action.primary.base
    case "waiting_approval": case "paused": return palette.text.action.primary.base
    case "failed": case "blocked": case "rejected": case "cancelled": return palette.text.feedback.error.base
    case "skipped": case "pending": return palette.text.muted
    default: return palette.text.base
  }
}

const CALM_CARD_STATUSES = new Set(["completed", "reused", "skipped", "pending", "ready"])
const ATTENTION_CARD_STATUSES = new Set([
  "running",
  "starting",
  "waiting_approval",
  "waiting_input",
  "failed",
  "blocked",
  "interrupted",
  "needs_retry",
  "rejected",
])

export type ReviewTone = "error" | "warning" | "success" | "muted"

export interface NodeReviewDisplay {
  readonly label: string
  readonly detailLabel: string
  readonly fallbacks: readonly string[]
  readonly badge: string
  readonly glyph: string
  readonly tone: ReviewTone
  readonly attention: boolean
}

export function toneColor(tone: ReviewTone, theme: DagTheme, mode?: ThemeMode): RGBA {
  const palette = calibratedTheme(theme, mode)
  switch (tone) {
    case "error": return palette.text.feedback.error.base
    case "warning": return palette.text.feedback.warning.base
    case "success": return palette.text.feedback.success.base
    case "muted": return palette.text.muted
  }
}

/** Semantic display info for a review node based on `node.review` and `node.status`. */
export function describeNodeReview(node: Pick<DagViewNode, "status" | "review">, frame = 0): NodeReviewDisplay | undefined {
  const review = node.review
  if (!review) return undefined
  const round = review.round
  const shortRound = round !== undefined ? ` #${round}` : ""
  const detailRound = round !== undefined ? ` · round ${round}` : ""
  const badgeRound = round !== undefined ? `r${round} ` : ""
  if (node.status === "completed") {
    if (review.verdict === "fail") {
      return {
        label: `Review failed${shortRound}`,
        detailLabel: `Review failed${detailRound}`,
        fallbacks: ["Review failed"],
        badge: `${badgeRound}fail`,
        glyph: "✗",
        tone: "error",
        attention: true,
      }
    }
    if (review.verdict === "pass") {
      return {
        label: `Review passed${shortRound}`,
        detailLabel: `Review passed${detailRound}`,
        fallbacks: ["Review passed"],
        badge: `${badgeRound}pass`,
        glyph: "✓",
        tone: "success",
        attention: false,
      }
    }
    return {
      label: `Review: no verdict${shortRound}`,
      detailLabel: `Review: no verdict${detailRound}`,
      fallbacks: ["Review: no verdict", ...(round !== undefined ? [`No verdict #${round}`] : []), "No verdict"],
      badge: `${badgeRound}no verdict`,
      glyph: "!",
      tone: "warning",
      attention: true,
    }
  }
  if (node.status === "running" || node.status === "starting") {
    return {
      label: `Reviewing${shortRound}`,
      detailLabel: `Reviewing${detailRound}`,
      fallbacks: ["Reviewing"],
      badge: `${badgeRound}reviewing`,
      glyph: liveGlyph(node.status, frame),
      tone: "warning",
      attention: true,
    }
  }
  if (node.status === "pending" || node.status === "ready") {
    return {
      label: `Awaiting review${shortRound}`,
      detailLabel: `Awaiting review${detailRound}`,
      fallbacks: ["Awaiting review"],
      badge: `${badgeRound}awaiting`,
      glyph: "·",
      tone: "muted",
      attention: false,
    }
  }
  return undefined
}

export function nodeDisplayStatus(node: Pick<DagViewNode, "status" | "question">): string {
  return node.question?.phase === "awaiting_answer" && node.status === "running" ? "waiting_input" : node.status
}

export function nodeStatusLabel(node: Pick<DagViewNode, "status" | "review" | "question" | "settling">): string {
  if (node.settling?.length && nodeDisplayStatus(node) === "running") return "Settling"
  return describeNodeReview(node)?.label ?? statusLabel(nodeDisplayStatus(node))
}

export function nodeStatusFallbacks(node: Pick<DagViewNode, "status" | "review">): readonly string[] {
  return describeNodeReview(node)?.fallbacks ?? []
}

export function nodeDetailStatusLabel(node: Pick<DagViewNode, "status" | "review" | "question" | "settling">, limit?: number): string {
  if (node.settling?.length && nodeDisplayStatus(node) === "running") return `Settling · ${node.settling.join(", ")}`
  const round = node.review?.round
  const label = describeNodeReview(node)?.detailLabel ?? (statusLabel(nodeDisplayStatus(node)) + (round === undefined ? "" : ` · round ${round}`))
  return round !== undefined && limit !== undefined ? `${label} of ${limit}` : label
}

export function nodeStatusColor(node: Pick<DagViewNode, "status" | "review" | "question">, theme: DagTheme, mode?: ThemeMode): RGBA {
  if (node.question?.phase === "awaiting_answer" && node.status === "running") {
    return statusColor("waiting_input", theme, mode)
  }
  const review = describeNodeReview(node)
  if (review) return toneColor(review.tone, theme, mode)
  return statusColor(node.status, theme, mode)
}

export function nodeLiveGlyph(node: Pick<DagViewNode, "status" | "review" | "question">, frame: number): string {
  if (node.question?.phase === "awaiting_answer" && node.status === "running") {
    return statusGlyph("waiting_input")
  }
  const review = describeNodeReview(node, frame)
  if (review) return review.glyph
  return liveGlyph(node.status, frame)
}

export function nodeLabelColor(node: Pick<DagViewNode, "status" | "review">, theme: DagTheme, mode?: ThemeMode): RGBA {
  const review = describeNodeReview(node)
  if (review?.tone === "error") return calibratedTheme(theme, mode).text.feedback.error.base
  return labelColor(node.status, theme, mode)
}

/**
 * Calm card border hierarchy: selected cards take the primary action accent; completed/reused/skipped/pending cards
 * stay neutral gray (`border.base`) so active, waiting, failed, or flagged review cards stand out.
 */
export function cardBorderColor(node: DagViewNode, chosen: boolean, theme: DagTheme, mode?: ThemeMode): RGBA {
  const palette = calibratedTheme(theme, mode)
  if (chosen) return palette.text.action.primary.base
  if (hasHostPrompts(node)) {
    return node.status === "failed" || node.status === "blocked" || node.status === "rejected"
      ? statusColor(node.status, palette, mode)
      : palette.text.feedback.warning.base
  }
  if (hasPendingQuestion(node)) return statusColor("waiting_input", palette, mode)
  const review = describeNodeReview(node)
  if (review) {
    return review.attention
      ? toneColor(review.tone, palette, mode)
      : palette.border?.base ?? palette.text.muted
  }
  if (ATTENTION_CARD_STATUSES.has(node.status)) return statusColor(node.status, palette, mode)
  if (CALM_CARD_STATUSES.has(node.status)) return palette.border?.base ?? palette.text.muted
  return palette.border?.base ?? statusColor(node.status, palette, mode)
}

/** Running and paused runs still need attention; everything else is history. */
export function isActiveRun(run: DagViewRun): boolean {
  return run.status === "running" || run.status === "paused"
}

export function observedRunTitle(run: DagViewRun): string {
  return inlinePartsText(runDisplayTitleParts({ ...run, observed: true }))
}

export function runDisplayTitleParts(run: DagViewRun): InlineMarkdownPart[] {
  if (!run.observed) return [{ text: run.name, markdown: true }]
  const title = run.nodes.find((node) => node.title?.trim())?.title?.replace(/\s+/g, " ").trim().replace(/^#\d+\s+/, "")
  if (title) return [{ text: title, markdown: true }, { text: run.nodes.length > 1 ? ` (+${run.nodes.length - 1})` : "" }]
  return [{ text: run.observedBatch ? `${run.observedBatch.kind} ${run.observedBatch.id.slice(-8)}` : "historical aggregate" }]
}

export function runDisplayTitle(run: DagViewRun): string {
  return run.observed ? observedRunTitle(run) : run.name
}

export function runProgressDisplay(run: DagViewRun): { tone: CapsuleTone; icon?: string; text: string } {
  const text = `${settledCount(run)}/${run.nodes.length}`
  if (["failed", "rejected", "cancelled"].includes(run.status) || (run.status === "completed" && runReviewSummary(run)?.tone === "error")) return { tone: "error", icon: "✗", text }
  if (isActiveRun(run)) {
    if (pendingQuestionCount(run)) return { tone: "info", icon: "?", text }
    if (pendingGateCount(run) || run.status === "paused") return { tone: "info", icon: "⏸", text }
    if (hostPromptCount(run)) return { tone: "warning", icon: "⏸", text }
    return { tone: "warning", icon: "▶", text }
  }
  return { tone: "neutral", text }
}

export function runListAgents(run: DagViewRun): { agent: string; model: string }[] {
  const seen = new Set<string>()
  return run.nodes.flatMap((node) => {
    if (node.kind === "gate") return []
    const agent = node.agent.trim() || "unassigned"
    const key = JSON.stringify([agent, resolveModelFamily(node.model) ?? ""])
    if (seen.has(key)) return []
    seen.add(key)
    return [{ agent, model: node.model }]
  })
}

export function runListCounts(runs: readonly DagViewRun[]) {
  const calls = runs.filter((run) => run.observed).length
  return { all: runs.length, flows: runs.length - calls, calls }
}

export function runListGroups(runs: readonly DagViewRun[]) {
  const active = runs.filter(isActiveRun), recent = runs.filter((run) => !isActiveRun(run))
  return active.length && recent.length
    ? [{ label: `ACTIVE · ${active.length}`, runs: active }, { label: `RECENT · ${recent.length}`, runs: recent }]
    : [{ label: "", runs: [...runs] }]
}

export function runListClock(run: DagViewRun, now: number, compact = false): string {
  const duration = elapsed(run.status === "paused" ? run.updatedAt : run.createdAt, isActiveRun(run) ? now : run.updatedAt) || "0s"
  return !compact && run.status === "completed" ? `done ${duration}` : duration
}

/** Active runs first (newest first), then at most `history` finished runs; `hidden` counts the rest. */
export function partitionRuns(runs: readonly DagViewRun[], history = 3): { readonly active: DagViewRun[]; readonly finished: DagViewRun[]; readonly hidden: number } {
  const active = runs.filter(isActiveRun)
  const done = runs.filter((run) => !isActiveRun(run))
  return { active, finished: done.slice(0, history), hidden: Math.max(0, done.length - history) }
}

export const SIDEBAR_MAX_VISIBLE_NODES = 4

export function sidebarRunStatus(run: DagViewRun): string {
  if (run.status === "failed" || run.status === "rejected") return "failed"
  if (pendingQuestionCount(run)) return "waiting_input"
  if (pendingGateCount(run)) return "waiting_approval"
  if (hostPromptCount(run)) return "host_prompt"
  return run.status
}

export function sidebarActiveIndicator(runs: readonly DagViewRun[]) {
  const active = runs.filter(isActiveRun)
  const priority = ["failed", "waiting_input", "waiting_approval", "host_prompt", "paused", "running"]
  const first = active.toSorted((left, right) => priority.indexOf(sidebarRunStatus(left)) - priority.indexOf(sidebarRunStatus(right)))[0]
  return first ? { ...runProgressDisplay(first), text: String(active.length) } : undefined
}

export function sidebarCollapsedSummary(runs: readonly DagViewRun[], total: number): string {
  const active = runs.filter(isActiveRun)
  const waiting = active.filter((run) => hasActionableRun(run)).length
  return waiting ? `${waiting} waiting · ${total}` : active.length ? `${active.length} running · ${total}` : total ? String(total) : "idle"
}

export function sidebarCardBorderColor(run: DagViewRun, theme: DagTheme, mode: ThemeMode): RGBA {
  const status = sidebarRunStatus(run)
  if (status === "host_prompt") return calibratedTheme(theme, mode).text.feedback.warning.base
  if (["failed", "waiting_input", "waiting_approval"].includes(status)) return statusColor(status, theme, mode)
  return theme.border?.base ?? theme.text.muted
}

export function sidebarVisibleNodes(run: DagViewRun) {
  const ordered = orderNodes(run)
  return { nodes: ordered.slice(0, SIDEBAR_MAX_VISIBLE_NODES), hidden: Math.max(0, ordered.length - SIDEBAR_MAX_VISIBLE_NODES) }
}

export function sidebarActiveClock(run: DagViewRun, now: number): string {
  return runListClock(run, now, true)
}

export function sidebarRecentModelFamilies(run: DagViewRun): string[] {
  const seen = new Set<string>()
  return run.nodes.flatMap((node) => {
    const family = node.kind === "gate" ? undefined : resolveModelFamily(node.model)
    if (!family || seen.has(family)) return []
    seen.add(family)
    return [node.model]
  }).slice(0, 3)
}

export function sidebarRecentLayout(width: number, kindWidth: number, progressWidth: number, modelCount: number, review: number, pixel = false) {
  const gap = pixel ? 0 : 1
  const reviewWidth = Math.max(0, width - kindWidth - gap - progressWidth)
  const icons = Math.min(3, modelCount, Math.floor(Math.max(0, reviewWidth - review - 1) / 2))
  return { icons, reviewWidth }
}

export function sidebarSurfaceTheme(theme: DagTheme, mode: ThemeMode, base = theme.background?.base): DagTheme {
  const surface = { ...theme, background: base ? { base } : undefined }
  return calibratedTheme({ ...surface, text: { ...theme.text,
    base: calibrateColor(theme.text.base, surface, mode),
    muted: calibrateColor(theme.text.muted, surface, mode),
    faint: calibrateColor(theme.text.faint ?? theme.text.muted, surface, mode),
    feedback: { ...theme.text.feedback, success: { ...theme.text.feedback.success,
      base: calibrateColor(theme.text.feedback.success.base, { text: theme.text, background: surface.background }, mode),
    } },
  } }, mode)
}

/** A live clock only while the run is active; a finished run shows its fixed duration. */
export function runClock(run: DagViewRun, now: number): string {
  if (run.status === "running") return `running ${elapsed(run.createdAt, now) || "0s"}`
  if (run.status === "paused") return `waiting ${elapsed(run.updatedAt, now) || "0s"}`
  const duration = elapsed(run.createdAt, run.updatedAt) || "0s"
  return `${run.status === "completed" ? "done" : run.status} in ${duration}`
}

/** What a run is doing with its live clock, for frame titles; a finished run states its outcome and fixed duration. */
export function runHeadline(run: DagViewRun, now: number): string {
  const questions = pendingQuestionCount(run)
  const gates = pendingGateCount(run)
  const prompts = hostPromptCount(run)
  if (run.status === "running") {
    const clock = elapsed(run.createdAt, now) || "0s"
    if (questions > 0) return `waiting reply · ${clock}`
    if (prompts > 0) return `waiting prompt · ${clock}`
    return `running · ${clock}`
  }
  if (run.status === "paused") {
    const clock = elapsed(run.updatedAt, now) || "0s"
    if (questions > 0 && gates > 0) return `waiting reply & approval · ${clock}`
    if (questions > 0) return `waiting reply · ${clock}`
    return `waiting approval · ${clock}`
  }
  return runClock(run, now)
}

export function runDialogClock(run: DagViewRun, now: number): string {
  if (run.status === "completed") return elapsed(run.createdAt, run.updatedAt) || "0s"
  if (run.status === "running" && !pendingQuestionCount(run) && !hostPromptCount(run)) {
    if (pendingGateCount(run)) return `waiting approval · ${elapsed(run.createdAt, now) || "0s"}`
    return elapsed(run.createdAt, now) || "0s"
  }
  return runHeadline(run, now)
}

export function runComposerClock(run: DagViewRun, now: number): string {
  return run.status === "running" ? elapsed(run.createdAt, now) || "0s" : run.status === "completed" ? runDialogClock(run, now) : runClock(run, now)
}

/** Dashed rounded frame drawn around runs that are still in flight. */
export const DASHED_BORDER = {
  topLeft: "╭", topRight: "╮", bottomLeft: "╰", bottomRight: "╯", horizontal: "╌", vertical: "╎",
  topT: "┬", bottomT: "┴", leftT: "├", rightT: "┤", cross: "┼",
} as const

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]

/** Glyph for a node; in-flight nodes animate with the frame counter. */
export function liveGlyph(status: string, frame: number): string {
  return status === "running" || status === "starting" ? SPINNER[frame % SPINNER.length] : statusGlyph(status)
}

/** What a run is doing right now, for the one-line status above the composer. */
export function runActivity(run: DagViewRun): string {
  return inlinePartsText(runActivityParts(run))
}

export function runActivityParts(run: DagViewRun): InlineMarkdownPart[] {
  const names = (nodes: DagViewNode[]): InlineMarkdownPart[] => nodes.length === 1 && nodes[0].title?.trim()
    ? [{ text: nodes[0].title.trim(), markdown: true }] : [{ text: nodes.map((node) => node.id).join(", ") }]
  const questions = run.nodes.filter((node) => node.status === "waiting_input" || hasPendingQuestion(node))
  const gates = run.nodes.filter((node) => node.status === "waiting_approval")
  if (questions.length && gates.length) {
    return [{ text: "awaiting reply: " }, ...names(questions), { text: " · awaiting approval: " }, ...names(gates)]
  }
  if (questions.length) return [{ text: "awaiting reply: " }, ...names(questions)]
  if (gates.length) return [{ text: "awaiting approval: " }, ...names(gates)]
  const prompts = run.nodes.filter(hasHostPrompts)
  if (prompts.length) {
    const total = hostPromptCount(run)
    return [{ text: `awaiting ${total} host prompt${total === 1 ? "" : "s"}: ` }, ...names(prompts)]
  }
  const live = run.nodes.filter((node) => node.status === "running" || node.status === "starting")
  if (live.length) return names(live)
  return [{ text: "queued" }]
}

export function settledCount(run: DagViewRun): number {
  return run.nodes.filter((n) => n.status === "completed" || n.status === "reused" || n.status === "skipped").length
}

/** A fixed-width bar split into its filled and empty parts, so each can take its own colour, and the `4/8` count. */
export function progressBar(done: number, total: number, width = 12): { readonly done: string; readonly rest: string; readonly count: string } {
  const filled = total === 0 ? 0 : Math.round((done / total) * width)
  return { done: "━".repeat(filled), rest: "━".repeat(width - filled), count: `${done}/${total}` }
}

/** A judge reviews and a gate waits for a person; the mark sits after the label, the state stays in the status glyph. */
export function kindMark(kind: string): string {
  return kind === "judge" ? "⚖" : kind === "gate" ? "◇" : ""
}

/** Node labels stay readable and leave the status to their glyph; only failures colour the label too. */
export function labelColor(status: string, theme: DagTheme, mode?: ThemeMode): RGBA {
  const palette = calibratedTheme(theme, mode)
  switch (status) {
    case "failed": case "blocked": case "rejected": return palette.text.feedback.error.base
    case "pending": case "ready": case "skipped": case "cancelled": return palette.text.muted
    default: return palette.text.base
  }
}

/** A border title, shortened to fit: OpenTUI draws no title longer than the box width minus 4; one column stays spare for a wide glyph. */
export function borderTitle(glyph: string, label: string, width: number, attempt = 1, fallbacks: readonly string[] = []): string {
  const limit = width - 5
  const base = [label, ...fallbacks]
  const texts = attempt > 1
    ? [...base.map((text) => `${text} · attempt ${attempt}`), ...base.map((text) => `${text} · #${attempt}`), ...base]
    : base
  const fit = texts.find((text) => text.length + 4 <= limit)
  return ` ${glyph} ${fit ?? `${label.slice(0, Math.max(0, limit - 5))}…`} `
}

/** First column of a row of `count` cards centred in `width`, or undefined when the row would have to wrap. */
export function rowStart(count: number, card: number, width: number): number | undefined {
  const span = count * card + count - 1
  return span <= width ? Math.floor((width - span) / 2) : undefined
}

// Junctions keyed by the lines that meet there: up, down, left, right.
const JUNCTION: Readonly<Record<string, string>> = {
  "1111": "┼", "1110": "┤", "1101": "├", "1100": "│", "1011": "┴", "1010": "┘", "1001": "└", "1000": "│",
  "0111": "┬", "0110": "┐", "0101": "┌", "0100": "│", "0011": "─", "0010": "─", "0001": "─",
}

/** One horizontal bar joining the lines arriving from above at `ups` to the lines leaving below at `downs`. */
function bar(ups: readonly number[], downs: readonly number[]): string {
  const all = [...ups, ...downs], lo = Math.min(...all), hi = Math.max(...all)
  let row = " ".repeat(lo)
  for (let x = lo; x <= hi; x++) row += JUNCTION[`${+ups.includes(x)}${+downs.includes(x)}${+(x > lo)}${+(x < hi)}`] ?? " "
  return row
}

function marks(columns: readonly number[], glyph: string): string {
  let row = ""
  for (const x of [...columns].sort((a, b) => a - b)) row += `${" ".repeat(Math.max(0, x - row.length))}${glyph}`
  return row
}

/**
 * Rows of box drawing from one wave of cards to the next, given the centre column of each card. The dialog lays nodes
 * out by dependency depth, so every card above flows into the row below; the selected card marks its real upstream and
 * downstream. A wave that wraps has no reliable columns (`undefined`) and meets the others at `centre`, the column of a
 * lone card.
 */
export function connector(upper: readonly number[] | undefined, lower: readonly number[] | undefined, centre: number): string[] {
  const ups = upper ?? [centre], downs = lower ?? [centre]
  const trunk = ups.length === 1 ? ups[0] : downs.length === 1 ? downs[0] : Math.round((ups[0] + ups[ups.length - 1]) / 2)
  const rows = [ups.length === 1 ? marks([trunk], "│") : bar(ups, [trunk])]
  if (downs.length > 1) rows.push(bar([trunk], downs))
  rows.push(marks(downs, "▼"))
  return rows
}

/** Depth of each node in the dependency graph, for indentation. */
export function depths(run: DagViewRun): Map<string, number> {
  const byID = new Map(run.nodes.map((n) => [n.id, n]))
  const memo = new Map<string, number>()
  const depth = (id: string, seen: Set<string>): number => {
    const cached = memo.get(id)
    if (cached !== undefined) return cached
    if (seen.has(id)) return 0
    seen.add(id)
    const node = byID.get(id)
    const value = node && node.dependsOn.length ? 1 + Math.max(...node.dependsOn.map((d) => depth(d, seen))) : 0
    memo.set(id, value)
    return value
  }
  for (const node of run.nodes) depth(node.id, new Set())
  return memo
}

/** Actionable nodes first (questions, gates, host prompts), then running, then the rest in graph order. */
export function orderNodes(run: DagViewRun): DagViewNode[] {
  if (run.observed) return [...run.nodes]
  const rank = (n: DagViewNode) => isActionableNode(n) ? 0 : n.status === "running" || n.status === "starting" ? 1 : 2
  return topologyNodes(run).sort((a, b) => rank(a) - rank(b))
}

/** Nodes grouped by dependency depth: every node in a wave can run once the waves above it settle. */
export function waves(run: DagViewRun): DagViewNode[][] {
  const levels = depths(run)
  const grouped: DagViewNode[][] = []
  for (const node of run.nodes) (grouped[levels.get(node.id) ?? 0] ??= []).push(node)
  return grouped.filter((wave) => wave !== undefined)
}

export function statusLabel(status: string): string {
  switch (status) {
    case "completed": return "Done"
    case "reused": return "Reused"
    case "running": return "Running"
    case "starting": return "Starting"
    case "ready": case "pending": return "Pending"
    case "waiting_input": return "Waiting reply"
    case "waiting_approval": return "Waiting approval"
    case "needs_retry": return "Needs retry"
    default: return status.charAt(0).toUpperCase() + status.slice(1).replaceAll("_", " ")
  }
}

export function questionPhaseLabel(phase: DagQuestionSummary["phase"], answeredBy?: "owner" | "user"): string {
  switch (phase) {
    case "awaiting_answer": return "Awaiting reply"
    case "answer_received": return answeredBy ? `Answer recorded (${answeredBy})` : "Answer recorded"
    case "resuming": return answeredBy ? `Resuming (${answeredBy})` : "Resuming"
    case "unresolved": return "Delivery unresolved"
  }
}

/** Extract selectable options from a numbered or lettered list inside an agent's question text. */
export function parseQuestionOptions(text: string): { readonly body: string; readonly options: readonly string[] } {
  const lines = text.split("\n")
  const options: string[] = []
  const bodyLines: string[] = []
  for (const line of lines) {
    const numbered = /^\s*(?:\d+[.)]|[-*]\s+[A-Za-z0-9]+[.)])\s+(.+?)\s*$/.exec(line)
    if (numbered?.[1]) {
      options.push(numbered[1])
      continue
    }
    bodyLines.push(line)
  }
  if (options.length < 2 || options.length > 10) return { body: text, options: [] }
  return { body: bodyLines.join("\n").trim() || text, options }
}

export interface SyncedFormEntry {
  readonly id: string
  readonly title: string
  readonly directory?: string
}

/**
 * Merge RPC-projected `node.hostPrompts` with host-synced forms per `promptSession`. A successful host form list
 * (`syncedForms.get(sessionID) !== undefined`) is authoritative for forms in that session; failed/missing sync leaves
 * the RPC projection intact.
 */
export function mergeNodeHostPrompts(
  node: Pick<DagViewNode, "hostPrompts" | "promptSessions">,
  syncedForms?: ReadonlyMap<string, readonly SyncedFormEntry[]>,
): readonly HostPrompt[] {
  const base = node.hostPrompts ?? []
  if (!syncedForms || syncedForms.size === 0) return base
  const result: HostPrompt[] = []
  const seen = new Set<string>()
  for (const prompt of base) {
    if (prompt.kind === "form" && syncedForms.has(prompt.sessionID)) continue
    const key = `${prompt.kind}:${prompt.sessionID}:${prompt.id}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push(prompt)
  }
  for (const ps of node.promptSessions ?? []) {
    const forms = syncedForms.get(ps.sessionID)
    if (!forms) continue
    for (const form of forms) {
      const key = `form:${ps.sessionID}:${form.id}`
      if (seen.has(key)) continue
      seen.add(key)
      result.push({
        kind: "form",
        id: form.id,
        sessionID: ps.sessionID,
        directory: form.directory ?? ps.directory,
        title: form.title,
      })
    }
  }
  return result
}

export interface FormWhenCondition {
  readonly key: string
  readonly op: "eq" | "neq"
  readonly value: string | number | boolean
}

export interface FormFieldSpec {
  readonly key: string
  readonly type: "string" | "number" | "integer" | "boolean" | "multiselect" | "external"
  readonly title?: string
  readonly description?: string
  readonly required?: boolean
  readonly hidden?: boolean
  readonly when?: readonly FormWhenCondition[]
  readonly minLength?: number
  readonly maxLength?: number
  readonly pattern?: string
  readonly minimum?: number | "Infinity" | "-Infinity" | "NaN"
  readonly maximum?: number | "Infinity" | "-Infinity" | "NaN"
}

export function isFormFieldVisible(field: Pick<FormFieldSpec, "type" | "hidden" | "when"> | { readonly hidden?: boolean; readonly when?: readonly FormWhenCondition[]; readonly type?: string }, answer: Readonly<Record<string, unknown>>): boolean {
  if (field.hidden) return false
  if (!field.when?.length) return true
  return field.when.every((cond) => {
    if (!Object.hasOwn(answer, cond.key)) return false
    const current = answer[cond.key]
    if (current === undefined) return false
    const matches = Array.isArray(current) ? current.includes(String(cond.value)) : current === cond.value
    return cond.op === "eq" ? matches : !matches
  })
}

export function validateFormFieldValue(
  field: Pick<FormFieldSpec, "type" | "required" | "minLength" | "maxLength" | "pattern" | "minimum" | "maximum">,
  raw: string,
): { readonly ok: true; readonly omit: true } | { readonly ok: true; readonly value: string | number; readonly omit?: false } | { readonly ok: false; readonly error: string } {
  const trimmed = raw.trim()
  if (field.type === "number" || field.type === "integer") {
    if (!trimmed) return field.required ? { ok: false, error: "A numeric value is required." } : { ok: true, omit: true }
    const num = Number(trimmed)
    if (!Number.isFinite(num)) return { ok: false, error: "Enter a finite number." }
    if (field.type === "integer" && !Number.isInteger(num)) return { ok: false, error: "Enter a whole integer." }
    if (typeof field.minimum === "number" && Number.isFinite(field.minimum) && num < field.minimum) {
      return { ok: false, error: `Value must be at least ${field.minimum}.` }
    }
    if (typeof field.maximum === "number" && Number.isFinite(field.maximum) && num > field.maximum) {
      return { ok: false, error: `Value must be at most ${field.maximum}.` }
    }
    return { ok: true, value: num }
  }
  if (field.required && !trimmed) return { ok: false, error: "This field is required." }
  if (field.type === "string" && !field.required && !raw) return { ok: true, omit: true }
  if (field.minLength !== undefined && raw.length < field.minLength) {
    return { ok: false, error: `Enter at least ${field.minLength} characters.` }
  }
  if (field.maxLength !== undefined && raw.length > field.maxLength) {
    return { ok: false, error: `Enter at most ${field.maxLength} characters.` }
  }
  if (field.pattern) {
    try {
      if (!new RegExp(field.pattern).test(raw)) return { ok: false, error: `Input must match pattern ${field.pattern}.` }
    } catch {
      return { ok: true, value: raw }
    }
  }
  return { ok: true, value: raw }
}

export function topologyNodes(run: DagViewRun): DagViewNode[] {
  const levels = depths(run)
  return [...run.nodes].sort((a, b) => (levels.get(a.id) ?? 0) - (levels.get(b.id) ?? 0))
}

export function dialogLayers(run: DagViewRun): DagViewNode[][] {
  return run.observed ? [run.nodes] : waves(run)
}

export function dialogNodes(run: DagViewRun): DagViewNode[] {
  return dialogLayers(run).flat()
}

/** A reopened node (follow-up or retry) keeps its last result until the new attempt settles; say which attempt it came from. */
export function resultLabel(attempt: number, resultAttempt: number | undefined): string {
  return resultAttempt !== undefined && resultAttempt < attempt ? `Previous result · attempt ${resultAttempt}` : "Result"
}

/** An agent or judge reply is its text and renders as Markdown; any other result is shown as its JSON. */
export function nodeResult(result: string): { readonly text: string; readonly markdown: boolean } {
  let value: unknown
  try {
    value = JSON.parse(result)
  } catch {
    // A structured result too large for the view arrives cut in the middle of its JSON.
    return { text: result, markdown: false }
  }
  return value !== null && typeof value === "object" && "text" in value && typeof value.text === "string"
    ? { text: value.text, markdown: true }
    : { text: result, markdown: false }
}

export interface Summary {
  readonly runs: number
  readonly active: number
  readonly waiting: number
  readonly waitingReply: number
  readonly hostPrompts: number
  readonly failed: number
  readonly text: string
}

export function summarize(runs: readonly DagViewRun[]): Summary {
  const active = runs.filter((r) => r.status === "running").length
  const waitingReply = runs.filter((r) => isActiveRun(r) && pendingQuestionCount(r) > 0).length
  const waiting = runs.filter((r) => r.status === "paused" && (pendingGateCount(r) > 0 || pendingQuestionCount(r) === 0)).length
  const hostPrompts = runs.reduce((sum, r) => sum + (isActiveRun(r) ? hostPromptCount(r) : 0), 0)
  const failed = runs.filter((r) => r.status === "failed").length
  const parts = [`${runs.length} run${runs.length === 1 ? "" : "s"}`]
  if (active) parts.push(`${active} running`)
  if (waitingReply) parts.push(`${waitingReply} waiting reply`)
  if (waiting) parts.push(`${waiting} waiting approval`)
  if (hostPrompts) parts.push(`${hostPrompts} host prompt${hostPrompts === 1 ? "" : "s"}`)
  if (failed) parts.push(`${failed} failed`)
  return { runs: runs.length, active, waiting, waitingReply, hostPrompts, failed, text: runs.length ? `Flow · ${parts.join(" · ")}` : "Flow · idle" }
}

/** Short one-line label for the latest assistant text of a child session. */
export function activityLine(text: string | undefined, width = 60): string | undefined {
  if (!text) return undefined
  const line = text.replace(/\s+/g, " ").trim()
  if (!line) return undefined
  return line.length > width ? `${line.slice(0, width - 1)}…` : line
}

export function elapsed(since: number | undefined, now: number): string {
  if (!since) return ""
  const s = Math.max(0, Math.round((now - since) / 1000))
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m${s % 60 ? ` ${s % 60}s` : ""}` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
}

export interface RunReviewSummary {
  readonly variant?: "waiting" | "reused"
  readonly state: "failed" | "passed" | "no_verdict" | "running" | "pending" | "error" | "cancelled" | "skipped"
  readonly label: string
  readonly shortLabel: string
  readonly round?: number
  readonly totalRounds?: number
  readonly tone: ReviewTone
}

/** State of the newest review wave of a run, with `round / reviewRounds` when available. */
export function runReviewSummary(run: DagViewRun): RunReviewSummary | undefined {
  const reviews = run.nodes.filter((node) => node.review !== undefined)
  if (reviews.length === 0) return undefined
  const nodeDepths = depths(run)
  // The newest review is the one furthest downstream, as the scheduler reads it: a round grown to answer a review
  // sits below it whatever either is called. The round number only orders reviews at the same depth.
  const rank = (node: DagViewNode) => (nodeDepths.get(node.id) ?? 0) * 10000 + (node.review?.round ?? 0)
  const maxRank = Math.max(...reviews.map(rank))
  const latest = reviews.filter((node) => rank(node) === maxRank)
  const round = latest.find((node) => node.review?.round !== undefined)?.review?.round
  const totalRounds = run.reviewRounds
  const suffix = round !== undefined && totalRounds !== undefined ? ` ${round}/${totalRounds}` : round !== undefined ? ` round ${round}` : ""
  const shortSuffix = round !== undefined && totalRounds !== undefined ? ` ${round}/${totalRounds}` : round !== undefined ? ` r${round}` : ""
  const make = (
    state: RunReviewSummary["state"],
    tone: ReviewTone,
    labelBase: string,
    shortBase: string,
  ): RunReviewSummary => ({
    state,
    tone,
    label: `${labelBase}${suffix}`,
    shortLabel: `${shortBase}${shortSuffix}`,
    ...(round !== undefined ? { round } : {}),
    ...(totalRounds !== undefined ? { totalRounds } : {}),
  })
  if (latest.some((node) => node.status === "running" || node.status === "starting")) {
    return make("running", "warning", "Reviewing", "reviewing")
  }
  // A reviewer waiting on an answer is waiting, not broken: the failure branch below would paint it as an error.
  if (latest.some((node) => node.status === "waiting_input" || node.status === "waiting_approval")) {
    return { ...make("running", "warning", "Review: waiting reply", "review: waiting reply"), variant: "waiting" }
  }
  if (latest.some((node) => node.status === "completed" && node.review?.verdict === "fail")) {
    return make("failed", "error", "Review failed", "review failed")
  }
  if (latest.some((node) => node.status === "completed" && node.review?.verdict === undefined)) {
    return make("no_verdict", "warning", "Review: no verdict", "no verdict")
  }
  if (latest.some((node) => node.status === "pending" || node.status === "ready")) {
    return make("pending", "muted", "Awaiting review", "awaiting review")
  }
  if (latest.every((node) => node.status === "completed" && node.review?.verdict === "pass")) {
    return make("passed", "success", "Review passed", "review passed")
  }
  const statuses = latest.map((node) => node.status)
  const error = statuses.filter((status) => !["completed", "cancelled", "skipped", "reused"].includes(status)).sort()[0]
  if (error) {
    const word = statusLabel(error).toLowerCase()
    return make("error", "error", `Review ${word}`, `review ${word}`)
  }
  if (statuses.includes("cancelled")) return make("cancelled", "error", "Review cancelled", "review cancelled")
  return statuses.includes("skipped")
    ? make("skipped", "muted", "Review skipped", "review skipped")
    : { ...make("skipped", "muted", "Review reused", "review reused"), variant: "reused" }
}

export function runStatusGlyph(run: DagViewRun, frame?: number): string {
  if (run.status === "paused" && pendingQuestionCount(run) > 0) return statusGlyph("waiting_input")
  if (run.status === "completed") {
    const review = runReviewSummary(run)
    if (review?.state === "failed") return "✗"
    if (review?.state === "no_verdict") return "!"
  }
  return frame !== undefined ? liveGlyph(run.status, frame) : statusGlyph(run.status)
}

export function runDialogReviewSummary(run: DagViewRun): RunReviewSummary | undefined {
  const summary = runReviewSummary(run)
  return summary?.state === "pending" ? undefined : summary
}

export function runStatusColor(run: DagViewRun, theme: DagTheme, mode?: ThemeMode): RGBA {
  if (isActiveRun(run) && pendingQuestionCount(run) > 0) return statusColor("waiting_input", theme, mode)
  if (run.status === "completed") {
    const review = runReviewSummary(run)
    if (review?.state === "failed") return toneColor("error", theme, mode)
    if (review?.state === "no_verdict") return toneColor("warning", theme, mode)
  }
  return statusColor(run.status, theme, mode)
}

export function runLabelColor(run: DagViewRun, theme: DagTheme, mode?: ThemeMode): RGBA {
  const palette = calibratedTheme(theme, mode)
  if (run.status === "failed") return palette.text.feedback.error.base
  if (run.status === "completed" && runReviewSummary(run)?.state === "failed") {
    return palette.text.feedback.error.base
  }
  return palette.text.base
}

/** Return the model identifier without its provider prefix (the part after the first `/`). */
export function shortModelId(model: string): string {
  if (!model) return ""
  const slash = model.indexOf("/")
  return slash >= 0 ? model.slice(slash + 1) : model
}

/** Distinct `agent · shortModel` pairs across non-gate nodes in order of appearance. */
export function runModelPairs(run: DagViewRun): readonly string[] {
  const pairs: string[] = []
  const seen = new Set<string>()
  for (const node of run.nodes) {
    if (node.kind === "gate") continue
    const agent = node.agent.trim()
    const model = shortModelId(node.model.trim())
    const pair = agent && model ? `${agent} · ${model}` : agent || model
    if (!pair || seen.has(pair)) continue
    seen.add(pair)
    pairs.push(pair)
  }
  return pairs
}

/** Shortened list of distinct `agent · model` pairs, truncated with `+N` when exceeding `maxWidth`. */
export function runModelSummary(run: DagViewRun, maxWidth = 72): string {
  const pairs = runModelPairs(run)
  if (pairs.length === 0) return ""
  const full = pairs.join(", ")
  if (full.length <= maxWidth) return full
  for (let keep = pairs.length - 1; keep >= 1; keep--) {
    const suffix = `, +${pairs.length - keep}`
    const head = pairs.slice(0, keep).join(", ")
    if (head.length + suffix.length <= maxWidth) return `${head}${suffix}`
  }
  const suffix = pairs.length > 1 ? `, +${pairs.length - 1}` : ""
  const budget = Math.max(1, maxWidth - suffix.length)
  const first = pairs[0]
  const clipped = first.length > budget ? `${first.slice(0, Math.max(0, budget - 1))}…` : first
  return `${clipped}${suffix}`
}

/** Compact card label; the adjacent ModelIcon identifies the model family. */
export function nodeCardModelLine(node: Pick<DagViewNode, "kind" | "agent" | "model">): string {
  if (node.kind === "gate") return "human · gate"
  return node.agent.trim() || "unassigned"
}

export function formatDisplayPath(path: string): string {
  const home = homedir()
  return path === home ? "~" : path.startsWith(`${home}${sep}`) ? `~${path.slice(home.length)}` : path
}

type LocationNode = Pick<DagViewNode, "reference" | "directory" | "worktree" | "branch" | "worktreeState"> & Partial<Pick<DagViewNode, "kind">>

export function nodeVcsLabel(node: Pick<DagViewNode, "worktreeState">): string | undefined {
  return node.worktreeState === "jj-colocated" ? "jj (colocated)" : undefined
}

export function runSharedWorktree(run: Pick<DagViewRun, "nodes">) {
  const agents = run.nodes.filter((node) => node.kind !== "gate" && node.kind !== "judge")
  const first = agents[0]
  if (agents.length < 2 || !agents.every((node) => node.worktree === true && node.worktreeState !== "removed" &&
    (node.reference ?? "") === (first.reference ?? "") && (node.branch ?? "") === (first.branch ?? ""))) return undefined
  return { reference: first.reference ? `@${first.reference}` : undefined, branch: first.branch || "worktree" }
}

export function runSharedWorktreeSet(run: Pick<DagViewRun, "nodes">) {
  if (runSharedWorktree(run)) return undefined
  const agents = run.nodes.filter(n => n.kind === "agent"), first = agents[0]
  if (agents.length < 2 || !first.worktreeSet?.trim() || !agents.every(n => n.worktree && n.worktreeState !== "removed" && n.worktreeSet === first.worktreeSet)) return undefined
  if (new Set(agents.map(n => n.reference).filter(Boolean)).size < 2 && new Set(agents.map(n => n.directory).filter(Boolean)).size < 2) return undefined
  return { set: first.worktreeSet, count: agents.length, ...(first.branch && agents.every(n => n.branch === first.branch) ? { branch: first.branch } : {}) }
}

export function runWorktreeGroup(run: Pick<DagViewRun, "nodes">) {
  const shared = runSharedWorktreeSet(run)
  if (!shared) return
  const agents = run.nodes.filter(n => n.kind === "agent")
  const refs = new Set(agents.map(n => n.reference))
  const redundant = shared.branch === shared.set || shared.branch?.endsWith(`/${shared.set}`)
  const text = redundant && !refs.has(undefined) && refs.size > 1 ? `${refs.size} repos` : shared.set
  return { text, branch: shared.branch, summarized: text !== shared.set }
}

export function nodeWorktreeGroup(node: DagViewNode, run: Pick<DagViewRun, "nodes">) {
  if (!node.worktreeSet || node.worktreeState === "removed") return
  if (node.directory?.split(/[\\/]/).at(-1) === node.worktreeSet && runWorktreeGroup(run)?.summarized) return
  return node.worktreeSet
}

export function runComposerWorktree(run: Pick<DagViewRun, "nodes">) {
  const shared = runSharedWorktree(run)
  if (shared) return shared
  const agents = run.nodes.filter((node) => node.kind === "agent")
  const active = agents.filter((node) => node.status === "running" || node.status === "starting" || isActionableNode(node))
  const candidates = active.length ? active : agents.length === 1 ? agents : []
  const first = candidates[0]
  if (!first || !candidates.every((node) => node.worktree === true && node.worktreeState !== "removed" && Boolean(node.branch) &&
    (node.reference ?? "") === (first.reference ?? "") && node.branch === first.branch)) return undefined
  return { reference: first.reference ? `@${first.reference}` : undefined, branch: first.branch! }
}

export function nodeCardLocation(node: LocationNode, defaultDirectory?: string, options?: { omitSharedWorktree?: boolean }) {
  if (node.kind === "gate" || node.kind === "judge") return undefined
  if (options?.omitSharedWorktree && node.worktree) return undefined
  if (node.reference || node.worktree) return {
    reference: node.reference ? `@${node.reference}` : undefined,
    worktree: node.worktree ? `⎇ ${node.worktreeState === "removed" ? (node.branch ? `${node.branch} (removed)` : "removed") : node.branch || "worktree"}` : undefined,
  }
  return node.directory && node.directory !== defaultDirectory ? { path: formatDisplayPath(node.directory) } : undefined
}

export function nodeDetailLocation(
  node: LocationNode,
  defaultDirectory?: string,
  options?: { narrow?: boolean },
) {
  if (node.kind === "gate" || node.kind === "judge") return undefined
  const directory = node.directory ?? defaultDirectory
  const suffix = node.worktreeState === "removed" ? " (removed)" : ""
  return {
    directory: directory ? `${node.reference ? `@${node.reference}: ` : ""}${formatDisplayPath(directory)}${suffix}`
      : node.reference ? `@${node.reference}` : undefined,
    badge: options?.narrow && (node.worktree || node.branch) ? {
      label: node.worktree ? "Worktree" : "Branch",
      text: `⎇ ${node.branch || "worktree"}${suffix}`,
    } : undefined,
  }
}

export interface NodeWorktreeProvenance {
  readonly label: string
  readonly text: string
  readonly tone?: "neutral" | "info"
}

export function nodeWorktreeProvenance(
  node: Pick<DagViewNode, "worktree" | "createdFromRef" | "createdFromOid" | "planTarget">,
): NodeWorktreeProvenance | undefined {
  const target = node.planTarget
  const prBase = target?.prBaseBranch?.trim()
  if (target?.ownership === "borrowed") {
    return {
      label: "Target",
      text: prBase ? `borrowed · kept on ship · PR → ${prBase}` : "borrowed · kept on ship",
      tone: "info",
    }
  }
  if (target?.ownership === "created") {
    const nodeRef = node.createdFromRef?.trim()
    const targetRef = target.baseRef?.trim()
    const ref = nodeRef || targetRef
    const oid = node.createdFromOid?.trim() || (targetRef && (!nodeRef || nodeRef === targetRef) ? target.reviewBaseOid?.trim() : undefined)
    const base = nodeWorktreeBaseLabel({ worktree: true, createdFromRef: ref, createdFromOid: oid })
    if (!base && !prBase) return undefined
    const text = base && prBase ? `${base} · PR → ${prBase}` : base ?? `created · PR → ${prBase}`
    return { label: "Target", text, tone: "neutral" }
  }
  const base = nodeWorktreeBaseLabel(node)
  if (target) return prBase ? { label: "Target", text: `PR → ${prBase}`, tone: "neutral" } : undefined
  if (base) return { label: "Base", text: base, tone: "neutral" }
  return undefined
}

export function nodeLocationLabel(node: LocationNode, detail = false, defaultDirectory?: string): string | undefined {
  if (detail) return nodeDetailLocation(node, defaultDirectory)?.directory
  const location = nodeCardLocation(node, defaultDirectory)
  return location ? [location.reference, location.worktree, location.path].filter(Boolean).join(" · ") : undefined
}

export interface NodeModelStep {
  readonly model: string
  readonly state: "failed" | "active" | "completed" | "pending"
  readonly rescued?: boolean
}

export function nodeModelChain(node: Pick<DagViewNode, "model" | "status" | "fallbackModels" | "failedModels" | "rescued">): readonly NodeModelStep[] {
  if (!node.failedModels?.length && !node.rescued) return []
  const normalize = (model: string) => model.replace(/#default$/, "")
  const steps: NodeModelStep[] = (node.failedModels ?? []).map((model) => ({ model, state: "failed" }))
  const shown = new Set(steps.map((step) => normalize(step.model)))
  if (node.model && !(node.status === "failed" && shown.has(normalize(node.model)))) {
    steps.push({ model: node.model, state: node.status === "completed" || node.status === "reused" ? "completed" : "active", ...(node.rescued ? { rescued: true } : {}) })
    shown.add(normalize(node.model))
  }
  for (const model of node.fallbackModels ?? []) {
    if (shown.has(normalize(model))) continue
    steps.push({ model, state: "pending" })
    shown.add(normalize(model))
  }
  return steps
}

export function nodeSessionReuseLabel(node: Pick<DagViewNode, "sessionReusedFrom" | "sessionReuseFallback">): string | undefined {
  const reused = node.sessionReusedFrom
  if (!reused) return node.sessionReuseFallback ? `fresh (${node.sessionReuseFallback})` : undefined
  const parts = [`reused from ${reused.nodeID}`]
  if (reused.switchedAgent) parts.push(`${reused.switchedAgent.from} → ${reused.switchedAgent.to}`)
  if (reused.switchedModel) parts.push(`${shortModelId(reused.switchedModel.from)} → ${shortModelId(reused.switchedModel.to)}`)
  if (reused.movedDirectory) parts.push(`moved ${formatDisplayPath(reused.movedDirectory.from)} → ${formatDisplayPath(reused.movedDirectory.to)}`)
  return parts.join(" · ")
}

export interface NodeReceiptPill {
  readonly tone: "success" | "warning"
  readonly icon: "check-circle" | "warn" | "wrench" | "help"
  readonly text: string
}

export interface NodeReceiptView {
  readonly pills: readonly NodeReceiptPill[]
  readonly rechecked?: string
}

export interface NodeReceiptDisplay {
  readonly text: string
  readonly tone: "success" | "warning"
}

export function nodeReceiptDisplay(node: Pick<DagViewNode, "receipt">): NodeReceiptView | undefined {
  const receipt = node.receipt
  if (!receipt) return undefined
  const pills: NodeReceiptPill[] = []
  if (receipt.checksPassed.length > 0) {
    pills.push({ tone: "success", icon: "check-circle", text: receipt.checksPassed.join(" · ") })
  }
  if (receipt.status === "unverified") {
    const warnBefore = pills.length
    if (receipt.unverifiedClaims?.length) {
      pills.push({ tone: "warning", icon: "help", text: `missing ${receipt.unverifiedClaims.join(", ")}` })
    }
    if (receipt.unresolvedVerifyDetails?.length) {
      for (const detail of receipt.unresolvedVerifyDetails) {
        if (detail.kind === "failed") {
          pills.push({
            tone: "warning",
            icon: "wrench",
            text: detail.count > 1 ? `${detail.checker} failed (${detail.count})` : `${detail.checker} failed`,
          })
        } else {
          pills.push({
            tone: "warning",
            icon: "warn",
            text: `${detail.count} ${detail.checker} ${detail.count === 1 ? "issue" : "issues"}`,
          })
        }
      }
    } else if (receipt.unresolvedVerifyIssues && receipt.unresolvedVerifyIssues > 0) {
      pills.push({
        tone: "warning",
        icon: "warn",
        text: `${receipt.unresolvedVerifyIssues} verify ${receipt.unresolvedVerifyIssues === 1 ? "issue" : "issues"}`,
      })
    }
    if (pills.length === warnBefore) {
      pills.push({ tone: "warning", icon: "warn", text: "unverified" })
    }
  }
  if (pills.length === 0) return undefined
  const rechecked = receipt.status === "unverified" && receipt.nudges && receipt.nudges > 0
    ? receipt.nudges === 1 ? "rechecked" : `rechecked ×${receipt.nudges}`
    : undefined
  return { pills, ...(rechecked ? { rechecked } : {}) }
}

export function nodeReceiptSummary(node: Pick<DagViewNode, "receipt">): NodeReceiptDisplay | undefined {
  const display = nodeReceiptDisplay(node)
  if (!display) return undefined
  const parts = display.pills.map((pill) => `${pill.tone === "success" ? "✓" : "⚠"} ${pill.text}`)
  if (display.rechecked) parts.push(`↻ ${display.rechecked}`)
  return {
    text: parts.join(" · "),
    tone: display.pills.some((pill) => pill.tone === "warning") ? "warning" : "success",
  }
}

export function displayNodeName(
  node: Pick<DagViewNode, "id" | "title"> & Partial<Pick<DagViewNode, "dependsOn">>,
  observed = false,
): { readonly primary: string; readonly secondary?: string; readonly heading: string } {
  const parts = nodeDisplayParts(node, observed)
  return { primary: inlinePartsText(parts.primary), ...(parts.secondary ? { secondary: inlinePartsText(parts.secondary) } : {}), heading: inlinePartsText(parts.heading) }
}

export function nodeDisplayParts(
  node: Pick<DagViewNode, "id" | "title"> & Partial<Pick<DagViewNode, "dependsOn">>,
  observed = false,
): { readonly primary: InlineMarkdownPart[]; readonly secondary?: InlineMarkdownPart[]; readonly heading: InlineMarkdownPart[] } {
  const trimmedTitle = node.title?.trim()
  const sameAsID = Boolean(trimmedTitle && trimmedTitle.toLowerCase() === node.id.toLowerCase())
  const match = observed && trimmedTitle ? /^(\d+)-(.+)$/.exec(node.id) : undefined
  const slug = trimmedTitle?.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "subagent"
  if (match && match[2] === slug) {
    const heading = [{ text: `#${match[1]} ` }, { text: trimmedTitle!, markdown: true }]
    return { primary: heading, heading }
  }
  return {
    primary: [{ text: node.id }],
    secondary: trimmedTitle && !sameAsID ? [{ text: trimmedTitle, markdown: true }] : [{ text: node.dependsOn?.length ? `← ${node.dependsOn.join(", ")}` : "Start node" }],
    heading: trimmedTitle && !sameAsID ? [{ text: `${node.id} · ` }, { text: trimmedTitle, markdown: true }] : [{ text: node.id }],
  }
}

export function showRunDoingSummary(run: DagViewRun): boolean {
  if (run.status === "cancelled") return false
  if (hasActionableRun(run) || run.status === "failed") return true
  const review = run.status === "completed" ? runReviewSummary(run) : undefined
  return review?.state === "failed" || review?.state === "no_verdict"
}

export function runDialogAlertColor(run: DagViewRun, theme: DagTheme, mode?: ThemeMode): RGBA {
  const palette = calibratedTheme(theme, mode)
  const review = run.status === "completed" ? runReviewSummary(run) : undefined
  if (run.status === "failed" || review?.state === "failed") return palette.text.feedback.error.base
  if (review?.state === "no_verdict") return palette.text.feedback.warning.base
  if (pendingQuestionCount(run)) return statusColor("waiting_input", palette, mode)
  if (pendingGateCount(run) || run.status === "paused") return palette.text.action.primary.base
  if (hostPromptCount(run)) return palette.text.feedback.warning.base
  return palette.text.muted
}

export function nodeDetailMetadata(node: DagViewNode): string {
  return [node.kind !== "agent" ? node.kind : "", node.agent || "human"].filter(Boolean).join(" · ")
}

export function nodeRelations(node: DagViewNode, run: DagViewRun, options?: { narrow?: boolean }): string | undefined {
  const parts = nodeRelationsParts(node, run, options)
  return parts ? inlinePartsText(parts) : undefined
}

function joinInlineParts(groups: readonly (readonly InlineMarkdownPart[])[], separator: string): InlineMarkdownPart[] {
  return groups.flatMap((parts, index) => [...(index ? [{ text: separator }] : []), ...parts])
}

export function nodeRelationsParts(node: DagViewNode, run: DagViewRun, options?: { narrow?: boolean }): InlineMarkdownPart[] | undefined {
  if (!options?.narrow) return undefined
  const parents = node.dependsOn
  const children = run.nodes.filter((candidate) => candidate.dependsOn.includes(node.id)).map((candidate) => candidate.id)
  if (!parents.length && !children.length) return undefined
  const name = (id: string) => {
    const related = run.nodes.find((candidate) => candidate.id === id)
    return run.observed && related ? nodeDisplayParts(related, true).heading : [{ text: id }]
  }
  return joinInlineParts([
    ...(parents.length ? [[{ text: `${run.observed ? "Parent" : "After"}: ` }, ...joinInlineParts(parents.map(name), ", ")]] : []),
    ...(children.length ? [[{ text: `${run.observed ? "Children" : "Next"}: ` }, ...joinInlineParts(children.map(name), ", ")]] : []),
  ], "  ·  ")
}

export function runDoingSummaryParts(run: DagViewRun): InlineMarkdownPart[] {
  const names = (nodes: DagViewNode[]) => joinInlineParts(nodes.map((node) => nodeDisplayParts(node, run.observed).heading), ", ")
  if (isActiveRun(run)) {
    const live = run.nodes.filter((node) => node.status === "running" || node.status === "starting")
    const questions = run.nodes.filter((node) => node.status === "waiting_input" || hasPendingQuestion(node))
    const gates = run.nodes.filter((node) => node.status === "waiting_approval")
    const prompts = run.nodes.filter(hasHostPrompts)
    const groups: InlineMarkdownPart[][] = []
    if (live.length && !questions.length && !gates.length && !prompts.length) groups.push([{ text: "Running: " }, ...names(live)])
    if (questions.length) groups.push([{ text: "Awaiting reply: " }, ...names(questions)])
    if (gates.length) groups.push([{ text: "Awaiting approval: " }, ...names(gates)])
    if (prompts.length) groups.push([{ text: "Awaiting host prompt: " }, ...names(prompts)])
    if (groups.length) return joinInlineParts(groups, " · ")
  }
  if (run.status === "failed") {
    const failed = run.nodes.filter((node) => node.status === "failed" || node.status === "rejected")
    if (failed.length) return [{ text: "Outcome: failed at " }, ...names(failed)]
  }
  return [{ text: runOutcomeSummary(run) }]
}

/** One-line summary of what the run is doing now, or its outcome once finished. */
export function runDoingSummary(run: DagViewRun): string {
  return inlinePartsText(runDoingSummaryParts(run))
}

function runOutcomeSummary(run: DagViewRun): string {
  if (isActiveRun(run)) return run.status === "paused" ? "Paused" : "Queued"
  const settled = settledCount(run)
  const total = run.nodes.length
  if (run.status === "completed") {
    const review = runReviewSummary(run)
    if (review?.state === "failed") return `Outcome: completed · ${review.shortLabel} (${settled}/${total} settled)`
    if (review?.state === "no_verdict") return `Outcome: completed · review has no verdict (${settled}/${total} settled)`
    if (review?.state === "passed") return `Outcome: completed · ${review.shortLabel} (${settled}/${total} settled)`
    return `Outcome: completed (${settled}/${total} settled)`
  }
  if (run.status === "failed") {
    // Only a run whose every node settled can have failed on its review; an interrupted or blocked sibling is not loop exhaustion.
    if (settled === total) {
      const review = runReviewSummary(run)
      if (review?.state === "failed") {
        if (review.round !== undefined && review.totalRounds !== undefined) {
          if (review.round >= review.totalRounds)
            return `Outcome: failed · review loop exhausted (${review.round}/${review.totalRounds}) (${settled}/${total} settled)`
          if (run.nodes.some((node) => node.kind === "judge" && node.review === undefined))
            return `Outcome: failed · continuation judge stopped after round ${review.round}/${review.totalRounds} (${settled}/${total} settled)`
        }
        return `Outcome: failed · ${review.shortLabel} (${settled}/${total} settled)`
      }
    }
    return `Outcome: failed (${settled}/${total} settled)`
  }
  return `Outcome: ${run.status} (${settled}/${total} settled)`
}

export type DetailTab = "result" | "task"

/** Show the result tab when the node already has a result; otherwise default to its task. */
export function defaultDetailTab(node: Pick<DagViewNode, "result"> | undefined): DetailTab {
  return node?.result ? "result" : "task"
}

/** Resolve which content tab can actually render for a node given the user's preferred tab. */
export function resolveDetailTab(
  node: Pick<DagViewNode, "result" | "task"> | undefined,
  preferred: DetailTab,
): DetailTab | undefined {
  if (!node) return undefined
  if (node.result && node.task) return preferred
  if (node.result) return "result"
  if (node.task) return "task"
  return undefined
}

/** Compact actionable shortcut hint shown on graph cards for gates, agent questions, and host prompts. */
export function nodeActionHint(
  node: Pick<DagViewNode, "status" | "question" | "hostPrompts">,
): { readonly label: string; readonly tone: "primary" | "info" | "warning" } | undefined {
  if (node.status === "waiting_approval") return { label: "a/r", tone: "primary" }
  if (node.question?.phase === "awaiting_answer") return { label: "i reply", tone: "info" }
  if ((node.hostPrompts?.length ?? 0) > 0) return { label: "p prompt", tone: "warning" }
  return undefined
}

export type RunListFilter = "all" | "flows" | "calls"

export function nextRunListFilter(filter: RunListFilter): RunListFilter {
  return filter === "all" ? "flows" : filter === "flows" ? "calls" : "all"
}

export function filterRuns(runs: readonly DagViewRun[], filter: RunListFilter): DagViewRun[] {
  if (filter === "flows") return runs.filter((run) => !run.observed)
  if (filter === "calls") return runs.filter((run) => Boolean(run.observed))
  return [...runs]
}

export function runListSelection(runs: readonly Pick<DagViewRun, "runID">[] | undefined, selected: string | undefined): string | undefined {
  return !runs || runs.some((run) => run.runID === selected) ? selected : runs[0]?.runID
}

export function mergeRunPages(loaded: DagViewRun[], older: readonly DagViewRun[]): DagViewRun[] {
  const ids = new Set(loaded.map((run) => run.runID))
  return [...loaded, ...older.filter((run) => !ids.has(run.runID))]
}

export function runListHeading(loaded: number, total: number, shown?: number): string {
  const filtered = shown === undefined ? "" : `${shown} shown · `
  return `All flows (${filtered}${loaded}/${total} loaded)`
}

/** Active runs first (newest first), then finished runs (newest first). */
export function orderRunsForList(runs: readonly DagViewRun[]): DagViewRun[] {
  return [...runs].sort((a, b) => {
    const activeDiff = Number(isActiveRun(b)) - Number(isActiveRun(a))
    if (activeDiff !== 0) return activeDiff
    const updatedDiff = b.updatedAt - a.updatedAt
    if (updatedDiff !== 0) return updatedDiff
    return b.createdAt - a.createdAt
  })
}

export function sidebarFooterLabel(count: number, shortcuts: readonly string[]): string {
  const keys = shortcuts.filter(Boolean).join(" / ")
  return keys ? `All flows (${count}) · ${keys}` : `All flows (${count})`
}

export function launcherTarget(runs: readonly DagViewRun[]): { readonly kind: "details"; readonly runID: string } | { readonly kind: "list" } | { readonly kind: "empty" } {
  const preferred = runs.find(hasActionableRun) ?? runs.find(isActiveRun)
  if (preferred) return { kind: "details", runID: preferred.runID }
  if (runs.length > 0) return { kind: "list" }
  return { kind: "empty" }
}
