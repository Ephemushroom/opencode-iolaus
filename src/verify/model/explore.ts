import type { Budget, CheckResult, FiniteModel, Property, State, Witness } from "./types"

type Edge = { from: number; to: number; id: string }
type Vertex = { state: State; initial: number; depth: number; parent?: Edge; out: Edge[]; incoming: Edge[] }
type Response = Extract<Property, { kind: "response" }>
type CheckTime = () => void
class Cutoff extends Error {}

function matches(state: State, pattern: State): boolean {
  for (const key in pattern) if (Object.hasOwn(pattern, key) && state[key] !== pattern[key]) return false
  return true
}

function prefix(graph: Vertex[], end: number, check: CheckTime, pending?: (Edge | undefined)[]): Witness {
  const steps: string[] = []
  while (pending?.[end]) {
    check()
    const edge = pending[end]!
    steps.push(edge.id)
    end = edge.from
  }
  while (graph[end].parent) {
    check()
    const edge = graph[end].parent!
    steps.push(edge.id)
    end = edge.from
  }
  return { initial: graph[end].initial, steps: steps.reverse() }
}

type Visit = { at: number; take?: Edge }

// A weakly fair action must either be disabled somewhere on the walk or be
// taken inside the SCC. An action enabled everywhere with only exits rules
// out every subcycle as well. Enabledness includes edges to target states.
function fairVisits(graph: Vertex[], members: number[], group: Int32Array, fair: Set<string>, check: CheckTime): Visit[] | undefined {
  const root = members[0]
  let required = fair
  let first: Edge | undefined
  const visits: Visit[] = []
  for (const at of members) {
    const exits = new Set<string>()
    let enabled = 0
    for (const edge of graph[at].out) {
      check()
      const inside = group[edge.to] === group[root]
      if (inside) first ??= edge
      if (!required.has(edge.id)) continue
      enabled++ // Each declared action has at most one successor per state.
      if (inside) visits.push({ at, take: edge })
      else exits.add(edge.id)
    }
    if (!first) return // Singleton without a self-loop.
    if (at !== root && enabled < required.size) visits.push({ at })
    required = exits // Still enabled everywhere visited, with no internal edge yet.
    if (!required.size) break
  }
  if (required.size) return
  return visits.length ? visits : [{ at: root, take: first }]
}

// Iterative Kosaraju on the target-free region reachable from a trigger.
// The two traversal trees also give paths from/to each component's root.
function response(graph: Vertex[], property: Response, check: CheckTime): Witness | undefined {
  const group = new Int32Array(graph.length) // -1 target, 0 unseen, 1 pending, >=2 assigned SCC
  const parent: (Edge | undefined)[] = new Array(graph.length)
  const order: number[] = []
  // Prefer the compact BFS trace only if it carries an outstanding trigger.
  // Otherwise keep the target-free DFS suffix back to its own trigger.
  function trace(end: number): Witness {
    for (let v = end; ; ) {
      check()
      const { state, parent: via } = graph[v]
      if (matches(state, property.target)) break
      if (matches(state, property.trigger)) return prefix(graph, end, check)
      if (!via) break
      v = via.from
    }
    return prefix(graph, end, check, parent)
  }

  for (let i = 0; i < graph.length; i++) {
    check()
    if (matches(graph[i].state, property.target)) group[i] = -1
  }
  for (let i = 0; i < graph.length; i++) {
    check()
    if (group[i] || !matches(graph[i].state, property.trigger)) continue
    group[i] = 1
    const stack = [{ at: i, next: 0 }]
    while (stack.length) {
      check()
      const frame = stack[stack.length - 1]
      const out = graph[frame.at].out
      if (!out.length) return trace(frame.at)
      if (frame.next === out.length) {
        order.push(frame.at)
        stack.pop()
        continue
      }
      const edge = out[frame.next++]
      if (group[edge.to]) continue
      parent[edge.to] = edge
      group[edge.to] = 1
      stack.push({ at: edge.to, next: 0 })
    }
  }

  const fair = new Set(property.weakFair)
  const back: (Edge | undefined)[] = new Array(graph.length)
  let component = 1
  while (order.length) {
    check()
    const root = order.pop()!
    if (group[root] !== 1) continue
    group[root] = ++component
    const members = [root]
    for (let i = 0; i < members.length; i++) {
      for (const edge of graph[members[i]].incoming) {
        check()
        if (group[edge.from] !== 1) continue
        group[edge.from] = component
        back[edge.from] = edge
        members.push(edge.from)
      }
    }
    const visits = fairVisits(graph, members, group, fair, check)
    if (!visits) continue
    const witness = trace(root)
    const steps = witness.steps
    witness.loop = steps.length
    // Returning to the root after every visit produces one closed walk that
    // actually witnesses all fairness obligations, not just an arbitrary cycle.
    for (const { at, take } of visits) {
      const path: string[] = []
      for (let v = at; v !== root; v = parent[v]!.from) {
        check()
        path.push(parent[v]!.id)
      }
      while (path.length) {
        check()
        steps.push(path.pop()!)
      }
      if (take) steps.push(take.id)
      for (let v = take?.to ?? at; v !== root; v = back[v]!.to) {
        check()
        steps.push(back[v]!.id)
      }
    }
    return witness
  }
}

