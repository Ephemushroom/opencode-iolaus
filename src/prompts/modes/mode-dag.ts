import { parseMode, type ModeName } from "../catalog"

/** Modes that run as a DAG template rather than as a prompt alone. */
export const DAG_MODE_TEMPLATES: Partial<Record<ModeName, "ultrawork" | "hyperplan" | "team">> = { ultrawork: "ultrawork", hyperplan: "hyperplan", team: "team" }

/**
 * Iolaus's team mode prompt. OMO's team mode drives its own team_* tools, which
 * Iolaus does not have; here a team is the DAG template of the same name.
 */
export const TEAM_DAG_MODE_PROMPT = `<iolaus-team-mode>
Team mode: the task is built by several workers in parallel, each on its own git branch, and integrated on one branch the user merges. The team is an Iolaus DAG: a lead splits the task, members build their assignments in separate worktrees, the lead merges their branches in an integration worktree and runs the checks, a reviewer judges the result, and the user accepts it. Choose members by the work (repeat a lane for two workers of the same kind; default two deep-low) and the lead only when the default unspecified-high does not fit.
</iolaus-team-mode>`

export const DAG_CHILD_MARKER = "<iolaus-dag-child>"

export type UltraworkTierOption = "light" | "heavy"
export type UltraworkDirective = { readonly tier?: UltraworkTierOption; readonly review?: false; readonly task: string }

export function parseUltraworkDirective(text: string): UltraworkDirective {
  const prefix = parseMode(text, ["ultrawork"])
  let task = prefix?.args ?? text.trim()
  let tier: UltraworkTierOption | undefined
  let review: false | undefined
  const bare = prefix && task.match(/^(heavy|light)\s+(?=\S)/i)
  if (bare) {
    tier = bare[1].toLowerCase() === "heavy" ? "heavy" : "light"
    task = task.slice(bare[0].length)
  }
  while (true) {
    const flag = task.match(/^(--heavy|--light|--no-review)(?=\s|$)/)
    if (!flag) break
    if (flag[1] === "--no-review") review = false
    else tier = flag[1] === "--heavy" ? "heavy" : "light"
    task = task.slice(flag[0].length).trimStart()
  }
  return { ...(tier ? { tier } : {}), ...(review === false ? { review } : {}), task }
}

/**
 * `mass-ulw`: unlike the template modes, nobody hands the agent a graph. The
 * agent writes the dependency graph itself and starts it through tools.flow.start,
 * one run per phase, because the phases gate each other: a later phase consumes
 * the settled results of the earlier one.
 */
export const MASS_ULW_MODE_PROMPT = `<iolaus-mass-ulw-mode>
Mass ultrawork: order phases by their dependency on the previous result.

- Split the task into phases where each phase's output is the next phase's input. Independent work inside a phase is one run with parallel nodes joined by a downstream node that binds \`inputs: [{"node": "*"}]\`.
- One run per phase. A phase starts only after the previous run settled; inspect its committed results and include the needed evidence and provenance in the new run's task prompts. Within each run, use \`stages\` / \`after\` or explicit \`inputs\` for result bindings; bindings name upstream nodes in that run, not another run.
- Give every node the completion condition of the step it owns, and an agent from the advertised ids.
- A gate is the user's decision: pause the run, show the pending node's result, and wait.
- Report the settled result of every node, and the verdict of any review node.
</iolaus-mass-ulw-mode>`

