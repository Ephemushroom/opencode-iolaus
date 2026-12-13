import { buildClaudeFable5SisyphusPrompt } from "./claude-fable-5"
import { buildClaudeOpus47SisyphusPrompt } from "./claude-opus-4-7"
import { buildClaudeOpus48SisyphusPrompt } from "./claude-opus-4-8"
import { buildClaudeOpus5SisyphusPrompt } from "./claude-opus-5"
import { buildClaudeOpus55SisyphusPrompt } from "./claude-opus-5-5"
import { buildFallbackSisyphusPrompt } from "./dynamic-prompt"
import { buildGeminiSisyphusPrompt } from "./gemini"
import { buildGpt54SisyphusPrompt } from "./gpt-5-4"
import { buildGpt55SisyphusPrompt } from "./gpt-5-5"
import { buildGpt6AstraSisyphusPrompt } from "./gpt-6-astra"
import { buildGpt63AstraSisyphusPrompt } from "./gpt-6-3-astra"
import { buildGrok4SisyphusPrompt } from "./grok-4"
import { isGptNativeSisyphusModel, isGrok45Model, isGrok46Model } from "../../routing/detectors"
import type { AvailableAgent, AvailableCategory, AvailableSkill, AvailableTool } from "../../sections/dynamic-agent-prompt-types"
import { identifyModel, resolvePromptIdiom, resolvePromptLane } from "../../routing/lanes"

type Builder = (
  model: string,
  agents: AvailableAgent[],
  tools: AvailableTool[],
  skills: AvailableSkill[],
  categories: AvailableCategory[],
) => string

/**
 * Table-routed variants. A lane here is chosen by `resolvePromptLane`, which
 * knows vendor, class and version, so two releases of one class get their own
 * prompt (`claude-opus-5` vs `claude-opus-5-5`) and a new model resolves to the
 * nearest version inside its own class instead of landing on the generic body.
 */
const LANE_BUILDERS: Readonly<Record<string, Builder>> = {
  "claude-opus-4-7": buildClaudeOpus47SisyphusPrompt,
  "claude-opus-4-8": buildClaudeOpus48SisyphusPrompt,
  "claude-opus-5": buildClaudeOpus5SisyphusPrompt,
  "claude-opus-5-5": buildClaudeOpus55SisyphusPrompt,
  "claude-fable-5": buildClaudeFable5SisyphusPrompt,
  "gpt-6-astra": buildGpt6AstraSisyphusPrompt,
  "gpt-6-3-astra": buildGpt63AstraSisyphusPrompt,
  "gpt-5-4": buildGpt54SisyphusPrompt,
  "gpt-5-5": buildGpt55SisyphusPrompt,
}

/**
 * Builds the Sisyphus system prompt for a resolved model.
 *
 * Order: the table first (Anthropic and OpenAI classes). A model the table does
 * not name is addressed in its idiom: GLM, Kimi and DeepSeek currently borrow the
 * Anthropic body, so they get the same Claude-shaped prompt as an Opus model
 * instead of their own retained variant. Grok and native GPT models keep their
 * own bodies; anything unrecognised gets the generic one.
 */
export function buildSisyphusPromptForModel(
  model: string,
  availableAgents: AvailableAgent[],
  availableTools: AvailableTool[],
  availableSkills: AvailableSkill[],
  availableCategories: AvailableCategory[],
): string {
  const build = (builder: Builder) => builder(model, availableAgents, availableTools, availableSkills, availableCategories)
  const lane = resolvePromptLane(model)
  if (lane) return build(LANE_BUILDERS[lane.lane] ?? buildGpt55SisyphusPrompt)
  const idiom = resolvePromptIdiom(model)
  if (idiom === "google") return build(buildGeminiSisyphusPrompt)
  // Borrowing is only for non-Anthropic vendors. An Anthropic model the table
  // does not name (Sonnet, Haiku) keeps the generic body: the Opus 5 body carries
  // Opus-specific tuning and a self-knowledge block that would name the wrong model.
  if (idiom === "anthropic" && identifyModel(model).vendor !== "anthropic") return build(buildClaudeOpus5SisyphusPrompt)
  if (isGrok45Model(model) || isGrok46Model(model)) return build(buildGrok4SisyphusPrompt)
  if (isGptNativeSisyphusModel(model)) return build(buildGpt54SisyphusPrompt)
  return build(buildFallbackSisyphusPrompt)
}
