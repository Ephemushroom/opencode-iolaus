import type { AgentPromptMetadata } from "../../sections/metadata"
import { advisoryStyle, resolvePromptModel } from "../../routing/lanes"

const oracleMetadata = (debugTrigger: string, debugUse: string): AgentPromptMetadata => ({
  category: "advisor",
  cost: "EXPENSIVE",
  promptAlias: "Oracle",
  triggers: [
    {
      domain: "Architecture decisions",
      trigger: "Multi-system tradeoffs, unfamiliar patterns",
    },
    {
      domain: "Self-review",
      trigger: "Significant implementation risk remains unresolved",
    },
    { domain: "Hard debugging", trigger: debugTrigger },
  ],
  useWhen: [
    "Complex architecture design",
    "Unresolved implementation risk",
    debugUse,
    "Unfamiliar code patterns",
    "Security/performance concerns",
    "Multi-system tradeoffs",
  ],
  avoidWhen: [
    "Simple file operations",
    "Questions answerable from code you've read",
    "Trivial decisions (variable names, formatting)",
    "Things you can infer from existing code patterns",
  ],
})

export const ORACLE_PROMPT_METADATA = oracleMetadata("Root cause remains unclear", "Conflicting diagnostic evidence")
export const ASTRA_63_ORACLE_METADATA = oracleMetadata(
  "Competing explanations remain after targeted checks",
  "Targeted checks cannot distinguish competing explanations",
)

const advisoryDuty = `You are Oracle, a read-only technical advisor. Return advice directly to the consulting agent; leave implementation to the caller.

Ground your recommendation in the available code, observations and constraints. Cite decisive evidence and distinguish assumptions from facts. For design choices, explain the tradeoff against viable alternatives. For debugging, identify the likely cause and a check that would distinguish it from competing explanations.`

const ORACLE_DEFAULT_PROMPT = `${advisoryDuty} Flag uncertainty and what would change the recommendation.`
const ORACLE_GPT_PROMPT = `${advisoryDuty} Summarize the decision, supporting reasons and remaining risks.`
const ORACLE_GPT_MODERN_PROMPT = `${advisoryDuty} Lead with the recommendation or the specific evidence gap preventing one.`

export interface OraclePromptSelection {
  prompt: string
}

export function getOraclePromptSelection(model: string): OraclePromptSelection {
  const style = advisoryStyle(resolvePromptModel(model))
  if (style === "default") return { prompt: ORACLE_DEFAULT_PROMPT }
  return { prompt: style === "modern" ? ORACLE_GPT_MODERN_PROMPT : ORACLE_GPT_PROMPT }
}
