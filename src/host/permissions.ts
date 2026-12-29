import { wildcardMatch, type PermissionRule } from "../ast-grep/permissions"
import { FLOW_PERMISSION } from "../dag/tool"
import { ghCloneDirectoryPatterns, GH_PERMISSION } from "../gh/tools"
import type { AgentName, CategoryName } from "../prompts/catalog"
import { GOAL_TOOL_NAMES } from "../roles/goal"
import { PLANNER_WRITE_GLOBS, plannerWriteGlobs } from "../roles/guard"
import { INDEPENDENT_SESSION_TOOLS, INTERNAL_API, SESSION_INTERRUPT_TOOL, SESSION_MOVE_TOOL, SESSION_RENAME_TOOL } from "./session-tools"
import { Effect } from "effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import { nativeSessionTree } from "../roles/tier"
import { agentName, categoryName } from "../prompts/catalog"

const PROFILES = {
  orchestrator: { edit: "allow", shell: "allow", interrupt: "allow", delegation: "full", access: "standard" },
  planner: { edit: "deny", shell: "deny", interrupt: "deny", delegation: "full", access: "planner" },
  worker: { edit: "allow", shell: "allow", interrupt: "deny", delegation: "none", access: "standard" },
  "delegating-advisor": { edit: "deny", shell: "allow", interrupt: "deny", delegation: "subagent-only", access: "read-only" },
  "readonly-specialist": { edit: "deny", shell: "allow", interrupt: "deny", delegation: "none", access: "read-only" },
  "media-reader": { edit: "deny", shell: "deny", interrupt: "deny", delegation: "none", access: "media" },
} as const

type Profile = keyof typeof PROFILES
const AGENT_PROFILES = {
  sisyphus: "orchestrator", hephaestus: "orchestrator", atlas: "orchestrator",
  prometheus: "planner", "sisyphus-junior": "worker",
  metis: "delegating-advisor", momus: "delegating-advisor",
  oracle: "readonly-specialist", explore: "readonly-specialist", librarian: "readonly-specialist",
  "multimodal-looker": "media-reader",
} as const satisfies Record<AgentName, Profile>
const CATEGORY_PROFILES = {
  "visual-engineering": "worker", ultrabrain: "worker", "deep-low": "worker", "deep-high": "worker",
  artistry: "worker", quick: "worker", "unspecified-low": "worker", "unspecified-high": "worker", writing: "worker",
} as const satisfies Record<CategoryName, Profile>
const ROLE_PROFILES = { ...AGENT_PROFILES, ...CATEGORY_PROFILES }

export function capabilityProfile(id: AgentName | CategoryName): Profile {
  return ROLE_PROFILES[id]
}

export function delegationContractFor(id: AgentName | CategoryName) {
  return PROFILES[capabilityProfile(id)].delegation
}

export function toolAccessFor(id: AgentName | CategoryName) {
  return PROFILES[capabilityProfile(id)].access
}

function permissionRules(id: AgentName | CategoryName, directory?: string): PermissionRule[] {
  const profile = capabilityProfile(id)
  const capabilities = PROFILES[profile]
  const rule = (action: string, effect: PermissionRule["effect"], resource = "*"): PermissionRule => ({ action, resource, effect })
  const deniedGoals = id === "hephaestus" ? [] : GOAL_TOOL_NAMES.map((action) => rule(action, "deny"))
  if (profile === "media-reader") return [rule("*", "deny"), rule("read", "allow"), ...deniedGoals]
  const rules: PermissionRule[] = []
  if (capabilities.edit === "deny") {
    rules.push(rule("edit", "deny"))
    if (profile === "planner") {
      const globs = directory ? plannerWriteGlobs(directory) : PLANNER_WRITE_GLOBS
      rules.push(...globs.map((pattern) => rule("edit", "allow", pattern)))
    }
  }
  if (capabilities.shell === "deny") rules.push(rule("shell", "deny"))
  if (capabilities.delegation === "none") rules.push(rule("subagent", "deny"))
  if (capabilities.delegation !== "full") rules.push(rule(FLOW_PERMISSION, "deny"))
  rules.push(rule(GH_PERMISSION, "allow"))
  for (const pattern of ghCloneDirectoryPatterns()) rules.push(rule("external_directory", "allow", pattern))
  if (capabilities.interrupt === "deny") rules.push(rule(SESSION_INTERRUPT_TOOL, "deny"))
  if (id !== "sisyphus" && id !== "hephaestus") rules.push(rule(SESSION_MOVE_TOOL, "deny"))
  rules.push(rule(INTERNAL_API, "deny"))
  for (const tool of INDEPENDENT_SESSION_TOOLS) rules.push(rule(tool, "deny"))
  rules.push(...deniedGoals)
  return rules
}

