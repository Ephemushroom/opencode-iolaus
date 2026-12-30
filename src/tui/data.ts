import type { DagListCursor, DagListView, DagView, HomeRepoView, TeamResponse } from "../dag/rpc"
import type { ProjectRequest, ProjectView } from "../projects/schema"
import type { TeamView } from "../team/types"
import { mergeRunPages } from "./view"

export interface DagTarget {
  readonly sessionID: string
  readonly directory: string
  readonly runID?: string
}

export type DagState = {
  readonly status: "loading" | "ready" | "error"
  readonly runs: DagView["runs"]
  readonly total: number
  readonly homeRepo?: DagView["homeRepo"]
  readonly error?: string
}

export type HomeRepoState = {
  readonly status: "loading" | "ready" | "error"
  readonly view?: HomeRepoView
  readonly preview?: boolean
  readonly refreshing: boolean
  readonly error?: string
}

export type TeamState = {
  readonly status: "loading" | "ready" | "error"
  readonly team?: TeamView
  readonly summary?: TeamResponse["summary"]
  readonly refreshing: boolean
  readonly error?: string
}

export type ProjectsState = {
  readonly status: "loading" | "ready" | "error"
  readonly scopeUnavailable?: boolean
  readonly view?: ProjectView
  readonly detailID?: string
  readonly listVersion: number
  readonly refreshing: boolean
  readonly detailRefreshing: boolean
  readonly busy?: ProjectRequest["action"]
  readonly error?: string
}

export type ProjectMutationResult =
  | { readonly ok: true; readonly view: ProjectView }
  | { readonly ok: false; readonly error: string }

export type DagListState = Omit<DagState, "runs"> & Omit<DagListView, "more"> & {
  readonly pageCount: number
  readonly loadingOlder: boolean
}

export const emptyDagList: DagListState = { status: "loading", runs: [], total: 0, pageCount: 0, loadingOlder: false }

type Location = { readonly directory: string }
interface TargetContext {
  readonly location?: Location
  readonly data: {
    readonly session: { get(sessionID: string): { readonly location: Location } | undefined }
    readonly location: { default(): Location }
  }
}

export function dagTarget(context: TargetContext, sessionID: string, runID?: string): DagTarget {
  const directory = context.data.session.get(sessionID)?.location.directory
    ?? context.location?.directory ?? context.data.location.default().directory
  return runID !== undefined ? { sessionID, directory, runID } : { sessionID, directory }
}

export function matchesDagEvent(target: DagTarget, event: {
  readonly data: { readonly sessionID: string }
  readonly location?: { readonly directory?: string }
}): boolean {
  return event.data.sessionID === target.sessionID && event.location?.directory === target.directory
}

export function matchesProjectEvent(target: DagTarget, event: {
  readonly data: { readonly homeRoot: string }
  readonly location?: { readonly directory?: string }
}, remoteHome?: string): boolean {
  return event.location?.directory === target.directory || event.data.homeRoot === (remoteHome ?? target.directory)
}

/** Discard replies from superseded requests, including after a slot is disposed. */
export function createDagQuery(
  snapshot: (input: { sessionID: string; runID?: string }, options: { location: { directory: string } }) => Promise<DagView>,
  publish: (state: DagState) => void,
) {
  let revision = 0
  let previous: DagTarget | undefined
  return {
    async refresh(target: DagTarget): Promise<void> {
      const request = ++revision
      if (previous?.sessionID !== target.sessionID || previous.directory !== target.directory || previous.runID !== target.runID) {
        publish({ status: "loading", runs: [], total: 0 })
      }
      previous = target
      try {
        const input = target.runID !== undefined ? { sessionID: target.sessionID, runID: target.runID } : { sessionID: target.sessionID }
        const view = await snapshot(input, { location: { directory: target.directory } })
        if (request === revision) publish({ status: "ready", runs: view.runs, total: view.total, ...(view.homeRepo ? { homeRepo: view.homeRepo } : {}) })
      } catch (error) {
        if (request === revision) publish({ status: "error", runs: [], total: 0, error: error instanceof Error ? error.message : String(error) })
      }
    },
    dispose() { revision += 1 },
  }
}

