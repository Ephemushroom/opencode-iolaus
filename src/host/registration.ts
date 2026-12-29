import { Effect, type Scope } from "effect"
import { Agent, Model } from "@opencode/plugin/effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { Options } from "../config/options"
import {
  AGENT_DESCRIPTIONS, CATEGORY_DESCRIPTIONS, MODE_NAMES, PRIMARY_AGENTS, agentID, categoryID, displayName, modeMarker,
  parseMode, type AgentName, type CategoryName, type ModeName,
} from "../prompts/catalog"
import { modelString, resolveLane, type LaneAssignment, type ModelsConfig } from "../config/models"
import { DAG_MODE_TEMPLATES } from "../prompts/modes/mode-dag"
import { COMMAND_ALIASES, COMMAND_OWNERS, commandMarker } from "../roles/command"
import { agentPermissionRules, categoryPermissionRules } from "./permissions"
import { trace } from "../shared/trace"
import { wildcardMatch, type PermissionRule } from "../ast-grep/permissions"

/** A user may own the same name or override the built-in edit deny later. */
export function readOnlyMomus(info?: { system?: unknown; mode: string; permissions: readonly PermissionRule[] }) {
  if (!info || info.system !== agentMarker("momus") || info.mode !== "subagent") return false
  const deny = info.permissions.findLastIndex(rule => rule.action === "edit" && rule.resource === "*" && rule.effect === "deny")
  return deny >= 0 && !info.permissions.slice(deny + 1).some(rule => wildcardMatch("edit", rule.action) && rule.effect !== "deny")
}

/** Host agents whose id Iolaus takes over: the host registers `explore` itself (plugin `opencode.agent`). */
const REPLACES_HOST = new Set<AgentName>(["explore"])

export function agentMarker(name: AgentName): string {
  return `<iolaus-agent:${name}>`
}

export function categoryMarker(name: CategoryName): string {
  return `<iolaus-category:${name}>`
}

export interface RegistrationPlan {
  readonly agents: Map<AgentName, LaneAssignment | undefined>
  readonly categories: Map<CategoryName, LaneAssignment | undefined>
}

export function planRegistration(options: Options, config: ModelsConfig): RegistrationPlan {
  return {
    agents: new Map(options.agents.map((name) => [name, resolveLane(name, config)])),
    categories: new Map(options.categories.map((name) => [name, resolveLane(name, config)])),
  }
}

function applyModel(agent: { model?: unknown }, assignment: LaneAssignment | undefined): void {
  if (!assignment) return
  agent.model = Model.Ref.parse(modelString(assignment)) as typeof agent.model
}

/**
 * Iolaus follows its models config directly: every registered lane carries a
 * pinned model, and a lane whose chain and config both name no model is not
 * registered. Provider connectivity and subscription state are not consulted.
 */
export function registerAgents(
  ctx: { agent: Pick<Context["agent"], "transform">; location?: { directory: string } },
  options: Options,
  config: ModelsConfig = {},
): Effect.Effect<RegistrationPlan, never, Scope.Scope> {
  const plan = planRegistration(options, config)
  return ctx.agent.transform((editor) => {
    for (const [name, assignment] of plan.agents) {
      const id = agentID(name)
      const existing = editor.get(id)
      // `explore` is the host's own agent; Iolaus replaces it. Any other id already defined elsewhere is left alone.
      const takeover = existing !== undefined && REPLACES_HOST.has(name) && existing.system !== agentMarker(name)
      if (existing && existing.system !== agentMarker(name) && !takeover) continue
      if (!assignment) {
        if (existing) editor.remove(id)
        trace("iolaus.agent.hidden", { agent: id, reason: "no configured model" })
        continue
      }
      editor.update(id, (agent) => {
        applyModel(agent, assignment)
        if (existing && !takeover) {
          if (name === "prometheus" && ctx.location) {
            // Refresh only our edit block on transform replay; keep later host rules intact.
            const rules = agentPermissionRules(name, ctx.location.directory)
            const suffix = rules.filter(rule => rule.action !== "edit")
            const end = agent.permissions.findIndex((_, i) => suffix.every((rule, offset) => {
              const current = agent.permissions[i + offset]
              return current?.action === rule.action && current.resource === rule.resource && current.effect === rule.effect
            }))
            const start = agent.permissions.slice(0, end).findLastIndex(rule => rule.action === "edit" && rule.effect === "deny" && rule.resource === "*")
            if (start >= 0 && end > start && agent.permissions.slice(start + 1, end).every(rule => rule.action === "edit" && rule.effect === "allow")) {
              agent.permissions.splice(start, end - start, ...rules.filter(rule => rule.action === "edit"))
            }
          }
          return
        }
        // The host's explore rules would otherwise stay ahead of ours; start from the host's default rule list.
        if (takeover) agent.permissions.splice(0, agent.permissions.length, ...Agent.Info.default(Agent.ID.make(id)).permissions)
        agent.name = Agent.Name.make(displayName(name))
        agent.description = AGENT_DESCRIPTIONS[name]
        agent.mode = PRIMARY_AGENTS.has(name) ? "primary" : "subagent"
        agent.system = agentMarker(name)
        agent.permissions.push(...agentPermissionRules(name, ctx.location?.directory))
      })
      if (takeover) trace("iolaus.agent.replaced", { agent: id, previous: String(existing.name) })
      trace("iolaus.agent.model", { agent: id, name: String(editor.get(id)?.name ?? id), model: assignment.model, variant: assignment.variant ?? null, source: assignment.source })
    }
    for (const [name, assignment] of plan.categories) {
      const id = categoryID(name)
      const existing = editor.get(id)
      if (existing && existing.system !== categoryMarker(name)) continue
      if (!assignment) {
        if (existing) editor.remove(id)
        trace("iolaus.category.hidden", { category: id, reason: "no configured model" })
        continue
      }
      editor.update(id, (agent) => {
        applyModel(agent, assignment)
        if (existing) return
        agent.name = Agent.Name.make(displayName(name))
        agent.description = CATEGORY_DESCRIPTIONS[name]
        agent.mode = "subagent"
        agent.system = categoryMarker(name)
        agent.permissions.push(...categoryPermissionRules(name))
      })
      trace("iolaus.agent.model", { agent: id, name: String(editor.get(id)?.name ?? id), model: assignment.model, variant: assignment.variant ?? null, source: assignment.source })
    }
  }).pipe(Effect.as(plan))
}

