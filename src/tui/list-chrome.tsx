import type { Context } from "@opencode/plugin/tui/context"
import { RGBA } from "@opentui/core"
import { NavigationRow } from "./navigation-row"
import { For, Show, createMemo, createSignal } from "solid-js"
import { Capsule, roundedCapsuleSupport } from "./capsule"
import { measureCellWidth } from "./measure"
import { ModelIcon } from "./model-icon"
import { PixelCapsule, pixelCapsuleSupport } from "./pixel-capsule"
import { pixelCapsuleCols } from "./capsule-raster"
import { InlineMarkdownText } from "./inline-markdown.tsx"
import { ReviewPill, reviewPillWidth } from "./review-pill"
import { ShortcutKeys } from "./keycaps"
import { WORKTREE_ICON_FALLBACK } from "./worktree-icon"
import {
  calibrateColor, calibratedTheme, capsuleColors, detailChipColors, detailMetaBackdrop, isActiveRun,
  runObservedSuffix, runDisplayTitleParts, runListAgents, runListClock, runListCounts, runLabelColor, runProgressDisplay,
  runStatusColor, runStatusGlyph, sidebarSurfaceTheme, type DagTheme, type DagViewRun, type RunListFilter,
} from "./view"

export function RunFilters(props: {
  readonly runs: readonly DagViewRun[]; readonly filter: RunListFilter; readonly theme: DagTheme
  readonly context: Context; readonly onSelect: (filter: RunListFilter) => void
}) {
  const counts = createMemo(() => runListCounts(props.runs))
  const tray = () => detailMetaBackdrop(props.theme, props.context.themeMode)
  const active = () => detailChipColors({ ...props.theme, background: { base: tray() } }, props.context.themeMode, "tab")
  const muted = () => calibrateColor(props.theme.text.muted, { ...props.theme, background: { base: tray() } }, props.context.themeMode)
  return <box flexDirection="row" flexShrink={0} height={1} backgroundColor={tray()} paddingLeft={1} paddingRight={1}>
    <For each={["all", "flows", "calls"] as const}>{(filter) => <text flexShrink={0}
      bg={props.filter === filter ? active().bg : tray()} fg={props.filter === filter ? active().fg : muted()}
      attributes={props.filter === filter ? 1 : 0}
      onMouseUp={(event) => { if (event.button === 0) props.onSelect(filter) }}>
      {` ${filter === "all" ? "All" : filter === "flows" ? "Flows" : "Calls"} ${counts()[filter]} `}
    </text>}</For>
  </box>
}