/** Discard replies from superseded list requests, including after a dialog is disposed. */
export function createDagListQuery(
  list: (input: { sessionID: string; cursor?: DagListCursor }, options: { location: { directory: string } }) => Promise<DagListView>,
  publish: (state: DagListState) => void,
  restore: { readonly pageCount?: number; readonly selectedRunID?: () => string | undefined } = {},
) {
  let revision = 0
  let previous: DagTarget | undefined
  let state = emptyDagList
  let pageDepth = restore.pageCount ?? 1
  let refreshing = false
  let refreshAfterPage = false
  const matches = (target: DagTarget) => previous?.sessionID === target.sessionID && previous.directory === target.directory
  const update = (next: DagListState) => { state = next; publish(next) }
  const page = (target: DagTarget, cursor?: DagListCursor) => list(
    { sessionID: target.sessionID, ...(cursor ? { cursor } : {}) },
    { location: { directory: target.directory } },
  )
  const ready = (view: DagListView, runs: DagListView["runs"], pageCount: number): DagListState => ({
    status: "ready", runs, total: view.total, ...(view.homeRepo ? { homeRepo: view.homeRepo } : {}), ...(view.nextCursor ? { nextCursor: view.nextCursor } : {}), pageCount, loadingOlder: false,
  })
  const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error)

  async function refresh(target: DagTarget): Promise<void> {
    if (matches(target) && state.loadingOlder) {
      refreshAfterPage = true
      return
    }
    if (!matches(target)) {
      if (previous) pageDepth = 1
      previous = target
      refreshAfterPage = false
      update(emptyDagList)
    }
    const request = ++revision
    const pages = state.pageCount || pageDepth
    refreshing = true
    try {
      let view = await page(target)
      let runs = view.runs
      let loaded = 1
      const needsSelection = () => {
        const selected = restore.selectedRunID?.()
        return selected !== undefined && !runs.some((run) => run.runID === selected)
      }
      while (request === revision && view.nextCursor && (loaded < pages || needsSelection())) {
        view = await page(target, view.nextCursor)
        runs = mergeRunPages(runs, view.runs)
        loaded += 1
      }
      if (request === revision) update(ready(view, runs, loaded))
    } catch (error) {
      if (request === revision) update({ ...state, status: state.status === "ready" ? "ready" : "error", error: errorMessage(error) })
    } finally {
      if (request === revision) refreshing = false
    }
  }

  return {
    refresh,
    async loadOlder(target: DagTarget): Promise<DagListState | undefined> {
      const cursor = state.nextCursor
      if (!matches(target) || !cursor || state.loadingOlder) return
      const request = ++revision
      refreshAfterPage ||= refreshing
      refreshing = false
      update({ ...state, loadingOlder: true, error: undefined })
      try {
        const view = await page(target, cursor)
        if (request !== revision) return
        const next = ready(view, mergeRunPages(state.runs, view.runs), state.pageCount + 1)
        update(next)
        return next
      } catch (error) {
        if (request === revision) update({ ...state, loadingOlder: false, error: errorMessage(error) })
      } finally {
        if (request === revision && refreshAfterPage) {
          refreshAfterPage = false
          void refresh(target)
        }
      }
    },
    dispose() { revision += 1 },
  }
}

