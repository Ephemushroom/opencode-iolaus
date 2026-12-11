import type { Context } from "@opencode/plugin/tui/context"
import { For, Show, createEffect, createMemo, createSignal } from "solid-js"
import { trace } from "../shared/trace"
import { CapsuleRow, roundedCapsuleSupport } from "./capsule"
import { pixelCapsuleCols, type CapsuleAlign } from "./capsule-raster"
import { openDagDialog, openDagListDialog, openHomeRepoDialog } from "./dialogs"
import { useDagData, useNow } from "./hooks"
import { InlineMarkdownText } from "./inline-markdown.tsx"
import { AllFlowsEntry, HomeRepoEntry } from "./list-chrome"
import { measureCellWidth } from "./measure"
import { ModelIcon } from "./model-icon"
import { resolveModelFamily } from "./model-icons"
import { PixelCapsule, pixelCapsuleSupport } from "./pixel-capsule"
import { trackSlotPresence, type SlotPresence } from "./presence"
import {
  capsuleColors, describeNodeReview, detailMetaBackdrop, isActionableNode, kindMark,
  nodeActionHint, nodeLabelColor, nodeLiveGlyph, nodeStatusColor, partitionRuns, runComposerWorktree,
  runDialogReviewSummary, runDisplayTitleParts, runLabelColor, runListClock, runProgressDisplay,
  runSharedWorktreeSet, runStatusColor, runStatusGlyph, sidebarActiveClock, sidebarActiveIndicator, sidebarCardBorderColor,
  sidebarCollapsedSummary, sidebarRecentLayout, sidebarRecentModelFamilies, sidebarSurfaceTheme,
  sidebarVisibleNodes, toneColor, type CapsuleTone, type DagTheme, type DagViewNode, type DagViewRun,
} from "./view"

type SurfaceProps = { readonly context: Context; readonly theme: DagTheme }
type CardProps = SurfaceProps & { readonly run: DagViewRun; readonly now: number; readonly width: number; readonly open: (runID: string, nodeID?: string) => void }

function SidebarPill(props: SurfaceProps & { readonly text: string; readonly icon?: string; readonly tone: CapsuleTone; readonly align?: CapsuleAlign; readonly onWidth?: (width: number) => void }) {
  const pixel = pixelCapsuleSupport(props.context.renderer)
  const rounded = roundedCapsuleSupport(props.context.renderer)
  const [failed, setFailed] = createSignal(false)
  const fallback = () => measureCellWidth(props.text, props.context.renderer) + (props.icon ? 4 : 2)
  const width = createMemo(() => pixel().supported ? pixelCapsuleCols(props.text, props.icon, fallback(), pixel().cellWidth, pixel().cellHeight) : fallback())
  createEffect(() => props.onWidth?.(failed() ? fallback() : width()))
  return <PixelCapsule renderer={props.context.renderer} mode={props.context.themeMode} text={props.text} icon={props.icon}
    width={width()} fallbackWidth={fallback()} onFallbackChange={setFailed} rounded={rounded()} align={props.align}
    surface={props.theme.background?.base} {...capsuleColors(props.theme, props.context.themeMode, props.tone)} />
}

function KindPill(props: SurfaceProps & { readonly run: DagViewRun; readonly onWidth?: (width: number) => void }) {
  return <SidebarPill {...props} align="left" text={props.run.observed ? "Calls" : "Flow"} icon={props.run.observed ? "↳" : "◈"} tone={props.run.observed ? "calls" : "flow"} />
}

