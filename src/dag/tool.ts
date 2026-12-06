import { Effect } from "effect"
import type { Tool } from "@opencode/schema/tool"
import type { DagController } from "./controller"
import type { DagDefinition } from "./types"
import { DAG_TEMPLATE_NAMES, expandTemplate } from "./templates"
import { MAX_LOOP_ROUNDS } from "./loop"

/**
 * The model-facing name. Specialist deny lists, the Atlas and planner guards and their tests use this constant, so a
 * rename cannot leave one of them checking a name the host no longer offers.
 */
export const FLOW_TOOL_NAME = "iolaus_flow"

type DagInput = {
  readonly action?: unknown
  readonly run_id?: unknown
  readonly node_id?: unknown
  readonly note?: unknown
  readonly text?: unknown
  readonly request_id?: unknown
  readonly question_id?: unknown
  readonly answer?: unknown
  readonly definition?: unknown
  readonly template?: unknown
}

/**
 * JSON Schema for a hand-authored definition. It mirrors `DagNodeDefinition` and
 * `graph.ts` validation so a malformed node is rejected by the host's schema check
 * with a readable message, instead of surfacing as a `[iolaus]` runtime failure
 * after a round trip. `observed` and the template expansion are deliberately absent:
 * the first is internal, the second goes through `template`.
 */
const conditionSchema = {
  type: "object",
  description: "Deterministic predicate over a settled upstream result: {node, field?, equals|includes|matches|exists}, or a combinator {all: [...]}, {any: [...]}, {not: {...}}. A false condition skips the node; its dependents still run.",
  properties: {
    node: { type: "string" },
    field: { type: "string", description: "Dotted path into the upstream payload; omit to test the whole payload." },
    equals: {},
    includes: { type: "string" },
    matches: { type: "string" },
    exists: { type: "boolean" },
    all: { type: "array", items: { type: "object" }, minItems: 1 },
    any: { type: "array", items: { type: "object" }, minItems: 1 },
    not: { type: "object" },
  },
  additionalProperties: false,
} as const

const nodeSchema = {
  type: "object",
  properties: {
    id: { type: "string", minLength: 1, description: "Unique within the flow; `dependsOn` and `inputs` refer to it." },
    title: { type: "string", description: "One-line label shown in the flow view (one line, in the user's language)." },
    kind: { type: "string", enum: ["agent", "judge", "gate"], description: "agent (default) runs a child session; judge makes one model call with no session; gate waits for the user and names no agent." },
    agent: { type: "string", description: "Agent or lane id. Required for agent and judge, forbidden on a gate." },
    model: { type: "string", description: "\"provider/model[#variant]\". Omit to use the lane's configured model." },
    prompt: { type: "string", minLength: 1, description: "The node's task. For a gate, the question the approver answers." },
    dependsOn: { type: "array", items: { type: "string" }, description: "Node ids that must settle first. Omit for a root node." },
    inputs: {
      type: "array",
      items: { type: "object", properties: { node: { type: "string" }, field: { type: "string" } }, required: ["node"], additionalProperties: false },
      description: "Upstream results delivered to this node inside <iolaus-dag-inputs>, as session context beside its prompt. Each named node must be upstream of this one (in dependsOn, or above a node that is). node: \"*\" fans in every dependency.",
    },
    when: conditionSchema,
    maxAttempts: { type: "integer", minimum: 1 },
    fallbackModels: { type: "array", items: { type: "string" }, description: "Models tried in order when the child fails on its model." },
    worktree: { type: "boolean", description: "Agent nodes only: run in its own git worktree on a fresh branch." },
    reference: { type: "string", minLength: 1, description: "Agent nodes only: registered local reference alias. Resolves to a pinned directory; worktree branches from this repository." },
    directory: { type: "string", description: "Agent nodes only: absolute base directory in this project or a registered local reference repository (including their worktrees). Overrides the run directory." },
    review: { type: "boolean", description: "Marks an agent node as the flow's reviewer: its reply is read for a verdict like a judge's. Display metadata only." },
  },
  required: ["id", "prompt"],
  additionalProperties: false,
} as const

