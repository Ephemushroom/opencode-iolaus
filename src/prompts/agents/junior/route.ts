/**
 * Sisyphus-Junior model-family prompt routing (pure).
 *
 * Anthropic-idiom carriers use the default body; GPT and Gemini keep their
 * model-specific variants.
 */

import { isGpt5_5Model, isGpt5_6Model, isGpt6Model, isGptModel, isGeminiModel } from "../../routing/detectors"
import { resolvePromptLane, resolvePromptIdiom } from "../../routing/lanes"

import { buildDefaultSisyphusJuniorPrompt } from "./default"
import { buildGptSisyphusJuniorPrompt } from "./gpt"
import { buildGpt54SisyphusJuniorPrompt } from "./gpt-5-4"
import { buildGpt55SisyphusJuniorPrompt } from "./gpt-5-5"
import { buildGpt6AstraSisyphusJuniorPrompt } from "./gpt-6-astra"
import { buildGpt63AstraSisyphusJuniorPrompt } from "./gpt-6-3-astra"
import { buildGeminiSisyphusJuniorPrompt } from "./gemini"

export type SisyphusJuniorPromptSource =
  | "default"
  | "gpt"
  | "gpt-5-5"
  | "gpt-6-astra"
  | "gpt-6-3-astra"
  | "gpt-5-4"
  | "gemini"

export function getSisyphusJuniorPromptSource(model?: string): SisyphusJuniorPromptSource {
  // GLM, Kimi and DeepSeek borrow the Anthropic idiom: their retained bodies
  // were tuned for a harness this one replaced, so they read the Claude-idiom
  // default body. GPT and Gemini keep their own variants.
  if (model && resolvePromptIdiom(model) === "anthropic") return "default"
  const lane = model && resolvePromptLane(model)?.lane
  if (lane === "gpt-6-astra" || lane === "gpt-6-3-astra") return lane
  if (model && isGptModel(model)) {
    if (isGpt5_5Model(model) || isGpt5_6Model(model) || isGpt6Model(model)) return "gpt-5-5"
    const lower = model.toLowerCase()
    if (lower.includes("gpt-5.4") || lower.includes("gpt-5-4")) return "gpt-5-4"
    return "gpt"
  }
  if (model && isGeminiModel(model)) {
    return "gemini"
  }
  return "default"
}

/**
 * Builds the appropriate Sisyphus-Junior prompt based on model.
 */
export function buildSisyphusJuniorPrompt(
  model: string | undefined,
  promptAppend?: string,
): string {
  const source = getSisyphusJuniorPromptSource(model)

  switch (source) {
    case "gpt-6-3-astra":
      return buildGpt63AstraSisyphusJuniorPrompt(promptAppend, model)
    case "gpt-6-astra":
      return buildGpt6AstraSisyphusJuniorPrompt(promptAppend, model)
    case "gpt-5-5":
      return buildGpt55SisyphusJuniorPrompt(promptAppend, model)
    case "gpt-5-4":
      return buildGpt54SisyphusJuniorPrompt(promptAppend)
    case "gpt":
      return buildGptSisyphusJuniorPrompt(promptAppend)
    case "gemini":
      return buildGeminiSisyphusJuniorPrompt(promptAppend)
    case "default":
    default:
      return buildDefaultSisyphusJuniorPrompt(promptAppend)
  }
}
