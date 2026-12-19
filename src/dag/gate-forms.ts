import { Effect, Stream, type Scope } from "effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import { Form } from "@opencode/schema/form"
import { createKeyedLock } from "../shared/keyed-lock"
import type { DagController } from "./controller"
import { terminal } from "./execution-state"
import { fingerprint } from "./fingerprint"
import type { DagEvent, DagNodeRecord, DagRunRecord } from "./types"

type Host = Pick<Context, "event" | "session">
type Binding = { ownerSessionID: string; runID: string; nodeID: string; generation: number; attempt: number }
const formID = (binding: Binding) => Form.ID.make(`frm_iolaus_gate_${fingerprint(["iolaus-gate-form", binding.runID, binding.nodeID, binding.generation, binding.attempt]).slice(0, 32)}`)
const bindingFor = (run: DagRunRecord, node: DagNodeRecord): Binding => ({ ownerSessionID: run.ownerSessionID, runID: run.runID,
  nodeID: node.definition.id, generation: run.generation, attempt: node.attempt })

/** Only expose presence to the GUI, never the form's fields or a user's reply. */
export function pendingGateNodes(run: DagRunRecord, forms: readonly Form.Info[]): Set<string> {
  const pending = new Set<string>()
  for (const form of forms) {
    const binding = readBinding(form)
    if (binding && binding.ownerSessionID === run.ownerSessionID && binding.runID === run.runID && waiting(run, binding)) {
      pending.add(binding.nodeID)
    }
  }
  return pending
}

export function buildGateForm(run: DagRunRecord, node: DagNodeRecord): Form.Info {
  return {
    id: formID(bindingFor(run, node)), sessionID: run.ownerSessionID,
    title: `Flow gate · ${(node.definition.title ?? node.definition.id).slice(0, 72)} (${run.name.slice(0, 60)})`,
    metadata: { iolaus_gate_form: true, iolaus_dag_run: run.runID, iolaus_dag_node: node.definition.id,
      iolaus_dag_generation: run.generation, iolaus_dag_attempt: node.attempt },
    fields: [
      { key: "decision", type: "string", required: true, title: "Decision", description: node.definition.prompt.trim().slice(0, 2000),
        options: [{ value: "approve", label: "Approve", description: "Approve this gate and continue the Flow" },
          { value: "reject", label: "Reject", description: "Reject this gate and stop downstream nodes" }], custom: false },
      { key: "note", type: "string", required: false, title: "Note (optional)", description: "Optional approval or rejection reason passed to the Flow",
        placeholder: "Optional note...", maxLength: 4000 },
    ],
  }
}

function readBinding(form: Form.Info): Binding | undefined {
  const metadata = form.metadata
  if (metadata?.iolaus_gate_form !== true || typeof metadata.iolaus_dag_run !== "string" || typeof metadata.iolaus_dag_node !== "string"
    || typeof metadata.iolaus_dag_generation !== "number" || typeof metadata.iolaus_dag_attempt !== "number") return
  const binding = { ownerSessionID: form.sessionID, runID: metadata.iolaus_dag_run, nodeID: metadata.iolaus_dag_node,
    generation: metadata.iolaus_dag_generation, attempt: metadata.iolaus_dag_attempt }
  return form.id === formID(binding) ? binding : undefined
}

const waiting = (run: DagRunRecord | undefined, binding: Binding) => run && !terminal(run.status) && !run.definition.observed
  && run.generation === binding.generation && run.nodes.some((node) => node.definition.kind === "gate"
    && node.definition.id === binding.nodeID && node.attempt === binding.attempt && node.status === "waiting_approval")

