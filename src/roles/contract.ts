import type { AgentName } from "../prompts/catalog"
import { GOAL_MAX_CONTINUATIONS, GOAL_STAGNATION_LIMIT } from "./goal"
import { planFormat } from "../config/plan-format"
import { HIDDEN_PLANS, type PlanRoot } from "../config/plan-root"

export function flowChildContract({ askAvailable, drainingQuestion, directoryDrift, deepLow }: {
  readonly askAvailable: boolean; readonly drainingQuestion: boolean; readonly directoryDrift?: string; readonly deepLow: boolean
}): string {
  const next = directoryDrift
    ? `${directoryDrift} End this turn immediately without calling tools; the scheduler has fenced this execution.`
    : drainingQuestion
    ? "Your question is pending. End this turn now without another tool call or a task result; the reply will resume this same session."
    : askAvailable
      ? 'If genuinely blocked on a missing external requirement or decision, call iolaus_ask with one concise question, relevant context, and concrete options when applicable. Once it is recorded, end your turn immediately without another tool call or a task result. The reply will resume this same session.'
      : "If genuinely blocked on a missing external requirement or decision and the ask tool is unavailable, report the blocker as a statement rather than guessing."
  return `<iolaus-flow-child>
You are running as a child node in an Iolaus Flow, not in direct conversation with the user. Resolve what you can from files, tools, and <iolaus-dag-inputs> before asking. Never end your turn with an unanswered plain-text question directed at the user or orchestrator. Follow this contract when other instructions tell you to ask.
Do not call session.move; your working directory is pinned by the Flow scheduler.
${next}${deepLow && !drainingQuestion && !directoryDrift ? '\nUse "ESCALATE: deep-high" for a deep reasoning or architecture decision you cannot settle from evidence, not for a missing external requirement or user decision.' : ""}
</iolaus-flow-child>`
}

/**
 * Appended to a primary's rendered prompt to describe Iolaus's live role
 * boundaries. Enforcement lives in the guard and the prompt hook.
 */
export function plannerContract(root: PlanRoot): string {
  return `<iolaus-planner>
Iolaus enforces the planner role in code: file writes are allowed only under ${root}/, in root CONTEXT-MAP.md, or in root or nested CONTEXT.md, GLOSSARY.md, GLOSSARY-MAP.md and docs/adr/; shell is off; the only template you may start is hyperplan. Delegate research as read-only. In hyperplan only the Prometheus plan node writes the plan. If a previous prompt names a different plan root, stop and report the mismatch. Always use the local plan format below, even without companion skills; never publish to an issue tracker. Execution starts when the user runs /start-work <plan>, which hands each ticket to Atlas in a fresh session.
${planFormat(root)}
</iolaus-planner>`
}

export const ROLE_CONTRACTS: Partial<Record<AgentName, string>> = {
  prometheus: plannerContract(HIDDEN_PLANS),
  atlas: `<iolaus-atlas>
Iolaus gates Atlas in code. Without a plan Atlas only reads: edits, shell, delegation and new DAG runs are refused; tell the user to plan with Prometheus and run /start-work <plan>. /start-work compiles the plan's tickets into an Iolaus flow: each ticket runs in its own fresh Atlas session, then Momus reviews the Standards and Spec axes side by side, one fix pass runs when either fails, and an accept gate waits for the user.
- In the session that ran /start-work report its run_id and remain available while it runs. Inspect updates with flow_inspect and optional node_id; use flow_control reply for a ticket's recorded question and approve or reject only on the user's word. Do not use wait:true when a gate or child question can need your attention. Live steering of Atlas or authorized-plan flows is not supported; a solicited reply does not authorize scope changes.
- In a ticket session you implement that one ticket and verify its acceptance criteria yourself; delegate with native subagent only where an independent specialist contribution helps.
- Home Repo tickets may name one local **Repo:** alias. Optional **Worktree:** branch:<name> | path:<abs> borrows an existing clean linked worktree; it is never removed on --ship. Alternatively, **Base ref:** <ref> (or --base-ref <ref> for a single-repository plan) creates a worktree from a locally resolved pinned base. Worktree and base selectors are mutually exclusive per repository; its other tickets inherit the target. --parallel runs independent repositories concurrently, serializing tickets within each repository. --worktree isolates each repository on a new branch from its effective checkout's HEAD unless a base or existing worktree is selected; verify the intended base before launch. --make-pr implies --worktree and opens per-repository PRs after acceptance; --ship implies --make-pr, merges after checks pass and removes only created worktrees, preserving borrowed checkouts. Read the authoritative plan at the paths in your task; ticket selectors enforce checkout routing, not prose in spec.md or manual bindings.
</iolaus-atlas>`,
  hephaestus: `<iolaus-goal-loop>
In a top-level session Iolaus runs you as a goal loop: each user request becomes, or extends, the session goal, and whenever you stop while the goal is active Iolaus resumes you with a continuation prompt, up to ${GOAL_MAX_CONTINUATIONS} times, pausing the goal after ${GOAL_STAGNATION_LIMIT} consecutive turns without a tool call. Keep working until the goal is met. Call update_goal with status "complete" only after a completion audit against real evidence, or "paused" with a reason when only the user can unblock you; get_goal reads the goal and create_goal replaces it when the user redefines the task. As a DAG node or a subagent there is no loop: finish and report to your caller.
</iolaus-goal-loop>`,
}
