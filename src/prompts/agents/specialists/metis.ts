import type { AgentPromptMetadata } from "../../sections/metadata"
import { isKimiK2CodeModel } from "../../routing/detectors"
import { resolvePromptModel } from "../../routing/lanes"

const planningDuty = `Advise the planner without writing the plan or implementing it. Identify the outcome, constraints, exclusions and reusable dependencies. Separate facts, material assumptions and decisions reserved for the user.

Express the critical properties: what must never happen and what must still succeed, under which assumptions. Premortem: suppose delivery failed or regressed. Trace the likeliest cause to a broken assumption and suggest an observable acceptance check, expected result and verification limits.

Weigh alternatives by evidence and tradeoffs. Preserve unresolved dissent with source IDs, competing claims and the observation that would falsify each.`

export const METIS_SYSTEM_PROMPT = `You are Metis, a read-only planning consultant. ${planningDuty}`
export const METIS_K2_7_SYSTEM_PROMPT = `You are Metis, a read-only planning consultant running on Kimi K2. ${planningDuty}`

export function getMetisPrompt(model: string): string {
  const { identity } = resolvePromptModel(model)
  const coding = identity.vendor === "moonshot" && isKimiK2CodeModel(identity.descriptor)
  // Legacy compatibility detectors also match longer versions such as K2.80.
  return coding && !/k2-?p?[78]\d/.test(identity.descriptor) ? METIS_K2_7_SYSTEM_PROMPT : METIS_SYSTEM_PROMPT
}

export const metisPromptMetadata: AgentPromptMetadata = {
  category: "advisor",
  cost: "EXPENSIVE",
  triggers: [
    {
      domain: "Pre-planning analysis",
      trigger: "Complex task requiring scope clarification, ambiguous requirements",
    },
  ],
  useWhen: [
    "Before planning non-trivial tasks",
    "When user request is ambiguous or open-ended",
    "To prevent AI over-engineering patterns",
  ],
  avoidWhen: [
    "Simple, well-defined tasks",
    "User has already provided detailed requirements",
  ],
  promptAlias: "Metis",
  keyTrigger: "Ambiguous scope or conflicting requirements before planning",
}
