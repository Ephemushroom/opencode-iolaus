import { usePlugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import { NativeImage, type BoxRenderable, type ScrollBoxRenderable } from "@opentui/core"
import { onResize } from "@opentui/solid"
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js"
import { trace } from "../shared/trace"
import { WorktreeIcon } from "./worktree-icon"
import { WorktreeDetails, WorktreeLegend } from "./worktree-details"
import { PixelCapsule, pixelCapsuleSupport } from "./pixel-capsule"
import { createImageCache, modelIconBackdrop } from "./model-icon"
import { createWorktreeStrip } from "./worktree-strip"
import { roundedCapsuleSupport } from "./capsule"
import { useHomeRepoData, useWideDialog } from "./hooks"
import { IconButton } from "./icon-button"
import { dialogBodyHeight, revealScroll, SPLIT_MIN_WIDTH } from "./layout"
import { measureCellWidth } from "./measure"
import {
  bindingScopeLabel,
  driftText,
  homeRepoCounts,
  homeRepoSections,
  homeRepoSelectableRows,
  homeRepoSelection,
  nextHomeRepoFilter,
  rowPrimaryLabel,
  rowSecondaryLine,
  rowIcon,
  rowUnbindableBindings,
  worktreeBadgeWidth,
  worktreeColumns,
  worktreeStatusLayout,
  type HomeRepoCounts,
  type HomeRepoFilter,
  type HomeRepoSection,
  type HomeRepoSelectableRow,
  type WorktreeBadge,
  type WorktreeStatus,
} from "./homerepo-view"
import {
  calibrateColor,
  calibratedTheme,
  capsuleColors,
  detailChipColors,
  detailMetaBackdrop,
  formatDisplayPath,
  worktreeColors,
  worktreeTeal,
  worktreeIdentityColors,
  type DagTheme,
  type ThemeMode,
} from "./view"

export function HomeRepoFilters(props: {
  readonly width: number
  readonly room: number
  readonly counts?: HomeRepoCounts
  readonly filter: HomeRepoFilter
  readonly theme: DagTheme
  readonly context: Context
  readonly onSelect: (filter: HomeRepoFilter) => void
}) {
  const tray = () => detailMetaBackdrop(props.theme, props.context.themeMode)
  const active = () => detailChipColors({ ...props.theme, background: { base: tray() } }, props.context.themeMode, "tab")
  const muted = () => calibrateColor(props.theme.text.muted, { ...props.theme, background: { base: tray() } }, props.context.themeMode)
  const labels = createMemo(() => {
    const counts = props.counts
    const full = { all: "All", warnings: "Warnings", bound: "Bound" }
    const digits = counts ? `${counts.all}${counts.warnings}${counts.bound}`.length : 3
    const room = props.room - (props.width >= 48 ? 2 : 0)
    const required = Object.values(full).join("").length + 6 + digits
    const names = room >= required ? full : { all: "A", warnings: "W", bound: "B" }
    return { names, pad: room >= required + 3 ? " " : "" }
  })
  return (
    <box flexDirection="row" flexShrink={1} minWidth={0} height={1} backgroundColor={tray()} paddingLeft={props.width >= 48 ? 1 : 0} paddingRight={props.width >= 48 ? 1 : 0}>
      <For each={["all", "warnings", "bound"] as const}>{(item) => (
        <text
          flexShrink={1} minWidth={0} wrapMode="none" truncate
          bg={props.filter === item ? active().bg : tray()}
          fg={props.filter === item ? active().fg : muted()}
          attributes={props.filter === item ? 1 : 0}
          onMouseUp={(event) => { if (event.button === 0) props.onSelect(item) }}
        >
          {`${labels().pad}${labels().names[item]} ${props.counts?.[item] ?? "…"} `}
        </text>
      )}</For>
    </box>
  )
}

function RepoSectionHeader(props: {
  readonly preview?: boolean
  readonly spaced: boolean
  readonly section: HomeRepoSection
  readonly width: number
  readonly theme: DagTheme
  readonly mode: ThemeMode
  readonly renderer: Context["renderer"]
}) {
  const faint = () => calibrateColor(props.theme.text.faint ?? props.theme.text.muted, props.theme, props.mode)
  const statusFg = () => props.section.statusTone === "error"
    ? props.theme.text.feedback.error.base
    : props.section.statusTone === "warning"
      ? props.theme.text.feedback.warning.base
      : faint()
  const measure = (text: string) => measureCellWidth(text, props.renderer)
  const status = () => props.preview && props.section.statusTone === "muted" ? "…" : props.section.statusText
  const metadata = createMemo(() => {
    const repo = props.section.repo
    const showProd = repo.prodBranch && !props.section.rows.some(row => row.kind === "worktree" && row.worktree.role === "main" && row.worktree.branch === repo.prodBranch)
    return [repo.colocatedJj && "jj", showProd && `prod: ${repo.prodBranch}`].filter(Boolean).join(" · ")
  })
  const count = () => ` ${props.section.rows.length} `
  const dashes = () => "─".repeat(Math.max(0, props.width - 5 - measure(props.section.label + count() + metadata())
    - (props.section.repo.worktrunkReady ? (metadata() ? 3 : 2) : 0) - (status() ? measure(` · ${status()}`) : 0)))
  return (
    <box flexDirection="row" width="100%" height={1} flexShrink={0} marginTop={props.spaced ? 1 : 0}>
      <WorktreeIcon kind="repo" renderer={props.renderer} mode={props.mode} fg={faint()} bg={props.theme.background?.base} />
      <text marginLeft={1} flexShrink={1} minWidth={0} wrapMode="none" truncate attributes={1} fg={props.theme.text.base}>{props.section.label}</text>
      <text flexShrink={0} fg={faint()}>{count()}</text>
      <Show when={props.section.repo.worktrunkReady}>
        <WorktreeIcon kind="layers-ready" renderer={props.renderer} mode={props.mode} fg={worktreeTeal(props.theme, props.mode)} bg={props.theme.background?.base} />
      </Show>
      <Show when={metadata()}><text marginLeft={props.section.repo.worktrunkReady ? 1 : 0} flexShrink={1} minWidth={0} wrapMode="none" truncate fg={faint()}>{metadata()}</text></Show>
      <Show when={status()}><text flexShrink={1} minWidth={0} wrapMode="none" truncate fg={statusFg()}>{` · ${status()}`}</text></Show>
      <Show when={dashes()}>{(rule) => <text marginLeft={1} flexShrink={1} minWidth={0} wrapMode="none" fg={props.theme.border?.base ?? faint()}>{rule()}</text>}</Show>
    </box>
  )
}

const acquireStrip = createImageCache("Worktree strips require a native scene")
type Strip = ReturnType<typeof createWorktreeStrip>

export function HomeRepoRow(props: {
  readonly last: boolean
  readonly rounded: boolean
  readonly collapsed: boolean
  readonly row: HomeRepoSelectableRow
  readonly selected: boolean
  readonly width: number
  readonly statusWidth: number
  readonly badges: WorktreeStatus
  readonly strip?: Strip
  readonly onImageError: () => void
  readonly context: Context
  readonly theme: DagTheme
  readonly onSelect: () => void
}) {
  const selection = createMemo(() => worktreeColors(props.theme, props.context.themeMode, "selection"))
  const background = () => props.selected ? selection().bg : props.theme.background?.base
  const rowTheme = createMemo(() => {
    const base = background()
    return calibratedTheme({ ...props.theme, background: base ? { base } : undefined }, props.context.themeMode)
  })
  const icon = () => rowIcon(props.row)
  const measure = (text: string) => measureCellWidth(text, props.context.renderer)
  const mutedText = () => calibrateColor(rowTheme().text.muted, rowTheme(), props.context.themeMode)
  const teal = createMemo(() => worktreeTeal(rowTheme(), props.context.themeMode))
  const rootColor = () => calibrateColor(worktreeIdentityColors(rowTheme(), props.context.themeMode, "root").fg, rowTheme(), props.context.themeMode)
  const glyphColor = () => {
    if (icon() === "error") return rowTheme().text.feedback.error.base
    if (icon() === "warn") return rowTheme().text.feedback.warning.base
    if (icon() === "home") return rootColor()
    return calibrateColor(capsuleColors(rowTheme(), props.context.themeMode, "worktree").iconFg!, rowTheme(), props.context.themeMode)
  }
  const labelColor = () => icon() === "error"
    ? rowTheme().text.feedback.error.base
    : props.selected ? selection().fg : rowTheme().text.base
  const primary = () => rowPrimaryLabel(props.row)
  const root = () => props.row.kind === "worktree" && props.row.worktree.role === "main"
  const production = () => props.row.kind === "worktree" && !props.row.worktree.detached
    && Boolean(props.row.repo.prodBranch) && props.row.worktree.branch === props.row.repo.prodBranch
  const columns = createMemo(() => worktreeColumns(props.width))
  const drift = (direction: "ahead" | "behind") => props.row.kind === "worktree" ? driftText(props.row.worktree, direction, columns().digits) : ""
  const badges = () => props.badges
  const changeChip = createMemo(() => worktreeColors(rowTheme(), props.context.themeMode, "changes"))
  const badgeColor = (badge: WorktreeBadge) => {
    const text = rowTheme().text
    if (badge.kind === "error" || badge.text === "stale") return text.feedback.error.base
    if (badge.kind === "file-diff" && badge.text !== "?") return changeChip().fg
    if (badge.kind === "link") return teal()
    if (badge.kind === "layers") return calibrateColor(selection().fg, rowTheme(), props.context.themeMode)
    if (badge.kind === "merge") return rootColor()
    return mutedText()
  }
  const image = createMemo(() => {
    const strip = props.strip, { visible, pixelWidth } = badges()
    if (!strip || !pixelWidth) return
    const mode = props.context.themeMode
    const surface = modelIconBackdrop(background(), mode)
    const colors = visible.map(badge => modelIconBackdrop(badgeColor(badge), mode))
    const pill = modelIconBackdrop(changeChip().bg, mode)
    const key = JSON.stringify([strip.cellWidth, strip.height, visible, surface, colors, pill])
    try {
      const lease = acquireStrip(props.context.renderer, key, owner => {
        const { pixels, width, height } = strip.render(visible, surface, colors, pill)
        return NativeImage.fromRgba(pixels, width, height, width * 4, { owner })
      })
      onCleanup(lease.release)
      return lease.image
    } catch {
      queueMicrotask(props.onImageError)
      return undefined
    }
  })
  const path = () => props.collapsed && props.selected ? rowSecondaryLine(props.row).path : undefined

  return (
    <box
      id={`homerepo-row-${props.row.id}`}
      ref={(row) => { if (!props.context.renderer.nativeScene) row.getLayout() }}
      flexDirection="column"
      width="100%"
      height={path() ? "auto" : 1}
      flexShrink={0}
      backgroundColor={background()}
      onMouseUp={(event) => { if (event.button === 0) props.onSelect() }}
    >
      <box flexDirection="row" width={props.width} height={1}>
        <text width={columns().prefix - 3} height={1} flexShrink={0} fg={props.selected ? selection().fg : props.theme.border?.base ?? mutedText()}>{props.selected ? "▌" : props.last ? "└" : "│"}</text>
        <WorktreeIcon kind={icon()} renderer={props.context.renderer} mode={props.context.themeMode} fg={glyphColor()} bg={background()} />
        <box flexDirection="row" flexGrow={1} flexShrink={1} flexBasis={0} minWidth={0} marginLeft={1} marginRight={root() && props.width < 48 ? 0 : 1}>
          <text flexShrink={1} minWidth={0} wrapMode="none" truncate attributes={production() || props.selected ? 1 : 0} fg={labelColor()}>{primary()}</text>
          <Show when={root()}><text flexShrink={0} fg={rootColor()}>{" @root"}</text></Show>
        </box>
        <Show when={badges().visible.length || badges().showHidden}>
          <box flexDirection="row" width={props.statusWidth} flexShrink={0} gap={badges().spacing}>
            <Show when={image()}>{source => <image source={source()} width={badges().pixelWidth} height={1} fit="fill" flexShrink={0} onError={props.onImageError} />}</Show>
            <For each={badges().pixelWidth ? [] : badges().visible}>{badge => {
              if (badge.kind === "file-diff" && badge.text !== "?") {
                return <PixelCapsule renderer={props.context.renderer} mode={props.context.themeMode} icon="±" text={badge.text}
                  align="left" width={worktreeBadgeWidth(badge, measure)} rounded={props.rounded} surface={background()} {...changeChip()} />
              }
              return <box flexDirection="row" flexShrink={0}>
                <WorktreeIcon kind={badge.kind} renderer={props.context.renderer} mode={props.context.themeMode} fg={badgeColor(badge)} bg={background()} />
                <Show when={badge.text}><text fg={badgeColor(badge)}>{badge.text}</text></Show>
              </box>
            }}</For>
            <Show when={badges().showHidden}><text fg={mutedText()}>{`+${badges().hidden}`}</text></Show>
          </box>
        </Show>
        <Show when={columns().drift}>
          <box flexDirection="row" flexShrink={0} gap={columns().gap}>
            <For each={["ahead", "behind"] as const}>{direction => {
              const color = () => direction === "ahead" && drift(direction) !== "?" ? teal() : mutedText()
              return <box flexDirection="row" width={columns().drift} flexShrink={0}>
                <Show when={drift(direction)}>
                  <WorktreeIcon kind={direction} renderer={props.context.renderer} mode={props.context.themeMode} fg={color()} bg={background()} />
                  <text fg={color()}>{drift(direction)}</text>
                </Show>
              </box>
            }}</For>
          </box>
        </Show>
      </box>
      <Show when={path()}>{value => <text marginLeft={columns().prefix} marginRight={2} wrapMode="char" fg={mutedText()}>{value()}</text>}</Show>
    </box>
  )
}

export function HomeRepoDialog(props: {
  readonly sessionID: string
  readonly initialFilter?: HomeRepoFilter
  readonly initialSelectedID?: string
  readonly initialDetails?: boolean
  readonly context?: Context
}) {
  const context = props.context ?? usePlugin()
  const rounded = roundedCapsuleSupport(context.renderer)
  const [helpHover, setHelpHover] = createSignal(false)
  const theme = createMemo(() => calibratedTheme(context.theme.surface?.("dialog") ?? context.theme, context.themeMode))
  const chips = createMemo(() => ({
    close: detailChipColors(theme(), context.themeMode, "close"),
    hover: detailChipColors(theme(), context.themeMode, "collapseHover"),
    panel: worktreeColors(theme(), context.themeMode, "selection"),
    panelHover: worktreeColors(theme(), context.themeMode, "hover"),
    error: detailChipColors(theme(), context.themeMode, "error"),
  }))
  const { rpc, target, state, refresh, apply } = useHomeRepoData({ context, sessionID: props.sessionID })
  const [filter, setFilter] = createSignal<HomeRepoFilter>(props.initialFilter ?? "all")
  const [selectedID, setSelectedID] = createSignal<string | undefined>(props.initialSelectedID)
  const [focused, setFocused] = createSignal(false)
  const [details, setDetails] = createSignal(props.initialDetails ?? true)
  const [legend, setLegend] = createSignal(false)
  const [unbinding, setUnbinding] = createSignal(false)
  const [width, setWidth] = createSignal(Math.max(20, Math.min(88, (context.renderer.width || 90) - 2)))
  const [height, setHeight] = createSignal(context.renderer.height)
  const helpColors = () => helpHover() ? chips().hover : chips().close
  const labeled = () => width() >= (state().refreshing || state().preview ? 80 : 68)
  let panel: BoxRenderable | undefined
  let listBox: ScrollBoxRenderable | undefined
  let detailBox: ScrollBoxRenderable | undefined
  let legendBox: ScrollBoxRenderable | undefined
  let alive = true
  onCleanup(() => { alive = false })

  const counts = createMemo(() => state().status === "ready" && !state().preview ? homeRepoCounts(state().view) : undefined)
  const sections = createMemo(() => homeRepoSections(state().view, filter()))
  const selectableRows = createMemo(() => homeRepoSelectableRows(sections()))
  const selectedRow = createMemo(() => selectableRows().find((row) => row.id === selectedID()))
  const position = createMemo(() => {
    const row = selectedRow()
    return row ? `${selectableRows().indexOf(row) + 1} / ${selectableRows().length}` : ""
  })
  const canUnbind = createMemo(() => !state().preview && !unbinding() && rowUnbindableBindings(selectedRow()).length > 0)

  const close = () => context.ui.dialog.clear()

  const bodyHeight = createMemo(() => {
    const chrome = 6 + (state().error ? 1 : 0) + (state().view?.syncStatus === "unavailable" ? 1 : 0)
    return dialogBodyHeight(height(), chrome)
  })
  const inspecting = () => details() && selectedRow()
  const split = () => width() >= SPLIT_MIN_WIDTH
  const listWidth = () => inspecting() && split() ? Math.floor(width() * 0.62) : width()
  const rowWidth = () => Math.max(1, listWidth() - (listWidth() < 50 ? 1 : 2))
  const pixels = pixelCapsuleSupport(context.renderer)
  const [failed, setFailed] = createSignal<ReturnType<typeof pixels>>()
  const strip = createMemo(() => {
    const frame = pixels()
    if (frame.supported && failed() !== frame) return createWorktreeStrip(frame.cellWidth, frame.cellHeight)
  })
  const rail = createMemo(() => worktreeStatusLayout(selectableRows(), worktreeColumns(rowWidth()).status,
    text => measureCellWidth(text, context.renderer), strip()?.columns))
  const listHeight = () => inspecting() && !split() ? Math.floor(bodyHeight() / 2) : bodyHeight()
  const showLegend = (open: boolean) => {
    stopReveal("closed")
    if (open) listBox = undefined
    setLegend(open)
    panel?.focus()
  }
  const toggleDetails = () => { setDetails(value => !value); panel?.focus() }
  const scrollPane = (direction: number, page = true) => {
    const box = legend() ? legendBox : inspecting() ? detailBox : undefined
    if (box) box.scrollBy(direction * (page ? Math.max(1, box.viewport.height - 1) : 1))
  }

  createEffect(on([() => state().status === "ready" ? selectableRows() : undefined, () => state().preview], ([rows, preview]) => {
    if (preview && selectedID() && (!rows?.length || selectedID() === props.initialSelectedID)) return
    setSelectedID(homeRepoSelection(rows, selectedID()))
  }))

  let revealing = false
  let deadline = 0
  function reveal() {
    const id = selectedID(), box = listBox
    if (!id || !box) return false
    const row = box.content?.findDescendantById?.(`homerepo-row-${id}`)
    if (!row) return false
    const before = box.scrollTop
    box.scrollTop = revealScroll(before, row.y - box.viewport.y, row.height, box.viewport.height)
    return box.scrollTop !== before
  }
  function stopReveal(reason: "settled" | "scroll" | "timeout" | "closed") {
    if (!revealing) return
    revealing = false
    context.renderer.off("frame", onFrame)
    trace("iolaus.tui.homerepo.reveal.stop", { reason, selectedID: selectedID() })
  }
  function onFrame() {
    if (Date.now() > deadline) return stopReveal("timeout")
    try {
      if (reveal() || context.renderer.root?.isDirty) return
    } catch (error) {
      trace("iolaus.tui.homerepo.reveal.failed", { error: String(error) })
    }
    stopReveal("settled")
  }
  function startReveal() {
    if (!listBox?.content?.findDescendantById) {
      const id = selectedID()
      if (id && typeof listBox?.scrollChildIntoView === "function") listBox.scrollChildIntoView(`homerepo-row-${id}`)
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

  const visibleSelection = createMemo(() => selectableRows().find((row) => row.id === selectedID())?.id)
  createEffect(on([visibleSelection, width, listHeight, details, legend, sections], () => {
    if (!legend() && visibleSelection()) startReveal()
    else stopReveal("closed")
  }))
  onCleanup(() => stopReveal("closed"))

  useWideDialog(context, () => panel)
  onResize((_width, nextHeight) => {
    setHeight(nextHeight)
    if (panel && panel.width > 2) setWidth(panel.width - 2)
  })
  onMount(() => {
    context.ui.dialog.set?.({ size: "xlarge", centered: true })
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
  onCleanup(() => trace("iolaus.tui.homerepo.closed", { sessionID: props.sessionID }))

  const move = (delta: number) => {
    const rows = selectableRows()
    if (rows.length === 0) return
    const index = rows.findIndex((row) => row.id === selectedID())
    const current = index >= 0 ? index : 0
    const next = rows[Math.min(rows.length - 1, Math.max(0, current + delta))]
    if (next) setSelectedID(next.id)
  }

  const selectFilter = (next: HomeRepoFilter) => {
    if (filter() === next) return
    setFilter(next)
    trace("iolaus.tui.homerepo.filter", { sessionID: props.sessionID, filter: next })
  }

  const cycleFilter = () => selectFilter(nextHomeRepoFilter(filter()))

  const triggerRefresh = async () => {
    if (state().status === "loading" || state().refreshing) return
    trace("iolaus.tui.homerepo.refresh", { sessionID: props.sessionID })
    await refresh()
  }

  const unbindSelected = async () => {
    const row = selectedRow()
    const bindings = rowUnbindableBindings(row)
    if (legend() || !row || !canUnbind()) return
    const currentFilter = filter()
    const currentID = row.id
    const currentDetails = details()
    const destination = target()
    let chosen = bindings[0]
    if (bindings.length > 1) {
      const picked = await context.ui.dialog.select({
        title: "Unbind metadata",
        placeholder: "Removes only the Iolaus DB binding; Git worktree files are untouched.",
        options: bindings.map((binding) => ({
          title: bindingScopeLabel(binding),
          value: binding,
          description: `${binding.branch} · ${formatDisplayPath(binding.boundPath)}`,
        })),
      })
      const reopen = () => {
        const route = context.ui.router.current()
        if (route.type === "session" && route.sessionID === props.sessionID) {
          context.ui.dialog.show(() => (
            <HomeRepoDialog sessionID={props.sessionID} initialFilter={currentFilter} initialSelectedID={currentID} initialDetails={currentDetails} context={props.context} />
          ))
        }
      }
      if (!picked) {
        reopen()
        return
      }
      chosen = picked
      try {
        await rpc.homeRepoUnbind({
          sessionID: destination.sessionID,
          commonDir: row.repo.commonDir,
          scopeKind: chosen.scopeKind,
          scopeKey: chosen.scopeKey,
          expectedPath: chosen.boundPath,
          expectedBranch: chosen.branch,
        }, { location: { directory: destination.directory } })
        trace("iolaus.tui.homerepo.unbind", { sessionID: props.sessionID, scopeKind: chosen.scopeKind, scopeKey: chosen.scopeKey })
        context.ui.toast.show({
          variant: "info",
          title: "Iolaus Home Repo",
          message: `Unbound ${bindingScopeLabel(chosen)} (worktree files kept)`,
        })
      } catch (error) {
        context.ui.toast.show({
          variant: "error",
          title: "Iolaus Home Repo",
          message: error instanceof Error ? error.message : String(error),
        })
      } finally {
        reopen()
      }
      return
    }
    setUnbinding(true)
    try {
      const updated = await rpc.homeRepoUnbind({
        sessionID: destination.sessionID,
        commonDir: row.repo.commonDir,
        scopeKind: chosen.scopeKind,
        scopeKey: chosen.scopeKey,
        expectedPath: chosen.boundPath,
        expectedBranch: chosen.branch,
      }, { location: { directory: destination.directory } })
      if (alive && destination.sessionID === target().sessionID && destination.directory === target().directory) apply(updated)
      trace("iolaus.tui.homerepo.unbind", { sessionID: props.sessionID, scopeKind: chosen.scopeKind, scopeKey: chosen.scopeKey })
      context.ui.toast.show({
        variant: "info",
        title: "Iolaus Home Repo",
        message: `Unbound ${bindingScopeLabel(chosen)} (worktree files kept)`,
      })
    } catch (error) {
      context.ui.toast.show({
        variant: "error",
        title: "Iolaus Home Repo",
        message: error instanceof Error ? error.message : String(error),
      })
      if (alive) void refresh()
    } finally {
      if (alive) setUnbinding(false)
    }
  }

  context.keymap.layer(() => ({
    mode: "global",
    target: () => panel,
    enabled: focused(),
    priority: 10,
    commands: [
      { id: "iolaus.homerepo.down", title: "Iolaus Home Repo: next worktree", bind: "j,down", run: () => legend() ? scrollPane(1, false) : move(1) },
      { id: "iolaus.homerepo.up", title: "Iolaus Home Repo: previous worktree", bind: "k,up", run: () => legend() ? scrollPane(-1, false) : move(-1) },
      { id: "iolaus.homerepo.pageup", bind: "pageup", run: () => legend() ? scrollPane(-1) : move(-Math.max(1, Math.floor(listHeight() / 2))) },
      { id: "iolaus.homerepo.pagedown", bind: "pagedown", run: () => legend() ? scrollPane(1) : move(Math.max(1, Math.floor(listHeight() / 2))) },
      { bind: "[", run: () => scrollPane(-1) },
      { bind: "]", run: () => scrollPane(1) },
      { id: "iolaus.homerepo.legend", bind: "?,shift+?,shift+/", run: () => showLegend(!legend()) },
      { id: "iolaus.homerepo.details", bind: "d", run: () => { if (!legend()) toggleDetails() } },
      { id: "iolaus.homerepo.filter", title: "Iolaus Home Repo: cycle filter", bind: "f", run: () => { if (!legend()) cycleFilter() } },
      { id: "iolaus.homerepo.refresh", title: "Iolaus Home Repo: refresh", bind: "r", run: () => { if (!legend()) void triggerRefresh() } },
      { id: "iolaus.homerepo.unbind", title: "Iolaus Home Repo: unbind selected", bind: "u", enabled: () => !legend() && canUnbind(), run: () => void unbindSelected() },
      { bind: "escape", run: () => legend() ? showLegend(false) : close() },
    ],
  }))

  const hasRepos = () => Boolean(state().view?.isHomeRepo && state().view!.repositories.length > 0)
  const shortcuts = createMemo(() => {
    if (state().preview && width() < 48) return `${state().refreshing ? "Checking…" : "Unverified"} · r refresh`
    const hints = ["d details", ...(canUnbind() ? ["u unbind"] : []), "f filter", "r refresh",
      ...(details() ? ["[ ] scroll"] : []), "↑/↓ j/k select", "PgUp/PgDn page"]
    const available = width() - 12 - (width() >= 104 && position() ? position().length + 1 : 0)
    while (hints.length > 1 && measureCellWidth(hints.join(" · "), context.renderer) > available) hints.pop()
    return hints.join(" · ")
  })

  return (
    <box
      ref={(value) => { panel = value }}
      focusable
      flexDirection="column"
      paddingLeft={1}
      paddingRight={1}
      paddingBottom={1}
      onMouseDown={(event) => { if (event.button === 0) { panel?.focus(); event.preventDefault?.() } }}
      onSizeChange={function () { setWidth(Math.max(0, this.width - 2)) }}
    >
      <Show when={!legend()} fallback={
        <WorktreeLegend context={context} theme={theme()} width={width()} height={bodyHeight() + 4} scrollRef={box => { legendBox = box }} onClose={() => showLegend(false)} />
      }>
      <box flexDirection="row" justifyContent="space-between" width="100%" height={1}>
        <box flexDirection="row" flexShrink={1} minWidth={0} gap={2}>
          <HomeRepoFilters width={width()} room={width() - (labeled() ? 31 : 11)} counts={counts()} filter={filter()} theme={theme()} context={context} onSelect={selectFilter} />
          <Show when={state().preview ? width() >= 48 : state().refreshing}>
            <text flexShrink={1} minWidth={0} wrapMode="none" truncate fg={theme().text.muted}>{state().preview ? state().refreshing ? "checking…" : "unverified" : "refreshing…"}</text>
          </Show>
        </box>
        <box flexDirection="row" flexShrink={0} gap={1}>
          <box flexDirection="row" height={1} paddingLeft={1} paddingRight={labeled() ? 1 : 0} flexShrink={0} backgroundColor={helpColors().bg}
            onMouseOver={() => setHelpHover(true)} onMouseOut={() => setHelpHover(false)}
            onMouseUp={event => { if (event.button === 0) { setHelpHover(false); showLegend(true) } }}>
            <WorktreeIcon kind="help" renderer={context.renderer} mode={context.themeMode} fg={helpColors().fg} bg={helpColors().bg} />
            <Show when={labeled()}><text fg={helpColors().fg}>Legend</text></Show>
          </box>
          <IconButton kind={details() ? "collapse" : "expand"} renderer={context.renderer} theme={theme()} mode={context.themeMode}
            label={labeled() ? details() ? "Hide details" : "Show details" : undefined} idle={chips().panel} hover={chips().panelHover} onPress={toggleDetails} />
          <IconButton kind="close" renderer={context.renderer} theme={theme()} mode={context.themeMode} idle={chips().close} hover={chips().error} onPress={close} />
        </box>
      </box>
      <text height={1} flexShrink={0} wrapMode="none" fg={theme().border?.base ?? theme().text.muted}>{"─".repeat(Math.max(0, width()))}</text>

      <Show when={state().view?.syncStatus === "unavailable"}>
        <text wrapMode="none" truncate fg={theme().text.feedback.warning.base}>Reference sync unavailable; showing cached repositories.</text>
      </Show>
      <Show when={state().status === "loading"}>
        <text marginTop={1} fg={theme().text.muted}>Loading worktrees...</text>
      </Show>
      <Show when={state().error}>{(error) => (
        <text wrapMode="none" truncate fg={theme().text.feedback.error.base}>{state().status === "error" ? "Worktrees unavailable" : "Could not refresh worktrees"}: {error()}</text>
      )}</Show>
      <Show when={state().preview && sections().length === 0}>
        <text marginTop={1} fg={theme().text.muted}>{state().refreshing ? "Checking worktrees…" : "Worktrees not verified."}</text>
      </Show>
      <Show when={state().status === "ready" && !state().preview && !hasRepos()}>
        <text marginTop={1} fg={theme().text.muted}>No local references configured in this workspace.</text>
      </Show>
      <Show when={state().status === "ready" && !state().preview && hasRepos() && sections().length === 0}>
        <text marginTop={1} fg={theme().text.muted}>No matching worktrees. Press f to change filter.</text>
      </Show>

      <Show when={sections().length > 0}>
        <box flexDirection={split() ? "row" : "column"} width="100%" height={bodyHeight()}>
        <scrollbox
          ref={(value) => { listBox = value; startReveal() }}
          width={listWidth()}
          height={listHeight()}
          flexShrink={0}
          scrollX={false}
          contentOptions={{ flexDirection: "column" }}
          onMouseScroll={haltReveal}
        >
          <For each={sections()}>{(section, sectionIndex) => <>
            <RepoSectionHeader spaced={sectionIndex() > 0 && listHeight() >= 14} section={section} preview={state().preview} width={listWidth() - 2} theme={theme()} mode={context.themeMode} renderer={context.renderer} />
            <For each={section.rows}>{(row, index) => (
              <HomeRepoRow
                rounded={rounded()}
                last={index() === section.rows.length - 1}
                collapsed={!details()}
                row={row}
                selected={selectedID() === row.id}
                width={rowWidth()}
                statusWidth={rail().width}
                badges={rail().items.get(row)!}
                strip={strip()}
                onImageError={() => setFailed(pixels())}
                context={context}
                theme={theme()}
                onSelect={() => setSelectedID(row.id)}
              />
            )}</For>
          </>}</For>
        </scrollbox>
        <Show when={inspecting()}>{row => <>
          <text width={split() ? 1 : width()} height={split() ? bodyHeight() : 1} flexShrink={0} fg={theme().border?.base ?? theme().text.muted}>
            {split() ? Array(bodyHeight()).fill("│").join("\n") : "─".repeat(width())}
          </text>
          <WorktreeDetails context={context} theme={theme()} row={row()} preview={Boolean(state().preview)}
            width={split() ? width() - listWidth() - 1 : width()} height={split() ? bodyHeight() : bodyHeight() - listHeight() - 1}
            scrollRef={box => { detailBox = box }} />
        </>}</Show>
        </box>
      </Show>

      <box flexDirection="row" width="100%" marginTop={1}>
        <Show when={unbinding()} fallback={<>
          <text flexShrink={1} wrapMode="none" truncate fg={theme().text.muted}>{shortcuts()}</text>
          <text flexShrink={0} fg={theme().text.muted}> · Esc close</text>
          <Show when={width() >= 104 && position()}>{label => <><box flexGrow={1} /><text flexShrink={0} fg={theme().text.muted}>{label()}</text></>}</Show>
        </>}>
          <text fg={theme().text.muted}>Unbinding...</text>
        </Show>
      </box>
      </Show>
    </box>
  )
}
