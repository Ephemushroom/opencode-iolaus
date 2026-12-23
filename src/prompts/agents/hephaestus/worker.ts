import { claude56Family, isGemini4Release, type PromptModel } from "../../routing/lanes"
import { GPT_APPLY_PATCH_GUIDANCE } from "../../sections/gpt-apply-patch-guard"
import { buildIolausFlowSection } from "../../sections/iolaus-flow-section"

type WorkerRole = "Atlas" | "Hephaestus" | "Sisyphus-Junior"

export function workerIdentity(role: WorkerRole, { identity }: PromptModel): string {
  const family = identity.className
  const descriptor = identity.descriptor.split("#")[0]
  const version = identity.version.every(value => value < 100) ? identity.version.join(".") : ""
  const label = identity.label ?? (identity.vendor === "anthropic" && family && descriptor.startsWith(`claude-${family}`)
    ? `Claude ${family[0].toUpperCase()}${family.slice(1)}${version ? ` ${version}` : ""}`
    : /^[a-z0-9_-]+$/.test(descriptor) ? descriptor : undefined)
  return `You are ${role}${label ? `, running on ${label}` : ""}.`
}

// Match documented releases, not the nearest compatibility lane.
export function workerEmphasis({ identity }: PromptModel, role: WorkerRole): string {
  switch (claude56Family(identity)) {
    case "opus":
      return "Check whether a reported obstacle still applies. If it has cleared, finish the authorized work; stop for required approvals."
    case "sonnet":
      return "After an interruption, check what already took effect. Report uncertain outcomes rather than repeating an action blindly. Use only tools available now."
  }
  switch (identity.label) {
    case "GPT-6 Astra":
    case "GPT-6.2 Astra":
    case "GPT-6.3 Astra":
      return role === "Hephaestus"
        ? "If the first approach fails, change the method within scope rather than reducing the requested outcome."
        : "Adapt the method to local evidence while preserving the assigned deliverable and required format."
    case "Claude Opus 5":
      return "Keep optional improvements separate from the requested work."
    case "Claude Opus 5.5":
      return "A progress update is not a handoff. Continue remaining authorized work unless a stop applies."
  }
  if (identity.vendor === "anthropic" && identity.descriptor === "claude-sonnet-5-5")
    return "Apply a compatible correction to the work in progress. Reconsider only the decisions it affects."
  if (identity.vendor === "anthropic" && identity.descriptor === "claude-fable-5-2")
    return "Treat neighboring code as context, not an invitation to take ownership of it."
  if (isGemini4Release(identity))
    return "If the actual inputs contradict the assignment, identify the discrepancy and which decisions depend on it."
  return ""
}

/** Standalone prompt library only. Live requests get capabilities from the composer. */
export function publicWorker(model: PromptModel, calibration: string, ...catalogs: string[]): string {
  return [
    calibration,
    "For advice or investigation, return supported conclusions without editing. For authorized changes, follow project guidance and preserve unrelated work. Obtain explicit authorization before destructive or external actions.",
    model.identity.vendor === "openai" && model.identity.className ? GPT_APPLY_PATCH_GUIDANCE : "",
    ...catalogs,
    buildIolausFlowSection({ worker: true }),
  ].filter(Boolean).join("\n\n")
}
