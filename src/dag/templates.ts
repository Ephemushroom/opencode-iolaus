import { DagValidationError } from "./graph-error"
import { validateDefinition } from "./graph"
import { MAX_LOOP_ROUNDS } from "./loop"
import type { DagDefinition, DagLoop, DagNodeDefinition } from "./types"
import { DEFAULT_VERDICT_TOKENS, STRICT_REVIEW_CONTRACT, reviewVerdictCondition } from "./verdict"
import { modeMarker } from "../prompts/catalog"
import { PLAN_REVIEW, SPEC_REVIEW, SUPPLIED_REVIEW } from "../prompts/agents/specialists/momus-intent"
import { DAG_CHILD_MARKER } from "../prompts/modes/mode-dag"
import { planFormat } from "../config/plan-format"
import { HIDDEN_PLANS, planRoot, type PlanRoot } from "../config/plan-root"
import { PLAN_REPAIR } from "../config/home"
import { reviewPolicy } from "./review-policy"
import { taskSignals } from "../review/contract"

export const DAG_TEMPLATE_NAMES = ["plan-review", "goal-review", "ultrawork", "hyperplan", "team"] as const
export type DagTemplateName = (typeof DAG_TEMPLATE_NAMES)[number]

export interface DagTemplateInput {
  readonly baseRef?: string
  readonly template: DagTemplateName
  /** The task, in the user's words. Becomes the planner's / worker's prompt body. */
  readonly task: string
  readonly name?: string
  readonly reference?: string
  readonly directory?: string
  /** Reviewer lane; defaults to `momus` for plans and `metis`-free `momus` for goals. */
  readonly reviewer?: string
  readonly reviewKind?: "judge" | "agent"
  readonly review?: boolean | "judge" | "agent"
  readonly tier?: "light" | "heavy"
  readonly fixSessionReuse?: boolean
  readonly reviewSessionMode?: "fresh" | "same-session"
  /** Executor lane for the post-approval step; defaults to `sisyphus`. */
  readonly executor?: string
  /** Set false to run the executor immediately after a passing review. Default true: a human gate sits between review and execution. */
  readonly gate?: boolean
  /** Review attempts before the run fails (planner and reviewer each get this many). Default 2. */
  readonly maxAttempts?: number
  /** ultrawork, plan-review, goal-review: work/review rounds, the first included, before the loop gives up. Default 3. */
  readonly iterations?: number
  /** hyperplan: adversarial member lanes. Default unspecified-low, unspecified-high, ultrabrain, artistry. team: worker lanes, repeats allowed. Default two deep-low. */
  readonly members?: readonly string[]
  /** team: the lane that splits the work and integrates the branches. Default unspecified-high. */
  readonly lead?: string
}

export { REVIEW_VERDICT_FAIL, REVIEW_VERDICT_PASS } from "./verdict"

const REVIEW_INSTRUCTIONS = `Judge the upstream result against the task below. Name each defect with evidence, location and required fix.`

/**
 * plan-review and goal-review start with one review. When the newest review settles
 * FAIL with rounds left, the scheduler appends a fix and a fresh review (`loop`) and
 * rewires the tail (gate, executor) to it, so a passing first review costs nothing extra.
 */
