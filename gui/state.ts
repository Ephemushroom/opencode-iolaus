import type { IolausRpcClient, ParsedIolausEvent } from "./rpc"
import type {
  DagHomeRepoSummary,
  DagListCursor,
  DagViewNode,
  DagViewRun,
  FlowDisplayMode,
  GateDecisionTarget,
  HomeRepoView,
  HotPluginState,
  InspectorTab,
  PanelTab,
  ScopeTarget,
  WorktreeFilter,
} from "./types"
import {
  dialogNodes,
  mergeRunPages,
  preferredActiveRun,
  preferredInitialNode,
  splitFlowsAndCalls,
} from "./view-model"

export function scopeKey(scope: ScopeTarget): string {
  return `${scope.server || "local"}\n${scope.directory}\n${scope.sessionId}`
}

export interface ScopeState {
  readonly scope: ScopeTarget
  status: "idle" | "loading" | "ready" | "error"
  runs: DagViewRun[]
  total: number
  homeRepo?: DagHomeRepoSummary
  nextCursor?: DagListCursor
  pageCount: number
  loadingOlder: boolean
  error?: string
  stale: boolean
  listRevision: number
  detailByRunId: Map<string, DagViewRun>
  detailRevisionByRunId: Map<string, number>
  detailLoadingRunId?: string
  detailErrorByRunId: Map<string, string>
  homeRepoStatus: "idle" | "loading" | "ready" | "error"
  homeRepoView?: HomeRepoView
  homeRepoPreview: boolean
  homeRepoRefreshing: boolean
  homeRepoError?: string
  homeRepoRevision: number
  tab: PanelTab
  flowMode: FlowDisplayMode
  worktreeFilter: WorktreeFilter
  readonly collapsedWorktreeRepos: Set<string>
  selectedRunId?: string
  selectedNodeByRun: Map<string, string>
  panelVisible: boolean
}

export interface InspectorState {
  open: boolean
  scope?: ScopeTarget
  runID?: string
  nodeID?: string
  tab: InspectorTab
  mapOnly: boolean
  highlightReceiptId?: string
  confirm: GateDecisionTarget | null
  submittingKey: string | null
  actionError?: string
  sessionError?: string
  copied: boolean
  focusReturnKey?: string
}

export interface WorktreeModalState {
  open: boolean
  scope?: ScopeTarget
  rowId?: string
}

export interface ControllerDeps {
  readonly rpc: IolausRpcClient
  readonly onChange: () => void
  readonly isServerLive: () => boolean
  readonly isScopeActive?: (scope: ScopeTarget) => boolean
  readonly openSessionTab?: (scope: ScopeTarget, sessionID: string, directory?: string) => boolean
  readonly openDialog?: (id: string) => void
  readonly closeDialog?: () => void
  readonly notifyToast?: (kind: "info" | "success" | "error", title: string, description?: string) => void
  readonly now?: () => number
  readonly coalesceMs?: number
}

const MAX_CACHED_SCOPES = 24
const MAX_CACHED_DETAILS_PER_SCOPE = 20

function createEmptyScopeState(scope: ScopeTarget, defaults: HotPluginState): ScopeState {
  const key = scopeKey(scope)
  const selectedNodeByRun = new Map<string, string>()
  if (defaults.selectedNodeByRun) {
    for (const [runID, nodeID] of Object.entries(defaults.selectedNodeByRun)) {
      selectedNodeByRun.set(runID, nodeID)
    }
  }
  return {
    scope,
    status: "idle",
    runs: [],
    total: 0,
    pageCount: 0,
    loadingOlder: false,
    stale: false,
    listRevision: 0,
    detailByRunId: new Map(),
    detailRevisionByRunId: new Map(),
    detailErrorByRunId: new Map(),
    homeRepoStatus: "idle",
    homeRepoPreview: false,
    homeRepoRefreshing: false,
    homeRepoRevision: 0,
    tab: defaults.tab ?? "flows",
    flowMode: defaults.flowMode ?? "graph",
    worktreeFilter: defaults.worktreeFilter ?? "all",
    collapsedWorktreeRepos: new Set(),
    selectedRunId: defaults.selectedRunByScope?.[key],
    selectedNodeByRun,
    panelVisible: false,
  }
}

