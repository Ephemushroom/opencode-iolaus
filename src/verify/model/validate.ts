import { z } from "zod"
import type { FiniteModel, State } from "./types"

const id = z.string().regex(/^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/)
const state = z.record(id, z.union([z.string().max(80), z.boolean(), z.number().int()]))
const property = z.union([
  z.strictObject({ id, kind: z.literal("safety"), forbid: state }),
  z.strictObject({ id, kind: z.literal("reach"), target: state }),
  z.strictObject({ id, kind: z.literal("response"), trigger: state, target: state, weakFair: z.array(id).max(16).optional() }),
  z.strictObject({ id, kind: z.literal("deadlock"), terminal: z.array(state).max(32) }),
])
const modelSchema = z.strictObject({
  initial: z.array(state).min(1).max(32),
  actions: z.array(z.strictObject({ id, when: state, set: state })).max(128),
  properties: z.array(property).min(1).max(32),
})
// Even the smallest encoded step occupies four bytes including its separator.
// Admit every witness that fits the deepest 32 KiB response budget.
export const witnessSchema = z.strictObject({ initial: z.number().int().min(0), steps: z.array(id).max(8192), loop: z.number().int().min(0).optional() })

export function validateModel(raw: unknown): FiniteModel {
  // A validator that silently drops a state field changes reachability and may
  // turn a real counterexample into a proof. Reject reserved keys before parsing.
  const todo = [raw]
  while (todo.length) {
    const item = todo.pop()
    if (!item || typeof item !== "object") continue
    if (Object.hasOwn(item, "__proto__")) throw new Error("Invalid model key")
    todo.push(...Object.values(item))
  }
  const parsed = modelSchema.safeParse(raw)
  if (!parsed.success) throw new Error("Invalid finite model shape, values or bounds")
  const model = parsed.data
  const keys = Object.keys(model.initial[0])
  if (!keys.length || keys.length > 32) throw new Error("Expected 1–32 state fields")
  const fields = new Set(keys)
  const pattern = (s: State, full = false) => {
    if ((full && Object.keys(s).length !== keys.length) || Object.keys(s).some(k => !fields.has(k))) throw new Error("Initial states must be complete; patterns may only use declared fields")
  }
  for (const s of model.initial) pattern(s, true)
  const actions = new Set<string>()
  for (const a of model.actions) {
    if (actions.has(a.id)) throw new Error("Duplicate action ID")
    actions.add(a.id)
    pattern(a.when); pattern(a.set)
  }
  const properties = new Set<string>()
  for (const p of model.properties) {
    if (properties.has(p.id)) throw new Error("Duplicate property ID")
    properties.add(p.id)
    if (p.kind === "safety") pattern(p.forbid)
    else if (p.kind === "deadlock") for (const t of p.terminal) pattern(t)
    else {
      pattern(p.target)
      if (p.kind === "response") {
        pattern(p.trigger)
        if (p.weakFair?.some(name => !actions.has(name))) throw new Error("Fairness must name a declared action")
      }
    }
  }
  return model
}
