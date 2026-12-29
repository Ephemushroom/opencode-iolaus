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
  nextTeamMemberFocus,
  nextTeamTaskFilter,
  partitionTeamMembers,
  sanitizeMultilineText,
  sanitizePlainText,
  taskHasReport,
  teamConversationRows,
  teamGoalSummary,
  teamMemberRows,
  teamProgressBadge,
  teamRunRows,
  teamRunSelection,
  teamStatusDisplay,
  teamTaskCounts,
  teamTaskRows,
  teamThreadSummaries,
  type TeamConversationRow,
  type TeamMemberRow,
  type TeamTaskCounts,
  type TeamTaskFilter,
  type TeamTaskRow,
  type TeamThreadSummary,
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
  readonly actionLabel?: string
  readonly onAction?: () => void
  readonly theme: DagTheme
  readonly mode: ThemeMode
  readonly renderer: Context["renderer"]
}) {
  const muted = () => calibrateColor(props.theme.text.muted, props.theme, props.mode)
  const actionFg = () => calibrateColor(props.theme.text.action.primary.base, props.theme, props.mode)
  const measure = (text: string) => measureCellWidth(text, props.renderer)
  const actionWidth = () => props.actionLabel ? measure(props.actionLabel) + 1 : 0
  const dashes = () => {
    const used = measure(props.label) + (props.meta ? measure(` · ${props.meta}`) : 0) + actionWidth() + 1
    return "─".repeat(Math.max(0, props.width - used))
  }
  return (
    <box flexDirection="row" width="100%" height={1} flexShrink={0} marginTop={props.spaced ? 1 : 0}>
      <text flexShrink={0} attributes={1} fg={props.theme.text.base}>{props.label}</text>
      <Show when={props.meta}>
        {(meta) => <text flexShrink={1} minWidth={0} wrapMode="none" truncate fg={muted()}>{` · ${meta()}`}</text>}
      </Show>
      <Show when={dashes()}>
        {(rule) => <text marginLeft={1} flexGrow={1} flexShrink={1} flexBasis={0} minWidth={0} wrapMode="none" fg={props.theme.border?.base ?? muted()}>{rule()}</text>}
      </Show>
      <Show when={props.actionLabel}>
        {(label) => (
          <text
            marginLeft={1}
            flexShrink={0}
            wrapMode="none"
            fg={actionFg()}
            onMouseUp={(event) => { if (event.button === 0) props.onAction?.() }}
          >
            {label()}
          </text>
        )}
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
  readonly expanded: boolean
  readonly onToggleReport: () => void
  readonly theme: DagTheme
  readonly mode: ThemeMode
}) {
  const muted = () => calibrateColor(props.theme.text.muted, props.theme, props.mode)
  const showAssignee = () => props.width >= 48
  const statusColor = () => toneFg(props.row.tone, props.theme, props.mode)
  const blockerColor = () => props.row.blocker?.kind === "dependency" ? muted() : props.theme.text.feedback.error.base
  const taskID = () => sanitizePlainText(props.row.task.id, Math.max(5, Math.floor(props.width / 4)))
  const title = () => sanitizePlainText(props.row.task.title)
  const hasReport = () => props.row.task.status === "done" && taskHasReport(props.row.task)
  const statusText = () => hasReport() ? `${props.expanded ? "▾" : "▸"} ${props.row.label}` : props.row.label
  const reportText = () => props.row.task.report ? sanitizeMultilineText(props.row.task.report) : ""
  return (
    <box
      flexDirection="column"
      width="100%"
      flexShrink={0}
      onMouseUp={(event) => { if (event.button === 0 && hasReport()) props.onToggleReport() }}
    >
      <box flexDirection="row" width="100%" height={1}>
        <text width={2} flexShrink={0} fg={statusColor()}>{`${props.row.glyph} `}</text>
        <text flexShrink={0} attributes={props.row.task.status === "done" ? 0 : 1} fg={props.row.tone === "error" ? statusColor() : props.row.task.status === "done" ? muted() : props.theme.text.base}>{taskID()}</text>
        <text flexGrow={1} flexShrink={1} flexBasis={0} minWidth={0} marginLeft={1} marginRight={1} wrapMode="none" truncate fg={props.row.task.status === "done" ? muted() : props.theme.text.base}>
          {title()}
        </text>
        <Show when={showAssignee()}>
          <text marginRight={1} flexShrink={0} wrapMode="none" fg={muted()}>{sanitizePlainText(props.row.assigneeText, Math.floor(props.width / 4))}</text>
        </Show>
        <text flexShrink={0} wrapMode="none" fg={hasReport() && !props.expanded ? muted() : statusColor()}>{statusText()}</text>
      </box>
      <Show when={props.row.blocker}>
        {(blocker) => (
          <box width="100%" paddingLeft={2} flexShrink={0}>
            <text width="100%" wrapMode={blocker().kind === "dependency" ? "none" : "word"} truncate={blocker().kind === "dependency"} fg={blockerColor()}>
              {blocker().kind === "dependency" ? `· ${blocker().label}` : `! ${blocker().detail}`}
            </text>
          </box>
        )}
      </Show>
      <Show when={hasReport() && props.expanded && reportText()}>
        {(report) => (
          <box width="100%" paddingLeft={2} flexShrink={0}>
            <text width="100%" wrapMode="word" fg={muted()}>{report()}</text>
          </box>
        )}
      </Show>
    </box>
  )
}

