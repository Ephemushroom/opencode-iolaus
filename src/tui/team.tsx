import { usePlugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import type { BoxRenderable, ScrollBoxRenderable } from "@opentui/core"
import { onResize } from "@opentui/solid"
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js"
import { trace } from "../shared/trace"
import type { TeamView } from "../team/types"
import { Capsule, roundedCapsuleSupport } from "./capsule"
import { pixelCapsuleCols } from "./capsule-raster"
import { dagTarget } from "./data"
import { useNow, useTeamData, useWideDialog } from "./hooks"
import { IconButton } from "./icon-button"
import { KeyHints } from "./keycaps"
import { pageHint, selectHint, type Hint } from "./keycap-layout"
import { SPLIT_MIN_WIDTH, dialogBodyHeight, revealScroll } from "./layout"
import { measureCellWidth } from "./measure"
import { PixelCapsule, pixelCapsuleSupport } from "./pixel-capsule"
import {
  nextTeamTaskFilter,
  sanitizePlainText,
  teamGoalSummary,
  teamMailboxRows,
  teamMemberRows,
  teamProgressBadge,
  teamRunRows,
  teamRunSelection,
  teamStatusDisplay,
  teamTaskCounts,
  teamTaskRows,
  type TeamTaskCounts,
  type TeamTaskFilter,
  type TeamTaskRow,
} from "./team-view"
import {
  calibrateColor,
  calibratedTheme,
  capsuleColors,
  detailChipColors,
  detailMetaBackdrop,
  worktreeColors,
  type DagTheme,
  type ThemeMode,
} from "./view"

type Tone = "success" | "warning" | "info" | "error" | "muted"

function toneFg(tone: Tone, theme: DagTheme, mode: ThemeMode) {
  if (tone === "success") return theme.text.feedback.success.base
  if (tone === "warning") return theme.text.feedback.warning.base
  if (tone === "error") return theme.text.feedback.error.base
  if (tone === "info") return theme.text.feedback.info?.base ?? theme.text.action.primary.base
  return calibrateColor(theme.text.muted, theme, mode)
}

function SectionHeader(props: {
  readonly label: string
  readonly meta?: string
  readonly width: number
  readonly spaced?: boolean
  readonly theme: DagTheme
  readonly mode: ThemeMode
  readonly renderer: Context["renderer"]
}) {
  const muted = () => calibrateColor(props.theme.text.muted, props.theme, props.mode)
  const measure = (text: string) => measureCellWidth(text, props.renderer)
  const dashes = () => {
    const used = measure(props.label) + (props.meta ? measure(` · ${props.meta}`) : 0) + 1
    return "─".repeat(Math.max(0, props.width - used))
  }
  return (
    <box flexDirection="row" width="100%" height={1} flexShrink={0} marginTop={props.spaced ? 1 : 0}>
      <text flexShrink={0} attributes={1} fg={props.theme.text.base}>{props.label}</text>
      <Show when={props.meta}>
        {(meta) => <text flexShrink={1} minWidth={0} wrapMode="none" truncate fg={muted()}>{` · ${meta()}`}</text>}
      </Show>
      <Show when={dashes()}>
        {(rule) => <text marginLeft={1} flexShrink={1} minWidth={0} wrapMode="none" fg={props.theme.border?.base ?? muted()}>{rule()}</text>}
      </Show>
    </box>
  )
}

function TaskFilters(props: {
  readonly width: number
  readonly counts: TeamTaskCounts
  readonly filter: TeamTaskFilter
  readonly theme: DagTheme
  readonly context: Context
  readonly onSelect: (filter: TeamTaskFilter) => void
}) {
  const tray = () => detailMetaBackdrop(props.theme, props.context.themeMode)
  const active = () => detailChipColors({ ...props.theme, background: { base: tray() } }, props.context.themeMode, "tab")
  const muted = () => calibrateColor(props.theme.text.muted, { ...props.theme, background: { base: tray() } }, props.context.themeMode)
  const labels = createMemo(() => {
    const full = { all: "All", blocked: "Blocked", open: "Open", done: "Done" }
    const digits = `${props.counts.all}${props.counts.blocked}${props.counts.open}${props.counts.done}`.length
    const required = Object.values(full).join("").length + 12 + digits
    const names = props.width >= required ? full : { all: "A", blocked: "B", open: "O", done: "D" }
    return { names, pad: props.width >= required + 4 ? " " : "" }
  })
  return (
    <box flexDirection="row" width="100%" height={1} flexShrink={0}>
      <box flexDirection="row" flexShrink={1} minWidth={0} height={1} backgroundColor={tray()} paddingLeft={props.width >= 44 ? 1 : 0} paddingRight={props.width >= 44 ? 1 : 0}>
        <For each={["all", "blocked", "open", "done"] as const}>{(item) => (
          <text
            flexShrink={1} minWidth={0} wrapMode="none" truncate
            bg={props.filter === item ? active().bg : tray()}
            fg={props.filter === item ? active().fg : muted()}
            attributes={props.filter === item ? 1 : 0}
            onMouseUp={(event) => { if (event.button === 0) props.onSelect(item) }}
          >
            {`${labels().pad}${labels().names[item]} ${props.counts[item]} `}
          </text>
        )}</For>
      </box>
    </box>
  )
}

function TaskRow(props: {
  readonly row: TeamTaskRow
  readonly width: number
  readonly theme: DagTheme
  readonly mode: ThemeMode
}) {
  const muted = () => calibrateColor(props.theme.text.muted, props.theme, props.mode)
  const showAssignee = () => props.width >= 46
  const statusColor = () => toneFg(props.row.tone, props.theme, props.mode)
  const blockerColor = () => props.row.blocker?.kind === "dependency" ? muted() : props.theme.text.feedback.error.base
  const taskID = () => sanitizePlainText(props.row.task.id, Math.max(5, Math.floor(props.width / 4)))
  const title = () => sanitizePlainText(props.row.task.title)
  return (
    <box flexDirection="column" width="100%" flexShrink={0}>
      <box flexDirection="row" width="100%" height={1}>
        <text width={2} flexShrink={0} fg={statusColor()}>{`${props.row.glyph} `}</text>
        <text flexShrink={0} attributes={1} fg={props.row.tone === "error" ? statusColor() : props.theme.text.base}>{taskID()}</text>
        <text flexGrow={1} flexShrink={1} flexBasis={0} minWidth={0} marginLeft={1} marginRight={1} wrapMode="none" truncate fg={props.row.task.status === "done" ? muted() : props.theme.text.base}>
          {title()}
        </text>
        <Show when={showAssignee()}>
          <text marginRight={1} flexShrink={0} wrapMode="none" fg={muted()}>{sanitizePlainText(props.row.assigneeText, Math.floor(props.width / 4))}</text>
        </Show>
        <text flexShrink={0} wrapMode="none" fg={statusColor()}>{props.row.label}</text>
      </box>
      <Show when={props.row.blocker}>
        {(blocker) => (
          <text marginLeft={2} width={Math.max(1, props.width - 2)} wrapMode="none" truncate fg={blockerColor()}>
            {blocker().kind === "dependency" ? `· ${blocker().label}` : `! ${blocker().detail}`}
          </text>
        )}
      </Show>
      <Show when={props.row.task.status === "done" && props.row.task.report}>
        {(report) => <text marginLeft={2} width={Math.max(1, props.width - 2)} wrapMode="none" truncate fg={muted()}>{sanitizePlainText(report())}</text>}
      </Show>
    </box>
  )
}

export function TeamDialog(props: {
  readonly sessionID: string
  readonly initialFilter?: TeamTaskFilter
  readonly initialSelectedRunID?: string
  readonly onOpenRun?: (runID: string, filter: TeamTaskFilter) => void
  readonly context?: Context
}) {
  const context = props.context ?? usePlugin()
  const rounded = roundedCapsuleSupport(context.renderer)
  const pixel = pixelCapsuleSupport(context.renderer)
  const theme = createMemo(() => calibratedTheme(context.theme.surface?.("dialog") ?? context.theme, context.themeMode))
  const muted = () => calibrateColor(theme().text.muted, theme(), context.themeMode)
  const metaBg = () => detailMetaBackdrop(theme(), context.themeMode)
  const metaTheme = createMemo(() => calibratedTheme({ ...theme(), background: { base: metaBg() } }, context.themeMode))
  const metaBase = () => calibrateColor(metaTheme().text.base, metaTheme(), context.themeMode)
  const metaMuted = () => calibrateColor(metaTheme().text.muted, metaTheme(), context.themeMode)
  const selection = createMemo(() => worktreeColors(theme(), context.themeMode, "selection"))
  const selTheme = createMemo(() => calibratedTheme({ ...theme(), background: { base: selection().bg } }, context.themeMode))
  const chips = createMemo(() => ({
    close: detailChipColors(theme(), context.themeMode, "close"),
    error: detailChipColors(theme(), context.themeMode, "error"),
  }))
  const { target, state, refresh } = useTeamData({ context, sessionID: props.sessionID })
  const [filter, setFilter] = createSignal<TeamTaskFilter>(props.initialFilter ?? "all")
  const [selectedRunID, setSelectedRunID] = createSignal<string | undefined>(props.initialSelectedRunID)
  const [focused, setFocused] = createSignal(false)
  const [progressFailed, setProgressFailed] = createSignal(false)
  const [width, setWidth] = createSignal(Math.max(20, Math.min(88, (context.renderer.width || 90) - 2)))
  const [height, setHeight] = createSignal(context.renderer.height)
  const now = useNow(5000)
  let panel: BoxRenderable | undefined
  let leftBox: ScrollBoxRenderable | undefined
  let rightBox: ScrollBoxRenderable | undefined

  const team = createMemo<TeamView | undefined>(() => state().team)
  const counts = createMemo(() => teamTaskCounts(team()))
  const tasks = createMemo(() => teamTaskRows(team(), filter()))
  const members = createMemo(() => teamMemberRows(team()))
  const runs = createMemo(() => teamRunRows(team()))
  const mailbox = createMemo(() => teamMailboxRows(team(), now()))
  const progress = createMemo(() => team() ? teamProgressBadge(team()!) : undefined)
  const statusInfo = createMemo(() => team() ? teamStatusDisplay(team()!.status) : undefined)
  const measure = (text: string) => measureCellWidth(text, context.renderer)
  const progressTextWidth = () => {
    const badge = progress()
    return badge ? measure(badge.text) + (badge.icon ? measure(badge.icon) + 3 : 2) : 0
  }
  const progressCols = () => {
    const badge = progress()
    if (!badge) return 0
    return pixel().supported && !progressFailed()
      ? pixelCapsuleCols(badge.text, badge.icon, progressTextWidth(), pixel().cellWidth, pixel().cellHeight)
      : progressTextWidth()
  }
  const selectedRun = createMemo(() => runs().find((row) => row.runID === selectedRunID()))
  const position = createMemo(() => {
    const row = selectedRun()
    return row ? `${runs().indexOf(row) + 1}/${runs().length} │` : ""
  })

  createEffect(on(() => state().status === "ready" ? runs() : undefined, (rows) => {
    if (rows) setSelectedRunID(teamRunSelection(rows, selectedRunID()))
  }))

  const split = () => width() >= SPLIT_MIN_WIDTH
  const leftWidth = () => split() ? Math.floor(width() * 0.56) : width()
  const rightWidth = () => split() ? Math.max(1, width() - leftWidth() - 1) : width()
  const chromeRows = () => 5 + (team() ? 2 : 0) + (state().error && team() ? 1 : 0)
  const bodyHeight = createMemo(() => dialogBodyHeight(height(), chromeRows()))

  const close = () => context.ui.dialog.clear()
  const moveRun = (delta: number) => {
    const rows = runs()
    if (!rows.length) return
    const index = rows.findIndex((row) => row.runID === selectedRunID())
    const current = index >= 0 ? index : 0
    const next = rows[Math.min(rows.length - 1, Math.max(0, current + delta))]
    if (next) setSelectedRunID(next.runID)
  }
  const scrollBox = (box: ScrollBoxRenderable | undefined, direction: number) => {
    if (box) box.scrollBy(direction * Math.max(1, box.viewport.height - 1))
  }
  const selectFilter = (next: TeamTaskFilter) => {
    if (filter() === next) return
    setFilter(next)
    trace("iolaus.tui.team.filter", { sessionID: props.sessionID, filter: next })
  }
  const cycleFilter = () => selectFilter(nextTeamTaskFilter(filter()))
  const triggerRefresh = async () => {
    if (state().status === "loading" || state().refreshing) return
    trace("iolaus.tui.team.refresh", { sessionID: props.sessionID })
    await refresh()
  }
  const openRun = (runID: string) => {
    const destination = target()
    const route = context.ui.router.current()
    const live = dagTarget(context, props.sessionID)
    if (route.type !== "session" || route.sessionID !== destination.sessionID) return
    if (destination.sessionID !== props.sessionID || destination.directory !== live.directory) return
    if (!runs().some((row) => row.runID === runID)) return
    trace("iolaus.tui.team.open_run", { sessionID: props.sessionID, runID })
    props.onOpenRun?.(runID, filter())
  }
  const openSelectedRun = () => {
    const row = selectedRun()
    if (row) openRun(row.runID)
  }

  function revealSelectedRun() {
    const id = selectedRunID(), box = split() ? rightBox : leftBox
    if (!id || !box?.content?.findDescendantById) return
    const row = box.content.findDescendantById(`team-run-${id}`)
    if (!row) return
    box.scrollTop = revealScroll(box.scrollTop, row.y - box.viewport.y, row.height, box.viewport.height)
  }
  createEffect(on([selectedRunID, runs, width, bodyHeight], () => queueMicrotask(revealSelectedRun)))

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
  onCleanup(() => trace("iolaus.tui.team.closed", { sessionID: props.sessionID }))

  context.keymap.layer(() => ({
    mode: "global",
    target: () => panel,
    enabled: focused(),
    priority: 10,
    commands: [
      { id: "iolaus.team.down", title: "Iolaus Team: next run", bind: "j,down", run: () => moveRun(1) },
      { id: "iolaus.team.up", title: "Iolaus Team: previous run", bind: "k,up", run: () => moveRun(-1) },
      { id: "iolaus.team.open", title: "Iolaus Team: open Flow details", bind: "o,return", enabled: () => Boolean(selectedRun() && props.onOpenRun), run: openSelectedRun },
      { id: "iolaus.team.filter", title: "Iolaus Team: cycle task filter", bind: "f", enabled: () => Boolean(team()?.tasks.length), run: cycleFilter },
      { id: "iolaus.team.refresh", title: "Iolaus Team: refresh", bind: "r", enabled: () => state().status !== "loading" && !state().refreshing, run: () => void triggerRefresh() },
      { bind: "pageup", run: () => scrollBox(leftBox, -1) },
      { bind: "pagedown", run: () => scrollBox(leftBox, 1) },
      { bind: "[", run: () => scrollBox(split() ? rightBox : leftBox, -1) },
      { bind: "]", run: () => scrollBox(split() ? rightBox : leftBox, 1) },
      { bind: "escape", run: close },
    ],
  }))

  const hints = createMemo<Hint[]>(() => {
    const list: Hint[] = []
    if (selectedRun() && props.onOpenRun) {
      list.push(selectHint("run"), { keys: ["Enter"], aliases: [["o"]], action: "Flow", priority: 1 })
    }
    if (team()?.tasks.length) list.push({ keys: ["f"], action: "filter", priority: 3 })
    list.push({ keys: ["r"], action: "refresh", priority: state().error ? 0 : 2 })
    if (team()) list.push(pageHint("scroll"))
    if (split() && team()) list.push({ keys: ["[", "]"], action: "mailbox", priority: 3 })
    return list
  })

  const MembersAndRuns = (paneWidth: number, spaced: boolean) => (
    <>
      <SectionHeader label="MEMBERS" meta={`${members().length}`} width={paneWidth} spaced={spaced} theme={theme()} mode={context.themeMode} renderer={context.renderer} />
      <For each={members()}>{(entry) => {
        const color = () => toneFg(entry.tone, theme(), context.themeMode)
        return (
          <box flexDirection="row" width="100%" height={1} flexShrink={0}>
            <text width={2} flexShrink={0} fg={color()}>{`${entry.glyph} `}</text>
            <text flexShrink={0} attributes={1} fg={theme().text.base}>{sanitizePlainText(entry.member.id, Math.max(5, Math.floor(paneWidth / 4)))}</text>
            <text marginLeft={1} flexGrow={1} flexShrink={1} flexBasis={0} minWidth={0} wrapMode="none" truncate fg={muted()}>{entry.member.agent}</text>
            <Show when={entry.taskID}>
              {(id) => <text marginRight={1} flexShrink={0} wrapMode="none" fg={theme().text.feedback.warning.base}>{`→ ${sanitizePlainText(id(), Math.max(4, Math.floor(paneWidth / 5)))}`}</text>}
            </Show>
            <text flexShrink={0} wrapMode="none" fg={color()}>{entry.status}</text>
          </box>
        )
      }}</For>

      <SectionHeader label="RUNS" meta={`${runs().length}`} width={paneWidth} spaced theme={theme()} mode={context.themeMode} renderer={context.renderer} />
      <Show when={runs().length > 0} fallback={<text height={1} flexShrink={0} fg={muted()}>No runs yet.</text>}>
        <For each={runs()}>{(run) => {
          const chosen = () => selectedRunID() === run.runID
          const rowBg = () => chosen() ? selection().bg : theme().background?.base
          const rowTheme = createMemo(() => chosen() ? selTheme() : theme())
          const rowMuted = () => calibrateColor(rowTheme().text.muted, rowTheme(), context.themeMode)
          const statusColor = () => toneFg(run.tone, rowTheme(), context.themeMode)
          return (
            <box
              id={`team-run-${run.runID}`}
              flexDirection="row" width="100%" height={1} flexShrink={0}
              backgroundColor={rowBg()}
              onMouseUp={(event) => { if (event.button === 0) { setSelectedRunID(run.runID); openRun(run.runID) } }}
            >
              <text width={2} flexShrink={0} fg={chosen() ? selection().fg : rowMuted()}>{chosen() ? "▌ " : "  "}</text>
              <text width={2} flexShrink={0} fg={statusColor()}>{`${run.glyph} `}</text>
              <text flexShrink={0} attributes={chosen() ? 1 : 0} fg={chosen() ? selection().fg : rowTheme().text.base}>{`W${run.wave}`}</text>
              <Show when={paneWidth >= 34}>
                <text marginLeft={1} flexShrink={0} fg={rowMuted()}>{run.shortID}</text>
              </Show>
              <text flexGrow={1} flexShrink={1} flexBasis={0} minWidth={0} marginLeft={1} wrapMode="none" truncate fg={rowMuted()}>{run.summary}</text>
              <text marginLeft={1} flexShrink={0} wrapMode="none" fg={statusColor()}>{run.status}</text>
            </box>
          )
        }}</For>
      </Show>

      <SectionHeader
        label="MAILBOX"
        meta={mailbox().hidden > 0 ? `latest ${mailbox().rows.length} of ${mailbox().total}` : `${mailbox().total}`}
        width={paneWidth}
        spaced
        theme={theme()}
        mode={context.themeMode}
        renderer={context.renderer}
      />
      <Show when={mailbox().rows.length > 0} fallback={<text height={1} flexShrink={0} fg={muted()}>No messages yet.</text>}>
        <For each={mailbox().rows}>{(message) => (
          <box flexDirection="column" width="100%" flexShrink={0}>
            <box flexDirection="row" width="100%" height={1}>
              <text flexShrink={0} attributes={1} fg={theme().text.base}>{sanitizePlainText(message.from, Math.max(5, Math.floor(paneWidth / 3)))}</text>
              <text flexShrink={0} fg={muted()}>{" → "}</text>
              <text flexGrow={1} flexShrink={1} flexBasis={0} minWidth={0} wrapMode="none" truncate fg={theme().text.base}>{message.to}</text>
              <text marginLeft={1} flexShrink={0} fg={muted()}>{message.age}</text>
            </box>
            <text marginLeft={2} width={Math.max(1, paneWidth - 2)} wrapMode="none" truncate fg={muted()}>{message.text}</text>
          </box>
        )}</For>
      </Show>
    </>
  )

  const TasksSection = (paneWidth: number) => (
    <>
      <SectionHeader
        label="TASKS"
        meta={counts().attentionBlocked > 0 ? `${counts().done}/${counts().all} · ${counts().attentionBlocked} blocked` : `${counts().done}/${counts().all}`}
        width={paneWidth}
        theme={theme()}
        mode={context.themeMode}
        renderer={context.renderer}
      />
      <TaskFilters width={paneWidth} counts={counts()} filter={filter()} theme={theme()} context={context} onSelect={selectFilter} />
      <Show when={tasks().length > 0} fallback={<text height={1} flexShrink={0} fg={muted()}>{filter() === "all" ? "No tasks." : "No matching tasks. Press f to change filter."}</text>}>
        <For each={tasks()}>{(row) => <TaskRow row={row} width={paneWidth} theme={theme()} mode={context.themeMode} />}</For>
      </Show>
    </>
  )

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
      <box flexDirection="row" justifyContent="space-between" width="100%" height={1} flexShrink={0}>
        <box flexDirection="row" flexShrink={1} minWidth={0} gap={1}>
          <Capsule text="Team" icon="◈" rounded={rounded()} surface={theme().background?.base} {...capsuleColors(theme(), context.themeMode, "flow")} />
          <Show when={statusInfo()}>
            {(info) => <text flexShrink={0} wrapMode="none" fg={toneFg(info().tone, theme(), context.themeMode)}>{`${info().glyph} ${info().label}`}</text>}
          </Show>
          <Show when={counts().attentionBlocked > 0 && width() >= 58}>
            <text flexShrink={0} wrapMode="none" fg={theme().text.feedback.error.base}>{`! ${counts().attentionBlocked} blocked`}</text>
          </Show>
          <Show when={state().refreshing && width() >= 52}>
            <text flexShrink={1} minWidth={0} wrapMode="none" truncate fg={muted()}>refreshing…</text>
          </Show>
        </box>
        <box flexDirection="row" flexShrink={0} gap={1}>
          <Show when={progress()}>
            {(badge) => (
              <PixelCapsule
                renderer={context.renderer}
                mode={context.themeMode}
                icon={badge().icon}
                text={badge().text}
                width={progressCols()}
                fallbackWidth={progressTextWidth()}
                onFallbackChange={setProgressFailed}
                rounded={rounded()}
                align="right"
                surface={theme().background?.base}
                {...capsuleColors(theme(), context.themeMode, badge().tone)}
              />
            )}
          </Show>
          <IconButton kind="close" renderer={context.renderer} theme={theme()} mode={context.themeMode} idle={chips().close} hover={chips().error} onPress={close} />
        </box>
      </box>
      <text height={1} flexShrink={0} wrapMode="none" fg={theme().border?.base ?? muted()}>{"─".repeat(Math.max(0, width()))}</text>

      <Show when={team()}>
        {(current) => (
          <box flexDirection="row" width="100%" height={1} flexShrink={0} backgroundColor={metaBg()} paddingLeft={1} paddingRight={1}>
            <text width={5} flexShrink={0} fg={metaMuted()}>Goal</text>
            <text flexGrow={1} flexShrink={1} flexBasis={0} minWidth={0} wrapMode="none" truncate fg={metaBase()}>{teamGoalSummary(current().goal)}</text>
            <Show when={width() >= 96}>
              <text marginLeft={1} flexShrink={0} wrapMode="none" fg={metaMuted()}>{current().id.slice(-8)}</text>
            </Show>
          </box>
        )}
      </Show>

      <Show when={state().status === "loading" && !team()}>
        <text marginTop={1} fg={muted()}>Loading team dashboard...</text>
      </Show>
      <Show when={state().error}>
        {(error) => (
          <text wrapMode="none" truncate fg={theme().text.feedback.error.base}>
            {team() ? `Could not refresh team: ${error()}` : `Team unavailable: ${error()}`}
          </text>
        )}
      </Show>
      <Show when={state().status === "ready" && !team()}>
        <text marginTop={1} fg={muted()}>No team in this session.</text>
      </Show>

      <Show when={team()}>
        <box flexDirection={split() ? "row" : "column"} width="100%" height={bodyHeight()} marginTop={1} flexShrink={0}>
          <scrollbox
            ref={(value) => { leftBox = value }}
            width={leftWidth()}
            height={bodyHeight()}
            flexShrink={0}
            scrollX={false}
            contentOptions={{ flexDirection: "column", paddingRight: 1 }}
          >
            {TasksSection(Math.max(1, leftWidth() - 1))}
            <Show when={!split()}>
              {MembersAndRuns(Math.max(1, leftWidth() - 1), true)}
            </Show>
          </scrollbox>
          <Show when={split()}>
            <text width={1} height={bodyHeight()} flexShrink={0} fg={theme().border?.base ?? muted()}>
              {Array(bodyHeight()).fill("│").join("\n")}
            </text>
            <scrollbox
              ref={(value) => { rightBox = value }}
              width={rightWidth()}
              height={bodyHeight()}
              flexShrink={0}
              scrollX={false}
              contentOptions={{ flexDirection: "column", paddingLeft: 1, paddingRight: 1 }}
            >
              {MembersAndRuns(Math.max(1, rightWidth() - 2), false)}
            </scrollbox>
          </Show>
        </box>
      </Show>

      <box flexDirection="row" width="100%" marginTop={1} flexShrink={0}>
        <KeyHints
          context={context}
          theme={theme()}
          width={width()}
          exit="close"
          hints={hints()}
          note={state().refreshing ? "Refreshing…" : runs().length && width() >= 104 ? position() : undefined}
        />
      </box>
    </box>
  )
}
