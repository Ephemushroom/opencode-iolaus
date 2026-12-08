import { usePlugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import { SyntaxStyle, measureEditText, type BoxRenderable, type ColorInput, type NativeResourceOwner, type ScrollBoxRenderable, type ThemeTokenStyle } from "@opentui/core"

type FormInfo = NonNullable<ReturnType<Context["data"]["session"]["form"]["list"]>>[number]
type FormField = FormInfo["fields"][number]
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js"
import type { HostPrompt } from "../dag/rpc"
import { trace } from "../shared/trace"
import { useDagData, useNow, useWideDialog } from "./hooks"
import { SPLIT_GAP, adaptiveCardWidth, detailLayout, dialogBodyHeight, dialogWidth, revealScroll } from "./layout"
import { openNodeSession, sessionUnavailable } from "./navigation"
import { ModelIcon } from "./model-icon"
import { IconButton, iconButtonPixelSupport } from "./icon-button"
import { resolveModelFamily } from "./model-icons"
import { Capsule, CapsuleRow, roundedCapsuleSupport } from "./capsule"
import {
  borderTitle,
  calibratedTheme,
  cardBorderColor,
  capsuleColors,
  connector,
  defaultDetailTab,
  detailChipColors,
  detailMetaBackdrop,
  dialogLayers,
  dialogNodes,
  displayNodeName,
  isActionableNode,
  isFormFieldVisible,
  kindMark,
  mergeNodeHostPrompts,
  nodeActionHint,
  nodeCardModelLine,
  nodeCardLocation,
  nodeDetailLocation,
  nodeDetailStatusLabel,
  nodeDetailMetadata,
  nodeLabelColor,
  nodeLiveGlyph,
  nodeModelChain,
  nodeReceiptSummary,
  nodeResult,
  nodeRelations,
  nodeSessionReuseLabel,
  nodeStatusColor,
  nodeStatusFallbacks,
  nodeStatusLabel,
  parseQuestionOptions,
  progressBar,
  questionPhaseLabel,
  resolveDetailTab,
  resultLabel,
  rowStart,
  runDoingSummary,
  runHeadline,
  runLabel,
  runLabelColor,
  runModelSummary,
  runReviewSummary,
  runSharedWorktree,
  runStatusColor,
  runStatusGlyph,
  settledCount,
  shortModelId,
  showRunDoingSummary,
  statusColor,
  toneColor,
  validateFormFieldValue,
  type DagTheme,
  type DagViewNode,
  type DagViewRun,
  type DetailTab,
  type SyncedFormEntry,
} from "./view"

const CUSTOM_REPLY_SENTINEL = "__iolaus_custom_reply__"
const MULTISEL_DONE = "__iolaus_multiselect_done__"
const MULTISEL_CUSTOM = "__iolaus_multiselect_custom__"

/** `━━━━━━━━━━━━ 4/8`: the settled part of the bar in the success colour, the rest in the border colour. */
export function Progress(props: { readonly run: DagViewRun; readonly context: Context; readonly theme?: DagTheme }) {
  const theme = () => props.theme ?? calibratedTheme(props.context.theme, props.context.themeMode)
  const bar = () => progressBar(settledCount(props.run), props.run.nodes.length)
  // An empty text still takes a cell, so a bar with nothing done (or nothing left) drops that part.
  return <box flexDirection="row">
    <Show when={bar().done}><text flexShrink={0} fg={theme().text.feedback.success.base}>{bar().done}</text></Show>
    <Show when={bar().rest}><text flexShrink={0} fg={theme().border?.base ?? theme().text.muted}>{bar().rest}</text></Show>
    <text flexShrink={1} wrapMode="none" truncate fg={theme().text.muted}>{` ${bar().count}${props.run.generation > 1 ? ` · gen ${props.run.generation}` : ""}`}</text>
  </box>
}

/**
 * The Markdown scopes of the host's own chat, and the syntax scopes of fenced code,
 * taken from the active theme. `fromTheme` now takes the native owner that the
 * style's handle belongs to; the renderer's scene is that owner.
 */
function markdownStyle(theme: Context["theme"], owner: NativeResourceOwner): SyntaxStyle {
  const scope = (names: string[], foreground: ColorInput, extra: Omit<ThemeTokenStyle["style"], "foreground"> = {}): ThemeTokenStyle => ({ scope: names, style: { foreground, ...extra } })
  const { markdown, syntax } = theme
  return SyntaxStyle.fromTheme([
    scope(["default", "spell", "nospell"], theme.text.base),
    scope(["conceal", "markup.strikethrough", "markup.list.unchecked"], theme.text.muted),
    scope(["markup.heading", "markup.heading.2", "markup.heading.3", "markup.heading.4", "markup.heading.5", "markup.heading.6"], markdown.heading, { bold: true }),
    scope(["markup.heading.1"], markdown.heading, { bold: true, underline: true }),
    scope(["markup.bold", "markup.strong"], markdown.strong, { bold: true }),
    scope(["markup.italic"], markdown.emphasis, { italic: true }),
    scope(["markup.list"], markdown.listItem),
    scope(["markup.list.checked"], theme.text.feedback.success.base),
    scope(["markup.quote"], markdown.blockQuote, { italic: true }),
    scope(["markup.raw", "markup.raw.block", "markup.raw.inline"], markdown.code),
    scope(["markup.link", "markup.link.url", "string.special.url"], markdown.link, { underline: true }),
    scope(["markup.link.label", "label"], markdown.linkText),
    scope(["comment"], syntax.comment, { italic: true }),
    scope(["string"], syntax.string),
    scope(["number", "boolean", "constant"], syntax.number),
    scope(["keyword"], syntax.keyword, { italic: true }),
    scope(["function", "function.call", "function.method"], syntax.function),
    scope(["variable", "property", "parameter"], syntax.variable),
    scope(["type", "module", "class"], syntax.type),
    scope(["operator", "punctuation.special"], syntax.operator),
    scope(["punctuation", "punctuation.bracket", "punctuation.delimiter"], syntax.punctuation),
  ], owner)
}

type FormAnswerValue = string | number | boolean | string[]
type FormOutcome =
  | { readonly action: "submit"; readonly answer: Record<string, FormAnswerValue> }
  | { readonly action: "cancel" }
  | { readonly action: "open" }
  | { readonly action: "back" }

export async function collectFormOutcome(context: Pick<Context, "ui">, form: FormInfo): Promise<FormOutcome> {
  const answer: Record<string, FormAnswerValue> = {}
  for (const field of form.fields as readonly FormField[]) {
    if (!isFormFieldVisible(field, answer)) continue
    const title = field.title ?? field.key
    if (field.type === "external") {
      const choice = await context.ui.dialog.select({
        title,
        placeholder: field.description ?? `External authentication required: ${field.url}`,
        options: [
          { title: "Open child session in host UI", value: "open" as const, description: field.url },
          { title: "Cancel host form", value: "cancel" as const },
          { title: "Back", value: "back" as const },
        ],
      })
      if (choice === "open") return { action: "open" }
      if (choice === "cancel") return { action: "cancel" }
      return { action: "back" }
    }
    if (field.type === "boolean") {
      const yes = { title: "Yes (true)", value: true }
      const no = { title: "No (false)", value: false }
      const choice = await context.ui.dialog.select({
        title,
        placeholder: field.description ?? "Select true or false",
        options: field.default === false ? [no, yes] : [yes, no],
        current: field.default,
      })
      if (choice === undefined) return { action: "back" }
      answer[field.key] = choice
      continue
    }
    if (field.type === "multiselect") {
      const selected = new Set<string>(field.default ?? [])
      while (true) {
        const currentList = [...selected]
        const options = [
          { title: `Done (${currentList.length} selected)`, value: MULTISEL_DONE, description: currentList.join(", ") || "No items selected" },
          ...field.options.map((opt) => ({
            title: `${selected.has(opt.value) ? "[x]" : "[ ]"} ${opt.label}`,
            value: opt.value,
            description: opt.description,
          })),
          ...(field.custom ? [{ title: "Add custom value...", value: MULTISEL_CUSTOM }] : []),
        ]
        const pick = await context.ui.dialog.select({
          title,
          placeholder: field.description ?? "Toggle options, then choose Done",
          options,
        })
        if (pick === undefined) return { action: "back" }
        if (pick === MULTISEL_DONE) {
          if (field.required && selected.size === 0) {
            context.ui.toast.show({ variant: "info", title: "Iolaus Flow", message: "Select at least one option." })
            continue
          }
          if (field.minItems !== undefined && selected.size < field.minItems) {
            context.ui.toast.show({ variant: "info", title: "Iolaus Flow", message: `Select at least ${field.minItems} option(s).` })
            continue
          }
          if (field.maxItems !== undefined && selected.size > field.maxItems) {
            context.ui.toast.show({ variant: "info", title: "Iolaus Flow", message: `Select at most ${field.maxItems} option(s).` })
            continue
          }
          answer[field.key] = currentList
          break
        }
        if (pick === MULTISEL_CUSTOM) {
          const custom = await context.ui.dialog.prompt({ title: `${title} (custom)`, description: field.description })
          if (custom !== undefined && custom.trim()) selected.add(custom.trim())
          continue
        }
        if (selected.has(pick)) selected.delete(pick)
        else selected.add(pick)
      }
      continue
    }
    if (field.type === "string" && field.options?.length) {
      const pick = await context.ui.dialog.select({
        title,
        placeholder: field.description ?? "Select an option",
        options: [
          ...field.options.map((opt) => ({ title: opt.label, value: opt.value, description: opt.description })),
          ...(field.custom ? [{ title: "Custom value...", value: CUSTOM_REPLY_SENTINEL }] : []),
        ],
        current: field.default,
      })
      if (pick === undefined) return { action: "back" }
      if (pick !== CUSTOM_REPLY_SENTINEL) {
        answer[field.key] = pick
        continue
      }
    }
    let initial = field.default !== undefined && typeof field.default !== "boolean" && !Array.isArray(field.default) ? String(field.default) : undefined
    while (true) {
      const raw = await context.ui.dialog.prompt({
        title,
        description: field.description,
        placeholder: (field.type === "string" ? field.placeholder : undefined) ?? (field.required ? undefined : "Leave blank to skip"),
        value: initial,
      })
      if (raw === undefined) return { action: "back" }
      const checked = validateFormFieldValue(field, raw)
      if (!checked.ok) {
        initial = raw
        context.ui.toast.show({ variant: "info", title: "Iolaus Flow", message: checked.error })
        continue
      }
      if (checked.omit) delete answer[field.key]
      else answer[field.key] = checked.value
      break
    }
  }

  const finalChoice = await context.ui.dialog.select({
    title: `Form: ${form.title}`,
    placeholder: `${Object.keys(answer).length} field(s) ready`,
    options: [
      { title: "Submit form", value: "submit" as const },
      { title: "Open child session", value: "open" as const },
      { title: "Cancel host form", value: "cancel" as const },
      { title: "Back", value: "back" as const },
    ],
  })
  if (finalChoice === "submit") return { action: "submit", answer }
  if (finalChoice === "cancel") return { action: "cancel" }
  if (finalChoice === "open") return { action: "open" }
  return { action: "back" }
}

export function DagDialog(props: {
  readonly sessionID: string
  readonly runID: string
  readonly nodeID?: string
  readonly initialDetailOpen?: boolean
  readonly onBack?: () => void
}) {
  const context = usePlugin()
  const theme = createMemo(() => calibratedTheme(context.theme.surface?.("dialog") ?? context.theme, context.themeMode))
  const metaBg = createMemo(() => detailMetaBackdrop(theme(), context.themeMode))
  const metaTheme = createMemo(() => calibratedTheme({ ...theme(), background: { ...theme().background, base: metaBg() } }, context.themeMode))
  const rounded = roundedCapsuleSupport(context.renderer)
  const pixelButtons = iconButtonPixelSupport(context.renderer)
  const capsules = createMemo(() => ({
    worktree: capsuleColors(theme(), context.themeMode, "worktree"),
    reference: capsuleColors(theme(), context.themeMode, "reference"),
    detail: capsuleColors(metaTheme(), context.themeMode, "neutral"),
  }))
  const chips = createMemo(() => ({
    primary: detailChipColors(theme(), context.themeMode, "primary"),
    success: detailChipColors(theme(), context.themeMode, "success"),
    error: detailChipColors(theme(), context.themeMode, "error"),
    info: detailChipColors(theme(), context.themeMode, "info"),
    warning: detailChipColors(theme(), context.themeMode, "warning"),
    tab: detailChipColors(theme(), context.themeMode, "tab"),
    close: detailChipColors(theme(), context.themeMode, "close"),
    collapseHover: detailChipColors(theme(), context.themeMode, "collapseHover"),
  }))
  const { rpc, target, state, refresh, runs } = useDagData({ context, sessionID: props.sessionID, runID: props.runID })
  const run = createMemo(() => runs().find((run) => run.runID === props.runID))
  const nodes = createMemo(() => { const value = run(); return value ? dialogNodes(value) : [] })
  const layers = createMemo(() => { const value = run(); return value ? dialogLayers(value) : [] })
  const [selected, setSelected] = createSignal(props.nodeID)
  const current = createMemo(() => nodes().find((node) => node.id === selected()))
  const [detailOpen, setDetailOpen] = createSignal(props.initialDetailOpen ?? Boolean(props.nodeID))
  const [detailTab, setDetailTab] = createSignal<DetailTab>(defaultDetailTab(current()))
  const [tabPinned, setTabPinned] = createSignal(false)
  const activeTab = createMemo(() => resolveDetailTab(current(), detailTab()))
  const canSwitchTab = createMemo(() => Boolean(current()?.result && current()?.task))
  const [syncedForms, setSyncedForms] = createSignal<ReadonlyMap<string, readonly SyncedFormEntry[]>>(new Map())
  const effectiveHostPrompts = createMemo(() => {
    const node = current()
    return node ? mergeNodeHostPrompts(node, syncedForms()) : []
  })
  const [busy, setBusy] = createSignal<string>()
  const [focused, setFocused] = createSignal(false)
  const [contentWidth, setContentWidth] = createSignal(Math.max(40, dialogWidth(context.renderer.width) - 2))
  const [graphInnerWidth, setGraphInnerWidth] = createSignal(0)
  const [height, setHeight] = createSignal(context.renderer.height)
  const [graphContent, setGraphContent] = createSignal(6)
  const now = useNow(200)
  const frame = () => Math.floor(now() / 200)
  let panel: BoxRenderable | undefined
  let list: ScrollBoxRenderable | undefined
  let detail: ScrollBoxRenderable | undefined
  let alive = true
  const layout = createMemo(() => detailLayout(contentWidth(), detailOpen()))
  const showGraph = () => layout().mode !== "page"
  const maxWaveCount = createMemo(() => Math.max(1, ...layers().map((wave) => wave.length)))
  const effectiveGraphWidth = () => {
    const allocated = layout().graphWidth
    if (allocated <= 0) return 0
    const measured = graphInnerWidth()
    return measured > 0 && measured <= allocated ? measured : allocated
  }
  const cardWidth = createMemo(() => adaptiveCardWidth(effectiveGraphWidth() || contentWidth() || 44, maxWaveCount()))
  const chromeRows = () => 9 - (run() && !showRunDoingSummary(run()!) ? 1 : 0) + (state().status === "loading" ? 1 : 0) + (state().status === "error" ? 1 : 0)
  const maxBody = createMemo(() => dialogBodyHeight(height(), chromeRows()))
  const bodyHeight = createMemo(() => detailOpen() ? maxBody() : Math.min(maxBody(), Math.max(6, graphContent())))
  const modelChain = createMemo(() => {
    const node = current()
    return node ? nodeModelChain(node) : undefined
  })
  const close = () => context.ui.dialog.clear()
  const stillOnSession = () => {
    const route = context.ui.router.current()
    return route.type === "session" && route.sessionID === props.sessionID
  }
  const restoreDialog = (runID: string, nodeID: string, openDetail: boolean) => {
    if (!alive && stillOnSession()) {
      trace("iolaus.tui.dialog.open", { sessionID: props.sessionID, runID, nodeID })
      context.ui.dialog.show(() => (
        <DagDialog
          sessionID={props.sessionID}
          runID={runID}
          nodeID={nodeID}
          initialDetailOpen={openDetail}
          onBack={props.onBack}
        />
      ))
    }
  }

  // Sync live host forms for promptSessions of the selected node so forms created across reloads appear cleanly.
  const syncSelectedForms = async (sessions: readonly { readonly sessionID: string; readonly directory: string }[]) => {
    const formApi = context.data?.session?.form
    if (!formApi || sessions.length === 0) return
    const next = new Map(syncedForms())
    let changed = false
    for (const ps of sessions) {
      try {
        await formApi.sync(ps.sessionID, { directory: ps.directory })
        const list = formApi.list(ps.sessionID, { directory: ps.directory })
        if (list !== undefined) {
          next.set(
            ps.sessionID,
            list.map((f) => ({ id: f.id, title: f.title, directory: f.location?.directory ?? ps.directory })),
          )
          changed = true
        }
      } catch (error) {
        trace("iolaus.tui.form.sync.failed", { sessionID: ps.sessionID, error: String(error) })
      }
    }
    if (alive && changed) setSyncedForms(next)
  }

  createEffect(on(() => current()?.promptSessions, (sessions) => {
    if (sessions?.length) void syncSelectedForms(sessions)
  }))

  // A style may still be drawn by the frame that drops it, so it is freed once the renderer is idle, as the host does.
  const retire = (style: SyntaxStyle) => {
    void context.renderer.idle().then(() => style.destroy(), (error: unknown) => {
      trace("iolaus.tui.markdown.idle.failed", { error: String(error) })
      style.destroy()
    })
  }
  let style: SyntaxStyle | undefined
  const markdown = createMemo(() => {
    if (style) retire(style)
    return (style = markdownStyle(theme(), context.renderer.nativeScene.resourceContext))
  })
  onCleanup(() => { if (style) retire(style) })
  /** Centre column of each card in a row of `count`, or undefined when the row wraps. */
  const centres = (count: number) => {
    const graphW = effectiveGraphWidth()
    const start = rowStart(count, cardWidth(), graphW)
    return start === undefined ? undefined : Array.from({ length: count }, (_, i) => start + i * (cardWidth() + 1) + Math.floor((cardWidth() - 1) / 2))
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

  createEffect(on(nodes, (items) => {
    if (!run() || items.some((node) => node.id === selected())) return
    setSelected((items.find(isActionableNode) ?? items.find((node) => node.status === "running" || node.status === "starting") ?? items[0])?.id)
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
    const card = box.content.findDescendantById(`dag-dialog-node-${id}`)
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
      if (reveal() || context.renderer.root.isDirty) return
    } catch (error) {
      trace("iolaus.tui.dialog.reveal.failed", { error: String(error) })
    }
    stopReveal("settled")
  }
  function startReveal() {
    if (!showGraph()) return stopReveal("settled")
    deadline = Date.now() + 3000
    if (!revealing) {
      revealing = true
      context.renderer.on("frame", onFrame)
    }
    context.renderer.requestRender()
  }
  // The user asked for a scroll position, so the reveal stops instead of snapping the list back to the selection.
  const haltReveal = () => stopReveal("scroll")
  createEffect(on([selected, contentWidth, graphInnerWidth, height, detailOpen], startReveal))
  onCleanup(() => stopReveal("closed"))
  createEffect(on(selected, () => {
    setTabPinned(false)
    setDetailTab(defaultDetailTab(current()))
    if (detailOpen()) detail?.scrollTo(0)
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
  onCleanup(() => { alive = false; trace("iolaus.tui.dialog.closed", { sessionID: props.sessionID, runID: props.runID }) })

  const move = (delta: number) => {
    const items = nodes()
    const index = items.findIndex((node) => node.id === selected())
    setSelected(items[Math.min(items.length - 1, Math.max(0, index + delta))]?.id)
  }
  const selectTab = (tab: DetailTab) => {
    setDetailTab(tab)
    setTabPinned(true)
    if (detailOpen()) detail?.scrollTo(0)
  }
  const toggleDetailTab = () => {
    if (!canSwitchTab()) return
    selectTab(activeTab() === "result" ? "task" : "result")
  }
  const open = async () => {
    const node = current()
    if (await openNodeSession(context.ui, node)) trace("iolaus.tui.open", { runID: props.runID, nodeID: node!.id, sessionID: node!.sessionID })
  }
  const waiting = () => !busy() && current()?.status === "waiting_approval"
  const answerable = () => !busy() && current()?.question?.phase === "awaiting_answer"
  const hasPendingPrompt = () => !busy() && effectiveHostPrompts().length > 0
  const hasSession = () => sessionUnavailable(current()) === undefined
  // An observed run records native subagent calls; the controller refuses to retry, resume or amend it, so the
  // action is not offered. Re-run the subagent, or build an iolaus_flow definition when the work needs scheduling.
  const retryable = () => !busy() && !run()?.observed && ["failed", "needs_retry", "interrupted"].includes(current()?.status ?? "")
  const cancellable = () => !busy() && (run()?.status === "running" || run()?.status === "paused")
  const decide = async (action: "approve" | "reject" | "retry" | "cancel") => {
    const node = current(), value = run()
    if (!node || !value || busy()) return
    if ((action === "approve" || action === "reject") && !waiting()) return
    if ((action === "retry" && !retryable()) || (action === "cancel" && !cancellable())) return
    if (action === "cancel") {
      const openDetail = detailOpen()
      const confirmed = await context.ui.dialog.confirm({ title: "Cancel flow?", message: `Stop "${value.name}" and interrupt its running agents. Finished nodes keep their results.`, label: { confirm: "Cancel flow", cancel: "Keep running" } })
      // The confirm prompt takes over the dialog slot; bring the details back whatever the answer.
      restoreDialog(value.runID, node.id, openDetail)
      if (!confirmed) return
      trace("iolaus.tui.cancel.confirmed", { runID: value.runID })
    }
    setBusy(action)
    const destination = target()
    try {
      await rpc.action({ sessionID: destination.sessionID, action, runID: value.runID, generation: value.generation, ...(action === "cancel" ? {} : { nodeID: node.id }) }, { location: { directory: destination.directory } })
      trace("iolaus.tui.action", { action, runID: value.runID, nodeID: node.id })
    } catch (error) {
      context.ui.toast.show({ variant: "error", title: "Iolaus Flow", message: error instanceof Error ? error.message : String(error) })
    } finally { if (alive) { setBusy(undefined); void refresh() } }
  }

  const replyToQuestion = async () => {
    const node = current(), value = run(), question = node?.question
    if (!node || !value || !question || question.phase !== "awaiting_answer" || busy()) return
    const captured = {
      runID: value.runID,
      generation: value.generation,
      nodeID: node.id,
      questionID: question.id,
      text: question.text,
      openDetail: detailOpen(),
    }
    const destination = target()
    const parsed = parseQuestionOptions(captured.text)
    let answer: string | undefined
    if (parsed.options.length > 0) {
      const pick = await context.ui.dialog.select({
        title: `Reply to ${captured.nodeID}`,
        placeholder: parsed.body.slice(0, 120),
        options: [
          ...parsed.options.map((option, index) => ({ title: `${index + 1}. ${option}`, value: option })),
          { title: "Custom reply...", value: CUSTOM_REPLY_SENTINEL },
        ],
      })
      if (pick === undefined) {
        restoreDialog(captured.runID, captured.nodeID, captured.openDetail)
        return
      }
      if (pick === CUSTOM_REPLY_SENTINEL) {
        answer = await context.ui.dialog.prompt({
          title: `Reply to ${captured.nodeID}`,
          description: parsed.body,
          placeholder: "Type your reply...",
        })
      } else {
        answer = pick
      }
    } else {
      answer = await context.ui.dialog.prompt({
        title: `Reply to ${captured.nodeID}`,
        description: captured.text,
        placeholder: "Type your reply...",
      })
    }
    if (answer === undefined) {
      restoreDialog(captured.runID, captured.nodeID, captured.openDetail)
      return
    }
    const trimmed = answer.trim()
    if (!trimmed) {
      context.ui.toast.show({ variant: "info", title: "Iolaus Flow", message: "Reply cannot be empty." })
      restoreDialog(captured.runID, captured.nodeID, captured.openDetail)
      return
    }
    if (!stillOnSession()) return
    setBusy("reply")
    try {
      await rpc.action({
        sessionID: destination.sessionID,
        action: "reply",
        runID: captured.runID,
        generation: captured.generation,
        nodeID: captured.nodeID,
        questionID: captured.questionID,
        answer: trimmed,
      }, { location: { directory: destination.directory } })
      trace("iolaus.tui.action", { action: "reply", runID: captured.runID, nodeID: captured.nodeID, questionID: captured.questionID })
    } catch (error) {
      context.ui.toast.show({ variant: "error", title: "Iolaus Flow", message: error instanceof Error ? error.message : String(error) })
    } finally {
      if (alive) {
        setBusy(undefined)
        void refresh()
      } else {
        restoreDialog(captured.runID, captured.nodeID, captured.openDetail)
      }
    }
  }

  const handleHostPrompt = async (explicit?: HostPrompt) => {
    const node = current(), value = run()
    const prompts = effectiveHostPrompts()
    if (!node || !value || prompts.length === 0 || busy()) return
    const captured = { runID: value.runID, generation: value.generation, nodeID: node.id, openDetail: detailOpen() }
    const destination = target()

    let prompt = explicit
    if (!prompt) {
      if (prompts.length === 1) {
        prompt = prompts[0]
      } else {
        prompt = await context.ui.dialog.select({
          title: `Host prompts (${prompts.length})`,
          placeholder: "Select a pending permission or form",
          options: prompts.map((item) => ({
            title: item.kind === "permission" ? `Permission: ${item.action}` : `Form: ${item.title}`,
            value: item,
            description: item.kind === "permission"
              ? item.resources.join(", ") || item.message
              : `Session ${item.sessionID.slice(-8)}`,
          })),
        })
        if (!prompt) {
          restoreDialog(captured.runID, captured.nodeID, captured.openDetail)
          return
        }
      }
    }

    if (prompt.kind === "permission") {
      const decision = await context.ui.dialog.select({
        title: `Permission: ${prompt.action}`,
        placeholder: prompt.resources.join(", ") || prompt.message || "Choose an action",
        options: [
          { title: "Allow once", value: "once" as const, description: prompt.resources.join(", ") || prompt.message },
          { title: "Reject", value: "reject" as const, description: "Deny this permission request" },
          { title: "Back", value: "back" as const, description: "Return to Flow details" },
        ],
      })
      if (decision === undefined || decision === "back") {
        restoreDialog(captured.runID, captured.nodeID, captured.openDetail)
        return
      }
      if (!stillOnSession()) return
      setBusy("permissionReply")
      try {
        await rpc.action({
          sessionID: destination.sessionID,
          action: "permissionReply",
          runID: captured.runID,
          generation: captured.generation,
          nodeID: captured.nodeID,
          promptSessionID: prompt.sessionID,
          requestID: prompt.id,
          decision,
        }, { location: { directory: destination.directory } })
        trace("iolaus.tui.action", { action: "permissionReply", runID: captured.runID, nodeID: captured.nodeID, decision })
      } catch (error) {
        context.ui.toast.show({ variant: "error", title: "Iolaus Flow", message: error instanceof Error ? error.message : String(error) })
      } finally {
        if (alive) {
          setBusy(undefined)
          void refresh()
        } else {
          restoreDialog(captured.runID, captured.nodeID, captured.openDetail)
        }
      }
      return
    }

    const formApi = context.data?.session?.form
    if (!formApi) {
      context.ui.toast.show({ variant: "info", title: "Iolaus Flow", message: "Open the child session to answer this form." })
      restoreDialog(captured.runID, captured.nodeID, captured.openDetail)
      return
    }
    const location = { directory: prompt.directory }
    let form: FormInfo | undefined
    try {
      await formApi.sync(prompt.sessionID, location)
      form = formApi.list(prompt.sessionID, location)?.find((item) => item.id === prompt.id)
    } catch (error) {
      context.ui.toast.show({ variant: "error", title: "Iolaus Flow", message: error instanceof Error ? error.message : String(error) })
      restoreDialog(captured.runID, captured.nodeID, captured.openDetail)
      return
    }
    if (!form) {
      context.ui.toast.show({ variant: "info", title: "Iolaus Flow", message: "Form is no longer pending." })
      restoreDialog(captured.runID, captured.nodeID, captured.openDetail)
      return
    }

    const outcome = await collectFormOutcome(context, form)
    if (outcome.action === "back") {
      restoreDialog(captured.runID, captured.nodeID, captured.openDetail)
      return
    }
    if (outcome.action === "open") {
      try {
        await context.ui.router.navigate({ type: "session", sessionID: prompt.sessionID })
        context.ui.dialog.clear()
      } catch (error) {
        context.ui.toast.show({ variant: "error", title: "Iolaus Flow", message: error instanceof Error ? error.message : String(error) })
        restoreDialog(captured.runID, captured.nodeID, captured.openDetail)
      }
      return
    }
    if (!stillOnSession()) return
    setBusy("form")
    try {
      if (outcome.action === "submit") {
        await formApi.reply({ sessionID: prompt.sessionID, formID: form.id, answer: outcome.answer }, location)
      } else {
        await formApi.cancel({ sessionID: prompt.sessionID, formID: form.id }, location)
      }
      formApi.invalidate(prompt.sessionID, location)
      await syncSelectedForms(node.promptSessions ?? [{ sessionID: prompt.sessionID, directory: prompt.directory }])
    } catch (error) {
      context.ui.toast.show({ variant: "error", title: "Iolaus Flow", message: error instanceof Error ? error.message : String(error) })
    } finally {
      if (alive) {
        setBusy(undefined)
        void refresh()
      } else {
        restoreDialog(captured.runID, captured.nodeID, captured.openDetail)
      }
    }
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
      { id: "iolaus.dag.details.toggle", title: "Iolaus Flow: toggle node details", bind: "d", enabled: () => Boolean(current()), run: () => setDetailOpen((v) => !v) },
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
      {
        bind: "pageup",
        run: () => {
          if (detailOpen()) detail?.scrollBy(-Math.max(1, detail.viewport.height - 1))
          else if (list && showGraph()) { haltReveal(); list.scrollBy(-Math.max(1, list.viewport.height - 1)) }
        },
      },
      {
        bind: "pagedown",
        run: () => {
          if (detailOpen()) detail?.scrollBy(Math.max(1, detail.viewport.height - 1))
          else if (list && showGraph()) { haltReveal(); list.scrollBy(Math.max(1, list.viewport.height - 1)) }
        },
      },
      {
        bind: "escape",
        run: () => {
          if (detailOpen()) setDetailOpen(false)
          else close()
        },
      },
    ],
  }))

  const actionHintColor = (tone: "primary" | "info" | "warning") =>
    tone === "primary"
      ? theme().text.action.primary.base
      : tone === "info"
        ? statusColor("waiting_input", theme(), context.themeMode)
        : theme().text.feedback.warning.base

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
        const separatorWidth = () => Math.max(10, (layout().detailWidth || contentWidth() || 80) - 4)
        const hasActions = () => waiting() || answerable() || hasPendingPrompt() || retryable()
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
          <Show when={showGraph()}>
            <scrollbox
              ref={(value) => { list = value }}
              width={layout().mode === "split" ? layout().graphWidth : "100%"}
              height={bodyHeight()}
              flexShrink={0}
              scrollX={false}
              contentOptions={{ flexDirection: "column" }}
              onMouseScroll={haltReveal}
            >
              <box width="100%" flexDirection="column" flexShrink={0} onSizeChange={function () { setGraphInnerWidth(this.width); setGraphContent(this.height) }}>
              <For each={layers()}>{(wave, index) => {
                const start = () => rowStart(wave.length, cardWidth(), effectiveGraphWidth())
                return <box id={`dag-dialog-wave-${index()}`} flexDirection="column">
                  <Show when={!value().observed && index() > 0}>
                    <text width="100%" wrapMode="none" fg={theme().text.muted}>{connector(centres(layers()[index() - 1].length), centres(wave.length), middle()).join("\n")}</text>
                  </Show>
                  <box width="100%" flexDirection="row" flexWrap={start() === undefined ? "wrap" : "no-wrap"} justifyContent={start() === undefined ? "center" : "flex-start"} paddingLeft={start() ?? 0} gap={1}>
                    <For each={wave}>{(node) => {
                      const chosen = () => selected() === node.id
                      const hint = () => nodeActionHint(node)
                      return <box id={`dag-dialog-node-${node.id}`} width={cardWidth()} flexShrink={0} flexDirection="column" paddingLeft={1} paddingRight={1}
                        border borderStyle={chosen() ? "heavy" : "rounded"} borderColor={cardBorderColor(node, chosen(), theme(), context.themeMode)}
                        title={borderTitle(nodeLiveGlyph(node, frame()), nodeStatusLabel(node), cardWidth(), node.attempt, nodeStatusFallbacks(node))} titleColor={nodeStatusColor(node, theme(), context.themeMode)}
                        onMouseUp={(event) => { if (event.button === 0) { setSelected(node.id); setDetailOpen(true) } }}>
                        <box flexDirection="row">
                          <text flexShrink={0} fg={theme().text.action.primary.base} attributes={1}>{`${relation(node)} `}</text>
                          <text flexGrow={1} flexShrink={1} wrapMode="none" truncate fg={chosen() ? theme().text.action.primary.base : nodeLabelColor(node, theme(), context.themeMode)} attributes={chosen() ? 1 : 0}>{displayNodeName(node, value().observed).primary}</text>
                          <Show when={node.hostPrompts?.length}>{(count) => <text flexShrink={0} fg={theme().text.feedback.warning.base}>{` [${count()}]`}</text>}</Show>
                          <Show when={kindMark(node.kind)}>{(mark) => <text flexShrink={0} fg={theme().text.muted}>{` ${mark()}`}</text>}</Show>
                        </box>
                        <Show when={displayNodeName(node, value().observed).secondary}>{(label) => <text wrapMode="none" truncate fg={theme().text.muted}>{label()}</text>}</Show>
                        <Show when={nodeCardLocation(node, value().directory ?? target().directory, { omitSharedWorktree: Boolean(shared()) })}>{(location) => <Show when={location().path} fallback={
                          <CapsuleRow width={cardWidth() - 4} rounded={rounded()} labels={[
                            ...(location().reference ? [{ text: location().reference!, ...capsules().reference }] : []),
                            ...(location().worktree ? [{ icon: "⎇", text: node.branch || "worktree", ...capsules().worktree }] : []),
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
                  <Show when={start() === undefined && wave.length > 1}><text alignSelf="center" fg={theme().text.muted}>· {wave.length} {value().observed ? "calls" : "in parallel"}</text></Show>
                </box>
              }}</For>
              </box>
            </scrollbox>
          </Show>
          <Show when={detailOpen()}>
            <box
              width={layout().mode === "split" ? layout().detailWidth : "100%"}
              height={bodyHeight()}
              flexShrink={0}
              flexDirection="column"
              border
              borderStyle="rounded"
              borderColor={theme().text.action.primary.base}
              paddingLeft={1}
              paddingRight={1}
              title={" Node details "}
              titleColor={theme().text.action.primary.base}
            >
              <Show when={current()} fallback={<text fg={theme().text.muted}>No node selected.</text>}>
                {(node) => {
                  const resTabLabel = () => resultLabel(node().attempt, node().resultAttempt)
                  const location = () => nodeDetailLocation(node(), value().directory ?? target().directory, { narrow: layout().mode === "page" })
                  return <>
                    <box flexDirection="column" flexShrink={0}>
                      <box flexDirection="row" width="100%" justifyContent="space-between">
                        <box flexDirection="row" flexShrink={1}>
                          <Show when={layout().mode === "page"}>
                            <text flexShrink={0} fg={theme().text.action.primary.base} onMouseUp={(event) => { if (event.button === 0) setDetailOpen(false) }}>‹ Graph</text>
                            <text flexShrink={0} fg={theme().text.muted}>{"  "}</text>
                          </Show>
                          <text flexShrink={0} fg={nodeStatusColor(node(), theme(), context.themeMode)} attributes={1}>{`${nodeLiveGlyph(node(), frame())} `}</text>
                          <text flexShrink={1} wrapMode="none" truncate fg={theme().text.base} attributes={1}>{displayNodeName(node(), value().observed).heading}</text>
                        </box>
                        <box flexDirection="row" flexShrink={0} marginLeft={1} gap={pixelButtons().supported ? 0 : 1}>
                          <Show when={hasSession()}><IconButton kind="open" renderer={context.renderer} theme={theme()} mode={context.themeMode} idle={chips().close} hover={chips().collapseHover} onPress={() => void open()} /></Show>
                          <IconButton kind="collapse" renderer={context.renderer} theme={theme()} mode={context.themeMode} idle={chips().close} hover={chips().collapseHover} onPress={() => setDetailOpen(false)} />
                        </box>
                      </box>
                      <Show when={canSwitchTab() || hasActions()}>
                        <box flexDirection="row" height={1} flexShrink={0} justifyContent="space-between" columnGap={2}>
                          <Show when={canSwitchTab()} fallback={<box />}>
                            <box flexDirection="row" flexShrink={1} minWidth={0} gap={2}>
                              <text
                                flexShrink={1} wrapMode="none" truncate
                                bg={activeTab() === "result" ? chips().tab.bg : undefined}
                                fg={activeTab() === "result" ? chips().tab.fg : theme().text.muted}
                                attributes={activeTab() === "result" ? 1 : 0}
                                onMouseUp={(event) => { if (event.button === 0) selectTab("result") }}
                              >
                                {` ${resTabLabel()} `}
                              </text>
                              <text
                                flexShrink={0} wrapMode="none"
                                bg={activeTab() === "task" ? chips().tab.bg : undefined}
                                fg={activeTab() === "task" ? chips().tab.fg : theme().text.muted}
                                attributes={activeTab() === "task" ? 1 : 0}
                                onMouseUp={(event) => { if (event.button === 0) selectTab("task") }}
                              >
                                {" Task "}
                              </text>
                            </box>
                          </Show>
                          <Show when={hasActions()}>
                            <box flexDirection="row" gap={1} flexShrink={1}>
                              <Show when={waiting()}>
                                <text wrapMode="none" truncate bg={chips().success.bg} fg={chips().success.fg} onMouseUp={(event) => { if (event.button === 0) void decide("approve") }}>{" ✓ Approve "}</text>
                                <text wrapMode="none" truncate bg={chips().error.bg} fg={chips().error.fg} onMouseUp={(event) => { if (event.button === 0) void decide("reject") }}>{" × Reject "}</text>
                              </Show>
                              <Show when={answerable()}>
                                <text wrapMode="none" truncate bg={chips().info.bg} fg={chips().info.fg} onMouseUp={(event) => { if (event.button === 0) void replyToQuestion() }}>{" ↩ Reply "}</text>
                              </Show>
                              <Show when={hasPendingPrompt()}>
                                <text wrapMode="none" truncate bg={chips().warning.bg} fg={chips().warning.fg} onMouseUp={(event) => { if (event.button === 0) void handleHostPrompt() }}>{" ! Handle prompt "}</text>
                              </Show>
                              <Show when={retryable()}>
                                <text wrapMode="none" truncate bg={chips().primary.bg} fg={chips().primary.fg} onMouseUp={(event) => { if (event.button === 0) void decide("retry") }}>{" ↻ Retry node "}</text>
                              </Show>
                            </box>
                          </Show>
                        </box>
                      </Show>
                      <text width="100%" wrapMode="none" truncate fg={theme().border?.base ?? theme().text.muted}>{"─".repeat(separatorWidth())}</text>
                    </box>
                    <scrollbox
                      ref={(value) => { detail = value }}
                      width="100%"
                      flexGrow={1}
                      flexShrink={1}
                      minHeight={0}
                      scrollX={false}
                      contentOptions={{ flexDirection: "column", gap: 1 }}
                    >
                      <box flexDirection="column" flexShrink={0} backgroundColor={metaBg()} paddingLeft={1} paddingRight={1}>
                        <box flexDirection="row">
                          <text width={10} flexShrink={0} fg={theme().text.faint ?? theme().text.muted}>Status</text>
                          <box flexDirection="row" flexGrow={1} flexShrink={1} flexWrap="wrap" columnGap={1}>
                            <text fg={nodeStatusColor(node(), metaTheme(), context.themeMode)}>{nodeDetailStatusLabel(node())}</text>
                            <text fg={theme().text.muted}>{`· ${nodeDetailMetadata(node())}`}</text>
                            <Show when={node().model}>
                              <text fg={theme().text.muted}>·</text>
                              <ModelIcon model={node().model} renderer={context.renderer} theme={metaTheme()} mode={context.themeMode} />
                              <text fg={theme().text.base} attributes={1}>{node().model}</text>
                            </Show>
                            <Show when={node().attempt > 1}><text fg={theme().text.muted}>{`· attempt ${node().attempt}`}</text></Show>
                          </box>
                        </box>
                        <Show when={location()?.directory}>{(label) => <box flexDirection="row">
                          <text width={10} flexShrink={0} fg={theme().text.faint ?? theme().text.muted}>Dir</text>
                          <text flexGrow={1} flexShrink={1} fg={theme().text.base}>{label()}</text>
                        </box>}</Show>
                        <Show when={location()?.badge}>{(badge) => <box width="100%" flexDirection="row" flexShrink={0}>
                          <text width={10} flexShrink={0} fg={theme().text.faint ?? theme().text.muted}>{badge().label}</text>
                          <Capsule text={badge().text} rounded={rounded()} {...capsules().detail} surface={metaBg()} />
                        </box>}</Show>
                        <Show when={modelChain()!.failed.length > 0}>
                          <box flexDirection="row">
                            <text width={10} flexShrink={0} fg={theme().text.faint ?? theme().text.muted}>Failed</text>
                            <box flexDirection="row" flexGrow={1} flexShrink={1} flexWrap="wrap" columnGap={1}>
                              <For each={modelChain()!.failed}>{(model, index) => <>
                                <ModelIcon model={model} renderer={context.renderer} theme={metaTheme()} mode={context.themeMode} />
                                <text fg={metaTheme().text.feedback.error.base}>{index() + 1 < modelChain()!.failed.length ? `${shortModelId(model)},` : shortModelId(model)}</text>
                              </>}</For>
                            </box>
                          </box>
                        </Show>
                        <Show when={modelChain()!.fallbacks.length > 0}>
                          <box flexDirection="row">
                            <text width={10} flexShrink={0} fg={theme().text.faint ?? theme().text.muted}>Fallbacks</text>
                            <box flexDirection="row" flexGrow={1} flexShrink={1} flexWrap="wrap" columnGap={1}>
                              <For each={modelChain()!.fallbacks}>{(model, index) => <>
                                <Show when={index() > 0}><text fg={theme().text.muted}>→</text></Show>
                                <ModelIcon model={model} renderer={context.renderer} theme={metaTheme()} mode={context.themeMode} />
                                <text fg={theme().text.base}>{shortModelId(model)}</text>
                              </>}</For>
                            </box>
                          </box>
                        </Show>
                        <Show when={nodeSessionReuseLabel(node())}>{(label) => <box flexDirection="row">
                          <text width={10} flexShrink={0} fg={theme().text.faint ?? theme().text.muted}>Session</text>
                          <text flexGrow={1} flexShrink={1} fg={theme().text.muted}>{label()}</text>
                        </box>}</Show>
                        <Show when={nodeReceiptSummary(node())}>{(summary) => <box flexDirection="row">
                          <text width={10} flexShrink={0} fg={theme().text.faint ?? theme().text.muted}>Receipt</text>
                          <text flexGrow={1} flexShrink={1} fg={toneColor(summary().tone, metaTheme(), context.themeMode)}>{summary().text}</text>
                        </box>}</Show>
                        <Show when={nodeRelations(node(), value(), { narrow: layout().mode === "page" })}>{(label) => <box flexDirection="row">
                          <text width={10} flexShrink={0} fg={theme().text.faint ?? theme().text.muted}>{value().observed ? "Calls" : "Flow"}</text>
                          <text flexGrow={1} flexShrink={1} fg={theme().text.base}>{label()}</text>
                        </box>}</Show>
                      </box>
                      <Show when={node().question}>{(q) => {
                        const parsed = createMemo(() => parseQuestionOptions(q().text))
                        const headerColor = () => q().phase === "awaiting_answer"
                          ? statusColor("waiting_input", theme(), context.themeMode)
                          : q().phase === "unresolved"
                            ? theme().text.feedback.error.base
                            : theme().text.muted
                        return <box flexDirection="column">
                          <text fg={headerColor()} attributes={1}>Agent question · {questionPhaseLabel(q().phase, q().answeredBy)}</text>
                          <markdown content={parsed().body} syntaxStyle={markdown()} fg={theme().text.base} tableOptions={{ style: "grid", cellPaddingX: 1 }} />
                          <Show when={parsed().options.length > 0}>
                            <For each={parsed().options}>{(option, index) => <text fg={theme().text.base}>  {index() + 1}. {option}</text>}</For>
                          </Show>
                          <Show when={q().phase === "awaiting_answer"}>
                            <text fg={statusColor("waiting_input", theme(), context.themeMode)} onMouseUp={(event) => { if (event.button === 0) void replyToQuestion() }}>↩ Reply to question</text>
                          </Show>
                        </box>
                      }}</Show>
                      <Show when={effectiveHostPrompts().length > 0}>
                        <box flexDirection="column">
                          <text fg={theme().text.feedback.warning.base} attributes={1}>Host prompts ({effectiveHostPrompts().length})</text>
                          <For each={effectiveHostPrompts()}>{(prompt) => <box flexDirection="column">
                            <Show when={prompt.kind === "permission" && prompt}>{(perm) => <>
                              <text fg={theme().text.base}>Permission · {perm().action}{perm().sessionID !== node().sessionID ? ` · session ${perm().sessionID.slice(-8)}` : ""}</text>
                              <text fg={theme().text.muted}>Resources: {perm().resources.join(", ") || "none"}</text>
                              <Show when={perm().message}><text fg={theme().text.muted}>{perm().message}</text></Show>
                              <text fg={theme().text.action.primary.base} onMouseUp={(event) => { if (event.button === 0) void handleHostPrompt(perm()) }}>Handle permission</text>
                            </>}</Show>
                            <Show when={prompt.kind === "form" && prompt}>{(form) => <>
                              <text fg={theme().text.base}>Form · {form().title}{form().sessionID !== node().sessionID ? ` · session ${form().sessionID.slice(-8)}` : ""}</text>
                              <text fg={theme().text.action.primary.base} onMouseUp={(event) => { if (event.button === 0) void handleHostPrompt(form()) }}>Answer form</text>
                            </>}</Show>
                          </box>}</For>
                        </box>
                      </Show>
                      <Show when={node().prompt}>{(prompt) => (
                        <box flexDirection="column">
                          <text fg={theme().text.action.primary.base} attributes={1}>Approval request</text>
                          <markdown content={prompt()} syntaxStyle={markdown()} fg={theme().text.base} tableOptions={{ style: "grid", cellPaddingX: 1 }} />
                        </box>
                      )}</Show>
                      <Show when={node().error}>{(error) => (
                        <box flexDirection="column">
                          <text fg={theme().text.feedback.error.base} attributes={1}>Error</text>
                          <text fg={theme().text.base}>{error()}</text>
                        </box>
                      )}</Show>
                      <Show when={activeTab() === "result" && node().result}>{(result) => {
                        const shown = createMemo(() => nodeResult(result()))
                        return <box flexDirection="column">
                          <Show when={!canSwitchTab()}>
                            <text fg={theme().text.muted} attributes={1}>{resTabLabel()}</text>
                          </Show>
                          <Show when={shown().markdown} fallback={<text fg={theme().text.base}>{shown().text}</text>}>
                            <markdown content={shown().text} syntaxStyle={markdown()} fg={theme().text.base} tableOptions={{ style: "grid", cellPaddingX: 1 }} />
                          </Show>
                        </box>
                      }}</Show>
                      <Show when={activeTab() === "task" && node().task}>{(task) => (
                        <box flexDirection="column">
                          <Show when={!canSwitchTab()}>
                            <text fg={theme().text.action.primary.base} attributes={1}>Task</text>
                          </Show>
                          <markdown content={task()} syntaxStyle={markdown()} fg={theme().text.base} tableOptions={{ style: "grid", cellPaddingX: 1 }} />
                        </box>
                      )}</Show>
                      <Show when={!node().result && !node().task && !node().error && !node().prompt && !node().question && effectiveHostPrompts().length === 0}>
                        <text fg={theme().text.muted}>No result yet.</text>
                      </Show>
                    </scrollbox>
                  </>
                }}
              </Show>
            </box>
          </Show>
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
