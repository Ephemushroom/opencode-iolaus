import anthropic from "./anthropic.md" with { type: "text" }
import defaultPrompt from "./default.md" with { type: "text" }
import gemini from "./gemini.md" with { type: "text" }
import gpt from "./gpt.md" with { type: "text" }
import opus47 from "./opus-4-7.md" with { type: "text" }

export const atlasPromptVariants = {
  anthropic,
  "opus-4-7": opus47,
  gpt,
  gemini,
  default: defaultPrompt,
}
