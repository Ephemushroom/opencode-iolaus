import { z } from "zod"
import { baseRef, absPath } from "../homerepo/schema"
import { DagValidationError } from "./errors"
import { MAX_LOOP_ROUNDS } from "./loop"
import { DAG_TEMPLATE_NAMES } from "./templates"
import type { DagCondition } from "./types"

const text = z.string().min(1).regex(/\S/, "Must not be blank")
const baseRefSchema = baseRef.describe("Git ref to pin for new worktrees. A node overrides the Flow default. Opt-in Home Repo baseline sync verifies origin refs; otherwise resolution is local.")
const positive = z.number().int().min(1)
const strings = z.array(text)
const condition: z.ZodType<DagCondition> = z.lazy(() => z.union([
  z.strictObject({ node: text, field: z.string().optional(), equals: z.json().optional(), includes: z.string().optional(), matches: z.string().optional(), exists: z.boolean().optional() }),
  z.strictObject({ all: z.array(condition).min(1) }),
  z.strictObject({ any: z.array(condition).min(1) }),
  z.strictObject({ not: condition }),
]))
const bindings = z.array(z.strictObject({ node: text, field: z.string().optional() }))

export const flowNodeSchema = z.strictObject({
  id: text,
  title: z.string().optional().describe("Short one-line label shown in the flow view and child session title (in the user's language)."),
  kind: z.enum(["agent", "judge", "gate"]).optional(),
  agent: text.optional().describe("Lane or agent id, e.g. deep-low, quick, explore, momus. Omit on gates."),
  model: text.optional().describe("Optional provider/model[#variant] override. Omit to inherit the lane's configured model and fallback chain."),
  prompt: text,
  dependsOn: strings.optional(),
  after: z.union([text, strings]).optional().describe("Adds dependencies and binds their results unless inputs is explicit or false."),
  inputs: z.union([z.literal(false), bindings]).optional().describe("Explicit upstream result bindings; false suppresses auto-binding. node: '*' binds all dependencies."),
  when: condition.optional(),
  maxAttempts: positive.optional(),
  worktree: z.boolean().optional(),
  baseRef: baseRefSchema.optional(),
  reference: text.optional(),
  directory: text.optional(),
  review: z.literal(true).optional(),
  sessionFrom: z.union([text, z.literal(false)]).optional(),
})

export const flowLoopSchema = z.strictObject({
  review: text, fix: text, executorPrompt: text, reviewerPrompt: text,
  failIncludes: text, passIncludes: text, maxRounds: positive.max(MAX_LOOP_ROUNDS),
  tail: strings.optional(), reuseSession: z.boolean().optional(), fixModel: text.optional(),
  deltaReview: z.boolean().optional(), stopOnRepeat: z.boolean().optional(),
})

const review = z.strictObject({
  id: text.optional(),
  title: z.string().optional().describe("Short one-line label for the review node in the flow view (in the user's language)."),
  agent: text.optional().describe("Reviewer lane or agent id; defaults to momus."),
  model: text.optional().describe("Optional provider/model[#variant] override. Omit to inherit the review lane's configured model and fallback chain."),
  mode: z.enum(["agent", "judge"]).optional(), maxRounds: positive.max(MAX_LOOP_ROUNDS).optional(),
  target: text.optional(), prompt: text.optional(), fixPrompt: text.optional(), fixModel: text.optional(),
  session: z.enum(["same-session", "fresh"]).optional(), deltaReview: z.boolean().optional(),
  stopOnRepeat: z.boolean().optional(), maxAttempts: positive.optional(), reference: text.optional(), directory: text.optional(),
})

export const flowInputSchema = z.strictObject({
  baseRef: baseRefSchema.optional(),
  name: text.describe("Concise, human-readable flow title shown in the flow list and header (in the user's language)."),
  stages: z.array(z.union([flowNodeSchema, z.array(flowNodeSchema).min(1)])).min(1).optional()
    .describe("Sequential stages; an array within a stage runs in parallel. Implicit edges bind the preceding stage's results, except on gates."),
  nodes: z.array(flowNodeSchema).min(1).optional().describe("Raw graph escape hatch. Supply exactly one of nodes or stages."),
  maxParallel: positive.optional(), directory: text.optional(), reference: text.optional(),
  review: z.union([z.boolean(), review]).optional().describe("Appends an agent review by default, with up to three dynamic rounds. Parallel final stages need target for multi-round fixes."),
  gate: z.union([z.boolean(), text, z.strictObject({
    id: text.optional(),
    title: z.string().optional().describe("Short one-line label for the gate node in the flow view (in the user's language)."),
    prompt: text,
  })]).optional(),
  loop: flowLoopSchema.optional(),
})

