import assert from "node:assert/strict"
import type { Context } from "@opencode/plugin/tui/context"
import { createRoot, createSignal } from "solid-js"
import { collectFormOutcome, useDialogActions } from "../../src/tui/dialog-actions"
import type { DagTarget } from "../../src/tui/data"
import type { DagViewNode, DagViewRun } from "../../src/tui/view"

const baseNode: DagViewNode = { id: "worker", kind: "agent", agent: "quick", model: "test/model", status: "waiting_input", dependsOn: [], attempt: 1, sessionID: "child", question: { id: "question-1", text: "Which color?", phase: "awaiting_answer", createdAt: 1 } }
const baseRun: DagViewRun = { runID: "run-1", name: "Actions", generation: 3, status: "paused", nodes: [baseNode], createdAt: 1, updatedAt: 2 }
type Options = Parameters<typeof useDialogActions>[0]

function harness(node = baseNode, overrides: Partial<Context["ui"]["dialog"]> = {}) {
  const [current, setCurrent] = createSignal<DagViewNode>(node)
  const [run, setRun] = createSignal<DagViewRun>({ ...baseRun, nodes: [node] })
  const [target, setTarget] = createSignal<DagTarget>({ sessionID: "owner", directory: "/original" })
  const calls: unknown[] = [], restores: unknown[] = [], toasts: unknown[] = []
  let refreshes = 0, dispose = () => {}, route = "owner"
  const prompt = Promise.withResolvers<string | undefined>()
  const rpcResult = Promise.withResolvers<Awaited<ReturnType<Options["rpc"]["action"]>>>()
  const context = {
    ui: {
      dialog: { prompt: () => prompt.promise, select: () => prompt.promise, confirm: () => Promise.resolve(false), show: (render: () => unknown) => render(), ...overrides },
      router: { current: () => ({ type: "session", sessionID: route }) },
      toast: { show: (toast: unknown) => toasts.push(toast) },
    },
  } as unknown as Context
  const rpc = { action: (...args: unknown[]) => { calls.push(args); return rpcResult.promise } } as Options["rpc"]
  const actions = createRoot((cleanup) => {
    dispose = cleanup
    return useDialogActions({ context, sessionID: "owner", runID: baseRun.runID, run, current, target, rpc,
      detailOpen: () => true, refresh: async () => { refreshes++ },
      renderDialog: (...args) => { restores.push(args); return null },
    })
  })
  return { actions, calls, restores, toasts, prompt, rpcResult, context, dispose, setCurrent, setRun, setTarget,
    changeRoute: () => { route = "other" }, refreshes: () => refreshes }
}

const reply = harness()
const replying = reply.actions.replyToQuestion()
reply.setCurrent({ ...baseNode, id: "new-node", question: { ...baseNode.question!, id: "new-question" } })
reply.setRun({ ...baseRun, runID: "new-run", generation: 7 })
reply.setTarget({ sessionID: "other-owner", directory: "/new" })
reply.dispose()
reply.prompt.resolve("  green  ")
await Promise.resolve()
assert.deepEqual(reply.calls, [[{ sessionID: "owner", action: "reply", runID: "run-1", generation: 3, nodeID: "worker", questionID: "question-1", answer: "green" }, { location: { directory: "/original" } }]])
reply.rpcResult.resolve({ runs: [], total: 0 })
await replying
assert.deepEqual(reply.restores, [["run-1", "worker", true]])
assert.equal(reply.refreshes(), 0)

for (const answer of [undefined, "   "]) {
  const cancelled = harness()
  const pending = cancelled.actions.replyToQuestion()
  cancelled.dispose()
  cancelled.prompt.resolve(answer)
  await pending
  assert.equal(cancelled.calls.length, 0)
  assert.deepEqual(cancelled.restores, [["run-1", "worker", true]])
}
const routedAway = harness()
const leaving = routedAway.actions.replyToQuestion()
routedAway.changeRoute()
routedAway.dispose()
routedAway.prompt.resolve("green")
await leaving
assert.equal(routedAway.calls.length, 0)
assert.equal(routedAway.restores.length, 0)

const gate = harness({ ...baseNode, kind: "gate", question: undefined, status: "waiting_approval" })
assert.equal(gate.actions.waiting(), true)
assert.equal(gate.actions.hasSession(), false)
const approving = gate.actions.decide("approve")
assert.equal(gate.actions.busy(), "approve")
assert.equal(gate.actions.waiting(), false)
assert.equal(gate.actions.cancellable(), false)
await gate.actions.decide("reject")
assert.equal(gate.calls.length, 1)
gate.rpcResult.resolve({ runs: [], total: 0 })
await approving
assert.equal(gate.actions.busy(), undefined)
assert.equal(gate.refreshes(), 1)
gate.dispose()

const observed = harness({ ...baseNode, status: "failed", question: undefined })
assert.equal(observed.actions.retryable(), true)
observed.setRun({ ...baseRun, observed: true })
assert.equal(observed.actions.retryable(), false)
await observed.actions.decide("retry")
assert.equal(observed.calls.length, 0)
observed.dispose()

const managed = harness({ ...baseNode, status: "failed", question: undefined })
assert.equal(managed.actions.retryable(), true)
managed.setRun({ ...baseRun, managed: true })
assert.equal(managed.actions.retryable(), false)
await managed.actions.decide("retry")
assert.equal(managed.calls.length, 0)
managed.dispose()

const permission = harness({ ...baseNode, question: undefined, hostPrompts: [{ kind: "permission", id: "perm-1", sessionID: "child", directory: "/child", action: "shell", resources: ["ls"] }] })
assert.equal(permission.actions.hasPendingPrompt(), true)
const handling = permission.actions.handleHostPrompt()
permission.dispose()
permission.setTarget({ sessionID: "other", directory: "/other" })
permission.prompt.resolve("once")
await Promise.resolve()
assert.deepEqual(permission.calls, [[{ sessionID: "owner", action: "permissionReply", runID: "run-1", generation: 3, nodeID: "worker", promptSessionID: "child", requestID: "perm-1", decision: "once" }, { location: { directory: "/original" } }]])
permission.rpcResult.resolve({ runs: [], total: 0 })
await handling
assert.deepEqual(permission.restores, [["run-1", "worker", true]])

const cancel = harness(baseNode, { confirm: async () => { cancel.dispose(); return false } })
await cancel.actions.decide("cancel")
assert.equal(cancel.calls.length, 0)
assert.deepEqual(cancel.restores, [["run-1", "worker", true]])

const answers = ["", "wrong", "3", "Alice"]
const formToasts: unknown[] = []
const formContext = { ui: { dialog: { prompt: async () => answers.shift(), select: async () => "submit" }, toast: { show: (value: unknown) => formToasts.push(value) } } } as unknown as Pick<Context, "ui">
const outcome = await collectFormOutcome(formContext, { id: "form", sessionID: "child", title: "Inputs", fields: [
  { key: "optional", type: "number" }, { key: "count", type: "integer", required: true }, { key: "name", type: "string", required: true },
] })
assert.deepEqual(outcome, { action: "submit", answer: { count: 3, name: "Alice" } })
assert.equal(formToasts.length, 1)
console.log("DIALOG_ACTIONS_PASS: captured targets, nested restoration, cancellation, route guard, busy guard, observed/managed retry, permission, numeric validation")
