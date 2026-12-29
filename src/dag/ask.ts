import { DateTime, Effect } from "effect"
import { Tool } from "@opencode/plugin/effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { SessionContext } from "@opencode/plugin/effect/session"
import type { DagController } from "./controller"
import { turnBoundary, turnIndex } from "./runner"
import type { DagChildIdentity } from "./types"
import { authoredLenses, type ReviewSignals } from "../prompts/review-lenses"
import { taskSignals } from "../review/contract"
import { isReviewRole } from "./loop"
import { resolveInputs } from "./inputs"
import { isSnapshotReview } from "./review-snapshot"

export const ASK_TOOL_NAME = "iolaus_ask"

type SessionApi = Pick<Context["session"], "get">
type SessionInfo = Effect.Success<ReturnType<SessionApi["get"]>>

export function flowChildIdentity(session: SessionInfo): DagChildIdentity | undefined {
  const metadata = session.metadata
  if (typeof metadata?.iolaus_dag_run !== "string" || typeof metadata.iolaus_dag_node !== "string" || typeof metadata.iolaus_execution_token !== "string") return undefined
  return { runID: metadata.iolaus_dag_run, nodeID: metadata.iolaus_dag_node, token: metadata.iolaus_execution_token,
    sessionID: String(session.id), directory: String(session.location.directory) }
}

function identityFor(session: SessionApi, sessionID: string) {
  return session.get({ sessionID: sessionID as never }).pipe(Effect.map(flowChildIdentity), Effect.orElseSucceed(() => undefined))
}

export interface FlowChildContext {
  readonly scheduledChild: boolean
  readonly teamMember?: boolean
  readonly canEscalate?: boolean
  readonly review?: boolean
  readonly reviewSignals?: ReviewSignals
  readonly askAvailable: boolean
  readonly drainingQuestion: boolean
  readonly directoryDrift?: string
}

export function flowChildContext(controller: DagController, session: SessionApi & Pick<Context["session"], "context">, event: SessionContext, snapshot?: SessionInfo | null): Effect.Effect<FlowChildContext> {
  return Effect.gen(function* () {
    const identity = snapshot === undefined ? yield* identityFor(session, String(event.sessionID)) : snapshot && flowChildIdentity(snapshot)
    const child = identity && (yield* controller.activeChild(identity))
    if (!child) {
      delete event.tools[ASK_TOOL_NAME]
      return { scheduledChild: false, askAvailable: false, drainingQuestion: false }
    }
    if (child.directoryDrift) {
      for (const tool of Object.keys(event.tools)) delete event.tools[tool]
      return { scheduledChild: true, askAvailable: false, drainingQuestion: false, directoryDrift: child.directoryDrift }
    }
    delete event.tools.question
    const ref = child.node.execution!
    const messages = yield* session.context({ sessionID: event.sessionID }).pipe(Effect.orElseSucceed(() => []))
    const marker = messages[turnIndex(messages, ref)]
    if (ref.turnMessageID && marker) yield* controller.recordTurnDelivery(identity, ref.turnMessageID, DateTime.toEpochMillis(marker.time.created))
    const delivered = !ref.turnMessageID || turnBoundary(messages, ref, controller.turnDeliveredAt) >= 0
    const drainingQuestion = child.node.question?.phase === "open" || !delivered
    if (drainingQuestion) for (const tool of Object.keys(event.tools)) delete event.tools[tool]
    const review = isReviewRole(child.node, child.run.definition)
    const implementation = review && isSnapshotReview(child.run, child.node) && !child.node.definition.prompt.includes("Review intent: implementation (Standards only)")
    const bindings = new Set(implementation ? resolveInputs(child.node, child.run).map(input => input.node) : [])
    const sources = child.run.nodes.filter(n => bindings.has(n.definition.id))
    return { scheduledChild: true, askAvailable: ASK_TOOL_NAME in event.tools, drainingQuestion,
      ...(child.run.definition.managed ? { teamMember: true } : {}),
      ...(child.canEscalate && !drainingQuestion ? { canEscalate: true } : {}),
      ...(review ? { review: true } : {}),
      ...(implementation ? { reviewSignals: {
        detected: authoredLenses(child.node.definition.prompt),
        files: sources.flatMap(n => n.result?.provenance.receipt?.mutatedFiles ?? []),
        symbols: sources.flatMap(n => taskSignals(n.definition.prompt).symbols ?? []),
        metadata: sources.map(n => n.definition.title ?? n.definition.id),
      } } : {}) }
  })
}

export function createDagAskTool(controller: DagController, session: SessionApi): Tool.Info {
  return {
    name: ASK_TOOL_NAME,
    description: "Ask the owner one genuinely missing question that blocks this scheduled Flow task. Include relevant context or options in the question. End your turn immediately after the question is recorded.",
    input: { type: "object", additionalProperties: false, required: ["question"], properties: { question: { type: "string", minLength: 1, maxLength: 4000 } } },
    options: { codemode: false },
    execute: (input, context) => Effect.gen(function* () {
      const raw = typeof input === "object" && input !== null && !Array.isArray(input) && Object.keys(input).length === 1 && "question" in input ? input.question : undefined
      const identity = yield* identityFor(session, String(context.sessionID))
      if (!identity || context.codemode || context.automation || typeof raw !== "string") return yield* new Tool.Error({ message: "iolaus_ask requires a direct Flow child tool call with one question string" })
      const question = yield* controller.ask({ ...identity, question: raw, messageID: String(context.messageID), callID: String(context.id) }).pipe(Effect.mapError((error) => new Tool.Error({ message: error.message })))
      return { content: JSON.stringify({ question_id: question.questionID, status: "recorded", instruction: "Stop now. Do not call another tool or answer the task; the scheduler will continue this session." }) }
    }),
  }
}

export function registerDagQuestionGuard(ctx: Pick<Context, "tool" | "session">, controller: DagController) {
  return ctx.tool.hook("execute.before", (event) => Effect.gen(function* () {
    const identity = yield* identityFor(ctx.session, String(event.sessionID))
    if (identity) yield* controller.guardChildTool(identity, String(event.messageID), event.tool, String(event.id)).pipe(Effect.mapError((error) => new Tool.Error({ message: error.message })))
  }))
}
