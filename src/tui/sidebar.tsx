import type { Context } from "@opencode/plugin/tui/context"
import { For, Show, createEffect, createMemo, createSignal } from "solid-js"
import { trace } from "../shared/trace"
import { CapsuleRow, roundedCapsuleSupport } from "./capsule"
import { pixelCapsuleCols, type CapsuleAlign } from "./capsule-raster"
import { openDagDialog, openDagListDialog, openHomeRepoDialog, openProjectsDialog, openTeamDialog } from "./dialogs"
import { useDagData, useNow, useProjectsData, useTeamData } from "./hooks"
import { InlineMarkdownText } from "./inline-markdown.tsx"
import { NodeKeyHints } from "./keycaps"
import { AllFlowsEntry, HomeRepoEntry, ProjectsEntry, TeamEntry } from "./list-chrome"
import type { TeamResponse } from "../dag/rpc"
import { measureCellWidth, truncateCellWidth } from "./measure"
import { ModelIcon } from "./model-icon"
import { WorktreeIcon } from "./worktree-icon"
import { resolveModelFamily } from "./model-icons"
import { PixelCapsule, pixelCapsuleSupport } from "./pixel-capsule"
import { projectSummaryRows, sidebarProjectSummary, type ProjectMembershipKind, type ProjectSidebarSummary } from "./projects-view"
import { ReviewPill, reviewPillWidth } from "./review-pill"
import { RecentTail } from "./recent-tail"
import { trackSlotPresence, type SlotPresence } from "./presence"
import {
  calibrateColor, capsuleColors, describeNodeReview, detailMetaBackdrop, isActionableNode, kindMark,
  nodeActionHint, nodeLabelColor, nodeLiveGlyph, nodeStatusColor, partitionRuns, runComposerWorktree,
  runDisplayTitleParts, runLabelColor, runListClock, runProgressDisplay,
  runWorktreeGroup, runStatusColor, runStatusGlyph, sidebarActiveClock, sidebarActiveIndicator, sidebarCardBorderColor, worktreeIdentityColors,
  sidebarCollapsedSummary, sidebarRecentLayout, sidebarRecentModelFamilies, sidebarSurfaceTheme,
  sidebarVisibleNodes, toneColor, type CapsuleTone, type DagTheme, type DagViewNode, type DagViewRun,
} from "./view"

type SurfaceProps = { readonly context: Context; readonly theme: DagTheme }
type PillProps = SurfaceProps & { readonly rounded: boolean }
type CardProps = PillProps & { readonly run: DagViewRun; readonly now: number; readonly width: number; readonly open: (runID: string, nodeID?: string) => void }

function SidebarPill(props: PillProps & { readonly text: string; readonly icon?: string; readonly tone: CapsuleTone; readonly align?: CapsuleAlign; readonly onWidth?: (width: number) => void }) {
  const pixel = pixelCapsuleSupport(props.context.renderer)
  const [failed, setFailed] = createSignal(false)
  const fallback = () => measureCellWidth(props.text, props.context.renderer) + (props.icon ? 4 : 2)
  const width = createMemo(() => pixel().supported ? pixelCapsuleCols(props.text, props.icon, fallback(), pixel().cellWidth, pixel().cellHeight) : fallback())
  createEffect(() => props.onWidth?.(failed() ? fallback() : width()))
  return <PixelCapsule renderer={props.context.renderer} mode={props.context.themeMode} text={props.text} icon={props.icon}
    width={width()} fallbackWidth={fallback()} onFallbackChange={setFailed} rounded={props.rounded} align={props.align}
    surface={props.theme.background?.base} {...capsuleColors(props.theme, props.context.themeMode, props.tone)} />
}

function KindPill(props: PillProps & { readonly run: DagViewRun; readonly onWidth?: (width: number) => void }) {
  const observed = createMemo(() => !!props.run.observed)
  return <SidebarPill {...props} align="left" text={observed() ? "Calls" : "Flow"} icon={observed() ? "↳" : "◈"} tone={observed() ? "calls" : "flow"} />
}