function planReview(input: DagTemplateInput, root: PlanRoot): { readonly nodes: DagNodeDefinition[]; readonly loop: DagLoop } {
  const attempts = input.maxAttempts ?? 2
  const reviewer = input.reviewer ?? "momus"
  const executor = input.executor ?? "sisyphus"
  const gate = input.gate !== false
  const standard = `A plan passes only if every step is verifiable, no step depends on unstated assumptions, and the plan covers the whole task.`
  const passed = reviewVerdictCondition("review", "pass")
  const nodes: DagNodeDefinition[] = [
    { id: "plan", title: "Write the plan", agent: "prometheus", prompt: `Write the work plan for this task into ${root}/ and return the plan text in full.\n${planFormat(root)}\n\nTASK:\n${input.task}`, dependsOn: [], maxAttempts: attempts },
    { id: "review", title: "Review the plan", kind: "judge", agent: reviewer, prompt: `${REVIEW_INSTRUCTIONS}\n\n${standard}\n\nTASK:\n${input.task}`, dependsOn: ["plan"], inputs: [{ node: "plan" }], maxAttempts: attempts },
    ...(gate ? [{ id: "approve", title: "Approve the plan", kind: "gate" as const, prompt: `Plan for "${input.name ?? input.task.slice(0, 60)}" passed review. Approve to start execution or reject to stop.`, dependsOn: ["review"], when: passed }] : []),
    // Gated: runs only once the gate was approved (a skipped gate means the last review failed).
    { id: "execute", title: "Execute the approved plan", agent: executor, prompt: `Execute the approved plan exactly. The plan is in <iolaus-dag-inputs>. Report what was done and how it was verified.\n\nTASK:\n${input.task}`, dependsOn: gate ? ["approve"] : ["review"], inputs: [{ node: "plan" }], when: gate ? { node: "approve", exists: true } : passed },
  ]
  const loop: DagLoop = {
    review: "review", fix: "plan",
    executorPrompt: `Round {round}: the reviewer rejected the plan. Address every defect named in the review, rewrite the plan in ${root}/, and return the revised plan in full.\n\nTASK:\n${input.task}`,
    reviewerPrompt: `${REVIEW_INSTRUCTIONS}\n\nRound {round}: check the revised plan against each blocker the previous review cited.\n${standard}\n\nTASK:\n${input.task}`,
    ...DEFAULT_VERDICT_TOKENS,
    maxRounds: input.iterations ?? MAX_LOOP_ROUNDS,
    tail: gate ? ["approve", "execute"] : ["execute"],
  }
  return { nodes, loop }
}

function goalReview(input: DagTemplateInput): { readonly nodes: DagNodeDefinition[]; readonly loop: DagLoop } {
  const attempts = input.maxAttempts ?? 2
  const reviewer = input.reviewer ?? "momus"
  const executor = input.executor ?? "hephaestus"
  const gate = input.gate !== false
  const standard = `The work passes only if the goal is met, the reported verification is real (commands and outputs, not claims), and nothing out of scope was changed.`
  const nodes: DagNodeDefinition[] = [
    { id: "work", title: "Do the work", agent: executor, prompt: `Achieve this goal end to end and report what changed and how you verified it.\n\nGOAL:\n${input.task}`, dependsOn: [], maxAttempts: attempts },
    { id: "review", title: "Review the work", kind: "judge", agent: reviewer, prompt: `${REVIEW_INSTRUCTIONS}\n\n${standard}\n\nGOAL:\n${input.task}`, dependsOn: ["work"], inputs: [{ node: "work" }], maxAttempts: attempts },
    ...(gate ? [{ id: "accept", title: "Accept the work", kind: "gate" as const, prompt: `Work for "${input.name ?? input.task.slice(0, 60)}" passed review. Approve to accept or reject to stop.`, dependsOn: ["review"], when: reviewVerdictCondition("review", "pass") }] : []),
  ]
  const loop: DagLoop = {
    review: "review", fix: "work",
    executorPrompt: `Round {round}: the reviewer rejected the work. Fix every defect named in the review that lies inside this change's blast radius, re-run what the fix affected, and report the verification again.\n\nGOAL:\n${input.task}`,
    reviewerPrompt: `${REVIEW_INSTRUCTIONS}\n\nRound {round}: check the fixed work against each blocker the previous review cited.\n${standard}\n\nGOAL:\n${input.task}`,
    ...DEFAULT_VERDICT_TOKENS,
    maxRounds: input.iterations ?? MAX_LOOP_ROUNDS,
    ...(gate ? { tail: ["accept"] } : {}),
  }
  return { nodes, loop }
}

