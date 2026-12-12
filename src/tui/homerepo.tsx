import { usePlugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import type { BoxRenderable, ScrollBoxRenderable } from "@opentui/core"
import { onResize } from "@opentui/solid"
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js"
import { trace } from "../shared/trace"
import { Capsule, roundedCapsuleSupport } from "./capsule"
import { useHomeRepoData, useWideDialog } from "./hooks"
import { IconButton } from "./icon-button"
import { dialogBodyHeight, revealScroll } from "./layout"
import { measureCellWidth } from "./measure"
import {
  bindingScopeLabel,
  fitWorktreeTags,
  homeRepoCounts,
  homeRepoSections,
  homeRepoSelectableRows,
  homeRepoSelection,
  nextHomeRepoFilter,
  rowPrimaryLabel,
  rowSecondaryLine,
  rowStatusDisplay,
  rowUnbindableBindings,
  type HomeRepoCounts,
  type HomeRepoFilter,
  type HomeRepoSection,
  type HomeRepoSelectableRow,
  type HomeRepoTagTone,
} from "./homerepo-view"
import {
  calibrateColor,
  calibratedTheme,
  capsuleColors,
  detailChipColors,
  detailMetaBackdrop,
  formatDisplayPath,
  worktreeIdentityColors,
  type DagTheme,
  type ThemeMode,
} from "./view"

export function HomeRepoFilters(props: {
  readonly counts?: HomeRepoCounts
  readonly filter: HomeRepoFilter
  readonly theme: DagTheme
  readonly context: Context
  readonly onSelect: (filter: HomeRepoFilter) => void
}) {
  const tray = () => detailMetaBackdrop(props.theme, props.context.themeMode)
  const active = () => detailChipColors({ ...props.theme, background: { base: tray() } }, props.context.themeMode, "tab")
  const muted = () => calibrateColor(props.theme.text.muted, { ...props.theme, background: { base: tray() } }, props.context.themeMode)
  return (
    <box flexDirection="row" flexShrink={0} height={1} backgroundColor={tray()} paddingLeft={1} paddingRight={1}>
      <For each={["all", "warnings", "bound"] as const}>{(item) => (
        <text
          flexShrink={0}
          bg={props.filter === item ? active().bg : tray()}
          fg={props.filter === item ? active().fg : muted()}
          attributes={props.filter === item ? 1 : 0}
          onMouseUp={(event) => { if (event.button === 0) props.onSelect(item) }}
        >
          {` ${item === "all" ? "All" : item === "warnings" ? "Warnings" : "Bound"} ${props.counts?.[item] ?? "…"} `}
        </text>
      )}</For>
    </box>
  )
}

function RepoSectionHeader(props: {
  readonly preview?: boolean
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
  const shrinkLabel = () => measure(props.section.label) > Math.max(12, props.width - 10)
  const dashes = createMemo(() => {
    const labelW = measure(props.section.label)
    const statusW = status() ? measure(` · ${status()}`) : 0
    const remaining = props.width - labelW - statusW - 1
    return remaining > 0 ? ` ${"─".repeat(remaining)}` : ""
  })
  return (
    <box flexDirection="row" width="100%" height={1} flexShrink={0}>
      <text flexShrink={shrinkLabel() ? 1 : 0} minWidth={0} wrapMode="none" truncate fg={faint()}>{props.section.label}</text>
      <Show when={status()}><text flexShrink={1} minWidth={0} wrapMode="none" truncate fg={statusFg()}>{` · ${status()}`}</text></Show>
      <Show when={dashes()}>{(rule) => <text flexShrink={0} wrapMode="none" fg={faint()}>{rule()}</text>}</Show>
    </box>
  )
}

export function HomeRepoRow(props: {
  readonly rounded: boolean
  readonly row: HomeRepoSelectableRow
  readonly selected: boolean
  readonly width: number
  readonly context: Context
  readonly theme: DagTheme
  readonly onSelect: () => void
}) {
  const background = () => props.selected ? detailMetaBackdrop(props.theme, props.context.themeMode) : props.theme.background?.base
  const rowTheme = createMemo(() => {
    const base = background()
    return calibratedTheme({ ...props.theme, background: base ? { base } : undefined }, props.context.themeMode)
  })
  const status = () => rowStatusDisplay(props.row)
  const measure = (text: string) => measureCellWidth(text, props.context.renderer)
  const mutedText = () => calibrateColor(rowTheme().text.muted, rowTheme(), props.context.themeMode)
  const faintText = () => calibrateColor(rowTheme().text.faint ?? rowTheme().text.muted, rowTheme(), props.context.themeMode)
  const glyphColor = () => {
    const tone = status().tone
    if (tone === "error") return rowTheme().text.feedback.error.base
    if (tone === "warning") return rowTheme().text.feedback.warning.base
    return calibrateColor(capsuleColors(rowTheme(), props.context.themeMode, "worktree").iconFg!, rowTheme(), props.context.themeMode)
  }
  const labelColor = () => status().tone === "error"
    ? rowTheme().text.feedback.error.base
    : calibrateColor(rowTheme().text.base, rowTheme(), props.context.themeMode)
  const primary = () => rowPrimaryLabel(props.row)
  const root = () => status().tone === "root"
  const production = () => props.row.kind === "worktree" && !props.row.worktree.detached
    && Boolean(props.row.repo.prodBranch) && props.row.worktree.branch === props.row.repo.prodBranch
  const secondary = () => rowSecondaryLine(props.row)
  const tagBudget = createMemo(() => {
    const prefixW = 2 + measure(`${status().glyph} `) + (root() ? 2 : 0)
    const detached = props.row.kind === "worktree" && props.row.worktree.detached && !props.row.worktree.branch
    const natural = measure(primary()) + (production() ? 2 : 0)
    const minLabel = detached ? natural : Math.min(natural, Math.max(7, Math.floor((props.width - prefixW) * 0.3)))
    return Math.max(0, props.width - prefixW - minLabel - 2)
  })
  const fittedTags = createMemo(() => fitWorktreeTags(props.row.tags, tagBudget(), measure))
  const showSplitDetail = createMemo(() => {
    const detail = secondary().detail
    return Boolean(detail) && measure(` · ${detail}`) <= Math.max(0, props.width - 14)
  })
  const tagPalette = (tone: HomeRepoTagTone) => tone === "set" || tone === "task"
    ? worktreeIdentityColors(rowTheme(), props.context.themeMode, tone)
    : capsuleColors(rowTheme(), props.context.themeMode, tone === "muted" || tone === "drift" ? "worktree" : tone)

  return (
    <box
      id={`homerepo-row-${props.row.id}`}
      ref={(row) => { if (!props.context.renderer.nativeScene) row.getLayout() }}
      flexDirection="column"
      width="100%"
      height={2}
      flexShrink={0}
      backgroundColor={background()}
      onMouseUp={(event) => { if (event.button === 0) props.onSelect() }}
    >
      <box flexDirection="row" width="100%" height={1}>
        <text flexShrink={0} fg={rowTheme().text.action.primary.base} attributes={1}>{props.selected ? "› " : "  "}</text>
        <Show when={root()} fallback={<text flexShrink={0} fg={glyphColor()}>{`${status().glyph} `}</text>}>
          <box flexShrink={0} marginRight={1}>
            <Capsule text={status().glyph} rounded={props.rounded} surface={background()}
              {...worktreeIdentityColors(rowTheme(), props.context.themeMode, "root")} />
          </box>
        </Show>
        <box flexDirection="row" flexGrow={1} flexShrink={1} flexBasis={0} minWidth={0}>
          <Show when={production()} fallback={
            <text flexShrink={1} minWidth={0} wrapMode="none" truncate attributes={props.selected ? 1 : 0} fg={labelColor()}>{primary()}</text>
          }>
            <Capsule text={primary()} bold rounded={props.rounded} surface={background()}
              {...detailChipColors(rowTheme(), props.context.themeMode, "tab")} />
          </Show>
        </box>
        <Show when={fittedTags().visible.length > 0 || fittedTags().showHidden}>
          <box flexDirection="row" flexShrink={0} marginLeft={2} gap={1}>
            <For each={fittedTags().visible}>{(tag) => (
              <Show when={tag.tone !== "drift"} fallback={<text flexShrink={0} wrapMode="none" fg={mutedText()}>{tag.label}</text>}>
                <Capsule text={tag.label} width={tag.width} rounded={props.rounded} surface={background()}
                  bold={tag.tone === "error" || tag.tone === "warning"} {...tagPalette(tag.tone)} />
              </Show>
            )}</For>
            <Show when={fittedTags().showHidden}>
              <text flexShrink={0} wrapMode="none" fg={mutedText()}>{`+${fittedTags().hidden}`}</text>
            </Show>
          </box>
        </Show>
      </box>
      <box flexDirection="row" width="100%" height={1} paddingLeft={4}>
        <Show
          when={showSplitDetail()}
          fallback={
            <text flexGrow={1} flexShrink={1} flexBasis={0} minWidth={0} wrapMode="none" truncate fg={mutedText()}>
              {secondary().detail ? `${secondary().path} · ${secondary().detail}` : secondary().path}
            </text>
          }
        >
          <text flexShrink={1} minWidth={0} wrapMode="none" truncate fg={mutedText()}>{secondary().path}</text>
          <text flexShrink={0} wrapMode="none" fg={faintText()}>{` · ${secondary().detail}`}</text>
        </Show>
      </box>
    </box>
  )
}

export function HomeRepoDialog(props: {
  readonly sessionID: string
  readonly initialFilter?: HomeRepoFilter
  readonly initialSelectedID?: string
  readonly context?: Context
}) {
  const context = props.context ?? usePlugin()
  const rounded = roundedCapsuleSupport(context.renderer)
  const theme = createMemo(() => calibratedTheme(context.theme.surface?.("dialog") ?? context.theme, context.themeMode))
  const chips = createMemo(() => ({
    close: detailChipColors(theme(), context.themeMode, "close"),
    error: detailChipColors(theme(), context.themeMode, "error"),
  }))
  const { rpc, target, state, refresh, apply } = useHomeRepoData({ context, sessionID: props.sessionID })
  const [filter, setFilter] = createSignal<HomeRepoFilter>(props.initialFilter ?? "all")
  const [selectedID, setSelectedID] = createSignal<string | undefined>(props.initialSelectedID)
  const [focused, setFocused] = createSignal(false)
  const [unbinding, setUnbinding] = createSignal(false)
  const [width, setWidth] = createSignal(Math.max(20, Math.min(88, (context.renderer.width || 90) - 2)))
  const [height, setHeight] = createSignal(context.renderer.height)
  let panel: BoxRenderable | undefined
  let listBox: ScrollBoxRenderable | undefined
  let alive = true
  onCleanup(() => { alive = false })

  const counts = createMemo(() => state().status === "ready" && !state().preview ? homeRepoCounts(state().view) : undefined)
  const sections = createMemo(() => homeRepoSections(state().view, filter()))
  const selectableRows = createMemo(() => homeRepoSelectableRows(sections()))
  const selectedRow = createMemo(() => selectableRows().find((row) => row.id === selectedID()))
  const canUnbind = createMemo(() => !state().preview && !unbinding() && rowUnbindableBindings(selectedRow()).length > 0)

  const close = () => context.ui.dialog.clear()

  const listHeight = createMemo(() => {
    const chrome = 6 + (state().error ? 1 : 0) + (state().view?.syncStatus === "unavailable" ? 1 : 0)
    const available = dialogBodyHeight(height(), chrome)
    const content = Math.max(4, sections().reduce((sum, section) => sum + 1 + section.rows.length * 2, 0))
    return Math.min(available, content)
  })

  createEffect(on([() => state().status === "ready" ? selectableRows() : undefined, () => state().preview], ([rows, preview]) => {
    if (preview && selectedID()) return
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
  createEffect(on([visibleSelection, width, height], () => { if (visibleSelection()) startReveal() }))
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
    if (!row || !canUnbind()) return
    const currentFilter = filter()
    const currentID = row.id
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
            <HomeRepoDialog sessionID={props.sessionID} initialFilter={currentFilter} initialSelectedID={currentID} context={props.context} />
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
      { id: "iolaus.homerepo.down", title: "Iolaus Home Repo: next worktree", bind: "j,down", run: () => move(1) },
      { id: "iolaus.homerepo.up", title: "Iolaus Home Repo: previous worktree", bind: "k,up", run: () => move(-1) },
      { id: "iolaus.homerepo.pageup", bind: "pageup", run: () => move(-Math.max(1, Math.floor(listHeight() / 4))) },
      { id: "iolaus.homerepo.pagedown", bind: "pagedown", run: () => move(Math.max(1, Math.floor(listHeight() / 4))) },
      { id: "iolaus.homerepo.filter", title: "Iolaus Home Repo: cycle filter", bind: "f", run: cycleFilter },
      { id: "iolaus.homerepo.refresh", title: "Iolaus Home Repo: refresh", bind: "r", run: () => void triggerRefresh() },
      { id: "iolaus.homerepo.unbind", title: "Iolaus Home Repo: unbind selected", bind: "u", enabled: () => canUnbind(), run: () => void unbindSelected() },
      { bind: "escape", run: close },
    ],
  }))

  const hasRepos = () => Boolean(state().view?.isHomeRepo && state().view!.repositories.length > 0)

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
      <box flexDirection="row" justifyContent="space-between" width="100%">
        <box flexDirection="row" flexShrink={1} gap={2}>
          <HomeRepoFilters counts={counts()} filter={filter()} theme={theme()} context={context} onSelect={selectFilter} />
          <Show when={state().preview ? width() >= 48 : state().refreshing}>
            <text flexShrink={1} minWidth={0} wrapMode="none" truncate fg={theme().text.muted}>{state().preview ? state().refreshing ? "checking…" : "unverified" : "refreshing…"}</text>
          </Show>
        </box>
        <IconButton kind="close" renderer={context.renderer} theme={theme()} mode={context.themeMode} idle={chips().close} hover={chips().error} marginLeft={2} onPress={close} />
      </box>
      <text height={1} flexShrink={0} wrapMode="none" fg={theme().border?.base ?? theme().text.muted}>{"─".repeat(Math.max(0, width()))}</text>

      <Show when={state().view?.syncStatus === "unavailable"}>
        <text wrapMode="none" truncate fg={theme().text.feedback.warning.base}>Reference sync unavailable; showing cached repositories.</text>
      </Show>
      <Show when={state().status === "loading"}>
        <text marginTop={1} fg={theme().text.muted}>Loading worktrees...</text>
      </Show>
      <Show when={state().error}>{(error) => (
        <text fg={theme().text.feedback.error.base}>{state().status === "error" ? "Worktrees unavailable" : "Could not refresh worktrees"}: {error()}</text>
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
        <scrollbox
          ref={(value) => { listBox = value }}
          width="100%"
          height={listHeight()}
          flexShrink={0}
          scrollX={false}
          contentOptions={{ flexDirection: "column" }}
          onMouseScroll={haltReveal}
        >
          <For each={sections()}>{(section) => <>
            <RepoSectionHeader section={section} preview={state().preview} width={width()} theme={theme()} mode={context.themeMode} renderer={context.renderer} />
            <For each={section.rows}>{(row) => (
              <HomeRepoRow
                rounded={rounded()}
                row={row}
                selected={selectedID() === row.id}
                width={width()}
                context={context}
                theme={theme()}
                onSelect={() => setSelectedID(row.id)}
              />
            )}</For>
          </>}</For>
        </scrollbox>
      </Show>

      <box flexDirection="row" width="100%" marginTop={1}>
        <Show when={unbinding()} fallback={<>
          <text flexShrink={1} wrapMode="none" truncate fg={theme().text.muted}>
            {state().preview && width() < 48
              ? `${state().refreshing ? "Checking…" : "Unverified"} · r refresh`
              : `↑/↓ j/k select · f filter · r refresh${canUnbind() ? " · u unbind" : ""} · PgUp/PgDn scroll`}
          </text>
          <text flexShrink={0} fg={theme().text.muted}> · Esc close</text>
        </>}>
          <text fg={theme().text.muted}>Unbinding...</text>
        </Show>
      </box>
    </box>
  )
}
