import type { FiniteModel, Transition } from "./types"

// One last outstanding member, other members settled, ready work and a lead
// requesting another wave. The run can be terminal before the host is idle.
// An unconfirmed stop fences this scenario; eventual host success isn't assumed.
const cancellation: FiniteModel = {
  initial: [{ phase: "active", stopped: false, nextWave: false }],
  actions: [
    { id: "Cancel", when: { phase: "active" }, set: { phase: "pending" } },
    { id: "SteerFailed", when: { phase: "active" }, set: { phase: "pending" } },
    { id: "SteerAdmitted", when: { phase: "active" }, set: { phase: "steered" } },
    { id: "WaitFailed", when: { phase: "steered" }, set: { phase: "pending" } },
    { id: "StopUnconfirmed", when: { phase: "pending" }, set: { phase: "fenced" } },
    { id: "StopConfirmed", when: { phase: "pending" }, set: { phase: "ready", stopped: true } },
    { id: "Inspect", when: { phase: "ready" }, set: { phase: "ready" } },
    { id: "Dispatch", when: { phase: "ready" }, set: { phase: "started", nextWave: true } },
  ],
  properties: [
    { id: "stop-before-dispatch", kind: "safety", forbid: { nextWave: true, stopped: false } },
    { id: "safe-progress", kind: "reach", target: { nextWave: true, stopped: true } },
  ],
}

// The deep tier adds progress under weakly fair dispatch, not a guarantee
// that the lead will ever request more work in a real team.
const progress: FiniteModel = {
  ...cancellation,
  properties: [
    ...cancellation.properties,
    { id: "settled-or-fenced", kind: "deadlock", terminal: [{ nextWave: true }, { phase: "fenced" }] },
    { id: "eventual-dispatch", kind: "response", trigger: { phase: "ready" }, target: { nextWave: true }, weakFair: ["Dispatch"] },
  ],
}

// Record accepted claims, not just the last owner visible after an overwrite.
// The two calls race for one ready task; neither member releases it here.
const claim: FiniteModel = {
  initial: [{ alice: false, bob: false }],
  actions: [
    { id: "alice", when: { alice: false, bob: false }, set: { alice: true } },
    { id: "bob", when: { alice: false, bob: false }, set: { bob: true } },
  ],
  properties: [
    { id: "one-owner", kind: "safety", forbid: { alice: true, bob: true } },
    { id: "alice-can-claim", kind: "reach", target: { alice: true } },
    { id: "bob-can-claim", kind: "reach", target: { bob: true } },
  ],
}

export const catalog: Record<string, FiniteModel> = {
  "team-cancellation": cancellation,
  "team-progress": progress,
  "exclusive-claim": claim,
}

function change(model: FiniteModel, id: string, patch: Partial<Transition>): FiniteModel {
  return { ...model, actions: model.actions.map(a => a.id === id ? { ...a, ...patch } : a) }
}

function bypassStop(id: string) {
  return {
    model: "team-cancellation", expected: "stop-before-dispatch",
    broken: change(cancellation, id, { set: { phase: "ready" } }),
  }
}

export const mutants: Record<string, { model: string; expected: string; broken: FiniteModel }> = {
  "cancel-without-stop": bypassStop("Cancel"),
  "steer-without-stop": bypassStop("SteerFailed"),
  "wait-without-stop": bypassStop("WaitFailed"),
  "never-dispatch": {
    model: "team-cancellation", expected: "safe-progress",
    broken: change(cancellation, "StopConfirmed", { set: { stopped: true } }),
  },
  "dispatch-starvation": {
    model: "team-progress", expected: "eventual-dispatch",
    broken: {
      ...progress,
      actions: [
        ...progress.actions,
        { id: "Defer", when: { phase: "ready" }, set: { phase: "deferred" } },
        { id: "Resume", when: { phase: "deferred" }, set: { phase: "ready" } },
      ],
    },
  },
  "double-claim": {
    model: "exclusive-claim", expected: "one-owner",
    broken: change(claim, "bob", { when: { bob: false } }),
  },
}
