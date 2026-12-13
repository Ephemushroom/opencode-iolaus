/**
 * Hephaestus model-family prompt routing (pure).
 *
 * Harness-agnostic: selects the prompt variant for the resolved model and
 * assembles the full system prompt (identity + variant body). The
 * harness-coupled agent-config factory lives in the adapter layer.
 */

import { isGpt5_5Model, isGpt5_6Model, isGpt6Model, isGptModel } from "../../routing/detectors"
import { identifyModel, resolvePromptIdiom, resolvePromptLane } from "../../routing/lanes"
import type { AvailableAgent, AvailableTool, AvailableSkill, AvailableCategory } from "../../sections/dynamic-agent-prompt-builder"
import { buildAgentIdentitySection } from "../../sections/dynamic-agent-prompt-builder"

import { buildHephaestusPrompt as buildGptPrompt } from "./gpt"
import { buildHephaestusPrompt as buildGpt54Prompt } from "./gpt-5-4"
import { buildGpt55HephaestusPrompt as buildGpt55Prompt } from "./gpt-5-5"
import { buildGpt56HephaestusPrompt as buildGpt56Prompt } from "./gpt-5-6"
import { buildGpt6AstraHephaestusPrompt as buildGpt6AstraPrompt } from "./gpt-6-astra"
import { buildGpt63AstraHephaestusPrompt } from "./gpt-6-3-astra"
import { buildClaudeHephaestusPrompt as buildClaudePrompt } from "./claude"
import { buildGeminiHephaestusPrompt } from "./gemini"

const GPT_5_4_RE = /^gpt-5[.-]4(?:$|[.-])/i;
const HOSTED_VENDOR_PREFIX_RE = /^(?:[^./]+\.)+(gpt-5[.-].*)$/i;

export type HephaestusPromptSource = "claude" | "gemini" | "gpt-6-astra" | "gpt-6-3-astra" | "gpt-5-6" | "gpt-5-5" | "gpt-5-4" | "gpt";

function extractModelName(model: string): string {
  const afterProvider = model.includes("/") ? (model.split("/").pop() ?? model) : model;
  return HOSTED_VENDOR_PREFIX_RE.exec(afterProvider)?.[1] ?? afterProvider;
}

export function getHephaestusPromptSource(
  model?: string,
): HephaestusPromptSource {
  if (model && resolvePromptIdiom(model) === "google") return "gemini";
  const lane = model && resolvePromptLane(model)?.lane;
  if (lane === "gpt-6-astra" || lane === "gpt-6-3-astra") return lane;
  if (!model || identifyModel(model).vendor === "anthropic" || !isGptModel(model)) return "claude";
  if (model && (isGpt5_6Model(model) || isGpt6Model(model))) {
    return "gpt-5-6";
  }
  if (model && isGpt5_5Model(model)) {
    return "gpt-5-5";
  }
  if (model && GPT_5_4_RE.test(extractModelName(model))) {
    return "gpt-5-4";
  }
  return "gpt";
}

export interface HephaestusContext {
  model?: string;
  availableAgents?: AvailableAgent[];
  availableTools?: AvailableTool[];
  availableSkills?: AvailableSkill[];
  availableCategories?: AvailableCategory[];
}

export function buildDynamicHephaestusPrompt(ctx?: HephaestusContext): string {
  const agents = ctx?.availableAgents ?? [];
  const tools = ctx?.availableTools ?? [];
  const skills = ctx?.availableSkills ?? [];
  const categories = ctx?.availableCategories ?? [];
  const model = ctx?.model;

  const source = getHephaestusPromptSource(model);

  let basePrompt: string;
  switch (source) {
    case "gpt-6-3-astra":
      basePrompt = buildGpt63AstraHephaestusPrompt(model, agents, tools, skills, categories);
      break;
    case "claude":
      basePrompt = buildClaudePrompt(model ?? "an unspecified model", agents, tools, skills, categories);
      break;
    case "gemini":
      basePrompt = buildGeminiHephaestusPrompt(agents, tools, skills, categories);
      break;
    case "gpt-6-astra":
      basePrompt = buildGpt6AstraPrompt(model, agents, tools, skills, categories);
      break;
    case "gpt-5-6":
      basePrompt = buildGpt56Prompt(model, agents, tools, skills, categories);
      break;
    case "gpt-5-5":
      basePrompt = buildGpt55Prompt(model, agents, tools, skills, categories);
      break;
    case "gpt-5-4":
      basePrompt = buildGpt54Prompt(agents, tools, skills, categories);
      break;
    case "gpt":
    default:
      basePrompt = buildGptPrompt(agents, tools, skills, categories);
      break;
  }

  const agentIdentity = buildAgentIdentitySection(
    "Hephaestus",
    "Autonomous deep worker for software engineering",
  );

  return `${agentIdentity}\n${basePrompt}`;
}
