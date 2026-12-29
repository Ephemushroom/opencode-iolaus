import { Effect } from "effect"
import type { Tool } from "@opencode/schema/tool"
import { DagValidationError, errorMessage } from "./errors"
import type { DagController } from "./controller"
import type { DagDefinition, DagRunRecord, DagSnapshot } from "./types"
import { expandTemplate } from "./templates"
import { classifyReview } from "./loop"
import { compileFlowInput } from "./compile"
import { autoInspection } from "./review-policy"
import {
  flowAmendSchema, flowControlSchema, flowInputSchema, flowInspectSchema, flowJsonSchema,
  flowNodeInputSchema, flowNodeOutputSchema, flowSnapshotOutputSchema, flowSnapshotSchema,
  flowStartOutputSchema, flowTemplateOutputSchema, flowTemplateSchema, parseFlowSchema,
} from "./flow-schema"

export const FLOW_PERMISSION = "iolaus_flow"
export const FLOW_NAMESPACE = "flow"
export const FLOW_INSPECT_TOOL = "flow_inspect"
export const FLOW_CONTROL_TOOL = "flow_control"
export const FLOW_START_TOOL = "flow_start"
export const FLOW_TEMPLATE_TOOL = "flow_template"
export const FLOW_AMEND_TOOL = "flow_amend"
export const FLOW_SNAPSHOT_TOOL = "flow_snapshot"
export const FLOW_NODE_TOOL = "flow_node"
export const FLOW_AUTHOR_TOOLS: ReadonlySet<string> = new Set([FLOW_START_TOOL, FLOW_TEMPLATE_TOOL, FLOW_AMEND_TOOL])
export const FLOW_NAMESPACE_DESCRIPTION = "Author durable Iolaus flows with start, template and amend. Stages sequence work, arrays fan out, after orders and binds results, and review/gate add dynamic review and human approval. Use native flow_inspect and flow_control for runtime inspection and interaction; snapshot and node support batch reads here."

export interface FlowToolOptions {
  readonly canInspect?: (sessionID: string, directory?: string) => Effect.Effect<boolean>
  readonly planningDirectory?: (sessionID: string, target: Pick<DagDefinition, "reference" | "directory">) => Effect.Effect<string, DagValidationError>
  readonly transformDefinition?: (ownerSessionID: string, definition: DagDefinition, tool: string) => Effect.Effect<DagDefinition, DagValidationError>
}

export function summarizeFlow(run: DagRunRecord, steering: DagSnapshot["steering"] = []) {
  const counts = { total: run.nodes.length, completed: 0, running: 0, pending: 0, failed: 0, waiting: 0 }
  const nodes = run.nodes.map((node) => {
    if (["completed", "reused", "skipped"].includes(node.status)) counts.completed++
    else if (["starting", "running", "cancel_requested"].includes(node.status)) counts.running++
    else if (["waiting_approval", "waiting_input"].includes(node.status)) counts.waiting++
    else if (["failed", "blocked", "cancelled", "interrupted"].includes(node.status)) counts.failed++
    else counts.pending++
    const { id, title, kind, agent, model } = node.definition
    return { id, ...(title !== undefined ? { title } : {}), kind: kind ?? "agent",
      ...(agent !== undefined ? { agent } : {}), ...(model !== undefined ? { model } : {}),
      status: node.status, attempt: node.attempt, ...classifyReview(node, run.definition),
      ...(node.result?.provenance.reviewSnapshot ? { reviewSnapshot: node.result.provenance.reviewSnapshot.status } : {}),
      ...(node.error !== undefined ? { error: node.error } : {}),
      ...(node.question ? { question: { questionID: node.question.questionID, question: node.question.question, phase: node.question.phase,
        ...(node.question.answeredBy ? { answeredBy: node.question.answeredBy } : {}) } } : {}),
      hasResult: node.result !== undefined,
    }
  })
  const activeSteering = steering.filter((request) => request.state !== "delivered").map((request) => ({
    nodeID: request.nodeID, requestID: request.requestID, state: request.state, ...(request.error !== undefined ? { error: request.error } : {}),
  }))
  return { runID: run.runID, name: run.name, status: run.status, generation: run.generation,
    ...(run.definition.directory !== undefined ? { directory: run.definition.directory } : {}),
    ...(run.definition.reference !== undefined ? { reference: run.definition.reference } : {}),
    nodes, ...(activeSteering.length ? { activeSteering } : {}), counts }
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) throw new DagValidationError(`${name} is required`)
  return value
}

