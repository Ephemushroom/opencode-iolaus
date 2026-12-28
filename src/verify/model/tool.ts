import type { Tool } from "@opencode/schema/tool"
import { Effect } from "effect"
import { budgets } from "./types"

export const MODEL_PERMISSION = "iolaus_model_check"
export const MODEL_DESCRIPTION = "Optional finite-state verification. Use verify.model only for unresolved behavior risks. Never executes submitted code."
const maxInput = 65536
const name = { type: "string", minLength: 1, maxLength: 64 } as const
const schema = {
  type: "object", additionalProperties: false, required: ["action"], properties: {
    action: { type: "string", enum: ["list", "check", "replay", "mutate"] },
    tier: { type: "string", enum: ["quick", "standard", "deep"], description: "Quick by default; deep only for explicitly requested advanced verification, required for response/deadlock." },
    name: { ...name, description: "Reusable model for check, mutant for mutate, either for replay. Discover via list." },
    model: { type: "string", maxLength: maxInput, description: 'JSON text, not code: {"initial":[{"phase":"idle"}],"actions":[{"id":"go","when":{"phase":"idle"},"set":{"phase":"running"}}],"properties":[{"kind":"reach","id":"R1","target":{"phase":"running"}}]}. States use flat booleans, integers or strings. Other properties: safety(forbid), deadlock(terminal[]), response(trigger,target,weakFair?:action IDs). Patterns are conjunctions.' },
    property: { ...name, description: "Violated property ID for replay." },
    witness: { type: "string", maxLength: maxInput, description: "JSON text of the returned witness (initial index, action steps, optional loop index)." },
  },
} as const

const unknown = (reason: string) => ({ verdict: "Unknown", reason })
type Reply = Record<string, unknown>
// Bound simultaneous heaps across all checkout instances of the plugin.
const key = Symbol.for("iolaus.verify.workers.v1")
const shared: typeof globalThis & { [key]?: { active: number } } = globalThis
const pool = shared[key] ??= { active: 0 }

export async function runModel(raw: unknown, signal: AbortSignal): Promise<Reply> {
  if (signal.aborted) return unknown("cancelled")
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return unknown("invalid request")
  const request = raw as Record<string, unknown>
  for (const field in request) {
    const value = request[field]
    if (!Object.hasOwn(request, field) || !Object.hasOwn(schema.properties, field) || typeof value !== "string" || value.length > maxInput) return unknown("invalid request")
  }
  const tier = request.tier ?? "quick"
  if (tier !== "quick" && tier !== "standard" && tier !== "deep") return unknown("invalid tier")
  const size = Buffer.byteLength(JSON.stringify(request))
  if (size > (request.action === "replay" ? 2 * maxInput : maxInput) || (typeof request.model === "string" && Buffer.byteLength(request.model) > maxInput)) return unknown("input budget exceeded")
  if (pool.active >= 2) return unknown("worker limit")
  const budget = budgets[tier]
  const url = new URL(import.meta.url.endsWith(".ts") ? "./worker.ts" : "./model-worker.js", import.meta.url)
  pool.active++
  let worker: Worker | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let abort: (() => void) | undefined
  try {
    const job = worker = new Worker(url.href, { smol: true, env: {} })
    return await new Promise<Reply>(resolve => {
      abort = () => resolve(unknown("cancelled"))
      signal.addEventListener("abort", abort, { once: true })
      if (signal.aborted) return abort()
      timer = setTimeout(() => resolve({ verdict: "Bounded", reason: "worker deadline" }), budget.ms)
      job.onerror = event => { event.preventDefault(); resolve(unknown("worker error")) }
      job.onmessageerror = () => resolve(unknown("worker message error"))
      job.onmessage = event => resolve(event.data as Reply)
      job.postMessage({ request, tier })
    })
  } catch { return unknown("worker unavailable") }
  finally {
    if (timer) clearTimeout(timer)
    if (abort) signal.removeEventListener("abort", abort)
    worker?.terminate()
    pool.active--
  }
}

export function modelTool(allowed: (session: string, agent: string) => Effect.Effect<boolean>): Tool.Info {
  return {
    name: "model", options: { namespace: "verify", permission: MODEL_PERMISSION, codemode: {} },
    description: "List built-in models, check a finite model, replay a trace or gate a known mutation. A proof covers only the model. Bounded, Sampled and Unknown are never proofs; replay against implementation before claiming a defect.",
    input: schema,
    output: { type: "object", additionalProperties: true, properties: { verdict: { type: "string" }, reason: { type: "string" }, states: { type: "integer" }, edges: { type: "integer" }, property: name, witness: { type: "object" }, reached: { type: "array", items: name }, valid: { type: "boolean" }, passed: { type: "boolean" }, expected: name, healthy: { type: "object" }, broken: { type: "object" }, models: { type: "array", items: name }, mutants: { type: "array", items: name } } },
    execute: (raw, context) => Effect.gen(function* () {
      if (!(yield* allowed(String(context.sessionID), String(context.agent)))) return { output: unknown("verification permission required") }
      return { output: yield* Effect.promise(signal => runModel(raw, signal)) }
    }),
  }
}
