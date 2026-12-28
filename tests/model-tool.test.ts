import { expect, test } from "bun:test"
import { Effect } from "effect"
import { modelTool, runModel } from "../src/verify/model/tool"
import { validateModel } from "../src/verify/model/validate"
import { budgets } from "../src/verify/model/types"

const small = { initial: [{ stage: 0 }], actions: [{ id: "go", when: {}, set: { stage: 1 } }], properties: [{ kind: "safety", id: "S1", forbid: { stage: 1 } }] }
const run = (input: object) => runModel({ tier: "standard", ...input }, new AbortController().signal)

test("worker: closed models, concrete counterexample replay, mutation and explicit advanced mode", async () => {
  expect((await run({ action: "list" })).models).toContain("team-cancellation")
  expect(await run({ action: "check", name: "exclusive-claim" })).toMatchObject({ verdict: "Proved", states: 3 })
  const model = JSON.stringify(small)
  const violation = await run({ action: "check", model })
  expect(violation).toMatchObject({ verdict: "Violated", property: "S1", witness: { initial: 0, steps: ["go"] } })
  expect(await run({ action: "replay", property: "S1", model, witness: JSON.stringify(violation.witness) })).toMatchObject({ valid: true })
  const mutation = await run({ action: "mutate", name: "wait-without-stop" })
  expect(mutation).toMatchObject({ passed: true, expected: "stop-before-dispatch" })
  const witness = JSON.stringify((mutation.broken as { witness: unknown }).witness)
  for (const [name, valid] of [["wait-without-stop", true], ["team-cancellation", false]] as const) {
    expect(await run({ action: "replay", property: mutation.expected, name, witness })).toMatchObject({ valid })
  }
  expect(await run({ action: "check", name: "team-progress" })).toMatchObject({ verdict: "Unknown" })
  expect(await run({ action: "check", name: "team-progress", tier: "deep" })).toMatchObject({ verdict: "Proved" })
  expect(await run({ action: "mutate", name: "dispatch-starvation", tier: "deep" })).toMatchObject({ passed: true, broken: { verdict: "Violated" } })
  const cyclic = JSON.stringify({ initial: [{ x: 0 }], actions: [{ id: "a", when: {}, set: {} }],
    properties: [{ id: "progress", kind: "response", trigger: { x: 0 }, target: { x: 1 } }] })
  expect(await run({ action: "replay", property: "progress", tier: "deep", model: cyclic,
    witness: JSON.stringify({ initial: 0, steps: Array(4097).fill("a"), loop: 0 }) })).toMatchObject({ valid: true })
})

test("invalid model and attempts to submit executable inputs do not start an exploration", async () => {
  const model = JSON.stringify(small)
  for (const duplicate of [model.slice(0, -1) + ',"actions":[]}', model.replace('"stage":1', '"stage":1,"st\\u0061ge":0')]) {
    expect(await run({ action: "check", model: duplicate })).toMatchObject({ verdict: "Unknown", reason: "Duplicate JSON field" })
  }
  expect(await run({ action: "replay", model, property: "S1", witness: '{"initial":0,"steps":[],"steps":["go"]}' })).toMatchObject({ verdict: "Unknown" })
  for (const input of [{ action: "check", name: "constructor" }, { action: "check", model: "import('node:fs')" },
    { action: "check", model: JSON.stringify(small), code: "ignored" }, { action: "check", model: "x".repeat(65537) },
    { action: "check", model: JSON.stringify(small), tier: "unlimited" }, { action: "mutate", name: "toString" },
    { action: "check", name: "exclusive-claim", model: JSON.stringify(small) }]) {
    expect((await run(input)).verdict).toBe("Unknown")
  }
  for (const change of [{ properties: [] }, { initial: [{ stage: 0 }, {}] }, { initial: [{ stage: null }] },
    { actions: [...small.actions, ...small.actions] }, { actions: [{ id: "x", when: {}, set: { wrong: true } }] },
    { properties: [{ kind: "response", id: "x", trigger: {}, target: {}, weakFair: ["missing"] }] },
    { properties: [{ kind: "safety", id: "x", forbid: JSON.parse('{"__proto__":true}') }] }, { js: "1" }]) {
    expect(() => validateModel({ ...small, ...change })).toThrow()
  }
})

test("worker rejects denied permission and honors cancellation, capacity, depth and UTF-8 result caps", async () => {
  const tool = modelTool(() => Effect.succeed(false))
  expect(await Effect.runPromise(tool.execute({ action: "list" } as never, { sessionID: "owner", agent: "momus" } as never))).toMatchObject({ output: { verdict: "Unknown" } })
  const ac = new AbortController()
  const jobs = [0, 1].map(() => runModel({ action: "list" }, ac.signal))
  expect(await run({ action: "list" })).toMatchObject({ verdict: "Unknown", reason: "worker limit" })
  ac.abort()
  for (const job of jobs) expect((await job).reason).toBe("cancelled")
  const actions = Array.from({ length: 12 }, (_, i) => ({ id: `a${i}`, when: { stage: i }, set: { stage: i + 1 } }))
  const deep = { ...small, actions, properties: [{ kind: "reach", id: "R", target: { stage: 12 } }] }
  expect((await run({ action: "check", model: JSON.stringify(deep), tier: "quick" })).verdict).toBe("Bounded")
  const wide = { ...small, properties: Array.from({ length: 32 }, (_, i) => ({ kind: "reach", id: `R${i}`.padEnd(64, "x"), target: { stage: 1 } })) }
  const result = await run({ action: "check", model: JSON.stringify(wide), tier: "quick" })
  expect(result.verdict).toBe("Bounded")
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(budgets.quick.bytes)
})
