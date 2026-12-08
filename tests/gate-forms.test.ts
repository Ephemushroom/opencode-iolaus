import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Queue, Schema, Scope, Stream } from "effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import { Form } from "@opencode/schema/form"
import { createDagController } from "../src/dag/controller"
import { buildGateForm, createGateFormBridge } from "../src/dag/gate-forms"
import { noticeFor } from "../src/dag/notices"
import { promiseController } from "../src/dag/promise"
import { runnerFromPromise } from "../src/dag/runner"
import type { DagDefinition, DagEvent, DagRunRecord } from "../src/dag/types"

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => { while (cleanup.length) await cleanup.pop()!() })
const runEffect = Effect.runPromise
const graph: DagDefinition = { name: "Ship the change", nodes: [
  { id: "accept", kind: "gate", title: "Accept changes", prompt: " Approve the verified change? ", dependsOn: [] },
  { id: "tail", agent: "quick", model: "test/model", prompt: "Continue", dependsOn: ["accept"] },
] }
const until = async (check: () => boolean | Promise<boolean>) => {
  for (let attempt = 0; attempt < 500; attempt++) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
  throw new Error("Gate form condition was not reached")
}
const eventFor = (run: DagRunRecord): DagEvent => ({ eventID: "event", sequence: 1, type: "node.waiting", runID: run.runID,
  nodeID: "accept", generation: run.generation, createdAt: 0 })

async function harness() {
  const directory = mkdtempSync(join(tmpdir(), "iolaus-gate-forms-"))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const records = new Map<Form.ID, Form.Detail>()
  const created: Form.Info[] = [], cancelled: Form.ID[] = [], traces: string[] = []
  const events = await runEffect(Queue.unbounded<unknown>())
  let bridge: ReturnType<typeof createGateFormBridge> | undefined
  let scope: Scope.Closeable | undefined
  const effect = createDagController({ directory, databasePath: join(directory, "iolaus.db"),
    runner: runnerFromPromise({
      async start(input) { return { nodeID: input.node.id, attempt: input.attempt, sessionID: "ses_tail" } },
      async wait() { return { payload: "Downstream completed" } }, async cancel() {},
    }), onEvent: (event, owner) => bridge?.onEvent(event, owner) })
  const controller = promiseController(effect)
  cleanup.push(() => runEffect(effect.close))
  const form: Context["session"]["form"] = {
    list: ({ sessionID }) => Effect.sync(() => [...records.values()].filter((entry) => entry.sessionID === sessionID && entry.state.status === "pending")),
    get: ({ sessionID, formID }) => Effect.suspend(() => {
      const entry = records.get(formID)
      return entry?.sessionID === sessionID ? Effect.succeed(entry) : Effect.fail("not found")
    }),
    create: (input) => Effect.sync(() => {
      const entry = Form.Info.make({ ...input, id: input.id ?? Form.ID.create() })
      if (records.has(entry.id)) throw new Error("duplicate form")
      records.set(entry.id, { ...entry, state: { status: "pending" } })
      created.push(entry)
      return entry
    }),
    reply: ({ sessionID, formID, answer }) => Effect.gen(function* () {
      const entry = records.get(formID)
      if (!entry || entry.sessionID !== sessionID || entry.state.status !== "pending") return yield* Effect.fail("not pending")
      records.set(formID, { ...entry, state: { status: "answered", answer } })
      yield* Queue.offer(events, { type: "form.replied", data: { id: formID, sessionID, answer } })
    }),
    cancel: ({ sessionID, formID, message }) => Effect.gen(function* () {
      const entry = records.get(formID)
      if (!entry || entry.sessionID !== sessionID || entry.state.status !== "pending") return yield* Effect.fail("not pending")
      records.set(formID, { ...entry, state: { status: "cancelled", message } })
      cancelled.push(formID)
      yield* Queue.offer(events, { type: "form.cancelled", data: { id: formID, sessionID } })
    }),
  }
  const host = { session: { form }, event: { subscribe: () => Stream.fromQueue(events) } } as unknown as Context
  const stop = async () => { if (scope) await runEffect(Scope.close(scope, Exit.void)); scope = undefined; bridge = undefined }
  cleanup.push(stop)
  const start = async (ready = Effect.void) => {
    await stop()
    scope = Scope.makeUnsafe()
    bridge = createGateFormBridge(host, effect, (event) => traces.push(event), ready)
    await runEffect(Scope.provide(scope)(bridge.start))
  }
  const create = async (definition = graph) => controller.create(definition, "owner")
  const pending = () => [...records.values()].filter((entry) => entry.state.status === "pending")
  const sync = async (run: DagRunRecord) => { await runEffect(bridge!.onEvent(eventFor(run), run.ownerSessionID)); await new Promise((resolve) => setTimeout(resolve, 10)) }
  return { host, effect, controller, records, created, cancelled, traces, events, form, start, stop, create, pending, sync }
}

