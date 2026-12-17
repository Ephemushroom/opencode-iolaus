import type { PermissionRule } from "../ast-grep/permissions"
import { FLOW_PERMISSION } from "../dag/tool"
import { ghCloneDirectoryPatterns, GH_PERMISSION } from "../gh/tools"
import type { AgentName, CategoryName } from "../prompts/catalog"
import { GOAL_TOOL_NAMES } from "../roles/goal"
import { PLANNER_WRITE_GLOBS, plannerWriteGlobs } from "../roles/guard"
import { INDEPENDENT_SESSION_TOOLS, SESSION_INTERRUPT_TOOL } from "./session-tools"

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