function SidebarNode(props: SurfaceProps & { readonly node: DagViewNode; readonly width: number; readonly frame: number; readonly onOpen: () => void }) {
  const [hovered, setHovered] = createSignal(false)
  const background = () => hovered() ? detailMetaBackdrop(props.theme, props.context.themeMode) : props.theme.background?.base
  const theme = createMemo(() => sidebarSurfaceTheme(props.theme, props.context.themeMode, background()))
  const active = () => ["running", "starting"].includes(props.node.status) || isActionableNode(props.node)
  const hint = createMemo(() => nodeActionHint(props.node))
  const hintWidth = () => Math.max(8, props.width - 15)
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
    <Show when={hint()}><box marginLeft={1} flexShrink={0}><NodeKeyHints context={props.context} theme={theme()} width={hintWidth()} node={props.node} /></box></Show>
    <Show when={!hint() && review()}>{(info) => <text flexShrink={0} fg={toneColor(info().tone, theme(), props.context.themeMode)}>{` · ${info().badge}`}</text>}</Show>
    <Show when={(props.node.hostPrompts?.length ?? 0) > 1}><text flexShrink={0} fg={theme().text.feedback.warning.base}>{` [${props.node.hostPrompts!.length}]`}</text></Show>
    <Show when={props.node.kind !== "gate" && kindMark(props.node.kind)}>{(mark) => <text flexShrink={0} fg={theme().text.muted}>{` ${mark()}`}</text>}</Show>
  </box>
}

function SummaryStrip(props: PillProps & { readonly run: DagViewRun; readonly width: number; readonly recent?: boolean }) {
  const pixel = pixelCapsuleSupport(props.context.renderer)
  const [kind, setKind] = createSignal(props.run.observed ? 9 : 8)
  const [progress, setProgress] = createSignal(7)
  const [review, setReview] = createSignal(reviewPillWidth(props.run))
  const models = createMemo(() => props.recent ? sidebarRecentModelFamilies(props.run) : [])
  const gap = () => pixel().supported ? 0 : 1
  const layout = createMemo(() => sidebarRecentLayout(props.width, kind(), progress(), models().length, review(), pixel().supported))
  const icons = () => layout().icons
  return <box height={1} flexDirection="row">
    <box height={1} flexDirection="row" flexShrink={0} gap={gap()}>
      <KindPill context={props.context} theme={props.theme} rounded={props.rounded} run={props.run} onWidth={setKind} />
      <ReviewPill context={props.context} theme={props.theme} run={props.run} maxWidth={layout().reviewWidth} onWidth={setReview} />
    </box>
    <box flexGrow={1} />
    <Show when={props.recent} fallback={<SidebarPill context={props.context} theme={props.theme} rounded={props.rounded}
      align="right" {...runProgressDisplay(props.run)} onWidth={setProgress} />}>
      <RecentTail context={props.context} theme={props.theme} rounded={props.rounded} models={models().slice(0, icons())}
        progress={runProgressDisplay(props.run)} onWidth={setProgress} />
    </Show>
  </box>
}

