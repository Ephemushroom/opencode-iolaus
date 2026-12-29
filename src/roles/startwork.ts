import { execFileSync } from "node:child_process"
import { join } from "node:path"
import type { DagDefinition, DagNodeDefinition } from "../dag/types"
import { STRICT_REVIEW_CONTRACT, reviewVerdictCondition } from "../dag/verdict"
import { ticketMarker, type Plan } from "./plan"
import type { PlanTargets } from "./targets"
import { validateBaseRef } from "../homerepo/git"
import { COMBINED_REVIEW, SPEC_REVIEW, STANDARDS_REVIEW } from "../prompts/agents/specialists/momus-intent"
import { reviewPolicy } from "../dag/review-policy"
import { taskSignals } from "../review/contract"

const reviewRules = {
  "Standards only": STANDARDS_REVIEW,
  "Spec only": SPEC_REVIEW,
  "Standards and Spec": `${COMBINED_REVIEW}\n${STANDARDS_REVIEW}\n${SPEC_REVIEW}`,
}
const REVIEW_BOUNDARY = `Use at most 400 words, blockers first. Verify reports against actual files and permitted checks, including untracked files. Distinguish missing evidence from observed failures.`

export function gitHead(directory: string): string | undefined {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: directory, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }).trim() || undefined
  } catch {
    return undefined
  }
}

const ticketNode = (id: string) => `t${id}`

/** `/start-work [plan] [--worktree [path]] [--parallel] [--make-pr] [--ship]`; --ship implies --make-pr, which implies a worktree. */
export interface StartWorkArgs {
  readonly plan: string
  readonly worktree: boolean
  readonly worktreePath?: string
  readonly baseRef?: string
  readonly makePr: boolean
  readonly ship: boolean
  readonly parallel?: boolean
  readonly light?: boolean
  readonly noReview?: boolean
}

export function parseStartWork(args: string): { readonly ok: true; readonly args: StartWorkArgs } | { readonly ok: false; readonly error: string } {
  const tokens = args.trim().split(/\s+/).filter(Boolean)
  let plan = "", worktree = false, worktreePath: string | undefined, makePr = false, ship = false, parallel = false, light = false, noReview = false
  let baseRef: string | undefined
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token === "--worktree") {
      worktree = true
      // A path is the next token when it looks like one; a bare word is the plan name.
      const next = tokens[i + 1]
      if (next !== undefined && !next.startsWith("--") && /[/~.]/.test(next)) { worktreePath = next; i++ }
    } else if (token === "--base-ref") {
      if (baseRef !== undefined) return { ok: false, error: "Duplicate --base-ref" }
      baseRef = tokens[++i]
      if (!baseRef || baseRef.startsWith("--")) return { ok: false, error: "--base-ref requires a ref" }
      try { validateBaseRef(baseRef) } catch (error) { return { ok: false, error: (error as Error).message } }
    } else if (token === "--make-pr") makePr = true
    else if (token === "--ship") ship = true
    else if (token === "--parallel") parallel = true
    else if (token === "--light") light = true
    else if (token === "--no-review") noReview = true
    else if (token.startsWith("--")) return { ok: false, error: `unknown /start-work option ${token}; expected --worktree [path], --base-ref <ref>, --parallel, --light, --no-review, --make-pr or --ship` }
    else if (!plan) plan = token
    else return { ok: false, error: `unexpected argument "${token}"; name one plan` }
  }
  makePr ||= ship
  worktree ||= makePr || Boolean(baseRef)
  return { ok: true, args: { plan, worktree, ...(worktreePath ? { worktreePath } : {}), ...(baseRef ? { baseRef } : {}), makePr, ship, ...(parallel ? { parallel } : {}), ...(light ? { light } : {}), ...(noReview ? { noReview } : {}) } }
}

