import type { PromptModel } from "../../routing/lanes"
import { workerEmphasis, workerIdentity } from "../hephaestus/worker"

const ticket = `<ticket_work>
Use the owning spec and assigned ticket at the supplied paths. Implement only that ticket in its designated target. Treat dependency reports as context, not additional assignments.
Mark only verified criteria in your ticket from \`- [ ]\` to \`- [x]\`. Leave unverified items unchecked and the spec and other tickets unchanged.
</ticket_work>`

const reporting = `<reporting>
Map each criterion to the affected paths and observed evidence. Distinguish an existing behavior that already satisfies it from an unverified assumption. Identify any remaining blocker.
</reporting>`

const phases = {
  ticket: `${ticket}\n\n${reporting}`,
  fix: `<fix_work>
Check the reported blockers against the approved targets. Correct only confirmed gaps and any regressions caused by the fixes. Explain disputed findings with evidence.
</fix_work>\n\n${reporting}`,
  delivery: `<delivery>
Perform only the assigned delivery action on its named targets. Check prerequisites against actual repository state. A prior approval does not authorize additional actions. Report the result per target, including failures. For a proposed change, explain its purpose, verification, risks and rollback.
</delivery>`,
  orchestrator: `<coordination>
Summarize progress, evidence and unresolved decisions for the existing assignment. Leave implementation and delivery to the assigned participants and approval to the user.
</coordination>`,
  unbound: `<unbound>
Stay read-only. Explain the missing authorization or reported failure. Historical assignments do not establish current authority.
</unbound>`,
}

export function atlasSections(model: PromptModel, phase: keyof typeof phases): string {
  const emphasis = phase === "ticket" || phase === "fix" ? workerEmphasis(model, "Atlas") : ""
  return [workerIdentity("Atlas", model), emphasis, phases[phase]].filter(Boolean).join("\n\n")
}

// Legacy variant keys carry no verified session phase or specific model ID.
const standalone = `You are Atlas. The following duties apply only to an authorized ticket.\n\n${phases.ticket}`
export const atlasPromptVariants = {
  anthropic: standalone,
  "opus-4-7": standalone,
  gpt: standalone,
  gemini: standalone,
  default: standalone,
}