function ActiveMemberRow(props: {
  readonly entry: TeamMemberRow
  readonly width: number
  readonly focused: boolean
  readonly onFocus: (id: string) => void
  readonly theme: DagTheme
  readonly selBg: DagTheme["background"]
  readonly selTheme: DagTheme
  readonly selFg: ReturnType<typeof toneFg>
  readonly mode: ThemeMode
}) {
  const rowBg = () => props.focused ? props.selBg?.base : props.theme.background?.base
  const rowTheme = createMemo(() => props.focused ? props.selTheme : props.theme)
  const rowMuted = () => calibrateColor(rowTheme().text.muted, rowTheme(), props.mode)
  const statusColor = () => toneFg(props.entry.tone, rowTheme(), props.mode)
  const taskAccent = () => props.entry.taskStatus === "working"
    ? rowTheme().text.feedback.warning.base
    : rowTheme().text.feedback.error.base
  const taskPrefix = () => props.entry.taskStatus === "working" ? "→" : "!"
  return (
    <box
      id={`team-member-${props.entry.member.id}`}
      flexDirection="column"
      width="100%"
      flexShrink={0}
      backgroundColor={rowBg()}
      onMouseUp={(event) => { if (event.button === 0) props.onFocus(props.entry.member.id) }}
    >
      <box flexDirection="row" width="100%" height={1}>
        <text width={2} flexShrink={0} fg={props.focused ? props.selFg : rowMuted()}>{props.focused ? "▌ " : "  "}</text>
        <text width={2} flexShrink={0} fg={statusColor()}>{`${props.entry.glyph} `}</text>
        <text flexShrink={0} attributes={1} fg={props.focused ? props.selFg : rowTheme().text.base}>{sanitizePlainText(props.entry.member.id, Math.max(5, Math.floor(props.width / 3)))}</text>
        <text marginLeft={1} flexGrow={1} flexShrink={1} flexBasis={0} minWidth={0} wrapMode="none" truncate fg={rowMuted()}>{sanitizePlainText(props.entry.member.agent)}</text>
        <Show when={props.entry.messageCount > 0 && props.width >= 44}>
          <text marginRight={1} flexShrink={0} wrapMode="none" fg={rowMuted()}>{`${props.entry.messageCount} msg`}</text>
        </Show>
        <text flexShrink={0} wrapMode="none" fg={statusColor()}>{props.entry.status}</text>
      </box>
      <Show when={props.entry.taskID}>
        {(id) => (
          <box flexDirection="row" width="100%" height={1} paddingLeft={4}>
            <text flexShrink={0} fg={taskAccent()}>{`${taskPrefix()} ${sanitizePlainText(id(), Math.max(4, Math.floor(props.width / 3)))}`}</text>
            <Show when={props.entry.taskTitle && props.width >= 34}>
              <text marginLeft={1} flexGrow={1} flexShrink={1} flexBasis={0} minWidth={0} wrapMode="none" truncate fg={rowMuted()}>{props.entry.taskTitle}</text>
            </Show>
          </box>
        )}
      </Show>
    </box>
  )
}

