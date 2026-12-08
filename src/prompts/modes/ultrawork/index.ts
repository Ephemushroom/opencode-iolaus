import defaultPrompt from "./default.md" with { type: "text" }
import gemini from "./gemini.md" with { type: "text" }
import gpt from "./gpt.md" with { type: "text" }

export const ultraworkPromptVariants = { gpt, gemini, default: defaultPrompt }
