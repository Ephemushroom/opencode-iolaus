import { SessionID } from "@opencode/schema/session-id"
import type { Session } from "@opencode/schema/session"
import { Effect } from "effect"
import type { DagController, DagControllerOptions, SessionAssignment } from "../dag/controller"
import type { SessionReservation } from "../dag/runner"
import { PRIMARY_AGENTS, type AgentName } from "../prompts/catalog"
import { canonicalProject } from "../shared/paths"

type Mode = SessionReservation["memoryPolicy"]
type Resolver = (session: Session.Info) => Mode | undefined | Promise<Mode | undefined>
const key = Symbol.for("opencode.session-memory-policy.v1")
const host: typeof globalThis & { [key]?: Set<Resolver> } = globalThis
const isolated = new Set(["explore", "librarian", "quick", "momus"])

function childMode(agent?: string, review = false): Mode {
  if (review || !agent || isolated.has(agent)) return "isolated"
  return PRIMARY_AGENTS.has(agent as AgentName) ? "inherit" : "read-only"
}

export function createSessionMemoryPolicy(location: { directory: string; workspaceID?: string }) {
  const project = canonicalProject(location.directory)
  // session.created can be observed before create returns. Reserve a real SDK ID for
  // that interval only; a copied token or a fork cannot claim the reservation.
  const pending = new Map<string, SessionAssignment>()
  const reserveSession: NonNullable<DagControllerOptions["reserveSession"]> = (assignment, existingID) => {
    const id = SessionID.create()
    return {
      id, memoryPolicy: childMode(assignment.agent, assignment.review),
      bind(directory) {
        const dispatch = { ...assignment, directory }
        pending.set(id, dispatch)
        if (existingID) pending.set(existingID, dispatch)
      },
      release() {
        pending.delete(id)
        if (existingID && pending.get(existingID)?.token === assignment.token) pending.delete(existingID)
      },
    }
  }

  function register(controller: Pick<DagController, "sessionAssignment">) {
    let active = true
    const resolve = (session: Session.Info): Mode | undefined => {
      if (!active || !session.id || session.location?.workspaceID !== location.workspaceID) return undefined
      const native = typeof session.parentID === "string" && !!session.parentID.trim()
      const metadata = session.metadata
      const hint = typeof metadata?.iolaus_dag_run === "string" ? metadata.iolaus_dag_run : undefined
      const starting = pending.get(session.id)
      let recognized = !!starting
      try {
        const directory = canonicalProject(session.location.directory)
        const local = directory === project
        const ordinary = local ? (native ? childMode(session.agent) : "inherit") : undefined
        if (session.fork) return ordinary
        // The dispatcher also covers its own remote checkouts. The destination
        // instance can verify the same record even if the dispatcher unloaded.
        const assignment = starting ?? controller.sessionAssignment(session.id, local, hint)
        if (!assignment) return ordinary
        recognized = true
        if (assignment === "retired" || canonicalProject(assignment.directory) !== directory
          || assignment.agent !== session.agent || assignment.runID !== metadata?.iolaus_dag_run
          || assignment.nodeID !== metadata.iolaus_dag_node || assignment.attempt !== metadata.iolaus_dag_attempt
          || assignment.token !== metadata.iolaus_execution_token) return "isolated"
        return childMode(assignment.agent, assignment.review)
      } catch {
        if (recognized || native || hint || metadata?.iolaus_dag_node !== undefined) return "isolated"
        return undefined
      }
    }
    return Effect.acquireRelease(Effect.sync(() => {
      const resolvers = host[key] ??= new Set<Resolver>()
      if (!(resolvers instanceof Set)) return undefined
      resolvers.add(resolve)
      return resolvers
    }), resolvers => Effect.sync(() => {
      active = false
      resolvers?.delete(resolve)
      pending.clear()
    }))
  }
  return { reserveSession, register }
}
