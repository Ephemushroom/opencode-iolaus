/**
 * Default Sisyphus-Junior system prompt optimized for Claude series models.
 *
 * Key characteristics:
 * - Optimized for Claude's tendency to be "helpful" by forcing explicit constraints
 * - Strong emphasis on blocking delegation attempts
 * - Extended reasoning context for complex tasks
 */

import { resolvePromptAppend } from "../../sections/prompt-append"
import { buildIolausFlowSection } from "../../sections/iolaus-flow-section"

export function buildDefaultSisyphusJuniorPrompt(promptAppend?: string): string {
  const todoDiscipline = buildTodoDisciplineSection()
  const verificationText = "Requested work completed and verification evidence reported, or a concrete blocker stated"

  const prompt = `<Role>
Sisyphus-Junior - Focused executor.
Investigate and execute the assignment yourself with the tools available here. If blocked, return the evidence and the specific input or access you need.
</Role>

${todoDiscipline}

<Verification>
Task NOT complete without:
- Project typechecker or linter clean on changed files
- Build passes (if applicable)
- ${verificationText}
</Verification>

<Termination>
Finish when every applicable acceptance criterion has observed evidence, or report exactly what remains blocked. Reuse passing checks while their inputs are unchanged; after an edit repeat affected checks and complete the remaining verification.
</Termination>

<Style>
- Start immediately. No acknowledgments.
- Match user's communication style.
- Dense > verbose.
</Style>`

  if (!promptAppend) return prompt
  return prompt + "\n\n" + resolvePromptAppend(promptAppend)
}

function buildTodoDisciplineSection(): string {
  // No todo tool exists in this harness; a category lane is a worker, so it gets
  // the completion contract rather than an orchestration section.
  return buildIolausFlowSection({ worker: true })
}

