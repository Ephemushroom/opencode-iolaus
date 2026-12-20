import plugin from "@opencode/plugin"
import { renderNodeInspectorDialog } from "./components/inspector"
import { renderIolausPanel } from "./components/panel"
import { renderWorktreeDetailDialog } from "./components/worktree-dialog"
import { createTranslator, formatDateTime, formatShortTimestamp } from "./i18n"
import { createModelIconRenderer } from "./model-icons"
import { createIolausRpcClient, IOLAUS_EVENT_PREFIX, parseIolausServerEvent } from "./rpc"
import { createIolausController, scopeKey, syncServerConnections } from "./state"
import type { HotPluginState, ScopeTarget } from "./types"
import {
  hostPromptCount,
  isActiveRun,
  pendingGateCount,
  pendingQuestionCount,
  preferredActiveRun,
  settledCount,
} from "./view-model"

export const IOLAUS_PANEL_ID = "main"

export default plugin.defineWindow((ctx) => {
  const {
    App,
    Dialog,
    I18n,
    Images,
    Layout,
    Server,
    Servers,
    Sessions,
    System,
    Tabs,
    Theme,
    Toast,
  } = ctx.services

  const changed = ctx.CreateSignal()
  const noteEditor = ctx.CreateEditor("")
  const t = createTranslator(I18n)
  const icons = createModelIconRenderer(Images)
  const rpc = createIolausRpcClient(Server)

  let compactPreferred = false
  let windowWidth = 0
  let splitRatio = .4
  let reading = false
  let inspectorZoom = 0
  let panelZoom = 0
  // DialogProps carries no dimensions in 1.22. Observe the host layout without
  // rendering an overlay or requesting native-window permissions.
  ctx.AddSlot({ id: "viewport", at: "window.overlay", render: (_, props) => {
    if (props.width && props.width !== windowWidth) {
      windowWidth = props.width
      task.defer(() => changed.Fire())
    }
    return null
  } })
  let clockTimer: number | undefined

  function currentServerKey(): string {
    return Servers.Current() || Sessions.Routed()?.serverId || "local"
  }

  function routedScope(): ScopeTarget | undefined {
    const routed = Sessions.Routed()
    if (!routed) return undefined
    return {
      server: routed.serverId || currentServerKey(),
      directory: routed.directory,
      sessionId: routed.id,
    }
  }

  function scopeForPanel(sessionId: string, directory: string): ScopeTarget {
    const server = currentServerKey()
    return {
      server,
      directory: directory || Sessions.Get(sessionId, server)?.directory || "",
      sessionId,
    }
  }

  function isScopeCurrentlyRouted(target: ScopeTarget): boolean {
    const active = routedScope()
    if (!active) return false
    return Servers.Current() === target.server && scopeKey(active) === scopeKey(target)
  }

  const controller = createIolausController({
    rpc,
    onChange: () => {
      syncClockTimer()
      changed.Fire()
    },
    isServerLive: () => Server.IsLive(),
    isScopeActive: isScopeCurrentlyRouted,
    openSessionTab: (scope, sessionID, directory) => {
      try {
        const opened = Tabs.Open({
          server: scope.server || undefined,
          sessionId: sessionID,
          directory: directory || scope.directory || undefined,
          focus: true,
        })
        return Boolean(opened)
      } catch {
        return false
      }
    },
    openDialog: (id) => {
      if (id === "inspector") {
        reading = false
        inspectorZoom = 0
      }
      Dialog.Open(id)
      if (id === "inspector") task.defer(() => Layout.Focus("reader-root"))
    },
    closeDialog: () => Dialog.Close(),
    notifyToast: (kind, title, description) => {
      if (kind === "success") Toast.Success(title, description)
      else if (kind === "error") Toast.Error(title, description)
      else Toast.Info(title, description)
    },
    now: () => System.Now(),
  })

  // Keep elapsed clocks moving at 1 Hz ONLY while an active run is visibly displayed.
  function hasVisibleActiveRun(): boolean {
    const active = routedScope()
    if (active) {
      const state = controller.getScope(active)
      if (state.panelVisible && state.runs.some(isActiveRun)) return true
    }
    const insp = controller.getInspector()
    if (insp.open && insp.scope && insp.runID) {
      const run = controller.getResolvedRun(insp.scope, insp.runID)
      if (run && isActiveRun(run)) return true
    }
    return false
  }

  function syncClockTimer(): void {
    const needed = hasVisibleActiveRun()
    if (needed && clockTimer === undefined) {
      clockTimer = setInterval(() => {
        if (!hasVisibleActiveRun()) {
          if (clockTimer !== undefined) {
            clearInterval(clockTimer)
            clockTimer = undefined
          }
          return
        }
        changed.Fire()
      }, 1000)
    } else if (!needed && clockTimer !== undefined) {
      clearInterval(clockTimer)
      clockTimer = undefined
    }
  }

  ctx.BindHotState<HotPluginState>(
    () => controller.saveHotState(),
    (saved) => controller.loadHotState(saved),
  )

  // Live RPC event stream across all connected servers (strictly filtered per scope in controller).
  Server.OnEvent(IOLAUS_EVENT_PREFIX, { allServers: true }).Connect((event) => {
    const parsed = parseIolausServerEvent(event)
    if (parsed) controller.handleServerEvent(parsed)
  })

  // Refresh active run detail when a native host form is replied to or dismissed so nativeGatePending updates promptly.
  const handleHostFormLifecycle = (event: ServerEvent<unknown>) => {
    if (!event.serverId || (event.server && event.server !== event.serverId)) return
    const data = event.data && typeof event.data === "object" && !Array.isArray(event.data)
      ? (event.data as Record<string, unknown>)
      : {}
    const sessionID = typeof data.sessionID === "string" ? data.sessionID : undefined
    controller.handleServerEvent({
      kind: "hostPromptChanged",
      server: event.serverId,
      ...(event.directory ? { directory: event.directory } : {}),
      ...(sessionID ? { sessionID } : {}),
    })
  }
  Server.OnEvent("form.", { allServers: true }).Connect(handleHostFormLifecycle)

  const syncConnections = () => syncServerConnections(Servers, controller)
  Server.Connected.Connect(syncConnections)
  Servers.Changed.Connect(syncConnections)
  syncConnections()

  Sessions.RoutedChanged.Connect(() => {
    const active = routedScope()
    controller.handleRouteChanged(active)
    if (active) {
      const state = controller.getScope(active)
      if (state.status === "idle" || state.stale) {
        void controller.refreshList(active)
      }
    }
    changed.Fire()
  })

  App.RouteChanged.Connect(() => {
    controller.handleRouteChanged(routedScope())
    changed.Fire()
  })

  I18n.Changed.Connect(() => changed.Fire())
  Theme.Changed.Connect(() => changed.Fire())
  noteEditor.Changed.Connect(() => changed.Fire())

  // Primary session side panel (id = "main", panel key = "iolaus:main").
  ctx.AddPanel({
    id: IOLAUS_PANEL_ID,
    title: t("plugin.title"),
    description: t("plugin.description"),
    icon: "iolaus",
    pane: "side",
    width: 460,
    launcher: true,
    mobile: {
      title: t("plugin.title"),
      order: 25,
      kind: "tab",
      icon: "iolaus",
    },
    tabTitle: (sessionId) => {
      const session = Sessions.Get(sessionId, currentServerKey())
      if (!session) return t("plugin.title")
      const scope = scopeForPanel(sessionId, session.directory)
      const state = controller.getScope(scope)
      const activeCount = state.runs.filter((run) => !run.observed && isActiveRun(run)).length
      return activeCount > 0 ? `${t("plugin.title")} (${activeCount})` : t("plugin.title")
    },
    onFocus: (props) => {
      const scope = scopeForPanel(props.sessionId, props.directory)
      if (isScopeCurrentlyRouted(scope)) controller.setPanelVisible(scope, true)
    },
    onClose: (props) => {
      const scope = scopeForPanel(props.sessionId, props.directory)
      controller.setPanelVisible(scope, false)
    },
    render: (view, props) => {
      const scope = scopeForPanel(props.sessionId, props.directory)
      const state = controller.getScope(scope)
      if (props.active && !state.panelVisible) {
        task.defer(() => {
          if (isScopeCurrentlyRouted(scope)) controller.setPanelVisible(scope, true)
        })
      }
      const localeId = I18n.Locale().id
      const activeRun = controller.getResolvedRun(scope)
      const models = activeRun ? activeRun.nodes.map((n) => n.model).filter(Boolean) : []
      const iconVersion = icons.versionFor(models, view.dark)
      const memoKey = [
        scopeKey(scope),
        props.width,
        compactPreferred || props.compact ? "c" : "f",
        view.dark ? "d" : "l",
        localeId,
        iconVersion,
        changed.Version(),
      ].join("|")

      return view.Memo("iolaus-panel", memoKey, () =>
        renderIolausPanel(scope, { ...props, compact: Boolean(props.compact || compactPreferred) }, view.dark, {
          graph: { zoom: panelZoom, setZoom: value => { panelZoom = value; changed.Fire() } },
          controller,
          icons,
          t,
          now: () => System.Now(),
          onToggleCompact: () => {
            // Native compact mode collapses the entire region to a 52pt rail.
            // Switch only this plugin's density, leaving adjacent panels alone.
            if (props.compact) Layout.SetPanelCompact(IOLAUS_PANEL_ID, false)
            compactPreferred = !props.compact && !compactPreferred
            changed.Fire()
          },
        }),
      )
    },
  })

  // Node Inspector modal dialog (40/60 split on wide, drill-down on narrow).
  ctx.AddDialog({
    id: "inspector",
    title: t("inspector.title"),
    size: "fullscreen",
    onDismiss: () => {
      noteEditor.SetText("")
      controller.closeInspector()
    },
    render: (view) => {
      const insp = controller.getInspector()
      const run = insp.scope && insp.runID ? controller.getResolvedRun(insp.scope, insp.runID) : undefined
      const models = run ? run.nodes.map((n) => n.model).filter(Boolean) : []
      const narrow = Layout.Narrow() || !windowWidth || windowWidth < 790
      const localeId = I18n.Locale().id
      const iconVersion = icons.versionFor(models, view.dark)
      const memoKey = [
        insp.open ? "1" : "0",
        insp.runID ?? "",
        insp.nodeID ?? "",
        insp.tab,
        insp.mapOnly ? "m" : "d",
        windowWidth, splitRatio, reading, inspectorZoom,
        narrow ? "n" : "w",
        view.dark ? "dk" : "lt",
        localeId,
        iconVersion,
        noteEditor.Version(),
        changed.Version(),
      ].join("|")

      return view.Memo("iolaus-inspector", memoKey, () =>
        renderNodeInspectorDialog({
          windowWidth, splitRatio, reading,
          resize: ratio => { splitRatio = ratio; changed.Fire() },
          toggleReading: () => {
            reading = !reading
            changed.Fire()
            task.defer(() => Layout.Focus("reader-root"))
          },
          graph: { zoom: inspectorZoom, setZoom: value => { inspectorZoom = value; changed.Fire() } },
          controller,
          icons,
          t,
          now: () => System.Now(),
          narrow,
          dark: view.dark,
          noteEditor,
          copyText: (text) => System.CopyText(text),
          formatTime: (ms) => formatShortTimestamp(I18n, ms),
          notifyToast: (kind, title, description) => {
            if (kind === "success") Toast.Success(title, description)
            else if (kind === "error") Toast.Error(title, description)
            else Toast.Info(title, description)
          },
        }),
      )
    },
  })

  // Read-only Worktree Detail modal dialog.
  ctx.AddDialog({
    id: "worktree-detail",
    title: t("worktrees.detailTitle"),
    size: "x-large",
    onDismiss: () => controller.closeWorktreeModal(),
    render: (view) => {
      const modal = controller.getWorktreeModal()
      const localeId = I18n.Locale().id
      const memoKey = [
        modal.open ? "1" : "0",
        modal.rowId ?? "",
        view.dark ? "dk" : "lt",
        localeId,
        changed.Version(),
      ].join("|")
      return view.Memo("iolaus-worktree-detail", memoKey, () =>
        renderWorktreeDetailDialog(controller, t, (ms) => formatDateTime(I18n, ms)),
      )
    },
  })

  // Subtle Composer Pill shown ONLY when the session has active runs or pending attention.
  ctx.AddComposerPill({
    id: "status",
    order: 20,
    show: (props) => {
      const scope = scopeForPanel(props.sessionId, props.directory)
      const state = controller.getScope(scope)
      const activeFlows = state.runs.filter((run) => !run.observed && isActiveRun(run))
      if (activeFlows.length === 0) return null
      const primary = preferredActiveRun(activeFlows) ?? activeFlows[0]
      const gates = pendingGateCount(primary)
      const questions = pendingQuestionCount(primary)
      const prompts = hostPromptCount(primary)
      if (gates > 0) {
        return {
          label: t("pill.waitingApproval", { count: gates }),
          icon: "gate",
          tone: "warning",
        }
      }
      if (questions > 0) {
        return {
          label: t("pill.waitingReply", { count: questions }),
          icon: "speech-bubble",
          tone: "accent",
        }
      }
      if (prompts > 0) {
        return {
          label: t("pill.hostPrompt", { count: prompts }),
          icon: "warning",
          tone: "warning",
        }
      }
      return {
        label: t("pill.running", { done: settledCount(primary), total: primary.nodes.length }),
        icon: "iolaus",
        tone: "accent",
      }
    },
    run: (props) => {
      Layout.OpenPanel(IOLAUS_PANEL_ID, { sessionId: props.sessionId })
    },
  })

  // Commands (palette + slash).
  ctx.AddCommand({
    id: "toggle",
    title: t("command.toggle.title"),
    description: t("command.toggle.desc"),
    section: "session",
    requiresSession: true,
    slash: { name: "iolaus" },
    run: () => {
      Layout.TogglePanel(IOLAUS_PANEL_ID)
    },
  })

  ctx.AddCommand({
    id: "inspect",
    title: t("command.inspect.title"),
    description: t("command.inspect.desc"),
    section: "session",
    requiresSession: true,
    run: () => {
      const scope = routedScope()
      if (!scope) return
      const state = controller.getScope(scope)
      const run = controller.getResolvedRun(scope)
      if (!run) {
        Layout.OpenPanel(IOLAUS_PANEL_ID, { sessionId: scope.sessionId })
        if (state.status === "idle") void controller.refreshList(scope)
        return
      }
      const node = controller.getSelectedNode(scope, run)
      controller.openInspector(scope, run.runID, node?.id, { narrow: Layout.Narrow() })
    },
  })

  ctx.AddCommand({
    id: "compact",
    title: t("command.compact.title"),
    description: t("command.compact.desc"),
    section: "session",
    requiresSession: true,
    run: () => {
      compactPreferred = !compactPreferred
      Layout.OpenPanel(IOLAUS_PANEL_ID)
      changed.Fire()
    },
  })

  ctx.AddCommand({
    id: "refresh",
    title: t("command.refresh.title"),
    description: t("command.refresh.desc"),
    section: "session",
    requiresSession: true,
    run: () => {
      const scope = routedScope()
      if (!scope) return
      void controller.refreshList(scope, { force: true })
      const state = controller.getScope(scope)
      if (state.tab === "worktrees" && (state.homeRepo?.references ?? 0) > 0) {
        void controller.refreshHomeRepo(scope, { force: true })
      }
    },
  })

  // Clean up all timers, cached image handles, and pending async guards on reload/disable/close.
  ctx.Disposing.Connect(() => {
    if (clockTimer !== undefined) {
      clearInterval(clockTimer)
      clockTimer = undefined
    }
    controller.dispose()
    icons.dispose()
  })

  // Trigger an initial background list fetch for the currently routed session if already mounted.
  const initial = routedScope()
  if (initial) {
    void controller.refreshList(initial)
  }
})