function ActiveCard(props: CardProps) {
  const background = () => props.theme.background?.base
  const headerTheme = createMemo(() => sidebarSurfaceTheme(props.theme, props.context.themeMode, background()))
  const location = createMemo(() => runComposerWorktree(props.run))
  const set = createMemo(() => runWorktreeGroup(props.run))
  const visible = createMemo(() => sidebarVisibleNodes(props.run))
  const rounded = () => props.rounded
  const innerWidth = () => Math.max(0, props.width - 4)
  return <box id={`sidebar-active-${props.run.runID}`} flexDirection="column" border borderStyle="rounded" borderColor={sidebarCardBorderColor(props.run, props.theme, props.context.themeMode)}>
    <box flexDirection="column" backgroundColor={background()} paddingLeft={1} paddingRight={1}>
      <box height={1} flexDirection="row" gap={1}>
        <InlineMarkdownText flexGrow={1} flexShrink={1} minWidth={0} fg={headerTheme().text.base} bold theme={headerTheme()} mode={props.context.themeMode} parts={runDisplayTitleParts(props.run)} onMouseUp={(event) => { if (event.button === 0) props.open(props.run.runID) }} />
        <text flexShrink={0} fg={runStatusColor(props.run, headerTheme(), props.context.themeMode)}>{sidebarActiveClock(props.run, props.now)}</text>
      </box>
      <SummaryStrip context={props.context} theme={headerTheme()} rounded={props.rounded} run={props.run} width={innerWidth()} />
      <Show when={set()}>{(s) => <CapsuleRow width={innerWidth()} rounded={rounded()} mode={props.context.themeMode} labels={[
        { icon: "▦", text: s().text, surface: background(), ...worktreeIdentityColors(headerTheme(), props.context.themeMode, "set") },
        ...(s().branch ? [{ icon: "⎇", text: s().branch!, surface: background(), ...capsuleColors(headerTheme(), props.context.themeMode, "worktree") }] : []),
      ]} />}</Show>
      <Show when={!set() && location()}>{(shared) => <CapsuleRow width={innerWidth()} rounded={rounded()} labels={[
        { icon: "⎇", text: shared().branch, surface: background(), ...capsuleColors(headerTheme(), props.context.themeMode, "worktree") },
        ...(shared().reference && innerWidth() >= 24 ? [{ text: shared().reference!, surface: background(), ...capsuleColors(headerTheme(), props.context.themeMode, "reference") }] : []),
      ]} />}</Show>
    </box>
    <text height={1} wrapMode="none" fg={props.theme.border?.base ?? props.theme.text.muted}>{"─".repeat(Math.max(0, props.width - 2))}</text>
    <box flexDirection="column" paddingLeft={1} paddingRight={1}>
      <For each={visible().nodes}>{(node) => <SidebarNode context={props.context} theme={props.theme} width={innerWidth()} node={node} frame={Math.floor(props.now / 200)} onOpen={() => props.open(props.run.runID, node.id)} />}</For>
      <Show when={visible().hidden}><text height={1} fg={props.theme.text.muted} onMouseUp={(event) => { if (event.button === 0) props.open(props.run.runID) }}>{`+${visible().hidden} more`}</text></Show>
    </box>
  </box>
}

function RecentCard(props: CardProps) {
  const [hovered, setHovered] = createSignal(false)
  const background = () => hovered() ? detailMetaBackdrop(props.theme, props.context.themeMode) : props.theme.background?.base
  const theme = createMemo(() => sidebarSurfaceTheme(props.theme, props.context.themeMode, background()))
  return <box id={`sidebar-recent-${props.run.runID}`} height={2} backgroundColor={background()}
    onMouseOver={() => setHovered(true)} onMouseOut={() => setHovered(false)} onMouseUp={(event) => { if (event.button === 0) props.open(props.run.runID) }}>
    <box height={1} flexDirection="row">
      <text flexShrink={0} fg={runStatusColor(props.run, theme(), props.context.themeMode)}>{`${runStatusGlyph(props.run)} `}</text>
      <InlineMarkdownText flexGrow={1} flexShrink={1} minWidth={0} fg={runLabelColor(props.run, theme(), props.context.themeMode)} semantic theme={theme()} mode={props.context.themeMode} parts={runDisplayTitleParts(props.run)} />
      <text flexShrink={0} marginLeft={1} fg={theme().text.muted}>{runListClock(props.run, props.now, true)}</text>
    </box>
    <box height={1} paddingLeft={2}>
      <SummaryStrip context={props.context} theme={theme()} rounded={props.rounded} run={props.run} width={props.width - 2} recent />
    </box>
  </box>
}

const PROJECT_SUMMARY_LABEL_WIDTH = 9
const projectMarks = {
  joined: { label: "Joined", icon: "check-circle", glyph: "●" },
  inferred: { label: "Inferred", icon: "link", glyph: "◌" },
  focus: { label: "Focus", icon: "focus", glyph: "◆" },
} as const