function StandbyMembersRow(props: {
  readonly entries: readonly TeamMemberRow[]
  readonly focusedID?: string
  readonly label?: string
  readonly onFocus: (id: string) => void
  readonly theme: DagTheme
  readonly selBg: DagTheme["background"]
  readonly selTheme: DagTheme
  readonly selFg: ReturnType<typeof toneFg>
  readonly mode: ThemeMode
}) {
  const muted = () => calibrateColor(props.theme.text.muted, props.theme, props.mode)
  return (
    <box flexDirection="row" flexWrap="wrap" width="100%" columnGap={2} flexShrink={0}>
      <Show when={props.label}>
        {(label) => <text flexShrink={0} wrapMode="none" fg={muted()}>{label()}</text>}
      </Show>
      <For each={props.entries}>{(entry) => {
        const focused = () => props.focusedID === entry.member.id
        const rowBg = () => focused() ? props.selBg?.base : props.theme.background?.base
        const rowTheme = createMemo(() => focused() ? props.selTheme : props.theme)
        const rowMuted = () => calibrateColor(rowTheme().text.muted, rowTheme(), props.mode)
        const glyphColor = () => toneFg(entry.tone, rowTheme(), props.mode)
        const detail = () => entry.readyCount ? `${entry.readyCount} ready` : entry.status === "completed" ? "" : entry.status
        return (
          <box
            id={`team-member-${entry.member.id}`}
            flexDirection="row"
            flexShrink={0}
            backgroundColor={rowBg()}
            onMouseUp={(event) => { if (event.button === 0) props.onFocus(entry.member.id) }}
          >
            <text flexShrink={0} fg={focused() ? props.selFg : glyphColor()}>{focused() ? "▌ " : `${entry.glyph} `}</text>
            <text flexShrink={0} attributes={focused() ? 1 : 0} fg={focused() ? props.selFg : rowTheme().text.base}>{sanitizePlainText(entry.member.id, 18)}</text>
            <Show when={detail()}>{label => <text marginLeft={1} flexShrink={0} wrapMode="none" fg={rowMuted()}>{label()}</text>}</Show>
          </box>
        )
      }}</For>
    </box>
  )
}

function ThreadStrip(props: {
  readonly items: readonly TeamThreadSummary[]
  readonly hidden: number
  readonly focusedID?: string
  readonly onFocus: (id: string) => void
  readonly theme: DagTheme
  readonly mode: ThemeMode
}) {
  const muted = () => calibrateColor(props.theme.text.muted, props.theme, props.mode)
  const accent = () => calibrateColor(props.theme.text.action.primary.base, props.theme, props.mode)
  return (
    <box flexDirection="row" flexWrap="wrap" width="100%" columnGap={2} flexShrink={0} marginBottom={1}>
      <For each={props.items}>{(thread) => {
        const involves = () => Boolean(props.focusedID && (thread.aID === props.focusedID || thread.bID === props.focusedID))
        const arrow = () => thread.bidirectional ? "↔" : "→"
        return (
          <box flexDirection="row" maxWidth="100%" flexShrink={0}>
            <text
              flexShrink={1} minWidth={0} wrapMode="none" truncate
              attributes={props.focusedID === thread.aID ? 1 : 0}
              fg={props.focusedID === thread.aID ? accent() : involves() ? props.theme.text.base : muted()}
              onMouseUp={(event) => { if (event.button === 0) props.onFocus(thread.aID) }}
            >{thread.a}</text>
            <text flexShrink={0} fg={muted()}>{arrow()}</text>
            <text
              flexShrink={1} minWidth={0} wrapMode="none" truncate
              attributes={props.focusedID === thread.bID ? 1 : 0}
              fg={props.focusedID === thread.bID ? accent() : involves() ? props.theme.text.base : muted()}
              onMouseUp={(event) => { if (event.button === 0) props.onFocus(thread.bID) }}
            >{thread.b}</text>
            <text flexShrink={0} fg={muted()}>{` (${thread.count})`}</text>
          </box>
        )
      }}</For>
      <Show when={props.hidden > 0}>
        <text flexShrink={0} fg={muted()}>{`+${props.hidden} more`}</text>
      </Show>
    </box>
  )
}

