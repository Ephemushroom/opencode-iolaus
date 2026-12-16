import { resolvePromptModel, type PromptModel } from "../../routing/lanes"
import { astraSpecialists } from "../../sections/astra-specialists"
import { buildCategorySkillsDelegationGuide } from "../../sections/dynamic-agent-category-skills-guide"
import { buildDelegationTable } from "../../sections/dynamic-agent-core-sections"
import type { AvailableAgent, AvailableCategory, AvailableSkill, AvailableTool } from "../../sections/dynamic-agent-prompt-types"
import { publicWorker, workerEmphasis, workerIdentity } from "./worker"

export type HephaestusPromptSource = "claude" | "gemini" | "gpt-6-astra" | "gpt-6-3-astra" | "gpt-5-6" | "gpt-5-5" | "gpt-5-4" | "gpt"

export function getHephaestusPromptSource(model = ""): HephaestusPromptSource {
  const { identity, lane, idiom } = resolvePromptModel(model)
  if (idiom === "google") return "gemini"
  if (lane?.lane === "gpt-6-astra" || lane?.lane === "gpt-6-3-astra") return lane.lane
  if (identity.vendor !== "openai" || !identity.className) return "claude"
  const [major, minor] = identity.version
  if (major === 6 || (major === 5 && minor === 6)) return "gpt-5-6"
  if (major === 5 && minor === 5) return "gpt-5-5"
  if (major === 5 && minor === 4) return "gpt-5-4"
  return "gpt"
}

export function hephaestusCalibration(model: PromptModel): string {
  return [workerIdentity("Hephaestus", model), workerEmphasis(model, "Hephaestus")].filter(Boolean).join(" ")
}

export interface HephaestusContext {
  model?: string
  availableAgents?: AvailableAgent[]
  availableTools?: AvailableTool[]
  availableSkills?: AvailableSkill[]
  availableCategories?: AvailableCategory[]
}

export function buildDynamicHephaestusPrompt(ctx: HephaestusContext = {}): string {
  const model = resolvePromptModel(ctx.model ?? "")
  const agents = ctx.availableAgents ?? []
  return publicWorker(model, hephaestusCalibration(model),
    buildDelegationTable(model.identity.className === "astra" ? astraSpecialists(agents) : agents),
    buildCategorySkillsDelegationGuide(ctx.availableCategories ?? [], ctx.availableSkills ?? [], { worker: true }),
  )
}