export interface IolausController {
  readonly isOffline: () => boolean
  readonly getScope: (scope: ScopeTarget) => ScopeState
  readonly getInspector: () => InspectorState
  readonly getWorktreeModal: () => WorktreeModalState
  readonly getResolvedRun: (scope: ScopeTarget, runID?: string) => DagViewRun | undefined
  readonly getSelectedNode: (scope: ScopeTarget, run: DagViewRun | undefined) => DagViewNode | undefined
  readonly setPanelVisible: (scope: ScopeTarget, visible: boolean) => void
  readonly setTab: (scope: ScopeTarget, tab: PanelTab) => void
  readonly setFlowMode: (scope: ScopeTarget, mode: FlowDisplayMode) => void
  readonly setWorktreeFilter: (scope: ScopeTarget, filter: WorktreeFilter) => void
  readonly setWorktreeReposCollapsed: (scope: ScopeTarget, dirs: readonly string[], collapsed: boolean) => void
  readonly selectRun: (scope: ScopeTarget, runID: string) => void
  readonly selectNode: (scope: ScopeTarget, runID: string, nodeID: string) => void
  readonly refreshList: (scope: ScopeTarget, opts?: { readonly force?: boolean }) => Promise<void>
  readonly loadOlder: (scope: ScopeTarget) => Promise<void>
  readonly refreshDetail: (scope: ScopeTarget, runID: string) => Promise<void>
  readonly refreshHomeRepo: (scope: ScopeTarget, opts?: { readonly force?: boolean }) => Promise<void>
  readonly openInspector: (
    scope: ScopeTarget,
    runID: string,
    nodeID?: string,
    opts?: { readonly tab?: InspectorTab; readonly narrow?: boolean; readonly focusReturnKey?: string },
  ) => void
  readonly closeInspector: () => void
  readonly setInspectorTab: (tab: InspectorTab, highlightReceiptId?: string) => void
  readonly setInspectorMapOnly: (mapOnly: boolean) => void
  readonly stepInspectorNode: (delta: -1 | 1) => void
  readonly openChildSession: (scope: ScopeTarget, run: DagViewRun, node: DagViewNode) => boolean
  readonly beginGateDecision: (
    scope: ScopeTarget,
    run: DagViewRun,
    node: DagViewNode,
    decision: "approve" | "reject",
  ) => boolean
  readonly cancelGateDecision: () => void
  readonly submitGateDecision: (note?: string) => Promise<{ readonly ok: boolean; readonly stale?: boolean; readonly scopeChanged?: boolean; readonly message?: string }>
  readonly markCopied: () => void
  readonly openWorktreeModal: (scope: ScopeTarget, rowId: string) => void
  readonly closeWorktreeModal: () => void
  readonly handleServerEvent: (event: ParsedIolausEvent) => void
  readonly setConnected: (connected: boolean) => void
  readonly handleRouteChanged: (activeScope: ScopeTarget | undefined) => void
  readonly saveHotState: () => HotPluginState
  readonly loadHotState: (state: HotPluginState) => void
  readonly dispose: () => void
}

