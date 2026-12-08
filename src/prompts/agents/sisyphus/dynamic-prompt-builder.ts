import type {
  AvailableAgent,
  AvailableCategory,
  AvailableSkill,
  AvailableTool,
} from "../../sections/dynamic-agent-prompt-builder"
import { renderExecutionSections } from "./dynamic-prompt-execution"
import { renderExplorationSection } from "./dynamic-prompt-exploration"
import { renderRoleAndIntentSections } from "./dynamic-prompt-role"
import { buildSisyphusDynamicPromptSections } from "./dynamic-prompt-sections"
import { renderToneAndConstraintsSection } from "./dynamic-prompt-style"

export function buildSisyphusDynamicPromptContent(
  model: string,
  availableAgents: AvailableAgent[],
  availableTools: AvailableTool[],
  availableSkills: AvailableSkill[],
  availableCategories: AvailableCategory[],
): string {
  const sections = buildSisyphusDynamicPromptSections(model, availableAgents, availableTools, availableSkills, availableCategories);

  return `${renderRoleAndIntentSections(sections)}

${renderExplorationSection(sections)}

${renderExecutionSections(sections)}

${renderToneAndConstraintsSection(sections)}`;
}