/**
 * The ultrawork loop, dynamic: one work/review pair plus a `loop` spec. When the
 * newest review settles FAIL the scheduler appends `fix<n>` / `review<n>` (up to
 * `iterations` rounds) and rewires the accept gate to the newest review, so the
 * graph only grows as far as the work actually needs. The reviewer is a judge
 * node: one model call, no child session.
 */
function ultrawork(input: DagTemplateInput): { readonly nodes: DagNodeDefinition[]; readonly loop: DagLoop } {
  const attempts = input.maxAttempts ?? 2
  const rounds = input.iterations ?? MAX_LOOP_ROUNDS
  const reviewer = input.reviewer ?? "momus"
  const executor = input.executor ?? "sisyphus"
  const gate = input.gate !== false
  const marker = `${modeMarker("ultrawork")}\n${DAG_CHILD_MARKER}`
  const standard = `The work passes only if every scenario in the contract is met with real evidence (commands and outputs, not claims), the real-surface artifact is present, and nothing out of scope was changed.`
  const reviewerPrompt = (intro: string) => `${REVIEW_INSTRUCTIONS}\n\n${intro}${standard}\n\nGOAL:\n${input.task}`
  const nodes: DagNodeDefinition[] = [
    { id: "work", title: "Do the work", agent: executor, prompt: `${marker}\nAchieve this goal end to end. Report the scenario contract, what changed, and the verification evidence for each scenario.\n\nGOAL:\n${input.task}`, dependsOn: [], maxAttempts: attempts },
    { id: "review", title: "Review the work", kind: "judge", agent: reviewer, prompt: reviewerPrompt(""), dependsOn: ["work"], inputs: [{ node: "work" }], maxAttempts: attempts },
    ...(gate ? [{ id: "accept", title: "Accept the work", kind: "gate" as const, prompt: `Ultrawork for "${input.name ?? input.task.slice(0, 60)}" passed review. Approve to accept or reject to stop.`, dependsOn: ["review"], when: reviewVerdictCondition("review", "pass") }] : []),
  ]
  const loop: DagLoop = {
    review: "review", fix: "work",
    executorPrompt: `${marker}\nRound {round}: the reviewer rejected the work. Fix every defect named in the review that lies inside this change's blast radius, re-run what the fix affected, and report the evidence again.\n\nGOAL:\n${input.task}`,
    reviewerPrompt: reviewerPrompt("Round {round}: check the fixed work against each blocker the previous review cited.\n\n"),
    ...DEFAULT_VERDICT_TOKENS,
    maxRounds: rounds,
    ...(gate ? { tail: ["accept"] } : {}),
  }
  return { nodes, loop }
}

const HYPERPLAN_MEMBERS = ["unspecified-low", "unspecified-high", "ultrabrain", "artistry"] as const
const HYPERPLAN_LENSES = [
  "Minimal delivery: identify reusable components and the smallest end-to-end change that meets the request.",
  "System impact: trace affected consumers, ownership boundaries and long-term maintenance costs.",
  "Correctness: state the invariants and construct counterexamples that would break them.",
  "Alternatives: compare a different approach and identify complexity that can be removed.",
  "Compatibility: examine existing data, older clients and migration or rollback constraints.",
  "Trust boundaries: trace sensitive data and identify where authorization must hold.",
  "Operations: examine failure recovery, resource limits and signals that distinguish failure modes.",
  "Acceptance: map user-visible outcomes to discriminating checks and identify gaps in observability.",
]

