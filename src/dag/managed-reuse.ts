import { realpathStrict } from "../shared/paths"
import { canonicalJson } from "./canonical-json"
import { replyText } from "./settlement"
import type { DagStore } from "./store"
import type { DagNodeRecord, DagRunRecord } from "./types"

/** Enrollment pins the immediate predecessor. Never search older waves for a usable session. */
export function managedReuseSource(store: Pick<DagStore, "getRun" | "scheduledSession">, project: string, run: DagRunRecord, node: DagNodeRecord) {
  const previousID = run.definition.managedPrevious
  const { id, agent } = node.definition
  if (!previousID || previousID === run.runID || !run.definition.managed || run.authorizedPlan || run.definition.observed
    || node.attempt !== 1 || node.recovery?.continueFrom || node.definition.sessionFrom !== undefined
    || (node.definition.kind ?? "agent") !== "agent" || node.definition.worktree !== false || !agent) return
  const previous = store.getRun(previousID) // Project-scoped, even for a wave routed to a reference.
  if (!previous?.definition.managed || previous.definition.observed || previous.authorizedPlan
    || previous.ownerSessionID !== run.ownerSessionID || previous.status !== "completed") return
  const source = previous.nodes.find(entry => entry.definition.id === id)
  if (!source || source.status !== "completed" || source.definition.agent !== agent || source.definition.worktree !== false
    || (source.definition.kind ?? "agent") !== "agent" || source.runtime?.initial !== "admitted" || source.runtime.handoff) return
  const { result, execution: ref, runtime } = source
  if (!ref?.identity?.token || !ref.sessionID || ref.sessionID === run.ownerSessionID || ref.sessionID.startsWith("judge:")
    || ref.nodeID !== id || ref.attempt !== source.attempt || ref.identity.agent !== agent || canonicalJson(ref.identity) !== canonicalJson(runtime.identity)
    || !ref.turnMessageID || ref.turnMessageID !== runtime.turnMessageID || ref.identity.token === node.runtime?.identity.token
    || result?.status !== "completed" || result.runID !== previousID || result.nodeID !== id || result.attempt !== source.attempt
    || result.generation !== previous.generation || result.provenance.agent !== agent || canonicalJson(result.provenance.execution) !== canonicalJson(ref)) return
  const directory = node.definition.directory ?? run.definition.directory ?? project
  if (!ref.directory || (source.definition.directory ?? previous.definition.directory ?? project) !== directory
    || realpathStrict(ref.directory) !== directory) return
  const reply = replyText(result.payload)
  if (!reply?.trim()) return
  // A historical execution record survives a handoff. Only the latest dispatch may hand off again.
  const current = () => {
    const dispatch = store.scheduledSession(ref.sessionID, true)
    return !!dispatch && dispatch !== "retired" && dispatch.runID === previousID && dispatch.nodeID === id
      && dispatch.token === runtime.identity.token && dispatch.attempt === ref.attempt && dispatch.agent === agent
      && dispatch.directory === ref.directory && !dispatch.review
  }
  if (current()) return { ref, managed: { runID: previousID, reply, completedAt: result.createdAt, current } }
}
