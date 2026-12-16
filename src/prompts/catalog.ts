export const AGENT_NAMES = [
  "sisyphus", "hephaestus", "prometheus", "atlas", "sisyphus-junior",
  "oracle", "librarian", "explore", "metis", "momus", "multimodal-looker",
] as const
export type AgentName = typeof AGENT_NAMES[number]

export const MODE_NAMES = ["ultrawork", "hyperplan", "team", "mass-ulw"] as const
export type ModeName = typeof MODE_NAMES[number]

export const CATEGORY_NAMES = [
  "visual-engineering", "ultrabrain", "deep-low", "deep-high", "artistry",
  "quick", "unspecified-low", "unspecified-high", "writing",
] as const
export type CategoryName = typeof CATEGORY_NAMES[number]

export const PRIMARY_AGENTS: ReadonlySet<AgentName> = new Set<AgentName>(["sisyphus", "hephaestus", "prometheus", "atlas"])

export const AGENT_DESCRIPTIONS: Record<AgentName, string> = {
  sisyphus: "Coordinates work through native OpenCode delegation.",
  hephaestus: "Autonomous goal loop on any model: keeps working until the session goal is met (/goal).",
  prometheus: "Plans only: writes spec and tickets in the active plan directory, never implements (/hyperplan).",
  atlas: "Implements a Prometheus plan through /start-work, one fresh session per ticket; read-only until then.",
  "sisyphus-junior": "Implements a focused task without further delegation.",
  oracle: "Read-only architectural advice and difficult debugging.",
  librarian: "Read-only documentation and external source research.",
  explore: "Read-only codebase discovery.",
  metis: "Read-only plan analysis and ambiguity discovery.",
  momus: "Read-only plan review and verification.",
  "multimodal-looker": "Analyzes media using native read.",
}

// One-line lane descriptions follow OMO's builtin category definitions.
export const CATEGORY_DESCRIPTIONS: Record<CategoryName, string> = {
  "visual-engineering": "Visual design, UI/UX, frontend, styling, animation, and design systems.",
  ultrabrain: "Genuinely hard, logic-heavy tasks. Give clear goals only, not step-by-step instructions.",
  "deep-low": "Default deep lane: one goal, one deliverable, decisions the child can settle from what it reads. 3D graphics, computer/browser use, CAPTCHA, multimodal, backend, logic and algorithm work is routed here.",
  "deep-high": "Escalation deep lane: a goal whose central decision cannot be settled from evidence alone. Same one-goal, one-deliverable contract as deep-low.",
  artistry: "Complex problem-solving with unconventional, creative approaches beyond standard patterns.",
  quick: "Trivial tasks: single file changes, typo fixes, simple modifications.",
  "unspecified-low": "Tasks that do not fit other categories, low effort required.",
  "unspecified-high": "Tasks that do not fit other categories, high effort required.",
  writing: "Documentation, prose, technical writing.",
}

/** Agent ids are the bare names. Only `explore` exists in the host too; Iolaus takes that id over at registration. */
export function agentID(name: AgentName): string {
  return name
}

export function agentName(id: string): AgentName | undefined {
  return AGENT_NAMES.find((name) => agentID(name) === id)
}

/** Display name shown in the host UI: `sisyphus-junior` → `Sisyphus Junior`. The id remains the bare name. */
export function displayName(name: AgentName | CategoryName): string {
  return name.split("-").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ")
}

export function categoryID(name: CategoryName): string {
  return name
}

export function categoryName(id: string): CategoryName | undefined {
  return CATEGORY_NAMES.find((name) => categoryID(name) === id)
}

export function modeMarker(mode: ModeName): string {
  return `<iolaus-mode:${mode}>`
}

/**
 * Keyword aliases at the start of a prompt, taken from OMO's habits:
 * - `ulw` / `ultrawork <task>`: Sisyphus enters ultrawork and the run is a flow.
 * - `ulw plan <request>` / `ulw-plan`: Prometheus writes a reviewed plan first.
 * - `ulw-execute <plan>`: Atlas runs that plan (the same thing as `/start-work`).
 * - `mass-ulw <task>`: the main agent writes the dependency graph itself and
 *   starts it through Code Mode tools.flow.start, one run per phase.
 * Order matters: the longer forms are tested before the bare `ulw`.
 */
const MODE_ALIASES: ReadonlyArray<readonly [RegExp, ModeName]> = [
  [/^(?:mass[-\s]?ulw)(?=\s|$)/i, "mass-ulw"],
  [/^ulw(?:-|\s+)?plan(?=\s|$)/i, "hyperplan"],
  [/^(?:ultrawork|ulw)(?=\s|$)/i, "ultrawork"],
]

export function directiveText(text: string): string {
  const head = text.trim()
  return head.startsWith('"') && head.endsWith('"') ? head.slice(1, -1).trim() : head
}

export function parseMode(text: string, enabled: readonly ModeName[] = MODE_NAMES) {
  const head = directiveText(text)
  const match = (name: ModeName, length: number) => enabled.includes(name)
    ? { name, args: head.slice(length).trimStart() } : undefined
  for (const mode of MODE_NAMES) {
    const marker = modeMarker(mode)
    if (head === marker || head.startsWith(`${marker}\n`)) return match(mode, marker.length)
    if (head.startsWith(`/${mode}`) && (head.length === mode.length + 1 || /\s/.test(head[mode.length + 1]))) return match(mode, mode.length + 1)
  }
  const ultra = head.match(/^\/ultra(?=\s|$)/i)
  if (ultra) return match("ultrawork", ultra[0].length)
  const slash = head.startsWith("/") ? 1 : 0
  for (const [pattern, mode] of MODE_ALIASES) {
    const prefix = head.slice(slash).match(pattern)
    if (prefix) return match(mode, slash + prefix[0].length)
  }
}

export function explicitMode(text: string): ModeName | undefined {
  return parseMode(text)?.name
}