/** Adversarial planning: independent analysis, cross-attack, defend, distill, then Prometheus plans and Momus reviews. */
function hyperplan(input: DagTemplateInput, root: PlanRoot): DagNodeDefinition[] {
  const attempts = input.maxAttempts ?? 2
  const members = input.members ?? HYPERPLAN_MEMBERS
  const reviewer = input.reviewer ?? "momus"
  const gate = input.gate !== false
  const short = (lane: string) => lane.replace(/^iolaus-/, "")
  const analyze = members.map((lane) => `analyze-${short(lane)}`)
  const attack = members.map((lane) => `attack-${short(lane)}`)
  const defend = members.map((lane) => `defend-${short(lane)}`)
  const preferred = members.map((lane) => HYPERPLAN_MEMBERS.findIndex((member) => member === short(lane)))
  const remaining = HYPERPLAN_LENSES.filter((_, i) => !preferred.includes(i))
  const lenses = preferred.map((i) => HYPERPLAN_LENSES[i] ?? remaining.shift())
  const lens = (i: number) => `Read-only analysis; do not write the plan.\nLens: ${lenses[i]}\n`
  return [
    ...members.map((lane, i) => ({ id: analyze[i], title: `Analyse (${short(lane)})`, agent: lane, prompt: `Round 1 of an adversarial planning session. Independently analyse this planning request. ${lens(i)} Support claims with evidence and distinguish assumptions.

REQUEST:
${input.task}`, dependsOn: [], maxAttempts: attempts })),
    ...members.map((lane, i) => ({ id: attack[i], title: `Attack the others (${short(lane)})`, agent: lane, prompt: `Round 2. You are ${lane}, author of ${analyze[i]}. ${lens(i)} Critique only ${analyze.filter((_, j) => j !== i).join(", ")} in <iolaus-dag-inputs>. Label each criticism with its target analysis ID, specific claim, counterevidence or unverified assumption, and consequence.

REQUEST:
${input.task}`, dependsOn: analyze, inputs: [{ node: "*" }], maxAttempts: attempts })),
    ...members.map((lane, i) => ({ id: defend[i], title: `Defend the position (${short(lane)})`, agent: lane, prompt: `Round 3. You are ${lane}. ${lens(i)} Your original position is ${analyze[i]} in <iolaus-dag-inputs>. For each attack targeting ${analyze[i]}: identify the attack and claim, defend it with evidence, refine it, or concede. Preserve unresolved objections and the claims you still stand behind.

REQUEST:
${input.task}`, dependsOn: attack, inputs: [{ node: analyze[i] }, { node: "*" }], maxAttempts: attempts })),
    { id: "distill", title: "Distill the positions", agent: "metis", prompt: `Distill the defended positions in <iolaus-dag-inputs> into a structured bundle for the planner: agreed facts, surviving risks, rejected approaches with reasons, open questions. Preserve unresolved disagreements with their source IDs, competing evidence, trade-offs and what would settle them. Do not write the plan.

REQUEST:
${input.task}`, dependsOn: defend, inputs: [{ node: "*" }], maxAttempts: attempts },
    { id: "plan", title: "Write the plan", agent: "prometheus", prompt: `Write the work plan for this request into ${root}/ using the distilled bundle in <iolaus-dag-inputs>. You own sequencing, parallelisation and verification gates. Return the plan text in full.
${planFormat(root)}

REQUEST:
${input.task}`, dependsOn: ["distill"], inputs: [{ node: "distill" }], maxAttempts: attempts },
    // Not a judge (it reads the repository), and its only verdict consumer is the optional gate: mark it so a
    // hyperplan run with `gate: false` still shows the verdict its reviewer returned instead of a plain Done.
    { id: "review", title: "Review the plan", agent: reviewer, review: true, prompt: `${REVIEW_INSTRUCTIONS}

A plan passes only if every step is verifiable, the surviving risks from the bundle are addressed, and the plan covers the whole request.

REQUEST:
${input.task}`, dependsOn: ["plan"], inputs: [{ node: "plan" }, { node: "distill" }], maxAttempts: attempts },
    ...(gate ? [{ id: "approve", title: "Approve the plan", kind: "gate" as const, prompt: `Hyperplan for "${input.name ?? input.task.slice(0, 60)}" passed review. Approve to accept the plan or reject to stop.`, dependsOn: ["review"], when: reviewVerdictCondition("review", "pass") }] : []),
  ]
}

