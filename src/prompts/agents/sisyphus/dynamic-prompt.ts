import type {
  AvailableAgent,
  AvailableCategory,
  AvailableSkill,
  AvailableTool,
} from "../../sections/dynamic-agent-prompt-builder"
import { buildSisyphusDynamicPromptContent } from "./dynamic-prompt-builder"

export function buildDynamicSisyphusPrompt(
  model: string,
  availableAgents: AvailableAgent[],
  availableTools: AvailableTool[] = [],
  availableSkills: AvailableSkill[] = [],
  availableCategories: AvailableCategory[] = [],
): string {
  return buildSisyphusDynamicPromptContent(model, availableAgents, availableTools, availableSkills, availableCategories);
}

export function buildFallbackSisyphusPrompt(
  model: string,
  agents: AvailableAgent[],
  tools: AvailableTool[],
  skills: AvailableSkill[],
  categories: AvailableCategory[],
): string {
  return buildDynamicSisyphusPrompt(model, agents, tools, skills, categories);
}
