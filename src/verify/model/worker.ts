import { catalog, mutants } from "./catalog"
import { explore } from "./explore"
import { mutationGate, replay } from "./replay"
import { budgets } from "./types"
import { validateModel, witnessSchema } from "./validate"
import { parseUniqueJson } from "../../shared/strict-json"

type Job = { request: Record<string, string>; tier: keyof typeof budgets }
const unknown = (reason: string) => ({ verdict: "Unknown", reason })

function execute({ request, tier }: Job) {
  const { action, name, model, property, witness } = request
  const limits = budgets[tier]
  if (action !== "replay" && (property !== undefined || witness !== undefined)) return unknown("Only replay accepts a witness and property")
  if (action === "list") return name !== undefined || model !== undefined ? unknown("Unexpected model") : { models: Object.keys(catalog), mutants: Object.keys(mutants) }
  if ((name !== undefined) === (model !== undefined) || name === "" || model === "") return unknown("Supply exactly one model name or JSON model")
  if (action === "mutate") {
    if (!name || !Object.hasOwn(mutants, name)) return unknown("Unknown mutant")
    if (tier !== "deep" && mutants[name].broken.properties.some(p => p.kind === "response" || p.kind === "deadlock")) return unknown("Advanced properties require deep tier")
    return mutationGate(name, limits)
  }
  const fault = name && action === "replay" && Object.hasOwn(mutants, name) ? mutants[name] : undefined
  if (name && !fault && !Object.hasOwn(catalog, name)) return unknown("Unknown model")
  const spec = validateModel(fault?.broken ?? (name ? catalog[name] : parseUniqueJson(model)))
  if (tier !== "deep" && spec.properties.some(p => p.kind === "response" || p.kind === "deadlock")) return unknown("Advanced properties require deep tier")
  if (action === "replay") {
    if (!property || !witness) return unknown("Supply a property and witness")
    const parsed = witnessSchema.safeParse(parseUniqueJson(witness))
    if (!parsed.success) return unknown("Invalid witness")
    return replay(spec, parsed.data, property)
  }
  if (action !== "check") return unknown("Unknown operation")
  // Also cap the amount of per-state data retained, including serialized keys.
  const fields = Object.keys(spec.initial[0])
  const assignments = [...spec.initial, ...spec.actions.map(action => action.set)]
  const keyBytes = fields.reduce((total, field) => total + Math.max(...assignments.map(values =>
    Object.hasOwn(values, field) ? Buffer.byteLength(JSON.stringify(values[field])) : 0)) + 1, 2)
  const states = Math.min(limits.states, Math.floor(1_000_000 / fields.length), Math.floor(32 * 1024 * 1024 / keyBytes))
  return explore(spec, { ...limits, states })
}

const port = self as unknown as { onmessage: (event: MessageEvent<Job>) => void; postMessage: (data: unknown) => void }
port.onmessage = ({ data }) => {
  try {
    const result = execute(data)
    const max = budgets[data.tier].bytes
    port.postMessage(Buffer.byteLength(JSON.stringify(result)) <= max ? result : { verdict: "Bounded", reason: "output budget" })
  } catch (error) {
    port.postMessage(unknown(error instanceof SyntaxError ? "Invalid JSON" : error instanceof Error ? error.message.slice(0, 180) : "Invalid model"))
  }
}