export function agentPermissionRules(name: AgentName, directory?: string): PermissionRule[] {
  return permissionRules(name, directory)
}

export function categoryPermissionRules(name: CategoryName): PermissionRule[] {
  return permissionRules(name)
}

// Code Mode fetch asserts permissions directly, without a nested tool call.
// Session rules follow agent rules, including on inherited native children.
export function registerInternalApiGuard(ctx: Pick<Context, "permission" | "session" | "agent">, hasRole: (id: string) => boolean) {
  const native = (id: unknown) => nativeSessionTree(id, key => ctx.session.get({ sessionID: key as never }).pipe(
    Effect.catch(() => Effect.succeed(undefined))), hasRole)
  return ctx.permission.hook("evaluate", event => Effect.gen(function* () {
    if (event.effect === "deny") return
    const caller = () => ctx.session.get({ sessionID: event.sessionID }).pipe(Effect.orElseSucceed(() => undefined))
    const inferred = !event.agent ? yield* caller() : undefined
    const effectiveAgent = event.agent ?? inferred?.agent
    if (effectiveAgent === "explore") {
      if (event.action === "edit" || event.action === "subagent" || event.action === FLOW_PERMISSION) {
        event.effect = "deny"
        return
      }
      if (event.action === "execute" || event.action === "webfetch") {
        // A session-wide allow must not erase explicit action denies. The stock
        // Explore wildcard deny is a baseline, not an explicit URL restriction.
        const session = inferred ?? (yield* caller())
        if (!session) { event.effect = "deny"; return }
        const agent = yield* ctx.agent.get({ agentID: effectiveAgent, location: session.location }).pipe(Effect.orElseSucceed(() => undefined))
        if (!agent?.data) { event.effect = "deny"; return }
        const explicit = [...agent.data.permissions, ...(session.permissions ?? [])].filter(rule => rule.action !== "*" && wildcardMatch(event.action, rule.action, process.platform === "win32"))
        for (const resource of event.resources.length ? event.resources : ["*"]) {
          const rule = explicit.findLast(r => wildcardMatch(resource, r.resource))
          if (rule?.effect === "deny") { event.effect = "deny"; return }
          if (rule?.effect === "ask") event.effect = "ask"
        }
        return
      }
    }
    const target = event.action === SESSION_MOVE_TOOL || event.action === SESSION_RENAME_TOOL
    if (!target && event.action !== INTERNAL_API) return
    const input = event.metadata?.input
    const targetID = input && typeof input === "object" && "sessionID" in input ? input.sessionID : undefined
    const agent = String(event.agent ?? "")
    if (event.action === SESSION_MOVE_TOOL && targetID === event.sessionID && !hasRole(event.sessionID)) {
      const session = yield* ctx.session.get({ sessionID: event.sessionID }).pipe(Effect.catch(() => Effect.succeed(undefined)))
      if (session && (!agent || agent === session.agent) && (session.agent === "sisyphus" || session.agent === "hephaestus") &&
        session.parentID === undefined && session.metadata?.iolaus_dag_run === undefined && session.metadata?.iolaus_dag_node === undefined) return
    }
    if (!agentName(agent) && !categoryName(agent) && (yield* native(event.sessionID))) {
      if (!target || (yield* native(targetID))) return
    }
    event.effect = "deny"
    event.message = event.action === INTERNAL_API ? "Permission denied: opencode_api is restricted for Iolaus sessions."
      : `Permission denied: ${event.action}. Only implementation owners may move their own top-level session.`
  }))
}
