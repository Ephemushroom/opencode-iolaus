import { Effect } from "effect"
import { isAbsolute, join } from "node:path"
import { homeContract, PLAN_REPAIR, type IolausHome } from "../config/home"
import { HIDDEN_PLANS, planRoot, type PlanRoot } from "../config/plan-root"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { SessionContext } from "@opencode/plugin/effect/session"
import type { Options } from "../config/options"
import { CATEGORY_DESCRIPTIONS, agentName, categoryName, type AgentName } from "../prompts/catalog"
import { parseCommand } from "../roles/command"
import { agentMarker, categoryMarker } from "./registration"
import { delegationContractFor, toolAccessFor } from "./permissions"
import { executionProfile } from "./execution-profile"
import type { RoleRecord } from "../roles/guard"
import { bindNative, renderAgent, renderCategory, renderMode } from "../prompts/render"
import { EXPLORE_PROMPT_METADATA } from "../prompts/agents/specialists/explore"
import { LIBRARIAN_PROMPT_METADATA } from "../prompts/agents/specialists/librarian"
import { MULTIMODAL_LOOKER_PROMPT_METADATA } from "../prompts/agents/specialists/multimodal-looker"
import { ORACLE_PROMPT_METADATA } from "../prompts/agents/specialists/oracle"
import { categorizeTools } from "../prompts/sections/dynamic-agent-tool-categorization"
import { metisPromptMetadata } from "../prompts/agents/specialists/metis"
import { momusPromptMetadata } from "../prompts/agents/specialists/momus"
import { type AgentPromptMetadata } from "../prompts/sections/metadata"
import { trace } from "../shared/trace"
import { canonicalProject, inside } from "../shared/paths"
import { DAG_MODE_TEMPLATES, modeDagInstruction, parseUltraworkDirective } from "../prompts/modes/mode-dag"
import { flowChildContract, plannerContract, ROLE_CONTRACTS } from "../roles/contract"
import { isTopLevel } from "../roles/tier"
import { ASK_TOOL_NAME, type FlowChildContext } from "../dag/ask"
import { FLOW_INSPECT_TOOL } from "../dag/tool"

export function lastUserText(messages: SessionContext["messages"]): string {
  for (const message of [...messages].reverse()) {
    if (message.role !== "user" || typeof message.metadata?.iolaus_flow_notice === "string") continue
    if (typeof message.content === "string") return message.content
    return message.content.filter((part) => part.type === "text").map((part) => part.text).join("\n")
  }
  return ""
}

/**
 * OpenCode injects its default agent prose as a single system part that opens
 * with this sentence. It carries harness style rules and a "do not spawn
 * subagents" clause that conflict with the OMO mode prompts, so mode dispatch
 * drops it. Environment facts, Code Mode tool catalog and AGENTS.md live in
 * separate parts and are kept.
 */
export const NATIVE_DEFAULT_PROMPT_PREFIX = "You are an AI agent running in OpenCode, a coding agent harness"

export function skillLocation(path: string | undefined, projectDir: string | undefined): "project" | "user" | "plugin" {
  if (!path || !isAbsolute(path)) return "plugin"
  const canonicalPath = canonicalProject(path)
  if (/(?:^|[/\\])node_modules(?:[/\\]|$)/.test(path) || /(?:^|[/\\])node_modules(?:[/\\]|$)/.test(canonicalPath)) return "plugin"
  if (projectDir && inside(canonicalProject(projectDir), canonicalPath)) return "project"
  return "user"
}

export function dropNativeDefaultPrompt(system: SessionContext["system"]): number {
  let removed = 0
  for (let i = system.length - 1; i >= 0; i--) {
    const part = system[i]
    if (part.type === "text" && part.text.startsWith(NATIVE_DEFAULT_PROMPT_PREFIX)) { system.splice(i, 1); removed++ }
  }
  return removed
}

/**
 * OMO's prompt metadata for the delegable specialists. Sisyphus and Hephaestus build their key triggers, tool
 * selection, delegation table and Oracle/Explore/Librarian sections from it; other subagents are listed without
 * triggers.
 */
