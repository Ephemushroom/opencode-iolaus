import type { Context } from "@opencode/plugin/effect/plugin"
import type { SessionContext } from "@opencode/plugin/effect/session"
import { Effect } from "effect"
import { asRecord } from "../shared/record"

type History = Effect.Success<ReturnType<Context["session"]["context"]>>
type Checkpoint = { id: string; pending: Set<string> }

// A background result can finish work started in this turn. It cannot start a
// turn, cross an idle/location boundary or stand in for a slash command.
export function projectTurn(messages: History, checkpoint?: Checkpoint) {
  const index = messages.findLastIndex(m => m.type === "user" || m.type === "location-switched" || m.type === "idle" ||
    m.type === "agent-switched" || m.type === "compaction" && m.status === "completed")
  const anchor = messages[index]
  const direct = anchor?.type === "user" && anchor.metadata?.sessionOrigin === undefined
  const restored = !!checkpoint && anchor?.type === "compaction" && anchor.reason === "auto" && checkpoint.id === anchor.id
  const pending = new Set(restored ? checkpoint?.pending : undefined)
  let allowed = direct || restored
  let last = anchor
  for (let i = index + 1; i < messages.length; i++) {
    const message = messages[i]
    if (message.type === "synthetic") {
      last = message
      const meta = message.metadata
      const id = meta?.source === "shell" ? meta.shellID : meta?.source === "subagent" ? meta.childID : undefined
      if (!meta || meta.sessionOrigin !== undefined || meta.iolaus_flow_notice !== undefined ||
          (meta.state !== "completed" && meta.state !== "failed" && meta.state !== "error" && meta.state !== "cancelled") || typeof id !== "string" ||
          !pending.delete(`${meta.source}:${id}`)) allowed = false
    } else if (allowed && message.type === "assistant") {
      for (const part of message.content) {
        if (part.type !== "tool" || part.state.status !== "completed") continue
        const meta = part.state.metadata
        if (meta?.status !== "running") continue
        // A continued child can have a queued report from an earlier turn;
        // childID alone cannot prove which dispatch it belongs to.
        const input = asRecord(part.state.input)
        const id = part.name === "shell" && input?.persistent !== true ? meta.shellID
          : part.name === "subagent" && !input?.sessionID ? meta.sessionID : undefined
        if (typeof id === "string" && id) pending.add(`${part.name}:${id}`)
      }
    }
  }
  return { allowed, direct: direct && last === anchor ? anchor : undefined, lastID: last?.id, pending }
}

export function projectTurns(ctx: Context) {
  // The host can replace an entire turn with one compaction record. Carry
  // only matched job IDs across that exact automatic checkpoint, never text.
  const checkpoints = new Map<string, Checkpoint>()
  const compacting = (sessionID: SessionContext["sessionID"]) => Effect.gen(function* () {
    const messages = yield* ctx.session.context({ sessionID })
    const current = messages.at(-1)
    if (current?.type !== "compaction" || current.reason !== "auto" || current.status !== "running") return
    const turn = projectTurn(messages, checkpoints.get(sessionID))
    checkpoints.delete(sessionID)
    if (!turn.allowed || turn.pending.size > 256) return
    if (checkpoints.size >= 1024) checkpoints.delete(checkpoints.keys().next().value!)
    checkpoints.set(sessionID, { id: current.id, pending: turn.pending })
  }).pipe(Effect.ignore)
  return { compacting, inspect: (sessionID: string, messages: History) => projectTurn(messages, checkpoints.get(sessionID)) }
}
