import type { ModeName } from "./catalog"

export type DelegationContract = boolean | "full" | "subagent-only" | "none"
export type ToolAccess = "standard" | "planner" | "read-only" | "media" | "planning" | "atlas-read"
export type ExecutionProfile = "owner" | "flow-worker" | "native-worker" | "goal-owner" | "planner" | "planning-consult" | "reviewer" | "atlas-ticket" | "atlas-orchestrator" | "atlas-unbound" | "specialist" | "inactive"

export interface PromptCapabilities {
  readonly tools: ReadonlySet<string>
  readonly access: ToolAccess
  readonly delegate: boolean
  readonly author: boolean
  readonly inspect: boolean
  readonly operate: boolean
  readonly homeRepo: boolean
  readonly profile: ExecutionProfile
}

export interface RunGuidance {
  readonly active?: boolean
  readonly gate?: boolean
  readonly question?: boolean
  readonly review?: boolean
  readonly steer?: boolean
  readonly rescue?: boolean
  readonly recovery?: boolean
}

export const NATIVE_ROUTING_GATE = `<iolaus-delegation-routing>
Choose the smallest sufficient route. L0 Trivial: handle a typo or local question directly. L1 Light: one focused assignment or a review-free Flow for real dependencies; use tier: "light" or review: false. L2 Heavy: new abstractions, security, migrations, concurrency, cross-domain changes or requested review merit tier: "heavy" or agent review. L3 Spec / Multi-repo: the user starts approved plans with /start-work; /team coordinates a shared board, the team Flow template integrates parallel branches. Respect explicit review skips. Check recorded evidence (0-token claim-receipt), not a second reviewer just to confirm commands ran.
</iolaus-delegation-routing>`

const DELEGATE = `Call subagent with agent, description and prompt for independent work. Include goal, inputs, scope limits and verification. A fresh child needs a self-contained brief; to continue your own native child include its returned sessionID and new requirements. Respect agent tier boundaries. Continue unrelated work, then use the completion notice; never poll or resume scheduler-owned sessions yourself. A native deep-low escalation needs your decision, not an automatic retry.`
const AUTHOR = `Only use advertised lanes and current Code Mode schemas. Omit model to inherit the lane and fallback chain. A primary can target itself or lower agents, not a different primary. Use tools.flow.template for named workflows (dryRun: true previews), tools.flow.start for a graph and tools.flow.amend only on eligible inactive runs. Report the run_id; don't start another run on a wake notice.`
const BASE = `Before worktree: true or team, verify the intended baseRef or the effective checkout's HEAD. For an existing checkout supply its absolute directory without worktree: true.`
const HOME = `For local references verify the actual worktree first. Discover tools.homerepo.status and tools.homerepo.resolve in Code Mode before use; otherwise check the task's target or local Git worktrees. Bindings never override node targets. Only authorized implementation sessions may create or bind worktrees. Use returned flowTargets for coordinated sets. Preview removal or pruning before approved cleanup.`
const INSPECT = `Inspect committed results with flow_inspect and run_id, optionally node_id for details. Never combine node_id with wait: true; blocking waits cannot handle a gate or question.`
const CONTROL = `Only the user decides gates. Use flow_control for an existing scheduled run, never to operate observed native calls. Cancel a run with action: "cancel", not by interrupting its children.`
const GATE = `For waiting_approval, present a concise summary of upstream results and leave the decision to the native approval form or TUI. Do not open a duplicate question prompt. Only if the user explicitly answers in chat use action: "approve" or "reject".`
const QUESTION = `For waiting_input, confirm the question is still open; answer from established context or ask the user. Use action: "reply" with run_id, node_id, question_id and answer. The same child session resumes. Do not reply twice or steer instead.`
const STEER = `For a necessary unsolicited supplement to an admitted running agent, use action: "steer" with run_id, node_id, text and a unique request_id. Reuse the ID only for an identical request. Never steer to report elapsed time, change models or replay ambiguous input. Steered work cannot be manually retried.`
const REVIEW = `Agent review may reuse the unique upstream session. Use sessionFrom: false or template reviewSessionMode: "fresh" for independence. Verify actual provenance and directory after handoff. A multi-round parallel review needs a target. Stop on loop exhaustion; inspect the failed review and judge guidance before discussing alternatives with the user.`
const RECOVERY = `Inspect the failure first. Resume eligible interrupted work or retry a failed node only when safe: a fresh retry resets downstream results and approvals. Never replay unresolved input or retry exhausted loops implicitly.`

