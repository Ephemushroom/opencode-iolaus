import { Effect } from "effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import { DagRunnerError } from "./errors"
import { loopExhausted } from "./loop"
import type { DagEvent, DagNotice, DagQuestion, DagRunRecord } from "./types"

/** Metadata key set on a notice that is queued without waking its owner, so nothing else treats it as input to act on. */
export const QUIET_NOTICE = "iolaus_flow_quiet"

export interface DagNotifier {
  send(notice: DagNotice): Effect.Effect<{ readonly messageID: string }, DagRunnerError>
  reconcile(notice: DagNotice): Effect.Effect<{ readonly messageID: string } | undefined, DagRunnerError>
}

export type FlowCompletion = Pick<DagRunRecord, "runID" | "ownerSessionID" | "generation">

export function noticeFor(event: DagEvent, run: DagRunRecord, question?: DagQuestion): DagNotice | undefined {
  if (run.definition.observed) return undefined
  let resume = true
  let text: string
  switch (event.type) {
    case "run.completed":
      text = `The run ${event.type.slice(4)}. Use flow_inspect with run_id and optional node_id, and report committed outcomes and any remaining blocker to the user. Do not automatically retry.`
      break
    case "run.failed": {
      const payload = event.payload
      const explicit = typeof payload === "object" && payload !== null && !Array.isArray(payload) && payload.reason === "loop_exhausted"
      const exhausted = run.nodes.every((node) => node.status === "completed" || node.status === "reused" || node.status === "skipped") ? loopExhausted(run) : undefined
      if (explicit || exhausted) {
        const stopReason = explicit ? payload.stopReason : exhausted!.stopReason
        const reviewNodeID = explicit ? payload.reviewNodeID ?? event.nodeID : exhausted!.nodeID
        const judgeNodeID = explicit ? payload.judgeNodeID : exhausted!.judgeNodeID
        const rounds = explicit ? payload.rounds : exhausted!.rounds
        const maxRounds = explicit ? payload.maxRounds : exhausted!.maxRounds
        const reason = stopReason === "same_failure_signature"
          ? `two consecutive reviews reported the same blocking failure signature after ${rounds} rounds (review node ${reviewNodeID}); the repair loop stopped early`
          : stopReason === "judge_stopped"
          ? `after ${rounds} failed review rounds (review node ${reviewNodeID}), continuation judge ${judgeNodeID} decided NOT to enter round ${Number(rounds) + 1} of ${maxRounds}`
          : `its review loop reached its ${maxRounds}-round limit without passing (review node ${reviewNodeID})`
        text = `The run failed because ${reason}. Stop patching and do NOT launch another fix loop. Use flow_inspect with run_id and node_id (${stopReason === "judge_stopped" ? `${judgeNodeID} and ` : ""}${reviewNodeID}), diagnose why the approach or specification is not converging, and present the root cause and alternative paths to the user.`
      } else text = "The run failed. Use flow_inspect with run_id and optional node_id, and report committed outcomes and any remaining blocker to the user. Do not automatically retry."
      break
    }
    case "node.waiting": {
      const prompt = run.nodes.find((node) => node.definition.id === event.nodeID)?.definition.prompt ?? ""
      text = `Gate ${event.nodeID} is waiting for the user's decision: ${JSON.stringify(prompt.slice(0, 4000))}. A native approval form is opened when supported by the host. Inspect upstream results with flow_inspect and present a concise summary so the user can decide in the form (or reply in chat). Do not ask a duplicate question or call flow_control approve/reject unless the user replies in chat with an explicit decision. Never approve or reject autonomously.`
      break
    }
    case "node.waiting_input":
      if (!question) return undefined
      text = `Node ${question.nodeID} asks question ${question.questionID}: ${JSON.stringify(question.question)}. Use flow_inspect with run_id and node_id first; if the TUI already answered, do nothing. Otherwise reply via flow_control action="reply" with run_id, node_id, question_id and answer if established by conversation context; if not, prefer the native question tool (when available) over plain-text prose to ask the user, then relay their answer via flow_control action="reply". The user can also answer directly in the TUI.`
      break
    case "run.cancelled":
      resume = false
      text = "The run was cancelled. Informational only."
      break
    case "node.rescued":
      resume = false
      text = `Node ${event.nodeID} continues on the owner model for its one rescue. Informational only.`
      break
    default: return undefined
  }
  return { eventID: event.eventID, runID: run.runID, ownerSessionID: run.ownerSessionID, messageID: `msg_${event.eventID.replaceAll("-", "")}`, state: "pending",
    ...(event.type === "run.completed" && event.runID === run.runID && event.generation === run.generation && run.status === "completed"
      ? { completionGeneration: event.generation } : {}),
    resume, text: `Iolaus Flow notice ${event.eventID}: ${JSON.stringify(run.name.slice(0, 160))} (${run.runID}). ${text}` }
}

export function createOpenCodeDagNotifier(session: Pick<Context["session"], "synthetic" | "context">,
  completionHint?: (completion: FlowCompletion) => Effect.Effect<string | undefined, unknown>): DagNotifier {
  const failure = (cause: unknown) => new DagRunnerError({ message: cause instanceof Error ? cause.message : String(cause), cause })
  return {
    send: (notice) => Effect.gen(function* () {
      const { runID, ownerSessionID, completionGeneration: generation } = notice
      // Optional advice must never suppress the durable notice or cause a second send.
      const hint = completionHint && generation !== undefined && Number.isSafeInteger(generation) && generation > 0 && notice.resume
        ? yield* Effect.suspend(() => completionHint({ runID, ownerSessionID, generation })).pipe(
            Effect.timeout("1 second"), Effect.catchCause(() => Effect.succeed(undefined)))
        : undefined
      const receipt = yield* session.synthetic({ sessionID: notice.ownerSessionID as never, id: notice.messageID as never, text: hint ? `${notice.text}\n${hint}` : notice.text,
        delivery: "queue", resume: notice.resume, metadata: { iolaus_flow_notice: notice.eventID, iolaus_dag_run: notice.runID, ...(notice.resume ? {} : { [QUIET_NOTICE]: true }) },
      })
      return { messageID: String(receipt.id) }
    }).pipe(Effect.mapError(failure)),
    reconcile: (notice) => session.context({ sessionID: notice.ownerSessionID as never }).pipe(
      Effect.map((messages) => messages.some((message) => message.type === "synthetic" && message.id === notice.messageID && message.metadata?.iolaus_flow_notice === notice.eventID && message.metadata?.iolaus_dag_run === notice.runID) ? { messageID: notice.messageID } : undefined),
      Effect.mapError(failure)),
  }
}