test("waiting gates create deterministic schema-valid native forms, without duplicate concurrent creates", async () => {
  const host = await harness()
  await host.start()
  const run = await host.create()
  await until(() => host.created.length === 1)
  const form = host.created[0]!
  expect(Schema.is(Form.Info)(form)).toBe(true)
  expect(Schema.is(Form.ID)(form.id)).toBe(true)
  expect(form.id).toMatch(/^frm_iolaus_gate_[a-f0-9]{32}$/)
  expect(form).toEqual(buildGateForm(run, run.nodes[0]!))
  expect(form.metadata).toEqual({ iolaus_gate_form: true, iolaus_dag_run: run.runID, iolaus_dag_node: "accept", iolaus_dag_generation: 1, iolaus_dag_attempt: 1 })
  expect(form.fields).toEqual([
    { key: "decision", type: "string", required: true, title: "Decision", description: "Approve the verified change?", custom: false,
      options: [{ value: "approve", label: "Approve", description: "Approve this gate and continue the Flow" }, { value: "reject", label: "Reject", description: "Reject this gate and stop downstream nodes" }] },
    { key: "note", type: "string", required: false, title: "Note (optional)", description: "Optional approval or rejection reason passed to the Flow", placeholder: "Optional note...", maxLength: 4000 },
  ])
  await Promise.all(Array.from({ length: 10 }, () => host.sync(run)))
  expect(host.created).toHaveLength(1)
  const long = buildGateForm(run, { ...run.nodes[0]!, definition: { ...run.nodes[0]!.definition, prompt: "x".repeat(3000) } })
  expect(long.fields[0].description).toHaveLength(2000)
})

test.each(["approve", "reject"] as const)("native %s carries the note and settles downstream without owner tools", async (decision) => {
  const host = await harness()
  await host.start()
  const run = await host.create()
  await until(() => host.created.length === 1)
  const note = decision === "approve" ? "LGTM" : "Needs work"
  await runEffect(host.form.reply({ sessionID: "owner", formID: host.created[0]!.id, answer: { decision, note: ` ${note} ` } }))
  const settled = await host.controller.wait(run.runID, "owner")
  expect(settled.status).toBe(decision === "approve" ? "completed" : "failed")
  expect(settled.nodes[1]!.status).toBe(decision === "approve" ? "completed" : "blocked")
  const snapshot = await host.controller.snapshot(run.runID, "owner")
  expect(snapshot.events.find((event) => event.type === `node.${decision === "approve" ? "approved" : "rejected"}`)?.payload).toMatchObject({ note })
})

test("dismissing a form leaves its gate waiting, does not repop, and still permits external approval", async () => {
  const host = await harness()
  await host.start()
  const run = await host.create()
  await until(() => host.created.length === 1)
  await runEffect(host.form.cancel({ sessionID: "owner", formID: host.created[0]!.id }))
  await until(() => host.traces.includes("iolaus.dag.gate-form.cancelled"))
  await host.sync(run)
  expect(host.created).toHaveLength(1)
  await host.start()
  await host.sync(run)
  expect(host.created).toHaveLength(1)
  expect((await host.controller.node(run.runID, "owner", "accept")).status).toBe("waiting_approval")
  await host.controller.approve(run.runID, "owner", "accept")
  expect((await host.controller.wait(run.runID, "owner")).status).toBe("completed")
})

