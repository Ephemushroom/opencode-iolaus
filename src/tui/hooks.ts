import type { Context } from "@opencode/plugin/tui/context"
import type { Renderable } from "@opentui/core"
import { onResize } from "@opentui/solid"
import { createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js"
import { IOLAUS_DAG_RPC, type HostPromptChanged } from "../dag/rpc"
import type { ProjectRequest } from "../projects/schema"
import { trace } from "../shared/trace"
import {
  createDagListQuery, createDagQuery, createHomeRepoQuery, createProjectsQuery, createTeamQuery, dagTarget,
  emptyDagList, matchesDagEvent, matchesProjectEvent,
  type DagListState, type DagState, type DagTarget, type HomeRepoState, type ProjectsState, type TeamState,
} from "./data"
import { dialogWidth } from "./layout"
import type { DagViewRun } from "./view"

const RECENT_EVENT_WINDOW_MS = 5_000

export interface DagNotifier {
  readonly onUpdated: (sessionID: string, event: { readonly runID: string; readonly sequence: number; readonly type: string }, now?: number) => void
  readonly onHostPromptChanged: (sessionID: string, event: HostPromptChanged) => void
  readonly reconcile: (sessionID: string, runs: readonly DagViewRun[], now?: number) => void
}

export function createDagNotifier(
  notify: Context["attention"]["notify"],
  onError: (error: unknown) => void = (error) => trace("iolaus.tui.notification.failed", { error: String(error) }),
): DagNotifier {
  const seen = new Set<string>()
  const recentEventAt = new Map<string, number>()

  const emit = (message: string, sound: "question" | "permission") => {
    void notify({
      title: "Iolaus Flow",
      message,
      notification: { when: "always" },
      sound: { name: sound, when: "always" },
    }).catch(onError)
  }

  const remember = (key: string): boolean => {
    if (seen.has(key)) return false
    if (seen.size > 1000) seen.clear()
    seen.add(key)
    return true
  }

  return {
    onUpdated(sessionID, event, now = Date.now()) {
      if (event.type === "node.waiting") {
        if (!remember(`updated:${sessionID}:${event.runID}:${event.sequence}:waiting`)) return
        recentEventAt.set(`${sessionID}:${event.runID}:waiting`, now)
        emit("A gate is waiting for your decision", "question")
        return
      }
      if (event.type === "node.waiting_input") {
        if (!remember(`updated:${sessionID}:${event.runID}:${event.sequence}:waiting_input`)) return
        recentEventAt.set(`${sessionID}:${event.runID}:waiting_input`, now)
        emit("A Flow agent is waiting for your reply", "question")
      }
    },
    onHostPromptChanged(sessionID, event) {
      if (event.change !== "added") return
      if (!remember(`prompt:${sessionID}:${event.kind}:${event.promptSessionID}:${event.id}`)) return
      emit(
        event.kind === "permission" ? "A Flow agent needs permission" : "A Flow agent has a pending form",
        event.kind === "permission" ? "permission" : "question",
      )
    },
    reconcile(sessionID, runs, now = Date.now()) {
      for (const run of runs) {
        const recentGate = now - (recentEventAt.get(`${sessionID}:${run.runID}:waiting`) ?? -Infinity) < RECENT_EVENT_WINDOW_MS
        const recentInput = now - (recentEventAt.get(`${sessionID}:${run.runID}:waiting_input`) ?? -Infinity) < RECENT_EVENT_WINDOW_MS
        for (const node of run.nodes) {
          if (node.question?.phase === "awaiting_answer") {
            const key = `question:${sessionID}:${node.question.id}`
            if (remember(key) && !recentInput) {
              emit("A Flow agent is waiting for your reply", "question")
            }
          }
          if (run.status === "paused" && node.status === "waiting_approval") {
            const key = `gate:${sessionID}:${run.runID}:${run.generation}:${node.id}`
            if (remember(key) && !recentGate) {
              emit("A gate is waiting for your decision", "question")
            }
          }
          for (const prompt of node.hostPrompts ?? []) {
            const key = `prompt:${sessionID}:${prompt.kind}:${prompt.sessionID}:${prompt.id}`
            if (remember(key)) {
              emit(
                prompt.kind === "permission" ? "A Flow agent needs permission" : "A Flow agent has a pending form",
                prompt.kind === "permission" ? "permission" : "question",
              )
            }
          }
        }
      }
    },
  }
}

export function useDagAttention(context: Context) {
  const rpc = context.client.rpc(IOLAUS_DAG_RPC)
  const notifier = createDagNotifier((options) => context.attention.notify(options))
  const activeTarget = (): DagTarget | undefined => {
    const route = context.ui.router.current()
    return route.type === "session" ? dagTarget(context, route.sessionID) : undefined
  }
  onMount(() => {
    const offUpdated = rpc.events.on("updated", (event) => {
      const target = activeTarget()
      if (!target || !matchesDagEvent(target, event)) return
      notifier.onUpdated(target.sessionID, event.data)
    })
    const offPrompt = rpc.events.on("hostPromptChanged", (event) => {
      const target = activeTarget()
      if (!target || !matchesDagEvent(target, event)) return
      notifier.onHostPromptChanged(target.sessionID, event.data)
    })
    onCleanup(() => {
      offUpdated()
      offPrompt()
    })
  })
}

export function useDagData(props: { readonly sessionID: string; readonly context: Context; readonly runID?: string }, notify = false) {
  const { context } = props
  const rpc = context.client.rpc(IOLAUS_DAG_RPC)
  const target = createMemo(() => dagTarget(context, props.sessionID, props.runID))
  const [state, setState] = createSignal<DagState>({ status: "loading", runs: [], total: 0 })
  const notifier = notify ? createDagNotifier((options) => context.attention.notify(options)) : undefined
  const query = createDagQuery(
    (input, options) => rpc.snapshot(input, options),
    (next) => {
      setState(next)
      if (notifier && next.status === "ready") notifier.reconcile(target().sessionID, next.runs)
    },
  )
  const refresh = () => query.refresh(target())
  createEffect(on(target, () => { void refresh() }))
  onCleanup(() => query.dispose())
  onMount(() => {
    // Events only reach this TUI from its own server; runs written by other processes sharing the store, or events
    // dropped before the RPC existed, are picked up by polling. Active runs poll fast, idle views slowly.
    let last = 0
    const poll = setInterval(() => {
      const interval = state().runs.some((run) => run.status === "running" || run.status === "paused") ? 3000 : 15000
      if (Date.now() - last < interval) return
      last = Date.now()
      void refresh()
    }, 1000)
    onCleanup(() => clearInterval(poll))
    const offUpdated = rpc.events.on("updated", (event) => {
      const current = target()
      if (!matchesDagEvent(current, event)) return
      last = Date.now()
      notifier?.onUpdated(current.sessionID, event.data)
      void refresh()
    })
    const offPrompt = rpc.events.on("hostPromptChanged", (event) => {
      const current = target()
      if (!matchesDagEvent(current, event)) return
      last = Date.now()
      notifier?.onHostPromptChanged(current.sessionID, event.data)
      void refresh()
    })
    const offHomeRepo = rpc.events.on("homeRepoChanged", (event) => {
      const current = target()
      if (event.location?.directory !== current.directory && event.data.homeRoot !== current.directory) return
      last = Date.now()
      void refresh()
    })
    onCleanup(() => {
      offUpdated()
      offPrompt()
      offHomeRepo()
    })
  })
  return { rpc, target, state, refresh, runs: () => state().runs }
}

export function useDagListData(props: { readonly sessionID: string; readonly context: Context; readonly initialPageCount?: number; readonly selectedRunID: () => string | undefined }) {
  const { context } = props
  const rpc = context.client.rpc(IOLAUS_DAG_RPC)
  const target = createMemo(() => dagTarget(context, props.sessionID))
  const [state, setState] = createSignal<DagListState>(emptyDagList)
  const query = createDagListQuery(
    (input, options) => rpc.list(input, options),
    (next) => setState(next),
    { pageCount: props.initialPageCount, selectedRunID: props.selectedRunID },
  )
  const refresh = () => query.refresh(target())
  createEffect(on(target, () => { void refresh() }))
  onCleanup(() => query.dispose())
  onMount(() => {
    let last = Date.now()
    const poll = setInterval(() => {
      const interval = state().runs.some((run) => run.status === "running" || run.status === "paused") ? 3000 : 15000
      if (Date.now() - last < interval) return
      last = Date.now()
      void refresh()
    }, 1000)
    onCleanup(() => clearInterval(poll))
    const offUpdated = rpc.events.on("updated", (event) => {
      const current = target()
      if (!matchesDagEvent(current, event)) return
      last = Date.now()
      void refresh()
    })
    onCleanup(() => offUpdated())
  })
  return { state, runs: createMemo(() => state().runs), loadOlder: () => query.loadOlder(target()) }
}

export function useHomeRepoData(props: { readonly sessionID: string; readonly context: Context }) {
  const { context } = props
  const rpc = context.client.rpc(IOLAUS_DAG_RPC)
  const target = createMemo(() => dagTarget(context, props.sessionID))
  const [state, setState] = createSignal<HomeRepoState>({ status: "loading", refreshing: false })
  const query = createHomeRepoQuery(
    (input, options) => rpc.homeRepo(input, options),
    (next) => setState(next),
    (input, options) => rpc.homeRepo({ ...input, preview: true }, options),
  )
  const refresh = () => query.refresh(target())
  createEffect(on(target, (next, previous) => {
    if (next.sessionID !== previous?.sessionID || next.directory !== previous.directory) void query.refresh(next)
  }))
  onCleanup(() => query.dispose())
  return { rpc, target, state, refresh, apply: query.apply }
}

// A restored slot can mount before RPC registration. Retry only reads, then catch
// changes made by a different server without resetting open dialog scroll positions.
function refreshSidebar(state: () => TeamState | ProjectsState, refresh: () => Promise<void>, sidebar: boolean) {
  const retry = setTimeout(() => { if (state().status === "error") void refresh() }, 1200)
  onCleanup(() => clearTimeout(retry))
  if (!sidebar) return
  const poll = setInterval(() => { if (state().status !== "loading" && !state().refreshing) void refresh() }, 15000)
  onCleanup(() => clearInterval(poll))
}

export function useTeamData(props: { readonly sessionID: string; readonly context: Context; readonly runID?: string }, sidebar = false) {
  const { context } = props
  const rpc = context.client.rpc(IOLAUS_DAG_RPC)
  const target = createMemo(() => dagTarget(context, props.sessionID, props.runID))
  const [state, setState] = createSignal<TeamState>({ status: "loading", refreshing: false })
  const query = createTeamQuery(
    (input, options) => rpc.team(sidebar ? { ...input, summaryOnly: true } : input, options),
    (next) => setState(next),
  )
  const refresh = () => query.refresh(target())
  createEffect(on(target, (next, previous) => {
    if (next.sessionID !== previous?.sessionID || next.directory !== previous.directory || next.runID !== previous.runID) void query.refresh(next)
  }))
  onCleanup(() => query.dispose())
  onMount(() => {
    refreshSidebar(state, refresh, sidebar)
    const offTeam = rpc.events.on("teamChanged", (event) => {
      const current = target()
      if (!matchesDagEvent(current, event)) return
      void refresh()
    })
    // Only the full dashboard displays per-node changes. Board changes emit teamChanged.
    const offUpdated = sidebar ? undefined : rpc.events.on("updated", (event) => {
      const current = target()
      if (!matchesDagEvent(current, event)) return
      void refresh()
    })
    onCleanup(() => {
      offTeam()
      offUpdated?.()
    })
  })
  return { target, state, refresh }
}

export function useProjectsData(props: { readonly sessionID: string; readonly context: Context }, sidebar = false) {
  const { context } = props
  const rpc = context.client.rpc(IOLAUS_DAG_RPC)
  const target = createMemo(() => dagTarget(context, props.sessionID))
  const [state, setState] = createSignal<ProjectsState>({ status: "loading", listVersion: 0, refreshing: false, detailRefreshing: false })
  const query = createProjectsQuery(
    (input, opts) => rpc.projects(input, opts),
    (next) => {
      trace("iolaus.tui.projects.state", { sessionID: props.sessionID, status: next.status, count: next.view?.items.length, failed: !!next.error })
      setState(next)
    },
  )
  const refresh = () => query.refresh(target())
  const loadDetail = (id: string) => query.loadDetail(target(), id)
  const mutate = (input: Omit<ProjectRequest, "sessionID">) => query.mutate(target(), input)
  createEffect(on(target, (next, previous) => {
    if (next.sessionID !== previous?.sessionID || next.directory !== previous.directory) void query.refresh(next)
  }))
  onCleanup(() => query.dispose())
  onMount(() => {
    refreshSidebar(state, refresh, sidebar)
    const offChanged = rpc.events.on("projectsChanged", (event) => {
      const current = target()
      if (!matchesProjectEvent(current, event, state().view?.remoteHome)) return
      void refresh()
    })
    onCleanup(() => offChanged())
  })
  return { rpc, target, state, refresh, loadDetail, mutate }
}

/**
 * Widens the host dialog box around `panel` past the xlarge preset on wide terminals. The host sets only `width` and
 * `maxWidth` on that box, so a `minWidth` wins while this dialog is shown and is removed again on cleanup.
 */
export function useWideDialog(context: Context, panel: () => Renderable | undefined) {
  const apply = () => {
    const box = panel()?.parent
    if (!box || box.isDestroyed) return
    box.minWidth = dialogWidth(context.renderer.width)
  }
  onResize(apply)
  onMount(() => {
    const box = panel()?.parent
    if (!box || box.isDestroyed) return
    apply()
    onCleanup(() => {
      if (!box.isDestroyed) box.minWidth = null
    })
  })
}

export function useNow(interval = 1000) {
  const [now, setNow] = createSignal(Date.now())
  onMount(() => {
    const tick = setInterval(() => setNow(Date.now()), interval)
    onCleanup(() => clearInterval(tick))
  })
  return now
}
