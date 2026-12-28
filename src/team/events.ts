import { Effect } from "effect"
import { canonicalProject } from "../shared/paths"

// A member's plugin may run in a different worktree. Publish via the owner's RPC
// location so a dashboard scoped to that checkout receives the invalidation.
type Notify = (sessionID: string) => Effect.Effect<void, unknown>
const key = Symbol.for("iolaus.team.publishers.v1")
const shared: typeof globalThis & { [key]?: Map<string, Notify> } = globalThis
const publishers = shared[key] ??= new Map()

export function registerTeamPublisher(database: string, directory: string, notify: Notify) {
  const db = canonicalProject(database)
  const address = (project: string) => JSON.stringify([db, project])
  const local = address(canonicalProject(directory))
  publishers.set(local, notify)
  return {
    close() { if (publishers.get(local) === notify) publishers.delete(local) },
    emit: (owner: string, project?: string) => publishers.get(project ? address(project) : local)?.(owner) ?? Effect.void,
  }
}