test.each(["approve", "reject", "cancel", "amend"] as const)("external %s cancels the old form", async (action) => {
  const host = await harness()
  await host.start()
  const run = await host.create()
  await until(() => host.created.length === 1)
  if (action === "cancel") await host.controller.cancel(run.runID, "owner")
  else if (action === "amend") await host.controller.amend(run.runID, "owner", { ...graph, name: "Amended" })
  else await host.controller[action](run.runID, "owner", "accept")
  await until(() => host.cancelled.includes(host.created[0]!.id))
  if (action === "amend") {
    await until(() => host.created.length === 2)
    expect(host.created[1]!.id).not.toBe(host.created[0]!.id)
    expect(host.created[1]!.metadata?.iolaus_dag_generation).toBe(2)
  }
})

test("retry cancels a pending old-generation form and creates a fresh attempt", async () => {
  const host = await harness()
  await host.start()
  const run = await host.create()
  await until(() => host.created.length === 1)
  await host.stop()
  await host.controller.cancel(run.runID, "owner")
  const retried = await host.controller.retry(run.runID, "owner", "accept")
  await host.start()
  await until(() => host.created.length === 2)
  expect(host.cancelled).toContain(host.created[0]!.id)
  expect(host.created[1]).toEqual(buildGateForm(retried, retried.nodes[0]!))
  expect(host.created[1]!.metadata?.iolaus_dag_attempt).toBe(2)
  await runEffect(Queue.offer(host.events, { type: "form.replied", data: { sessionID: "owner", id: host.created[0]!.id, answer: { decision: "approve" } } }))
  await until(() => host.traces.includes("iolaus.dag.gate-form.stale"))
  expect((await host.controller.node(run.runID, "owner", "accept")).status).toBe("waiting_approval")
})

test("reload rebinds existing forms, cancels stale owned forms, creates missing ones, and leaves foreign forms alone", async () => {
  const host = await harness()
  const first = await host.create(), second = await host.create()
  const original = buildGateForm(first, first.nodes[0]!)
  const stale = buildGateForm({ ...first, generation: 0 }, first.nodes[0]!)
  const foreign = buildGateForm({ ...first, runID: "another-project" }, first.nodes[0]!)
  const unrelated = { ...original, id: Form.ID.make("frm_user"), metadata: {} }
  for (const form of [original, stale, foreign, unrelated]) host.records.set(form.id, { ...form, state: { status: "pending" } })
  await host.start()
  await until(() => host.created.length === 1 && host.cancelled.includes(stale.id))
  expect(host.created[0]!.metadata?.iolaus_dag_run).toBe(second.runID)
  await host.start()
  await host.sync(first)
  expect(host.created).toHaveLength(1)
  expect(host.pending().map((form) => form.id)).toContain(foreign.id)
  expect(host.pending().map((form) => form.id)).toContain(unrelated.id)
  await runEffect(host.form.reply({ sessionID: "owner", formID: original.id, answer: { decision: "approve" } }))
  expect((await host.controller.wait(first.runID, "owner")).status).toBe("completed")
  expect(host.cancelled).toEqual([stale.id])
})

test("reply arriving before hydration resolves a verified form through get", async () => {
  const host = await harness()
  const run = await host.create()
  const form = buildGateForm(run, run.nodes[0]!)
  host.records.set(form.id, { ...form, state: { status: "pending" } })
  await host.start(Effect.never)
  await runEffect(host.form.reply({ sessionID: "owner", formID: form.id, answer: { decision: "approve", note: " " } }))
  expect((await host.controller.wait(run.runID, "owner")).nodes[0]!.result?.payload).toEqual({ decision: "approved" })
  expect(host.created).toHaveLength(0)
})