export const flowTemplateSchema = z.strictObject({
  baseRef: baseRefSchema.optional(),
  template: z.enum(DAG_TEMPLATE_NAMES), task: text,
  name: text.optional().describe("Optional human-readable flow title shown in the flow list and header (in the user's language)."),
  reviewer: text.optional(), executor: text.optional(), lead: text.optional(),
  reference: text.optional(), directory: text.optional(),
  reviewKind: z.enum(["judge", "agent"]).optional(),
  review: z.union([z.boolean(), z.enum(["judge", "agent"])]).optional(),
  tier: z.enum(["light", "heavy"]).optional(), fixSessionReuse: z.boolean().optional(),
  reviewSessionMode: z.enum(["fresh", "same-session"]).optional(), gate: z.boolean().optional(),
  maxAttempts: positive.optional(), iterations: positive.max(MAX_LOOP_ROUNDS).optional(),
  members: strings.min(2).max(8).optional(), dryRun: z.boolean().optional(),
})

export const flowInspectSchema = z.strictObject({ run_id: text, node_id: text.optional(), wait: z.boolean().optional(), verbose: z.boolean().optional() })
export const flowSnapshotSchema = z.strictObject({ run_id: text, verbose: z.boolean().optional() })
export const flowNodeInputSchema = z.strictObject({ run_id: text, node_id: text })
export const flowAmendSchema = z.strictObject({ ...flowInputSchema.shape, run_id: text })
export const flowControlSchema = z.strictObject({
  action: z.enum(["reply", "approve", "reject", "steer", "retry", "cancel", "resume"]),
  run_id: text, node_id: text.optional(), question_id: text.optional(), answer: text.max(4000).optional(),
  note: z.string().optional(), text: text.optional(), request_id: text.optional(),
})

export const flowDefinitionSchema = z.strictObject({
  baseRef: baseRefSchema.optional(),
  name: text, nodes: z.array(z.strictObject({
    basePin: z.strictObject({ ref: baseRefSchema, oid: z.string().regex(/^(?:[\da-f]{40}|[\da-f]{64})$/i), commonDir: absPath, implicit: z.literal(true).optional() }).optional(),
    ...flowNodeSchema.omit({ after: true, inputs: true }).shape,
    dependsOn: strings, inputs: bindings.optional(), fallbackModels: strings.optional(), modelFromLane: z.literal(true).optional(),
  })),
  maxParallel: positive.optional(), directory: text.optional(), reference: text.optional(), loop: flowLoopSchema.optional(),
})

const questionSummary = z.strictObject({ questionID: z.string(), question: z.string(), phase: z.string(), answeredBy: z.enum(["owner", "user"]).optional() })
const summary = z.strictObject({
  runID: z.string(), name: z.string(), status: z.string(), generation: z.number(), directory: z.string().optional(), reference: z.string().optional(),
  nodes: z.array(z.strictObject({
    id: z.string(), title: z.string().optional(), kind: z.enum(["agent", "judge", "gate"]),
    agent: z.string().optional(), model: z.string().optional(), status: z.string(), attempt: z.number(),
    verdict: z.enum(["pass", "fail"]).optional(), round: z.number().optional(), error: z.string().optional(),
    reviewSnapshot: z.enum(["current", "stale", "unknown"]).optional(),
    question: questionSummary.optional(), hasResult: z.boolean(),
  })),
  activeSteering: z.array(z.strictObject({ nodeID: z.string(), requestID: z.string(), state: z.string(), error: z.string().optional() })).optional(),
  counts: z.strictObject({ total: z.number(), completed: z.number(), running: z.number(), pending: z.number(), failed: z.number(), waiting: z.number() }),
})
const record = z.record(z.string(), z.unknown())
const nodeRecord = z.looseObject({
  definition: z.looseObject({ ...flowDefinitionSchema.shape.nodes.element.shape, sessionFromInferred: z.literal(true).optional() }), fingerprint: z.string(), status: z.string(), attempt: z.number(),
  result: z.looseObject({ payload: z.unknown(), provenance: record }).optional(), error: z.string().optional(),
  execution: record.optional(), runtime: record.optional(), recovery: record.optional(), question: record.optional(),
})
const failure = z.strictObject({ ok: z.literal(false), error: z.string() })
const summarySuccess = z.strictObject({ ok: z.literal(true), ...summary.shape })
export const flowStartOutputSchema = z.union([summarySuccess, failure])
export const flowTemplateOutputSchema = z.union([summarySuccess, z.strictObject({ ok: z.literal(true), definition: flowDefinitionSchema }), failure])
export const flowSnapshotOutputSchema = z.union([summarySuccess, z.strictObject({
  ok: z.literal(true), run: z.looseObject({ runID: z.string(), name: z.string(), status: z.string(), generation: z.number(), nodes: z.array(nodeRecord) }),
  events: z.array(record), steering: z.array(record).optional(), notices: z.array(record).optional(), questions: z.array(record).optional(),
}), failure])
export const flowNodeOutputSchema = z.union([z.strictObject({ ok: z.literal(true), node: nodeRecord }), failure])

export function parseFlowSchema<Schema extends z.ZodType>(schema: Schema, raw: unknown): z.output<Schema> {
  const parsed = schema.safeParse(raw)
  if (!parsed.success) throw new DagValidationError(parsed.error.issues.map((issue) => `${issue.path.join(".") || "flow"}: ${issue.message}`).join("; "))
  return parsed.data
}

export function flowJsonSchema(schema: z.ZodType) {
  const { $schema, ...json } = z.toJSONSchema(schema)
  return json
}
