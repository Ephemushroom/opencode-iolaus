import { HIDDEN_PLANS, VISIBLE_PLANS, type PlanRoot } from "./plan-root"

export const SPEC_METADATA = `Spec YAML frontmatter: type: spec, id: <slug>, title, status: proposed, created and updated (ISO YYYY-MM-DD), tasks and knowledge (lists, [] if empty).`
export const TICKET_METADATA = `Ticket YAML frontmatter: type: ticket, id: 'NN' (quoted), plan: <slug>, title, status: pending, repo (alias or null), blocked_by (list of quoted IDs or []), spec: '[[work/plans/<slug>/spec]]'.`
export const BODY_AUTHORITY = `Execution uses the Markdown body H1, **Blocked by:**, **Repo:** and optional selectors, never metadata.`

export function planFormat(root: PlanRoot): string {
  return `Iolaus plan format (checked by the plugin before /start-work accepts it):${root === VISIBLE_PLANS ? `
Prepend YAML between --- lines, one field per line. ${SPEC_METADATA} ${TICKET_METADATA} Use the plan directory name for <slug>. ${BODY_AUTHORITY}` : ""}
- ${root}/<plan>/spec.md: problem, solution, relevant user stories, decisions and trade-offs, observable test boundaries and exclusions. Keep diagrams, tables and concise contract examples that explain decisions. Omit source paths and implementation listings.
- ${root}/<plan>/tickets/NN-<name>.md, one per tracer-bullet vertical slice that fits one fresh context window. Each body starts with "# NN: <title>", has a line "**Blocked by:** None" or "**Blocked by:** 01, 02", then what to build and "- [ ]" acceptance criteria.
- For multi-repo plans from a Home Repo, optionally add "**Repo:** <reference-alias>" to each ticket. Name one registered local reference; omitted means the Home Repo. Split cross-repo slices into separate tickets linked by Blocked by.
- Optional "**Worktree:** branch:<exact-local-branch> | path:<absolute-checkout-path>" borrows an existing clean linked worktree, never removed on --ship. Alternatively, "**Base ref:** <ref>" creates a worktree from a locally resolved pinned base; --base-ref <ref> supplies the command-level base for a single-repository plan. Worktree and base selectors are mutually exclusive per repository; other tickets in that repository inherit the target, and conflicting selectors are rejected. Ticket selectors enforce checkout routing; spec.md remains human context, not a routing override.
- <plan> is lowercase letters, digits, ".", "_" or "-".`
}

export const PLAN_FORMAT = planFormat(HIDDEN_PLANS)
