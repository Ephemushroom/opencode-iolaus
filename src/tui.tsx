import { Plugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import { For, Show, createMemo, createSignal } from "solid-js"
import { trace } from "./shared/trace"
import { IOLAUS_DAG_RPC } from "./dag/rpc"
import { dagTarget } from "./tui/data"
import { Progress } from "./tui/progress"
import { DagComposerStatus } from "./tui/composer-line"
import { AllFlowsEntry, HomeRepoEntry } from "./tui/list-chrome"
import { InlineMarkdownText } from "./tui/inline-markdown.tsx"
import { openDagDialog, openDagListDialog, openHomeRepoDialog } from "./tui/dialogs"
import { useDagAttention, useDagData, useNow } from "./tui/hooks"
import { createSlotPresence, trackSlotPresence, type SlotPresence } from "./tui/presence"
import {
  DASHED_BORDER,
  borderTitle,
  calibratedTheme,
  describeNodeReview,
  isActionableNode,
  kindMark,
  launcherTarget,
  liveGlyph,
  nodeLabelColor,
  nodeLiveGlyph,
  nodeStatusColor,
  orderNodes,
  partitionRuns,
  pendingQuestionCount,
  runClock,
  runHeadline,
  runLabel,
  runLabelColor,
  runReviewSummary,
  runStatusColor,
  runStatusGlyph,
  settledCount,
  statusColor,
  statusGlyph,
  toneColor,
  type DagTheme,
  type DagViewRun,
} from "./tui/view"

/** One line per node: its status glyph, its title (the id when it has none), review badge and the judge or gate mark. */
function RunNodes(props: { readonly run: DagViewRun; readonly frame: number; readonly context: Context; readonly theme: DagTheme; readonly open: (runID: string, nodeID?: string) => void }) {
  const theme = () => props.theme
  return <For each={orderNodes(props.run)}>{(node) => {
    const active = () => node.status === "running" || node.status === "starting" || isActionableNode(node)
    const review = () => describeNodeReview(node, props.frame)
    return <box flexDirection="row" onMouseUp={(event) => { if (event.button === 0) props.open(props.run.runID, node.id) }}>
      <text flexShrink={0} fg={nodeStatusColor(node, theme(), props.context.themeMode)}>{`${nodeLiveGlyph(node, props.frame)} `}</text>
      <InlineMarkdownText flexGrow={1} flexShrink={1} fg={nodeLabelColor(node, theme(), props.context.themeMode)} bold={active()} semantic={nodeLabelColor(node, theme(), props.context.themeMode) !== theme().text.base} theme={theme()} mode={props.context.themeMode} parts={[{ text: node.title ?? node.id, markdown: node.title !== undefined }]} />
      <Show when={review()}>{(info) => <text flexShrink={0} fg={toneColor(info().tone, theme(), props.context.themeMode)}>{` · ${info().badge}`}</text>}</Show>
      <Show when={node.hostPrompts?.length}>{(count) => <text flexShrink={0} fg={theme().text.feedback.warning.base}>{` [${count()}]`}</text>}</Show>
      <Show when={kindMark(node.kind)}>{(mark) => <text flexShrink={0} fg={theme().text.muted}>{` ${mark()}`}</text>}</Show>
    </box>
  }}</For>
}

function DagSidebar(props: { readonly sessionID: string; readonly context: Context; readonly presence: SlotPresence }) {
  const { context } = props
  const theme = createMemo(() => calibratedTheme(context.theme, context.themeMode))
  const entryTheme = createMemo(() => calibratedTheme({ ...context.theme, background: {
    ...context.theme.background, base: context.theme.background.raised.base,
  } }, context.themeMode))
  trackSlotPresence(props.presence, () => props.sessionID, (sessionID, mounted) => trace(mounted ? "iolaus.tui.sidebar.mounted" : "iolaus.tui.sidebar.unmounted", { sessionID }))
  const { state, runs } = useDagData(props, false)
  const now = useNow(200)
  const frame = () => Math.floor(now() / 200)
  const groups = createMemo(() => partitionRuns(runs()))
  // Run frames span the sidebar's inner width, and their status title is drawn only when it fits that width.
  const [inner, setInner] = createSignal(35)
  const open = (runID: string, nodeID?: string) => openDagDialog(context, props.sessionID, runID, nodeID)
  const openList = () => openDagListDialog(context, props.sessionID)
  const openHomeRepo = () => openHomeRepoDialog(context, props.sessionID)
  const frameStatus = (run: DagViewRun) => pendingQuestionCount(run) > 0 ? "waiting_input" : run.status
  const frameGlyph = (run: DagViewRun) => pendingQuestionCount(run) > 0 && run.status === "paused" ? statusGlyph("waiting_input") : liveGlyph(run.status, frame())
  return (
    <box flexDirection="column" paddingLeft={1} paddingRight={1} onSizeChange={function () { setInner(this.width - 2) }}>
      <text fg={theme().text.base} attributes={1}>Iolaus</text>
      <Show when={state().status === "loading"}><text fg={theme().text.muted}>Loading flows...</text></Show>
      <Show when={state().status === "error"}><text fg={theme().text.feedback.error.base}>Flows unavailable: {state().error}</text></Show>
      <Show when={state().status === "ready" && runs().length === 0}><text fg={theme().text.muted}>No active flows</text></Show>
      <For each={groups().active}>{(run) => {
        const tone = () => statusColor(frameStatus(run), theme(), context.themeMode)
        const review = () => runReviewSummary(run)
        return <box flexDirection="column" marginTop={1} paddingLeft={1} paddingRight={1}
          border customBorderChars={DASHED_BORDER} borderColor={tone()}
          title={borderTitle(frameGlyph(run), runHeadline(run, now()), inner())} titleColor={tone()}>
          <InlineMarkdownText fg={theme().text.base} bold theme={theme()} mode={context.themeMode} parts={run.observed ? [{ text: runLabel(run) }] : [{ text: "Flow · " }, { text: run.name, markdown: true }]} onMouseUp={(event) => { if (event.button === 0) open(run.runID) }} />
          <Progress run={run} context={context} theme={theme()} />
          <Show when={review()}>{(summary) => <text wrapMode="none" truncate fg={toneColor(summary().tone, theme(), context.themeMode)}>{summary().label}</text>}</Show>
          <RunNodes run={run} frame={frame()} context={context} theme={theme()} open={open} />
        </box>
      }}</For>
      <Show when={groups().finished.length > 0}><text marginTop={1} fg={theme().text.muted}>Recent</text></Show>
      <For each={groups().finished}>{(run) => {
        const review = () => runReviewSummary(run)
        return <box flexDirection="column" onMouseUp={(event) => { if (event.button === 0) open(run.runID) }}>
          <box flexDirection="row">
            <text flexShrink={0} fg={runStatusColor(run, theme(), context.themeMode)}>{`${runStatusGlyph(run)} `}</text>
            <InlineMarkdownText flexGrow={1} flexShrink={1} fg={runLabelColor(run, theme(), context.themeMode)} semantic={runLabelColor(run, theme(), context.themeMode) !== theme().text.base} theme={theme()} mode={context.themeMode} parts={run.observed ? [{ text: runLabel(run) }] : [{ text: "Flow · " }, { text: run.name, markdown: true }]} />
          </box>
          <box flexDirection="row">
            <Show when={review()} fallback={<text flexShrink={1} wrapMode="none" truncate fg={theme().text.muted}>{`  ${settledCount(run)}/${run.nodes.length} · ${runClock(run, now())}`}</text>}>
              {(summary) => <>
                <text flexShrink={0} fg={toneColor(summary().tone, theme(), context.themeMode)}>{`  ${summary().shortLabel}`}</text>
                <text flexShrink={1} wrapMode="none" truncate fg={theme().text.muted}>{` · ${runClock(run, now())}`}</text>
              </>}
            </Show>
          </box>
        </box>
      }}</For>
      <Show when={state().total > 0}>
        <box marginTop={1}><AllFlowsEntry context={context} theme={entryTheme()} total={state().total} onOpen={openList} /></box>
      </Show>
      <Show when={state().homeRepo && state().homeRepo!.references > 0 ? state().homeRepo : undefined}>{(home) => (
        <box marginTop={1}><HomeRepoEntry context={context} theme={entryTheme()} references={home().references} onOpen={openHomeRepo} /></box>
      )}</Show>
    </box>
  )
}

function DagLauncher(props: { readonly context: Context }) {
  const { context } = props
  const rpc = context.client.rpc(IOLAUS_DAG_RPC)
  useDagAttention(context)
  context.keymap.layer(() => ({
    mode: "global",
    commands: [
      { id: "iolaus.dag.show", title: "Iolaus Flow: show details", group: "Iolaus", bind: "<leader>d", palette: true,
        enabled: () => context.ui.router.current().type === "session",
        run: async () => {
          const route = context.ui.router.current()
          if (route.type !== "session") return
          const target = dagTarget(context, route.sessionID)
          try {
            const view = await rpc.snapshot({ sessionID: target.sessionID }, { location: { directory: target.directory } })
            const active = context.ui.router.current()
            if (active.type !== "session" || active.sessionID !== target.sessionID) return
            const decision = launcherTarget(view.runs)
            if (decision.kind === "details") openDagDialog(context, target.sessionID, decision.runID)
            else if (decision.kind === "list") openDagListDialog(context, target.sessionID)
            else context.ui.toast.show({ variant: "info", title: "Iolaus Flow", message: "No flows in this session" })
          } catch (error) {
            context.ui.toast.show({ variant: "error", title: "Iolaus Flow", message: error instanceof Error ? error.message : String(error) })
          }
        },
      },
      { id: "iolaus.dag.list", title: "Iolaus Flow: all flows", group: "Iolaus", bind: false, palette: true,
        enabled: () => context.ui.router.current().type === "session",
        run: () => {
          const route = context.ui.router.current()
          if (route.type !== "session") return
          openDagListDialog(context, route.sessionID)
        },
      },
      { id: "iolaus.homerepo.show", title: "Iolaus Home Repo: worktrees", group: "Iolaus", bind: "<leader>h", palette: true,
        enabled: () => context.ui.router.current().type === "session",
        run: () => {
          const route = context.ui.router.current()
          if (route.type !== "session") return
          openHomeRepoDialog(context, route.sessionID)
        },
      },
    ],
  }))
  return null
}

export default Plugin.define({
  id: "iolaus.tui",
  setup(context) {
    trace("iolaus.tui.loaded", { host: context.app.version })
    const presence = createSlotPresence()
    const unregisterLauncher = context.ui.slot({ append: "app", render: () => <DagLauncher context={context} /> })
    const unregisterSidebar = context.ui.slot({ append: "sidebar.content", render: (props) => <DagSidebar sessionID={props.sessionID} context={context} presence={presence} /> })
    const unregisterStatus = context.ui.slot({ append: "session.composer.top", render: (props) => <DagComposerStatus sessionID={props.sessionID} context={context} presence={presence} /> })
    return () => { unregisterLauncher(); unregisterSidebar(); unregisterStatus(); trace("iolaus.tui.closed") }
  },
})