function SidebarNode(props: SurfaceProps & { readonly node: DagViewNode; readonly frame: number; readonly onOpen: () => void }) {
  const [hovered, setHovered] = createSignal(false)
  const background = () => hovered() ? detailMetaBackdrop(props.theme, props.context.themeMode) : props.theme.background?.base
  const theme = createMemo(() => sidebarSurfaceTheme(props.theme, props.context.themeMode, background()))
  const active = () => ["running", "starting"].includes(props.node.status) || isActionableNode(props.node)
  const review = () => ["pending", "ready"].includes(props.node.status) ? undefined : describeNodeReview(props.node, props.frame)
  const color = () => ["completed", "reused"].includes(props.node.status) && review()?.tone !== "error" ? theme().text.muted : nodeLabelColor(props.node, theme(), props.context.themeMode)
  return <box id={`sidebar-node-${props.node.id}`} height={1} flexDirection="row" backgroundColor={background()}
    onMouseOver={() => setHovered(true)} onMouseOut={() => setHovered(false)} onMouseUp={(event) => { if (event.button === 0) props.onOpen() }}>
    <text flexShrink={0} fg={nodeStatusColor(props.node, theme(), props.context.themeMode)}>{`${nodeLiveGlyph(props.node, props.frame)} `}</text>
    <box width={2} height={1} flexShrink={0}>
      <Show when={props.node.kind !== "gate" && resolveModelFamily(props.node.model)} fallback={<text fg={theme().text.muted}>{props.node.kind === "gate" ? "◇" : "·"}</text>}>
        <ModelIcon model={props.node.model} renderer={props.context.renderer} theme={theme()} mode={props.context.themeMode} />
      </Show>
    </box>
    <InlineMarkdownText flexGrow={1} flexShrink={1} minWidth={0} bold={active()} semantic fg={color()} theme={theme()} mode={props.context.themeMode} parts={[{ text: props.node.title ?? props.node.id, markdown: props.node.title !== undefined }]} />
    <Show when={nodeActionHint(props.node)}>{(hint) => <text flexShrink={0} fg={nodeStatusColor(props.node, theme(), props.context.themeMode)}>{` ${hint().label}`}</text>}</Show>
    <Show when={review()}>{(info) => <text flexShrink={0} fg={toneColor(info().tone, theme(), props.context.themeMode)}>{` · ${info().badge}`}</text>}</Show>
    <Show when={(props.node.hostPrompts?.length ?? 0) > 1}><text flexShrink={0} fg={theme().text.feedback.warning.base}>{` [${props.node.hostPrompts!.length}]`}</text></Show>
    <Show when={props.node.kind !== "gate" && kindMark(props.node.kind)}>{(mark) => <text flexShrink={0} fg={theme().text.muted}>{` ${mark()}`}</text>}</Show>
  </box>
}

function ActiveCard(props: CardProps) {
  const background = () => props.theme.background?.base
  const headerTheme = createMemo(() => sidebarSurfaceTheme(props.theme, props.context.themeMode, background()))
  const pixel = pixelCapsuleSupport(props.context.renderer)
  const location = createMemo(() => runComposerWorktree(props.run))
  const set = createMemo(() => runSharedWorktreeSet(props.run))
  const review = createMemo(() => runDialogReviewSummary(props.run))
  const visible = createMemo(() => sidebarVisibleNodes(props.run))
  const rounded = roundedCapsuleSupport(props.context.renderer)
  const innerWidth = () => Math.max(0, props.width - 4)
  return <box id={`sidebar-active-${props.run.runID}`} flexDirection="column" marginTop={1} border borderStyle="rounded" borderColor={sidebarCardBorderColor(props.run, props.theme, props.context.themeMode)}>
    <box flexDirection="column" backgroundColor={background()} paddingLeft={1} paddingRight={1}>
      <box height={1} flexDirection="row" gap={pixel().supported ? 0 : 1}>
        <KindPill context={props.context} theme={headerTheme()} run={props.run} />
        <SidebarPill context={props.context} theme={headerTheme()} align="left" {...runProgressDisplay(props.run)} />
        <text marginLeft={pixel().supported ? 1 : 0} flexGrow={1} flexShrink={1} minWidth={0} wrapMode="none" truncate textAlign="right" fg={runStatusColor(props.run, headerTheme(), props.context.themeMode)}>{sidebarActiveClock(props.run, props.now)}</text>
      </box>
      <InlineMarkdownText height={1} fg={headerTheme().text.base} bold theme={headerTheme()} mode={props.context.themeMode} parts={runDisplayTitleParts(props.run)} onMouseUp={(event) => { if (event.button === 0) props.open(props.run.runID) }} />
      <Show when={set()}>{(s) => <CapsuleRow width={innerWidth()} rounded={rounded()} labels={[
        { text: `set:${s().set}`, surface: background(), ...capsuleColors(headerTheme(), props.context.themeMode, "reference") },
        ...(s().branch ? [{ icon: "⎇", text: s().branch!, surface: background(), ...capsuleColors(headerTheme(), props.context.themeMode, "worktree") }] : []),
      ]} />}</Show>
      <Show when={!set() && location()}>{(shared) => <CapsuleRow width={innerWidth()} rounded={rounded()} labels={[
        { icon: "⎇", text: shared().branch, surface: background(), ...capsuleColors(headerTheme(), props.context.themeMode, "worktree") },
        ...(shared().reference && innerWidth() >= 24 ? [{ text: shared().reference!, surface: background(), ...capsuleColors(headerTheme(), props.context.themeMode, "reference") }] : []),
      ]} />}</Show>
      <Show when={review()}>{(summary) => <text height={1} wrapMode="none" truncate fg={toneColor(summary().tone, headerTheme(), props.context.themeMode)}>{summary().label}</text>}</Show>
    </box>
    <text height={1} wrapMode="none" fg={props.theme.border?.base ?? props.theme.text.muted}>{"─".repeat(Math.max(0, props.width - 2))}</text>
    <box flexDirection="column" paddingLeft={1} paddingRight={1}>
      <For each={visible().nodes}>{(node) => <SidebarNode context={props.context} theme={props.theme} node={node} frame={Math.floor(props.now / 200)} onOpen={() => props.open(props.run.runID, node.id)} />}</For>
      <Show when={visible().hidden}><text height={1} fg={props.theme.text.muted} onMouseUp={(event) => { if (event.button === 0) props.open(props.run.runID) }}>{`+${visible().hidden} more`}</text></Show>
    </box>
  </box>
}