const TEAM_MEMBERS = ["deep-low", "deep-low"] as const

/**
 * Team: the lead splits the task into one assignment per member; members work in
 * parallel, each in its own git worktree and branch; the lead merges their branches
 * in an integration worktree and runs the checks; a reviewer judges the integrated
 * branch; a human accepts it. The user's working tree is never touched: the
 * integration branch is theirs to merge.
 */
function team(input: DagTemplateInput): DagNodeDefinition[] {
  const attempts = input.maxAttempts ?? 2
  const members = input.members ?? TEAM_MEMBERS
  const lead = input.lead ?? "unspecified-high"
  const reviewer = input.reviewer ?? "momus"
  const gate = input.gate !== false
  const ids = members.map((_, i) => `member${i + 1}`)
  return [
    { id: "split", title: "Split the work", agent: lead, prompt: `You lead a team of ${members.length} workers (${members.join(", ")}) on this task. Read the codebase as needed, then split the task into exactly ${members.length} assignments that can be built in parallel on separate branches with the fewest overlapping files. Do not edit files.
Reply with one section per assignment, headed "## Assignment <n>" for n = 1..${members.length}, each saying what to build, which files it owns, the interfaces it shares with the others, and how to verify it. Then a "## Integration" section: merge order and the checks that prove the whole works.

TASK:
${input.task}`, dependsOn: [], maxAttempts: attempts },
    ...members.map((lane, i) => ({ id: ids[i], title: `Assignment ${i + 1} (${lane})`, agent: lane, worktree: true, prompt: `The lead's split of the task is in <iolaus-dag-inputs>. Do only "## Assignment ${i + 1}", within the files it owns, in your worktree. Verify it as the assignment says, commit it to your branch, and report what changed, the evidence, and the branch name as a final line "BRANCH: <branch>".

TASK:
${input.task}`, dependsOn: ["split"], inputs: [{ node: "split" }], maxAttempts: attempts })),
    { id: "integrate", title: "Integrate the branches", agent: lead, worktree: true, prompt: `Integrate the team's work in your worktree. The split and every member's report (with its "BRANCH:" line) are in <iolaus-dag-inputs>. Merge each member branch into your branch with git merge --no-ff in the split's merge order, resolve conflicts by the split's interfaces, then run the integration checks, the type checker and the full test suite, and fix what the merge broke. Commit, and report the merged branches, the checks with their output, and your branch as a final line "BRANCH: <branch>".

TASK:
${input.task}`, dependsOn: ids, inputs: [{ node: "split" }, ...ids.map((node) => ({ node }))], maxAttempts: attempts },
    { id: "review", title: "Review the integrated work", kind: "judge", agent: reviewer, prompt: `${REVIEW_INSTRUCTIONS}

The work passes only if every assignment is done, the integration checks ran with real output and passed, and nothing out of scope changed.

TASK:
${input.task}`, dependsOn: ["integrate"], inputs: [{ node: "split" }, { node: "integrate" }], maxAttempts: attempts },
    ...(gate ? [{ id: "accept", title: "Accept the team's branch", kind: "gate" as const, prompt: `Team work for "${input.name ?? input.task.slice(0, 60)}" is integrated on the branch named in the integrate result and passed review. Approve to accept it (merging that branch is yours to do) or reject to stop.`, dependsOn: ["review"], inputs: [{ node: "integrate" }, { node: "review" }], when: reviewVerdictCondition("review", "pass") }] : []),
  ]
}

