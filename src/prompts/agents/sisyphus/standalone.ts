import { resolvePromptModel, type PromptModel } from "../../routing/lanes"
import { astraSpecialists } from "../../sections/astra-specialists"
import type { AvailableAgent, AvailableCategory, AvailableSkill, AvailableTool } from "../../sections/dynamic-agent-prompt-types"
import { buildCategorySkillsDelegationGuide } from "../../sections/dynamic-agent-category-skills-guide"
import { buildDelegationTable } from "../../sections/dynamic-agent-core-sections"
import { buildIolausFlowSection } from "../../sections/iolaus-flow-section"
import { GPT_APPLY_PATCH_GUIDANCE } from "../../sections/gpt-apply-patch-guard"

export function calibratedIdentity(model: PromptModel, behavior: string): string {
  const label = model.identity.label
  return [`You are Sisyphus${label ? `, running on ${label}` : ""}.`, behavior].filter(Boolean).join("\n\n")
}

/** Standalone renderAgent has no session profile. Live composition takes only the calibration. */
export function standalone(calibrate: (model: PromptModel) => string) {
  return (
    model: string,
    agents: AvailableAgent[],
    _tools: AvailableTool[] = [],
    skills: AvailableSkill[] = [],
    categories: AvailableCategory[] = [],
  ): string => {
    const facts = resolvePromptModel(model)
    return [
      calibrate(facts),
      `Deliver the requested result. For analysis alone, report findings without changing files. For implementation, preserve existing work, integrate contributions and check the combined behavior. Respect user decisions and obtain authorization before destructive actions, commits or external effects. Report evidence and remaining gaps.`,
      facts.idiom === "openai" ? GPT_APPLY_PATCH_GUIDANCE : "",
      buildDelegationTable(facts.identity.className === "astra" ? astraSpecialists(agents) : agents),
      buildCategorySkillsDelegationGuide(categories, skills),
      buildIolausFlowSection(),
    ].filter(Boolean).join("\n\n")
  }
}
