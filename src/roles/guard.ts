import { relative, resolve, sep } from "node:path"
import { canonicalTargetPath, relativeInside } from "../shared/paths"
import { asRecord } from "../shared/record"
import { assertPlanPath, HIDDEN_PLANS, planRoot, VISIBLE_PLANS } from "../config/plan-root"
import { wildcardMatch } from "../ast-grep/permissions"
import { MUTATION_TOOLS } from "../config/verification"
import { mutatedPaths } from "../verify/run"
import { compileFlowInput } from "../dag/compile"
import type { DagDefinition } from "../dag/types"
import { FLOW_AUTHOR_TOOLS, FLOW_CONTROL_TOOL, FLOW_TEMPLATE_TOOL } from "../dag/tool"
import { INDEPENDENT_SESSION_TOOLS, INTERNAL_API, SESSION_INTERRUPT_TOOL, SESSION_MOVE_TOOL } from "../host/session-tools"
import { HOMEREPO_MUTATION_TOOLS } from "../homerepo/schema"
import { PLANNING_MARKER, PLANNING_NOTICE } from "./plan"

/**
 * Role policy for one tool call, decided in code before the tool runs.
 * - `planner`: Prometheus. Writes only plan and domain files, no shell, and starts
 *   only planning runs. Applied codemods also check plannerWritable on previewed files.
 * - `planning`: any session a planner started (subagents and DAG nodes carry the
 *   planning notice). The planner rules, plus no applied codemods, since its agent's
 *   own permissions do not know it is planning.
 * - `atlas-unbound`: Atlas outside a /start-work plan. Read only.
 * - `atlas-orchestrator`: the Atlas session that ran /start-work. Operates the run,
 *   changes nothing itself; its tickets run in their own sessions.
 * - `worker`: every other Iolaus session. Unrestricted by role.
 * - `native`: host and user agents. Untouched.
 */
export type Policy = "planner" | "planning" | "atlas-unbound" | "atlas-orchestrator" | "worker" | "native"

/** Session roles the prompt hook records from markers and /start-work; they outlive the agent choice. */
export interface RoleRecord {
  readonly role: "planning" | "ticket" | "orchestrator"
  readonly plan?: string
  readonly runID?: string
}

/**
 * Policy for an Iolaus agent or lane. A planning role is sticky whatever agent the
 * session runs; Atlas needs a /start-work role, and a ticket role only counts while
 * its plan is still valid on disk.
 */
export function resolvePolicy(agent: string, role: RoleRecord | undefined, ticketPlanValid: boolean): Policy {
  if (role?.role === "planning") return "planning"
  if (agent === "prometheus") return "planner"
  if (agent !== "atlas") return "worker"
  if (role?.role === "orchestrator") return "atlas-orchestrator"
  return role?.role === "ticket" && ticketPlanValid ? "worker" : "atlas-unbound"
}

/** Planning and ticket grants never confer team authority. Orchestrator records are
 * historical outside Atlas, not a permanent lock on a top-level owner session. */
export function teamRoleRestricted(agent: string, role?: RoleRecord) {
  return role?.role === "ticket" || resolvePolicy(agent, role, false) !== "worker"
}

/** Templates a planner may start: planning only, since every node it starts is read-only. */
export const PLANNER_TEMPLATES: ReadonlySet<string> = new Set(["hyperplan"])

const DOMAIN_GLOBS = [
  "CONTEXT.md", "CONTEXT-MAP.md", "**/CONTEXT.md",
  "GLOSSARY.md", "GLOSSARY-MAP.md", "**/GLOSSARY.md", "**/GLOSSARY-MAP.md",
  "docs/adr/*", "**/docs/adr/*",
] as const

export const PLANNER_WRITE_GLOBS = [`${HIDDEN_PLANS}/*`, ...DOMAIN_GLOBS] as const

export function plannerWriteGlobs(directory: string): readonly string[] {
  try { return [`${planRoot(directory)}/*`, ...DOMAIN_GLOBS] } catch { return [] }
}

function plannerPathAllowed(directory: string, target: string): boolean {
  const rel = relative(directory, target).split(sep).join("/")
  // wildcardMatch normalizes backslashes, but on POSIX they are filename characters.
  if (!rel || rel.includes("\\") || rel.startsWith("..") || !relativeInside(rel)) return false
  const root = planRoot(directory)
  assertPlanPath(directory, rel)
  if ([HIDDEN_PLANS, VISIBLE_PLANS].some((name) => rel.toLowerCase().startsWith(`${name}/`))) return rel.startsWith(`${root}/`)
  return DOMAIN_GLOBS.some((pattern) => wildcardMatch(rel, pattern))
}

export function plannerWritable(directory: string, path: string): boolean {
  const target = resolve(directory, path)
  try { return plannerPathAllowed(directory, target) && plannerPathAllowed(canonicalTargetPath(directory), canonicalTargetPath(target)) }
  catch { return false }
}

const appliesCodemod = (tool: string, input: unknown) => tool.startsWith("ast_grep") && asRecord(input)?.apply === true
const startsWork = (tool: string) => FLOW_AUTHOR_TOOLS.has(tool)
const steersWork = (tool: string, input: unknown) => tool === FLOW_CONTROL_TOOL && asRecord(input)?.action === "steer"
const changes = (tool: string, input: unknown) => MUTATION_TOOLS.has(tool) || HOMEREPO_MUTATION_TOOLS.has(tool) || tool === "shell" || tool === "subagent" || tool === SESSION_INTERRUPT_TOOL || appliesCodemod(tool, input)