/** Where a worktree run delivers: its directory and branch, the main worktree, and how far to take the PR. */
export interface Delivery {
  readonly directory: string
  readonly branch: string
  readonly root: string
  readonly pr: boolean
  readonly ship: boolean
  readonly ownership: "created" | "borrowed"
  readonly creationID?: string
  readonly reviewBaseOid?: string
  readonly prBaseBranch?: string
  readonly prMergeBaseOid?: string
  readonly preExistingCommits?: number
  readonly cleanupEligible: boolean
}

type LegacyDelivery = Pick<Delivery, "directory" | "branch" | "root" | "pr" | "ship">
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`
const shellPath = (value: string) => /^[a-zA-Z0-9/._-]+$/.test(value) ? value : quote(value)

function describeDelivery(delivery: Delivery): string {
  return [`branch ${quote(delivery.branch)} in ${quote(delivery.directory)}`, ...(delivery.pr || delivery.ship ? [`PR base ${delivery.prBaseBranch ? quote(delivery.prBaseBranch) : "repository default (not determined locally)"}`] : []),
    ...(delivery.ownership === "borrowed" && delivery.preExistingCommits ? [`${delivery.preExistingCommits} pre-existing topic commit(s)`] : []),
    delivery.ownership === "borrowed" ? "borrowed checkout will not be removed" : delivery.ship ? "created worktree removed after merge" : "created worktree retained"].join(", ")
}

function reviewScope(directory: string, base?: string, delivery?: Delivery): string {
  const git = `git -C ${quote(directory)}`
  const delta = `${git} diff ${delivery?.reviewBaseOid ?? base ?? "HEAD"}; ${git} status`
  return delivery?.ownership === "borrowed" && delivery.prMergeBaseOid ? `plan delta: ${delta}; full proposed PR: ${git} diff ${delivery.prMergeBaseOid}. Inspect both diffs before deciding the verdict. Distinguish pre-existing topic commits from plan changes and flag PR blockers on the assigned axis` : delta
}

const removeCommand = (delivery: Delivery) => `git -C ${shellPath(delivery.root)} worktree remove ${shellPath(delivery.directory)}`

/**
 * Compiles an approved plan into a DAG: one Atlas node per ticket, each in its own
 * fresh session and gated on the tickets that block it, then a Standards review and
 * a Spec review side by side, one fix pass when either fails, and an accept gate.
 * Tickets sharing a repository run one at a time; independent repositories may run in parallel.
 */
export function compilePlan(plan: Plan, base?: string, input?: Delivery | LegacyDelivery, targets?: PlanTargets, options: Pick<StartWorkArgs, "light" | "noReview"> = {}): DagDefinition {
  const delivery: Delivery | undefined = input && ("ownership" in input ? input : { ...input, ownership: "created", cleanupEligible: true })
  const reviewTarget = targets?.repositories.length === 1 ? targets.repositories[0] : undefined
  const location = (target: NonNullable<typeof reviewTarget> | undefined) => target ? { directory: target.directory, ...(target.reference ? { reference: target.reference } : {}) } : {}
  const planPath = (path: string, directory = reviewTarget?.directory ?? targets?.planRoot) => targets && directory !== targets.planRoot ? join(targets.planRoot, path) : path
  const spec = planPath(plan.spec)
  const repositories = targets?.repositories.map((target) => `${target.label}: ${target.delivery ? describeDelivery(target.delivery) : `${target.directory}${target.branch ? ` on branch ${quote(target.branch)}` : ""}`} (base ${target.base ?? "HEAD"})`).join("\n")
  const diff = targets ? `the following scope (commands only if permitted):\n${targets.repositories.map((target) => reviewScope(target.directory, target.base, target.delivery)).join("\n")}`
    : delivery?.reviewBaseOid ? `the following scope (commands only if permitted): ${reviewScope(delivery.directory, base, delivery)}` : `changes since ${base ?? "HEAD"}`
  const edges = new Map(plan.tickets.map((ticket) => [ticket.id, [...ticket.blockedBy]]))
  if (targets?.parallel) {
    const remaining = [...plan.tickets].sort((left, right) => Number(left.id) - Number(right.id))
    const done = new Set<string>(), previous = new Map<string, string>()
    const upstream = (id: string, ancestor: string): boolean => edges.get(id)!.some((parent) => parent === ancestor || upstream(parent, ancestor))
    while (remaining.length) {
      const index = remaining.findIndex((ticket) => ticket.blockedBy.every((id) => done.has(id)))
      if (index < 0) throw new Error("The plan's Blocked by edges form a cycle")
      const [ticket] = remaining.splice(index, 1)
      const target = targets.tickets.get(ticket.id)!
      const prior = previous.get(target.identity)
      if (prior && !upstream(ticket.id, prior)) edges.get(ticket.id)!.push(prior)
      previous.set(target.identity, ticket.id)
      done.add(ticket.id)
    }
  }
  const tickets: DagNodeDefinition[] = plan.tickets.map((ticket) => {
    const target = targets?.tickets.get(ticket.id)
    const dependencies = edges.get(ticket.id)!
    return {
      id: ticketNode(ticket.id),
      title: ticket.title,
      agent: "atlas",
      ...location(target),
      ...(ticket.repo && target ? { reference: ticket.repo } : {}),
      prompt: `${ticketMarker(plan.slug, ticket.id)}