function MessageEntry(props: {
  readonly message: TeamConversationRow
  readonly focusedID?: string
  readonly onFocus: (id: string) => void
  readonly theme: DagTheme
  readonly mode: ThemeMode
}) {
  const muted = () => calibrateColor(props.theme.text.muted, props.theme, props.mode)
  const accent = () => calibrateColor(props.theme.text.action.primary.base, props.theme, props.mode)
  const fromFocused = () => Boolean(props.focusedID && props.message.fromID === props.focusedID)
  const toFocused = () => Boolean(props.focusedID && props.message.toID === props.focusedID)
  return (
    <box flexDirection="column" width="100%" flexShrink={0} marginBottom={1}>
      <box flexDirection="row" width="100%" height={1}>
        <text
          flexShrink={1} minWidth={0} wrapMode="none" truncate
          attributes={1}
          fg={fromFocused() ? accent() : props.theme.text.base}
          onMouseUp={(event) => { if (event.button === 0) props.onFocus(props.message.fromID) }}
        >{props.message.from}</text>
        <text flexShrink={0} fg={muted()}>{" → "}</text>
        <text
          flexShrink={1}
          minWidth={0}
          wrapMode="none"
          truncate
          attributes={toFocused() ? 1 : 0}
          fg={toFocused() ? accent() : props.theme.text.base}
          onMouseUp={(event) => { if (event.button === 0) props.onFocus(props.message.toID) }}
        >{props.message.to}</text>
        <box flexGrow={1} />
        <text marginLeft={1} flexShrink={0} fg={muted()}>{props.message.age}</text>
      </box>
      <box width="100%" paddingLeft={2} flexShrink={0}>
        <text width="100%" wrapMode="word" fg={props.theme.text.base}>{props.message.text}</text>
      </box>
    </box>
  )
}