function checkNodeID(raw: unknown): void {
  if (raw && typeof raw === "object" && "node_id" in raw && raw.node_id !== undefined) requiredString(raw.node_id, "node_id")
}

function errorText(cause: unknown): string {
  const reasons = (cause as { reasons?: { error?: unknown; defect?: unknown }[] }).reasons
  return errorMessage(reasons?.[0]?.error ?? reasons?.[0]?.defect ?? cause)
}

type Dispatch = (raw: unknown, sessionID: string) => Effect.Effect<unknown, unknown>
function nativeTool(name: string, description: string, input: Tool.Info["input"], dispatch: Dispatch): Tool.Info {
  return { name, description, input, options: { codemode: false, permission: FLOW_PERMISSION },
    execute: (raw, context) => Effect.suspend(() => { checkNodeID(raw); return dispatch(raw, String(context.sessionID)) }).pipe(
      Effect.map((result) => ({ content: JSON.stringify(result) })),
      Effect.catchCause((cause) => Effect.succeed({ content: JSON.stringify({ error: errorText(cause) }) })),
    ),
  }
}

function codeTool(name: string, description: string, input: Tool.Info["input"], output: Tool.Info["output"], pinned: boolean, dispatch: Dispatch): Tool.Info {
  return { name, description, input, output,
    options: { namespace: FLOW_NAMESPACE, permission: FLOW_PERMISSION, codemode: pinned ? { pinned: true } : { idempotent: true } },
    execute: (raw, context) => Effect.suspend(() => { checkNodeID(raw); return dispatch(raw, String(context.sessionID)) }).pipe(
      Effect.map((result) => ({ output: JSON.parse(JSON.stringify({ ok: true, ...result as object })) })),
      Effect.catchCause((cause) => Effect.succeed({ output: { ok: false, error: errorText(cause) } })),
    ),
  }
}

