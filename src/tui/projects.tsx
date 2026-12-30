import { usePlugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import type { BoxRenderable, ScrollBoxRenderable } from "@opentui/core"
import { onResize } from "@opentui/solid"
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js"
import type { ProjectRequest } from "../projects/schema"
import { dagTarget } from "./data"
import { useProjectsData, useWideDialog } from "./hooks"
import { IconButton } from "./icon-button"
import { KeyHints, ShortcutKeys } from "./keycaps"
import { pageHint, selectHint, type Hint } from "./keycap-layout"
import { detailLayout, dialogBodyHeight, revealScroll } from "./layout"
import { measureCellWidth, truncateCellWidth } from "./measure"
import { ProjectDetails } from "./project-details"
import { calibrateColor, calibratedTheme, detailChipColors, detailMetaBackdrop, worktreeColors, worktreeTeal } from "./view"
import { WorktreeIcon } from "./worktree-icon"
import { nextProjectFilter, orderProjects, projectActionAvailability, projectBadges, projectCount, projectCounts,
  projectHomeLabel, projectRowJoinAction, projectSelection, sanitizeProjectText, validateNewProjectID, validateNewProjectTitle, type ProjectFilter } from "./projects-view"

export function ProjectsDialog(props: { sessionID: string; initialFilter?: ProjectFilter; initialSelectedID?: string; initialDetails?: boolean; context?: Context }) {
  const context = props.context ?? usePlugin()
  const { state, target, rpc, refresh, mutate, loadDetail } = useProjectsData({ context, sessionID: props.sessionID })
  const theme = createMemo(() => calibratedTheme(context.theme.surface?.("dialog") ?? context.theme, context.themeMode))
  const selected = createMemo(() => worktreeColors(theme(), context.themeMode, "selection"))
  const tray = createMemo(() => detailMetaBackdrop(theme(), context.themeMode))
  const tabTheme = createMemo(() => ({ ...theme(), background: { base: tray() } }))
  const tab = createMemo(() => detailChipColors(tabTheme(), context.themeMode, "tab"))
  const [actionHeight, setActionHeight] = createSignal(1)
  const [filter, setFilter] = createSignal<ProjectFilter>(props.initialFilter ?? "all")
  const [choice, choose] = createSignal(props.initialSelectedID)
  const [width, setWidth] = createSignal(80), [height, setHeight] = createSignal(context.renderer.height)
  const [focused, setFocused] = createSignal(false), [details, setDetails] = createSignal(props.initialDetails ?? false)
  const [hovered, hover] = createSignal<string>()
  const [hoveredJoin, setHoveredJoin] = createSignal<string>()
  const [joiningID, setJoiningID] = createSignal<string>()
  const [notice, setNotice] = createSignal<{ readonly text: string; readonly tone: "success" | "info" }>()
  let alive = true
  let pressedJoin: string | undefined
  onCleanup(() => { alive = false; pressedJoin = undefined })
  const view = () => state().view
  const rows = createMemo(() => orderProjects(view(), filter()))
  const rowOrder = createMemo(() => rows().map(row => row.id).join("\0"))
  const counts = createMemo(() => projectCounts(view()))
  const id = createMemo(() => projectSelection(rows(), view(), choice()))
  const item = createMemo(() => rows().find(row => row.id === id()))
  const actions = createMemo(() => projectActionAvailability(view(), item(), state().busy))
  const headerHome = createMemo(() => {
    const name = projectHomeLabel(view()?.remoteHome)
    if (!name) return undefined
    const tabWidth = (["all", "open", "closed"] as const).reduce(
      (sum, kind) => sum + measureCellWidth(` ${kind[0].toUpperCase()}${width() < 44 ? "" : kind.slice(1)} ${counts()[kind]} `, context.renderer),
      0,
    )
    const available = width() - 21 - tabWidth
    if (available < 4) return undefined
    if (measureCellWidth(name, context.renderer) > available && available < 6) return undefined
    return truncateCellWidth(name, Math.min(24, available), context.renderer)
  })
  const layout = createMemo(() => detailLayout(width(), !!item()))
  const wide = () => layout().mode === "split"
  const listWidth = () => wide() ? layout().graphWidth : width()
  const showDetails = createMemo(() => !!item() && (wide() || details()))
  const detailKey = createMemo(() => `${state().listVersion}:${id()}:${showDetails()}`)
  const body = () => dialogBodyHeight(height(), (state().error || notice() ? 9 : 8) + actionHeight())
  const live = () => state().detailID === id() && !state().detailRefreshing && !state().error
  const move = (step: number) => {
    const index = rows().findIndex(row => row.id === id())
    choose(rows()[Math.max(0, Math.min(rows().length - 1, index + step))]?.id)
  }
  let panel: BoxRenderable | undefined, list: ScrollBoxRenderable | undefined, info: ScrollBoxRenderable | undefined
  useWideDialog(context, () => panel)
  onResize((_, h) => setHeight(h))
  onMount(() => {
    context.ui.dialog.set?.({ size: "xlarge", centered: true })
    const focus = () => setFocused(true), blur = () => setFocused(false)
    panel?.on("focused", focus); panel?.on("blurred", blur)
    panel?.focus(); setFocused(!!panel?.focused)
    onCleanup(() => { panel?.off("focused", focus); panel?.off("blurred", blur) })
  })
  createEffect(on(detailKey, () => {
    if (showDetails() && id()) void loadDetail(id()!)
    queueMicrotask(() => {
      if (info && !info.isDestroyed) info.scrollTop = 0
      if (!list || list.isDestroyed) return
      const row = list.content.findDescendantById(`project-${id()}`)
      if (row) list.scrollTop = revealScroll(list.scrollTop, row.y - list.viewport.y, row.height, list.viewport.height)
    })
  }))
  const close = () => context.ui.dialog.clear()
  const back = () => { if (!wide() && details()) setDetails(false); else close() }
  const switchFilter = (next: ProjectFilter) => { setFilter(next); setDetails(false) }
  const sameDestination = (destination: ReturnType<typeof target>) => {
    const route = context.ui.router.current()
    return route.type === "session" && route.sessionID === destination.sessionID && dagTarget(context, route.sessionID).directory === destination.directory
  }
  const feedback = (message: string, tone: "success" | "info" = "success") => {
    const clean = sanitizeProjectText(message)
    setNotice({ text: clean, tone })
    context.ui.toast.show({ variant: tone, title: "Projects", message: clean })
  }
  const join = async (targetID: string) => {
    if (state().busy) return
    const row = rows().find(entry => entry.id === targetID)
    const currentView = view()
    const eligibility = projectActionAvailability(currentView, row, state().busy)
    if (!row || !eligibility.canJoin) return
    const destination = target()
    const title = sanitizeProjectText(row.title) || row.id
    const label = title === row.id ? title : `${title} (${row.id})`
    const verb = eligibility.joinLabel === "switch" ? "Switched to" : "Joined"
    setNotice(undefined)
    setHoveredJoin(undefined)
    setJoiningID(row.id)
    try {
      const result = await mutate({ action: "join", id: row.id })
      if (!alive || !sameDestination(destination)) return
      if (result.ok) {
        if (result.view.joined === row.id) {
          choose(row.id)
          feedback(`${verb} ${label}`)
        } else {
          feedback("Project state changed; check current selection", "info")
        }
      }
    } finally {
      if (alive) setJoiningID(undefined)
    }
  }
  const change = async (action: "join" | "leave" | "focus" | "unfocus") => {
    if (state().busy) return
    if (action === "join") {
      const key = id()
      if (key) await join(key)
      return
    }
    const key = id()
    const destination = target()
    setNotice(undefined)
    const result = await mutate(action === "leave" || action === "unfocus" ? {action} : {action, id: key})
    if (!alive || !sameDestination(destination)) return
    if (result.ok) {
      choose(key)
      if (action === "leave") feedback("Left project", "info")
      else if (action === "focus") {
        const row = rows().find(entry => entry.id === key)
        const title = row ? sanitizeProjectText(row.title) || row.id : key
        feedback(`Focused ${title ?? "project"}`, "info")
      } else if (action === "unfocus") feedback("Cleared project focus", "info")
    }
  }
  // Native prompts replace the dialog. Use the captured route, never a new
  // selection or the disposed query, and restore on cancel as well as success.
  const prompt = async (action: "new" | "close" | "reopen" | "adopt") => {
    const destination = target(), row = item(), previous = filter(), wasOpen = details()
    const expectedHome = view()?.remoteHome ?? destination.directory
    let selectedID = row?.id
    const current = () => sameDestination(destination)
    try {
      let input: ProjectRequest
      if (action === "new") {
        const raw = await context.ui.dialog.prompt({ title: "New project", description: "Project ID followed by an optional title", placeholder: "studio-models Studio 模型接入" })
        if (!raw) return
        const [slug, ...words] = raw.trim().split(/\s+/)
        const key = validateNewProjectID(slug), title = validateNewProjectTitle(words.join(" "), slug)
        if (!key.ok) throw new Error(key.error)
        if (!title.ok) throw new Error(title.error)
        input = { sessionID: destination.sessionID, action, id: key.value, title: title.value }
      } else {
        if (!row) return
        if (action === "adopt") {
          const raw = await context.ui.dialog.prompt({ title: `Adopt target · ${row.id}`, description: `Existing linked checkout: repository alias and optional branch (default ${row.branch})`, placeholder: "cf" })
          if (!raw) return
          const [reference, branch, extra] = raw.trim().split(/\s+/)
          if (!reference || extra) throw new Error("Enter a repository alias and optional branch")
          input = {sessionID: destination.sessionID, action, id: row.id, reference, ...(branch ? {branch} : {})}
        } else {
          const confirmed = await context.ui.dialog.confirm({title: action === "close" ? "Close project?" : "Reopen project?",
            message: `${row.id} · ${action === "close" ? "Detach sessions and clear focus. Files and branches stay intact." : "Allow sessions to join again."}`})
          if (!confirmed) return
          input = {sessionID: destination.sessionID, action, id: row.id, revision: row.revision}
        }
      }
      if (!current()) return
      const result = await rpc.projects({ ...input, expectedHome }, {location: {directory: destination.directory}})
      if (result.error) throw new Error(result.error)
      selectedID = input.id
    } catch (error) {
      if (current()) context.ui.toast.show({variant: "error", title: "Projects", message: sanitizeProjectText(String(error))})
    } finally {
      if (current()) context.ui.dialog.show(() => <ProjectsDialog sessionID={destination.sessionID} initialSelectedID={selectedID}
        initialFilter={action === "adopt" ? previous : "all"} initialDetails={wasOpen} />)
    }
  }
  const buttons = createMemo(() => {
    const a = actions(), result: {key:string; label:string; run:()=>void}[] = []
    if (!wide() && item()) result.push({key:"d",label:details()?"list":"details",run:()=>setDetails(!details())})
    if (a.canJoin) result.push({key:"return",label:a.joinLabel,run:()=>void change("join")})
    if (a.canLeave) result.push({key:"l",label:"leave",run:()=>void change("leave")})
    if (a.canFocus) result.push({key:"s",label:"focus",run:()=>void change("focus")})
    if (a.canUnfocus) result.push({key:"u",label:"unfocus",run:()=>void change("unfocus")})
    if (a.canCreate) result.push({key:"n",label:"new",run:()=>void prompt("new")})
    if (a.canClose) result.push({key:"a",label:"adopt",run:()=>void prompt("adopt")})
    if (a.canClose || a.canReopen) {
      const action = a.canClose ? "close" : "reopen"
      result.push({key:"x",label:action,run:()=>void prompt(action)})
    }
    return result
  })
  const scroll = (delta:number) => { if (info && !info.isDestroyed) info.scrollTop += delta * Math.max(1, body() - 1) }
  context.keymap.layer(() => ({mode:"global", target:()=>panel, enabled:focused(), priority:10, commands:[
    {bind:"j,down",run:()=>move(1)}, {bind:"k,up",run:()=>move(-1)}, {bind:"escape",run:back},
    {bind:"f",run:()=>switchFilter(nextProjectFilter(filter()))}, {bind:"r",run:()=>void refresh()},
    {bind:"pagedown",run:()=>scroll(1)}, {bind:"pageup",run:()=>scroll(-1)},
    ...buttons().map(b=>({bind:b.key,run:b.run})),
  ]}))
  const hints = createMemo<Hint[]>(() => [selectHint("project"), {keys:["f"],action:"filter",priority:3},
    {keys:["r"],action:"refresh",priority:1}, ...(showDetails() ? [pageHint("scroll")] : [])])
  return <box ref={el=>{panel=el}} focusable flexDirection="column" paddingLeft={1} paddingRight={1} paddingBottom={1}
    onSizeChange={function(){setWidth(Math.max(1,this.width-2))}}
    onMouseDown={e=>{pressedJoin=undefined;if(e.button===0)panel?.focus()}}
    onMouseUp={()=>{pressedJoin=undefined}}>
    <box flexDirection="row" height={1} gap={1}>
      <WorktreeIcon kind="project" renderer={context.renderer} mode={context.themeMode} fg={worktreeTeal(theme(), context.themeMode)} bg={theme().background.base} />
      <text attributes={1} flexShrink={0} fg={theme().text.base}>Projects</text>
      <Show when={headerHome()}>{home => <text flexShrink={0} wrapMode="none" fg={calibrateColor(theme().text.muted, theme(), context.themeMode)}>{`· ${home()}`}</text>}</Show>
      <box flexDirection="row" height={1} backgroundColor={tray()} minWidth={0}>
        <For each={(["all", "open", "closed"] as const)}>{kind => <text attributes={filter() === kind ? 1 : 0}
          wrapMode="none" truncate fg={filter() === kind ? tab().fg : calibrateColor(theme().text.muted, tabTheme(), context.themeMode)}
          bg={filter() === kind ? tab().bg : tray()} onMouseUp={e => { if (e.button === 0) switchFilter(kind) }}>
          {` ${kind[0].toUpperCase()}${width() < 44 ? "" : kind.slice(1)} ${counts()[kind]} `}
        </text>}</For>
      </box>
      <box flexGrow={1}/>
      <IconButton kind="close" renderer={context.renderer} theme={theme()} mode={context.themeMode}
        idle={detailChipColors(theme(), context.themeMode, "close")} hover={detailChipColors(theme(), context.themeMode, "error")} onPress={close} />
    </box>
    <text height={1} wrapMode="none" fg={theme().border.base}>{"─".repeat(width())}</text>
    <Show when={state().error} fallback={<Show when={notice()}>{item => <text height={1} truncate wrapMode="none"
      fg={item().tone === "success" ? theme().text.feedback.success.base : calibrateColor(theme().text.muted, theme(), context.themeMode)}>
      {`${item().tone === "success" ? "✓" : "·"} ${item().text}`}
    </text>}</Show>}>
      {error=><text height={1} truncate wrapMode="none" fg={theme().text.feedback.error.base}>{sanitizeProjectText(error())}</text>}
    </Show>
    <box height={body()} flexDirection="row" width="100%">
      <Show when={wide() || !showDetails()}>
        <scrollbox ref={el=>{list=el}} width={listWidth()} height={body()} scrollX={false}>
          <Show when={!rows().length}><text fg={theme().text.muted}>{state().status === "loading" ? "Loading projects…"
            : state().error ? "Check the workspace and press r to retry." : "No projects in this view."}</text></Show>
          {/* OpenTUI's reconcileArrays can pass a node as its own insertBefore anchor when rows reorder. */}
          <Show when={rowOrder()} keyed>{_ => <For each={rows()}>{row=>{
            const active = () => row.id === id()
            const bg = () => active() ? selected().bg : hovered() === row.id ? tray() : theme().background.base
            const surface = createMemo(() => calibratedTheme({ ...theme(), background: { base: bg() } }, context.themeMode))
            const muted = () => calibrateColor(theme().text.muted, surface(), context.themeMode)
            const badges = createMemo(() => projectBadges(row, view()))
            const rowAction = createMemo(() => projectRowJoinAction(view(), row, state().busy, joiningID()))
            const joinColors = createMemo(() => {
              const action = rowAction()
              if (!action) return undefined
              if (action.busy) return detailChipColors(surface(), context.themeMode, "neutral")
              if (!action.enabled) {
                const chipBg = detailMetaBackdrop(surface(), context.themeMode)
                return { bg: chipBg, fg: calibrateColor(theme().text.muted, { ...surface(), background: { base: chipBg } }, context.themeMode) }
              }
              return detailChipColors(surface(), context.themeMode, hoveredJoin() === row.id ? "tab" : "primary")
            })
            const stats = createMemo(() => {
              const room = listWidth() - 4 - badges().reduce((total, badge) => total + badge.label.length + 1, 0)
              const repos = projectCount(row.targets.length, "repo"), sessions = projectCount(row.sessions, "session")
              return [`${repos} · ${sessions}`, `${repos} · ${row.sessions} sess.`, repos].find(s => measureCellWidth(s, context.renderer) <= room)
            })
            onCleanup(() => {
              if (hovered() === row.id) hover(undefined)
              if (hoveredJoin() === row.id) setHoveredJoin(undefined)
              if (pressedJoin === row.id) pressedJoin = undefined
            })
            return <box id={`project-${row.id}`} height={2} flexShrink={0} paddingRight={1} backgroundColor={bg()}
              onMouseOver={()=>hover(row.id)} onMouseOut={()=>hover(undefined)}
              onMouseUp={e=>{if(pressedJoin!==undefined){pressedJoin=undefined;return}if(e.button===0){choose(row.id);if(!wide())setDetails(true)}}}>
              <box flexDirection="row" height={1} gap={1} width="100%">
                <text flexGrow={1} flexBasis={0} minWidth={0} attributes={1} truncate wrapMode="none" fg={active() ? selected().fg : theme().text.base}>{`${active() ? "▌ " : "  "}${sanitizeProjectText(row.title)}`}</text>
                <Show when={rowAction()}>{action => <text id={`project-join-${row.id}`} flexShrink={0} wrapMode="none"
                  attributes={action().enabled ? 1 : 0} bg={joinColors()!.bg} fg={joinColors()!.fg}
                  onMouseOver={()=>{if(action().enabled)setHoveredJoin(row.id)}}
                  onMouseOut={()=>{if(hoveredJoin()===row.id)setHoveredJoin(undefined)}}
                  onMouseDown={e=>{e.stopPropagation();e.preventDefault?.();if(e.button===0){panel?.focus();if(action().enabled)pressedJoin=row.id}}}
                  onMouseUp={e=>{e.stopPropagation();const confirmed=e.button===0&&pressedJoin===row.id;pressedJoin=undefined;if(confirmed&&action().enabled)void join(row.id)}}>
                  {` ${action().label} `}
                </text>}</Show>
              </box>
              <box flexDirection="row" height={1} gap={1}>
                <text flexShrink={0} fg={selected().fg}>{active() ? "▌" : " "}</text>
                <For each={badges()}>{badge => <text flexShrink={0} fg={badge.kind === "joined" ? surface().text.feedback.success.base
                  : badge.kind === "closed" ? muted() : surface().text.action.primary.base}>{badge.label}</text>}</For>
                <Show when={stats()}>{label => <text wrapMode="none" fg={muted()}>{label()}</text>}</Show>
              </box>
            </box>
          }}</For>}</Show>
        </scrollbox>
      </Show>
      <Show when={wide()}><text width={1} height={body()} flexShrink={0} fg={theme().border.base}>
        {Array(body()).fill("│").join("\n")}
      </text></Show>
      <Show when={showDetails() && item()}>{row => <scrollbox ref={el => { info = el }} height={body()} width={layout().detailWidth}
        scrollX={false} contentOptions={{ paddingLeft: wide() ? 2 : 0, paddingRight: 1 }}>
        <ProjectDetails context={context} theme={theme()} item={row()} live={live()} checking={state().detailRefreshing} />
      </scrollbox>}</Show>
    </box>
    <box flexDirection="row" flexWrap="wrap" marginTop={1} columnGap={2} minHeight={1}
      onSizeChange={function () { setActionHeight(this.height) }}>
      <Show when={actions().reason}><text fg={theme().text.muted}>{actions().reason}</text></Show>
      <For each={buttons()}>{button => <box flexDirection="row" flexShrink={0} height={1} gap={1}
        onMouseUp={e => { if (e.button === 0) button.run() }}>
        <ShortcutKeys context={context} theme={theme()} shortcut={button.key === "return" ? "Enter" : button.key} maxWidth={width()} />
        <text fg={theme().text.base}>{button.label}</text>
      </box>}</For>
    </box>
    <KeyHints context={context} theme={theme()} width={width()} exit={!wide() && details() ? "back" : "close"} hints={hints()} />
  </box>
}