/** Expands a named template into an ordinary definition; the caller may edit it before `create`. */
export function expandTemplate(raw: unknown, planningDirectory?: string): DagDefinition {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new DagValidationError("template input must be an object")
  const input = raw as Record<string, unknown>
  if (!DAG_TEMPLATE_NAMES.includes(input.template as DagTemplateName)) throw new DagValidationError(`Unknown DAG template: ${String(input.template)}; expected ${DAG_TEMPLATE_NAMES.join(" | ")}`)
  if (typeof input.task !== "string" || !input.task.trim()) throw new DagValidationError("template task must be a nonempty string")
  for (const key of ["name", "reviewer", "executor", "lead", "reference", "directory"]) if (input[key] !== undefined && (typeof input[key] !== "string" || !(input[key] as string).trim())) throw new DagValidationError(`template ${key} must be a nonempty string`)
  if (input.gate !== undefined && typeof input.gate !== "boolean") throw new DagValidationError("template gate must be a boolean")
  if (input.reviewKind !== undefined && input.reviewKind !== "judge" && input.reviewKind !== "agent") throw new DagValidationError("template reviewKind must be judge or agent")
  if (input.review !== undefined && ![true, false, "judge", "agent"].includes(input.review as never)) throw new DagValidationError("template review must be boolean, judge or agent")
  if (input.review === false && input.reviewKind !== undefined) throw new DagValidationError("template review: false conflicts with reviewKind")
  if (typeof input.review === "string" && input.reviewKind !== undefined && input.review !== input.reviewKind) throw new DagValidationError("template review conflicts with reviewKind")
  if (input.tier !== undefined && input.tier !== "light" && input.tier !== "heavy") throw new DagValidationError("template tier must be light or heavy")
  if (input.fixSessionReuse !== undefined && typeof input.fixSessionReuse !== "boolean") throw new DagValidationError("template fixSessionReuse must be a boolean")
  if (input.reviewSessionMode !== undefined && input.reviewSessionMode !== "fresh" && input.reviewSessionMode !== "same-session") throw new DagValidationError("template reviewSessionMode must be fresh or same-session")
  if (input.maxAttempts !== undefined && (!Number.isInteger(input.maxAttempts) || (input.maxAttempts as number) < 1)) throw new DagValidationError("template maxAttempts must be a positive integer")
  if (input.iterations !== undefined && (!Number.isInteger(input.iterations) || (input.iterations as number) < 1 || (input.iterations as number) > MAX_LOOP_ROUNDS)) throw new DagValidationError(`template iterations must be an integer from 1 to ${MAX_LOOP_ROUNDS}`)
  // Team members may repeat a lane (two deep-low workers); hyperplan members must differ, or the debate has one voice.
  if (input.members !== undefined && (!Array.isArray(input.members) || input.members.length < 2 || input.members.length > 8 || input.members.some((m) => typeof m !== "string" || !m.trim()) || (input.template !== "team" && new Set(input.members).size !== input.members.length))) throw new DagValidationError(input.template === "team" ? "template members must be two to eight lane names" : "template members must be at least two distinct lane names")
  const typed = input as unknown as DagTemplateInput
  const directory = planningDirectory ?? typed.directory
  let root: PlanRoot = HIDDEN_PLANS
  if (directory && (typed.template === "plan-review" || typed.template === "hyperplan")) {
    try { root = planRoot(directory) } catch { throw new DagValidationError(PLAN_REPAIR) }
  }
  const built = typed.template === "plan-review" ? planReview(typed, root) : typed.template === "goal-review" ? goalReview(typed) : typed.template === "ultrawork" ? ultrawork(typed) : typed.template === "team" ? { nodes: team(typed) } : { nodes: hyperplan(typed, root) }
  const maxParallel = typed.template === "hyperplan" ? (typed.members ?? HYPERPLAN_MEMBERS).length : typed.template === "team" ? (typed.members ?? TEAM_MEMBERS).length : 1
  const enabled = typed.review !== false && (typed.review !== undefined || typed.reviewKind !== undefined || (typed.tier ?? (typed.template === "ultrawork" ? "light" : "heavy")) === "heavy")
  const policy = enabled ? reviewPolicy(typed.task, { ...taskSignals(typed.task), metadata: typed.name ? [typed.name] : [] }) : undefined
  // Choosing an arbitrary judge lane never grants it a tool-using session.
  const promote = policy?.independent && (typed.reviewer === undefined || typed.reviewer === "momus")
  const reviewKind = typeof typed.review === "string" ? typed.review : typed.reviewKind ?? (typed.template === "hyperplan" || promote ? "agent" : "judge")
  const reviewSessionMode = typed.reviewSessionMode ?? (policy?.independent ? "fresh" : "same-session")
  const planning = typed.template === "plan-review" || typed.template === "hyperplan"
  const instructions = reviewKind === "judge" ? SUPPLIED_REVIEW : planning
    ? "Verify plan references with read-only file inspection. Do not run shell commands."
    : "Inspect actual files and diffs and run relevant checks where permitted rather than trusting the report alone."
    + (typed.template === "team" ? " The integrate node built the integrated branch in its own worktree, named in its result. Inspect that integration branch/worktree rather than assuming the project root has uncommitted diffs." : "")
  const automatic = !!promote && typed.template !== "hyperplan" && !typed.reviewKind && typeof typed.review !== "string"
  const reviewPrompt = (body: string) => [STRICT_REVIEW_CONTRACT, `Review intent: ${planning ? "plan" : "implementation"}`, policy?.guidance(reviewKind === "agent", planning, automatic), instructions, planning ? PLAN_REVIEW : SPEC_REVIEW, body].filter(Boolean).join("\n")
  const source = built.nodes.find((node) => node.id === "review")!.dependsOn[0]!
  const nodes = built.nodes.filter((node) => enabled || node.id !== "review").map((node): DagNodeDefinition => {
    if (!enabled && (node.dependsOn.includes("review") || node.id === "execute")) {
      const { when, ...rest } = node
      const verdict = node.kind === "gate" ? node.prompt.lastIndexOf("passed review") : -1
      return { ...rest, dependsOn: node.dependsOn.map((id) => id === "review" ? source : id),
        ...(node.inputs ? { inputs: node.inputs.filter((input) => input.node !== "review") } : {}),
        prompt: verdict < 0 ? node.prompt : node.prompt.slice(0, verdict) + "is ready for approval" + node.prompt.slice(verdict + "passed review".length) }
    }
    if (typed.template === "hyperplan" && node.id === "distill" && policy?.independent) {
      const attacks = built.nodes.filter(n => n.id.startsWith("attack-")).map(n => ({ node: n.id }))
      return { ...node, inputs: [...(node.inputs ?? []), ...attacks], prompt: `Compare each original challenge with the defenses. Retain unanswered counterexamples, sources and a discriminating check.\n${node.prompt}` }
    }
    if (node.id !== "review") return node
    const { kind, review, ...rest } = node
    return { ...rest, ...(reviewKind === "agent" ? { review: true, sessionFrom: reviewSessionMode === "same-session" ? source : false } : { kind: "judge" }), prompt: reviewPrompt(node.prompt) }
  })
  const definition = { name: typed.name ?? `${typed.template}: ${typed.task.slice(0, 60)}`, maxParallel, nodes,
    ...(typed.baseRef !== undefined ? { baseRef: typed.baseRef } : {}),
    ...(typed.reference !== undefined ? { reference: typed.reference } : {}),
    ...(typed.directory !== undefined ? { directory: typed.directory } : {}),
    ...(enabled && "loop" in built ? { loop: { ...built.loop, reuseSession: typed.fixSessionReuse !== false, deltaReview: true, stopOnRepeat: true, reviewerPrompt: reviewPrompt(built.loop.reviewerPrompt) } } : {}) }
  validateDefinition(definition)
  return definition
}
