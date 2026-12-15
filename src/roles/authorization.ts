import { Effect } from "effect"
import { statSync } from "node:fs"
import { HIDDEN_PLANS } from "../config/plan-root"
import { DagValidationError } from "../dag/errors"
import type { DagNodeRecord, DagRunRecord, PlanTargetManifest } from "../dag/types"
import { inspectRepository, inspectWorktreeAt } from "../homerepo/git"
import { canonicalTargetPath } from "../shared/paths"
import type { HomeRepoStore } from "../state/home-repo-store"
import type { RoleRecord } from "./guard"
import { loadPlan } from "./plan"
import type { TierSource } from "./tier"

export type { PlanTargetManifest } from "../dag/types"

export function verifyPlanTargets(plan: string, directory: string, manifests: readonly PlanTargetManifest[], liveInspector = inspectWorktreeAt, store?: HomeRepoStore, preparing = false): boolean {
  try {
    const loaded = loadPlan(directory, plan)
    if (!loaded.ok) return false
    const tickets = new Map(loaded.plan.tickets.map((ticket) => [ticket.id, ticket]))
    for (const manifest of manifests) {
      if (loaded.plan.spec !== `${manifest.planRoot ?? HIDDEN_PLANS}/${plan}/spec.md`) return false
      for (const id of manifest.ticketIDs) {
        const expected = manifest.selectors[id], ticket = tickets.get(id)
        if (!ticket || ticket.repo !== expected?.repo || ticket.baseRef !== expected?.baseRef || ticket.worktree?.kind !== expected?.worktree?.kind || ticket.worktree?.value !== expected?.worktree?.value) return false
        if (ticket.worktree?.kind === "path" && canonicalTargetPath(ticket.worktree.value) !== manifest.directory) return false
        tickets.delete(id)
      }
      if (manifest.ownership === "current" && !manifest.worktreeGitDir && manifest.commonDir === manifest.directory) {
        if (!statSync(manifest.directory).isDirectory() || canonicalTargetPath(manifest.directory) !== manifest.directory || inspectRepository(manifest.directory)) return false
        continue
      }
      const requireClean = preparing && manifest.ownership === "borrowed"
      const live = liveInspector(manifest.directory, requireClean)
      if (manifest.workingDirectory && (canonicalTargetPath(manifest.workingDirectory) !== manifest.workingDirectory || inspectRepository(manifest.workingDirectory)?.topLevel !== manifest.directory)) return false
      if (!live || live.commonDir !== manifest.commonDir || live.topLevel !== manifest.directory || live.branch !== manifest.branch
        || (manifest.ownership !== "current" && (live.detached || live.role !== "linked")) || (manifest.worktreeGitDir && live.worktreeGitDir !== manifest.worktreeGitDir)) return false
      if (requireClean && (live.dirtyCount !== 0 || live.headOid !== manifest.reviewBaseOid)) return false
      if (manifest.ownership === "created" && manifest.creationID && store) {
        const receipt = store.getCreationByPath(manifest.directory)
        if (!receipt || receipt.phase !== "created" || receipt.ownerKind !== "plan" || receipt.ownerKey !== manifest.claimID || receipt.creationID !== manifest.creationID || receipt.commonDir !== manifest.commonDir
          || receipt.branch !== manifest.branch || receipt.worktreeGitDir !== live.worktreeGitDir || receipt.requestedBaseRef !== manifest.baseRef || receipt.baseOid !== manifest.reviewBaseOid) return false
      }
    }
    return tickets.size === 0
  } catch { return false }
}

export function atlasTicketValid(role: RoleRecord | undefined, source: TierSource | undefined, store?: HomeRepoStore): boolean {
  if (role?.role !== "ticket" || !role.plan || source?.atlasPlan !== role.plan || !source.atlasPlanDirectory) return false
  if (source.atlasTargets?.length) return verifyPlanTargets(role.plan, source.atlasPlanDirectory, source.atlasTargets, inspectWorktreeAt, store)
  const loaded = loadPlan(source.atlasPlanDirectory, role.plan)
  return loaded.ok && loaded.plan.spec === `${HIDDEN_PLANS}/${role.plan}/spec.md`
}

export function admitAtlasReply(run: DagRunRecord, node: DagNodeRecord, role: (sessionID: string) => RoleRecord | undefined, source: (sessionID: string) => Effect.Effect<TierSource, DagValidationError>, store?: HomeRepoStore): Effect.Effect<void, DagValidationError> {
  return Effect.gen(function* () {
    if (!run.authorizedPlan || node.definition.agent !== "atlas") return
    const sessionID = node.execution!.sessionID
    const current = role(sessionID)
    const caller = yield* source(sessionID)
    if (current?.plan !== run.authorizedPlan || !atlasTicketValid(current, caller, store))
      return yield* Effect.fail(new DagValidationError("Atlas ticket authorization is no longer valid"))
  })
}