export function createIolausController(deps: ControllerDeps): IolausController {
  const scopes = new Map<string, ScopeState>()
  const coalesceTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const pendingEventRunIds = new Map<string, Set<string>>()
  let copyTimer: ReturnType<typeof setTimeout> | undefined
  let hotDefaults: HotPluginState = {}
  let offline = !deps.isServerLive()
  let disposed = false
  const coalesceMs = deps.coalesceMs ?? 120

  const inspector: InspectorState = {
    open: false,
    tab: "result",
    mapOnly: false,
    confirm: null,
    submittingKey: null,
    copied: false,
  }

  const worktreeModal: WorktreeModalState = {
    open: false,
  }

  function emit(): void {
    if (!disposed) deps.onChange()
  }

  function evictOldScopes(): void {
    if (scopes.size <= MAX_CACHED_SCOPES) return
    const activeInspectorKey = inspector.open && inspector.scope ? scopeKey(inspector.scope) : undefined
    for (const [key, state] of scopes) {
      if (scopes.size <= MAX_CACHED_SCOPES) break
      if (state.panelVisible || key === activeInspectorKey) continue
      scopes.delete(key)
    }
  }

  function getScope(scope: ScopeTarget): ScopeState {
    const key = scopeKey(scope)
    let state = scopes.get(key)
    if (!state) {
      state = createEmptyScopeState(scope, hotDefaults)
      scopes.set(key, state)
      evictOldScopes()
    }
    return state
  }

  function cacheDetail(state: ScopeState, run: DagViewRun): void {
    state.detailByRunId.delete(run.runID)
    state.detailByRunId.set(run.runID, run)
    state.detailErrorByRunId.delete(run.runID)
    if (state.detailByRunId.size > MAX_CACHED_DETAILS_PER_SCOPE) {
      for (const oldest of state.detailByRunId.keys()) {
        if (oldest === state.selectedRunId || oldest === inspector.runID) continue
        state.detailByRunId.delete(oldest)
        break
      }
    }
    // Keep prompts and long outputs confined to the bounded detail cache.
    const idx = state.runs.findIndex((item) => item.runID === run.runID)
    if (idx >= 0) {
      const next = state.runs.slice()
      next[idx] = { ...next[idx], status: run.status, generation: run.generation, updatedAt: run.updatedAt,
        nodes: run.nodes.map(({ result, task, timeline, prompt, ...summary }) => summary) }
      state.runs = next
    }
    // Clear any pending confirmation if this node is no longer locally approvable (e.g. native gate form active, generation/attempt changed, or settled).
    if (inspector.confirm && inspector.confirm.runID === run.runID && scopeKey(inspector.confirm.scope) === scopeKey(state.scope)) {
      const node = run.nodes.find((n) => n.id === inspector.confirm?.nodeID)
      if (
        !node ||
        node.status !== "waiting_approval" ||
        node.nativeGatePending === true ||
        run.generation !== inspector.confirm.generation ||
        node.attempt !== inspector.confirm.attempt
      ) {
        inspector.confirm = null
      }
    }
  }

  function getResolvedRun(scope: ScopeTarget, runID?: string): DagViewRun | undefined {
    const state = getScope(scope)
    const targetId = runID ?? state.selectedRunId
    if (targetId) {
      const detailed = state.detailByRunId.get(targetId)
      if (detailed) return detailed
      const listed = state.runs.find((item) => item.runID === targetId)
      if (listed) return listed
      if (runID) return undefined
    }
    const { flows, calls } = splitFlowsAndCalls(state.runs)
    const fallback = state.tab === "calls" ? calls[0] : preferredActiveRun(flows) ?? flows[0]
    if (!fallback) return undefined
    return state.detailByRunId.get(fallback.runID) ?? fallback
  }

  function getSelectedNode(scope: ScopeTarget, run: DagViewRun | undefined): DagViewNode | undefined {
    if (!run || run.nodes.length === 0) return undefined
    const state = getScope(scope)
    const chosenId = state.selectedNodeByRun.get(run.runID)
    if (chosenId) {
      const found = run.nodes.find((n) => n.id === chosenId)
      if (found) return found
    }
    return preferredInitialNode(run)
  }

  async function refreshDetail(scope: ScopeTarget, runID: string): Promise<void> {
    if (disposed || !runID) return
    const state = getScope(scope)
    const rev = (state.detailRevisionByRunId.get(runID) ?? 0) + 1
    state.detailRevisionByRunId.set(runID, rev)
    state.detailLoadingRunId = runID
    state.detailErrorByRunId.delete(runID)
    emit()

    const res = await deps.rpc.detail(scope, runID)
    if (disposed || state.detailRevisionByRunId.get(runID) !== rev || scopes.get(scopeKey(scope)) !== state) return
    if (state.detailLoadingRunId === runID) state.detailLoadingRunId = undefined

    if (!res.ok) {
      state.detailErrorByRunId.set(runID, res.message)
      if (inspector.confirm?.runID === runID) inspector.confirm = null
      if (res.status === 0) {
        offline = true
        state.stale = true
      }
      emit()
      return
    }

    offline = false
    state.total = res.data.total
    if (res.data.homeRepo) state.homeRepo = res.data.homeRepo
    const detailedRun = res.data.runs.find((item) => item.runID === runID)
    if (detailedRun) {
      cacheDetail(state, detailedRun)
    } else {
      state.detailByRunId.delete(runID)
      if (inspector.confirm?.runID === runID) inspector.confirm = null
      state.detailErrorByRunId.set(runID, "Run not found")
    }
    emit()
  }

  async function refreshList(scope: ScopeTarget, opts?: { readonly force?: boolean }): Promise<void> {
    if (disposed) return
    const state = getScope(scope)
    if (state.loadingOlder && !opts?.force) return
    state.loadingOlder = false
    const rev = ++state.listRevision
    const pagesToReload = Math.max(1, state.pageCount || 1)
    if (state.status === "idle") {
      state.status = "loading"
      emit()
    }

    const firstRes = await deps.rpc.list(scope)
    if (disposed || state.listRevision !== rev) return
    if (!firstRes.ok) {
      if (firstRes.status === 0) {
        offline = true
        state.stale = true
      }
      state.error = firstRes.message
      if (state.status !== "ready") state.status = "error"
      emit()
      return
    }

    offline = false
    let runs = [...firstRes.data.runs]
    let cursor = firstRes.data.nextCursor
    let loadedPages = 1
    let total = firstRes.data.total
    let homeRepo = firstRes.data.homeRepo

    while (cursor && loadedPages < pagesToReload && !disposed && state.listRevision === rev) {
      const nextRes = await deps.rpc.list(scope, cursor)
      if (disposed || state.listRevision !== rev) return
      if (!nextRes.ok) break
      runs = mergeRunPages(runs, nextRes.data.runs)
      cursor = nextRes.data.nextCursor
      total = nextRes.data.total
      if (nextRes.data.homeRepo) homeRepo = nextRes.data.homeRepo
      loadedPages += 1
    }

    if (disposed || state.listRevision !== rev) return
    state.status = "ready"
    state.runs = runs
    state.total = total
    state.homeRepo = homeRepo
    state.nextCursor = cursor
    state.pageCount = loadedPages
    state.error = undefined
    state.stale = false

    // If Worktrees tab was active but this scope is not a Home Repo, fall back cleanly to Flows.
    if (state.tab === "worktrees" && (homeRepo?.references ?? 0) === 0) {
      state.tab = "flows"
    }

    // Keep selected run if still valid; otherwise select preferred active Flow.
    const { flows, calls } = splitFlowsAndCalls(runs)
    const currentPool = state.tab === "calls" ? calls : flows
    if (!state.selectedRunId || !runs.some((r) => r.runID === state.selectedRunId)) {
      const preferred = state.tab === "calls" ? calls[0] : preferredActiveRun(flows) ?? currentPool[0]
      state.selectedRunId = preferred?.runID
    }

    emit()

    // Ensure the active displayed run has full detail loaded (task/result/receipt/timeline/hostPrompts).
    const activeRunID =
      inspector.open && inspector.scope && scopeKey(inspector.scope) === scopeKey(scope) && inspector.runID
        ? inspector.runID
        : state.selectedRunId
    if (activeRunID) {
      const cached = state.detailByRunId.get(activeRunID)
      const listed = runs.find((r) => r.runID === activeRunID)
      if (!cached || !listed || cached.updatedAt !== listed.updatedAt || cached.generation !== listed.generation || opts?.force || state.detailErrorByRunId.has(activeRunID)) {
        void refreshDetail(scope, activeRunID)
      }
    }
  }

  async function loadOlder(scope: ScopeTarget): Promise<void> {
    if (disposed) return
    const state = getScope(scope)
    const cursor = state.nextCursor
    if (!cursor || state.loadingOlder) return
    const rev = ++state.listRevision
    state.loadingOlder = true
    state.error = undefined
    emit()

    const res = await deps.rpc.list(scope, cursor)
    if (disposed || state.listRevision !== rev) return
    state.loadingOlder = false
    if (!res.ok) {
      state.error = res.message
      if (res.status === 0) {
        offline = true
        state.stale = true
      }
      emit()
      return
    }
    offline = false
    state.runs = mergeRunPages(state.runs, res.data.runs)
    state.total = res.data.total
    state.nextCursor = res.data.nextCursor
    state.pageCount += 1
    if (res.data.homeRepo) state.homeRepo = res.data.homeRepo
    emit()
  }

  async function refreshHomeRepo(scope: ScopeTarget, opts?: { readonly force?: boolean }): Promise<void> {
    if (disposed) return
    const state = getScope(scope)
    const rev = ++state.homeRepoRevision
    const hadView = Boolean(state.homeRepoView)

    if (!hadView) {
      state.homeRepoStatus = "loading"
      state.homeRepoRefreshing = false
      state.homeRepoError = undefined
      emit()

      // Fast preview first when cold-opening Worktrees tab.
      const previewRes = await deps.rpc.homeRepo(scope, { preview: true })
      if (disposed || state.homeRepoRevision !== rev) return
      if (previewRes.ok && previewRes.data.repositories.some((repo) => repo.worktrees.length > 0)) {
        state.homeRepoStatus = "ready"
        state.homeRepoView = previewRes.data
        state.homeRepoPreview = true
        state.homeRepoRefreshing = true
        emit()
      }
    } else {
      state.homeRepoRefreshing = true
      state.homeRepoError = undefined
      emit()
    }

    const fullRes = await deps.rpc.homeRepo(scope, {
      includeDirty: true,
      ...(opts?.force ? {} : !hadView ? { cachedRegistry: true } : {}),
    })
    if (disposed || state.homeRepoRevision !== rev) return
    state.homeRepoRefreshing = false
    if (!fullRes.ok) {
      if (fullRes.status === 0) {
        offline = true
        state.stale = true
      }
      state.homeRepoError = fullRes.message
      if (!state.homeRepoView) state.homeRepoStatus = "error"
      emit()
      return
    }

    offline = false
    state.homeRepoStatus = "ready"
    state.homeRepoView = fullRes.data
    state.homeRepoPreview = false
    state.homeRepoError = undefined
    emit()
  }

  function setPanelVisible(scope: ScopeTarget, visible: boolean): void {
    const state = getScope(scope)
    const changed = state.panelVisible !== visible
    state.panelVisible = visible
    if (visible && (state.status === "idle" || state.stale)) {
      void refreshList(scope)
    } else if (changed) {
      emit()
    }
  }

  function setTab(scope: ScopeTarget, tab: PanelTab): void {
    const state = getScope(scope)
    if (tab === "worktrees" && (state.homeRepo?.references ?? 0) === 0) return
    if (state.tab === tab) return
    state.tab = tab
    if (tab === "worktrees" && (state.homeRepoStatus === "idle" || state.stale)) {
      void refreshHomeRepo(scope)
    } else if (tab === "flows" || tab === "calls") {
      const { flows, calls } = splitFlowsAndCalls(state.runs)
      const pool = tab === "calls" ? calls : flows
      if (!state.selectedRunId || !pool.some((r) => r.runID === state.selectedRunId)) {
        const next = tab === "calls" ? calls[0] : preferredActiveRun(flows) ?? flows[0]
        if (next) {
          state.selectedRunId = next.runID
          if (!state.detailByRunId.has(next.runID)) void refreshDetail(scope, next.runID)
        }
      }
    }
    emit()
  }

  function setFlowMode(scope: ScopeTarget, mode: FlowDisplayMode): void {
    const state = getScope(scope)
    if (state.flowMode === mode) return
    state.flowMode = mode
    emit()
  }

  function setWorktreeFilter(scope: ScopeTarget, filter: WorktreeFilter): void {
    const state = getScope(scope)
    if (state.worktreeFilter === filter) return
    state.worktreeFilter = filter
    emit()
  }

  function selectRun(scope: ScopeTarget, runID: string): void {
    const state = getScope(scope)
    state.selectedRunId = runID
    const cached = state.detailByRunId.get(runID)
    const listed = state.runs.find((item) => item.runID === runID)
    if (!cached || !listed || cached.updatedAt !== listed.updatedAt || cached.generation !== listed.generation) {
      void refreshDetail(scope, runID)
    }
    emit()
  }

  function selectNode(scope: ScopeTarget, runID: string, nodeID: string): void {
    const state = getScope(scope)
    state.selectedRunId = runID
    state.selectedNodeByRun.set(runID, nodeID)
    if (inspector.open && inspector.scope && scopeKey(inspector.scope) === scopeKey(scope) && inspector.runID === runID) {
      if (inspector.nodeID !== nodeID) {
        inspector.nodeID = nodeID
        inspector.tab = "result"
        inspector.highlightReceiptId = undefined
        inspector.confirm = null
        inspector.actionError = undefined
        inspector.sessionError = undefined
      }
      inspector.mapOnly = false
    }
    emit()
  }

  function openInspector(
    scope: ScopeTarget,
    runID: string,
    nodeID?: string,
    opts?: { readonly tab?: InspectorTab; readonly narrow?: boolean; readonly focusReturnKey?: string },
  ): void {
    const state = getScope(scope)
    state.selectedRunId = runID
    const run = getResolvedRun(scope, runID)
    const pickedNode =
      (nodeID && run?.nodes.find((n) => n.id === nodeID)?.id) ??
      (run ? getSelectedNode(scope, run)?.id : nodeID)
    if (pickedNode) state.selectedNodeByRun.set(runID, pickedNode)

    inspector.open = true
    inspector.scope = scope
    inspector.runID = runID
    inspector.nodeID = pickedNode
    inspector.tab = opts?.tab ?? "result"
    inspector.mapOnly = false
    inspector.highlightReceiptId = undefined
    inspector.confirm = null
    inspector.actionError = undefined
    inspector.sessionError = undefined
    inspector.copied = false
    inspector.focusReturnKey = opts?.focusReturnKey

    if (!state.detailByRunId.has(runID) || state.stale) {
      void refreshDetail(scope, runID)
    }
    emit()
    deps.openDialog?.("inspector")
  }

  function closeInspector(): void {
    if (!inspector.open) return
    inspector.open = false
    inspector.confirm = null
    inspector.actionError = undefined
    inspector.sessionError = undefined
    inspector.copied = false
    emit()
    deps.closeDialog?.()
  }

  function setInspectorTab(tab: InspectorTab, highlightReceiptId?: string): void {
    inspector.tab = tab
    inspector.highlightReceiptId = highlightReceiptId
    inspector.sessionError = undefined
    emit()
  }

  function setInspectorMapOnly(mapOnly: boolean): void {
    if (inspector.mapOnly === mapOnly) return
    inspector.mapOnly = mapOnly
    emit()
  }

  function stepInspectorNode(delta: -1 | 1): void {
    if (!inspector.open || !inspector.scope || !inspector.runID) return
    const run = getResolvedRun(inspector.scope, inspector.runID)
    if (!run || run.nodes.length === 0) return
    const ordered = dialogNodes(run)
    const currentIndex = ordered.findIndex((n) => n.id === inspector.nodeID)
    const startIndex = currentIndex >= 0 ? currentIndex : 0
    const nextIndex = Math.max(0, Math.min(ordered.length - 1, startIndex + delta))
    const nextNode = ordered[nextIndex]
    if (!nextNode || nextNode.id === inspector.nodeID) return
    const state = getScope(inspector.scope)
    state.selectedNodeByRun.set(run.runID, nextNode.id)
    inspector.nodeID = nextNode.id
    inspector.tab = "result"
    inspector.highlightReceiptId = undefined
    inspector.confirm = null
    inspector.actionError = undefined
    inspector.sessionError = undefined
    emit()
  }

  function openChildSession(scope: ScopeTarget, run: DagViewRun, node: DagViewNode): boolean {
    if (!node.sessionID) {
      inspector.sessionError = node.kind === "gate"
        ? "gate"
        : node.kind === "judge"
          ? "judge"
          : "missing"
      emit()
      return false
    }
    const opened = deps.openSessionTab?.(scope, node.sessionID, node.directory ?? run.directory) ?? false
    if (!opened) {
      inspector.sessionError = `failed:${node.sessionID}`
      emit()
      return false
    }
    inspector.sessionError = undefined
    emit()
    return true
  }

  function beginGateDecision(
    scope: ScopeTarget,
    run: DagViewRun,
    node: DagViewNode,
    decision: "approve" | "reject",
  ): boolean {
    const state = getScope(scope)
    if (
      offline ||
      state.stale ||
      run.observed ||
      state.detailErrorByRunId.has(run.runID) ||
      !state.detailByRunId.has(run.runID) ||
      node.status !== "waiting_approval" ||
      node.nativeGatePending === true
    ) {
      return false
    }
    if (deps.isScopeActive && !deps.isScopeActive(scope)) {
      return false
    }
    if (inspector.submittingKey) return false
    inspector.confirm = {
      scope,
      runID: run.runID,
      runName: run.name,
      generation: run.generation,
      nodeID: node.id,
      nodeTitle: node.title?.trim() || node.id,
      attempt: node.attempt,
      decision,
    }
    inspector.actionError = undefined
    emit()
    return true
  }

  function cancelGateDecision(): void {
    if (!inspector.confirm) return
    inspector.confirm = null
    inspector.actionError = undefined
    emit()
  }

  async function submitGateDecision(
    note?: string,
  ): Promise<{ readonly ok: boolean; readonly stale?: boolean; readonly scopeChanged?: boolean; readonly message?: string }> {
    const target = inspector.confirm
    if (!target || disposed) return { ok: false, message: "No pending confirmation" }
    const state = getScope(target.scope)
    if (offline || !deps.isServerLive() || state.stale) {
      inspector.confirm = null
      inspector.actionError = "Offline or stale state"
      emit()
      return { ok: false, stale: true, message: "Offline or stale state" }
    }
    if (deps.isScopeActive && !deps.isScopeActive(target.scope)) {
      inspector.confirm = null
      inspector.actionError = undefined
      emit()
      return { ok: false, scopeChanged: true, message: "Active session or server changed" }
    }
    // Re-check latest cached node state for nativeGatePending before firing RPC.
    const latestRun = getResolvedRun(target.scope, target.runID)
    const latestNode = latestRun?.nodes.find((n) => n.id === target.nodeID)
    if (!latestRun || !latestNode || latestRun.observed || latestRun.generation !== target.generation ||
        latestNode.attempt !== target.attempt || latestNode.status !== "waiting_approval" ||
        latestNode.nativeGatePending || state.detailErrorByRunId.has(target.runID) || !state.detailByRunId.has(target.runID)) {
      inspector.confirm = null
      emit()
      return { ok: false, stale: true, message: "Gate is stale or handled by the native form" }
    }
    const dedupKey = `${scopeKey(target.scope)}:${target.runID}:${target.generation}:${target.nodeID}:${target.attempt}:${target.decision}`
    if (inspector.submittingKey) {
      return { ok: false, message: "Submission already in flight" }
    }

    inspector.submittingKey = dedupKey
    inspector.actionError = undefined
    emit()

    const res = await deps.rpc.decideGate(target.scope, {
      runID: target.runID,
      generation: target.generation,
      nodeID: target.nodeID,
      attempt: target.attempt,
      action: target.decision,
      note,
    })

    if (disposed) return { ok: false }
    inspector.submittingKey = null
    if (deps.isScopeActive && !deps.isScopeActive(target.scope)) {
      state.stale = true
      emit()
      return { ok: false, scopeChanged: true }
    }
    inspector.confirm = null

    if (!res.ok) {
      inspector.actionError = res.message
      if (res.status === 0) {
        offline = true
        state.stale = true
      }
      emit()
      // Always refresh from server on rejection/stale/conflict instead of retrying!
      if (res.status !== 0) {
        void refreshList(target.scope, { force: true })
        void refreshDetail(target.scope, target.runID)
      }
      return { ok: false, stale: res.stale, message: res.message }
    }

    offline = false
    state.stale = false
    state.total = res.data.total
    if (res.data.homeRepo) state.homeRepo = res.data.homeRepo
    const updatedRun = res.data.runs.find((item) => item.runID === target.runID)
    if (updatedRun) {
      cacheDetail(state, updatedRun)
    }
    emit()
    // Reconcile both list and detail to ensure exact server truth (with higher detail limits + timeline).
    void refreshList(target.scope, { force: true })
    void refreshDetail(target.scope, target.runID)
    return { ok: true }
  }

  function markCopied(): void {
    inspector.copied = true
    emit()
    if (copyTimer !== undefined) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copyTimer = undefined
      if (disposed) return
      inspector.copied = false
      emit()
    }, 1600)
  }

  function openWorktreeModal(scope: ScopeTarget, rowId: string): void {
    worktreeModal.open = true
    worktreeModal.scope = scope
    worktreeModal.rowId = rowId
    emit()
    deps.openDialog?.("worktree-detail")
  }

  function closeWorktreeModal(): void {
    if (!worktreeModal.open) return
    worktreeModal.open = false
    worktreeModal.rowId = undefined
    emit()
    deps.closeDialog?.()
  }

  function scheduleCoalescedRefresh(state: ScopeState, runID?: string, refreshWorktrees = false): void {
    if (disposed) return
    const key = scopeKey(state.scope)
    if (runID) {
      let set = pendingEventRunIds.get(key)
      if (!set) {
        set = new Set<string>()
        pendingEventRunIds.set(key, set)
      }
      set.add(runID)
    }
    if (coalesceTimers.has(key)) return
    const timer = setTimeout(() => {
      coalesceTimers.delete(key)
      const affectedRuns = pendingEventRunIds.get(key)
      pendingEventRunIds.delete(key)
      if (disposed) return
      const inspectorMatches = inspector.open && inspector.scope && scopeKey(inspector.scope) === key
      if (!state.panelVisible && !inspectorMatches) {
        state.stale = true
        return
      }
      if (refreshWorktrees && state.tab === "worktrees") {
        void refreshHomeRepo(state.scope)
      }
      void refreshList(state.scope)
      if (affectedRuns) {
        for (const id of affectedRuns) {
          if (id === state.selectedRunId || (inspectorMatches && id === inspector.runID)) {
            void refreshDetail(state.scope, id)
          }
        }
      }
    }, coalesceMs)
    coalesceTimers.set(key, timer)
  }

  function handleServerEvent(event: ParsedIolausEvent): void {
    if (disposed) return
    for (const state of scopes.values()) {
      if ((state.scope.server || "local") !== event.server) continue
      if (event.kind === "homeRepoChanged") {
        const matchesHome =
          !event.homeRoot ||
          state.scope.directory === event.homeRoot ||
          state.homeRepoView?.homeRoot === event.homeRoot
        if (matchesHome) {
          scheduleCoalescedRefresh(state, undefined, true)
        }
        continue
      }
      if (event.sessionID && event.sessionID !== state.scope.sessionId) continue
      if (event.directory && event.directory !== state.scope.directory) continue
      // A native form can be dismissed without a DAG write, so updatedAt is
      // unchanged and a list refresh on its own would leave the gate locked.
      scheduleCoalescedRefresh(state, event.runID ?? (event.kind === "hostPromptChanged" ? state.selectedRunId : undefined), false)
    }
  }

  function setConnected(connected: boolean): void {
    if (disposed) return
    const wasOffline = offline
    offline = !connected
    if (!connected) {
      for (const state of scopes.values()) {
        state.stale = true
        state.listRevision++
        state.homeRepoRevision++
        state.loadingOlder = false
        state.detailLoadingRunId = undefined
        for (const [id, revision] of state.detailRevisionByRunId) state.detailRevisionByRunId.set(id, revision + 1)
      }
      inspector.confirm = null
      emit()
      return
    }
    emit()
    if (wasOffline) {
      for (const state of scopes.values()) {
        const inspectorMatches =
          inspector.open && inspector.scope && scopeKey(inspector.scope) === scopeKey(state.scope)
        if (state.panelVisible || inspectorMatches) {
          void refreshList(state.scope, { force: true })
          if (state.tab === "worktrees" && (state.homeRepo?.references ?? 0) > 0) {
            void refreshHomeRepo(state.scope, { force: true })
          }
        } else {
          state.stale = true
        }
      }
    }
  }

  function handleRouteChanged(activeScope: ScopeTarget | undefined): void {
    if (disposed) return
    const key = activeScope && scopeKey(activeScope)
    if (inspector.open && inspector.scope && scopeKey(inspector.scope) !== key) closeInspector()
    if (worktreeModal.open && worktreeModal.scope && scopeKey(worktreeModal.scope) !== key) closeWorktreeModal()
    for (const [id, state] of scopes) if (id !== key) state.panelVisible = false
    if (inspector.confirm) {
      const stillMatches = Boolean(activeScope && scopeKey(activeScope) === scopeKey(inspector.confirm.scope))
      if (!stillMatches) {
        inspector.confirm = null
        inspector.actionError = undefined
        emit()
      }
    }
  }

  function saveHotState(): HotPluginState {
    const selectedRunByScope: Record<string, string> = {}
    const selectedNodeByRun: Record<string, string> = {}
    let tab: PanelTab = "flows"
    let flowMode: FlowDisplayMode = "graph"
    let worktreeFilter: WorktreeFilter = "all"
    for (const [key, state] of scopes) {
      if (state.selectedRunId) selectedRunByScope[key] = state.selectedRunId
      for (const [runID, nodeID] of state.selectedNodeByRun) {
        selectedNodeByRun[runID] = nodeID
      }
      if (state.panelVisible) {
        tab = state.tab
        flowMode = state.flowMode
        worktreeFilter = state.worktreeFilter
      }
    }
    return { tab, flowMode, worktreeFilter, selectedRunByScope, selectedNodeByRun }
  }

  function loadHotState(state: HotPluginState): void {
    if (!state || typeof state !== "object") return
    hotDefaults = {
      tab: state.tab,
      flowMode: state.flowMode,
      worktreeFilter: state.worktreeFilter,
      selectedRunByScope: state.selectedRunByScope ? { ...state.selectedRunByScope } : undefined,
      selectedNodeByRun: state.selectedNodeByRun ? { ...state.selectedNodeByRun } : undefined,
    }
  }

  function dispose(): void {
    disposed = true
    for (const timer of coalesceTimers.values()) {
      clearTimeout(timer)
    }
    coalesceTimers.clear()
    pendingEventRunIds.clear()
    if (copyTimer !== undefined) {
      clearTimeout(copyTimer)
      copyTimer = undefined
    }
    for (const state of scopes.values()) {
      state.listRevision += 1
      state.homeRepoRevision += 1
      state.detailRevisionByRunId.clear()
    }
  }

  return {
    isOffline: () => offline,
    getScope,
    getInspector: () => inspector,
    getWorktreeModal: () => worktreeModal,
    getResolvedRun,
    getSelectedNode,
    setPanelVisible,
    setTab,
    setFlowMode,
    setWorktreeFilter,
    setWorktreeReposCollapsed(scope, dirs, collapsed) {
      const repos = getScope(scope).collapsedWorktreeRepos
      for (const dir of dirs) {
        if (collapsed) repos.add(dir)
        else repos.delete(dir)
      }
      emit()
    },
    selectRun,
    selectNode,
    refreshList,
    loadOlder,
    refreshDetail,
    refreshHomeRepo,
    openInspector,
    closeInspector,
    setInspectorTab,
    setInspectorMapOnly,
    stepInspectorNode,
    openChildSession,
    beginGateDecision,
    cancelGateDecision,
    submitGateDecision,
    markCopied,
    openWorktreeModal,
    closeWorktreeModal,
    handleServerEvent,
    setConnected,
    handleRouteChanged,
    saveHotState,
    loadHotState,
    dispose,
  }
}