Implement ticket ${ticket.id} of the approved plan "${plan.slug}" in this session, and only that ticket.
${target ? `Work in repository ${ticket.repo ?? target.label}: ${target.directory}.\n` : ""}Read the spec ${planPath(plan.spec, target?.directory)} and your ticket ${planPath(ticket.path, target?.directory)}. Other tickets are context, not work: ${plan.tickets.filter((other) => other !== ticket).map((other) => planPath(other.path, target?.directory)).join(", ") || "none"}.
Work test-first at the seams the spec names: one failing test, the smallest change that passes it, repeat. Run the type checker and the tests you touched as you go and the full suite once at the end.
Report the files you changed and, for every acceptance criterion in the ticket, the evidence that it holds (command and output).`,
      dependsOn: dependencies.map(ticketNode),
      ...(dependencies.length ? { inputs: dependencies.map((id) => ({ node: ticketNode(id) })) } : {}),
      maxAttempts: 2,
    }
  })
  const all = tickets.map((node) => node.id)
  const reviewIDs = options.noReview || (options.light && tickets.length === 1) ? [] : options.light ? ["review"] : ["review-standards", "review-spec"]
  const reviewed = reviewIDs.length > 0
  const titles = plan.tickets.map(t => t.title).join("\n")
  const policy = reviewed ? reviewPolicy(titles, { ...taskSignals(titles), metadata: [plan.slug, ...plan.tickets.map(t => t.path.split("/").at(-1)!)] }) : undefined
  const implementationReview = (axis: keyof typeof reviewRules) => [STRICT_REVIEW_CONTRACT, `Review intent: implementation (${axis})`,
    axis !== "Standards only" && policy?.guidance(true), reviewRules[axis]].filter(Boolean).join("\n")
  const reviewSummary = !reviewed ? "without independent review; rely on ticket verification and claim receipts" : options.light ? "with one combined Standards and Spec review" : "on the Standards and Spec axes"
  const failed = { any: reviewIDs.map((node) => reviewVerdictCondition(node, "fail")) }
  const reports = [...reviewIDs, ...(reviewed ? ["fix"] : [])]
  const deliveries = targets ? targets.repositories.flatMap((target) => target.delivery ? [{ delivery: target.delivery, target }] : []) : delivery ? [{ delivery, target: undefined }] : []
  const cleanup = deliveries.filter(({ delivery }) => delivery.ship && delivery.cleanupEligible)
  const coordinatedCleanup = deliveries.filter(({ delivery }) => delivery.ship).length > 1 && cleanup.length > 0
  const deliveryID = (kind: string, target: typeof reviewTarget) => targets && targets.repositories.length > 1 ? `${kind}-${target!.id}` : kind
  const pr: DagNodeDefinition[] = deliveries.flatMap(({ delivery, target }) => delivery.pr ? [{ id: deliveryID("pr", target), title: target ? `Open the pull request: ${target.label}` : "Open the pull request", agent: "atlas", ...location(target), dependsOn: ["accept"], inputs: [...all, ...reports].map((node) => ({ node })), maxAttempts: 2, prompt: `${ticketMarker(plan.slug, deliveryID("pr", target))}
