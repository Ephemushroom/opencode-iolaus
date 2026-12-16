import type { AgentName } from "../prompts/catalog"
import { GOAL_MAX_CONTINUATIONS, GOAL_STAGNATION_LIMIT } from "./goal"
import { planFormat } from "../config/plan-format"
import { HIDDEN_PLANS, type PlanRoot } from "../config/plan-root"

export function flowChildContract({ askAvailable, drainingQuestion, directoryDrift, deepLow, canEscalate }: {
  readonly askAvailable: boolean; readonly drainingQuestion: boolean; readonly directoryDrift?: string; readonly deepLow: boolean; readonly canEscalate?: boolean
}): string {
  if (directoryDrift || drainingQuestion) return `<iolaus-flow-child>
${directoryDrift ?? "Your question is pending or the current turn has not been delivered."} End this turn now without another tool call or a task result. Wait for the scheduler.
</iolaus-flow-child>`
  const next = askAvailable
      ? 'If blocked on a missing external requirement or decision, call iolaus_ask with a single question string containing the relevant context and any concrete options. Once it is recorded, end your turn immediately without another tool call or a task result. The reply will resume this same session.'
      : "If genuinely blocked on a missing external requirement or decision and the ask tool is unavailable, report the blocker as a statement rather than guessing."
  return `<iolaus-flow-child>
You are running as a child node in an Iolaus Flow, not in direct conversation with the user. Resolve what you can from files, tools, and <iolaus-dag-inputs> before asking. Never end your turn with an unanswered plain-text question directed at the user or orchestrator. Follow this contract when other instructions tell you to ask.
Do not call session.move; your working directory is pinned by the Flow scheduler.
${next}${deepLow ? canEscalate
    ? '\nFor a reasoning or architecture decision you cannot settle from evidence, report findings and end with the standalone line "ESCALATE: deep-high" to request a rerun, not for a missing external requirement or user decision.'
    : '\nAutomatic escalation is unavailable. Report the unresolved decision and evidence as a blocker rather than guessing.' : ""}
</iolaus-flow-child>`
}

/**
 * Appended to a primary's rendered prompt to describe Iolaus's live role
 * boundaries. Enforcement lives in the guard and the prompt hook.
 */
export function plannerContract(root: PlanRoot, child = false, writable = true): string {
  return `<iolaus-planner>
${writable ? `Write only under ${root}/, in root CONTEXT-MAP.md, or root or nested CONTEXT.md, GLOSSARY.md, GLOSSARY-MAP.md and docs/adr/.` : "Inspection only: no editor is available; report missing access before writing a plan."} No shell or implementation, including by proxy. ${child ? "Complete only the assigned step and report to the caller." : "In hyperplan only the Prometheus plan node writes the plan."} If earlier instructions name another plan root, stop and report the mismatch. Keep plans local; the user starts execution with /start-work <plan>.
${planFormat(root)}
</iolaus-planner>`
}

export const ROLE_CONTRACTS: Partial<Record<AgentName, string>> = {
  prometheus: plannerContract(HIDDEN_PLANS),
  atlas: `<iolaus-atlas>
Inspect the existing run's actual ticket, review and delivery nodes. Standard runs review Standards and Spec separately; --light combines or skips review, --no-review omits it. Only a recorded user decision can accept the work. Live steering is unavailable for authorized plans.
- Home Repo tickets may name one local **Repo:** alias. Optional **Worktree:** branch:<name> | path:<abs> borrows an existing clean linked worktree; it is never removed on --ship. Alternatively, **Base ref:** <ref> (or --base-ref <ref> for a single-repository plan) creates a worktree from a locally resolved pinned base. Worktree and base selectors are mutually exclusive per repository; its other tickets inherit the target. --parallel runs independent repositories concurrently, serializing tickets within each repository. --worktree isolates each repository on a new branch from its effective checkout's HEAD unless a base or existing worktree is selected; verify the intended base before launch. --make-pr implies --worktree and opens per-repository PRs after acceptance; --ship implies --make-pr, merges after checks pass and removes only created worktrees, preserving borrowed checkouts. Read the authoritative plan at the paths in your task; ticket selectors enforce checkout routing, not prose in spec.md or manual bindings.
</iolaus-atlas>`,
  hephaestus: `<iolaus-goal-loop>
Continue an active goal until the requested outcome is verified. Read the full objective with get_goal when a preview omits content. Use update_goal with status "complete" only after mapping each requirement to evidence, or "paused" with the reason when only the user can unblock you. Respect pause and clear. The loop pauses after ${GOAL_STAGNATION_LIMIT} consecutive turns without a tool call or ${GOAL_MAX_CONTINUATIONS} continuations.
</iolaus-goal-loop>`,
}