function RecentCard(props: CardProps & { readonly marginTop: number }) {
  const pixel = pixelCapsuleSupport(props.context.renderer)
  const [hovered, setHovered] = createSignal(false)
  const [kindWidth, setKindWidth] = createSignal(props.run.observed ? 9 : 8)
  const [progressWidth, setProgressWidth] = createSignal(7)
  const background = () => hovered() ? detailMetaBackdrop(props.theme, props.context.themeMode) : props.theme.background?.base
  const theme = createMemo(() => sidebarSurfaceTheme(props.theme, props.context.themeMode, background()))
  const review = createMemo(() => runDialogReviewSummary(props.run))
  const models = createMemo(() => sidebarRecentModelFamilies(props.run))
  const layout = createMemo(() => sidebarRecentLayout(props.width, kindWidth(), progressWidth(), models().length, Boolean(review()), pixel().supported))
  return <box id={`sidebar-recent-${props.run.runID}`} height={2} marginTop={props.marginTop} backgroundColor={background()}
    onMouseOver={() => setHovered(true)} onMouseOut={() => setHovered(false)} onMouseUp={(event) => { if (event.button === 0) props.open(props.run.runID) }}>
    <box height={1} flexDirection="row">
      <text flexShrink={0} fg={runStatusColor(props.run, theme(), props.context.themeMode)}>{`${runStatusGlyph(props.run)} `}</text>
      <InlineMarkdownText flexGrow={1} flexShrink={1} minWidth={0} fg={runLabelColor(props.run, theme(), props.context.themeMode)} semantic theme={theme()} mode={props.context.themeMode} parts={runDisplayTitleParts(props.run)} />
      <text flexShrink={0} marginLeft={1} fg={theme().text.muted}>{runListClock(props.run, props.now, true)}</text>
    </box>
    <box height={1} flexDirection="row" paddingLeft={2}>
      <box height={1} flexDirection="row" flexShrink={0} gap={pixel().supported ? 0 : 1}>
        <KindPill context={props.context} theme={theme()} run={props.run} onWidth={setKindWidth} />
        <SidebarPill context={props.context} theme={theme()} align="left" {...runProgressDisplay(props.run)} onWidth={setProgressWidth} />
      </box>
      <box height={1} marginLeft={1} flexGrow={1} flexShrink={1} minWidth={0}>
        <Show when={review()}>{(summary) => <text wrapMode="none" truncate fg={toneColor(summary().tone, theme(), props.context.themeMode)}>{summary().shortLabel}</text>}</Show>
      </box>
      <Show when={layout().icons}><box flexDirection="row" height={1} marginLeft={1} width={layout().icons * 2} flexShrink={0}>
        <For each={models().slice(0, layout().icons)}>{(model) => <box width={2} height={1}><ModelIcon model={model} renderer={props.context.renderer} theme={theme()} mode={props.context.themeMode} /></box>}</For>
      </box></Show>
    </box>
  </box>
}