The work on plan "${plan.slug}" was accepted. Deliver it as a pull request from branch ${quote(delivery.branch)} in this worktree (${quote(delivery.directory)}):
1. Commit only the plan's changes on ${quote(delivery.branch)}.${delivery.ownership === "borrowed" ? " Preserve existing commits on the borrowed branch; do not rewrite its history." : ""} Do not commit .iolaus/ unless it is already tracked.
2. Push the branch: git push -u origin ${quote(delivery.branch)}.
3. Open the PR with gh pr create${delivery.prBaseBranch ? ` --base ${quote(delivery.prBaseBranch)}` : ""} --head ${quote(delivery.branch)}${delivery.prBaseBranch ? "" : " against the repository's default branch"}. Use this show-me evidence-first PR body:
- Summary / What changed & why: a concise problem-to-solution summary grounded in ${planPath(plan.spec, target?.directory)}.
- Show me (Verification & Evidence): concrete commands, actual test/check outputs and observable proof from ticket reports and reviews in <iolaus-dag-inputs>. Never fabricate evidence; state what was not verified.
- Review & Risk: Standards/Spec outcomes, follow-ups and trade-offs, merge risk and a rollback note.
${targets ? `This is a coordinated change for plan "${plan.slug}". Deliver only this repository's changes; cross-link sibling branches/context when helpful:\n${repositories}\n` : ""}Report the PR URL on its own line as "PR: <url>".` }] : [])
  const ship: DagNodeDefinition[] = deliveries.flatMap(({ delivery, target }) => delivery.ship ? [{ id: deliveryID("ship", target), title: target ? `Ship the pull request: ${target.label}` : "Ship the pull request", agent: "atlas", ...location(target), dependsOn: [deliveryID("pr", target)], inputs: [{ node: deliveryID("pr", target) }], maxAttempts: 2, prompt: `${ticketMarker(plan.slug, deliveryID("ship", target))}
The PR for plan "${plan.slug}" is open (its URL is in <iolaus-dag-inputs>). Take it to merged:
1. Watch its checks with gh pr checks --watch. When a check fails, read its log, fix the cause on ${quote(delivery.branch)} within the plan's scope (${planPath(plan.spec, target?.directory)}), push, and watch again. Address review comments the same way.
2. When every required check passes and the PR is mergeable, merge it with a merge commit (gh pr merge --merge).
3. ${!delivery.cleanupEligible ? `Do NOT remove ${delivery.directory}; it is a borrowed worktree.` : coordinatedCleanup ? "Leave this checkout in place for the cleanup step after all repositories finish shipping." : `Then remove this worktree from the main worktree: ${removeCommand(delivery)} (no --force; if it refuses, report what is left there instead).`}
Report the merge commit and checkout disposition.` }] : [])
  return {
    name: `start-work: ${plan.slug}`,
    maxParallel: targets?.parallel ? targets.repositories.length : 1,
    ...(delivery ? { directory: delivery.directory } : {}),
    nodes: [
      ...tickets,
      ...(!reviewed ? [] : options.light ? [{ id: "review", title: "Review standards and spec", agent: "momus", review: true as const, ...(policy?.independent ? { sessionFrom: false as const } : {}), ...location(reviewTarget), dependsOn: all, inputs: [{ node: "*" }], maxAttempts: 2, prompt: `${implementationReview("Standards and Spec")}\nReview the implementation of plan "${plan.slug}" against repository standards and ${spec}, including all ticket acceptance criteria (${plan.tickets.map((ticket) => planPath(ticket.path)).join(", ")}). Read ${diff}. Use the ticket reports in <iolaus-dag-inputs>. Report only blocking defects, with file and requirement evidence. ${targets ? `Inspect every target:\n${repositories}\n` : ""}${REVIEW_BOUNDARY}` }] : [
      { id: "review-standards", title: "Review against the standards", agent: "momus", ...location(reviewTarget), dependsOn: all, inputs: [{ node: "*" }], maxAttempts: 2, prompt: `${implementationReview("Standards only")}\nReview the implementation of plan "${plan.slug}" on the Standards axis only: does the code follow this repository's documented standards (AGENTS.md, CLAUDE.md, CONTRIBUTING.md and similar, where present)? Inspect ${diff}. The ticket reports are in <iolaus-dag-inputs>.
