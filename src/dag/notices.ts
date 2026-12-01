import { Effect } from "effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import { DagRunnerError } from "./errors"
import type { DagEvent, DagNotice, DagQuestion, DagRunRecord } from "./types"

/** Metadata key set on a notice that is queued without waking its owner, so nothing else treats it as input to act on. */
export const QUIET_NOTICE = "iolaus_flow_quiet"

export interface DagNotifier {
  send(notice: DagNotice): Effect.Effect<{ readonly messageID: string }, DagRunnerError>
  reconcile(notice: DagNotice): Effect.Effect<{ readonly messageID: string } | undefined, DagRunnerError>
}

export function noticeFor(event: DagEvent, run: DagRunRecord, question?: DagQuestion): DagNotice | undefined {
  if (run.definition.observed) return undefined
  let resume = true
  let text: string
  switch (event.type) {
    case "run.completed":
    case "run.failed":
      text = `The run ${event.type.slice(4)}. Inspect iolaus_flow snapshot or node and report committed outcomes and any remaining blocker to the user. Do not automatically retry.`
      break
    case "node.waiting": {
      const prompt = run.nodes.find((node) => node.definition.id === event.nodeID)?.definition.prompt ?? ""
      text = `Gate ${event.nodeID} is waiting for the user's decision: ${JSON.stringify(prompt.slice(0, 4000))}. Inspect upstream results and present them to the user. Never approve or reject autonomously.`
      break
    }
    case "node.waiting_input":
      if (!question) return undefined
      text = `Node ${question.nodeID} asks question ${question.questionID}: ${JSON.stringify(question.question)}. Inspect node first; if the TUI already answered, do nothing. Otherwise reply via iolaus_flow action="reply" with run_id, node_id, question_id and answer if established by conversation context; if not, ask the user and relay their decision. The user can also answer directly in the TUI.`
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
    resume, text: `Iolaus Flow notice ${event.eventID}: ${JSON.stringify(run.name.slice(0, 160))} (${run.runID}). ${text}` }
}

export function createOpenCodeDagNotifier(session: Pick<Context["session"], "synthetic" | "context">): DagNotifier {
  const failure = (cause: unknown) => new DagRunnerError({ message: cause instanceof Error ? cause.message : String(cause), cause })
  return {
    send: (notice) => session.synthetic({ sessionID: notice.ownerSessionID as never, id: notice.messageID as never, text: notice.text,
      delivery: "queue", resume: notice.resume, metadata: { iolaus_flow_notice: notice.eventID, iolaus_dag_run: notice.runID, ...(notice.resume ? {} : { [QUIET_NOTICE]: true }) },
    }).pipe(Effect.map((receipt) => ({ messageID: String(receipt.id) })), Effect.mapError(failure)),
    reconcile: (notice) => session.context({ sessionID: notice.ownerSessionID as never }).pipe(
      Effect.map((messages) => messages.some((message) => message.type === "synthetic" && message.id === notice.messageID && message.metadata?.iolaus_flow_notice === notice.eventID && message.metadata?.iolaus_dag_run === notice.runID) ? { messageID: notice.messageID } : undefined),
      Effect.mapError(failure)),
  }
}
