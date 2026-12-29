import { usePlugin } from "@opencode/plugin/tui"
import type { BoxRenderable } from "@opentui/core"
import { onResize } from "@opentui/solid"
import { Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js"
import { trace } from "../shared/trace"
import { Capsule, roundedCapsuleSupport } from "./capsule"
import { useDialogActions } from "./dialog-actions"
import { FlowGraph, type FlowGraphHandle } from "./flow-graph"
import { useDagData, useNow, useWideDialog } from "./hooks"
import { IconButton } from "./icon-button"
import { KeyHints } from "./keycaps"
import { approvalHint, selectHint, pageHint, promptHint, replyHint, type Hint } from "./keycap-layout"
import { AllFlowsBack } from "./list-chrome"
import { SPLIT_GAP, detailLayout, dialogBodyHeight, dialogWidth } from "./layout"
import { NodeDetails, type NodeDetailsHandle } from "./node-details"
import { measureCellWidth } from "./measure"
import { RunHeader, measureRunHeader } from "./run-header"
import { pixelCapsuleSupport } from "./pixel-capsule"
import { pixelCapsuleCols } from "./capsule-raster"
import { InlineMarkdownText } from "./inline-markdown.tsx"
import {
  calibratedTheme, capsuleColors, defaultDetailTab, detailChipColors, dialogNodes, isActionableNode,
  resolveDetailTab, runDialogAlertColor, runDoingSummaryParts, showRunDoingSummary, type DetailTab,
} from "./view"

export function DagDialog(props: {
  readonly sessionID: string
  readonly runID: string
  readonly nodeID?: string
  readonly initialDetailOpen?: boolean
  readonly onBack?: () => void
  readonly onTeam?: () => void
  readonly backLabel?: string
  readonly backAction?: string
}) {
  const context = usePlugin()
  const pixel = pixelCapsuleSupport(context.renderer)
  const [kindFailed, setKindFailed] = createSignal(false)
  const theme = createMemo(() => calibratedTheme(context.theme.surface?.("dialog") ?? context.theme, context.themeMode))
  const chips = createMemo(() => ({
    error: detailChipColors(theme(), context.themeMode, "error"),
    close: detailChipColors(theme(), context.themeMode, "close"),
  }))
  const { rpc, target, state, refresh, runs } = useDagData({ context, sessionID: props.sessionID, runID: props.runID })
  const run = createMemo(() => runs().find((run) => run.runID === props.runID))
  const showTeam = () => Boolean(run()?.managed && props.onTeam)
  const rounded = roundedCapsuleSupport(context.renderer)
  const [teamHover, setTeamHover] = createSignal(false)
  const nodes = createMemo(() => { const value = run(); return value ? dialogNodes(value) : [] })
  const [selected, setSelected] = createSignal(props.nodeID)
  const current = createMemo(() => nodes().find((node) => node.id === selected()))
  const [detailOpen, setDetailOpen] = createSignal(props.initialDetailOpen ?? Boolean(props.nodeID))
  const [detailTab, setDetailTab] = createSignal<DetailTab>(defaultDetailTab(current()))
  const [tabPinned, setTabPinned] = createSignal(false)
  const activeTab = createMemo(() => resolveDetailTab(current(), detailTab()))
  const canSwitchTab = createMemo(() => Boolean(current()?.result && current()?.task))
  const [focused, setFocused] = createSignal(false)
  const [contentWidth, setContentWidth] = createSignal(Math.max(40, dialogWidth(context.renderer.width) - 2))
  const [height, setHeight] = createSignal(context.renderer.height)
  const [graphContent, setGraphContent] = createSignal(6)
  const now = useNow(200)
  const frame = () => Math.floor(now() / 200)
  let panel: BoxRenderable | undefined
  let graph: FlowGraphHandle | undefined
  let detail: NodeDetailsHandle | undefined
  const layout = createMemo(() => detailLayout(contentWidth(), detailOpen()))
  const headerLayout = createMemo(() => {
    const value = run()
    if (!value) return undefined
    const textWidth = value.observed ? 9 : 8
    const kindWidth = pixel().supported && !kindFailed()
      ? pixelCapsuleCols(value.observed ? "Calls" : "Flow", value.observed ? "↳" : "◈", textWidth, pixel().cellWidth, pixel().cellHeight) : textWidth
    return measureRunHeader(value, contentWidth(), now(), (text) => measureCellWidth(text, context.renderer), kindWidth)
  })
  const chromeRows = () => 9 - (headerLayout()?.singleRow ? 1 : 0) + (run() && showRunDoingSummary(run()!) ? 1 : 0) + (state().status === "loading" ? 1 : 0) + (state().status === "error" ? 1 : 0)
  const maxBody = createMemo(() => dialogBodyHeight(height(), chromeRows()))
  const bodyHeight = createMemo(() => detailOpen() ? maxBody() : Math.min(maxBody(), Math.max(6, graphContent())))
  const close = () => context.ui.dialog.clear()
  const actions = useDialogActions({
    context, sessionID: props.sessionID, runID: props.runID, run, current, detailOpen, rpc, target, refresh,
    renderDialog: (runID, nodeID, openDetail) => <DagDialog sessionID={props.sessionID} runID={runID} nodeID={nodeID} initialDetailOpen={openDetail} onBack={props.onBack} onTeam={props.onTeam} backLabel={props.backLabel} backAction={props.backAction} />,
  })
  const { busy, open, waiting, answerable, hasPendingPrompt, hasSession, cancellable, decide, replyToQuestion, handleHostPrompt } = actions

  createEffect(on(nodes, (items) => {
    if (!run() || items.some((node) => node.id === selected())) return
    setSelected((items.find(isActionableNode) ?? items.find((node) => node.status === "running" || node.status === "starting") ?? items[0])?.id)
  }))
  createEffect(on(selected, () => {
    setTabPinned(false)
    setDetailTab(defaultDetailTab(current()))
  }))
  createEffect(on(() => Boolean(current()?.result), (hasResult) => {
    if (!tabPinned()) setDetailTab(hasResult ? "result" : "task")
  }))
  useWideDialog(context, () => panel)
  onResize((_width, height) => {
    setHeight(height)
    if (panel && panel.width > 2) setContentWidth(panel.width - 2)
  })
  onMount(() => {
    context.ui.dialog.set({ size: "xlarge", centered: true })
    const onFocused = () => setFocused(true)
    const onBlurred = () => setFocused(false)
    panel?.on("focused", onFocused)
    panel?.on("blurred", onBlurred)
    setFocused(Boolean(panel?.focused))
    panel?.focus()
    onCleanup(() => {
      panel?.off("focused", onFocused)
      panel?.off("blurred", onBlurred)
    })
  })
  onCleanup(() => trace("iolaus.tui.dialog.closed", { sessionID: props.sessionID, runID: props.runID }))

  const move = (delta: number) => {
    const items = nodes()
    const index = items.findIndex((node) => node.id === selected())
    setSelected(items[Math.min(items.length - 1, Math.max(0, index + delta))]?.id)
  }
  const selectTab = (tab: DetailTab) => {
    setDetailTab(tab)
    setTabPinned(true)
    detail?.resetScroll()
  }
  const toggleDetailTab = () => {
    if (!canSwitchTab()) return
    selectTab(activeTab() === "result" ? "task" : "result")
  }

  context.keymap.layer(() => ({
    mode: "global",
    target: () => panel,
    enabled: focused(),
    priority: 10,
    commands: [
      { id: "iolaus.dag.down", title: "Iolaus Flow: next node", bind: "j,down", run: () => move(1) },
      { id: "iolaus.dag.up", title: "Iolaus Flow: previous node", bind: "k,up", run: () => move(-1) },
      { id: "iolaus.dag.details.open", title: "Iolaus Flow: open node details", bind: "return,space", enabled: () => !detailOpen() && Boolean(current()), run: () => setDetailOpen(true) },
      { id: "iolaus.dag.details.toggle", title: "Iolaus Flow: toggle node details", bind: "d", enabled: () => Boolean(current()), run: () => setDetailOpen((value) => !value) },
      { id: "iolaus.dag.open", title: "Iolaus Flow: open agent session", bind: "o", run: open },
      { id: "iolaus.dag.details.session", title: "Iolaus Flow: enter agent session", bind: "return", enabled: () => detailOpen() && hasSession(), run: open },
      { id: "iolaus.dag.tab", title: "Iolaus Flow: switch result and task", bind: "t", enabled: () => detailOpen() && canSwitchTab(), run: toggleDetailTab },
      { id: "iolaus.dag.team", title: "Iolaus Flow: open Team dashboard", bind: "g", enabled: showTeam, run: () => props.onTeam?.() },
      {
        id: "iolaus.dag.back",
        title: "Iolaus Flow: back",
        bind: "backspace,h,left",
        enabled: () => (detailOpen() && layout().mode === "page") || Boolean(props.onBack),
        run: () => {
          if (detailOpen() && layout().mode === "page") setDetailOpen(false)
          else props.onBack?.()
        },
      },
      { id: "iolaus.dag.reply", title: "Iolaus Flow: reply to agent question", bind: "i", enabled: answerable, run: () => void replyToQuestion() },
      { id: "iolaus.dag.prompt", title: "Iolaus Flow: handle host prompt", bind: "p", enabled: hasPendingPrompt, run: () => void handleHostPrompt() },
      { id: "iolaus.dag.approve", title: "Iolaus Flow: approve gate", bind: "a", enabled: waiting, run: () => void decide("approve") },
      { id: "iolaus.dag.reject", title: "Iolaus Flow: reject gate", bind: "r", enabled: waiting, run: () => void decide("reject") },
      { id: "iolaus.dag.cancel", title: "Iolaus Flow: cancel flow", bind: "c", enabled: cancellable, run: () => void decide("cancel") },
      { bind: "pageup", run: () => { if (detailOpen()) detail?.scrollPage(-1); else graph?.scrollPage(-1) } },
      { bind: "pagedown", run: () => { if (detailOpen()) detail?.scrollPage(1); else graph?.scrollPage(1) } },
      { bind: "escape", run: () => { if (detailOpen()) setDetailOpen(false); else close() } },
    ],
  }))

  const footerHints = () => {
    const parts: Hint[] = current() ? [selectHint(detailOpen() ? "node" : "select")] : []
    if (!detailOpen() && current()) parts.push({ keys: ["Enter"], aliases: [["Space"], ["d"]], action: "details", priority: 1 })
    if (detailOpen() && canSwitchTab()) parts.push({ keys: ["t"], action: "result/task", priority: 1 })
    if (hasSession()) parts.push(detailOpen() ? { keys: ["Enter"], aliases: [["o"]], action: "session", priority: 1 }
      : { keys: ["o"], action: "session", priority: 1 })
    if (answerable()) parts.push(replyHint)
    if (hasPendingPrompt()) parts.push(promptHint)
    if (waiting()) parts.push(approvalHint)
    if (showTeam()) parts.push({ keys: ["g"], action: "team", priority: 2 })
    if (cancellable()) parts.push({ keys: ["c"], action: "cancel", priority: 3 })
    const page = detailOpen() && layout().mode === "page"
    if (page || props.onBack) parts.push({ keys: ["Bksp"], aliases: [["h"], ["←"]], action: page ? "graph" : props.backAction ?? "list", priority: 2 })
    parts.push(pageHint())
    return parts
  }

  return (
    <box ref={(value) => { panel = value }} focusable flexDirection="column" paddingLeft={1} paddingRight={1} paddingBottom={1}
      onMouseDown={(event) => { if (event.button === 0) { panel?.focus(); event.preventDefault?.() } }}
      onSizeChange={function () { setContentWidth(Math.max(0, this.width - 2)) }}>
      <box flexDirection="row" justifyContent="space-between" width="100%">
        <Show when={props.onBack} fallback={<box />}>
          <AllFlowsBack context={context} theme={theme()} label={props.backLabel} onBack={() => props.onBack?.()} />
        </Show>
        <box flexDirection="row" flexShrink={0}>
          <Show when={showTeam()}>
            <Capsule icon="◈" text={contentWidth() >= 42 ? "Team dashboard" : "Team"} rounded={rounded()} surface={theme().background?.base}
              {...(teamHover() ? detailChipColors(theme(), context.themeMode, "collapseHover") : capsuleColors(theme(), context.themeMode, "flow"))}
              onMouseOver={() => setTeamHover(true)} onMouseOut={() => setTeamHover(false)}
              onMouseUp={event => { if (event.button === 0) props.onTeam?.() }} />
          </Show>
          <IconButton kind="close" renderer={context.renderer} theme={theme()} mode={context.themeMode} idle={chips().close} hover={chips().error} marginLeft={2} onPress={close} />
        </box>
      </box>
      <text height={1} flexShrink={0} wrapMode="none" truncate fg={theme().border?.base ?? theme().text.muted}>{"─".repeat(Math.max(0, contentWidth()))}</text>
      <Show when={run()} fallback={<text fg={theme().text.base} attributes={1}>Flow</text>}>
        {(value) => <RunHeader run={value()} context={context} theme={theme()} now={now()} layout={headerLayout()!} onKindFallbackChange={setKindFailed} />}
      </Show>
      <Show when={state().status === "loading"}><text fg={theme().text.muted}>Loading flow...</text></Show>
      <Show when={state().status === "error"}><text fg={theme().text.feedback.error.base}>{state().error}</text></Show>
      <Show when={state().status === "ready" && !run()}><text fg={theme().text.muted}>This flow is no longer available.</text></Show>
      <Show when={run()}>{(value) => {
        return <>
        <Show when={showRunDoingSummary(value())}><box flexDirection="row" width="100%">
          <InlineMarkdownText flexShrink={1} fg={runDialogAlertColor(value(), theme(), context.themeMode)} semantic theme={theme()} mode={context.themeMode} parts={runDoingSummaryParts(value())} />
        </box></Show>
        <box flexDirection="row" width="100%" height={bodyHeight()} flexShrink={0} marginTop={1} gap={layout().mode === "split" ? SPLIT_GAP : 0}>
          <FlowGraph context={context} theme={theme} run={value} current={current} selected={selected}
            layout={layout} contentWidth={contentWidth} terminalHeight={height} bodyHeight={bodyHeight}
            detailOpen={detailOpen} frame={frame} directory={() => target().directory}
            onSelect={(nodeID) => { setSelected(nodeID); setDetailOpen(true) }}
            onContentHeight={setGraphContent} ref={(handle) => { graph = handle }} />
          <NodeDetails context={context} theme={theme} run={value} current={current} selected={selected}
            layout={layout} contentWidth={contentWidth} bodyHeight={bodyHeight} detailOpen={detailOpen}
            activeTab={activeTab} canSwitchTab={canSwitchTab} frame={frame} directory={() => target().directory}
            actions={actions} onClose={() => setDetailOpen(false)} onSelectTab={selectTab} ref={(handle) => { detail = handle }} />
        </box>
        <box flexDirection="row" width="100%" marginTop={1}>
          <KeyHints context={context} theme={theme()} width={contentWidth()} hints={busy() ? [] : footerHints()}
            note={busy() ? `${busy()}...` : undefined} exit={detailOpen() ? "close details" : "close"} />
        </box>
      </>}}</Show>
    </box>
  )
}