export function RunListRow(props: {
  readonly run: DagViewRun; readonly selected: boolean; readonly width: number; readonly now: number
  readonly rounded: boolean
  readonly context: Context; readonly theme: DagTheme; readonly onSelect: () => void; readonly onOpen: () => void
}) {
  const pixel = pixelCapsuleSupport(props.context.renderer)
  const badgeWidth = (text: string, icon: string | undefined, textCols: number) => pixel().supported
    ? pixelCapsuleCols(text, icon, textCols, pixel().cellWidth, pixel().cellHeight) : textCols
  const kindTextWidth = () => props.run.observed ? 9 : 8
  const kindText = () => props.run.observed ? "Calls" : "Flow"
  const kindIcon = () => props.run.observed ? "↳" : "◈"
  const background = () => props.selected ? detailMetaBackdrop(props.theme, props.context.themeMode) : props.theme.background?.base
  const rowTheme = createMemo(() => {
    const base = background()
    return calibratedTheme({ ...props.theme, background: base ? { base } : undefined }, props.context.themeMode)
  })
  const progress = () => runProgressDisplay(props.run)
  const kind = () => props.run.observed ? "calls" : "flow"
  const measure = (text: string) => measureCellWidth(text, props.context.renderer)
  const progressTextWidth = () => measure(progress().text) + (progress().icon ? 4 : 2)
  const [kindFailed, setKindFailed] = createSignal(false)
  const [progressFailed, setProgressFailed] = createSignal(false)
  const [reviewWidth, setReviewWidth] = createSignal(reviewPillWidth(props.run))
  const kindWidth = () => badgeWidth(kindText(), kindIcon(), kindTextWidth())
  const progressWidth = () => badgeWidth(progress().text, progress().icon, progressTextWidth())
  const remaining = () => props.width - 6 - (kindFailed() ? kindTextWidth() : kindWidth()) - (progressFailed() ? progressTextWidth() : progressWidth())
  const clock = () => runListClock(props.run, props.now, true)
  const showClock = () => remaining() - reviewWidth() - (reviewWidth() ? 1 : 0) >= measure(clock()) + 7
  const agents = createMemo(() => runListAgents(props.run))
  const agentLayout = createMemo(() => {
    const budget = Math.max(0, props.width - 5)
    let used = 0
    const entries: { agent: string; model: string; width: number }[] = []
    for (const [index, entry] of agents().entries()) {
      const suffix = index < agents().length - 1 ? measure(`  +${agents().length - index - 1}`) : 0
      const desired = measure(entry.agent) + 3
      const available = budget - used - (entries.length ? 2 : 0) - suffix
      if (available < 4 || (entries.length && desired > available)) break
      const width = Math.min(desired, available)
      entries.push({ ...entry, width })
      used += width + (entries.length > 1 ? 2 : 0)
    }
    return { entries, hidden: agents().length - entries.length }
  })
  const suffix = () => runObservedSuffix(props.run, props.width)
  return <box id={`dag-list-run-${props.run.runID}`} ref={(row) => { if (!props.context.renderer.nativeScene) row.getLayout() }} flexDirection="column" width="100%" height={2} flexShrink={0} backgroundColor={background()}
    onMouseUp={(event) => { if (event.button === 0) { props.onSelect(); props.onOpen() } }}>
    <box flexDirection="row" width="100%" height={1}>
      <text flexShrink={0} fg={rowTheme().text.action.primary.base} attributes={1}>{props.selected ? "› " : "  "}</text>
      <text flexShrink={0} fg={runStatusColor(props.run, rowTheme(), props.context.themeMode)}>{`${runStatusGlyph(props.run, Math.floor(props.now / 200))} `}</text>
      <PixelCapsule renderer={props.context.renderer} mode={props.context.themeMode} icon={kindIcon()} text={kindText()}
        width={kindWidth()} fallbackWidth={kindTextWidth()} onFallbackChange={setKindFailed} rounded={props.rounded} surface={background()} {...capsuleColors(rowTheme(), props.context.themeMode, kind())} />
      <Show when={reviewPillWidth(props.run) > 0}><box marginLeft={1} height={1} flexShrink={0}>
        <ReviewPill context={props.context} theme={rowTheme()} run={props.run} maxWidth={Math.max(0, remaining() - 7)} onWidth={setReviewWidth} />
      </box></Show>
      <box flexDirection="row" flexGrow={1} flexShrink={1} flexBasis={0} minWidth={0} marginLeft={1} marginRight={1}>
        <InlineMarkdownText flexShrink={1} minWidth={0} bold={props.selected} fg={runLabelColor(props.run, rowTheme(), props.context.themeMode)} semantic={runLabelColor(props.run, rowTheme(), props.context.themeMode) !== rowTheme().text.base} theme={rowTheme()} mode={props.context.themeMode} parts={runDisplayTitleParts(props.run)} />
        <Show when={suffix()}><text flexShrink={0} fg={rowTheme().text.faint ?? rowTheme().text.muted}>{suffix()}</text></Show>
      </box>
      <Show when={showClock()}><text marginRight={1} flexShrink={0} wrapMode="none"
        fg={isActiveRun(props.run) ? runStatusColor(props.run, rowTheme(), props.context.themeMode) : rowTheme().text.muted}>
        {clock()}
      </text></Show>
      <PixelCapsule renderer={props.context.renderer} mode={props.context.themeMode} icon={progress().icon} text={progress().text} width={progressWidth()} fallbackWidth={progressTextWidth()} onFallbackChange={setProgressFailed} rounded={props.rounded}
        align="right" surface={background()} {...capsuleColors(rowTheme(), props.context.themeMode, progress().tone)} />
    </box>
    <box flexDirection="row" height={1} width="100%" paddingLeft={4} gap={2}>
      <For each={agentLayout().entries}>{(entry) => <box flexDirection="row" width={entry.width} height={1} flexShrink={0} gap={1}>
        <ModelIcon model={entry.model} renderer={props.context.renderer} theme={rowTheme()} mode={props.context.themeMode} />
        <text flexShrink={1} minWidth={0} wrapMode="none" truncate fg={rowTheme().text.muted}>{entry.agent}</text>
      </box>}</For>
      <Show when={agentLayout().hidden}><text fg={rowTheme().text.muted}>{`+${agentLayout().hidden}`}</text></Show>
      <Show when={!agents().length}><text fg={rowTheme().text.muted}>{props.run.nodes.length ? "human · gate" : "No nodes"}</text></Show>
    </box>
  </box>
}

export function AllFlowsBack(props: { readonly context: Context; readonly theme: DagTheme; readonly onBack: () => void; readonly label?: string }) {
  const rounded = roundedCapsuleSupport(props.context.renderer)
  const [hovered, setHovered] = createSignal(false)
  const label = () => props.label ?? "All flows"
  const width = () => props.label ? measureCellWidth(label(), props.context.renderer) + 4 : 13
  const colors = () => detailChipColors(props.theme, props.context.themeMode, hovered() ? "collapseHover" : "close")
  return <Capsule icon="‹" text={label()} rounded={rounded()} width={width()} surface={props.theme.background?.base} {...colors()}
    onMouseOver={() => setHovered(true)} onMouseOut={() => setHovered(false)}
    onMouseUp={(event) => { if (event.button === 0) props.onBack() }} />
}

