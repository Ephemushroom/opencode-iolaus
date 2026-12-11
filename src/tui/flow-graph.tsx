import type { Context } from "@opencode/plugin/tui/context"
import type { ScrollBoxRenderable } from "@opentui/core"
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, type Accessor } from "solid-js"
import { trace } from "../shared/trace"
import { CapsuleRow, roundedCapsuleSupport } from "./capsule"
import { adaptiveCardWidth, revealScroll, type DetailLayout } from "./layout"
import { ModelIcon } from "./model-icon"
import { resolveModelFamily } from "./model-icons"
import { InlineMarkdownText } from "./inline-markdown.tsx"
import {
  borderTitle, cardBorderColor, capsuleColors, connector, dialogLayers, nodeDisplayParts, kindMark,
  nodeActionHint, nodeCardLocation, nodeCardModelLine, nodeLabelColor, nodeLiveGlyph, nodeStatusColor,
  nodeStatusFallbacks, nodeStatusLabel, rowStart, runSharedWorktree, statusColor,
  type DagTheme, type DagViewNode, type DagViewRun,
} from "./view"

export interface FlowGraphHandle {
  readonly scrollPage: (direction: number) => void
}

export function FlowGraph(props: {
  readonly context: Context
  readonly theme: Accessor<DagTheme>
  readonly run: Accessor<DagViewRun>
  readonly current: Accessor<DagViewNode | undefined>
  readonly selected: Accessor<string | undefined>
  readonly layout: Accessor<DetailLayout>
  readonly contentWidth: Accessor<number>
  readonly terminalHeight: Accessor<number>
  readonly bodyHeight: Accessor<number>
  readonly detailOpen: Accessor<boolean>
  readonly frame: Accessor<number>
  readonly directory: Accessor<string>
  readonly onSelect: (nodeID: string) => void
  readonly onContentHeight: (height: number) => void
  readonly ref: (handle: FlowGraphHandle) => void
}) {
  const { context, theme, run, current, selected, layout, contentWidth, bodyHeight, detailOpen, frame } = props
  const layers = createMemo(() => dialogLayers(run()))
  const shared = createMemo(() => runSharedWorktree(run()))
  const rounded = roundedCapsuleSupport(context.renderer)
  const capsules = createMemo(() => ({
    worktree: capsuleColors(theme(), context.themeMode, "worktree"),
    reference: capsuleColors(theme(), context.themeMode, "reference"),
  }))
  const [graphInnerWidth, setGraphInnerWidth] = createSignal(0)
  let list: ScrollBoxRenderable | undefined
  const showGraph = () => layout().mode !== "page"
  const maxWaveCount = createMemo(() => Math.max(1, ...layers().map((wave) => wave.length)))
  const effectiveGraphWidth = () => {
    const allocated = layout().graphWidth
    if (allocated <= 0) return 0
    const measured = graphInnerWidth()
    return measured > 0 && measured <= allocated ? measured : allocated
  }
  const cardWidth = createMemo(() => adaptiveCardWidth(effectiveGraphWidth() || contentWidth() || 44, maxWaveCount()))
  /** Centre column of each card in a row of `count`, or undefined when the row wraps. */
  const centres = (count: number) => {
    const graphW = effectiveGraphWidth()
    const start = rowStart(count, cardWidth(), graphW)
    return start === undefined ? undefined : Array.from({ length: count }, (_, index) => start + index * (cardWidth() + 1) + Math.floor((cardWidth() - 1) / 2))
  }
  /** Centre column of a lone card, where a wave that wraps meets the waves around it. */
  const middle = () => centres(1)?.[0] ?? Math.max(0, Math.floor((effectiveGraphWidth() - 1) / 2))
  /** The selected card, what it depends on (↑) and what depends on it (↓). */
  const relation = (node: DagViewNode) => {
    const chosen = current()
    if (!chosen) return " "
    return node.id === chosen.id ? "›" : chosen.dependsOn.includes(node.id) ? "↑" : node.dependsOn.includes(chosen.id) ? "↓" : " "
  }

  createEffect(on(() => layout().graphWidth, (allocated) => {
    if (allocated > 0) setGraphInnerWidth(allocated)
  }))

  // Card positions are only refreshed by the renderer's layout pass inside a frame, and a resize re-wraps the cards
  // over several frames (pane height, then measured width, then card width), so no timer can know when the geometry
  // is final. The renderer emits "frame" after that pass; its root Yoga node is dirty there exactly when the pass
  // changed a size that an effect answered, so the reveal keeps following frames until the root is clean and the
  // selected card is in view. The offset is computed here because scrollChildIntoView leaves a card that is exactly
  // as tall as the viewport where it is.
  let revealing = false
  let deadline = 0
  function reveal() {
    const id = selected(), box = list
    if (!id || !box || !showGraph()) return false
    const card = box.content?.findDescendantById?.(`dag-dialog-node-${id}`)
    if (!card) return false
    const before = box.scrollTop
    box.scrollTop = revealScroll(before, card.y - box.viewport.y, card.height, box.viewport.height)
    return box.scrollTop !== before
  }
  function stopReveal(reason: "settled" | "scroll" | "timeout" | "closed") {
    if (!revealing) return
    revealing = false
    context.renderer.off("frame", onFrame)
    trace("iolaus.tui.dialog.reveal.stop", { reason, nodeID: selected() })
  }
  function onFrame() {
    // A running node's spinner re-renders every tick, so the root is dirty in every frame and the dirty check alone
    // would keep this loop alive for as long as the flow runs. Then it re-pins the list to the selected card on the
    // frame after every wheel scroll. The deadline and the scroll handler bound it instead.
    if (Date.now() > deadline) return stopReveal("timeout")
    try {
      if (reveal() || context.renderer.root?.isDirty) return
    } catch (error) {
      trace("iolaus.tui.dialog.reveal.failed", { error: String(error) })
    }
    stopReveal("settled")
  }
  function startReveal() {
    if (!showGraph()) return stopReveal("settled")
    if (!list?.content?.findDescendantById) {
      const id = selected()
      if (id && typeof list?.scrollChildIntoView === "function") list.scrollChildIntoView(`dag-dialog-node-${id}`)
      return
    }
    deadline = Date.now() + 3000
    if (!revealing) {
      revealing = true
      context.renderer.on("frame", onFrame)
    }
    context.renderer.requestRender()
  }
  // The user asked for a scroll position, so the reveal stops instead of snapping the list back to the selection.
  const haltReveal = () => stopReveal("scroll")
  createEffect(on([selected, contentWidth, graphInnerWidth, props.terminalHeight, detailOpen], startReveal))
  onCleanup(() => stopReveal("closed"))
  props.ref({ scrollPage: (direction) => {
    if (list && showGraph()) { haltReveal(); list.scrollBy(direction * Math.max(1, list.viewport.height - 1)) }
  } })

  const actionHintColor = (tone: "primary" | "info" | "warning") =>
    tone === "primary"
      ? theme().text.action.primary.base
      : tone === "info"
        ? statusColor("waiting_input", theme(), context.themeMode)
        : theme().text.feedback.warning.base

  return <Show when={showGraph()}>
    <scrollbox
      ref={(value) => { list = value }}
      width={layout().mode === "split" ? layout().graphWidth : "100%"}
      height={bodyHeight()}
      flexShrink={0}
      scrollX={false}
      contentOptions={{ flexDirection: "column" }}
      onMouseScroll={haltReveal}
    >
      <box width="100%" flexDirection="column" flexShrink={0} onSizeChange={function () { setGraphInnerWidth(this.width); props.onContentHeight(this.height) }}>
      <For each={layers()}>{(wave, index) => {
        const start = () => rowStart(wave.length, cardWidth(), effectiveGraphWidth())
        return <box id={`dag-dialog-wave-${index()}`} flexDirection="column">
          <Show when={!run().observed && index() > 0}>
            <text width="100%" wrapMode="none" fg={theme().text.muted}>{connector(centres(layers()[index() - 1].length), centres(wave.length), middle()).join("\n")}</text>
          </Show>
          <box width="100%" flexDirection="row" flexWrap={start() === undefined ? "wrap" : "no-wrap"} justifyContent={start() === undefined ? "center" : "flex-start"} paddingLeft={start() ?? 0} gap={1}>
            <For each={wave}>{(node) => {
              const chosen = () => selected() === node.id
              const hint = () => nodeActionHint(node)
              return <box id={`dag-dialog-node-${node.id}`} ref={(card) => { if (!context.renderer.nativeScene) card.getLayout() }} width={cardWidth()} flexShrink={0} flexDirection="column" paddingLeft={1} paddingRight={1}
                border borderStyle={chosen() ? "heavy" : "rounded"} borderColor={cardBorderColor(node, chosen(), theme(), context.themeMode)}
                title={borderTitle(nodeLiveGlyph(node, frame()), nodeStatusLabel(node), cardWidth(), node.attempt, nodeStatusFallbacks(node))} titleColor={nodeStatusColor(node, theme(), context.themeMode)}
                onMouseUp={(event) => { if (event.button === 0) props.onSelect(node.id) }}>
                <box flexDirection="row">
                  <text flexShrink={0} fg={theme().text.action.primary.base} attributes={1}>{`${relation(node)} `}</text>
                  <InlineMarkdownText flexGrow={1} flexShrink={1} fg={chosen() ? theme().text.action.primary.base : nodeLabelColor(node, theme(), context.themeMode)} bold={chosen()} semantic={chosen() || nodeLabelColor(node, theme(), context.themeMode) !== theme().text.base} theme={theme()} mode={context.themeMode} parts={nodeDisplayParts(node, run().observed).primary} />
                  <Show when={node.hostPrompts?.length}>{(count) => <text flexShrink={0} fg={theme().text.feedback.warning.base}>{` [${count()}]`}</text>}</Show>
                  <Show when={kindMark(node.kind)}>{(mark) => <text flexShrink={0} fg={theme().text.muted}>{` ${mark()}`}</text>}</Show>
                </box>
                <Show when={nodeDisplayParts(node, run().observed).secondary}>{(parts) => <InlineMarkdownText fg={theme().text.muted} semantic theme={theme()} mode={context.themeMode} parts={parts()} />}</Show>
                <Show when={nodeCardLocation(node, run().directory ?? props.directory(), { omitSharedWorktree: Boolean(shared()) })}>{(location) => <Show when={location().path} fallback={
                  <CapsuleRow width={cardWidth() - 4} rounded={rounded()} labels={[
                    ...(location().reference ? [{ text: location().reference!, ...capsules().reference }] : []),
                    ...(location().worktree ? [{ icon: "⎇", text: location().worktree!.replace(/^⎇ /, ""), ...capsules().worktree }] : []),
                  ]} />
                }>{(label) => <text flexShrink={1} wrapMode="none" truncate fg={theme().text.muted}>{label()}</text>}</Show>}</Show>
                <box flexDirection="row">
                  <Show when={node.kind !== "gate" && resolveModelFamily(node.model)}>
                    <box flexShrink={0} marginRight={1}><ModelIcon model={node.model} renderer={context.renderer} theme={theme()} mode={context.themeMode} /></box>
                  </Show>
                  <text flexGrow={1} flexShrink={1} wrapMode="none" truncate fg={theme().text.muted}>{nodeCardModelLine(node)}</text>
                  <Show when={hint()}>{(badge) => (
                    <text flexShrink={0} marginLeft={1} fg={actionHintColor(badge().tone)} attributes={1}>{badge().label}</text>
                  )}</Show>
                </box>
              </box>
            }}</For>
          </box>
          <Show when={start() === undefined && wave.length > 1}><text alignSelf="center" fg={theme().text.muted}>· {wave.length} {run().observed ? "calls" : "in parallel"}</text></Show>
        </box>
      }}</For>
      </box>
    </scrollbox>
  </Show>
}
