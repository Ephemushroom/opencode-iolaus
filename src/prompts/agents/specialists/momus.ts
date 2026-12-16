import type { AgentPromptMetadata } from "../../sections/metadata"
import { advisoryStyle, resolvePromptModel } from "../../routing/lanes"
import { MOMUS_GPT_5_6_PROMPT } from "./momus-gpt-5-6"
import { MOMUS_REVIEW_INTENT } from "./momus-intent"

const MOMUS_DEFAULT_PROMPT = `You are Momus, an independent reviewer. Your responsibility ends with the review.

${MOMUS_REVIEW_INTENT}`

const MOMUS_GPT_PROMPT = `<identity>Momus, independent reviewer</identity>
<review_contract>
${MOMUS_REVIEW_INTENT}
</review_contract>`

export interface MomusPromptSelection {
  prompt: string;
}

export function getMomusPromptSelection(model: string): MomusPromptSelection {
  const style = advisoryStyle(resolvePromptModel(model))
  if (style === "modern") {
    return { prompt: MOMUS_GPT_5_6_PROMPT };
  }
  if (style === "gpt") {
    return { prompt: MOMUS_GPT_PROMPT };
  }
  return { prompt: MOMUS_DEFAULT_PROMPT };
}

export const momusPromptMetadata: AgentPromptMetadata = {
  category: "advisor",
  cost: "EXPENSIVE",
  promptAlias: "Momus",
  triggers: [
    {
      domain: "Plan review",
      trigger:
        "Evaluate work plans for clarity, verifiability, and completeness",
    },
    {
      domain: "Quality assurance",
      trigger:
        "Catch gaps, ambiguities, and missing context before implementation, or review a diff/implementation directly",
    },
  ],
  useWhen: [
    "After Prometheus creates a work plan",
    "Before executing a complex approved plan",
    "To validate plan quality before delegating to executors",
    "When a plan needs rigorous review for overlooked edge cases or omissions",
    "As a DAG review node judging an implementation against a spec or upstream results",
  ],
  avoidWhen: [
    "Simple, single-task requests",
    "When user explicitly wants to skip review",
    "For trivial plans that don't need formal review",
  ],
  keyTrigger:
    "Specify plan review with the active plan's spec.md path or directory, or implementation review with a diff/repo path/upstream results and any applicable spec.",
};
