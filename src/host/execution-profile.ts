import type { AgentName, CategoryName } from "../prompts/catalog"
import type { ExecutionProfile } from "../prompts/native-bindings"
import type { RoleRecord } from "../roles/guard"
import { isTopLevel, type TierSession } from "../roles/tier"

/** Select prose only. Neither a prompt marker nor a profile grants capabilities. */
export function executionProfile(agent: AgentName | CategoryName, session: TierSession | undefined, role: RoleRecord | undefined,
  scheduled: boolean, owningPlan: boolean, review: boolean): ExecutionProfile {
  const top = !scheduled && session !== undefined && isTopLevel(session)
  if (agent === "atlas") {
    if (top && role?.role === "orchestrator") return "atlas-orchestrator"
    return !top && owningPlan && role?.role === "ticket" ? "atlas-ticket" : "atlas-unbound"
  }
  if (agent === "prometheus") return top ? "planner" : "flow-worker"
  if (role?.role === "planning") return "planning-consult"
  if (review || agent === "momus") return "reviewer"
  if (top && agent === "sisyphus") return "owner"
  if (top && agent === "hephaestus") return "goal-owner"
  if (scheduled) return "flow-worker"
  return top ? "specialist" : "native-worker"
}
