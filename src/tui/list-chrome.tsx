import type { Context } from "@opencode/plugin/tui/context"
import { For, Show, createMemo, createSignal } from "solid-js"
import { Capsule, roundedCapsuleSupport } from "./capsule"
import { measureCellWidth } from "./measure"
import { ModelIcon } from "./model-icon"
import { PixelCapsule, pixelCapsuleSupport } from "./pixel-capsule"
import { pixelCapsuleCols } from "./capsule-raster"
import { InlineMarkdownText } from "./inline-markdown.tsx"
import {
  calibrateColor, calibratedTheme, capsuleColors, detailChipColors, detailMetaBackdrop, isActiveRun,
  runDisplayTitle, runDisplayTitleParts, runListAgents, runListClock, runListCounts, runLabelColor, runProgressDisplay,
  runStatusColor, runStatusGlyph, type DagTheme, type DagViewRun, type RunListFilter,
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
  const suffix = () => props.width >= 100 && props.run.observedBatch && !runDisplayTitle(props.run).includes(props.run.observedBatch.id.slice(-8))
    ? ` · ${props.run.observedBatch.id.slice(-8)}` : ""
  return <box id={`dag-list-run-${props.run.runID}`} ref={(row) => { if (!props.context.renderer.nativeScene) row.getLayout() }} flexDirection="column" width="100%" height={2} flexShrink={0} backgroundColor={background()}
    onMouseUp={(event) => { if (event.button === 0) { props.onSelect(); props.onOpen() } }}>
    <box flexDirection="row" width="100%" height={1}>
      <text flexShrink={0} fg={rowTheme().text.action.primary.base} attributes={1}>{props.selected ? "› " : "  "}</text>
      <text flexShrink={0} fg={runStatusColor(props.run, rowTheme(), props.context.themeMode)}>{`${runStatusGlyph(props.run, Math.floor(props.now / 200))} `}</text>
      <PixelCapsule renderer={props.context.renderer} mode={props.context.themeMode} icon={kindIcon()} text={kindText()}
        width={badgeWidth(kindText(), kindIcon(), kindTextWidth())} fallbackWidth={kindTextWidth()} rounded={props.rounded} surface={background()} {...capsuleColors(rowTheme(), props.context.themeMode, kind())} />
      <box flexDirection="row" flexGrow={1} flexShrink={1} flexBasis={0} minWidth={0} marginLeft={1} marginRight={1}>
        <InlineMarkdownText flexShrink={1} minWidth={0} bold={props.selected} fg={runLabelColor(props.run, rowTheme(), props.context.themeMode)} semantic={runLabelColor(props.run, rowTheme(), props.context.themeMode) !== rowTheme().text.base} theme={rowTheme()} mode={props.context.themeMode} parts={runDisplayTitleParts(props.run)} />
        <Show when={suffix()}><text flexShrink={0} fg={rowTheme().text.faint ?? rowTheme().text.muted}>{suffix()}</text></Show>
      </box>
      <PixelCapsule renderer={props.context.renderer} mode={props.context.themeMode} icon={progress().icon} text={progress().text} width={badgeWidth(progress().text, progress().icon, progressTextWidth())} fallbackWidth={progressTextWidth()} rounded={props.rounded}
        surface={background()} {...capsuleColors(rowTheme(), props.context.themeMode, progress().tone)} />
      <text width={props.width < 70 ? 9 : 14} marginLeft={1} flexShrink={0} wrapMode="none" truncate textAlign="right"
        fg={isActiveRun(props.run) ? runStatusColor(props.run, rowTheme(), props.context.themeMode) : rowTheme().text.muted}>
        {runListClock(props.run, props.now, props.width < 70)}
      </text>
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

export function AllFlowsBack(props: { readonly context: Context; readonly theme: DagTheme; readonly onBack: () => void }) {
  const rounded = roundedCapsuleSupport(props.context.renderer)
  const [hovered, setHovered] = createSignal(false)
  const colors = () => detailChipColors(props.theme, props.context.themeMode, hovered() ? "collapseHover" : "close")
  return <Capsule icon="‹" text="All flows" rounded={rounded()} width={13} surface={props.theme.background?.base} {...colors()}
    onMouseOver={() => setHovered(true)} onMouseOut={() => setHovered(false)}
    onMouseUp={(event) => { if (event.button === 0) props.onBack() }} />
}

export function AllFlowsEntry(props: { readonly context: Context; readonly theme: DagTheme; readonly total: number; readonly onOpen: () => void }) {
  const [hovered, setHovered] = createSignal(false)
  const entryTheme = () => ({ ...props.theme, background: props.theme.background ? { base: props.theme.background.base, raised: { base: props.theme.background.base } } : undefined })
  const colors = () => detailChipColors(entryTheme(), props.context.themeMode, hovered() ? "collapseHover" : "close")
  const surface = () => ({ ...props.theme, background: { base: colors().bg } })
  const secondary = () => calibrateColor(props.theme.text.muted, surface(), props.context.themeMode)
  return <box width="100%" height={1} flexDirection="row" justifyContent="space-between" paddingLeft={1} paddingRight={1} backgroundColor={colors().bg}
    onMouseOver={() => setHovered(true)} onMouseOut={() => setHovered(false)} onMouseUp={(event) => { if (event.button === 0) props.onOpen() }}>
    <box flexDirection="row" flexShrink={1} minWidth={0}>
      <text flexShrink={0} fg={calibrateColor(capsuleColors(surface(), props.context.themeMode, "flow").iconFg!, surface(), props.context.themeMode)}>◈ </text>
      <text flexShrink={0} fg={calibrateColor(props.theme.text.base, surface(), props.context.themeMode)}>All flows </text>
      <text flexShrink={1} wrapMode="none" truncate fg={secondary()}>{props.total}</text>
    </box>
    <text flexShrink={0} marginLeft={1} fg={secondary()}>{`${props.context.keymap.shortcuts("iolaus.dag.show").find(Boolean) ?? ""} ›`.trim()}</text>
  </box>
}

export function HomeRepoEntry(props: {
  readonly context: Context
  readonly theme: DagTheme
  readonly references: number
  readonly onOpen: () => void
}) {
  const [hovered, setHovered] = createSignal(false)
  const entryTheme = () => ({ ...props.theme, background: props.theme.background ? { base: props.theme.background.base, raised: { base: props.theme.background.base } } : undefined })
  const colors = () => detailChipColors(entryTheme(), props.context.themeMode, hovered() ? "collapseHover" : "close")
  const surface = () => ({ ...props.theme, background: { base: colors().bg } })
  const secondary = () => calibrateColor(props.theme.text.muted, surface(), props.context.themeMode)
  return <box width="100%" height={1} flexDirection="row" justifyContent="space-between" paddingLeft={1} paddingRight={1} backgroundColor={colors().bg}
    onMouseOver={() => setHovered(true)} onMouseOut={() => setHovered(false)} onMouseUp={(event) => { if (event.button === 0) props.onOpen() }}>
    <box flexDirection="row" flexShrink={1} minWidth={0}>
      <text flexShrink={0} fg={calibrateColor(capsuleColors(surface(), props.context.themeMode, "worktree").iconFg!, surface(), props.context.themeMode)}>⎇ </text>
      <text flexShrink={0} fg={calibrateColor(props.theme.text.base, surface(), props.context.themeMode)}>Worktrees </text>
      <text flexShrink={1} wrapMode="none" truncate fg={secondary()}>{props.references}</text>
    </box>
    <text flexShrink={0} marginLeft={1} fg={secondary()}>{`${props.context.keymap.shortcuts("iolaus.homerepo.show").find(Boolean) ?? ""} ›`.trim()}</text>
  </box>
}