const DEFINITION_SCHEMA = {
  type: "object",
  properties: {
    name: { type: "string", minLength: 1 },
    nodes: { type: "array", items: nodeSchema, minItems: 1 },
    maxParallel: { type: "integer", minimum: 1 },
    directory: { type: "string", description: "Absolute base directory in this project or a registered local reference repository (including their worktrees); omitted, children work in the project directory." },
    reference: { type: "string", minLength: 1, description: "Registered local reference alias for the run's default directory. When both are supplied, directory must match the reference or its worktree." },
    loop: {
      type: "object",
      description: "Dynamic review/fix rounds: define only round 1 plus this loop, up to 3 rounds total. Round 1 FAIL grows round 2 automatically; round 2 FAIL inserts a lightweight continuation judge before final round 3. DECISION: CONTINUE permits round 3; DECISION: STOP or a missing/ambiguous decision stops immediately (STOP wins). Judge stop or round 3 FAIL emits loop.exhausted then run.failed and wakes the owner to stop patching and rethink. Review verdicts check only the last non-empty line; PASS wins. Prefer a built-in template when it fits.",
      properties: {
        review: { type: "string", minLength: 1 },
        fix: { type: "string", minLength: 1 },
        executorPrompt: { type: "string", minLength: 1 },
        reviewerPrompt: { type: "string", minLength: 1 },
        failIncludes: { type: "string", minLength: 1 },
        passIncludes: { type: "string", minLength: 1 },
        maxRounds: { type: "integer", minimum: 1, maximum: MAX_LOOP_ROUNDS },
        tail: { type: "array", items: { type: "string" } },
      },
      required: ["review", "fix", "executorPrompt", "reviewerPrompt", "failIncludes", "passIncludes", "maxRounds"],
      additionalProperties: false,
    },
  },
  required: ["name", "nodes"],
  additionalProperties: false,
} as const

const inputSchema = {
  type: "object",
  properties: {
    action: { type: "string", enum: ["create", "template", "snapshot", "node", "wait", "cancel", "retry", "resume", "approve", "reject", "amend", "steer", "reply"],
      description: "Reply answers a child's recorded question and resumes that same session. Wait blocks through gates and questions; stay available instead if you expect to handle them." },
    run_id: { type: "string" },
    node_id: { type: "string" },
    note: { type: "string" },
    text: { type: "string", minLength: 1, description: "Supplemental task information for an active scheduled child; never changes its agent or model." },
    request_id: { type: "string", minLength: 1, description: "Required for steer. A stable unique request id; reuse only for the same node and text to inspect its durable delivery state without resending." },
    question_id: { type: "string", minLength: 1, description: "For reply, use the exact question ID from the notice or node inspection." },
    answer: { type: "string", minLength: 1, maxLength: 4000, description: "For reply, the answer to a child's recorded question. Only answer from established context or the user's decision." },
    definition: DEFINITION_SCHEMA,
    template: {
      type: "object",
      description: "For action \"template\" (expand only) or \"create\" without definition (expand and run). {template, task, name?, reviewer?, reviewKind?, executor?, lead?, gate?, maxAttempts?, iterations?, members?}. Review/fix loops cap at 3 rounds: round 1 FAIL grows round 2; round 2 FAIL requires a continuation judge's DECISION: CONTINUE before final round 3. STOP or missing/ambiguous decision fails closed; round 3 FAIL hard stops. Choose reviewKind: \"agent\" for file/tool/test access.",
      properties: {
        template: { type: "string", enum: [...DAG_TEMPLATE_NAMES] },
        task: { type: "string" }, name: { type: "string" }, reviewer: { type: "string" }, executor: { type: "string" }, lead: { type: "string" },
        reference: DEFINITION_SCHEMA.properties.reference,
        directory: DEFINITION_SCHEMA.properties.directory,
        reviewKind: { type: "string", enum: ["judge", "agent"], description: "judge is a text-only single call; agent can inspect files/diffs and run checks. Default judge, except hyperplan defaults to agent." },
        gate: { type: "boolean" }, maxAttempts: { type: "integer", minimum: 1 },
        iterations: { type: "integer", minimum: 1, maximum: MAX_LOOP_ROUNDS }, members: { type: "array", items: { type: "string" }, minItems: 2 },
      },
      required: ["template", "task"],
      additionalProperties: false,
    },
  },
  required: ["action"],
  additionalProperties: false,
} as const

function asObject(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("DAG input must be an object")
  return value as Record<string, unknown>
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== "string" || value.trim().length === 0) throw new Error(`${name} is required`)
  return value
}

/**
 * The schema lets a root node omit `dependsOn` because the example in the flow
 * prompt does; `graph.ts` iterates it unconditionally, so normalize a missing or
 * non-array value to an empty list here rather than rejecting a shape the prompt
 * itself shows.
 */
function definition(value: unknown): DagDefinition {
  const input = asObject(value)
  if (!Array.isArray(input.nodes)) return input as unknown as DagDefinition
  const nodes = input.nodes.map((node) => {
    if (typeof node !== "object" || node === null || Array.isArray(node)) return node
    const record = node as Record<string, unknown>
    return Array.isArray(record.dependsOn) ? record : { ...record, dependsOn: [] }
  })
  return { ...input, nodes } as unknown as DagDefinition
}

function content(value: unknown): { content: string } {
  return { content: JSON.stringify(value) }
}

