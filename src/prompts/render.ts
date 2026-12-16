import { EXPLORE_PROMPT } from "./agents/specialists/explore"
import { MULTIMODAL_LOOKER_PROMPT } from "./agents/specialists/multimodal-looker"
import { buildLibrarianPrompt } from "./agents/specialists/librarian"
import { buildDynamicHephaestusPrompt } from "./agents/hephaestus/route"
import { buildSisyphusJuniorPrompt } from "./agents/junior/route"
import { getMetisPrompt } from "./agents/specialists/metis"
import { getMomusPromptSelection } from "./agents/specialists/momus"
import { getOraclePromptSelection } from "./agents/specialists/oracle"
import type { AvailableAgent, AvailableCategory, AvailableSkill, AvailableTool } from "./sections/dynamic-agent-prompt-types"
import { atlasPromptVariants, atlasSections } from "./agents/atlas"
import { prometheusPromptVariants } from "./agents/prometheus"
import { ultraworkPromptVariants } from "./modes/ultrawork"
import hyperplanModePrompt from "./modes/hyperplan.md" with { type: "text" }
import { resolvePromptModel } from "./routing/lanes"
import { buildSisyphusPromptForModel, sisyphusCalibration } from "./agents/sisyphus/route"
import { categoryName, displayName, type AgentName, type CategoryName, type ModeName } from "./catalog"
import { nativeBindings, NATIVE_ROUTING_GATE, type DelegationContract, type ExecutionProfile, type ToolAccess } from "./native-bindings"
import { categoryDuty } from "./sections/category-duty"
import { MASS_ULW_MODE_PROMPT, TEAM_DAG_MODE_PROMPT } from "./modes/mode-dag"

export interface PromptContext {
  model: string
  profile?: ExecutionProfile
  atlasNode?: string
  planRoot?: string
  agents?: AvailableAgent[]
  skills?: AvailableSkill[]
  tools?: AvailableTool[]
  categories?: AvailableCategory[]
}

export function atlasPhase(profile: ExecutionProfile, node?: string) {
  if (profile === "atlas-orchestrator") return "orchestrator"
  if (profile !== "atlas-ticket") return "unbound"
  if (node === "fix") return "fix"
  return node && /^(?:pr|ship|cleanup)(?:-|$)/.test(node) ? "delivery" : "ticket"
}

export function scopedAssignment(name: AgentName | CategoryName, profile?: ExecutionProfile): string | undefined {
  if (profile !== "reviewer" && profile !== "planning-consult") return
  if (name === "momus" && profile === "planning-consult") return "You are Momus, advising the planner. Identify evidence gaps, blocked dependencies and unverifiable criteria. Return the assigned analysis, not a final review verdict."
  if (["oracle", "librarian", "explore", "multimodal-looker", "momus", "metis"].includes(name)) return
  const duty = profile === "reviewer" ? "Review the assigned result against the requirements. Report concrete blockers and follow the requested verdict format. Leave the implementation unchanged."
    : "Examine the assigned perspective. Cite evidence, identify assumptions and report actionable findings to the planner."
  const specialty = categoryName(name)
  return [`You are ${displayName(name)}. ${duty}`, specialty && `Use this expertise for read-only analysis only: ${categoryDuty(specialty)}`].filter(Boolean).join("\n\n")
}

/** Host-independent public renderers. The live composer uses the same model and duty sections. */
export function renderAgent(name: AgentName, context: PromptContext): string {
  const { model, profile, agents = [], skills = [], tools = [], categories = [] } = context
  const scoped = scopedAssignment(name, profile)
  if (scoped) return scoped
  switch (name) {
    case "sisyphus": return profile === "flow-worker" || profile === "native-worker"
      ? `${sisyphusCalibration(resolvePromptModel(model))}\nFinish the assignment for your caller with evidence; do not create another workflow.`
      : buildSisyphusPromptForModel(model, agents, tools, skills, categories)
    case "hephaestus": return buildDynamicHephaestusPrompt({ model, availableAgents: agents, availableSkills: skills, availableTools: tools, availableCategories: categories })
    case "sisyphus-junior": return buildSisyphusJuniorPrompt(model)
    case "explore": return EXPLORE_PROMPT
    case "librarian": return buildLibrarianPrompt()
    case "multimodal-looker": return MULTIMODAL_LOOKER_PROMPT
    case "metis": return getMetisPrompt(model)
    case "momus": return getMomusPromptSelection(model).prompt
    case "oracle": return getOraclePromptSelection(model).prompt
    case "prometheus": return prometheusPromptVariants.default.replaceAll(".iolaus/plans", () => context.planRoot ?? ".iolaus/plans")
    case "atlas": return profile ? atlasSections(resolvePromptModel(model), atlasPhase(profile, context.atlasNode)) : atlasPromptVariants.default
  }
}

export function categorySection(name: CategoryName, scheduled: boolean): string {
  const escalation = name === "deep-low" && !scheduled
    ? '\nFor an unresolved central trade-off report the evidence to your caller and end with "ESCALATE: deep-high". Native assignments are not rerun automatically.' : ""
  return `<Category_Context name="${name}">\n${categoryDuty(name)}${escalation}\n</Category_Context>`
}

export function renderCategory(name: CategoryName, model: string, scheduled = false, profile?: ExecutionProfile): string {
  return scopedAssignment(name, profile) ?? buildSisyphusJuniorPrompt(model, categorySection(name, scheduled))
}

export function renderMode(mode: ModeName, model: string, _agent?: AgentName, root = ".iolaus/plans"): string {
  if (mode === "hyperplan") return hyperplanModePrompt.trimEnd().replaceAll(".iolaus/plans", () => root)
  if (mode === "team") return TEAM_DAG_MODE_PROMPT
  if (mode === "mass-ulw") return MASS_ULW_MODE_PROMPT
  const { idiom } = resolvePromptModel(model)
  return ultraworkPromptVariants[idiom === "openai" ? "gpt" : idiom === "google" ? "gemini" : "default"]
}

export function bindNative(prompt: string, homeText?: string, options: { readonly routing?: boolean; readonly delegation?: DelegationContract; readonly access?: ToolAccess; readonly profile?: ExecutionProfile } = {}): string {
  const { delegation = true, access, routing } = options
  const gate = routing && (delegation === true || delegation === "full") && (!access || access === "standard") && (!options.profile || options.profile === "owner") ? `\n\n${NATIVE_ROUTING_GATE}` : ""
  return `${prompt}${gate}\n\n${nativeBindings(delegation, access, options.profile, routing)}${homeText ? `\n${homeText}` : ""}`
}