/** Discard replies from superseded on-demand Home Repo requests, keeping last loaded state while refreshing. */
export function createHomeRepoQuery(
  load: (input: { sessionID: string; includeDirty?: boolean; cachedRegistry?: boolean }, options: { location: { directory: string } }) => Promise<HomeRepoView>,
  publish: (state: HomeRepoState) => void,
  preview?: (input: { sessionID: string }, options: { location: { directory: string } }) => Promise<HomeRepoView>,
) {
  let revision = 0
  let disposed = false
  let previous: DagTarget | undefined
  let state: HomeRepoState = { status: "loading", refreshing: false }
  const update = (next: HomeRepoState) => { state = next; publish(next) }
  return {
    async refresh(target: DagTarget): Promise<void> {
      if (disposed) return
      const request = ++revision
      const sameTarget = previous?.sessionID === target.sessionID && previous.directory === target.directory
      previous = target
      const input = { sessionID: target.sessionID }
      const options = { location: { directory: target.directory } }
      if (!sameTarget || state.status !== "ready" || !state.view) {
        update({ status: "loading", refreshing: false })
        if (preview && !sameTarget) {
          let view: HomeRepoView | undefined
          try { view = await preview(input, options) } catch { /* The full request remains authoritative. */ }
          if (request !== revision) return
          if (view?.repositories.some(repo => repo.worktrees.length)) update({ status: "ready", view, preview: true, refreshing: true })
        }
      } else {
        update({ ...state, refreshing: true, error: undefined })
      }
      try {
        if (request !== revision) return
        const view = await load(preview && !sameTarget ? { ...input, cachedRegistry: true } : input, options)
        if (request === revision) update({ status: "ready", view, refreshing: false })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (request !== revision) return
        if (state.view) update({ ...state, refreshing: false, error: message })
        else update({ status: "error", refreshing: false, error: message })
      }
    },
    apply(view: HomeRepoView) {
      if (disposed || state.view?.homeRoot !== view.homeRoot) return
      revision += 1
      update({ status: "ready", view, refreshing: false })
    },
    dispose() { disposed = true; revision += 1 },
  }
}

/** Discard replies from superseded team dashboard requests, retaining loaded state on refresh errors. */
export function createTeamQuery(
  load: (input: { sessionID: string; runID?: string }, options: { location: { directory: string } }) => Promise<TeamResponse>,
  publish: (state: TeamState) => void,
) {
  let revision = 0
  let disposed = false
  let previous: DagTarget | undefined
  let state: TeamState = { status: "loading", refreshing: false }
  const update = (next: TeamState) => { state = next; publish(next) }
  return {
    async refresh(target: DagTarget): Promise<void> {
      if (disposed) return
      const request = ++revision
      const sameTarget = previous?.sessionID === target.sessionID && previous.directory === target.directory && previous.runID === target.runID
      previous = target
      if (!sameTarget || state.status !== "ready") {
        update({ status: "loading", refreshing: false })
      } else {
        update({ ...state, refreshing: true, error: undefined })
      }
      try {
        const { directory, ...input } = target
        const response = await load(input, { location: { directory } })
        if (request !== revision || disposed) return
        update({ ...response, status: "ready", refreshing: false })
      } catch (error) {
        if (request !== revision || disposed) return
        const message = error instanceof Error ? error.message : String(error)
        if (sameTarget && state.status === "ready") update({ ...state, refreshing: false, error: message })
        else update({ status: "error", refreshing: false, error: message })
      }
    },
    dispose() { disposed = true; revision += 1 },
  }
}

