import { Effect } from "effect"
import { DagValidationError } from "../dag/errors"
import type { DagNodeRecord, DagRunRecord } from "../dag/types"
import type { RoleRecord } from "./guard"
import { loadPlan } from "./plan"
import type { TierSource } from "./tier"

export function atlasTicketValid(role: RoleRecord | undefined, source: TierSource | undefined): boolean {
  if (role?.role !== "ticket" || !role.plan || source?.atlasPlan !== role.plan || !source.atlasPlanDirectory) return false
  try { return loadPlan(source.atlasPlanDirectory, role.plan).ok } catch { return false }
}

export function admitAtlasReply(run: DagRunRecord, node: DagNodeRecord, role: (sessionID: string) => RoleRecord | undefined, source: (sessionID: string) => Effect.Effect<TierSource, DagValidationError>): Effect.Effect<void, DagValidationError> {
  return Effect.gen(function* () {
    if (!run.authorizedPlan || node.definition.agent !== "atlas") return
    const sessionID = node.execution!.sessionID
    const current = role(sessionID)
    const caller = yield* source(sessionID)
    if (current?.plan !== run.authorizedPlan || !atlasTicketValid(current, caller))
      return yield* Effect.fail(new DagValidationError("Atlas ticket authorization is no longer valid"))
  })
}
