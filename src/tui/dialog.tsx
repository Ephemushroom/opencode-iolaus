import { usePlugin } from "@opencode/plugin/tui"
import { measureEditText, type BoxRenderable } from "@opentui/core"
import { Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js"
import { trace } from "../shared/trace"
import { CapsuleRow, roundedCapsuleSupport } from "./capsule"
import { useDialogActions } from "./dialog-actions"
import { FlowGraph, type FlowGraphHandle } from "./flow-graph"
import { useDagData, useNow, useWideDialog } from "./hooks"
import { IconButton } from "./icon-button"
import { SPLIT_GAP, detailLayout, dialogBodyHeight, dialogWidth } from "./layout"
import { NodeDetails, type NodeDetailsHandle } from "./node-details"
import { Progress } from "./progress"
import {
  calibratedTheme, capsuleColors, defaultDetailTab, detailChipColors, dialogNodes, isActionableNode,
  progressBar, resolveDetailTab, runDoingSummary, runHeadline, runLabel, runLabelColor, runModelSummary,
  runReviewSummary, runSharedWorktree, runStatusColor, runStatusGlyph, settledCount, showRunDoingSummary,
  toneColor, type DetailTab,
} from "./view"

export function DagDialog(props: {
  readonly sessionID: string
  readonly runID: string
  readonly nodeID?: string
  readonly initialDetailOpen?: boolean
  readonly onBack?: () => void
}) {
  const context = usePlugin()
  const theme = createMemo(() => calibratedTheme(context.theme.surface?.("dialog") ?? context.theme, context.themeMode))
  const rounded = roundedCapsuleSupport(context.renderer)
  const capsules = createMemo(() => ({
    worktree: capsuleColors(theme(), context.themeMode, "worktree"),
    reference: capsuleColors(theme(), context.themeMode, "reference"),
  }))
  const chips = createMemo(() => ({
    error: detailChipColors(theme(), context.themeMode, "error"),
    close: detailChipColors(theme(), context.themeMode, "close"),
  }))
  const { rpc, target, state, refresh, runs } = useDagData({ context, sessionID: props.sessionID, runID: props.runID })
  const run = createMemo(() => runs().find((run) => run.runID === props.runID))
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
  const chromeRows = () => 9 - (run() && !showRunDoingSummary(run()!) ? 1 : 0) + (state().status === "loading" ? 1 : 0) + (state().status === "error" ? 1 : 0)
  const maxBody = createMemo(() => dialogBodyHeight(height(), chromeRows()))
  const bodyHeight = createMemo(() => detailOpen() ? maxBody() : Math.min(maxBody(), Math.max(6, graphContent())))
  const close = () => context.ui.dialog.clear()
  const actions = useDialogActions({
    context, sessionID: props.sessionID, runID: props.runID, run, current, detailOpen, rpc, target, refresh,
    renderDialog: (runID, nodeID, openDetail) => <DagDialog sessionID={props.sessionID} runID={runID} nodeID={nodeID} initialDetailOpen={openDetail} onBack={props.onBack} />,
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
  onMount(() => {
    context.ui.dialog.set({ size: "xlarge", centered: true })
    panel?.focus()
    const resize = () => {
      setHeight(context.renderer.height)
      if (panel && panel.width > 2) setContentWidth(panel.width - 2)
    }
    context.renderer.on("resize", resize)
    onCleanup(() => context.renderer.off("resize", resize))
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
    const parts: string[] = detailOpen()
      ? ["↑/↓ node", ...(canSwitchTab() ? ["t result/task"] : [])]
      : ["↑/↓ select", "Enter/click details"]
    if (hasSession()) parts.push(detailOpen() ? "Enter/o session" : "o session")
    if (answerable()) parts.push("i reply")
    if (hasPendingPrompt()) parts.push("p prompt")
    if (waiting()) parts.push("a approve · r reject")
    if (cancellable()) parts.push("c cancel")
    if (detailOpen() && layout().mode === "page") parts.push("Bksp graph")
    else if (props.onBack) parts.push("Bksp list")
    parts.push("PgUp/PgDn scroll")
    return parts.join(" · ")
  }

  return (
    <box ref={(value) => { panel = value }} focusable flexDirection="column" paddingLeft={1} paddingRight={1} paddingBottom={1}
      on:focused={() => setFocused(true)} on:blurred={() => setFocused(false)}
      onMouseDown={(event) => { if (event.button === 0) { panel?.focus(); event.preventDefault() } }}
      onSizeChange={function () { setContentWidth(Math.max(0, this.width - 2)) }}>
      <box flexDirection="row" justifyContent="space-between" width="100%">
        <Show when={props.onBack} fallback={<box />}>
          <text flexShrink={0} fg={theme().text.action.primary.base} onMouseUp={(event) => { if (event.button === 0) props.onBack?.() }}>‹ All flows</text>
        </Show>
        <IconButton kind="close" renderer={context.renderer} theme={theme()} mode={context.themeMode} idle={chips().close} hover={chips().error} marginLeft={2} onPress={close} />
      </box>
      <Show when={run()} fallback={<text fg={theme().text.base} attributes={1}>Flow</text>}>
        {(value) => {
          const prefix = () => value().observed ? "Calls · " : "Flow · "
          return <box flexDirection="row" width="100%">
            <text flexShrink={0} fg={theme().text.muted}>{prefix()}</text>
            <text flexShrink={1} wrapMode="none" truncate fg={runLabelColor(value(), theme(), context.themeMode)} attributes={1}>{runLabel(value()).slice(prefix().length)}</text>
          </box>
        }}
      </Show>
      <Show when={state().status === "loading"}><text fg={theme().text.muted}>Loading flow...</text></Show>
      <Show when={state().status === "error"}><text fg={theme().text.feedback.error.base}>{state().error}</text></Show>
      <Show when={state().status === "ready" && !run()}><text fg={theme().text.muted}>This flow is no longer available.</text></Show>
      <Show when={run()}>{(value) => {
        const review = () => runReviewSummary(value())
        const shared = createMemo(() => runSharedWorktree(value()))
        const statusText = () => `${runStatusGlyph(value(), frame())} ${runHeadline(value(), now())}  `
        const sharedWidth = () => {
          const bar = progressBar(settledCount(value()), value().nodes.length)
          const progress = `${bar.done}${bar.rest} ${bar.count}${value().generation > 1 ? ` · gen ${value().generation}` : ""}`
          const summary = review()
          return contentWidth() - measureEditText(`${statusText()}${progress}${summary ? `  ·  ${summary.label}` : ""}`, { widthMethod: context.renderer.widthMethod }) - 2
        }
        const doing = () => runDoingSummary(value())
        const models = () => {
          const budget = Math.max(0, (contentWidth() || 80) - doing().length - 3)
          return budget >= 16 ? runModelSummary(value(), budget) : ""
        }
        const outcomeColor = () => {
          if (value().status === "failed") return theme().text.feedback.error.base
          const rev = review()
          if (value().status === "completed" && rev?.state === "failed") return theme().text.feedback.error.base
          if (value().status === "completed" && rev?.state === "no_verdict") return theme().text.feedback.warning.base
          return theme().text.muted
        }
        return <>
        <box flexDirection="row" width="100%" height={1} flexShrink={0}>
          <text flexShrink={0} wrapMode="none" fg={runStatusColor(value(), theme(), context.themeMode)}>{statusText()}</text>
          <box flexShrink={0} height={1}><Progress run={value()} context={context} theme={theme()} /></box>
          <Show when={review()}>{(summary) => (
            <text flexShrink={1} wrapMode="none" truncate fg={toneColor(summary().tone, theme(), context.themeMode)}>{`  ·  ${summary().label}`}</text>
          )}</Show>
          <Show when={shared()}>{(location) => <Show when={sharedWidth() >= 8}>
            <box height={1} marginLeft={2} flexShrink={1} minWidth={0}>
              <CapsuleRow width={sharedWidth()} rounded={rounded()} labels={[
                ...(location().reference ? [{ text: location().reference!, ...capsules().reference }] : []),
                { icon: "⎇", text: location().branch, ...capsules().worktree },
              ]} />
            </box>
          </Show>}</Show>
        </box>
        <Show when={showRunDoingSummary(value())}><box flexDirection="row" width="100%">
          <text flexShrink={1} wrapMode="none" truncate fg={outcomeColor()}>{doing()}</text>
          <Show when={models()}>{(summary) => (
            <text flexShrink={1} wrapMode="none" truncate fg={theme().text.muted}>{` · ${summary()}`}</text>
          )}</Show>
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
          <Show when={busy()} fallback={<>
            <text flexShrink={1} wrapMode="none" truncate fg={theme().text.muted}>{footerHints()}</text>
            <text flexShrink={0} fg={theme().text.muted}>{detailOpen() ? " · Esc close details" : " · Esc close"}</text>
          </>}>
            <text fg={theme().text.muted}>{busy()}...</text>
          </Show>
        </box>
      </>}}</Show>
    </box>
  )
}