function ProjectSummaryRow(props: SurfaceProps & {
  readonly kinds: readonly ProjectMembershipKind[]
  readonly id: string
  readonly title: string
  readonly width: number
  readonly onOpen: (selectedID?: string) => void
}) {
  const [hovered, setHovered] = createSignal(false)
  const background = () => hovered() ? detailMetaBackdrop(props.theme, props.context.themeMode) : props.theme.background?.base
  const rowTheme = createMemo(() => sidebarSurfaceTheme(props.theme, props.context.themeMode, background()))
  const accent = (kind: ProjectMembershipKind) => {
    const raw = kind === "joined"
      ? rowTheme().text.feedback.success.base
      : kind === "inferred"
        ? (rowTheme().text.feedback.info?.base ?? rowTheme().text.action.primary.base)
        : capsuleColors(rowTheme(), props.context.themeMode, "reference").fg
    return calibrateColor(raw, rowTheme(), props.context.themeMode)
  }
  const merged = props.kinds.length > 1
  const label = props.kinds.map(kind => projectMarks[kind].label).join(" + ")
  const labelWidth = () => !merged ? PROJECT_SUMMARY_LABEL_WIDTH : hovered() ? label.length + 1 : 1
  const title = createMemo(() => truncateCellWidth(props.title, props.width - 2 - 2 * props.kinds.length - labelWidth(), props.context.renderer))
  return (
    <box id={`sidebar-project-${props.kinds.join("-")}`} width="100%" height={1} flexDirection="row" paddingLeft={2}
      backgroundColor={background()}
      onMouseOver={() => setHovered(true)} onMouseOut={() => setHovered(false)}
      onMouseUp={(event) => { if (event.button === 0) props.onOpen(props.id) }}>
      <For each={props.kinds}>{kind => <WorktreeIcon kind={projectMarks[kind].icon} renderer={props.context.renderer}
        mode={props.context.themeMode} fg={accent(kind)} bg={background()} fallback={projectMarks[kind].glyph} />}</For>
      <text width={labelWidth()} flexShrink={0} wrapMode="none" fg={merged ? rowTheme().text.base : accent(props.kinds[0])}>{!merged || hovered() ? label : " "}</text>
      <text flexGrow={1} flexShrink={1} flexBasis={0} minWidth={0} wrapMode="none" fg={hovered() ? rowTheme().text.base : rowTheme().text.muted}>{title()}</text>
    </box>
  )
}

function ProjectSummaryRows(props: SurfaceProps & {
  readonly projects: ProjectSidebarSummary
  readonly width: number
  readonly onOpen: (selectedID?: string) => void
}) {
  const entries = createMemo(() => projectSummaryRows(props.projects))
  return (
    <For each={entries()}>{(entry) => (
      <ProjectSummaryRow context={props.context} theme={props.theme} width={props.width} {...entry} onOpen={props.onOpen} />
    )}</For>
  )
}