/** Discard replies from superseded workspace project requests, retaining loaded state on errors. */
export function createProjectsQuery(
  load: (input: ProjectRequest, options: { location: { directory: string } }) => Promise<ProjectView>,
  publish: (state: ProjectsState) => void,
) {
  let revision = 0
  let detailRevision = 0
  let mutationEpoch = 0
  let disposed = false
  let previous: DagTarget | undefined
  let state: ProjectsState = { status: "loading", listVersion: 0, refreshing: false, detailRefreshing: false }
  const same = (target: DagTarget) => previous?.sessionID === target.sessionID && previous.directory === target.directory
  const update = (next: ProjectsState) => { state = next; publish(next) }
  // Unlike a transport retry, a revoked or changed Home invalidates even
  // previously loaded rows. Keep the entry reachable but drop stale actions.
  const unavailable = (error: string) => {
    detailRevision += 1
    revision += 1
    update({ status: "error", scopeUnavailable: true, error, listVersion: state.listVersion, refreshing: false, detailRefreshing: false })
  }
  const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error)

  return {
    async refresh(target: DagTarget): Promise<void> {
      if (disposed) return
      const sameTarget = same(target)
      if (sameTarget && state.busy) return
      const request = ++revision
      previous = target
      if (!sameTarget) {
        detailRevision += 1
        mutationEpoch += 1
        update({ status: "loading", listVersion: 0, refreshing: false, detailRefreshing: false })
      } else if (state.status === "ready" && state.view) {
        update({ ...state, refreshing: true, error: undefined })
      } else {
        update({ ...state, status: "loading", refreshing: false, error: undefined })
      }
      const epoch = mutationEpoch
      try {
        const view = await load({ sessionID: target.sessionID, action: "list" }, { location: { directory: target.directory } })
        if (disposed || request !== revision || epoch !== mutationEpoch) return
        if (view.error) {
          if (view.scopeUnavailable) return unavailable(view.error)
          if (sameTarget && state.view) update({ ...state, refreshing: false, error: view.error })
          else update({ status: "error", listVersion: state.listVersion, refreshing: false, detailRefreshing: false, error: view.error })
          return
        }
        detailRevision += 1
        update({
          status: "ready",
          view,
          detailID: undefined,
          listVersion: state.listVersion + 1,
          refreshing: false,
          detailRefreshing: false,
        })
      } catch (error) {
        if (disposed || request !== revision || epoch !== mutationEpoch) return
        const message = errorMessage(error)
        if (sameTarget && state.view) update({ ...state, refreshing: false, error: message })
        else update({ status: "error", listVersion: state.listVersion, refreshing: false, detailRefreshing: false, error: message })
      }
    },
    async loadDetail(target: DagTarget, id: string): Promise<void> {
      if (disposed || !same(target) || state.busy || !state.view) return
      const request = ++detailRevision
      const epoch = mutationEpoch
      update({ ...state, detailRefreshing: true, error: undefined })
      try {
        const expectedHome = state.view.remoteHome ?? target.directory
        const view = await load({ sessionID: target.sessionID, action: "status", id, expectedHome }, { location: { directory: target.directory } })
        if (disposed || request !== detailRevision || epoch !== mutationEpoch || !same(target)) return
        if (view.error) {
          if (view.scopeUnavailable) return unavailable(view.error)
          update({ ...state, detailRefreshing: false, error: view.error })
          return
        }
        update({ ...state, status: "ready", view, detailID: id, detailRefreshing: false, error: undefined })
      } catch (error) {
        if (disposed || request !== detailRevision || epoch !== mutationEpoch || !same(target)) return
        update({ ...state, detailRefreshing: false, error: errorMessage(error) })
      }
    },
    async mutate(target: DagTarget, input: Omit<ProjectRequest, "sessionID">): Promise<ProjectMutationResult> {
      if (disposed || state.busy || !same(target)) return { ok: false, error: "Project view changed or busy" }
      const sameTarget = same(target)
      previous = target
      const request = ++revision
      detailRevision += 1
      mutationEpoch += 1
      const priorView = sameTarget ? state.view : undefined
      update({
        status: priorView ? "ready" : "loading",
        view: priorView,
        detailID: sameTarget ? state.detailID : undefined,
        listVersion: sameTarget ? state.listVersion : 0,
        refreshing: false,
        detailRefreshing: false,
        busy: input.action,
      })
      try {
        const expectedHome = priorView?.remoteHome ?? target.directory
        const view = await load({ ...input, sessionID: target.sessionID, expectedHome }, { location: { directory: target.directory } })
        if (disposed || request !== revision) return { ok: false, error: "Superseded" }
        if (view.error) {
          if (view.scopeUnavailable) {
            unavailable(view.error)
            return { ok: false, error: view.error }
          }
          update({
            ...state,
            status: priorView ? "ready" : "error",
            view: priorView,
            busy: undefined,
            error: view.error,
          })
          return { ok: false, error: view.error }
        }
        update({
          status: "ready",
          view,
          detailID: undefined,
          listVersion: state.listVersion + 1,
          refreshing: false,
          detailRefreshing: false,
        })
        return { ok: true, view }
      } catch (error) {
        if (disposed || request !== revision) return { ok: false, error: "Superseded" }
        const message = errorMessage(error)
        update({
          ...state,
          status: priorView ? "ready" : "error",
          view: priorView,
          busy: undefined,
          error: message,
        })
        return { ok: false, error: message }
      }
    },
    dispose() { disposed = true; revision += 1; detailRevision += 1; mutationEpoch += 1 },
  }
}
