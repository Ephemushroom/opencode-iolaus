import { usePlugin } from "@opencode/plugin/tui"
import type { BoxRenderable, ScrollBoxRenderable } from "@opentui/core"
import { onResize } from "@opentui/solid"
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js"
import { trace } from "../shared/trace"
import { useDagListData, useNow, useWideDialog } from "./hooks"
import { dialogBodyHeight, revealScroll } from "./layout"
import { IconButton } from "./icon-button"
import {
  calibratedTheme,
  detailChipColors,
  filterRuns,
  nextRunListFilter,
  orderRunsForList,
  runClock,
  runLabel,
  runLabelColor,
  runListHeading,
  runModelSummary,
  runReviewSummary,
  runStatusColor,
  runStatusGlyph,
  runListSelection,
  settledCount,
  toneColor,
  type RunListFilter,
} from "./view"

const FILTER_OPTIONS: readonly { readonly value: RunListFilter; readonly label: string }[] = [
  { value: "all", label: "All" },
  { value: "flows", label: "Flows" },
  { value: "calls", label: "Calls" },
]

export function DagListDialog(props: {
  readonly sessionID: string
  readonly initialFilter?: RunListFilter
  readonly initialSelectedRunID?: string
  readonly initialPageCount?: number
  readonly onOpenRun: (runID: string, filter: RunListFilter, pageCount: number) => void
}) {
  const context = usePlugin()
  const theme = createMemo(() => calibratedTheme(context.theme.surface?.("dialog") ?? context.theme, context.themeMode))
  const chips = createMemo(() => ({
    close: detailChipColors(theme(), context.themeMode, "close"),
    error: detailChipColors(theme(), context.themeMode, "error"),
    tab: detailChipColors(theme(), context.themeMode, "tab"),
  }))
  const [selectedRunID, setSelectedRunID] = createSignal<string | undefined>(props.initialSelectedRunID)
  const { state, runs, loadOlder } = useDagListData({ context, sessionID: props.sessionID, initialPageCount: props.initialPageCount, selectedRunID })
  const more = () => state().nextCursor !== undefined
  const [filter, setFilter] = createSignal<RunListFilter>(props.initialFilter ?? "all")
  const ordered = createMemo(() => orderRunsForList(runs()))
  const visible = createMemo(() => filterRuns(ordered(), filter()))
  const [focused, setFocused] = createSignal(false)
  const [width, setWidth] = createSignal(88)
  const [height, setHeight] = createSignal(context.renderer.height)
  const now = useNow(200)
  const frame = () => Math.floor(now() / 200)
  let panel: BoxRenderable | undefined
  let listBox: ScrollBoxRenderable | undefined

  const close = () => context.ui.dialog.clear()

  const listHeight = createMemo(() => {
    const chrome = state().error ? 7 : 6
    const available = dialogBodyHeight(height(), chrome)
    const content = Math.max(4, visible().length * 2 + Number(more()))
    return Math.min(available, content)
  })

  createEffect(on(() => state().status === "ready" ? visible() : undefined, (items) => {
    setSelectedRunID(runListSelection(items, selectedRunID()))
  }))

  let revealing = false
  let deadline = 0
  function reveal() {
    const id = selectedRunID(), box = listBox
    if (!id || !box) return false
    const row = box.content?.findDescendantById?.(`dag-list-run-${id}`)
    if (!row) return false
    const before = box.scrollTop
    box.scrollTop = revealScroll(before, row.y - box.viewport.y, row.height, box.viewport.height)
    return box.scrollTop !== before
  }
  function stopReveal(reason: "settled" | "scroll" | "timeout" | "closed") {
    if (!revealing) return
    revealing = false
    context.renderer.off("frame", onFrame)
    trace("iolaus.tui.list.reveal.stop", { reason, runID: selectedRunID() })
  }
  function onFrame() {
    if (Date.now() > deadline) return stopReveal("timeout")
    try {
      if (reveal() || context.renderer.root?.isDirty) return
    } catch (error) {
      trace("iolaus.tui.list.reveal.failed", { error: String(error) })
    }
    stopReveal("settled")
  }
  function startReveal() {
    if (!listBox?.content?.findDescendantById) {
      const id = selectedRunID()
      if (id && typeof listBox?.scrollChildIntoView === "function") listBox.scrollChildIntoView(`dag-list-run-${id}`)
      return
    }
    deadline = Date.now() + 3000
    if (!revealing) {
      revealing = true
      context.renderer.on("frame", onFrame)
    }
    context.renderer.requestRender()
  }
  const haltReveal = () => stopReveal("scroll")

  const visibleSelection = createMemo(() => visible().find((run) => run.runID === selectedRunID())?.runID)
  createEffect(on([visibleSelection, width, height], () => { if (visibleSelection()) startReveal() }))
  onCleanup(() => stopReveal("closed"))

  useWideDialog(context, () => panel)
  onResize((_width, height) => setHeight(height))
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
  onCleanup(() => trace("iolaus.tui.list.closed", { sessionID: props.sessionID }))

  const move = (delta: number) => {
    const items = visible()
    if (items.length === 0) return
    const index = items.findIndex((run) => run.runID === selectedRunID())
    const current = index >= 0 ? index : 0
    const next = items[Math.min(items.length - 1, Math.max(0, current + delta))]
    if (next) setSelectedRunID(next.runID)
  }

  const selectFilter = (next: RunListFilter) => {
    if (filter() === next) return
    setFilter(next)
    trace("iolaus.tui.list.filter", { sessionID: props.sessionID, filter: next })
  }

  const cycleFilter = () => selectFilter(nextRunListFilter(filter()))

  const openRun = (runID: string) => props.onOpenRun(runID, filter(), state().pageCount)
  const openSelected = () => {
    const items = visible()
    const runID = runListSelection(items, selectedRunID())
    if (runID) openRun(runID)
  }

  const olderPage = async (source: "key" | "row") => {
    haltReveal()
    const page = await loadOlder()
    if (page) trace("iolaus.tui.list.page", {
      sessionID: props.sessionID, source, loaded: page.runs.length, total: page.total, more: Boolean(page.nextCursor),
    })
  }

  context.keymap.layer(() => ({
    mode: "global",
    target: () => panel,
    enabled: focused(),
    priority: 10,
    commands: [
      { id: "iolaus.dag.list.down", title: "Iolaus Flow: next flow", bind: "j,down", run: () => move(1) },
      { id: "iolaus.dag.list.up", title: "Iolaus Flow: previous flow", bind: "k,up", run: () => move(-1) },
      { id: "iolaus.dag.list.pageup", bind: "pageup", run: () => move(-Math.max(1, Math.floor(listHeight() / 2))) },
      { id: "iolaus.dag.list.pagedown", bind: "pagedown", run: () => move(Math.max(1, Math.floor(listHeight() / 2))) },
      { id: "iolaus.dag.list.open", title: "Iolaus Flow: open flow details", bind: "o,return", run: openSelected },
      { id: "iolaus.dag.list.filter", title: "Iolaus Flow: cycle filter", bind: "f", run: cycleFilter },
      { id: "iolaus.dag.list.older", title: "Iolaus Flow: load older runs", bind: "m", enabled: () => more(), run: () => olderPage("key") },
      { bind: "escape", run: close },
    ],
  }))

  return (
    <box
      ref={(value) => { panel = value }}
      focusable
      flexDirection="column"
      paddingLeft={1}
      paddingRight={1}
      paddingBottom={1}
      onMouseDown={(event) => { if (event.button === 0) { panel?.focus(); event.preventDefault?.() } }}
      onSizeChange={function () { setWidth(this.width - 2) }}
    >
      <box flexDirection="row" justifyContent="space-between" width="100%">
        <box flexDirection="row" flexShrink={1} gap={2}>
          <text flexShrink={0} fg={theme().text.base} attributes={1}>
            {state().status === "ready" ? runListHeading(runs().length, state().total, filter() === "all" ? undefined : visible().length) : "All flows"}
          </text>
          <box flexDirection="row" flexShrink={0} gap={1}>
            <For each={FILTER_OPTIONS}>{(option) => {
              const active = () => filter() === option.value
              return (
                <text
                  flexShrink={0}
                  bg={active() ? chips().tab.bg : undefined}
                  fg={active() ? chips().tab.fg : theme().text.muted}
                  attributes={active() ? 1 : 0}
                  onMouseUp={(event) => { if (event.button === 0) selectFilter(option.value) }}
                >
                  {` ${option.label} `}
                </text>
              )
            }}</For>
          </box>
        </box>
        <IconButton kind="close" renderer={context.renderer} theme={theme()} mode={context.themeMode} idle={chips().close} hover={chips().error} marginLeft={2} onPress={close} />
      </box>

      <Show when={state().status === "loading"}>
        <text marginTop={1} fg={theme().text.muted}>Loading flows...</text>
      </Show>
      <Show when={state().error}>{(error) => (
        <text fg={theme().text.feedback.error.base}>{state().status === "error" ? "Flows unavailable" : "Could not update flows"}: {error()}</text>
      )}</Show>
      <Show when={state().status === "ready" && runs().length === 0}>
        <text marginTop={1} fg={theme().text.muted}>No flows or calls in this session.</text>
      </Show>
      <Show when={state().status === "ready" && runs().length > 0 && visible().length === 0}>
        <text marginTop={1} fg={theme().text.muted}>
          No {filter() === "flows" ? "flows" : "calls"} {more() ? "loaded yet" : "in this session"}. Press f to change filter.
        </text>
      </Show>

      <Show when={visible().length > 0 || more()}>
        <scrollbox
          ref={(value) => { listBox = value }}
          width="100%"
          height={listHeight()}
          flexShrink={0}
          marginTop={1}
          scrollX={false}
          contentOptions={{ flexDirection: "column" }}
          onMouseScroll={haltReveal}
        >
          <For each={visible()}>{(run) => {
            const chosen = () => selectedRunID() === run.runID
            const review = () => runReviewSummary(run)
            const models = () => {
              const reviewLen = review() ? review()!.label.length + 3 : 0
              const budget = Math.max(20, (width() || 80) - 4 - reviewLen)
              return runModelSummary(run, budget)
            }
            return (
              <box
                id={`dag-list-run-${run.runID}`}
                ref={(row) => { if (!context.renderer.nativeScene) row.getLayout() }}
                flexDirection="column"
                width="100%"
                onMouseUp={(event) => { if (event.button === 0) { setSelectedRunID(run.runID); openRun(run.runID) } }}
              >
                <box flexDirection="row" width="100%">
                  <text flexShrink={0} fg={chosen() ? theme().text.action.primary.base : theme().text.muted} attributes={chosen() ? 1 : 0}>
                    {chosen() ? "› " : "  "}
                  </text>
                  <text flexShrink={0} fg={runStatusColor(run, theme(), context.themeMode)}>
                    {`${runStatusGlyph(run, frame())} `}
                  </text>
                  <text
                    flexGrow={1}
                    flexShrink={1}
                    wrapMode="none"
                    truncate
                    fg={runLabelColor(run, theme(), context.themeMode)}
                    attributes={chosen() ? 1 : 0}
                  >
                    {runLabel(run)}
                  </text>
                  <text flexShrink={0} fg={theme().text.muted}>
                    {`  ${settledCount(run)}/${run.nodes.length} · ${runClock(run, now())}`}
                  </text>
                </box>
                <box flexDirection="row" width="100%">
                  <text flexShrink={0}>{"    "}</text>
                  <Show when={models()}>{(summary) => (
                    <text flexShrink={1} wrapMode="none" truncate fg={theme().text.muted}>{summary()}</text>
                  )}</Show>
                  <Show when={review()}>{(summary) => (
                    <>
                      <Show when={models()}><text flexShrink={0} fg={theme().text.muted}> · </text></Show>
                      <text flexShrink={0} fg={toneColor(summary().tone, theme(), context.themeMode)}>{summary().label}</text>
                    </>
                  )}</Show>
                  <Show when={!models() && !review()}>
                    <text flexShrink={1} wrapMode="none" truncate fg={theme().text.muted}>
                      {run.nodes.length === 0 ? "No nodes" : "Human gate only"}
                    </text>
                  </Show>
                </box>
              </box>
            )
          }}</For>
          <Show when={more()}>
            <text
              flexShrink={0}
              fg={state().loadingOlder ? theme().text.muted : theme().text.action.primary.base}
              onMouseUp={(event) => { if (event.button === 0) void olderPage("row") }}
            >{state().loadingOlder ? "Loading older runs..." : "Load older runs (m)"}</text>
          </Show>
        </scrollbox>
      </Show>

      <box flexDirection="row" width="100%" marginTop={1}>
        <text flexShrink={1} wrapMode="none" truncate fg={theme().text.muted}>
          {`↑/↓ j/k select · Enter/o open · f filter · PgUp/PgDn scroll${more() ? " · m older" : ""}`}
        </text>
        <text flexShrink={0} fg={theme().text.muted}> · Esc close</text>
      </box>
    </box>
  )
}
