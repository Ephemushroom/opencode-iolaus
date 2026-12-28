import { evaluate, type PermissionRule } from "../ast-grep/permissions"
import type { FlowChildContext } from "../dag/ask"
import { FLOW_CONTROL_TOOL, FLOW_INSPECT_TOOL, FLOW_PERMISSION, FLOW_START_TOOL, FLOW_TEMPLATE_TOOL } from "../dag/tool"
import type { DagRunRecord } from "../dag/types"
import { PRIMARY_AGENTS, type AgentName, type CategoryName, type ModeName } from "../prompts/catalog"
import type { ExecutionProfile, PromptCapabilities, RunGuidance } from "../prompts/native-bindings"
import { commandOwner, type CommandName } from "../roles/command"
import { denial, resolvePolicy, type RoleRecord } from "../roles/guard"
import { isTopLevel, type TierSession } from "../roles/tier"
import { delegationContractFor, toolAccessFor } from "./permissions"

type Lane = AgentName | CategoryName
interface Turn {
  readonly lane?: Lane
  readonly agent: string
  readonly session?: TierSession
  readonly role?: RoleRecord
  readonly child?: FlowChildContext
  readonly validPlan: boolean
  readonly tools: ReadonlySet<string>
  readonly permissions: readonly PermissionRule[]
  readonly command?: CommandName
  readonly switchFailed?: boolean
  readonly directory: string
  readonly homeRepo: boolean
}

function profileFor(turn: Turn, top: boolean, scheduled: boolean): ExecutionProfile {
  const { lane, role, session, validPlan, child } = turn
  if (!session || (!scheduled && (session.metadata?.iolaus_dag_node !== undefined || session.metadata?.iolaus_dag_run !== undefined))) return "inactive"
  if (lane === "atlas") {
    if (top && role?.role === "orchestrator") return "atlas-orchestrator"
    return !top && validPlan && role?.role === "ticket" ? "atlas-ticket" : "atlas-unbound"
  }
  if (child?.review) return "reviewer"
  if (scheduled && role?.role === "planning" && /^(?:analyze|attack|defend)-/.test(String(session.metadata?.iolaus_dag_node))) return "planning-consult"
  if (lane === "prometheus") return top ? "planner" : "flow-worker"
  if (role?.role === "planning") return "planning-consult"
  if (lane === "momus") return "reviewer"
  if (top && (!lane || lane === "sisyphus")) return "owner"
  if (top && lane === "hephaestus") return "goal-owner"
  if (scheduled) return "flow-worker"
  return top ? "specialist" : "native-worker"
}

/** One advisory snapshot for rendering. Tool admission still revalidates live state. */
export function resolveExecution(turn: Turn): { capabilities: PromptCapabilities; mode?: ModeName; blocked?: string } {
  const { lane, agent, session, role, directory, permissions, command } = turn
  const scheduled = turn.child?.scheduledChild === true
  const top = !!session && !scheduled && isTopLevel(session)
  const profile = profileFor(turn, top, scheduled)
  const policy = resolvePolicy(agent, role, profile === "atlas-ticket")
  const delegation = lane ? delegationContractFor(lane) : "full"
  const access = profile === "atlas-unbound" || profile === "atlas-orchestrator" ? "atlas-read"
    : lane === "multimodal-looker" ? "media" : profile === "planning-consult" || (profile === "reviewer" && (policy === "planning" || policy === "planner")) ? "planning"
    : profile === "reviewer" || profile === "inactive" ? "read-only" : lane ? toolAccessFor(lane) : "standard"
  const permit = (action: string) => evaluate(action, "*", permissions) !== "deny"
  // Host filtering and per-session denials both narrow advice. Never change the tool catalog here.
  const tools = new Set([...turn.tools].filter(tool => {
    if (["patch", "edit", "write"].includes(tool)) {
      return permit("edit") || (access === "planner" && permissions.some(rule => rule.action === "edit" && rule.effect === "allow" && evaluate("edit", rule.resource, permissions) === "allow"))
    }
    return permit(tool)
  }))
  const flow = top && delegation === "full" && permit(FLOW_PERMISSION) && profile !== "atlas-unbound" && profile !== "inactive"
  const inspect = flow && tools.has(FLOW_INSPECT_TOOL)
  const operate = inspect && tools.has(FLOW_CONTROL_TOOL)
  const author = operate && (command === "team" || tools.has("execute") && permit("subagent")) && (profile === "owner" || profile === "planner" || (profile === "goal-owner" && command === "team"))
    && !denial(policy, FLOW_START_TOOL, {}, directory)
  const delegate = profile !== "inactive" && delegation !== "none" && tools.has("subagent") && permit("subagent") && !denial(policy, "subagent", {}, directory)
  const capabilities: PromptCapabilities = { tools, profile, delegate, access, author, inspect, operate, homeRepo: turn.homeRepo }
  if (!top || !command || profile === "inactive") return { capabilities }
  const owner = commandOwner(command)
  if (turn.switchFailed || (lane && owner && owner !== agent)) {
    return { capabilities, blocked: `This request needs ${owner ?? "its owning agent"}. The switch did not take effect. Explain how to select the owner and retry; do not start or implement this request.` }
  }
  if (command === "goal" || command === "start-work") return { capabilities }
  if (lane && !PRIMARY_AGENTS.has(lane as AgentName)) return { capabilities, blocked: "This role cannot start the requested workflow. Ask the user to retry in a permitted top-level session." }
  const refused = command === "mass-ulw" ? denial(policy, FLOW_START_TOOL, {}, directory)
    : denial(policy, FLOW_TEMPLATE_TOOL, { template: command }, directory)
  if (!author || refused) {
    const why = refused || access === "atlas-read" ? "The current role does not allow this workflow." : "This session lacks the required Flow tools."
    return { capabilities, blocked: `${why} Explain the restriction and suggest retrying with ${owner ?? "Sisyphus"} in a permitted top-level session. Do not start a different workflow or implement the task here.` }
  }
  return { capabilities, mode: command }
}

export function runGuidance(runs: readonly DagRunRecord[]): RunGuidance {
  const active = runs.filter(run => !run.definition.observed && ["running", "paused", "interrupted"].includes(run.status))
  const nodes = active.flatMap(run => run.nodes)
  return {
    active: active.length > 0,
    gate: nodes.some(node => node.status === "waiting_approval"),
    question: nodes.some(node => node.question?.phase === "open" && !node.question.answeredBy),
    review: active.some(run => !!run.definition.loop || run.definition.nodes.some(node => node.review)),
    steer: active.some(run => !run.authorizedPlan && !run.definition.nodes.some(node => node.agent === "atlas") && run.nodes.some(node =>
      node.status === "running" && (node.definition.kind ?? "agent") === "agent" && node.runtime?.initial === "admitted" && !node.question)),
    recovery: nodes.some(node => ["interrupted", "failed", "needs_retry"].includes(node.status)),
    rescue: nodes.some(node => !!node.recovery?.rescue),
  }
}
