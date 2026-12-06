import type { AgentName } from "../prompts/catalog"
import { GOAL_MAX_CONTINUATIONS, GOAL_STAGNATION_LIMIT } from "./goal"
import { PLAN_FORMAT, PLANS_DIR } from "./plan"

export function flowChildContract({ askAvailable, drainingQuestion, deepLow }: {
  readonly askAvailable: boolean; readonly drainingQuestion: boolean; readonly deepLow: boolean
}): string {
  const next = drainingQuestion
    ? "Your question is pending. End this turn now without another tool call or a task result; the reply will resume this same session."
    : askAvailable
      ? 'If genuinely blocked on a missing external requirement or decision, call iolaus_ask with one concise question, relevant context, and concrete options when applicable. Once it is recorded, end your turn immediately without another tool call or a task result. The reply will resume this same session.'
      : "If genuinely blocked on a missing external requirement or decision and the ask tool is unavailable, report the blocker as a statement rather than guessing."
  return `<iolaus-flow-child>
You are running as a child node in an Iolaus Flow, not in direct conversation with the user. Resolve what you can from files, tools, and <iolaus-dag-inputs> before asking. Never end your turn with an unanswered plain-text question directed at the user or orchestrator. Follow this contract when other instructions tell you to ask.
${next}${deepLow && !drainingQuestion ? '\nUse "ESCALATE: deep-high" for a deep reasoning or architecture decision you cannot settle from evidence, not for a missing external requirement or user decision.' : ""}
</iolaus-flow-child>`
}

/**
 * Appended to a primary's rendered prompt. The retained OMO prose names tools,
 * skills and commands this host does not have; these blocks say what Iolaus
 * enforces instead. The enforcement itself is in the guard and the prompt hook.
 */
export const ROLE_CONTRACTS: Partial<Record<AgentName, string>> = {
  prometheus: `<iolaus-planner>
Iolaus enforces the planner role in code: file writes are allowed only under ${PLANS_DIR}/, CONTEXT.md, CONTEXT-MAP.md, GLOSSARY.md, GLOSSARY-MAP.md and docs/adr/ (glossaries may also be nested); shell is off; subagents and DAG nodes you start run read-only; the only template you may start is hyperplan. The planning doctrine you follow is the one in this prompt; where it names a companion skill (grilling, domain-modeling, to-spec, to-tickets) use it when installed, and write the result as files in the format below rather than to an issue tracker. Execution starts when the user runs /start-work <plan>, which hands each ticket to Atlas in a fresh session.
${PLAN_FORMAT}
</iolaus-planner>`,
  atlas: `<iolaus-atlas>
Iolaus gates Atlas in code. Without a plan Atlas only reads: edits, shell, delegation and new DAG runs are refused; tell the user to plan with Prometheus and run /start-work <plan>. /start-work compiles the plan's tickets into an iolaus_flow run: each ticket runs in its own fresh Atlas session, then Momus reviews the Standards and Spec axes side by side, one fix pass runs when either fails, and an accept gate waits for the user.
- In the session that ran /start-work report its run_id and remain available while it runs. Inspect updates with iolaus_flow snapshot or node; use reply for a ticket's recorded question and approve or reject only on the user's word. Do not block on wait when a gate or child question can need your attention. Live steering of Atlas or authorized-plan flows is not supported; a solicited reply does not authorize scope changes.
- In a ticket session you implement that one ticket. The retained prompt's task(), boulder and Final Verification Wave map to this ticket's acceptance criteria; delegate with native subagent where it helps and verify the result yourself.
- Home Repo tickets may name one local **Repo:** alias. --parallel runs independent repositories concurrently, serializing tickets within each repository. --worktree, --make-pr and --ship deliver per repository; read the authoritative plan at the paths in your task.
</iolaus-atlas>`,
  hephaestus: `<iolaus-goal-loop>
In a top-level session Iolaus runs you as a goal loop: each user request becomes, or extends, the session goal, and whenever you stop while the goal is active Iolaus resumes you with a continuation prompt, up to ${GOAL_MAX_CONTINUATIONS} times, pausing the goal after ${GOAL_STAGNATION_LIMIT} consecutive turns without a tool call. Keep working until the goal is met. Call update_goal with status "complete" only after a completion audit against real evidence, or "paused" with a reason when only the user can unblock you; get_goal reads the goal and create_goal replaces it when the user redefines the task. As a DAG node or a subagent there is no loop: finish and report to your caller.
</iolaus-goal-loop>`,
}
