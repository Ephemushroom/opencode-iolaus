import { isAbsolute } from "node:path"
import { validateBaseRef } from "../homerepo/git"
import { validateCondition } from "./condition"
import { DagValidationError } from "./graph-error"
import { loopProblem, MAX_LOOP_ROUNDS } from "./loop"
import type { DagDefinition, DagNodeDefinition } from "./types"

export { DagValidationError }

export function isGate(node: DagNodeDefinition): boolean {
  return node.kind === "gate"
}

export function isJudge(node: DagNodeDefinition): boolean {
  return node.kind === "judge"
}

function checkBaseRef(ref: string): void {
  if (typeof ref !== "string") throw new DagValidationError("baseRef must be a string")
  try { validateBaseRef(ref) } catch { throw new DagValidationError(`Invalid baseRef: ${ref}`) }
}

export function validateDefinition(definition: DagDefinition, options?: { readonly maxLoopRounds?: number }): void {
  const maxLoopRounds = options?.maxLoopRounds ?? MAX_LOOP_ROUNDS
  if ("rescue" in definition || "ownerModel" in definition) throw new DagValidationError("Owner-model rescue is a global option, not a flow option")
  if (!definition.name.trim()) throw new DagValidationError("DAG name must be nonempty")
  if (definition.nodes.length === 0) throw new DagValidationError("DAG must contain at least one node")
  if (definition.maxParallel !== undefined && (!Number.isInteger(definition.maxParallel) || definition.maxParallel < 1)) {
    throw new DagValidationError("DAG maxParallel must be a positive integer")
  }
  if (definition.directory !== undefined && (typeof definition.directory !== "string" || !isAbsolute(definition.directory)))
    throw new DagValidationError("DAG directory must be an absolute path")
  if (definition.reference !== undefined && (typeof definition.reference !== "string" || !definition.reference.trim()))
    throw new DagValidationError("DAG reference must be a nonempty alias")
  const nodes = new Map<string, DagNodeDefinition>()
  if (definition.baseRef !== undefined) {
    checkBaseRef(definition.baseRef)
    if (!definition.nodes.some((node) => (node.kind ?? "agent") === "agent" && node.worktree === true))
      throw new DagValidationError("Flow baseRef requires an agent node with worktree: true")
  }
  for (const node of definition.nodes) {
    if ("rescue" in node || "ownerModel" in node) throw new DagValidationError("Owner-model rescue is a global option, not a node option")
    if (!node.id.trim()) throw new DagValidationError("DAG node id must be nonempty")
    if (node.title !== undefined && typeof node.title !== "string") throw new DagValidationError(`DAG node title must be a string: ${node.id}`)
    if (nodes.has(node.id)) throw new DagValidationError(`Duplicate DAG node: ${node.id}`)
    if (node.kind !== undefined && node.kind !== "agent" && node.kind !== "judge" && node.kind !== "gate") throw new DagValidationError(`Unsupported node kind: ${node.id}`)
    if (isGate(node)) {
      if (node.agent !== undefined || node.model !== undefined) throw new DagValidationError(`Gate node must not name an agent or model: ${node.id}`)
      if (!node.prompt.trim()) throw new DagValidationError(`Gate node needs a message for the approver: ${node.id}`)
    } else {
      if (!node.agent?.trim()) throw new DagValidationError(`Invalid execution target: ${node.id}`)
      if (node.model !== undefined && !node.model.includes("/")) throw new DagValidationError(`Invalid model reference: ${node.id}`)
    }
    if (node.fallbackModels !== undefined && (!Array.isArray(node.fallbackModels) || node.fallbackModels.some((model) => typeof model !== "string" || !model.includes("/"))))
      throw new DagValidationError(`fallbackModels must be "provider/model" strings: ${node.id}`)
    if (node.worktree !== undefined && (typeof node.worktree !== "boolean" || (node.worktree && (node.kind ?? "agent") !== "agent")))
      throw new DagValidationError(`Only agent nodes can run in a worktree: ${node.id}`)
    if ((node.baseRef !== undefined || node.basePin !== undefined) && node.worktree !== true)
      throw new DagValidationError(`baseRef and basePin require worktree: true: ${node.id}`)
    if (node.baseRef !== undefined) checkBaseRef(node.baseRef)
    if (node.basePin !== undefined) {
      const pin = node.basePin
      if (!pin || Object.keys(pin).length !== (pin.implicit === true ? 4 : 3) || typeof pin.ref !== "string" || typeof pin.oid !== "string" || !/^(?:[\da-f]{40}|[\da-f]{64})$/i.test(pin.oid)
        || typeof pin.commonDir !== "string" || !isAbsolute(pin.commonDir) || /[\x00-\x1f\x7f-\x9f]/.test(pin.commonDir)) throw new DagValidationError(`Invalid basePin: ${node.id}`)
      checkBaseRef(pin.ref)
    }
    if ((node.directory !== undefined || node.reference !== undefined) && (node.kind ?? "agent") !== "agent")
      throw new DagValidationError(`Only agent nodes can name a directory or reference: ${node.id}`)
    if (node.directory !== undefined && (typeof node.directory !== "string" || !isAbsolute(node.directory)))
      throw new DagValidationError(`Node directory must be an absolute path: ${node.id}`)
    if (node.reference !== undefined && (typeof node.reference !== "string" || !node.reference.trim()))
      throw new DagValidationError(`Node reference must be a nonempty alias: ${node.id}`)
    if (node.review !== undefined && (node.review !== true || isGate(node)))
      throw new DagValidationError(`Only an agent or judge node can be marked as a review: ${node.id}`)
    if (node.maxAttempts !== undefined && (!Number.isInteger(node.maxAttempts) || node.maxAttempts < 1)) {
      throw new DagValidationError(`Invalid maxAttempts for node: ${node.id}`)
    }
    nodes.set(node.id, node)
  }
  for (const node of definition.nodes) {
    if (node.dependsOn.includes(node.id)) throw new DagValidationError(`Self dependency: ${node.id}`)
    for (const dependency of node.dependsOn) {
      if (!nodes.has(dependency)) throw new DagValidationError(`Unknown dependency: ${dependency}`)
    }
    if (node.when) validateCondition(node.when, node.id, new Set(node.dependsOn))
    for (const input of node.inputs ?? []) {
      if (input.node === "*") {
        if (node.dependsOn.length === 0) throw new DagValidationError(`Fan-in binding "*" requires dependsOn: ${node.id}`)
        continue
      }
      if (!nodes.has(input.node)) throw new DagValidationError(`Unknown input node: ${input.node}`)
    }
  }
  if (definition.loop) {
    const loop = definition.loop
    if (!nodes.has(loop.review)) throw new DagValidationError(`Loop review node is unknown: ${loop.review}`)
    if (!nodes.has(loop.fix)) throw new DagValidationError(`Loop fix node is unknown: ${loop.fix}`)
    if (!Number.isInteger(loop.maxRounds) || loop.maxRounds < 1 || loop.maxRounds > maxLoopRounds) throw new DagValidationError(`Loop maxRounds must be an integer from 1 to ${maxLoopRounds}`)
    // Both tokens and both prompts are read when the loop grows; the scheduler reads them through the same
    // predicate, so a loop accepted here can always grow and a stored malformed one is never half-read.
    const problem = loopProblem(loop)
    if (problem) throw new DagValidationError(problem)
    if (loop.fixModel !== undefined && (typeof loop.fixModel !== "string" || !loop.fixModel.trim() || !loop.fixModel.includes("/")))
      throw new DagValidationError("Loop fixModel must be a provider/model string")
    for (const key of ["reuseSession", "deltaReview", "stopOnRepeat"] as const)
      if (loop[key] !== undefined && typeof loop[key] !== "boolean") throw new DagValidationError(`Loop ${key} must be a boolean`)
    for (const id of loop.tail ?? []) if (!nodes.has(id)) throw new DagValidationError(`Loop tail node is unknown: ${id}`)
  }
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const visit = (id: string): void => {
    if (visiting.has(id)) throw new DagValidationError(`Cycle detected at node: ${id}`)
    if (visited.has(id)) return
    visiting.add(id)
    for (const dependency of nodes.get(id)?.dependsOn ?? []) visit(dependency)
    visiting.delete(id)
    visited.add(id)
  }
  for (const node of definition.nodes) visit(node.id)
  // A bound result must be settled before its consumer runs, so the node it names has to be upstream of the consumer.
  const upstream = new Map<string, ReadonlySet<string>>()
  const above = (id: string): ReadonlySet<string> => {
    const known = upstream.get(id)
    if (known) return known
    const found = new Set<string>()
    for (const dependency of nodes.get(id)?.dependsOn ?? []) {
      found.add(dependency)
      for (const further of above(dependency)) found.add(further)
    }
    upstream.set(id, found)
    return found
  }
  for (const node of definition.nodes) for (const input of node.inputs ?? []) {
    if (input.node !== "*" && !above(node.id).has(input.node)) throw new DagValidationError(`Input node ${input.node} is not upstream of ${node.id}: add it to dependsOn`)
  }
  for (const node of definition.nodes) {
    if (node.sessionFrom === undefined) continue
    if ((node.kind ?? "agent") !== "agent") throw new DagValidationError(`Only agent nodes can reuse sessions: ${node.id}`)
    if (node.sessionFrom === false) continue
    if (typeof node.sessionFrom !== "string") throw new DagValidationError(`sessionFrom must be a node id or false: ${node.id}`)
    const source = nodes.get(node.sessionFrom)
    if (!source || (source.kind ?? "agent") !== "agent") throw new DagValidationError(`sessionFrom must name an agent node: ${node.id}`)
    if (!above(node.id).has(source.id)) throw new DagValidationError(`sessionFrom ${source.id} is not upstream of ${node.id}`)
  }
  const root = (node: DagNodeDefinition): string => typeof node.sessionFrom !== "string" ? node.id : root(nodes.get(node.sessionFrom)!)
  const groups = new Map<string, DagNodeDefinition[]>()
  for (const node of definition.nodes.filter((node) => typeof node.sessionFrom === "string")) {
    const key = root(node)
    const peers = groups.get(key) ?? []
    for (const peer of peers) if (!above(node.id).has(peer.id) && !above(peer.id).has(node.id))
      throw new DagValidationError(`Concurrent sessionFrom reuse of ${key}: ${peer.id} and ${node.id} must be ordered`)
    groups.set(key, [...peers, node])
  }
}

