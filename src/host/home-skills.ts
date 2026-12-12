import { dirname } from "node:path"
import { Effect } from "effect"
import { Tool, type Skill } from "@opencode/plugin/effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { SessionContext } from "@opencode/plugin/effect/session"
import type { ToolEditor } from "@opencode/plugin/effect/tool"
import { evaluate } from "../ast-grep/permissions"

export function createHomeSkillBridge(
  ctx: Pick<Context, "session" | "agent" | "permission">,
  scope: (sessionID: string) => Effect.Effect<string | undefined>,
  catalog: (home: string, target: string, fresh?: boolean) => Effect.Effect<readonly Skill.Info[]>,
) {
  function inherited(sessionID: SessionContext["sessionID"], fresh: boolean) {
    return Effect.gen(function* () {
      const home = yield* scope(sessionID)
      if (!home) return
      const session = yield* ctx.session.get({ sessionID })
      if (!session.location?.directory) return
      const skills = yield* catalog(home, session.location.directory, fresh)
      return { home, session, skills }
    }).pipe(Effect.orElseSucceed(() => undefined))
  }

  function supplement(event: SessionContext) {
    return Effect.gen(function* () {
      if (!event.tools.skill || !ctx.permission?.assert) return
      const result = yield* inherited(event.sessionID, false)
      if (!result?.skills.length) return
      const agent = yield* ctx.agent.get({ agentID: event.agent })
      if (!agent.data) return
      const rules = [...(agent.data.permissions ?? []), ...(result.session.permissions ?? [])]
      const entries = result.skills.filter((skill) => skill.description?.trim() && skill.autoinvoke !== false && evaluate("skill", skill.id, rules) !== "deny")
        .map(({ id, description }) => `- skill(${JSON.stringify({ id })}): ${description}`)
      if (entries.length) event.system.push({ type: "text", text: `Additional Home Repo skills available in this session:\n${entries.join("\n")}` })
    }).pipe(Effect.ignore)
  }

  function wrap(editor: ToolEditor) {
    if (!ctx.permission?.assert || !editor.update) return
    editor.update("skill", (tool) => {
      const native = tool.execute
      tool.execute = (input, call) => Effect.gen(function* () {
        if (!input || typeof input !== "object" || typeof input.id !== "string" || Object.keys(input).length !== 1) return yield* native(input, call)
        const result = yield* inherited(call.sessionID, true)
        const skill = result?.skills.find(({ id }) => id === input.id)
        if (!result || !skill || result.session.agent !== call.agent) return yield* native(input, call)
        yield* ctx.permission.assert({
          sessionID: call.sessionID, agent: call.agent, action: "skill", resources: [skill.id], save: [skill.id],
          source: { type: "tool", messageID: call.messageID, id: call.id },
        })
        // An approval can outlive a reference, a checkout, or the current execution.
        const active = yield* inherited(call.sessionID, true)
        const selected = active?.skills.find(({ id }) => id === skill.id)
        if (!active || active.home !== result.home || active.session.agent !== call.agent ||
            active.session.location.directory !== result.session.location.directory ||
            selected?.path !== skill.path || selected.content !== skill.content || selected.name !== skill.name) {
          return yield* Effect.fail(new Tool.Error({ message: `Home Repo skill ${skill.id} changed or is no longer available` }))
        }
        const directory = dirname(skill.path)
        const content = [
          `<skill_content name="${skill.name}">`, `# Skill: ${skill.name}`, "", skill.content.trim(), "",
          `Base directory for this skill: ${directory}`,
          "Resolve relative paths in this skill from this base directory.",
          "</skill_content>",
        ].join("\n")
        return { output: { directory, content }, content, metadata: { name: skill.name, directory } }
      })
    })
  }
  return { supplement, wrap }
}