export function SidebarView(props: SurfaceProps & {
  readonly runs: readonly DagViewRun[]; readonly total: number; readonly now: number; readonly status: string; readonly error?: string
  readonly open: (runID: string, nodeID?: string) => void; readonly openList: () => void
  readonly homeRepo?: { readonly references: number }; readonly openHomeRepo?: () => void
}) {
  const [folded, setFolded] = createSignal(false)
  const [hovered, setHovered] = createSignal(false)
  const [width, setWidth] = createSignal(34)
  const theme = createMemo(() => sidebarSurfaceTheme(props.theme, props.context.themeMode))
  const headerTheme = createMemo(() => sidebarSurfaceTheme(theme(), props.context.themeMode, hovered() ? detailMetaBackdrop(props.theme, props.context.themeMode) : theme().background?.base))
  const groups = createMemo(() => partitionRuns(props.runs))
  const indicator = createMemo(() => sidebarActiveIndicator(props.runs))
  return <box flexDirection="column" onSizeChange={function () { setWidth(this.width) }}>
    <box id="sidebar-header" width="100%" height={1} flexDirection="row" backgroundColor={headerTheme().background?.base}
      onMouseOver={() => setHovered(true)} onMouseOut={() => setHovered(false)} onMouseUp={(event) => { if (event.button === 0) setFolded(!folded()) }}>
      <text flexShrink={0} fg={headerTheme().text.muted}>{folded() ? "▶ " : "▼ "}</text>
      <text flexShrink={0} attributes={1} fg={headerTheme().text.base}>Iolaus</text>
      <Show when={folded()} fallback={<>
        <box flexGrow={1} />
        <Show when={indicator()} fallback={<Show when={props.total > 0}><text fg={headerTheme().text.muted}>{props.total}</text></Show>}>
          {(display) => <SidebarPill context={props.context} theme={headerTheme()} align="right" {...display()} />}
        </Show>
      </>}><text flexShrink={1} wrapMode="none" truncate fg={headerTheme().text.muted}>{` (${sidebarCollapsedSummary(props.runs, props.total)})`}</text></Show>
    </box>
    <Show when={!folded()}>
      <Show when={props.status === "loading"}><text fg={theme().text.muted}>Loading flows...</text></Show>
      <Show when={props.status === "error"}><text fg={theme().text.feedback.error.base}>Flows unavailable: {props.error}</text></Show>
      <Show when={props.status === "ready" && !props.runs.length}><text fg={theme().text.muted}>No active flows</text></Show>
      <For each={groups().active}>{(run) => <ActiveCard context={props.context} theme={theme()} run={run} now={props.now} width={width()} open={props.open} />}</For>
      <Show when={groups().finished.length}><text marginTop={1} height={1} wrapMode="none" truncate flexShrink={0} fg={theme().text.faint}>{`RECENT ${"─".repeat(Math.max(0, width() - 7))}`}</text></Show>
      <For each={groups().finished}>{(run, index) => <RecentCard marginTop={index() > 0 ? 1 : 0} context={props.context} theme={theme()} run={run} now={props.now} width={width()} open={props.open} />}</For>
      <Show when={props.total > 0}><box marginTop={1}><AllFlowsEntry context={props.context} theme={theme()} total={props.total} onOpen={props.openList} /></box></Show>
      <Show when={(props.homeRepo?.references ?? 0) > 0}><box marginTop={1}><HomeRepoEntry context={props.context} theme={theme()} references={props.homeRepo!.references} onOpen={() => props.openHomeRepo?.()} /></box></Show>
    </Show>
  </box>
}

export function DagSidebar(props: { readonly sessionID: string; readonly context: Context; readonly presence: SlotPresence }) {
  trackSlotPresence(props.presence, () => props.sessionID, (sessionID, mounted) => trace(mounted ? "iolaus.tui.sidebar.mounted" : "iolaus.tui.sidebar.unmounted", { sessionID }))
  const { state, runs } = useDagData(props, false)
  const now = useNow(200)
  const theme = createMemo(() => ({ ...props.context.theme, background: { ...props.context.theme.background, base: props.context.theme.background.raised.base } }))
  return <SidebarView context={props.context} theme={theme()} runs={runs()} total={state().total} status={state().status} error={state().error} now={now()}
    homeRepo={state().homeRepo} openHomeRepo={() => openHomeRepoDialog(props.context, props.sessionID)}
    open={(runID, nodeID) => openDagDialog(props.context, props.sessionID, runID, nodeID)} openList={() => openDagListDialog(props.context, props.sessionID)} />
}
