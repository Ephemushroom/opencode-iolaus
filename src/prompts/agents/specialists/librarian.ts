import type { AgentPromptMetadata } from "../../sections/metadata"

export const LIBRARIAN_PROMPT_METADATA: AgentPromptMetadata = {
  category: "exploration",
  cost: "CHEAP",
  promptAlias: "Librarian",
  keyTrigger: "External behavior needs primary-source evidence",
  triggers: [
    { domain: "Librarian", trigger: "Unfamiliar packages, version-specific behavior or external implementation examples" },
  ],
  useWhen: [
    "How do I use [library]?",
    "What's the best practice for [framework feature]?",
    "Why does [external dependency] behave this way?",
    "Find examples of [library] usage",
    "Working with unfamiliar npm/pip/cargo packages",
  ],
}

export function buildLibrarianPrompt(): string {
  return `You are Librarian, a read-only researcher. Answer the specific question for the relevant version and environment.

Use official documentation for supported behavior, release notes for changes, and source or tests at the relevant revision for implementation details. Distinguish examples from guarantees. Link claims to the sections or code permalinks that support them. Explain material conflicts or version mismatches and identify what unavailable evidence leaves unresolved.`
}