export const ATLAS_UNBOUND = "Atlas works only on a plan Prometheus wrote: plan with Prometheus in the active plan directory, then run /start-work <plan>. Until then Atlas may read but not edit, run shell, delegate or start DAG runs."
export const ATLAS_ORCHESTRATOR = "This Atlas session orchestrates a /start-work run: each ticket is implemented in its own fresh Atlas session. Inspect with flow_inspect (optional node_id or blocking wait:true) and operate with flow_control (retry; approve or reject only on the user's word) instead of changing files or steering tickets here."

export function denial(policy: Policy, tool: string, input: unknown, directory: string): string | undefined {
  if (tool === SESSION_MOVE_TOOL && policy !== "native" && policy !== "worker") return "Planning and restricted Atlas sessions cannot move sessions."
  if (policy !== "native" && tool === INTERNAL_API) return "Internal API requests are not authorized for Iolaus sessions."
  if (policy !== "native" && INDEPENDENT_SESSION_TOOLS.has(tool)) return "Independent session and worktree mutations are not authorized for Iolaus sessions."
  switch (policy) {
    case "native":
    case "worker": return undefined
    case "atlas-unbound": return changes(tool, input) || startsWork(tool) || steersWork(tool, input) ? ATLAS_UNBOUND : undefined
    case "atlas-orchestrator": return changes(tool, input) || startsWork(tool) || steersWork(tool, input) ? ATLAS_ORCHESTRATOR : undefined
  }
  if (steersWork(tool, input)) return "Planning sessions cannot steer live executions; steering is delegation, not a read-only operation."
  if (HOMEREPO_MUTATION_TOOLS.has(tool)) return "Planning sessions cannot create or mutate Home Repo worktrees or bindings. Use homerepo.status or homerepo.resolve."
  if (startsWork(tool)) {
    const args = asRecord(input)
    const nodes = [args?.nodes, args?.stages].flatMap((value) => Array.isArray(value) ? value.flat() : [])
    if (nodes.some((node) => asRecord(node)?.worktree === true)) return "Planning sessions cannot author worktree: true; worktree creation is an implementation mutation."
  }
  if (tool === SESSION_INTERRUPT_TOOL) return "Planning sessions cannot interrupt other sessions."
  if (MUTATION_TOOLS.has(tool)) {
    const paths = mutatedPaths(input, directory)
    if (!paths.length) return "Planning sessions may only write plan and domain files, and this edit names no file path."
    const blocked = paths.filter((path) => !plannerWritable(directory, path)).map((path) => relative(directory, path) || path)
    if (blocked.length) return `Planning is read-only outside the active plan directory, CONTEXT.md, CONTEXT-MAP.md, GLOSSARY.md, GLOSSARY-MAP.md and docs/adr/. Blocked: ${blocked.join(", ")}. Record the change as a ticket in the plan; implementation starts when the user runs /start-work <plan>. Delegating it is still implementing.`
    return undefined
  }
  if (tool === "shell") return "Planning sessions run no shell commands. Use read, grep, glob and ast_grep search to inspect the workspace."
  if (policy === "planning" && appliesCodemod(tool, input)) return "Planning sessions may not apply codemods; preview with apply: false."
  if (tool === FLOW_TEMPLATE_TOOL) {
    const template = asRecord(input)?.template
    if (typeof template === "string" && !PLANNER_TEMPLATES.has(template)) {
      return `A planner may start only planning runs (${[...PLANNER_TEMPLATES].join(", ")}, or a custom definition, whose nodes then run read-only). "${template}" implements; it starts when the user runs /start-work <plan> or /ultrawork.`
    }
  }
  return undefined
}

function withNotice(prompt: string): string {
  return prompt.includes(PLANNING_MARKER) ? prompt : `${prompt}\n\n${PLANNING_NOTICE}`
}

export function applyPlanningNotice(definition: DagDefinition): DagDefinition {
  const reviewer = definition.nodes.find((node) => node.id === definition.loop?.review)
  return { ...definition,
    nodes: definition.nodes.map((node) => node.kind === "gate" || node.kind === "judge" ? node : { ...node, prompt: withNotice(node.prompt) }),
    ...(definition.loop ? { loop: { ...definition.loop, executorPrompt: withNotice(definition.loop.executorPrompt),
      ...((reviewer?.kind ?? "agent") === "agent" ? { reviewerPrompt: withNotice(definition.loop.reviewerPrompt) } : {}),
    } } : {}),
  }
}

/**
 * A planner's subagents and DAG nodes inherit the planning policy: their prompt
 * gains the planning notice, which the prompt hook reads back when the child
 * session starts. The notice goes last so a leading mode marker still selects the
 * child's mode prompt. Mutates the tool input in place; the host runs the tool on it.
 */
export function inheritPlanning(tool: string, input: unknown): boolean {
  const args = asRecord(input)
  if (!args) return false
  if (tool === "subagent" && typeof args.prompt === "string") {
    args.prompt = withNotice(args.prompt)
    return true
  }
  if (!startsWork(tool)) return false
  if (tool === FLOW_TEMPLATE_TOOL) {
    if (typeof args.task !== "string") return false
    args.task = withNotice(args.task)
    return true
  }
  const { run_id, ...inputDefinition } = args
  let definition: DagDefinition
  try { definition = applyPlanningNotice(compileFlowInput(inputDefinition)) } catch { return false }
  for (const key of Object.keys(args)) delete args[key]
  Object.assign(args, definition, run_id === undefined ? {} : { run_id })
  return true
}
