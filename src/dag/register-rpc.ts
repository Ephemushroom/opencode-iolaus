import { Effect } from "effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { DagController } from "./controller"
import type { DagNodeStatus, DagRunStatus, JsonValue } from "./types"
import { IOLAUS_DAG_RPC, type DagView } from "./rpc"
import type { HostPromptObserver } from "./host-prompts"
import { DagValidationError } from "./errors"

const SETTLED_RUN: readonly DagRunStatus[] = ["completed", "failed", "cancelled", "interrupted"]
const IN_FLIGHT: readonly DagNodeStatus[] = ["ready", "starting", "running", "cancel_requested", "waiting_input"]
const RESULT_LIMIT = 16000

/** A reply's text is cut on its own, so a long reply still arrives as JSON and renders as Markdown; other payloads are cut as JSON. */
export function resultExcerpt(payload: JsonValue): string {
  if (payload !== null && typeof payload === "object" && !Array.isArray(payload)) {
    const text = payload.text
    if (typeof text === "string") return JSON.stringify({ ...payload, text: text.length > RESULT_LIMIT ? `${text.slice(0, RESULT_LIMIT)}…` : text })
  }
  return JSON.stringify(payload).slice(0, RESULT_LIMIT)
}

/** A finished run has no work in flight; rows written before cancel settled every node show how the run ended instead. */
export function viewNodeStatus(run: DagRunStatus, node: DagNodeStatus): DagNodeStatus {
  if (!SETTLED_RUN.includes(run) || !IN_FLIGHT.includes(node)) return node
  return run === "cancelled" ? "cancelled" : "interrupted"
}

/** The node's title, else the first line of its prompt that is not a marker or a section label. */
export function nodeSummary(title: string | undefined, prompt: string): string | undefined {
  if (title?.trim()) return title.trim().slice(0, 160)
  for (const raw of prompt.split("\n")) {
    const line = raw.replace(/<\/?iolaus-[^>]*>/g, "").replace(/^\s*(TASK|GOAL|REQUEST)\s*:\s*/i, "").trim()
    if (line) return line.length > 160 ? `${line.slice(0, 159)}…` : line
  }
  return undefined
}

export function dagView(controller: DagController, sessionID: string, host?: Pick<HostPromptObserver, "project">): Effect.Effect<DagView> {
  return controller.list(sessionID, { limit: 50 }).pipe(Effect.flatMap((runs) => Effect.forEach(runs, (run) => Effect.gen(function* () {
    const nodes = yield* Effect.forEach(run.nodes, (node): Effect.Effect<DagView["runs"][number]["nodes"][number]> => Effect.gen(function* () {
      const title = node.definition.kind === "gate" ? node.definition.title : nodeSummary(node.definition.title, node.definition.prompt)
      const question = node.question
      const phase = question?.phase === "open" ? question.answeredBy ? "answer_received" : "awaiting_answer"
        : question?.phase === "reserved" ? "resuming" : question?.phase === "unresolved" ? "unresolved" : undefined
      const prompts = host ? yield* host.project(run, node) : undefined
      return {
        id: node.definition.id, status: viewNodeStatus(run.status, node.status), attempt: node.attempt,
        ...(title ? { title } : {}),
        kind: node.definition.kind ?? "agent",
        agent: node.definition.agent ?? "", model: node.definition.model ?? "",
        dependsOn: [...node.definition.dependsOn],
        ...(node.definition.kind === "gate" ? { prompt: node.definition.prompt } : {}),
        ...(node.error !== undefined ? { error: node.error } : {}),
        ...(node.execution?.sessionID !== undefined ? { sessionID: node.execution.sessionID } : {}),
        ...(node.result ? { result: resultExcerpt(node.result.payload), resultAttempt: node.result.attempt } : {}),
        ...(question && phase ? { question: { id: question.questionID, text: question.question, phase, createdAt: question.createdAt,
          ...(question.answeredBy ? { answeredBy: question.answeredBy } : {}) } } : {}),
        ...(prompts?.hostPrompts.length ? { hostPrompts: prompts.hostPrompts } : {}),
        ...(prompts?.promptSessions.length ? { promptSessions: prompts.promptSessions } : {}),
      }
    }))
    return {
    runID: run.runID, name: run.name, generation: run.generation,
    status: run.status, createdAt: run.createdAt, updatedAt: run.updatedAt,
    ...(run.definition.observed ? { observed: true } : {}),
    ...(run.definition.observedBatch ? { observedBatch: run.definition.observedBatch } : {}),
    nodes,
    }
  }))), Effect.map((runs) => ({ runs })))
}

export function registerDagRpc(ctx: Pick<Context, "rpc">, controller: DagController, host?: HostPromptObserver) {
  return ctx.rpc.register(IOLAUS_DAG_RPC, {
    snapshot: ({ sessionID }) => dagView(controller, sessionID, host),
    action: (input, call) => {
      const nodeID = input.nodeID
      const act: Effect.Effect<unknown, Error> = input.action === "reply" ? controller.reply(input.runID, input.sessionID, input.nodeID, input.answer, "user", input.questionID, input.generation)
        : input.action === "permissionReply" ? (host?.permissionReply(input) ?? Effect.fail(new DagValidationError("host_prompt_unavailable: Host permission observer unavailable")))
        : input.action === "cancel" ? controller.cancel(input.runID, input.sessionID, input.generation)
        : input.action === "approve" ? (nodeID ? controller.approve(input.runID, input.sessionID, nodeID, input.note, input.generation) : Effect.fail(new Error("nodeID is required for gate decisions")))
        : input.action === "reject" ? (nodeID ? controller.reject(input.runID, input.sessionID, nodeID, input.note, input.generation) : Effect.fail(new Error("nodeID is required for gate decisions")))
        : controller.retry(input.runID, input.sessionID, nodeID, input.generation)
      return act.pipe(
        Effect.flatMap(() => dagView(controller, input.sessionID, host)),
        Effect.catch((error) => {
          const reason = error.message
          const code = /^([a-z_]+):/.exec(reason)?.[1] ?? "invalid_action"
          return Effect.fail(call.error("rejected", reason, { reason, code }))
        }),
      )
    },
  })
}
