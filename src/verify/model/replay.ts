import { catalog, mutants } from "./catalog"
import { explore } from "./explore"
import type { Budget, CheckResult, FiniteModel, State, Witness } from "./types"

function matches(state: State, pattern: State) {
  return Object.keys(pattern).every(key => Object.hasOwn(state, key) && state[key] === pattern[key])
}

const invalid = (reason: string) => ({ valid: false, reason })

/** Recheck a violation independently of the search graph. A path cannot
 * establish that a target is unreachable; that needs exhaustive exploration. */
export function replay(model: FiniteModel, witness: Witness, property: string): { valid: boolean; reason?: string } {
  const spec = model.properties.find(p => p.id === property)
  if (!spec) return invalid("unknown property")
  if (spec.kind === "reach") return invalid("unreachability has no path witness")
  if (!witness || !Number.isSafeInteger(witness.initial) || witness.initial < 0 || witness.initial >= model.initial.length) {
    return invalid("invalid initial state index")
  }
  const { steps, loop } = witness
  if (!Array.isArray(steps)) return invalid("invalid steps")
  if (loop !== undefined && (spec.kind !== "response" || !Number.isSafeInteger(loop) || loop < 0 || loop >= steps.length)) {
    return invalid("invalid loop index or property kind")
  }

  const actions = new Map(model.actions.map(action => [action.id, action]))
  let state = model.initial[witness.initial]
  const path = [state]
  for (const [i, id] of steps.entries()) {
    const action = actions.get(id)
    if (!action || !matches(state, action.when)) return invalid(`unknown or disabled action at step ${i}`)
    state = { ...state, ...action.set }
    path.push(state)
  }
  if (spec.kind === "safety") return matches(state, spec.forbid) ? { valid: true } : invalid("final state is safe")

  if (loop === undefined && model.actions.some(a => matches(state, a.when))) return invalid("path is not maximal")
  if (spec.kind === "deadlock") {
    return spec.terminal.some(t => matches(state, t)) ? invalid("allowed terminal state") : { valid: true }
  }

  // Response includes the triggering state. An earlier obligation may have
  // been discharged and a later one raised, including inside the loop.
  let pending = false
  for (const s of path) pending = (pending || matches(s, spec.trigger)) && !matches(s, spec.target)
  if (!pending) return invalid("no outstanding trigger")
  if (loop !== undefined) {
    if (!matches(state, path[loop]) || !matches(path[loop], state)) return invalid("loop does not close")
    const cycle = path.slice(loop, -1)
    if (cycle.some(s => matches(s, spec.target))) return invalid("loop visits target")
    const taken = new Set(steps.slice(loop))
    for (const id of spec.weakFair ?? []) {
      const action = actions.get(id)
      if (!action) return invalid("unknown fairness action")
      if (!taken.has(id) && cycle.every(s => matches(s, action.when))) return invalid("unfair loop")
    }
  }
  return { valid: true }
}

/** Only a proven baseline and the *named* violation count, never a cutoff. */
export function caughtMutation(mutant: (typeof mutants)[string], healthy: CheckResult, broken: CheckResult): boolean {
  if (healthy.verdict !== "Proved" || broken.verdict !== "Violated" || broken.property !== mutant.expected) return false
  const spec = mutant.broken.properties.find(p => p.id === mutant.expected)
  if (spec?.kind === "reach") return broken.witness === undefined
  return !!broken.witness && replay(mutant.broken, broken.witness, mutant.expected).valid
}

/** Example: mutationGate("wait-without-stop", budgets.quick). The pair shares
 * one search allowance; depth is per path. Only named, trusted faults run. */
export function mutationGate(name: string, budget: Budget) {
  if (!Object.hasOwn(mutants, name)) throw new Error("Unknown mutation")
  const mutant = mutants[name]
  const start = performance.now()
  const healthy = explore(catalog[mutant.model], budget)
  const remaining = {
    ...budget, states: budget.states - healthy.states, edges: budget.edges - healthy.edges,
    ms: budget.ms - Math.ceil(performance.now() - start),
  }
  const broken: CheckResult = remaining.states > 0 && remaining.edges > 0 && remaining.ms > 0
    ? explore(mutant.broken, remaining)
    : { verdict: "Bounded", states: 0, edges: 0, reason: "mutation budget exhausted" }
  return { passed: caughtMutation(mutant, healthy, broken), expected: mutant.expected, healthy, broken }
}
