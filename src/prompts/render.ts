import { EXPLORE_PROMPT } from "./agents/specialists/explore"
import { MULTIMODAL_LOOKER_PROMPT } from "./agents/specialists/multimodal-looker"
import { buildLibrarianPrompt } from "./agents/specialists/librarian"
import { buildDynamicHephaestusPrompt } from "./agents/hephaestus/route"
import { buildSisyphusJuniorPrompt } from "./agents/junior/route"
import { getMetisPrompt } from "./agents/specialists/metis"
import { getMomusPromptSelection } from "./agents/specialists/momus"
import { getOraclePromptSelection } from "./agents/specialists/oracle"
import { type AvailableAgent, type AvailableCategory, type AvailableSkill, type AvailableTool } from "./sections/dynamic-agent-prompt-types"
import { atlasPromptVariants } from "./agents/atlas"
import { prometheusPromptVariants } from "./agents/prometheus"
import { ultraworkPromptVariants } from "./modes/ultrawork"
import hyperplanModePrompt from "./modes/hyperplan.md" with { type: "text" }
import { resolvePromptIdiom, resolvePromptLane } from "./routing/lanes"
import { buildSisyphusPromptForModel } from "./agents/sisyphus/route"
import { CATEGORY_DESCRIPTIONS, displayName, type AgentName, type CategoryName, type ModeName } from "./catalog"
import { nativeBindings, NATIVE_ROUTING_GATE, type DelegationContract, type ExecutionProfile, type ToolAccess } from "./native-bindings"
import { buildCategorySkillsDelegationGuide } from "./sections/dynamic-agent-category-skills-guide"
import { buildIolausFlowSection } from "./sections/iolaus-flow-section"
import { getGptPromptIdentity } from "./sections/gpt-prompt-identity"
import { GPT_APPLY_PATCH_GUIDANCE } from "./sections/gpt-apply-patch-guard"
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

function scopedAssignment(name: AgentName | CategoryName, profile?: ExecutionProfile): string | undefined {
  if (profile === "reviewer" && name !== "momus")
    return `You are ${displayName(name)}, reviewing the assigned result. Check the original requirements against the supplied evidence and available files. Report concrete blockers and follow the requested verdict format. Leave the implementation unchanged.`
  if (profile === "planning-consult" && name !== "momus" && name !== "metis")
    return `You are ${displayName(name)}, a read-only planning consultant. Complete only your assigned research or critique. Cite evidence, separate facts from assumptions, and return your findings to the planner.`
}

export function renderAgent(name: AgentName, context: PromptContext): string {
  const { model, agents = [], skills = [], tools = [], categories = [] } = context
  const scoped = scopedAssignment(name, context.profile)
  if (scoped) return scoped
  switch (name) {
    case "sisyphus": {
      if (context.profile !== "flow-worker" && context.profile !== "native-worker")
        return buildSisyphusPromptForModel(model, agents, tools, skills, categories)
      const gpt = resolvePromptIdiom(model) === "openai"
      return `You are Sisyphus${gpt ? `, running on ${getGptPromptIdentity(model)}` : ""}, working on one assignment for your caller. Use the current task and its acceptance criteria, not the caller's broader scope. For investigation or review, return findings with evidence and leave files unchanged.

For changes, inspect project guidance, callers and tests. Define observable scenarios before editing. Start with a failing test for changed behavior when feasible. Make the smallest complete change and preserve unrelated work. ${gpt ? GPT_APPLY_PATCH_GUIDANCE : ""}

Verify each scenario on its actual surface. Run relevant diagnostics, tests and builds after the last affected edit. Report changes, observed outcomes, and any unverified criteria. A specialist report alone is not proof.

${buildCategorySkillsDelegationGuide(categories, skills, { worker: true })}
${buildIolausFlowSection({ worker: true })}`
    }
    case "hephaestus":
      return buildDynamicHephaestusPrompt({ model, availableAgents: agents, availableSkills: skills, availableTools: tools, availableCategories: categories })
    case "sisyphus-junior": return buildSisyphusJuniorPrompt(model)
    case "explore": return EXPLORE_PROMPT
    case "librarian": return buildLibrarianPrompt()
    case "multimodal-looker": return MULTIMODAL_LOOKER_PROMPT
    case "metis": return getMetisPrompt(model)
    case "momus": return getMomusPromptSelection(model).prompt.replaceAll(".iolaus/plans", () => context.planRoot ?? ".iolaus/plans")
    case "oracle": return getOraclePromptSelection(model).prompt
    case "prometheus": return prometheusPromptVariants.default.replaceAll(".iolaus/plans", () => context.planRoot ?? ".iolaus/plans")
    case "atlas": {
      if (context.profile === "atlas-unbound") return "You are Atlas in read-only mode. Ask the user to plan with Prometheus and run /start-work <plan>. If a start request failed, explain the reported error."
      if (context.profile === "atlas-orchestrator") return "You are Atlas, coordinating an existing /start-work run. Report its run_id, inspect progress and present verification and review outcomes for the user's decision. The authorized nodes do the work."
      // Lane first (Opus 4.7 keeps its retained tuning), then idiom: Anthropic
      // models read the Anthropic body, and the GLM/Kimi/DeepSeek carriers that
      // borrow that idiom read it too. OpenAI and Gemini keep their own bodies.
      const lane = resolvePromptLane(model)?.lane
      const variant = lane === "claude-opus-4-7" ? "opus-4-7"
        : resolvePromptIdiom(model) === "anthropic" ? "anthropic"
        : resolvePromptIdiom(model) === "openai" ? "gpt"
        : resolvePromptIdiom(model) === "google" ? "gemini"
        : "default"
      const body = atlasPromptVariants[variant]
      if (context.profile !== "atlas-ticket") return body
      if (context.atlasNode === "fix")
        return "You are Atlas. Apply only the assigned blocking fixes to the approved plan's targets. Verify the affected criteria and report the changes and evidence."
      if (context.atlasNode && /^(?:pr|ship|cleanup)(?:-|$)/.test(context.atlasNode)) {
        const delivery = body.match(/<delivery>[\s\S]*?<\/delivery>/)?.[0] ?? ""
        return `You are Atlas. Complete only the assigned delivery step of the approved plan. Respect the owning paths and report actual outcomes.\n${delivery}`
      }
      // The public variants also describe run operations. Tickets need only the
      // model calibration, scoped implementation and evidence sections.
      const sections = body.match(/<(ticket_work|reporting|boundaries|gpt_family_calibration|opus_47_counter_defaults|GEMINI_INTENT_GATE)>[\s\S]*?<\/\1>/g)
      return `You are Atlas. Implement only your assigned ticket from the approved plan. Use the owning spec and ticket paths in your task.\n\n${sections?.join("\n\n") ?? ""}`
    }
  }
}