function errorText(cause: unknown): string {
  const squashed = (cause as { failures?: unknown; defects?: unknown })
  const first = Array.isArray((squashed as { reasons?: unknown[] }).reasons) ? (squashed as { reasons: { error?: unknown; defect?: unknown }[] }).reasons[0] : undefined
  const error = first?.error ?? first?.defect ?? cause
  return error instanceof Error ? error.message : typeof error === "object" && error && "message" in error ? String((error as { message: unknown }).message) : String(error)
}

export function createDagTool(controller: DagController): Tool.Info {
  return {
    name: FLOW_TOOL_NAME,
    // Model-facing text only. Runtime refusals (observed runs, steered nodes,
    // authorization, delivery state) come back as the JSON error envelope below,
    // where the model can read them in context instead of reading them here.
    description: "Create and operate a durable multi-agent flow. For dynamic review/fix rounds, define only round 1 plus definition.loop; do NOT statically pre-unroll fix1/review2/fix2/review3 with when. Loops cap at 3 rounds. Round 1 FAIL grows round 2 automatically; round 2 FAIL inserts a lightweight continuation judge over rounds 1-2. DECISION: CONTINUE permits final round 3; DECISION: STOP or missing/ambiguous tokens stops immediately (STOP wins on the last non-empty line). Judge stop or round 3 FAIL terminates as failed: loop.exhausted then run.failed wakes the owner to stop patching, diagnose non-convergence, and rethink with the user, not launch another fix loop. Use template reviewKind: \"agent\" when review needs tools, files, diffs or tests; a judge is text-only. Each agent node runs in a fresh child session on its named lane and returns only its result. Give every node a short title in the user's language; use dependsOn for ordering, inputs: [{node: \"*\"}] for fan-in with provenance, when for conditional branches, and kind: \"gate\" (prompt = approver's question, no agent/model) for a human decision. Templates: plan-review (Prometheus plans, review, gate, executor), goal-review (executor works, review, gate), ultrawork (ultrawork executor, review, gate), hyperplan (analyse, cross-attack, defend, Metis distils, Prometheus plans, review, gate), team (lead splits, members work in worktrees, lead integrates, review, gate). Read snapshot or wait before claiming completion; retry and resume re-run a step without restating the task. A configured fallback continues a failed child session on the next model, preserving its task, delivered supplements and completed tool effects; judges and children that never started retry fresh. deep-low may answer ESCALATE: deep-high. Global rescue.ownerModel adds one last same-session continuation on the owner model after the chain and attempts are spent; it cannot be set per node/flow and never rearms on retry, reload or amend. Steered nodes are never rescued automatically. Inspect node.fallback, node.rescued, node.rescue-skipped and result provenance. Action steer takes run_id, node_id, text and durable request_id: supplement an active child without changing its agent/model; reuse request_id only with identical node/text to inspect delivery without resending. Steered executions are never retried or escalated automatically; a fresh run needs the complete task. Identity drift and unresolved delivery are reported, never silently repaired or replayed.",
    input: inputSchema,
    options: { codemode: false },
    execute: (raw: unknown, context: Tool.Context) => {
      const sessionID = String(context.sessionID)
      const dispatch = Effect.suspend((): Effect.Effect<unknown, unknown> => {
        const input = asObject(raw) as DagInput
        const action = requiredString(input.action, "action")
        const runID = () => requiredString(input.run_id, "run_id")
        const nodeID = () => requiredString(input.node_id, "node_id")
        const note = typeof input.note === "string" ? input.note : undefined
        switch (action) {
          case "create": return controller.create(input.definition === undefined && input.template !== undefined ? expandTemplate(input.template) : definition(input.definition), sessionID)
          case "template": return Effect.succeed(expandTemplate(input.template))
          case "snapshot": return controller.snapshot(runID(), sessionID)
          case "node": return controller.node(runID(), sessionID, nodeID())
          case "wait": return controller.wait(runID(), sessionID)
          case "cancel": return controller.cancel(runID(), sessionID)
          case "retry": return controller.retry(runID(), sessionID, input.node_id === undefined ? undefined : nodeID())
          case "resume": return controller.resume(runID(), sessionID)
          case "approve": return controller.approve(runID(), sessionID, nodeID(), note)
          case "reject": return controller.reject(runID(), sessionID, nodeID(), note)
          case "amend": return controller.amend(runID(), sessionID, definition(input.definition))
          case "steer": return controller.steer(runID(), sessionID, nodeID(), requiredString(input.text, "text"), requiredString(input.request_id, "request_id"))
          case "reply": return controller.reply(runID(), sessionID, nodeID(), requiredString(input.answer, "answer"), "owner", input.question_id === undefined ? undefined : requiredString(input.question_id, "question_id"))
          default: return Effect.fail(new Error(`Unknown DAG action: ${action}`))
        }
      })
      // Every failure, including malformed input thrown synchronously, is returned to the model as a JSON error envelope.
      return dispatch.pipe(
        Effect.map(content),
        Effect.catchCause((cause) => Effect.succeed(content({ error: errorText(cause) }))),
      )
    },
  }
}
