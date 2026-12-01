import { Deferred, Effect, Exit } from "effect"

type Trace = (event: string, data?: Record<string, unknown>) => void

export interface FlowHoldPorts {
  /** A top-level session: a flow child or a subagent settles through its own idle, so it is never held. */
  readonly eligible: (sessionID: string) => Effect.Effect<boolean>
  /** True while the session owns a scheduled flow that is running, whichever location serves it. */
  readonly running: (sessionID: string) => Effect.Effect<boolean>
  /** Which of these inbox items the host has already delivered. Asked only when some are still on record at an idle boundary. */
  readonly delivered?: (sessionID: string, inboxIDs: readonly string[]) => Effect.Effect<ReadonlySet<string>>
  readonly trace?: Trace
}

/**
 * What every plugin instance of a process shares. A session's idle hook runs in the instance of the location the
 * session is in, while the events of its flow, and of its inbox, may reach the instance of another location: the one
 * that created the flow, before the session was moved to another worktree.
 */
export interface FlowHoldState {
  /** Inbox items not known to be delivered; `released` once one has ended a hold. */
  readonly pending: Map<string, Map<string, { released: boolean }>>
  readonly waiters: Map<string, Set<Deferred.Deferred<void>>>
}
export const createFlowHoldState = (): FlowHoldState => ({ pending: new Map(), waiters: new Map() })
const stateKey = Symbol.for("iolaus.flow.hold.v1")
const registry: typeof globalThis & { [stateKey]?: FlowHoldState } = globalThis
const sharedState = registry[stateKey] ??= createFlowHoldState()

export type FlowHold = ReturnType<typeof createFlowHold>

/**
 * Keeps an owner session working while one of its flows runs. The host has no call that marks a session busy: busy is
 * an execution that has not ended, and `experimental.idle` is the last step of one. `hold` is that hook's body. It
 * returns at once when nothing of the session's is running, and otherwise waits until the session has something to do
 * (input reached its inbox: the user typed, or a flow notice arrived) or nothing left to wait for (no flow of its is
 * running any more: finished, failed, cancelled, or paused at a gate or a question, which is the user's turn).
 *
 * It never polls. The plugin feeds it the host's inbox events and the controller's run events, and every wait is
 * re-checked from scratch, so a missed or duplicated signal costs a re-check, not a stuck session.
 */
export function createFlowHold(ports: FlowHoldPorts, state: FlowHoldState = sharedState) {
  /** The waits this instance started; closing it ends these and no other instance's. */
  const own = new Set<Deferred.Deferred<void>>()
  let closed = false
  const wake = (sessionID: string) => { for (const waiter of state.waiters.get(sessionID) ?? []) Deferred.doneUnsafe(waiter, Exit.void) }
  /**
   * The host runs the idle hook only once the session has no input left to read, so what is still on record here is
   * either an item that arrived in the instant before the hook, or one whose delivery this process never heard of.
   * An item that already ended a hold has been read; the host is asked about the rest.
   */
  const reconcile = (sessionID: string) => Effect.gen(function* () {
    const items = state.pending.get(sessionID)
    if (!items?.size) return
    for (const [id, item] of items) if (item.released) items.delete(id)
    if (items.size && ports.delivered) {
      const done = yield* ports.delivered(sessionID, [...items.keys()])
      for (const id of done) items.delete(id)
    }
    if (!items.size && state.pending.get(sessionID) === items) state.pending.delete(sessionID)
  })
  return {
    /** Input reached the session's inbox. */
    enqueued(sessionID: string, inboxID: string): void {
      const items = state.pending.get(sessionID) ?? new Map<string, { released: boolean }>()
      if (!items.has(inboxID)) items.set(inboxID, { released: false })
      state.pending.set(sessionID, items)
      wake(sessionID)
    },
    /** The host delivered or cancelled an inbox item. */
    settled(sessionID: string, inboxID: string): void {
      const items = state.pending.get(sessionID)
      if (items?.delete(inboxID) && items.size === 0) state.pending.delete(sessionID)
    },
    /** A run this session owns changed. */
    changed(sessionID: string): void { wake(sessionID) },
    /** Something every hold depends on changed (a controller closed): each one checks again. */
    recheck(): void { for (const sessionID of [...state.waiters.keys()]) wake(sessionID) },
    /** The plugin scope is closing: its holds return so the host is never left waiting on a dead plugin. */
    close(): void {
      closed = true
      for (const waiter of own) Deferred.doneUnsafe(waiter, Exit.void)
    },
    hold: (sessionID: string): Effect.Effect<void> => Effect.suspend(() => {
      // An interrupted hold (the user stopped the session) ends without choosing a reason of its own.
      let held = false, reason = "interrupted"
      return Effect.gen(function* () {
        if (closed || !(yield* ports.eligible(sessionID))) return
        yield* reconcile(sessionID)
        while (true) {
          if (closed) { reason = "closed"; break }
          // Registered before the checks, so a signal that lands between a check and the wait is not lost.
          const waiter = Deferred.makeUnsafe<void>()
          const set = state.waiters.get(sessionID) ?? new Set<Deferred.Deferred<void>>()
          set.add(waiter); state.waiters.set(sessionID, set); own.add(waiter)
          const proceed = yield* Effect.gen(function* () {
            const items = state.pending.get(sessionID)
            if (items?.size) {
              for (const item of items.values()) item.released = true
              reason = "input"
              return false
            }
            if (!(yield* ports.running(sessionID))) { reason = "settled"; return false }
            if (!held) { held = true; ports.trace?.("iolaus.flow.hold", { sessionID }) }
            yield* Deferred.await(waiter)
            return true
          }).pipe(Effect.ensuring(Effect.sync(() => {
            own.delete(waiter); set.delete(waiter)
            if (set.size === 0 && state.waiters.get(sessionID) === set) state.waiters.delete(sessionID)
          })))
          if (!proceed) break
        }
      }).pipe(Effect.ensuring(Effect.sync(() => { if (held) ports.trace?.("iolaus.flow.released", { sessionID, reason }) })))
    }),
  }
}
