import { expect, test } from "bun:test"
import { explore } from "../src/verify/model/explore"
import { replay } from "../src/verify/model/replay"
import { budgets, type FiniteModel, type Property, type State, type Transition } from "../src/verify/model/types"

const response: Property = { id: "ack", kind: "response", trigger: { phase: "sent" }, target: { phase: "done" } }
const move = (id: string, from: string, to: string): Transition => ({ id, when: { phase: from }, set: { phase: to } })

function counterexample(model: FiniteModel, property: string) {
  const result = explore(model, budgets.deep)
  expect(result).toMatchObject({ verdict: "Violated", property })
  expect(replay(model, result.witness!, property)).toEqual({ valid: true })
  return result.witness!
}

test("multi-source BFS finds the shortest safety trace and breaks ties by declaration order", () => {
  const model: FiniteModel = {
    initial: [{ phase: "slow" }, { phase: "fast" }, { phase: "fast" }],
    actions: [move("slow", "slow", "mid"), move("finish", "mid", "bad"), move("first", "fast", "bad"), move("second", "fast", "bad")],
    properties: [{ kind: "safety", id: "safe", forbid: { phase: "bad" } }],
  }
  expect(counterexample(model, "safe")).toEqual({ initial: 1, steps: ["first"] })
  expect(counterexample({ ...model, initial: [...model.initial, { phase: "bad" }] }, "safe"))
    .toEqual({ initial: 3, steps: [] })
})

test("structural keys ignore field order, not types, delimiters or recorded history", () => {
  const result = explore({
    initial: [{ a: "a,b", b: "c" }, { b: "c", a: "a,b" }, { a: "a", b: "b,c" }, { a: 1, b: "" }, { a: "1", b: "" }],
    actions: [], properties: [{ id: "last", kind: "reach", target: { a: "1" } }],
  }, budgets.quick)
  expect(result).toMatchObject({ verdict: "Proved", states: 4, reached: ["last"] })

  const model: FiniteModel = {
    initial: [{ phase: "idle", cancelled: false }],
    actions: [
      move("accept", "idle", "ready"),
      { id: "cancel", when: { phase: "idle" }, set: { phase: "ready", cancelled: true } },
      move("ship", "ready", "done"),
    ],
    properties: [{ id: "fenced", kind: "safety", forbid: { phase: "done", cancelled: true } }],
  }
  expect(counterexample(model, "fenced").steps).toEqual(["cancel", "ship"])
})

test("empty checks are unknown; a trivially safe model can still fail reachability without a path witness", () => {
  const model: FiniteModel = { initial: [{ phase: "idle" }], actions: [], properties: [] }
  expect(explore(model, budgets.quick).verdict).toBe("Unknown")
  const result = explore({ ...model, properties: [
    { kind: "safety", id: "safe", forbid: { phase: "bad" } },
    { kind: "reach", id: "start", target: { phase: "idle" } },
    { kind: "reach", id: "progress", target: { phase: "done" } },
  ] }, budgets.quick)
  expect(result).toMatchObject({ verdict: "Violated", property: "progress", reached: ["start"] })
  expect(result.witness).toBeUndefined()
})

test("only a closed frontier earns proof or unreachability, including at exact limits", () => {
  const model: FiniteModel = {
    initial: [{ phase: "sent" }],
    actions: [move("finish", "sent", "done"), move("restart", "done", "sent")],
    properties: [response, { kind: "reach", id: "started", target: { phase: "sent" } }, { kind: "deadlock", id: "live", terminal: [] }],
  }
  const exact = { ...budgets.quick, states: 2, depth: 1, edges: 2 }
  expect(explore(model, exact)).toMatchObject({ verdict: "Proved", states: 2, edges: 2, reached: ["started"] })
  for (const limit of [{ states: 1 }, { depth: 0 }, { edges: 1 }, { ms: 0 }]) {
    for (const properties of [model.properties, [...model.properties, { kind: "reach" as const, id: "absent", target: { phase: "other" } }]]) {
      const result = explore({ ...model, properties }, { ...exact, ...limit })
      expect(result.verdict).toBe("Bounded")
      expect(result.property).toBeUndefined()
      expect(result.witness).toBeUndefined()
    }
  }
})

test("only actionless states need a deadlock exemption; allowed patterns do not stop exploration", () => {
  const model: FiniteModel = {
    initial: [{ phase: "sent", job: 1 }],
    actions: [move("wait", "sent", "sent"), move("drop", "sent", "lost")],
    properties: [{ id: "end", kind: "deadlock", terminal: [{ phase: "sent" }] }],
  }
  expect(counterexample(model, "end").steps).toEqual(["drop"])
  expect(explore({ ...model, properties: [{ id: "end", kind: "deadlock", terminal: [{ phase: "lost" }] }] }, budgets.deep).verdict)
    .toBe("Proved")
})

