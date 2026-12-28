import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { createDagController } from "../src/dag/controller"
import { runnerFromPromise } from "../src/dag/runner"
import { applyAction, createBoard } from "../src/team/board"
import { enrollTeam, TeamStore } from "../src/team/store"
import { teamWave } from "../src/team/tools"
import { catalog, mutants } from "../src/verify/model/catalog"
import { caughtMutation, mutationGate, replay } from "../src/verify/model/replay"
import { budgets, type FiniteModel } from "../src/verify/model/types"
import { validateModel } from "../src/verify/model/validate"

const failures: Record<string, string[]> = {
  "cancel-without-stop": ["Cancel", "Dispatch"],
  "steer-without-stop": ["SteerFailed", "Dispatch"],
  "wait-without-stop": ["SteerAdmitted", "WaitFailed", "Dispatch"],
}

test.each([...Object.keys(failures), "never-dispatch", "dispatch-starvation", "double-claim"])("%s: prove baseline and catch the intended fault", name => {
  const fault = mutants[name], model = catalog[fault.model]
  expect(validateModel(model)).toEqual(model)
  expect(validateModel(fault.broken)).toEqual(fault.broken)
  const gate = mutationGate(name, fault.model === "team-progress" ? budgets.deep : budgets.quick)
  expect(gate.healthy.verdict).toBe("Proved")
  expect(gate.healthy.reached).toEqual(fault.model === "exclusive-claim" ? ["alice-can-claim", "bob-can-claim"] : ["safe-progress"])
  expect(gate.broken.verdict).toBe("Violated")
  expect(gate.broken.property).toBe(fault.expected)
  expect(gate.passed).toBe(true)
  const witness = gate.broken.witness
  if (name === "never-dispatch") {
    expect(gate.expected).toBe("safe-progress")
    expect(witness).toBeUndefined()
    const fake = { initial: 0, steps: ["Cancel", "StopConfirmed"] }
    expect(replay(fault.broken, fake, gate.expected).valid).toBe(false)
    expect(caughtMutation(fault, gate.healthy, { ...gate.broken, witness: fake })).toBe(false)
    return
  }
  expect(replay(fault.broken, witness!, gate.expected)).toEqual({ valid: true })
  expect(replay(model, witness!, gate.expected).valid).toBe(false)
  if (name === "dispatch-starvation") {
    expect(gate.expected).toBe("eventual-dispatch")
    expect(witness!.loop).toBeDefined()
  }
})

test("a wrong property, missing/illegal trace, cutoff or unhealthy baseline never kills a mutant", () => {
  const name = "wait-without-stop", fault = mutants[name]
  const { healthy, broken } = mutationGate(name, budgets.quick)
  for (const verdict of ["Proved", "Bounded", "Sampled", "Unknown"] as const) {
    expect(caughtMutation(fault, healthy, { ...broken, verdict })).toBe(false)
  }
  for (const verdict of ["Violated", "Bounded", "Sampled", "Unknown"] as const) {
    expect(caughtMutation(fault, { ...healthy, verdict }, broken)).toBe(false)
  }
  expect(caughtMutation(fault, healthy, { ...broken, property: "safe-progress" })).toBe(false)
  expect(caughtMutation(fault, healthy, { ...broken, witness: undefined })).toBe(false)
  expect(caughtMutation(fault, healthy, { ...broken, witness: { initial: 0, steps: ["Dispatch"] } })).toBe(false)
  const cutoff = mutationGate(name, { ...budgets.quick, states: healthy.states })
  expect(cutoff.passed).toBe(false)
  expect(cutoff.broken.verdict).toBe("Bounded")
  expect(() => mutationGate("constructor", budgets.quick)).toThrow("Unknown mutation")
})

const machine: FiniteModel = {
  initial: [{ phase: "idle", bit: false }, { phase: "asked", bit: false }],
  actions: [
    { id: "ask", when: { phase: "idle" }, set: { phase: "asked" } },
    { id: "pause", when: { phase: "asked" }, set: { phase: "idle" } },
    { id: "answer", when: { phase: "asked" }, set: { phase: "answered" } },
    { id: "reset", when: { phase: "answered" }, set: { phase: "idle" } },
    { id: "wait", when: { phase: "asked" }, set: {} },
    { id: "mark", when: { phase: "asked" }, set: { bit: true } },
    { id: "fail", when: { phase: "asked" }, set: { phase: "stuck" } },
    { id: "end", when: { phase: "answered" }, set: { phase: "done" } },
  ],
  properties: [
    { id: "safe", kind: "safety", forbid: { phase: "asked" } },
    { id: "live", kind: "deadlock", terminal: [{ phase: "done" }] },
    { id: "reply", kind: "response", trigger: { phase: "asked" }, target: { phase: "answered" }, weakFair: ["answer"] },
    { id: "tick", kind: "response", trigger: { phase: "asked" }, target: { phase: "answered" }, weakFair: ["wait"] },
  ],
}

test("replay checks the selected initial state, exact IDs, enabled steps, endpoint and terminal exemption", () => {
  const valid = (property: string, steps: string[], initial = 1) => replay(machine, { initial, steps }, property).valid
  expect(valid("safe", [])).toBe(true)
  for (const index of [-1, 0, 0.5, 2]) expect(valid("safe", [], index)).toBe(false)
  expect(valid("safe", ["ask"], 0)).toBe(true)
  expect(valid("safe", ["ask"])).toBe(false)
  expect(valid("safe", ["answer"])).toBe(false)
  expect(valid("safe", ["Wait"])).toBe(false)
  expect(valid("Safe", [])).toBe(false)
  expect(replay(machine, { initial: 1, steps: ["wait"], loop: 0 }, "safe").valid).toBe(false)
  expect(valid("live", ["wait"])).toBe(false)
  expect(valid("live", ["answer", "end"])).toBe(false)
  expect(valid("live", ["fail"])).toBe(true)
  expect(valid("reply", ["wait"])).toBe(false)
  expect(valid("reply", ["answer", "end"])).toBe(false)
  expect(valid("reply", ["answer", "reset", "ask", "fail"])).toBe(true)
})

