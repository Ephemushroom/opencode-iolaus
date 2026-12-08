import {
  buildAgentIdentitySection,
  buildAntiPatternsSection,
  buildCategorySkillsDelegationGuide,
  buildDelegationTable,
  buildExploreSection,
  buildHardBlocksSection,
  buildKeyTriggersSection,
  buildLibrarianSection,
  buildNonClaudePlannerSection,
  buildOracleSection,
  buildParallelDelegationSection,
  buildToolSelectionTable,
} from "../../sections/dynamic-agent-prompt-builder"
import type {
  AvailableAgent,
  AvailableCategory,
  AvailableSkill,
  AvailableTool,
} from "../../sections/dynamic-agent-prompt-builder"
import { buildTaskManagementSection } from "../../sections/task-management"

export interface SisyphusDynamicPromptSections {
  readonly agentIdentity: string;
  readonly antiPatterns: string;
  readonly categorySkillsGuide: string;
  readonly delegationTable: string;
  readonly exploreSection: string;
  readonly hardBlocks: string;
  readonly keyTriggers: string;
  readonly librarianSection: string;
  readonly nonClaudePlannerSection: string;
  readonly oracleSection: string;
  readonly parallelDelegationSection: string;
  readonly taskManagementSection: string;
  readonly toolSelection: string;
}

export function buildSisyphusDynamicPromptSections(
  model: string,
  availableAgents: AvailableAgent[],
  availableTools: AvailableTool[],
  availableSkills: AvailableSkill[],
  availableCategories: AvailableCategory[],
): SisyphusDynamicPromptSections {
  return {
    agentIdentity: buildAgentIdentitySection(
      "Sisyphus",
      "Powerful AI Agent with orchestration capabilities",
    ),
    antiPatterns: buildAntiPatternsSection(),
    categorySkillsGuide: buildCategorySkillsDelegationGuide(
      availableCategories,
      availableSkills,
    ),
    delegationTable: buildDelegationTable(availableAgents),
    exploreSection: buildExploreSection(availableAgents),
    hardBlocks: buildHardBlocksSection(),
    keyTriggers: buildKeyTriggersSection(availableAgents, availableSkills),
    librarianSection: buildLibrarianSection(availableAgents),
    nonClaudePlannerSection: buildNonClaudePlannerSection(model),
    oracleSection: buildOracleSection(availableAgents),
    parallelDelegationSection: buildParallelDelegationSection(model, availableCategories),
    taskManagementSection: buildTaskManagementSection(),
    toolSelection: buildToolSelectionTable(availableAgents, availableTools, availableSkills),
  };
}
