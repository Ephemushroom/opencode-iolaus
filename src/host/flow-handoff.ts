import type { Context } from "@opencode/plugin/effect/plugin"
import type { Tool } from "@opencode/schema/tool"
import { Effect } from "effect"
import { evaluate } from "../ast-grep/permissions"
import type { DagController } from "../dag/controller"
import { handoff, labels } from "../dag/handoff"
import { FLOW_NAMESPACE, FLOW_PERMISSION } from "../dag/tool"
import { primaryMemoryTurn, type MemoryRequest } from "./home-memory-scope"

type Request = MemoryRequest & { runID: string; generation: number; decisionID: string; revision: string }
type Draft = { turn: string; expires: number; edits: Record<string, string>; revision: string; runID: string; generation: number }
const key = Symbol.for("opencode.flow-handoff.v1")
const host: typeof globalThis & { [key]?: Set<(request: Request) => Promise<unknown>> } = globalThis
const denied = (reason: string) => ({ ok: false as const, reason })

export function registerHandoff(ctx: Context, controller: Pick<DagController, "snapshot" | "sessionAssignment">) {
  let active = true
  const drafts = new Map<string, Draft | { expires: number }>()
  const current = primaryMemoryTurn(ctx, id => controller.sessionAssignment(id, true), () => active)
  const read = (request: MemoryRequest, runID: string, generation: number, edits: Record<string, string>, slot: Draft | { expires: number }) => Effect.gen(function* () {
    const { sessionID } = request
    const caller = yield* current(request)
    if (!caller || evaluate(FLOW_PERMISSION, "*", caller.rules) !== "allow") return denied("primary_owner_required")
    const { run } = yield* controller.snapshot(runID, sessionID)
    if (!active || run.runID !== runID || drafts.get(sessionID) !== slot || slot.expires <= Date.now()) return denied("superseded")
    const candidate = handoff(run, sessionID, generation, edits)
    if (!candidate) return denied("ineligible_or_unsafe")
    if ("turn" in slot) {
      if (slot.turn !== caller.turn || slot.revision !== candidate.revision) return denied("stale_preview")
    } else drafts.set(sessionID, { turn: caller.turn, expires: slot.expires, runID, generation, edits, revision: candidate.revision })
    return { ok: true as const, candidate }
  }).pipe(Effect.catchCause(() => Effect.succeed(denied("unavailable"))))

  const resolve = async (request: Request) => {
    if (!active || request.directory !== ctx.location.directory || request.workspaceID !== ctx.location.workspaceID) return
    const saved = drafts.get(request.sessionID)
    if (!saved || !("turn" in saved) || request.decisionID !== "final" || saved.revision !== request.revision || saved.runID !== request.runID || saved.generation !== request.generation) return denied("stale_preview")
    return Effect.runPromise(read(request, saved.runID, saved.generation, saved.edits, saved))
  }
  const execute = (input: unknown, call: Tool.Context) => Effect.gen(function* () {
    const { sessionID, messageID, agent } = call
    if (call.automation || !input || typeof input !== "object" || Object.keys(input).some(k => !["run_id", "generation", "cancel", "edits"].includes(k))
      || !("run_id" in input) || typeof input.run_id !== "string" || !("generation" in input) || typeof input.generation !== "number") return denied("invalid_input")
    for (const [id, draft] of drafts) if (draft.expires <= Date.now()) drafts.delete(id)
    drafts.delete(sessionID)
    if ("cancel" in input && input.cancel === true) return denied("cancelled")
    const edits = "edits" in input ? input.edits : {}
    if (!edits || typeof edits !== "object" || Array.isArray(edits)) return denied("invalid_input")
    const slot = { expires: Date.now() + 120000 }
    drafts.set(sessionID, slot)
    return yield* read({ ...ctx.location, sessionID, messageID, agent }, input.run_id, input.generation, { ...edits } as Record<string, string>, slot)
  }).pipe(Effect.map(output => ({ output })))
  return Effect.gen(function* () {
    const registry = host[key] ??= new Set()
    if (!(registry instanceof Set)) return
    registry.add(resolve)
    yield* Effect.addFinalizer(() => Effect.sync(() => { active = false; registry.delete(resolve); drafts.clear() }))
    yield* ctx.tool.transform(editor => editor.add({ name: "handoff", options: { namespace: FLOW_NAMESPACE, permission: FLOW_PERMISSION },
      description: "On request only: preview an owned completed Flow. Optional edits replace labeled findings; cancel discards this session's preview. No save or approval.",
      input: { type: "object", required: ["run_id", "generation"], additionalProperties: false, properties: {
        run_id: { type: "string" }, generation: { type: "integer", minimum: 1 }, cancel: { type: "boolean" },
        edits: { type: "object", additionalProperties: false, properties: Object.fromEntries(Object.keys(labels).map(k => [k, { type: "string", maxLength: 240 }])) },
      } }, output: { type: "object", additionalProperties: true }, execute }))
  })
}