export function capabilityContract(c: PromptCapabilities, runs: RunGuidance = {}, mode?: ModeName): string {
  const { tools, access, profile } = c
  const lines: string[] = []
  const files = ["read", "glob", "grep"].filter(tool => tools.has(tool) && (access !== "media" || tool === "read"))
  if (files.length) lines.push(`Use native ${files.join("/")} for available file inspection.`)
  if (tools.has("read")) lines.push("Native read supports images and PDFs, and audio or video on models that accept them.")
  if (access === "media") return wrap(lines)
  if (tools.has("execute")) {
    lines.push("For permitted public web reads, use fetch(url) inside execute when available. Respect URL permissions; never use internal opencode:// routes.")
    lines.push("Discover Code Mode tools through execute before use. Batch independent reads and return only relevant evidence and failures. Use tools.ast_grep.search for code structure when listed; confirm actual callers. Use MCP and repository tools only when listed, not from memory.")
    if (tools.has("grep")) lines.push("Use native grep for text, not command-line substitutes.")
    if (access === "standard" && ["patch", "edit", "write"].some(tool => tools.has(tool))) lines.push("Preview structural rewrites before applying authorized edits; verify renames by compilation.")
  }
  if (tools.has("skill")) lines.push("Load matching installed guidance with skill({id}); listing a skill does not load it.")
  if (tools.has("shell") && (access === "standard" || access === "read-only"))
    lines.push(access === "standard" ? "Use shell for project checks; read exit status and diagnostics." : "Limit shell to read-only inspection and permitted verification.")
  if (!mode && (access === "standard" || access === "planner")) {
    const edits = ["patch", "edit", "write"].filter(tool => tools.has(tool))
    if (edits.length) lines.push(`Use ${edits.map(t => `\`${t}\``).join(" or ")} for file edits within authorized scope. Preserve others' work.`)
    else lines.push("No direct file editor is available. Report missing access instead of bypassing restrictions.")
  }
  if (c.delegate && !mode) lines.push(DELEGATE)
  if (c.author) {
    if (!mode) lines.push(profile === "planner" ? "Use tools.flow.template only for hyperplan, or tools.flow.start for read-only research dependencies. Report the run_id." : AUTHOR)
    if (profile !== "planner" && mode !== "hyperplan") lines.push(BASE)
    if (c.homeRepo && profile === "owner") lines.push(HOME)
  }
  if (c.inspect) lines.push(INSPECT)
  if (c.operate) {
    lines.push(CONTROL)
    if (runs.active) lines.push("Completion, failure, gates and child questions wake the owner. Cancellation and rescue notices queue without waking it. Continue independent work; otherwise remain available.")
    if (runs.gate) lines.push(GATE)
    if (runs.question) lines.push(QUESTION, ...(tools.has("question") ? ["Prefer native question for a missing user decision."] : []))
    if (runs.steer && profile === "owner") lines.push(STEER)
    if (runs.recovery) lines.push(RECOVERY)
    if (runs.rescue) lines.push("Owner-model rescue is an opt-in, one-time continuation. Check provenance; never change global settings to rearm it.")
  }
  if (runs.review && c.inspect && c.author) lines.push(REVIEW)
  return wrap(lines)
}

function wrap(lines: string[]): string {
  return `<iolaus-native-contract>\n${lines.join("\n")}\nRespect project instructions and actual permissions. Report missing access rather than calling unavailable tools.\n</iolaus-native-contract>`
}

/** Standalone prompt-library callers have no host snapshot. Live requests supply one instead. */
export function nativeBindings(delegate: DelegationContract = true, access: ToolAccess = "standard", profile?: ExecutionProfile, routing = false): string {
  const full = delegate === true || delegate === "full"
  const owner = full && access === "standard" && (!profile || profile === "owner")
  const author = owner || (full && access === "planner" && profile === "planner")
  const manage = author || profile === "atlas-orchestrator"
  const contract = capabilityContract({ profile: profile ?? "owner", access, tools: new Set(["read", "glob", "grep", "execute", "skill", "shell", "question", "patch", "edit", "write"]),
    delegate: access !== "atlas-read" && access !== "media" && (full || delegate === "subagent-only"), author, inspect: manage, operate: manage, homeRepo: owner },
    { active: true, gate: true, question: true, steer: true, review: true, recovery: true, rescue: true })
  return owner && !routing ? `${NATIVE_ROUTING_GATE}\n\n${contract}` : contract
}