export function clearInferredSessionReuse(definition: DagDefinition): DagDefinition {
  return { ...definition, nodes: definition.nodes.map((node) => {
    if (!node.sessionFromInferred) return node
    const { sessionFrom, sessionFromInferred, ...authored } = node
    return authored
  }) }
}

export function resolveDefaultSessionReuse(input: DagDefinition): DagDefinition {
  const definition = clearInferredSessionReuse(input)
  const nodes = new Map(definition.nodes.map((node) => [node.id, node]))
  const upstream = new Map<string, ReadonlySet<string>>()
  const above = (id: string): ReadonlySet<string> => {
    const known = upstream.get(id)
    if (known) return known
    const found = new Set<string>()
    for (const parent of nodes.get(id)?.dependsOn ?? []) {
      found.add(parent)
      for (const ancestor of above(parent)) found.add(ancestor)
    }
    upstream.set(id, found)
    return found
  }
  const agent = (id: string) => nodes.has(id) && (nodes.get(id)!.kind ?? "agent") === "agent"
  const proposed = new Map<string, string>()
  for (const node of definition.nodes) {
    if (!agent(node.id) || node.sessionFrom !== undefined || (!node.review && definition.loop?.review !== node.id)) continue
    const fix = definition.loop?.review === node.id ? definition.loop.fix : undefined
    if (fix && agent(fix) && above(node.id).has(fix)) { proposed.set(node.id, fix); continue }
    const direct = [...new Set(node.dependsOn.filter(agent))]
    const maximal = direct.filter((candidate) => !direct.some((other) => other !== candidate && above(other).has(candidate)))
    if (maximal.length === 1) proposed.set(node.id, maximal[0])
  }
  const source = (id: string) => {
    const explicit = nodes.get(id)?.sessionFrom
    return typeof explicit === "string" ? explicit : proposed.get(id)
  }
  for (;;) {
    const groups = new Map<string, Array<{ id: string; inferred: Set<string> }>>()
    const suppressed = new Set<string>()
    for (const node of definition.nodes) {
      if (!source(node.id)) continue
      let root = node.id
      const inferred = new Set<string>()
      for (let parent = source(root); parent !== undefined; parent = source(root)) {
        if (proposed.has(root)) inferred.add(root)
        root = parent
      }
      const peers = groups.get(root) ?? []
      for (const peer of peers) {
        if (above(node.id).has(peer.id) || above(peer.id).has(node.id)) continue
        for (const id of inferred) if (!peer.inferred.has(id)) suppressed.add(id)
        for (const id of peer.inferred) if (!inferred.has(id)) suppressed.add(id)
      }
      groups.set(root, [...peers, { id: node.id, inferred }])
    }
    if (!suppressed.size) break
    for (const id of suppressed) proposed.delete(id)
  }
  return { ...definition, nodes: definition.nodes.map((node) => proposed.has(node.id)
    ? { ...node, sessionFrom: proposed.get(node.id)!, sessionFromInferred: true } : node) }
}

/**
 * A skipped upstream is settled, not a failure: a conditional branch that did
 * not fire must not block the rest of the graph. Downstream nodes that need
 * its output guard themselves with `when: {node, exists: true}`.
 */
export function dependencyState(
  node: DagNodeDefinition,
  records: ReadonlyMap<string, { readonly status: string }>,
): "ready" | "waiting" | "blocked" {
  let waiting = false
  for (const dependency of node.dependsOn) {
    const record = records.get(dependency)
    if (!record) throw new DagValidationError(`Missing dependency record: ${dependency}`)
    if (record.status === "failed" || record.status === "cancelled" || record.status === "blocked" || record.status === "interrupted") return "blocked"
    if (record.status !== "completed" && record.status !== "reused" && record.status !== "skipped") waiting = true
  }
  return waiting ? "waiting" : "ready"
}