const SPECIALIST_METADATA: Partial<Record<AgentName, AgentPromptMetadata>> = {
  oracle: ORACLE_PROMPT_METADATA,
  librarian: LIBRARIAN_PROMPT_METADATA,
  explore: EXPLORE_PROMPT_METADATA,
  "multimodal-looker": MULTIMODAL_LOOKER_PROMPT_METADATA,
  metis: metisPromptMetadata,
  momus: momusPromptMetadata,
}

export function composeContext(
  event: SessionContext,
  ctx: { agent: Pick<Context["agent"], "list">; skill: Pick<Context["skill"], "list">; session: Pick<Context["session"], "get">; flowChild?: FlowChildContext; role?: RoleRecord },
  options: Options,
  home?: string | IolausHome,
  planOwner?: (sessionID: string, runID?: string, nodeID?: string) => Effect.Effect<{ directory: string; root: PlanRoot } | undefined>,
): Effect.Effect<void> {
  return Effect.gen(function* () {
  const session = yield* ctx.session.get({ sessionID: event.sessionID }).pipe(Effect.orElseSucceed(() => undefined))
  const metadata = session?.metadata
  const scheduledChild = ctx.flowChild?.scheduledChild ||
    (typeof metadata?.iolaus_dag_run === "string" && typeof metadata.iolaus_dag_node === "string")
  const drainingQuestion = ctx.flowChild?.drainingQuestion ?? false
  if (scheduledChild) delete event.tools.question
  if (!scheduledChild || drainingQuestion || ctx.flowChild?.askAvailable === false) delete event.tools[ASK_TOOL_NAME]
  const name = agentName(event.agent)
  const category = categoryName(event.agent)
  const userText = lastUserText(event.messages)
  const marker = name && options.agents.includes(name) ? agentMarker(name)
    : category && options.categories.includes(category) ? categoryMarker(category) : undefined
  const index = marker ? event.system.findIndex((part) => part.type === "text" && part.text === marker) : -1
  const role = index === -1 ? undefined : name ?? category
  const delegation = role && delegationContractFor(role)
  // A native child's task can begin with a mode keyword, even without scheduler metadata.
  const command = session && isTopLevel(session) && !scheduledChild && (!role || delegation === "full")
    ? parseCommand(userText, options.modes) : undefined
  const selectedMode = command?.name === "goal" || command?.name === "start-work" ? undefined : command?.name
  if (index === -1 && !selectedMode && !scheduledChild) return
  const appendChildContract = () => {
    if (scheduledChild) event.system.push({ type: "text", text: flowChildContract({
      askAvailable: ASK_TOOL_NAME in event.tools, drainingQuestion, directoryDrift: ctx.flowChild?.directoryDrift, deepLow: category === "deep-low",
      canEscalate: ctx.flowChild?.canEscalate,
    }) })
  }
  const owner = planOwner && typeof metadata?.iolaus_dag_run === "string" && typeof metadata.iolaus_dag_node === "string"
    ? yield* planOwner(event.sessionID, metadata.iolaus_dag_run, metadata.iolaus_dag_node)
    : planOwner && name === "atlas" && session?.parentID ? yield* planOwner(event.sessionID) : undefined
  const directory = owner?.directory ?? session?.location?.directory
  let root: PlanRoot | undefined
  try { root = directory ? planRoot(directory) : typeof home === "object" ? undefined : HIDDEN_PLANS } catch { root = undefined }
  if (owner && root !== owner.root) root = undefined
  const homeText = typeof home === "object" ? homeContract(home, root && directory
    ? `plans belong in ${join(directory, root)}.${owner ? " Read the owning plan paths in your task, not a checkout-local copy." : ""}`
    : PLAN_REPAIR) : home
  if (!root && (owner || selectedMode === "hyperplan" || role === "prometheus")) {
    const stop = { type: "text" as const, text: `Stop and report the planning restriction.\n${homeText ?? PLAN_REPAIR}` }
    if (index === -1) event.system.push(stop)
    else event.system[index] = stop
    appendChildContract()
    return
  }
  const model = `${event.model.providerID}/${event.model.id}`
  const profile = role && executionProfile(role, session, ctx.role, scheduledChild, !!owner, !!ctx.flowChild?.review)
  const access = profile === "atlas-unbound" || profile === "atlas-orchestrator" ? "atlas-read"
    : role === "multimodal-looker" ? "media" : profile === "planning-consult" ? "planning"
    : profile === "reviewer" ? "read-only" : role && toolAccessFor(role)
  if (category && index !== -1) {
    event.system[index] = { type: "text", text: bindNative(renderCategory(category, model, scheduledChild, profile), homeText, { delegation, access, profile }) }
    trace("iolaus.agent.rendered", { agent: category, kind: "category", model, profile, sessionID: event.sessionID })
  } else if (name && index !== -1) {
    const catalogs = name === "sisyphus" || name === "hephaestus"
      ? yield* Effect.all([ctx.agent.list(), ctx.skill.list()], { concurrency: 2 }).pipe(Effect.orDie) : undefined
    const agents = catalogs?.[0].data ?? []
    const skills = catalogs?.[1]
    const lanes = agents.filter((agent) => !agent.hidden && agent.mode !== "primary" && categoryName(String(agent.id)) !== undefined)
    const prompt = renderAgent(name, {
      model, profile, atlasNode: typeof metadata?.iolaus_dag_node === "string" ? metadata.iolaus_dag_node : undefined,
      planRoot: root ?? "<unavailable plan directory>",
      agents: agents.filter((agent) => agent.mode !== "primary" && !agent.hidden && categoryName(String(agent.id)) === undefined).map((agent) => {
        const specialist = agentName(String(agent.id))
        return {
          name: String(agent.id), description: agent.description ?? "",
          metadata: (specialist && SPECIALIST_METADATA[specialist]) ?? { category: "specialist", cost: "CHEAP", triggers: [] },
        }
      }),
      categories: lanes.map((agent) => {
        const lane = categoryName(String(agent.id))!
        return { name: lane, description: CATEGORY_DESCRIPTIONS[lane], ...(agent.model ? { model: `${agent.model.providerID}/${agent.model.id}` } : {}) }
      }),
      skills: skills?.data.filter((skill) => skill.autoinvoke !== false).map((skill) => ({
        name: skill.id, description: skill.description ?? "", location: skillLocation(skill.path, skills.location.directory),
      })),
      tools: categorizeTools(Object.keys(event.tools)),
    })
    const contract = name === "prometheus" && root ? plannerContract(root, profile !== "planner")
      : profile === "goal-owner" || profile === "atlas-orchestrator" ? ROLE_CONTRACTS[name] : undefined
    const body = name === "atlas" && !contract ? `<iolaus-atlas>\n${prompt}\n</iolaus-atlas>` : prompt
    const routing = profile === "owner" && !selectedMode && FLOW_INSPECT_TOOL in event.tools
    event.system[index] = { type: "text", text: bindNative(contract ? `${body}\n\n${contract}` : body, homeText, { routing, delegation, access, profile }) }
    trace("iolaus.agent.rendered", { agent: name, model, profile, sessionID: event.sessionID })
  }
  if (selectedMode) {
    const removed = dropNativeDefaultPrompt(event.system)
    const instruction = modeDagInstruction(selectedMode, userText, root)
    const directive = selectedMode === "ultrawork" ? parseUltraworkDirective(userText) : undefined
    const empty = !(directive?.task ?? command?.args)
    const prompt = empty ? instruction! : `${renderMode(selectedMode, model, name, root)}${instruction ? `\n\n${instruction}` : ""}`
    event.system.push({ type: "text", text: index === -1 ? bindNative(prompt, homeText) : prompt })
    trace("iolaus.mode.rendered", { mode: selectedMode, model, sessionID: event.sessionID, nativePromptRemoved: removed, dag: !empty && instruction ? DAG_MODE_TEMPLATES[selectedMode] : null, ...(directive ? { tier: directive.tier ?? null } : {}) })
  }
  appendChildContract()
  })
}