export function createGateFormBridge(ctx: Host, controller: DagController, trace?: (event: string, data: Record<string, unknown>) => void,
  ready: Effect.Effect<void> = Effect.void) {
  const forms = ctx.session.form
  const locks = createKeyedLock()
  const bindings = new Map<Form.ID, Binding>()
  const dismissed = new Map<Form.ID, Binding>()
  let scope: Scope.Scope | undefined
  let closed = false
  const safe = <Error>(task: Effect.Effect<void, Error>) => task.pipe(Effect.catchCause((cause) => Effect.sync(() => {
    trace?.("iolaus.dag.gate-form.failed", { cause: String(cause).slice(0, 300) })
  })))
  const lookup = (binding: Binding) => controller.viewRun(binding.runID, binding.ownerSessionID)
  const cancel = (id: Form.ID, binding: Binding) => Effect.gen(function* () {
    yield* forms.cancel({ sessionID: binding.ownerSessionID, formID: id, message: "Gate resolved" }).pipe(Effect.ignore)
    bindings.delete(id)
  })
  const decide = (id: Form.ID, binding: Binding, answer: Form.Answer) => Effect.gen(function* () {
    const run = yield* lookup(binding)
    const decision = answer.decision
    if (!waiting(run, binding) || (decision !== "approve" && decision !== "reject")) {
      trace?.("iolaus.dag.gate-form.stale", { formID: id, runID: binding.runID })
      bindings.delete(id)
      return
    }
    const note = typeof answer.note === "string" && answer.note.trim() ? answer.note.trim() : undefined
    yield* controller[decision](binding.runID, binding.ownerSessionID, binding.nodeID, note, binding.generation, binding.attempt).pipe(
      Effect.catch((error) => Effect.sync(() => trace?.("iolaus.dag.gate-form.stale", { formID: id, runID: binding.runID, error: error.message }))))
    bindings.delete(id)
  })
  const syncOwner = (ownerSessionID: string) => locks.withLock(ownerSessionID, Effect.gen(function* () {
    if (!forms || closed) return
    const pending = yield* forms.list({ sessionID: ownerSessionID })
    for (const form of pending) {
      const binding = readBinding(form)
      if (!binding || binding.ownerSessionID !== ownerSessionID) continue
      const run = yield* lookup(binding)
      if (!run) continue
      if (waiting(run, binding)) bindings.set(form.id, binding)
      else yield* cancel(form.id, binding)
    }
    for (const [id, binding] of bindings) {
      if (binding.ownerSessionID === ownerSessionID && !waiting(yield* lookup(binding), binding)) yield* cancel(id, binding)
    }
    for (const [id, binding] of dismissed) {
      if (binding.ownerSessionID === ownerSessionID && !waiting(yield* lookup(binding), binding)) dismissed.delete(id)
    }
    const runs = yield* controller.list(ownerSessionID, { open: true })
    for (const run of runs) for (const node of run.nodes) {
      const binding = bindingFor(run, node), id = formID(binding)
      if (!waiting(run, binding) || dismissed.has(id) || pending.some((form) => form.id === id)) continue
      const detail = yield* forms.get({ sessionID: ownerSessionID, formID: id }).pipe(Effect.orElseSucceed(() => undefined))
      if (detail) {
        if (!readBinding(detail)) continue
        if (detail.state.status === "answered") yield* decide(id, binding, detail.state.answer)
        else if (detail.state.status === "cancelled") dismissed.set(id, binding)
        else bindings.set(id, binding)
        continue
      }
      if (!waiting(yield* lookup(binding), binding)) continue
      const form = yield* forms.create(buildGateForm(run, node))
      bindings.set(form.id, binding)
      if (!waiting(yield* lookup(binding), binding)) yield* cancel(form.id, binding)
    }
  }))
  const onEvent = (_event: DagEvent, sessionID: string): Effect.Effect<void> => Effect.suspend(() =>
    !forms || !scope || closed ? Effect.void : Effect.forkIn(safe(syncOwner(sessionID)), scope).pipe(Effect.asVoid))
  const start = Effect.gen(function* () {
    if (!forms) return
    scope = yield* Effect.scope
    yield* Effect.addFinalizer(() => Effect.sync(() => { closed = true; bindings.clear(); dismissed.clear() }))
    const stream = ctx.event.subscribe({ types: ["form.replied", "form.cancelled"] })
    yield* Effect.forkScoped(Stream.runForEach(stream, (event) => safe(locks.withLock(event.data.sessionID, Effect.gen(function* () {
      if (closed) return
      const id = event.data.id, sessionID = event.data.sessionID
      const known = bindings.get(id)
      const detail = known ? undefined : yield* forms.get({ sessionID, formID: id }).pipe(Effect.orElseSucceed(() => undefined))
      const binding = known ?? (detail && readBinding(detail))
      if (!binding || binding.ownerSessionID !== sessionID || !(yield* lookup(binding))) return
      if (event.type === "form.replied") yield* decide(id, binding, event.data.answer)
      else {
        bindings.delete(id)
        if (waiting(yield* lookup(binding), binding)) dismissed.set(id, binding)
        trace?.("iolaus.dag.gate-form.cancelled", { formID: id, runID: binding.runID })
      }
    })))), { startImmediately: true })
    yield* Effect.forkScoped(safe(Effect.gen(function* () {
      yield* ready
      const runs = yield* controller.list(undefined, { open: true })
      for (const owner of new Set(runs.map((run) => run.ownerSessionID))) yield* safe(syncOwner(owner))
    })))
  })
  return { start, onEvent }
}
