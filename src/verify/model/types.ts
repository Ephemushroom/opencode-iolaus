/** Closed finite model: each state is a full valuation. Patterns are partial conjunctions. */
export type Value = string | boolean | number
export type State = Record<string, Value>
export interface Transition { id: string; when: State; set: State }
export type Property =
  | { id: string; kind: "safety"; forbid: State }
  | { id: string; kind: "reach"; target: State }
  | { id: string; kind: "deadlock"; terminal: State[] }
  | { id: string; kind: "response"; trigger: State; target: State; weakFair?: string[] }

export interface FiniteModel {
  initial: State[]
  actions: Transition[]
  properties: Property[]
}

export interface Witness {
  initial: number
  steps: string[]
  /** Index of the loop's first state in the path, for infinite counterexamples. */
  loop?: number
}

export interface CheckResult {
  verdict: "Proved" | "Violated" | "Bounded" | "Sampled" | "Unknown"
  states: number
  edges: number
  property?: string
  witness?: Witness
  reason?: string
  reached?: string[]
}

export const budgets = {
  quick: { states: 1000, depth: 8, ms: 200, bytes: 2048, edges: 16000 },
  standard: { states: 20000, depth: 24, ms: 2000, bytes: 8192, edges: 200000 },
  deep: { states: 200000, depth: 64, ms: 15000, bytes: 32768, edges: 1000000 },
} as const
export type Budget = { [K in keyof typeof budgets.quick]: number }