export function modeDispatchText(mode: ModeName, task: string): string {
  return `${modeMarker(mode)}\n${task}`
}

export function registerModes(ctx: {
  command: Pick<Context["command"], "transform">
  session: Pick<Context["session"], "prompt">
}, options: Options): Effect.Effect<void, never, Scope.Scope> {
  return ctx.command.transform((editor) => {
    editor.add({
      name: "project",
      description: "Workspace projects: new <id> [title], list, join, leave, focus, unfocus, adopt, status, delivery, close, reopen.",
      execute: ({ sessionID, prompt, delivery }) => ctx.session.prompt({
        ...prompt, sessionID, delivery, text: `/project ${prompt.text ?? ""}`,
      }).pipe(Effect.asVoid),
    })
    editor.add({
      name: "wiki",
      description: "Use the wiki skill to look up, preview or record Home knowledge.",
      execute: ({ sessionID, prompt, delivery }) => ctx.session.prompt({
        ...prompt, sessionID, delivery, text: `/wiki ${prompt.text ?? ""}`,
      }).pipe(Effect.asVoid),
    })
    for (const mode of options.modes) {
      editor.add({
        name: mode,
        description: mode === "team" ? "Coordinate named members around a shared goal, task board and mailbox." : DAG_MODE_TEMPLATES[mode]
          ? `Run the task with the Iolaus "${DAG_MODE_TEMPLATES[mode]}" DAG template.`
          : `Apply the ${mode} prompt with native OpenCode tools.`,
        execute: ({ sessionID, prompt, delivery }) => ctx.session.prompt({
          ...prompt,
          sessionID,
          text: modeDispatchText(mode, prompt.text ?? ""),
          delivery,
        }).pipe(Effect.tap(() => Effect.sync(() => trace("iolaus.mode.dispatched", { mode, sessionID, dag: DAG_MODE_TEMPLATES[mode] ?? null })))),
      })
    }
    // OMO-style aliases: `/ulw`, `/ulw-plan` and `/ulw-execute` dispatch the
    // canonical mode or role, so a user who types the short form gets the same
    // path as the long one.
    for (const [alias, canonical] of Object.entries(COMMAND_ALIASES)) {
      const isMode = (MODE_NAMES as readonly string[]).includes(canonical)
      if (isMode && !options.modes.includes(canonical as ModeName) && !(alias === "ulw" && options.modes.includes("hyperplan"))) continue
      if (!isMode && !options.agents.includes(COMMAND_OWNERS[canonical as keyof typeof COMMAND_OWNERS])) continue
      editor.add({
        name: alias,
        description: isMode
          ? `Alias for /${canonical}: ${DAG_MODE_TEMPLATES[canonical as ModeName] ? "run the task as its DAG template" : "apply its mode prompt"}.`
          : `Alias for /${canonical}.`,
        execute: ({ sessionID, prompt, delivery }) => {
          const args = prompt.text ?? ""
          const mode = isMode && parseMode(`/${alias} ${args}`)
          const text = mode ? modeDispatchText(mode.name, mode.args) : `${commandMarker(canonical as "goal" | "start-work")}\n${args}`
          return ctx.session.prompt({ ...prompt, sessionID, text, delivery }).pipe(Effect.asVoid)
        },
      })
    }
    // Role commands: the prompt hook switches the session to the owner and acts on the marker.
    const roles = [
      { name: "goal", owner: "hephaestus", description: "Hand the task to Hephaestus as a goal it keeps working on until done." },
      { name: "start-work", owner: "atlas", description: "Start Atlas on a Prometheus plan: /start-work <plan> runs each ticket in a fresh session." },
    ] as const
    for (const role of roles) {
      if (!options.agents.includes(role.owner)) continue
      editor.add({
        name: role.name,
        description: role.description,
        execute: ({ sessionID, prompt, delivery }) => ctx.session.prompt({ ...prompt, sessionID, text: `${commandMarker(role.name)}\n${prompt.text ?? ""}`, delivery }).pipe(Effect.asVoid),
      })
    }
  }).pipe(Effect.asVoid)
}