export function TeamDialog(props: {
  readonly sessionID: string
  readonly initialFilter?: TeamTaskFilter
  readonly initialSelectedRunID?: string
  readonly initialMember?: string
  readonly onOpenRun?: (runID: string, filter: TeamTaskFilter, member?: string) => void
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
  const { target, state, refresh } = useTeamData({ context, sessionID: props.sessionID, runID: props.initialSelectedRunID })
  const [filter, setFilter] = createSignal<TeamTaskFilter>(props.initialFilter ?? "all")
  const [selectedRunID, setSelectedRunID] = createSignal<string | undefined>(props.initialSelectedRunID)
  const [memberFocus, setMemberFocus] = createSignal(props.initialMember)
  const [expandedTasks, setExpandedTasks] = createSignal<ReadonlySet<string>>(new Set())
  const [focused, setFocused] = createSignal(false)
  const [progressFailed, setProgressFailed] = createSignal(false)
  const [width, setWidth] = createSignal(Math.max(20, Math.min(88, (context.renderer.width || 90) - 2)))
  const [height, setHeight] = createSignal(context.renderer.height)
  const now = useNow(5000)
  let panel: BoxRenderable | undefined
  let leftBox: ScrollBoxRenderable | undefined
  let rightBox: ScrollBoxRenderable | undefined

  const team = createMemo<TeamView | undefined>(() => state().team)
  const totalCounts = createMemo(() => teamTaskCounts(team()))
  const scopedCounts = createMemo(() => teamTaskCounts(team(), memberFocus()))
  const tasks = createMemo(() => teamTaskRows(team(), filter(), memberFocus()))
  const members = createMemo(() => teamMemberRows(team()))
  const memberGroups = createMemo(() => partitionTeamMembers(members()))
  const runs = createMemo(() => teamRunRows(team()))
  const latestWave = createMemo(() => runs()[0])
  const threads = createMemo(() => {
    const messages = team()?.messages ?? [], id = memberFocus()
    return teamThreadSummaries(id ? messages.filter(m => m.from === id || m.to === id) : messages)
  })
  const conversation = createMemo(() => teamConversationRows(team(), now(), { memberID: memberFocus() }))
  const progress = createMemo(() => team() ? teamProgressBadge(team()!) : undefined)
  const statusInfo = createMemo(() => team() ? teamStatusDisplay(team()!.status) : undefined)
  const reportIDs = createMemo(() => tasks().filter(({ task }) => task.status === "done" && taskHasReport(task)).map(({ task }) => task.id))
  const hasDoneReports = () => reportIDs().length > 0
  const showReports = () => hasDoneReports() && reportIDs().every(id => expandedTasks().has(id))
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

  createEffect(on(() => state().status === "ready" ? runs() : undefined, (rows, previous) => {
    if (!rows) return
    setSelectedRunID(teamRunSelection(rows, selectedRunID()))
    if (!previous && props.initialSelectedRunID && rows.length) {
      // The first row coordinates are not available until the renderer has laid out the scrollbox.
      context.renderer.once("frame", revealSelectedRun)
    }
  }))
  onCleanup(() => context.renderer.off("frame", revealSelectedRun))
  createEffect(on(() => team()?.id, (id, previous) => {
    if (!previous || previous === id) return
    setMemberFocus(undefined)
    setExpandedTasks(new Set<string>())
    setFilter("all")
  }))
  createEffect(on(() => state().status === "ready" ? team() : undefined, (current) => {
    const focusedID = memberFocus()
    if (!focusedID) return
    if (!current) { setMemberFocus(undefined); return }
    const valid = current.members.some((member) => member.id === focusedID)
      || current.messages.some((message) => message.from === focusedID || message.to === focusedID)
    if (!valid) setMemberFocus(undefined)
  }))

  const split = () => width() >= SPLIT_MIN_WIDTH
  const leftWidth = () => split() ? Math.min(58, Math.max(40, Math.floor(width() * 0.42))) : width()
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
    if (next) {
      setSelectedRunID(next.runID)
      queueMicrotask(revealSelectedRun)
    }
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
  const focusMember = (next?: string) => {
    setMemberFocus(next)
    if (leftBox && !leftBox.isDestroyed) leftBox.scrollTo(0)
    if (rightBox && !rightBox.isDestroyed) rightBox.scrollTo(0)
    trace("iolaus.tui.team.focus", { sessionID: props.sessionID, member: next ?? "all" })
  }
  const toggleMemberFocus = (id: string) => focusMember(memberFocus() === id ? undefined : id)
  const clearMemberFocus = () => focusMember()
  const cycleMemberFocus = () => focusMember(nextTeamMemberFocus(members(), memberFocus()))
  const toggleAllReports = () => {
    const next = !showReports()
    setExpandedTasks(new Set(next ? reportIDs() : []))
    trace("iolaus.tui.team.reports", { sessionID: props.sessionID, expanded: next })
  }
  const toggleTaskReport = (taskID: string) => {
    setExpandedTasks((prev) => {
      const next = new Set(prev)
      if (next.has(taskID)) next.delete(taskID)
      else next.add(taskID)
      return next
    })
  }
  const isTaskExpanded = (taskID: string) => expandedTasks().has(taskID)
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
    props.onOpenRun?.(runID, filter(), memberFocus())
  }
  const openSelectedRun = () => {
    const row = selectedRun()
    if (row) openRun(row.runID)
  }

  // Only explicit navigation should scroll a reader down to the selected wave.
  function revealSelectedRun() {
    const id = selectedRunID(), box = leftBox
    if (!id || box?.isDestroyed || !box?.content?.findDescendantById) return
    const row = box.content.findDescendantById(`team-run-${id}`)
    if (!row) return
    box.scrollTop = revealScroll(box.scrollTop, row.y - box.viewport.y, row.height, box.viewport.height)
  }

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
      { id: "iolaus.team.down", title: "Iolaus Team: next wave", bind: "j,down", run: () => moveRun(1) },
      { id: "iolaus.team.up", title: "Iolaus Team: previous wave", bind: "k,up", run: () => moveRun(-1) },
      { id: "iolaus.team.open", title: "Iolaus Team: open Flow details", bind: "o,return", enabled: () => Boolean(selectedRun() && props.onOpenRun), run: openSelectedRun },
      { id: "iolaus.team.member", title: "Iolaus Team: cycle member focus", bind: "m", enabled: () => members().length > 0, run: cycleMemberFocus },
      { id: "iolaus.team.filter", title: "Iolaus Team: cycle task filter", bind: "f", enabled: () => Boolean(team()?.tasks.length), run: cycleFilter },
      { id: "iolaus.team.reports", title: "Iolaus Team: toggle completed reports", bind: "e", enabled: () => hasDoneReports(), run: toggleAllReports },
      { id: "iolaus.team.refresh", title: "Iolaus Team: refresh", bind: "r", enabled: () => state().status !== "loading" && !state().refreshing, run: () => void triggerRefresh() },
      { bind: "pageup", run: () => scrollBox(leftBox, -1) },
      { bind: "pagedown", run: () => scrollBox(leftBox, 1) },
      { bind: "[", run: () => scrollBox(split() ? rightBox : leftBox, -1) },
      { bind: "]", run: () => scrollBox(split() ? rightBox : leftBox, 1) },
      { bind: "escape", run: () => memberFocus() ? clearMemberFocus() : close() },
    ],
  }))

  const hints = createMemo<Hint[]>(() => {
    const list: Hint[] = []
    if (selectedRun() && props.onOpenRun) {
      list.push(selectHint("wave"), { keys: ["Enter"], aliases: [["o"]], action: "Flow", priority: 1 })
    }
    if (members().length) list.push({ keys: ["m"], action: memberFocus() ? "next" : "member", priority: 2 })
    if (team()?.tasks.length) list.push({ keys: ["f"], action: "filter", priority: 3 })
    if (hasDoneReports()) list.push({ keys: ["e"], action: showReports() ? "hide" : "reports", priority: 3 })
    list.push({ keys: ["r"], action: "refresh", priority: state().error ? 0 : 2 })
    if (team()) list.push(pageHint("scroll"))
    if (split() && team()) list.push({ keys: ["[", "]"], action: "messages", priority: 2 })
    return list
  })

  const TeamSection = (paneWidth: number, spaced: boolean) => {
    const active = () => memberGroups().active
    const standby = () => memberGroups().standby
    const meta = () => {
      const parts: string[] = []
      const attention = active().filter(row => row.group === "attention").length
      if (attention) parts.push(`${attention} flagged`)
      if (active().length > attention) parts.push(`${active().length - attention} active`)
      if (standby().length) parts.push(`${standby().length} standby`)
      return parts.join(" · ") || `${members().length}`
    }
    return (
      <>
        <SectionHeader
          label="TEAM"
          meta={memberFocus() ? `${meta()} · @${sanitizePlainText(memberFocus()!, 16)}` : meta()}
          actionLabel={memberFocus() ? "All" : undefined}
          onAction={clearMemberFocus}
          width={paneWidth}
          spaced={spaced}
          theme={theme()}
          mode={context.themeMode}
          renderer={context.renderer}
        />
        <Show when={members().length > 0} fallback={<text height={1} flexShrink={0} fg={muted()}>No members.</text>}>
          <For each={active()}>{(entry) => (
            <ActiveMemberRow
              entry={entry}
              width={paneWidth}
              focused={memberFocus() === entry.member.id}
              onFocus={toggleMemberFocus}
              theme={theme()}
              selBg={{ base: selection().bg }}
              selTheme={selTheme()}
              selFg={selection().fg}
              mode={context.themeMode}
            />
          )}</For>
          <Show when={standby().length > 0}>
            <StandbyMembersRow
              entries={standby()}
              focusedID={memberFocus()}
              label={active().length > 0 ? "Standby" : undefined}
              onFocus={toggleMemberFocus}
              theme={theme()}
              selBg={{ base: selection().bg }}
              selTheme={selTheme()}
              selFg={selection().fg}
              mode={context.themeMode}
            />
          </Show>
        </Show>
      </>
    )
  }

  const TasksSection = (paneWidth: number, spaced: boolean) => {
    const counts = () => scopedCounts()
    const label = () => memberFocus() ? `TASKS @${sanitizePlainText(memberFocus()!, 16)}` : "TASKS"
    const meta = () => counts().attentionBlocked > 0
      ? `${counts().done}/${counts().all} · ${counts().attentionBlocked} blocked`
      : `${counts().done}/${counts().all}`
    return (
      <>
        <SectionHeader
          label={label()}
          meta={meta()}
          actionLabel={hasDoneReports() ? (showReports() ? "hide" : "reports") : undefined}
          onAction={toggleAllReports}
          width={paneWidth}
          spaced={spaced}
          theme={theme()}
          mode={context.themeMode}
          renderer={context.renderer}
        />
        <TaskFilters width={paneWidth} counts={counts()} filter={filter()} theme={theme()} context={context} onSelect={selectFilter} />
        <Show when={tasks().length > 0} fallback={
          <text height={1} flexShrink={0} fg={muted()}>
            {memberFocus()
              ? filter() === "all" ? `No tasks for @${sanitizePlainText(memberFocus()!, 16)}.` : "No matching tasks. Press f or m."
              : filter() === "all" ? "No tasks." : "No matching tasks. Press f to change filter."}
          </text>
        }>
          <For each={tasks()}>{(row) => (
            <TaskRow
              row={row}
              width={paneWidth}
              expanded={isTaskExpanded(row.task.id)}
              onToggleReport={() => toggleTaskReport(row.task.id)}
              theme={theme()}
              mode={context.themeMode}
            />
          )}</For>
        </Show>
      </>
    )
  }

  const WavesSection = (paneWidth: number, spaced: boolean) => (
    <>
      <SectionHeader label="WAVES" meta={`${runs().length}`} width={paneWidth} spaced={spaced} theme={theme()} mode={context.themeMode} renderer={context.renderer} />
      <Show when={runs().length > 0} fallback={<text height={1} flexShrink={0} fg={muted()}>No waves yet.</text>}>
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
              <Show when={paneWidth >= 51}>
                <text marginLeft={1} flexShrink={0} fg={rowMuted()}>{run.shortID}</text>
              </Show>
              <text flexGrow={1} flexShrink={1} flexBasis={0} minWidth={0} marginLeft={1} wrapMode="none" truncate fg={rowMuted()}>{paneWidth >= 43 ? run.summary : `${run.doneCount}/${run.memberCount}${run.failedCount ? ` · ${run.failedCount} fail` : ""}`}</text>
              <text marginLeft={1} flexShrink={0} wrapMode="none" fg={statusColor()}>{run.status}</text>
            </box>
          )
        }}</For>
      </Show>
    </>
  )

  const MessagesSection = (paneWidth: number, spaced: boolean) => {
    const meta = () => {
      const c = conversation()
      if (memberFocus()) {
        const base = c.hidden > 0 ? `latest ${c.rows.length} of ${c.matched}` : `${c.matched} of ${c.total}`
        return `@${sanitizePlainText(memberFocus()!, 16)} · ${base}`
      }
      return c.hidden > 0 ? `latest ${c.rows.length} of ${c.total}` : `${c.total}`
    }
    return (
      <>
        <SectionHeader
          label="MESSAGES"
          meta={meta()}
          actionLabel={memberFocus() ? "All" : undefined}
          onAction={clearMemberFocus}
          width={paneWidth}
          spaced={spaced}
          theme={theme()}
          mode={context.themeMode}
          renderer={context.renderer}
        />
        <Show when={threads().items.length > 0}>
          <ThreadStrip
            items={threads().items}
            hidden={threads().hidden}
            focusedID={memberFocus()}
            onFocus={toggleMemberFocus}
            theme={theme()}
            mode={context.themeMode}
          />
        </Show>
        <Show when={conversation().rows.length > 0} fallback={
          <text height={1} flexShrink={0} fg={muted()}>
            {memberFocus() ? `No messages involving @${sanitizePlainText(memberFocus()!, 16)}.` : "No messages yet."}
          </text>
        }>
          <For each={conversation().rows}>{(message) => (
            <MessageEntry
              message={message}
              focusedID={memberFocus()}
              onFocus={toggleMemberFocus}
              theme={theme()}
              mode={context.themeMode}
            />
          )}</For>
        </Show>
      </>
    )
  }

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
          <Show when={width() >= 76 && latestWave()}>
            {(wave) => <text flexShrink={0} wrapMode="none" fg={muted()}>{`W${wave().wave} ${wave().status}`}</text>}
          </Show>
          <Show when={totalCounts().attentionBlocked > 0 && width() >= 58}>
            <text flexShrink={0} wrapMode="none" fg={theme().text.feedback.error.base}>{`! ${totalCounts().attentionBlocked} blocked`}</text>
          </Show>
          <Show when={state().refreshing && width() >= 52}>
            <text flexShrink={1} minWidth={0} wrapMode="none" truncate fg={muted()}>refreshing…</text>
          </Show>
        </box>
        <box flexDirection="row" flexShrink={0} gap={1}>
          <Show when={progress() && width() >= 68}>
            <text flexShrink={0} wrapMode="none" fg={muted()}>tasks</text>
          </Show>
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
            {TeamSection(Math.max(1, leftWidth() - 1), false)}
            {TasksSection(Math.max(1, leftWidth() - 1), true)}
            {WavesSection(Math.max(1, leftWidth() - 1), true)}
            <Show when={!split()}>
              {MessagesSection(Math.max(1, leftWidth() - 1), true)}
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
              {MessagesSection(Math.max(1, rightWidth() - 2), false)}
            </scrollbox>
          </Show>
        </box>
      </Show>

      <box flexDirection="row" width="100%" marginTop={1} flexShrink={0}>
        <KeyHints
          context={context}
          theme={theme()}
          width={width()}
          exit={memberFocus() ? "all" : "close"}
          hints={hints()}
          note={state().refreshing ? "Refreshing…" : runs().length && width() >= 104 ? position() : undefined}
        />
      </box>
    </box>
  )
}