test("a lasso must close the whole state, keep a trigger unanswered and satisfy weak fairness on the cycle alone", () => {
  const valid = (steps: string[], loop: number, property = "reply") => replay(machine, { initial: 1, steps, loop }, property).valid
  for (const index of [-1, 0.5, 1, 2]) expect(valid(["wait"], index, "tick")).toBe(false)
  expect(valid(["mark", "wait"], 0, "tick")).toBe(false) // bit differs
  expect(valid(["mark", "wait"], 1, "tick")).toBe(true)
  expect(valid(["wait", "mark", "mark"], 2, "tick")).toBe(false) // prefix wait doesn't count
  expect(valid(["wait"], 0)).toBe(false) // answer continuously enabled
  expect(valid(["pause", "ask"], 0)).toBe(true) // answer intermittently enabled
  expect(valid(["answer", "reset", "ask"], 0)).toBe(false) // target on every lap
})

function board() {
  const members = catalog["exclusive-claim"].actions.map(({ id }) => ({ id, agent: "quick" }))
  return createBoard("team", "Review", members, [{ id: "shared", title: "Inspect" }])
}

test("the real Team board rejects the second accepted claim in both schedules", () => {
  const { expected, broken } = mutationGate("double-claim", budgets.quick)
  expect(expected).toBe("one-owner")
  const steps = broken.witness!.steps
  expect(steps).toEqual(["alice", "bob"])
  for (const [first, second] of [steps, [...steps].reverse()]) {
    const team = board()
    const claim = (id: string) => applyAction(team, { id, runID: "wave", attempt: 1 }, { action: "claim", task: "shared" })
    claim(first)
    expect(() => claim(second)).toThrow("Task unavailable")
    expect(team.tasks[0]).toMatchObject({ status: "working", owner: first })
  }
})

test.each(Object.keys(failures))("%s: replay against actual Team admission before and after the final host stop", async name => {
  const { expected, broken } = mutationGate(name, budgets.quick)
  expect(expected).toBe("stop-before-dispatch")
  expect(broken.witness).toEqual({ initial: 0, steps: failures[name] })
  const steps = broken.witness!.steps
  const directory = mkdtempSync(join(tmpdir(), "iolaus-model-team-")), databasePath = join(directory, "test.db")
  const store = new TeamStore(databasePath, directory), team = board(), target = { worktree: false }
  const active = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>(), failWait = Promise.withResolvers<void>()
  const stopping = Promise.withResolvers<boolean>(), confirm = Promise.withResolvers<void>(), recorded = Promise.withResolvers<void>()
  let started = 0
  // Only the host is controlled. Interruption, revocation, durable fences and
  // subsequent enrollment are the production controller and Team transactions.
  const runner = runnerFromPromise({
    async start({ runID, node, identity, attempt }) {
      return { nodeID: node.id, sessionID: `${runID}-${node.id}`, directory, identity, attempt }
    },
    async admit() {}, async verify() {},
    async steer(_, request) {
      if (steps.includes("SteerFailed")) throw new Error("no delivery receipt")
      return { messageID: request.messageID }
    },
    async wait(_, requests) {
      if (requests?.length) { await failWait.promise; throw new Error("lost quiescence proof") }
      if (++started === 2) active.resolve()
      await finish.promise
      return { payload: "done" }
    },
    async cancel(ref) { if (ref.nodeID === "alice") await confirm.promise },
  })
  const controller = createDagController({ directory, databasePath, defaultModel: () => "test/mock",
    onManagedStop: () => Effect.sync(recorded.resolve),
    runner: { ...runner, cancel(ref, confirmIdle) {
      if (ref.nodeID === "alice") stopping.resolve(confirmIdle === true)
      return runner.cancel(ref, confirmIdle)
    } },
  })
  const wave = (previous?: string) => Effect.runPromise(controller.create(teamWave(team, target, previous), "owner", undefined, undefined, enrollTeam(team, target, previous)))
  try {
    const { runID } = await wave()
    await active.promise
    const steer = () => Effect.runPromise(controller.steer(runID, "owner", "alice", "supplement", "change"))
    let shutdown: Promise<unknown> | undefined
    for (const step of steps) {
      switch (step) {
        case "Cancel": shutdown = Effect.runPromise(controller.cancel(runID, "owner")); break
        case "SteerFailed": shutdown = steer(); break
        case "SteerAdmitted": expect((await steer()).state).toBe("admitted"); break
        case "WaitFailed": failWait.resolve(); break
        case "Dispatch":
          expect(await stopping.promise).toBe(true)
          finish.resolve()
          await Effect.runPromise(controller.wait(runID, "owner"))
          expect(() => store.dispatch("owner", team.id)).toThrow("stop_pending")
          await expect(wave(runID)).rejects.toThrow("stop_pending")
          expect(store.latest("owner")?.runs).toHaveLength(1)
          break
        default: throw new Error(`Unmapped step ${step}`)
      }
    }
    confirm.resolve()
    await shutdown
    await recorded.promise
    expect(store.dispatch("owner", team.id).board.tasks[0].status).toBe("ready")
    const next = await wave(runID)
    await Effect.runPromise(controller.wait(next.runID, "owner"))
    expect(store.latest("owner")?.runs.map(run => run.runID)).toEqual([runID, next.runID])
  } finally {
    failWait.resolve(); finish.resolve(); confirm.resolve()
    Effect.runSync(controller.close)
    store.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
