import { Cause, Effect, Stream, type Scope } from "effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { DagController } from "./controller"
import { assistantText } from "./runner"
import { createQuiescence } from "./quiesce"

type Trace = (event: string, data?: Record<string, unknown>) => void

/** Prompts are stored for the details pane, not replayed, so a long one is cut. */
const PROMPT_LIMIT = 4000

export interface SubagentOutcome {
  readonly sessionID?: string
  readonly status?: string
  readonly text?: string
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/**
 * Reads a native subagent tool result: the structured `{output: {sessionID, status,
 * output}}` the host returns, or failing that the `<subagent sessionID=… state=…>`
 * text and the background notice the model sees.
 */
export function subagentOutcome(result: unknown): SubagentOutcome {
  const value = record(result)
  const output = record(value.output)
  if (typeof output.sessionID === "string") {
    return { sessionID: output.sessionID, ...(typeof output.status === "string" ? { status: output.status } : {}), ...(typeof output.output === "string" ? { text: output.output } : {}) }
  }
  const text = Array.isArray(value.content) ? value.content.map((part) => String(record(part).text ?? "")).join("\n") : typeof value.content === "string" ? value.content : ""
  const tag = text.match(/<subagent sessionID="(ses_[^"]+)" state="([a-z]+)">\n?([\s\S]*?)\n?<\/subagent>/)
  if (tag) return { sessionID: tag[1], status: tag[2], text: tag[3] }
  const background = text.match(/\(sessionID: (ses_\w+)\)/)
  return background ? { sessionID: background[1], status: "running" } : {}
}

/** The reason a child session failed, as its terminal event reports it: `{type, message, status, response}`. */
export function subagentFailure(data: unknown): string | undefined {
  const error = record(record(data).error)
  const message = typeof error.message === "string" ? error.message.trim() : ""
  if (message) return message
  const type = typeof error.type === "string" ? error.type.trim() : ""
  return type || undefined
}

interface Call {
  readonly runID: string
  readonly nodeID: string
  readonly owner: string
  readonly caller: string
  readonly agent: string
  readonly title: string
  sessionID?: string
}

interface Child {
  readonly runID: string
  readonly nodeID: string
  readonly owner: string
}

/**
 * Records every native subagent call as a node of its owner's observed DAG run, so
 * the DAG view shows it. The call itself is untouched: follow-ups by sessionID,
 * background runs and completion notices stay the host's. A call made inside a
 * child session hangs under that child's node in the same run. Correlation lives
 * in memory and in the store, so follow-ups retain their original batch after reload.
 * The tool returns at once, so a node settles from its child session: when the child
 * and the subagents below it are idle, and again each time a settled child runs anew.
 */