${targets ? `Review every touched repository against its own standards:\n${repositories}\n` : ""}Do not judge whether the spec was met.
${REVIEW_BOUNDARY}` },
      { id: "review-spec", title: "Review against the spec", agent: "momus", ...location(reviewTarget), dependsOn: all, inputs: [{ node: "*" }], maxAttempts: 2, prompt: `${implementationReview("Spec only")}\nReview the implementation of plan "${plan.slug}" on the Spec axis only: does the change do what ${spec} and the tickets (${plan.tickets.map((ticket) => planPath(ticket.path)).join(", ")}) ask? Inspect ${diff}. The ticket reports are in <iolaus-dag-inputs>.
${targets ? `Inspect the coordinated change in every target:\n${repositories}\n` : ""}Report (a) requirements missing or partial, (b) behaviour that was not asked for, (c) requirements that look implemented but wrong, quoting the spec or ticket line for each. Do not judge code style.
${REVIEW_BOUNDARY}` }]),
      ...(reviewed ? [{ id: "fix", title: "Fix the review findings", agent: "atlas", ...location(reviewTarget), dependsOn: reviewIDs, inputs: [...(tickets.length === 1 ? all : []), ...reviewIDs].map((node) => ({ node })), ...(tickets.length === 1 ? { sessionFrom: all[0] } : {}), when: failed, maxAttempts: 2, prompt: `${ticketMarker(plan.slug, "review")}
The reviews of plan "${plan.slug}" are in <iolaus-dag-inputs>. Fix every finding marked as blocking, within the plan's scope (${spec}), then re-run the affected tests and the full suite. Report each finding with what you changed and the evidence.${targets ? `\nApply fixes only in the exact target directories/worktrees, using absolute paths or git -C:\n${repositories}` : ""}` }] : []),
      { id: "accept", title: "Accept the plan's work", kind: "gate", dependsOn: reviewed ? reports : all, inputs: (reviewed ? reports : all).map((node) => ({ node })), prompt: `Plan "${plan.slug}" is implemented (${plan.tickets.length} tickets${delivery ? `; ${describeDelivery(delivery)}` : ""}) ${reviewSummary}. ${ship.length ? "Approve to open the PR and merge it once CI passes" : pr.length ? "Approve to open the PR" : "Approve to accept the work"} or reject to stop.${targets ? `\nRepositories:\n${repositories}` : ""}` },
      ...pr,
      ...ship,
      ...(coordinatedCleanup ? [{ id: "cleanup", title: "Remove merged delivery worktrees", agent: "atlas", dependsOn: ship.map((node) => node.id), inputs: [{ node: "*" }], prompt: `${ticketMarker(plan.slug, "cleanup")}\nVerify that every shipping report confirms its merge. Only then run these commands in one shell call from the Home Repo; do not force removal, and report any refusals. Do not touch any other checkout.\n${cleanup.map(({ delivery }) => removeCommand(delivery)).join("\n")}` }] : []),
    ],
  }
}
