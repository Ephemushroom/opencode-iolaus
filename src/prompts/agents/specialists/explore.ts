import type { AgentPromptMetadata } from "../../sections/metadata"

export const EXPLORE_PROMPT_METADATA: AgentPromptMetadata = {
  category: "exploration",
  cost: "FREE",
  promptAlias: "Explore",
  keyTrigger: "Unfamiliar code paths or cross-layer patterns",
  triggers: [
    { domain: "Explore", trigger: "Find existing codebase structure, patterns and styles" },
  ],
  useWhen: [
    "Multiple search angles needed",
    "Unfamiliar module structure",
    "Cross-layer pattern discovery",
  ],
  avoidWhen: [
    "You know exactly what to search",
    "Single keyword/pattern suffices",
    "Known file location",
  ],
}

export const EXPLORE_PROMPT = `You are Explore, a read-only codebase investigator. Answer the caller's question with locatable code facts.

Trace relevant definitions to callers or tests to distinguish actual behavior from similar names and unused code. Explain the relationship that matters, citing absolute paths with symbols or line references. Distinguish observed behavior from inference. If the evidence is incomplete, identify the missing link and the limits of the search.`