test("finite maximal paths count for response even at allowed deadlocks with a fair alternative", () => {
  const model: FiniteModel = {
    initial: [{ phase: "sent" }],
    actions: [move("ack", "sent", "done"), move("lose", "sent", "lost")],
    properties: [{ id: "end", kind: "deadlock", terminal: [{ phase: "done" }, { phase: "lost" }] }, { ...response, weakFair: ["ack"] }],
  }
  expect(counterexample(model, "ack")).toEqual({ initial: 0, steps: ["lose"] })
  expect(explore({ ...model, actions: model.actions.slice(0, 1) }, budgets.deep).verdict).toBe("Proved")
})

test("a pre-cycle trigger survives a shorter untriggered path to the same state", () => {
  const model: FiniteModel = {
    initial: [{ phase: "idle" }],
    actions: [move("shortcut", "idle", "spin"), move("send", "idle", "sent"), move("lose", "sent", "spin"), move("retry", "spin", "spin")],
    properties: [response],
  }
  expect(counterexample(model, "ack")).toEqual({ initial: 0, steps: ["send", "lose", "retry"], loop: 2 })
  const discharged = [move("send", "idle", "sent"), move("finish", "sent", "done"), move("idle", "done", "spin"), move("retry", "spin", "spin")]
  expect(explore({ ...model, actions: discharged }, budgets.deep).verdict).toBe("Proved")
  expect(explore({ ...model, properties: [{ ...response, target: response.trigger }] }, budgets.deep).verdict).toBe("Proved")
})

test("fairness is opt-in per action; continuously enabled exits eliminate unfair loops", () => {
  const model: FiniteModel = {
    initial: [{ phase: "sent" }], actions: [move("spin", "sent", "sent"), move("finish", "sent", "done")], properties: [response],
  }
  expect(counterexample(model, "ack")).toEqual({ initial: 0, loop: 0, steps: ["spin"] })
  const fair = { ...model, properties: [{ ...response, weakFair: ["finish"] }] }
  expect(explore(fair, budgets.deep).verdict).toBe("Proved")
  const downstream = { ...fair, actions: [move("spin", "sent", "sent"), move("finish", "sent", "lost"), move("wait", "lost", "lost")] }
  expect(counterexample(downstream, "ack")).toEqual({ initial: 0, loop: 1, steps: ["finish", "wait"] })
})

test("a concrete fair walk visits disabling states and takes every continuously enabled fair action", () => {
  const model: FiniteModel = {
    initial: [{ phase: "sent" }],
    actions: [
      move("spin", "sent", "sent"), move("grant", "sent", "done"), move("pause", "sent", "paused"), move("resume", "paused", "sent"),
      { id: "tick", when: {}, set: {} }, { id: "audit", when: {}, set: {} },
    ],
    properties: [{ ...response, weakFair: ["grant", "tick", "audit"] }],
  }
  const witness = counterexample(model, "ack")
  for (const id of ["pause", "resume", "tick", "audit"]) expect(witness.steps.slice(witness.loop)).toContain(id)
  expect(counterexample(model, "ack")).toEqual(witness)
})

test("a fair action can exit to the target at the SCC entry but stay inside at another vertex", () => {
  const model: FiniteModel = {
    initial: [{ active: true, sent: false }],
    actions: [
      { id: "send", when: {}, set: { sent: true } },
      { id: "pause", when: { active: true }, set: { active: false } },
      { id: "reset", when: { active: false, sent: true }, set: { sent: false } },
      { id: "resume", when: { active: false, sent: false }, set: { active: true } },
    ],
    properties: [{ id: "progress", kind: "response", trigger: { active: true }, target: { active: true, sent: true }, weakFair: ["send"] }],
  }
  expect(counterexample(model, "progress").steps).toEqual(["pause", "send", "reset", "resume"])
})

test("deep target-free traversals use an explicit stack even when all BFS distances are small", () => {
  const initial: State = {}
  const target: State = {}
  const increment: Transition[] = []
  const shortcuts: Transition[] = []
  // Increment is always first, so DFS follows 16,383 steps. Shortcuts keep BFS depth <= 14.
  for (let i = 0; i < 14; i++) {
    const bit = `b${i}`
    increment.push({ id: `add${i}`, when: { ...target, [bit]: false }, set: { ...initial, [bit]: true } })
    if (i) shortcuts.push({ id: `set${i}`, when: { [bit]: false }, set: { [bit]: true } })
    initial[bit] = false
    target[bit] = true
  }
  const model: FiniteModel = {
    initial: [initial], actions: [...increment, ...shortcuts], properties: [{ kind: "response", id: "full", trigger: initial, target }],
  }
  expect(explore(model, budgets.deep)).toMatchObject({ verdict: "Proved", states: 2 ** 14 })
  const witness = counterexample({
    ...model, actions: [...model.actions, { id: "spin", when: target, set: {} }],
    properties: [{ kind: "response", id: "missing", trigger: initial, target: { b0: "never" } }],
  }, "missing")
  expect(witness.loop).toBe(14)
  expect(witness.steps.slice(witness.loop)).toEqual(["spin"])
})