export function AllFlowsEntry(props: { readonly context: Context; readonly theme: DagTheme; readonly total: number; readonly onOpen: () => void }) {
  return <NavigationEntry {...props} icon="▱" label="All flows" command="iolaus.dag.show" count={props.total} />
}

export function ProjectsEntry(props: { readonly context: Context; readonly theme: DagTheme; readonly total: number | "?"; readonly onOpen: () => void }) {
  return <NavigationEntry {...props} icon={WORKTREE_ICON_FALLBACK.project} label="Projects" command="iolaus.projects.show" count={props.total} />
}

export function TeamEntry(props: {
  readonly context: Context
  readonly theme: DagTheme
  readonly done: number
  readonly total: number
  readonly onOpen: () => void
}) {
  return <NavigationEntry {...props} icon={WORKTREE_ICON_FALLBACK.team} label="Team" command="iolaus.team.show" count={`${props.done}/${props.total}`} />
}

export function HomeRepoEntry(props: {
  readonly context: Context
  readonly theme: DagTheme
  readonly references: number
  readonly onOpen: () => void
}) {
  return <NavigationEntry {...props} icon="⎇" label="Worktrees" command="iolaus.homerepo.show" count={props.references} />
}

function NavigationEntry(props: {
  readonly context: Context; readonly theme: DagTheme; readonly onOpen: () => void
  readonly icon: string; readonly label: "All flows" | "Projects" | "Team" | "Worktrees"; readonly command: string; readonly count: number | string
}) {
  const [hovered, setHovered] = createSignal(false)
  const [width, setWidth] = createSignal(0)
  const [cols, setCols] = createSignal(0)
  const rounded = roundedCapsuleSupport(props.context.renderer)
  const light = () => props.context.themeMode === "light"
  const background = createMemo(() => hovered() ? RGBA.fromHex(light() ? "#e5e7e8" : "#303438") : props.theme.background?.base)
  const surface = createMemo(() => sidebarSurfaceTheme(props.theme, props.context.themeMode, background()))
  const accent = createMemo(() => {
    const colors = {
      "All flows": light() ? (hovered() ? "#4b3187" : "#63518d") : (hovered() ? "#d8c5ff" : "#bdaee8"),
      Projects: light() ? (hovered() ? "#0f594c" : "#2f6b60") : (hovered() ? "#ace8dc" : "#8ec9bd"),
      Team: light() ? (hovered() ? "#63400e" : "#7c5b2e") : (hovered() ? "#f3d7a8" : "#dec193"),
      Worktrees: light() ? (hovered() ? "#145e91" : "#3e698a") : (hovered() ? "#b0dfff" : "#96c6e3"),
    }
    return calibrateColor(RGBA.fromHex(colors[props.label]), surface(), props.context.themeMode)
  })
  const count = createMemo(() => capsuleColors(surface(), props.context.themeMode, "neutral"))
  const shortcut = () => props.context.keymap.shortcuts(props.command).find(Boolean)
  return <box id={`nav-${props.command}`} width="100%" height={1} flexDirection="row" backgroundColor={background()} onSizeChange={function () { setCols(this.width) }}
    onMouseOver={() => setHovered(true)} onMouseOut={() => setHovered(false)} onMouseUp={(event) => { if (event.button === 0) props.onOpen() }}>
    <NavigationRow renderer={props.context.renderer} mode={props.context.themeMode} label={props.label} count={props.count}
      hovered={hovered()} panel={props.theme.background?.base} theme={surface()} accent={accent()} shortcut={shortcut()} cols={cols()}>
      {plain => <>
      <text flexShrink={0} fg={accent()}>{`${props.icon} `}</text>
      <text flexShrink={0} fg={hovered() ? accent() : surface().text.base}>{`${props.label.padEnd(9)} `}</text>
      <Capsule text={String(props.count)} rounded={rounded()} surface={background()} {...count()} />
      <box flexDirection="row" flexGrow={1} flexBasis={0} minWidth={0} marginLeft={1} justifyContent="flex-end" onSizeChange={function () { setWidth(this.width) }}>
        <Show when={shortcut()}>{(keys) => <ShortcutKeys context={props.context} theme={surface()} shortcut={keys()} maxWidth={width()} hovered={hovered()} plain={plain} />}</Show>
      </box>
      <text flexShrink={0} fg={hovered() ? accent() : surface().text.muted}> ›</text>
      </>}
    </NavigationRow>
  </box>
}