/** Appended to a mode prompt: what the first tool call must be, per mode. */
export function modeDagInstruction(mode: ModeName, userText?: string, root = ".iolaus/plans", continued = false): string | undefined {
  const directive = mode === "ultrawork" && userText !== undefined ? parseUltraworkDirective(userText) : undefined
  const args = userText === undefined ? undefined : parseMode(userText)?.args ?? userText.trim()
  if ((directive?.task ?? args) === "") return "Ask the user for the missing task and stop. Do not start a Flow."
  if (continued) return `Check the previous action before proceeding. If this request's ${mode} run started, report its run_id and use the existing run only. If delivery is uncertain, establish its status before doing anything else. Only if no run was created, finish the requested launch with the original options. Do not implement the task here.`
  if (mode === "mass-ulw") {
    return `<iolaus-mode-dag mode="mass-ulw">
This mode runs through Flow. Write the dependency graph first and start it via Code Mode \`tools.flow.start(...)\`: one run per phase, edges expressed with \`stages\` / \`after\` or raw \`dependsOn\` + \`inputs\`, every node's completion condition in the node that consumes its result. Start the first phase, report its run_id, and end the turn rather than blocking on wait. On a wake notice, inspect the existing run with native \`flow_inspect\`; handle gates and child questions with \`flow_control\` as described in the native contract. Start the next phase only after verifying the previous phase's committed success; carry the needed results and provenance into its task prompts (\`inputs\` binds only within a run). Do not start implementing inside this turn before the first run exists.
</iolaus-mode-dag>`
  }
  const template = DAG_MODE_TEMPLATES[mode]
  if (!template) return undefined
  let tierInstruction = template === "ultrawork"
    ? ` Classify the task before creating the run: light is the default for known patterns and routine local changes, with no extra reviewer. Choose heavy only for new abstractions, security/auth, schema migrations, concurrency/state machines, cross-domain refactors, or an explicit user review request. Pass tier: "light" | "heavy" in the template object with the selected value. Light work still requires the implementer's real checks and evidence; heavy work earns review, same-session fixes and Delta-only re-review. Honor an explicit skip with review: false.`
    : ""
  const taskInstruction = "<verbatim user task without the mode prefix (including plan in ulw plan), marker, enclosing command quotes or consumed options>"
  let optionsInstruction = template === "ultrawork" ? ', "tier": <"light" or "heavy", as classified above>' : ""
  if (directive && (directive.tier !== undefined || directive.review === false)) {
    tierInstruction = directive.review === false
      ? ' The user explicitly requested no review. Pass "review": false and omit reviewKind; this overrides tier-based review.'
      : directive.tier === "heavy"
        ? ' The user explicitly pinned heavy tier. Pass "tier": "heavy"; do not downgrade to light.'
        : ' The user explicitly pinned light tier. Pass "tier": "light" with no extra reviewer; omit review and reviewKind.'
    const count = args!.slice(0, -directive.task.length).trim().split(/\s+/).length
    tierInstruction += ` After the mode prefix or marker, skip exactly ${count} leading option token(s) and surrounding whitespace. Pass the remaining user task verbatim, preserving internal whitespace and quotes. The implementer still runs real checks and reports evidence.`
    optionsInstruction = `${directive.tier ? `, "tier": "${directive.tier}"` : ""}${directive.review === false ? ', "review": false' : ""}`
  }
  return `<iolaus-mode-dag template="${template}">
This mode runs as an Iolaus DAG.${tierInstruction} On the initial request, call Code Mode tools.flow.template({"template": "${template}", "task": ${taskInstruction}${optionsInstruction}}); do not start the work yourself. Creation returns while the flow continues: report its run_id and end the turn. Do not block on flow_inspect with wait: true across gates or child questions. Completion, failure, gates, and child questions wake this conversation (queued if busy); cancellation and owner-model rescue do not. On a wake notice, inspect the existing run with native flow_inspect rather than creating another, and operate it with native flow_control. Present gates for the user's decision; use flow_control with action: "reply" to answer a child question as described in the native contract. Inspect the committed results before reporting an outcome.${template === "team" ? " Pass members (and lead) in the template when the task calls for other lanes than the defaults. Report the integration branch; merging it is the user's decision." : ""}${template === "hyperplan" ? ` The approved plan is in ${root}/<plan>/; tell the user that /start-work <plan> hands it to Atlas.` : ""}
</iolaus-mode-dag>`
}
