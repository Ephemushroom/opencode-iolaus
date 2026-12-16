import { MODE_NAMES, directiveText, parseMode, type AgentName, type ModeName } from "../prompts/catalog"
import { DAG_CHILD_MARKER } from "../prompts/modes/mode-dag"
import { PLANNING_MARKER } from "./plan"

/**
 * Commands that belong to one primary agent. When one arrives in a session running
 * another agent, the prompt hook switches the session to the owner before the turn.
 * `team` stays with whoever runs it.
 */
export const COMMAND_OWNERS = {
  ultrawork: "sisyphus",
  "mass-ulw": "sisyphus",
  hyperplan: "prometheus",
  goal: "hephaestus",
  "start-work": "atlas",
} as const satisfies Record<string, AgentName>

export const ROLE_COMMAND_NAMES = ["goal", "start-work"] as const
export type RoleCommandName = typeof ROLE_COMMAND_NAMES[number]
export type CommandName = typeof MODE_NAMES[number] | RoleCommandName

/**
 * OMO-style spellings. `ulw` is the short form of ultrawork, `ulw-plan` of the
 * planner, and `ulw-execute` of running the plan it wrote. They resolve to the
 * canonical names so ownership, the mode marker and the mode prompt stay one path.
 */
export const COMMAND_ALIASES: Readonly<Record<string, CommandName>> = {
  ulw: "ultrawork",
  ultra: "ultrawork",
  "ulw-plan": "hyperplan",
  "ulw-execute": "start-work",
}

export function canonicalCommand(name: string): CommandName | undefined {
  if ((MODE_NAMES as readonly string[]).includes(name) || (ROLE_COMMAND_NAMES as readonly string[]).includes(name)) return name as CommandName
  return COMMAND_ALIASES[name]
}

export function commandMarker(name: RoleCommandName): string {
  return `<iolaus-command:${name}>`
}

const ROLE = /^(?:<iolaus-command:(goal|start-work)>(?:\n|$)|\/(goal|start-work|ulw-execute)(?=\s|$))/

/**
 * Reads the command from a prompt: the marker a registered command's execute adds,
 * or the bare `/name args` text `opencode run` sends (sometimes quoted).
 */
export function parseCommand(text: string, modes?: readonly ModeName[]): { readonly name: CommandName; readonly args: string } | undefined {
  if (text.includes(PLANNING_MARKER) || text.includes(DAG_CHILD_MARKER)) return undefined
  const head = directiveText(text)
  const role = head.match(ROLE)
  if (role) return { name: (role[1] ?? role[2]) === "goal" ? "goal" : "start-work", args: head.slice(role[0].length).trimStart() }
  const execute = head.match(/^ulw-execute\s+(?!-)(\S[\s\S]*)$/i)
  if (execute) return { name: "start-work", args: execute[1] }
  return parseMode(text, modes)
}

/** The owner a prompt hands the session to: a slash command, or a leading `ulw` keyword. */
export function commandOwner(name: CommandName | ModeName | undefined): AgentName | undefined {
  return name && name in COMMAND_OWNERS ? COMMAND_OWNERS[name as keyof typeof COMMAND_OWNERS] : undefined
}