/** Lane contracts the runtime acts on: a deep-low DAG node that ends with the escalation line is rerun on deep-high. */
const CATEGORY_CONTRACTS: Partial<Record<CategoryName, string>> = {
  "deep-low": `If the central decision cannot be settled from what you can read and run, report your findings and request a decision from your caller with a final line "ESCALATE: deep-high". A native assignment is not rerun automatically.`,
  "visual-engineering": `Anchor before styling: read DESIGN.md / PRODUCT.md when present, existing style tokens and 2-3 adjacent components. Preserve an established design system strictly; for greenfield work, define a small coherent token set.
Without a supplied design direction, choose purposeful typography and hierarchy rather than unmotivated Inter/Roboto/Arial stacks, purple-on-white defaults, nested cards or decorative glow/halos. Keep UI motion under 300ms on GPU-composited transform/opacity, not transition: all; skip animation for high-frequency and keyboard actions, gate hover effects with @media (hover: hover), and honor prefers-reduced-motion.
Inspect advertised skills and call skill({id}) when installed guidance matches motion/interaction craft, mobile-web polish, layout-shift/edge-case UI testing or browser inspection. Use the installed IDs rather than assuming a skill exists.
Completion means inspecting the rendered result on its target surface, not just passing compilation/typechecks: web desktop and mobile viewports, console errors, overflow, contrast and interactive states, or actual TUI output. Report what you observed and explicitly name any surface you could not render.`,
  writing: `Anchor before drafting: inspect existing docs, house style, and the underlying code or sources. Write in the requested language while keeping code identifiers, paths, and established technical terms intact. Establish the reader, what they already know vs. need, and one job (a single doc type or one concrete claim); flag missing facts or author input instead of inventing or padding.
Be direct and verifiable: state concrete mechanisms and explicit cause-and-effect over vague praise or filler. Keep terminology consistent in technical docs, match the requested voice in prose, cut generic passages that could fit anyone else's piece on the topic, and stop when the point or procedure finishes.
Inspect advertised skills and call skill({id}) when installed guidance matches the task, using installed IDs only. Completion means verifying every named path, symbol, command, link, and claim against the repository or primary sources (plus any configured doc check), leaving code, quoted errors, and frontmatter intact, checking that a reader without your context can follow it, and naming any unverified claim or missing input.`,
}

export function renderCategory(name: CategoryName, model: string, scheduled = false, profile?: ExecutionProfile): string {
  const scoped = scopedAssignment(name, profile)
  if (scoped) return scoped
  const contract = name === "deep-low" && scheduled ? undefined : CATEGORY_CONTRACTS[name]
  const append = `<Category_Context name="${name}">\n${CATEGORY_DESCRIPTIONS[name]}${contract ? `\n${contract}` : ""}\n</Category_Context>`
  return buildSisyphusJuniorPrompt(model, append)
}

export function renderMode(mode: ModeName, model: string, agent?: AgentName, root = ".iolaus/plans"): string {
  if (mode === "hyperplan") return hyperplanModePrompt.replace(/\r?\n$/, "").replaceAll(".iolaus/plans", () => root)
  if (mode === "team") return TEAM_DAG_MODE_PROMPT
  // mass-ulw is the same mode body as ultrawork plus an instruction to author the
  // graph itself, which modeDagInstruction appends.
  if (mode === "mass-ulw") return MASS_ULW_MODE_PROMPT
  // Same identity policy as the agents: Anthropic models and the carriers that
  // borrow the Anthropic idiom read the default body, OpenAI reads `gpt`, Gemini
  // reads `gemini`. The retained GLM/Kimi/planner variants are no longer reached.
  const idiom = resolvePromptIdiom(model)
  const variant = idiom === "openai" ? "gpt" : idiom === "google" ? "gemini" : "default"
  return ultraworkPromptVariants[variant]
}

export function bindNative(prompt: string, homeText?: string, options: { readonly routing?: boolean; readonly delegation?: DelegationContract; readonly access?: ToolAccess; readonly profile?: ExecutionProfile } = {}): string {
  const { delegation = true, access, routing } = options
  const gate = routing && (delegation === true || delegation === "full") ? `\n\n${NATIVE_ROUTING_GATE}` : ""
  return `${prompt}${gate}\n\n${nativeBindings(delegation, access, options.profile, routing)}${homeText ? `\n${homeText}` : ""}`
}
