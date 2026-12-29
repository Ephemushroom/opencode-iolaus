import type { Context } from "@opencode/plugin/effect/plugin"
import type { Job } from "@opencode/schema/job"
import { Effect, Stream, type Scope } from "effect"

type Work = {
  owner: string
  kind: Job.Kind
  id: string
  target: string
  observers: Set<symbol>
  started?: number
  report?: string
  terminal?: boolean
}

function ledger() {
  return {
    users: 0,
    parents: new Map<string, string>(),
    workers: new Set<string>(),
    jobs: new Map<string, Work>(),
    listeners: new Set<() => void>(),
  }
}

// A Home controller and its linked checkout can be loaded from different plugin bundles.
const key = Symbol.for("iolaus.background-work.v1")
type Ledgers = Map<string, ReturnType<typeof ledger>>
const shared = globalThis as typeof globalThis & { [key]?: Ledgers }
const ledgers: Ledgers = shared[key] ??= new Map()

export function createBackgroundWork(ctx: Context, databasePath = "default") {
  let state = ledgers.get(databasePath) ?? ledger()
  let { jobs, parents, listeners } = state
  const waits = new Set<() => void>()
  const observer = Symbol()
  let closed = false

  function belongs(owner: string, root: string) {
    const seen = new Set<string>()
    for (let id: string | undefined = owner; id && !seen.has(id); id = parents.get(id)) {
      if (id === root) return true
      seen.add(id)
    }
    return false
  }

  function pending(sessionID: string): readonly string[] {
    if (closed) return []
    return Array.from(jobs.values()).filter(job => belongs(job.owner, sessionID)).map(job => job.kind)
  }

  function notify() {
    for (const check of listeners) check()
  }

  const wait = (sessionID: string) => Effect.callback<void>(resume => {
    const remove = () => { listeners.delete(check); waits.delete(check) }
    const check = () => {
      if (pending(sessionID).length) return
      remove()
      resume(Effect.void)
    }
    listeners.add(check)
    waits.add(check)
    check()
    return Effect.sync(remove)
  })

  function update(info: Job.Info) {
    const owner = String(info.sessionID)
    const target = info.kind === "shell" ? info.shellID : info.kind === "subagent" ? String(info.childSessionID)
      : info.kind === "codemode" ? info.id : info.path
    if (info.kind === "subagent") parents.set(target, owner)
    const id = `${owner}:${info.id}`
    let old = jobs.get(id)
    if (old?.started !== undefined && old.started > info.time.started) return
    for (const [k, item] of jobs) {
      if (item.started === undefined && item.owner === owner && item.kind === info.kind && item.target === target) {
        jobs.delete(k)
        old ??= { ...item, id: info.id, started: info.time.started }
        jobs.set(id, old)
      }
    }
    if (info.status === "cancelled" || (info.kind === "shell" && info.persistent === true)) {
      jobs.delete(id)
    } else if (info.status === "running") {
      if (old?.started === info.time.started) old.observers.add(observer)
      else {
        // A reused native child can have a queued report for the prior generation.
        if (old?.terminal || old?.report) jobs.set(`${id}:${old.started}`, old)
        jobs.set(id, { owner, kind: info.kind, id: info.id, target, started: info.time.started, observers: new Set([observer]) })
      }
    } else if (info.kind === "shell" && state.workers.has(owner)) {
      // agent.start() shell notices use resume:false. The owning script controls the next turn.
      jobs.delete(id)
    } else if (old) {
      // Job.finish publishes before synthetic admission. Foreground completions have no tracked start.
      old.terminal = true
    }
  }

  function close() {
    if (closed) return
    closed = true
    for (const check of waits) check()
    for (const [id, job] of jobs) {
      job.observers.delete(observer)
      if (!job.observers.size) jobs.delete(id)
    }
    notify()
    if (--state.users === 0) {
      ledgers.delete(databasePath)
      jobs.clear()
      parents.clear()
      state.workers.clear()
    }
  }

  const register: Effect.Effect<void, never, Scope.Scope> = Effect.gen(function* () {
    state = ledgers.get(databasePath) ?? state
    ;({ jobs, parents, listeners } = state)
    ledgers.set(databasePath, state)
    state.users++
    yield* Effect.addFinalizer(() => Effect.sync(close))
    const events = ctx.event.subscribe({ types: [
      "experimental.job.updated", "session.created", "session.deleted", "session.archived",
      "session.inbox.enqueued",
      "session.inbox.delivered", "session.inbox.cancelled", "location.shutdown",
    ] })
    yield* Effect.forkScoped(Stream.runForEach(events, event => Effect.sync(() => {
      if (closed) return
      if (event.type === "location.shutdown") {
        if (!event.location?.directory || event.location.directory === ctx.location.directory) close()
        return
      }
      if (event.type === "experimental.job.updated") update(event.data.info)
      else {
        const owner = String(event.data.sessionID)
        if (event.type === "session.created") {
          if (event.data.parentID) parents.set(owner, String(event.data.parentID))
          const marker = event.data.metadata?.codemodeAgent
          if (marker && typeof marker === "object" && "childID" in marker && marker.childID === owner &&
            "structured" in marker && typeof marker.structured === "boolean" && (!("kind" in marker) || marker.kind === "worker")) {
            state.workers.add(owner)
          }
        } else if (event.type === "session.inbox.enqueued") {
          const payload = event.data.item.payload
          const meta = event.data.item.type === "synthetic" && payload && "metadata" in payload ? payload.metadata : undefined
          const inboxID = String(event.data.inboxID)
          if (!meta || Array.from(jobs.values()).some(item => item.report === inboxID)) return
          let match: Work | undefined
          for (const item of jobs.values()) {
            if (item.owner !== owner || item.report) continue
            const source = item.kind === "image" || item.kind === "video" ? `generate_${item.kind}` : item.kind
            if (meta.source !== source) continue
            const matches = item.started !== undefined && typeof meta.jobID === "string" ? meta.jobID === item.id
              : item.kind === "subagent" ? meta.childID === item.target
              : item.kind === "shell" ? meta.shellID === item.target
              : item.kind === "codemode" ? meta.jobID === item.id : meta.path === item.target
            if (!matches) continue
            if (!match || (!!item.terminal !== !!match.terminal ? item.terminal : (item.started ?? 0) < (match.started ?? 0))) match = item
          }
          if (match) match.report = inboxID
        } else if (event.type === "session.inbox.delivered" || event.type === "session.inbox.cancelled") {
          for (const [id, item] of jobs) if (item.owner === owner && item.report === event.data.inboxID) jobs.delete(id)
        } else if (event.type === "session.deleted" || event.type === "session.archived") {
          // A failed or interrupted execution is not a delivery receipt. A
          // queued report still belongs to this attempt until inbox settlement.
          for (const [id, item] of jobs) {
            if (belongs(item.owner, owner) || (item.kind === "subagent" && item.target === owner)) jobs.delete(id)
          }
          parents.delete(owner)
          state.workers.delete(owner)
        }
      }
      notify()
    })).pipe(Effect.ensuring(Effect.sync(close))), { startImmediately: true })

    // Observe only. Blocking this hook would prevent the host from waking for its own reports.
    yield* ctx.session.hook("experimental.idle", event => Effect.gen(function* () {
      if (closed) return
      for (const item of event.background) {
        const owner = String(item.sessionID)
        if (owner !== event.sessionID && !parents.has(owner)) parents.set(owner, String(event.sessionID))
        if (item.kind === "subagent") parents.set(String(item.childSessionID), owner)
        const target = item.kind === "shell" ? item.shellID : item.kind === "subagent" ? item.childSessionID
          : item.kind === "codemode" ? item.jobID : item.path
        const old = Array.from(jobs.values()).find(job => job.owner === owner && job.kind === item.kind && job.target === target)
        if (old) old.observers.add(observer)
        // Idle includes persistent shells without their marker, and active children without a job.
        else if (item.kind !== "shell" && item.kind !== "subagent") {
          jobs.set(`idle:${owner}:${item.kind}:${target}`, { owner, kind: item.kind, id: target, target, observers: new Set([observer]) })
        }
      }
      // Delivery may have happened while the receiving location was reloading. A promoted
      // inbox item retains its ID in history. Never infer delivery merely from an empty idle list.
      const reports = Array.from(jobs).filter(([, job]) => job.owner === event.sessionID && job.report)
      if (!reports.length) return
      const messages = yield* ctx.session.context({ sessionID: event.sessionID }).pipe(Effect.orElseSucceed(() => []))
      const delivered = new Set(messages.map(message => String(message.id)))
      for (const [id, job] of reports) {
        if (jobs.get(id) === job && job.report && delivered.has(job.report)) jobs.delete(id)
      }
      notify()
    }))
  })

  return {
    register, pending, wait,
    hasBlockingShell: (sessionID: string, shellID: string): boolean => !closed && Array.from(jobs.values()).some(job =>
      job.kind === "shell" && job.owner === sessionID && job.target === shellID),
  }
}

export type BackgroundWork = ReturnType<typeof createBackgroundWork>