export function SidebarView(props: SurfaceProps & {
  readonly runs: readonly DagViewRun[]; readonly total: number; readonly now: number; readonly status: string; readonly error?: string
  readonly open: (runID: string, nodeID?: string) => void; readonly openList: () => void
  readonly homeRepo?: { readonly references: number }; readonly openHomeRepo?: () => void
  readonly projects?: ProjectSidebarSummary; readonly openProjects?: (selectedID?: string) => void
  readonly projectScopeUnavailable?: boolean
  readonly team?: TeamResponse["summary"]; readonly openTeam?: () => void
}) {
  const [folded, setFolded] = createSignal(false)
  const rounded = roundedCapsuleSupport(props.context.renderer)
  const [hovered, setHovered] = createSignal(false)
  const [width, setWidth] = createSignal(34)
  const theme = createMemo(() => sidebarSurfaceTheme(props.theme, props.context.themeMode))
  const headerTheme = createMemo(() => sidebarSurfaceTheme(theme(), props.context.themeMode, hovered() ? detailMetaBackdrop(props.theme, props.context.themeMode) : theme().background?.base))
  const groups = createMemo(() => partitionRuns(props.runs))
  const indicator = createMemo(() => sidebarActiveIndicator(props.runs))
  const workspace = () => !!props.projects || props.projectScopeUnavailable || (props.homeRepo?.references ?? 0) > 0
  return <box flexDirection="column" onSizeChange={function () { setWidth(this.width) }}>
    <box id="sidebar-header" width="100%" height={1} flexDirection="row" backgroundColor={headerTheme().background?.base}
      onMouseOver={() => setHovered(true)} onMouseOut={() => setHovered(false)} onMouseUp={(event) => { if (event.button === 0) setFolded(!folded()) }}>
      <text flexShrink={0} fg={headerTheme().text.muted}>{folded() ? "▶ " : "▼ "}</text>
      <text flexShrink={0} attributes={1} fg={headerTheme().text.base}>Iolaus</text>
      <Show when={folded()} fallback={<>
        <box flexGrow={1} />
        <Show when={indicator()}>
          {(display) => <SidebarPill context={props.context} theme={headerTheme()} rounded={rounded()} align="right" {...display()} />}
        </Show>
      </>}><text flexShrink={1} wrapMode="none" truncate fg={headerTheme().text.muted}>{` (${sidebarCollapsedSummary(props.runs, props.total)})`}</text></Show>
    </box>
    <Show when={!folded()}>
      <Show when={props.team}>{counts => <TeamEntry context={props.context} theme={theme()} done={counts().done} total={counts().total} onOpen={() => props.openTeam?.()} />}</Show>
      <Show when={props.status === "loading"}><text fg={theme().text.muted}>Loading flows...</text></Show>
      <Show when={props.status === "error"}><text fg={theme().text.feedback.error.base}>Flows unavailable: {props.error}</text></Show>
      <Show when={props.status === "ready" && !props.runs.length && !props.total && !props.team && !workspace()}><text fg={theme().text.muted}>No active flows</text></Show>
      <For each={groups().active}>{(run) => <ActiveCard context={props.context} theme={theme()} rounded={rounded()} run={run} now={props.now} width={width()} open={props.open} />}</For>
      <Show when={groups().finished.length}><text height={1} wrapMode="none" truncate flexShrink={0} fg={theme().text.faint}>{`RECENT ${"─".repeat(Math.max(0, width() - 7))}`}</text></Show>
      <For each={groups().finished.map(run => run.runID)}>{id =>
        <Show when={groups().finished.find(run => run.runID === id)}>{run =>
          <RecentCard context={props.context} theme={theme()} rounded={rounded()} run={run()} now={props.now} width={width()} open={props.open} />
        }</Show>
      }</For>
      <Show when={props.total > 0}><AllFlowsEntry context={props.context} theme={theme()} total={props.total} onOpen={props.openList} /></Show>
      <Show when={(props.total > 0 || props.team) && workspace()}><text height={1} wrapMode="none" fg={theme().text.faint}>{"─".repeat(width())}</text></Show>
      <Show when={props.projectScopeUnavailable}><ProjectsEntry context={props.context} theme={theme()} total="?" onOpen={() => props.openProjects?.()} /></Show>
      <Show when={props.projects}>{(projects) => <>
        <ProjectsEntry context={props.context} theme={theme()} total={projects().total} onOpen={() => props.openProjects?.()} />
        <ProjectSummaryRows projects={projects()} width={width()} context={props.context} theme={theme()} onOpen={id => props.openProjects?.(id)} />
      </>}</Show>
      <Show when={(props.homeRepo?.references ?? 0) > 0}><HomeRepoEntry context={props.context} theme={theme()} references={props.homeRepo!.references} onOpen={() => props.openHomeRepo?.()} /></Show>
    </Show>
  </box>
}

export function DagSidebar(props: { readonly sessionID: string; readonly context: Context; readonly presence: SlotPresence }) {
  trackSlotPresence(props.presence, () => props.sessionID, (sessionID, mounted) => trace(mounted ? "iolaus.tui.sidebar.mounted" : "iolaus.tui.sidebar.unmounted", { sessionID }))
  const { state, runs } = useDagData(props, false)
  const projects = useProjectsData(props, true)
  const team = useTeamData(props, true)
  const now = useNow(200)
  const theme = createMemo(() => ({ ...props.context.theme, background: { ...props.context.theme.background, base: props.context.theme.background.raised.base } }))
  return <SidebarView context={props.context} theme={theme()} runs={runs()} total={state().total} status={state().status} error={state().error} now={now()}
    homeRepo={state().homeRepo} openHomeRepo={() => openHomeRepoDialog(props.context, props.sessionID)}
    team={team.state().summary} openTeam={() => openTeamDialog(props.context, props.sessionID)}
    projects={sidebarProjectSummary(projects.state().view)} projectScopeUnavailable={projects.state().scopeUnavailable}
    openProjects={selectedID => openProjectsDialog(props.context, props.sessionID, { selectedID })}
    open={(runID, nodeID) => openDagDialog(props.context, props.sessionID, runID, nodeID)} openList={() => openDagListDialog(props.context, props.sessionID)} />
}