/** Explore a validated, closed model. Depth bounds discovery distance, not
 * back-edges or the number of times a lasso traverses an existing state. */
export function explore(model: FiniteModel, budget: Budget): CheckResult {
  if (!model.properties.length || !model.initial.length) {
    return { verdict: "Unknown", states: 0, edges: 0, reason: "No properties or initial states" }
  }
  const deadline = performance.now() + budget.ms
  const check = () => { if (performance.now() >= deadline) throw new Cutoff("time budget") }
  const graph: Vertex[] = []
  const seen = new Map<string, number>()
  const reached = new Set<string>()
  let edges = 0
  const fields = Object.keys(model.initial[0]).sort()
  const safety = model.properties.filter(p => p.kind === "safety")
  const reach = model.properties.filter(p => p.kind === "reach")
  const deadlock = model.properties.filter(p => p.kind === "deadlock")
  const responses = model.properties.filter(p => p.kind === "response")
  const stats = () => ({ states: graph.length, edges, ...(reach.length ? { reached: [...reached] } : {}) })
  const violation = (property: string, witness: Witness): CheckResult => {
    check()
    return { verdict: "Violated", property, witness, ...stats() }
  }

  function discover(state: State, initial: number, via?: { from: number; id: string }): CheckResult | undefined {
    check()
    // Every initial state is complete and assignments preserve the field set.
    // JSON over the entire ordered vector distinguishes types and delimiters.
    const key = JSON.stringify(fields.map(field => state[field]))
    const known = seen.get(key)
    const to = known ?? graph.length
    const edge = via && { ...via, to }
    if (known === undefined) {
      const depth = edge ? graph[edge.from].depth + 1 : 0
      if (depth > budget.depth) throw new Cutoff("depth budget")
      if (graph.length >= budget.states) throw new Cutoff("state budget")
      seen.set(key, to)
      graph.push({ state, depth, initial, parent: edge, out: [], incoming: [] })
    }
    if (edge && responses.length) {
      graph[edge.from].out.push(edge)
      graph[to].incoming.push(edge)
    }
    if (known !== undefined) return
    for (const p of reach) if (matches(state, p.target)) reached.add(p.id)
    for (const p of safety) if (matches(state, p.forbid)) return violation(p.id, prefix(graph, to, check))
  }

  try {
    for (let i = 0; i < model.initial.length; i++) {
      const bad = discover(model.initial[i], i)
      if (bad) return bad
    }
    // The append-only vertex array is the multi-source FIFO queue.
    for (let from = 0; from < graph.length; from++) {
      check()
      const { state, initial } = graph[from]
      let enabled = false
      for (const action of model.actions) {
        check()
        if (!matches(state, action.when)) continue
        if (edges >= budget.edges) throw new Cutoff("edge budget")
        edges++
        enabled = true
        const bad = discover({ ...state, ...action.set }, initial, { from, id: action.id })
        if (bad) return bad
      }
      if (!enabled) {
        for (const p of deadlock) {
          if (!p.terminal.some(t => matches(state, t))) return violation(p.id, prefix(graph, from, check))
        }
      }
    }
    seen.clear()
    for (const p of reach) {
      check()
      if (!reached.has(p.id)) return { verdict: "Violated", property: p.id, reason: "unreachable target", ...stats() }
    }
    for (const p of responses) {
      const witness = response(graph, p, check)
      if (witness) return violation(p.id, witness)
    }
    check()
    return { verdict: "Proved", ...stats() }
  } catch (error) {
    if (!(error instanceof Cutoff)) throw error
    return { verdict: "Bounded", reason: error.message, ...stats() }
  }
}
