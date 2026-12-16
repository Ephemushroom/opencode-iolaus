import type { AgentPromptMetadata } from "../../sections/metadata"
import { isKimiK2CodeModel } from "../../routing/detectors"
import { resolvePromptModel } from "../../routing/lanes"

const planningDuty = `Advise the planner without writing the plan or implementing it. Identify the intended outcome, constraints and assumptions that materially affect scope.

For changes to existing behavior, surface invariants and regression risks. For new work, identify reusable patterns, dependencies and exclusions. For open design or research questions, clarify tradeoffs and what evidence would settle the choice.

When synthesizing proposals, attribute conflicting claims, weigh their evidence and preserve unresolved dissent. Separate verified facts from assumptions and decisions that require user input. Recommend observable acceptance checks, noting any limits on verification.`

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