test("startup reconciles a reply settled while the bridge was unloaded", async () => {
  const host = await harness()
  const run = await host.create()
  const form = buildGateForm(run, run.nodes[0]!)
  host.records.set(form.id, { ...form, state: { status: "answered", answer: { decision: "reject", note: "Offline decision" } } })
  await host.start()
  expect((await host.controller.wait(run.runID, "owner")).nodes[0]!.error).toContain("Offline decision")
  expect(host.created).toHaveLength(0)
})

test("unrelated, foreign, wrong-session and invalid replies cannot decide a gate or stop later events", async () => {
  const host = await harness()
  await host.start()
  const run = await host.create()
  await until(() => host.created.length === 1)
  const original = host.created[0]!
  const foreign = buildGateForm({ ...run, runID: "foreign-project" }, run.nodes[0]!)
  const unrelated = { ...original, id: Form.ID.make("frm_unrelated"), metadata: {} }
  for (const form of [foreign, unrelated]) {
    host.records.set(form.id, { ...form, state: { status: "pending" } })
    await runEffect(host.form.reply({ sessionID: "owner", formID: form.id, answer: { decision: "approve" } }))
  }
  await runEffect(Queue.offer(host.events, { type: "form.replied", data: { id: original.id, sessionID: "not-owner", answer: { decision: "approve" } } }))
  await runEffect(Queue.offer(host.events, { type: "form.replied", data: { id: original.id, sessionID: "owner", answer: { decision: "invalid" } } }))
  await until(() => host.traces.includes("iolaus.dag.gate-form.stale"))
  expect((await host.controller.node(run.runID, "owner", "accept")).status).toBe("waiting_approval")
  await runEffect(host.form.reply({ sessionID: "owner", formID: original.id, answer: { decision: "approve" } }))
  expect((await host.controller.wait(run.runID, "owner")).status).toBe("completed")
  await runEffect(Queue.offer(host.events, { type: "form.replied", data: { id: original.id, sessionID: "owner", answer: { decision: "reject" } } }))
  await until(() => host.traces.filter((event) => event === "iolaus.dag.gate-form.stale").length === 2)
  expect((await host.controller.snapshot(run.runID, "owner")).events.filter((event) => event.type === "node.approved")).toHaveLength(1)
})

test("startup hydration waits for readiness and cancels terminal owned forms on an open run's owner", async () => {
  const host = await harness()
  const finished = await host.create(), open = await host.create()
  const stale = buildGateForm(finished, finished.nodes[0]!)
  host.records.set(stale.id, { ...stale, state: { status: "pending" } })
  await host.controller.cancel(finished.runID, "owner")
  const ready = Promise.withResolvers<void>()
  await host.start(Effect.promise(() => ready.promise))
  expect(host.created).toHaveLength(0)
  expect(host.cancelled).toHaveLength(0)
  ready.resolve()
  await until(() => host.created.length === 1 && host.cancelled.length === 1)
  expect(host.cancelled).toEqual([stale.id])
  expect(host.created[0]!.metadata?.iolaus_dag_run).toBe(open.runID)
})

test("minimal hosts without forms degrade cleanly", async () => {
  const host = await harness()
  const bridge = createGateFormBridge({ session: {} } as Context, host.effect)
  await runEffect(Effect.scoped(bridge.start))
  const run = await host.create()
  await runEffect(bridge.onEvent(eventFor(run), "owner"))
  expect(host.created).toHaveLength(0)
})

test("gate notices preserve the wake and ask for a summary rather than a duplicate prompt", async () => {
  const host = await harness()
  const run = await host.create()
  const notice = noticeFor(eventFor(run), run)!
  expect(notice.resume).toBe(true)
  expect(notice.text).toContain("waiting for the user's decision")
  expect(notice.text).toContain("native approval form")
  expect(notice.text).toContain("concise summary")
  expect(notice.text).toContain("Do not ask a duplicate question")
  expect(notice.text).toContain("explicit decision")
})