export function registerSubagentObserver(ctx: Context, controller: DagController, trace: Trace): Effect.Effect<void, never, Scope.Scope> {
  return Effect.gen(function* () {
    const calls = new Map<string, Call>()
    const quiescence = createQuiescence(ctx.session)
    const children = new Map<string, Child>()
    const safe = (what: string) => <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(Effect.asVoid,
      Effect.catchCause((cause) => Effect.sync(() => trace("iolaus.subagent.observe-failed", { what, cause: Cause.pretty(cause).slice(0, 500) }))))
    // "default" is the host's no-op variant, so it is left off.
    const modelOf = (value: unknown) => {
      const ref = record(value)
      return typeof ref.providerID === "string" && typeof ref.id === "string" ? `${ref.providerID}/${ref.id}${typeof ref.variant === "string" && ref.variant !== "default" ? `#${ref.variant}` : ""}` : undefined
    }
    // Correlation is in memory; after a reload it is read back from the store.
    const childOf = (sessionID: string) => Effect.gen(function* () {
      const known = children.get(sessionID)
      if (known) return known
      const stored = yield* controller.observedChild(sessionID)
      if (stored) children.set(sessionID, stored)
      return stored
    })
    // Verified scheduler lineage selects the source-flow batch, never a parent link across batches.
    const scheduledOf = (sessionID: string) => Effect.gen(function* () {
      const session = yield* ctx.session.get({ sessionID: sessionID as never }).pipe(Effect.catch(() => Effect.succeed(undefined)))
      const metadata = record((session as { metadata?: unknown } | undefined)?.metadata)
      if (typeof metadata.iolaus_dag_run !== "string" || typeof metadata.iolaus_dag_node !== "string") return undefined
      const run = yield* controller.lineage(metadata.iolaus_dag_run, metadata.iolaus_dag_node, sessionID)
      if (!run) return undefined
      const parent = yield* childOf(run.ownerSessionID)
      return { owner: parent?.owner ?? run.ownerSessionID, runID: run.runID, node: metadata.iolaus_dag_node }
    })
    const requestOf = (sessionID: string, messageID: string) => Effect.gen(function* () {
      const messages = yield* ctx.session.context({ sessionID: sessionID as never }).pipe(Effect.catch(() => Effect.succeed([])))
      const index = messages.findIndex((message) => message.id === messageID && message.type === "assistant")
      if (index < 0) return undefined
      const user = messages.slice(0, index).findLast((message) => message.type === "user")
      return user?.id
    })
    const attach = (call: Call, sessionID: string, known?: Record<string, unknown>) => Effect.gen(function* () {
      call.sessionID = sessionID
      children.set(sessionID, { runID: call.runID, nodeID: call.nodeID, owner: call.owner })
      // An agent without a pinned model announces its session before the model is resolved; read it back.
      const session = record(yield* ctx.session.get({ sessionID: sessionID as never }).pipe(Effect.catch(() => Effect.succeed(undefined))))
      const model = modelOf(session.model) ?? modelOf(known?.model)
      const location = record(session.location ?? known?.location)
      const directory = typeof location.directory === "string" && location.directory.trim() ? location.directory : undefined
      yield* controller.observed(call.runID, call.nodeID, { status: "running", sessionID, ...(model ? { model } : {}), ...(directory ? { directory } : {}) })
    })

    yield* ctx.tool.hook("execute.before", (event) => event.tool !== "subagent" ? Effect.void : Effect.gen(function* () {
      const input = record(event.input)
      const caller = String(event.sessionID)
      const followed = typeof input.sessionID === "string" ? yield* childOf(input.sessionID) : undefined
      const agent = typeof input.agent === "string" ? input.agent : "subagent"
      const described = typeof input.description === "string" && input.description.trim() ? input.description.trim() : agent
      if (followed) {
        const call: Call = { ...followed, caller, agent, title: described }
        calls.set(String(event.id), call)
        yield* attach(call, input.sessionID as string)
        trace("iolaus.subagent.followed", { owner: followed.owner, nodeID: followed.nodeID })
        return
      }
      const observedParent = yield* childOf(caller)
      const scheduled = observedParent ? undefined : yield* scheduledOf(caller)
      const owner = observedParent?.owner ?? scheduled?.owner ?? caller
      const parentNodeID = observedParent?.nodeID
      const request = observedParent || scheduled ? undefined : yield* requestOf(caller, String(event.messageID))
      const batch = scheduled ? { kind: "flow" as const, id: scheduled.runID }
        : request ? { kind: "request" as const, id: request } : undefined
      const title = scheduled ? `${scheduled.node} › ${described}` : described
      const node = yield* controller.observe({ ownerSessionID: owner, agent, title, prompt: typeof input.prompt === "string" ? input.prompt.slice(0, PROMPT_LIMIT) : "",
        batch, ...(observedParent ? { runID: observedParent.runID } : {}),
        ...(parentNodeID ? { parentNodeID } : {}), ...(typeof input.sessionID === "string" ? { sessionID: input.sessionID } : {}) })
      const call: Call = { ...node, owner, caller, agent, title }
      calls.set(String(event.id), call)
      if (typeof input.sessionID === "string") yield* attach(call, input.sessionID)
      trace("iolaus.subagent.observed", { owner, runID: node.runID, nodeID: node.nodeID, agent, nested: observedParent !== undefined, ...(scheduled ? { scheduledNode: scheduled.node } : {}) })
    }).pipe(safe("before")))

    yield* ctx.tool.hook("execute.after", (event) => event.tool !== "subagent" ? Effect.void : Effect.gen(function* () {
      const call = calls.get(String(event.id))
      if (!call) return
      calls.delete(String(event.id))
      if (event.status === "error") {
        yield* controller.observed(call.runID, call.nodeID, { status: "failed", error: event.error.message })
        return
      }
      const outcome = subagentOutcome(event.result)
      if (outcome.sessionID && call.sessionID !== outcome.sessionID) yield* attach(call, outcome.sessionID)
      if (outcome.status === "completed") yield* controller.observed(call.runID, call.nodeID, { status: "completed", text: outcome.text ?? "" })
      else if (outcome.status && outcome.status !== "running") yield* controller.observed(call.runID, call.nodeID, { status: outcome.status === "interrupted" ? "interrupted" : "failed", error: outcome.text || `subagent ${outcome.status}` })
    }).pipe(safe("after")))

    const settle = (sessionID: string, type: string, failure?: string) => Effect.gen(function* () {
      // A call the host refused before running it (unknown tool, depth limit) reaches no execute.after; it ends with its caller's turn.
      for (const [id, call] of calls) {
        if (call.caller !== sessionID || call.sessionID !== undefined) continue
        calls.delete(id)
        yield* controller.observed(call.runID, call.nodeID, { status: "failed", error: "The host did not run this subagent call" })
      }
      const child = children.get(sessionID)
      if (!child) return
      if (type === "session.execution.succeeded") {
        // A child that left subagents running reports again when they wake it; until then its answer is not final.
        yield* quiescence.settle(sessionID).pipe(Effect.catchCause((cause) => Effect.sync(() => trace("iolaus.subagent.observe-failed", { what: "quiesce", cause: Cause.pretty(cause).slice(0, 500) }))))
        const messages = (yield* ctx.session.context({ sessionID: sessionID as never })) as readonly unknown[]
        const model = modelOf(record([...messages].reverse().find((message) => record(message).type === "assistant")).model)
        yield* controller.observed(child.runID, child.nodeID, { status: "completed", text: assistantText(messages), ...(model ? { model } : {}) })
      } else yield* controller.observed(child.runID, child.nodeID, type === "session.execution.interrupted" ? { status: "interrupted", error: "The subagent session was interrupted" } : { status: "failed", error: failure ?? "The subagent session failed" })
    })

    yield* Effect.forkScoped(Stream.runForEach(ctx.event.subscribe({ types: ["session.created", "session.execution.started", "session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"] }), (event) => {
      const data = record((event as { data?: unknown }).data)
      const sessionID = typeof data.sessionID === "string" ? data.sessionID : undefined
      if (!sessionID) return Effect.void
      if (event.type === "session.created" && typeof data.parentID === "string") {
        // The child exists before the tool returns; pair it with the oldest unpaired call from that parent.
        const candidates = [...calls.values()].filter((call) => call.caller === data.parentID && call.sessionID === undefined && (data.agent === undefined || call.agent === data.agent))
        const call = candidates.find((candidate) => candidate.title === data.title) ?? candidates[0]
        return call ? attach(call, sessionID, data).pipe(safe("created")) : Effect.void
      }
      if (event.type === "session.execution.started") {
        // A settled child that runs again (its own background work woke it, or someone prompted it) has a newer answer coming.
        const child = children.get(sessionID)
        return child ? controller.observed(child.runID, child.nodeID, { status: "running", woke: true }).pipe(safe("woke")) : Effect.void
      }
      if (event.type === "session.execution.succeeded" || event.type === "session.execution.failed" || event.type === "session.execution.interrupted") {
        return Effect.forkScoped(settle(sessionID, event.type, subagentFailure(data)).pipe(safe("settle"))).pipe(Effect.asVoid)
      }
      return Effect.void
    }).pipe(safe("events")))
    trace("iolaus.subagent.observer-registered")
  })
}