export function createFlowTools(controller: DagController, options: FlowToolOptions = {}): Tool.Info[] {
  const prepare = (sessionID: string, definition: DagDefinition, tool: string) => options.transformDefinition?.(sessionID, definition, tool) ?? Effect.succeed(definition)
  const snapshot = (runID: string, sessionID: string, verbose = false) => controller.snapshot(runID, sessionID).pipe(
    Effect.map((result) => verbose ? result : summarizeFlow(result.run, result.steering)))
  const authoring = "To start, template, or amend a flow graph, use Code Mode tools.flow.start, tools.flow.template, or tools.flow.amend."
  return [
    nativeTool(FLOW_INSPECT_TOOL, `Inspect a running or completed Iolaus flow (summary snapshot, single node details, or blocking wait). ${authoring}`,
      flowJsonSchema(flowInspectSchema), (raw, sessionID) => {
        const input = parseFlowSchema(flowInspectSchema, raw)
        if (input.node_id !== undefined && input.wait === true) throw new DagValidationError("wait: true cannot be combined with node_id")
        if (input.node_id !== undefined) return controller.node(input.run_id, sessionID, input.node_id)
        if (input.wait) return controller.wait(input.run_id, sessionID)
        return snapshot(input.run_id, sessionID, input.verbose)
      }),
    nativeTool(FLOW_CONTROL_TOOL, `Operate an existing flow: reply to a recorded child question; approve/reject gates only on the user's decision; steer an active child with text and a durable request_id (identical repeats never resend); retry eligible failed work fresh; cancel or resume a run. Steering cannot change agent/model; ambiguous delivery fails closed. ${authoring}`,
      flowJsonSchema(flowControlSchema), (raw, sessionID) => {
        const input = parseFlowSchema(flowControlSchema, raw)
        const nodeID = () => requiredString(input.node_id, "node_id")
        switch (input.action) {
          case "reply": return controller.reply(input.run_id, sessionID, nodeID(), requiredString(input.answer, "answer"), "owner", input.question_id)
          case "approve": return controller.approve(input.run_id, sessionID, nodeID(), input.note)
          case "reject": return controller.reject(input.run_id, sessionID, nodeID(), input.note)
          case "steer": return controller.steer(input.run_id, sessionID, nodeID(), requiredString(input.text, "text"), requiredString(input.request_id, "request_id"))
          case "retry": return controller.retry(input.run_id, sessionID, input.node_id)
          case "cancel": return controller.cancel(input.run_id, sessionID)
          case "resume": return controller.resume(input.run_id, sessionID)
        }
      }),
    codeTool("start", "Start a durable flow from stages or nodes. after adds order and result bindings; inputs:false opts out. review adds dynamic rounds (default agent inspection); gate asks the user. Returns immediately; inspect committed results before claiming completion.",
      flowJsonSchema(flowInputSchema), flowJsonSchema(flowStartOutputSchema), true,
      (raw, sessionID) => prepare(sessionID, compileFlowInput(raw), FLOW_START_TOOL).pipe(
        Effect.flatMap((definition) => controller.create(definition, sessionID)), Effect.map((run) => summarizeFlow(run)))),
    codeTool("template", "Start a built-in flow template. ultrawork defaults to light without review; review:false disables review. dryRun:true returns the expanded definition without starting it, for editing and passing to tools.flow.start in the same script.",
      flowJsonSchema(flowTemplateSchema), flowJsonSchema(flowTemplateOutputSchema), true,
      (raw, sessionID) => {
        const { dryRun, ...input } = parseFlowSchema(flowTemplateSchema, raw)
        const target = () => options.planningDirectory?.(sessionID, { reference: input.reference, directory: input.directory }) ?? Effect.succeed(undefined)
        return Effect.gen(function* () {
          const planning = input.template === "hyperplan" || input.template === "plan-review"
          const directory = planning ? yield* target() : undefined
          let definition = expandTemplate(input, directory)
          if (definition.nodes.some(node => node.id === "review" && autoInspection(node.prompt))) {
            const location = planning ? directory : yield* target()
            if (!options.canInspect || !(yield* options.canInspect(sessionID, location)))
              definition = expandTemplate({ ...input, reviewKind: "judge" }, directory)
          }
          return yield* prepare(sessionID, definition, FLOW_TEMPLATE_TOOL)
        }).pipe(Effect.flatMap((definition): Effect.Effect<unknown, DagValidationError> =>
          dryRun ? Effect.succeed({ definition }) : controller.create(definition, sessionID).pipe(Effect.map((run) => summarizeFlow(run)))))
      }),
    codeTool("amend", "Amend an existing flow using the same stages/nodes DSL as start plus run_id. Preserves only eligible unchanged results; active executions and unresolved steering are refused.",
      flowJsonSchema(flowAmendSchema), flowJsonSchema(flowStartOutputSchema), true,
      (raw, sessionID) => {
        const { run_id, ...input } = parseFlowSchema(flowAmendSchema, raw)
        return prepare(sessionID, compileFlowInput(input), FLOW_AMEND_TOOL).pipe(
          Effect.flatMap((definition) => controller.amend(run_id, sessionID, definition)), Effect.map((run) => summarizeFlow(run)))
      }),
    codeTool("snapshot", "Read a compact flow snapshot for batch inspection. verbose:true returns the full run, events, steering, notices and questions.",
      flowJsonSchema(flowSnapshotSchema), flowJsonSchema(flowSnapshotOutputSchema), false,
      (raw, sessionID) => { const input = parseFlowSchema(flowSnapshotSchema, raw); return snapshot(input.run_id, sessionID, input.verbose) }),
    codeTool("node", "Read one full node record, including result and provenance, for batch inspection.",
      flowJsonSchema(flowNodeInputSchema), flowJsonSchema(flowNodeOutputSchema), false,
      (raw, sessionID) => { const input = parseFlowSchema(flowNodeInputSchema, raw); return controller.node(input.run_id, sessionID, input.node_id).pipe(Effect.map((node) => ({ node }))) }),
  ]
}
