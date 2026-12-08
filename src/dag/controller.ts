import { randomUUID } from "node:crypto"
import { basename, dirname, join } from "node:path"
import { Cause, Deferred, Effect, Exit, Fiber, Scope } from "effect"
import { evaluateCondition } from "./condition"
import { DagRunnerError, DagValidationError, errorMessage } from "./errors"
import { dependencyState, isGate, validateDefinition } from "./graph"
import { continuationJudge, growLoop, isLoopJudgeID, loopExhausted, loopState, MAX_LOOP_ROUNDS, shrinkLoop } from "./loop"
import { fingerprint, graphFingerprint, nodeFingerprint } from "./fingerprint"
import { initialMessageID, turnIdentity, type DagRunner } from "./runner"
import { DagStore, DagWriteConflict, resolveDagDatabasePath, type ListRunsOptions, type QuestionMutation } from "./store"
import { createKeyedLock } from "../shared/keyed-lock"
import { nodeWorktree } from "./worktree"
import { canonicalProject } from "../shared/paths"
import { PLANS_DIR } from "../config/home"
import { resolveDirectories, type DagReference } from "./directory"
import type { DagNotifier } from "./notices"
import { normalizedModel, type NodeRecovery } from "./rescue"
import { buildClaimReceiptNudge, detectPassedClaims, evaluateReceipts, type ReceiptStore } from "./receipts"
import type { ClaimReceiptMode } from "../config/options"
import { gitSnapshot } from "./git-snapshot"
import type { DagAsk, DagChildIdentity, DagDefinition, DagEvent, DagExecutionRef, DagNodeDefinition, DagNodeRecord, DagObservedStart, DagObservedUpdate, DagQuestion, DagReply, DagResolvedInput, DagResultEnvelope, DagRunRecord, DagSnapshot, DagSteerRequest, DagTurnIdentity, JsonValue } from "./types"

export { DagValidationError }

export type DagLineage = DagRunRecord & { readonly atlasPlanDirectory?: string }

/**
 * Every operation is an Effect. Failures are typed (`DagValidationError`); node
 * execution failures never escape, they become node retry/failure state.
 */
export interface DagController {
  readonly lineage: (runID: string, nodeID: string, sessionID: string) => Effect.Effect<DagLineage | undefined>
  readonly activeChild: (identity: DagChildIdentity) => Effect.Effect<{ run: DagRunRecord; node: DagNodeRecord; owned: boolean; directoryDrift?: string } | undefined>
  readonly recordTurnDelivery: (identity: DagChildIdentity, messageID: string, deliveredAt: number) => Effect.Effect<void>
  readonly turnDeliveredAt: (turn: DagTurnIdentity) => number | undefined
  readonly ask: (input: DagAsk) => Effect.Effect<DagQuestion, DagValidationError>
  readonly guardChildTool: (identity: DagChildIdentity, messageID: string, tool: string, callID: string) => Effect.Effect<void, DagValidationError>
  readonly reply: (runID: string, ownerSessionID: string, nodeID: string, answer: string, answeredBy: "owner" | "user", questionID?: string, generation?: number) => Effect.Effect<DagReply, DagValidationError>
  readonly create: (definition: DagDefinition, ownerSessionID: string, authorizedPlan?: string) => Effect.Effect<DagRunRecord, DagValidationError>
  /** Newest first. `open` leaves out finished runs; `limit` bounds how much history is read. */
  readonly list: (ownerSessionID?: string, options?: ListRunsOptions & { readonly includeQuestions?: boolean }) => Effect.Effect<readonly DagRunRecord[]>
  readonly countRuns: (ownerSessionID: string) => Effect.Effect<number>
  /**
   * Whether this session owns a scheduled run that is running under a live controller of this process, in this
   * project or another: a session moved to another worktree still owns the flow it started. Only the fact, no content.
   */
  readonly ownerRunning: (ownerSessionID: string) => Effect.Effect<boolean>
  readonly viewRun: (runID: string, ownerSessionID: string) => Effect.Effect<DagRunRecord | undefined>
  readonly snapshot: (runID: string, ownerSessionID: string) => Effect.Effect<DagSnapshot, DagValidationError>
  readonly node: (runID: string, ownerSessionID: string, nodeID: string) => Effect.Effect<DagNodeRecord, DagValidationError>
  readonly wait: (runID: string, ownerSessionID: string) => Effect.Effect<DagRunRecord, DagValidationError>
  readonly cancel: (runID: string, ownerSessionID: string, expectedGeneration?: number) => Effect.Effect<DagRunRecord, DagValidationError>
  readonly retry: (runID: string, ownerSessionID: string, nodeID?: string, expectedGeneration?: number) => Effect.Effect<DagRunRecord, DagValidationError>
  readonly resume: (runID: string, ownerSessionID: string) => Effect.Effect<DagRunRecord, DagValidationError>
  readonly approve: (runID: string, ownerSessionID: string, nodeID: string, note?: string, expectedGeneration?: number) => Effect.Effect<DagRunRecord, DagValidationError>
  readonly reject: (runID: string, ownerSessionID: string, nodeID: string, note?: string, expectedGeneration?: number) => Effect.Effect<DagRunRecord, DagValidationError>
  readonly amend: (runID: string, ownerSessionID: string, definition: DagDefinition) => Effect.Effect<DagRunRecord, DagValidationError>
  readonly steer: (runID: string, ownerSessionID: string, nodeID: string, text: string, requestID: string) => Effect.Effect<DagSteerRequest, DagValidationError>
  /** Appends a native subagent call to its exact inherited run or owner-scoped batch. */
  readonly observe: (input: DagObservedStart) => Effect.Effect<{ readonly runID: string; readonly nodeID: string }>
  /** Moves an observed node to running again (a follow-up), or settles it. */
  readonly observed: (runID: string, nodeID: string, update: DagObservedUpdate) => Effect.Effect<void>
  /** The observed node a child session belongs to, read from the store so it survives a reload. */
  readonly observedChild: (sessionID: string) => Effect.Effect<{ readonly runID: string; readonly nodeID: string; readonly owner: string } | undefined>
  readonly close: Effect.Effect<void>
}

export interface DagControllerOptions {
  readonly directory: string
  readonly databasePath?: string
  readonly runner: DagRunner
  readonly receiptStore?: Pick<ReceiptStore, "latestID" | "listAfter">
  readonly claimReceipt?: { readonly mode: ClaimReceiptMode; readonly maxNudges: number }
  /** A new host plugin scope must recover against its own services, even before the old scope is finalized. */
  readonly replaceExisting?: boolean
  /** Global opt-in: after a node's fallbacks and attempts are spent on model failures, continue it once on the owner's model. */
  readonly rescue?: { readonly ownerModel: boolean }
  /** Restart recovery starts after this, so the nodes it settles and launches see every hook, tool and RPC the plugin registers. */
  readonly recoveryReady?: Effect.Effect<void>
  /** Returns the configured "provider/model[#variant]" for an agent ID, or undefined. */
  readonly defaultModel?: (agent: string) => string | undefined
  /** Configured runtime fallbacks ("provider/model[#variant]") for an agent ID, tried in order when a node's model fails. */
  readonly fallbackModels?: (agent: string) => readonly string[]
  /** Override directory admission; defaults to this repository, local references and their worktrees. */
  readonly directoryAllowed?: (directory: string) => boolean
  readonly resolveReferences?: () => Effect.Effect<readonly DagReference[], DagValidationError>
  readonly admit?: (ownerSessionID: string, definition: DagDefinition, authorizedPlan?: string) => Effect.Effect<void, DagValidationError>
  readonly admitSteer?: (ownerSessionID: string, node: DagNodeRecord) => Effect.Effect<void, DagValidationError>
  readonly admitReply?: (run: DagRunRecord, node: DagNodeRecord) => Effect.Effect<void, DagValidationError>
  /** Whether a session's role permits an owner-model rescue (planning and plan-execution sessions do not). */
  readonly rescueRoleAllowed?: (sessionID: string) => Effect.Effect<boolean, DagValidationError>
  readonly notifier?: DagNotifier
  readonly maxParallel?: number
  readonly now?: () => number
  readonly trace?: (event: string, data?: Record<string, unknown>) => void
  readonly onEvent?: (event: DagEvent, ownerSessionID: string) => void | Promise<void> | Effect.Effect<void, unknown>
}

type SharedController = { readonly controller: DagController; refs: number }
const registryKey = Symbol.for("iolaus.dag.controllers.v1")
const processRegistry: typeof globalThis & { [registryKey]?: Map<string, SharedController> } = globalThis
const sharedControllers = processRegistry[registryKey] ??= new Map()

function terminal(status: DagRunRecord["status"]): status is "completed" | "failed" | "cancelled" {
  return status === "completed" || status === "failed" || status === "cancelled"
}

function activeQuestion(question: DagQuestion): boolean {
  return question.phase === "open" || question.phase === "reserved"
}

function matchesQuestion(node: DagNodeRecord, question: DagQuestion): boolean {
  return node.definition.id === question.nodeID && node.fingerprint === question.fingerprint && node.attempt === question.attempt
    && node.runtime?.identity.token === question.token && node.execution?.sessionID === question.sessionID
}

function sameExecution(node: DagNodeRecord, expected: DagNodeRecord): boolean {
  return node.fingerprint === expected.fingerprint && node.attempt === expected.attempt && node.execution?.sessionID === expected.execution?.sessionID
    && node.runtime?.identity.token === expected.runtime?.identity.token && node.runtime?.turnMessageID === expected.runtime?.turnMessageID
    && node.runtime?.inputRevision === expected.runtime?.inputRevision
}

function activeExecution(run: DagRunRecord | undefined, expected: DagNodeRecord): DagNodeRecord | undefined {
  const node = run?.nodes.find((candidate) => candidate.definition.id === expected.definition.id)
  return run && !terminal(run.status) && node && (node.status === "starting" || node.status === "running") && sameExecution(node, expected) ? node : undefined
}

function retryConflict<A>(compute: () => A): A {
  for (;;) {
    try { return compute() } catch (error) { if (!(error instanceof DagWriteConflict)) throw error }
  }
}

function jsonText(value: unknown): string {
  return JSON.stringify(value)
}

export function resolveInputs(node: DagNodeRecord, run: DagRunRecord): DagResolvedInput[] {
  const bindings = (node.definition.inputs ?? []).flatMap((binding) =>
    binding.node === "*" ? node.definition.dependsOn.map((id) => ({ node: id, ...(binding.field === undefined ? {} : { field: binding.field }) })) : [binding])
  return bindings.map((binding) => {
    const source = run.nodes.find((candidate) => candidate.definition.id === binding.node)
    const result = source?.result
    if (source?.status === "skipped") {
      return { node: binding.node, field: binding.field ?? "payload", value: null, provenance: { agent: source.definition.agent ?? "", model: source.definition.model ?? "", attempt: source.attempt, status: "skipped", sessionID: null } }
    }
    const payload = result?.payload ?? null
    const value = binding.field !== undefined && payload !== null && typeof payload === "object" && !Array.isArray(payload)
      ? payload[binding.field] ?? null : payload
    return {
      node: binding.node,
      field: binding.field ?? "payload",
      value,
      provenance: result ? { agent: result.provenance.agent, model: result.provenance.model, attempt: result.attempt, status: result.status, sessionID: result.provenance.execution?.sessionID ?? null, ...(result.inputRevision ? { inputRevision: result.inputRevision } : {}) } : null,
    }
  })
}

export function conditionSource(run: DagRunRecord): Map<string, JsonValue | null> {
  return new Map(run.nodes.map((node) => [node.definition.id, node.status === "skipped" ? null : node.result?.payload ?? null]))
}

/** The `<iolaus-dag-inputs>` block a node receives with its prompt; undefined when it binds no inputs. */
export function buildInputs(node: DagNodeRecord, run: DagRunRecord): string | undefined {
  const inputs = resolveInputs(node, run)
  return inputs.length === 0 ? undefined : `<iolaus-dag-inputs>${jsonText(inputs)}</iolaus-dag-inputs>`
}

function reuseSource(run: DagRunRecord, node: DagNodeRecord): DagExecutionRef | undefined {
  const records = new Map(run.nodes.map((entry) => [entry.definition.id, entry]))
  const source = records.get(node.definition.sessionFrom!)
  if (!source || (source.status !== "completed" && source.status !== "reused")) return undefined
  const ref = source.execution ?? source.result?.provenance.execution
  if (!ref || ref.sessionID.startsWith("judge:")) return undefined
  const ancestors = new Set<string>()
  const visit = (id: string) => {
    if (ancestors.has(id)) return
    ancestors.add(id)
    for (const parent of records.get(id)?.definition.dependsOn ?? []) visit(parent)
  }
  for (const parent of node.definition.dependsOn) visit(parent)
  let latest = ref
  for (const candidate of run.nodes) {
    const execution = candidate.execution ?? candidate.result?.provenance.execution
    if (!execution || execution.sessionID !== ref.sessionID || execution.identity?.token === latest.identity?.token) continue
    if (!ancestors.has(candidate.definition.id) || (candidate.status !== "completed" && candidate.status !== "reused")) return undefined
    const downstream = (id: string): boolean => id === latest.nodeID || (records.get(id)?.definition.dependsOn ?? []).some(downstream)
    if (downstream(candidate.definition.id)) latest = execution
  }
  return latest
}

/**
 * Fills each agent node's model from its lane. Routing is fail-closed: a lane that
 * resolves to no model is reported as `model_unavailable` at create/amend time,
 * rather than being discovered when the child session fails to start.
 */
export function applyDefaultModels(definition: DagDefinition, defaultModel: DagControllerOptions["defaultModel"], fallbackModels?: DagControllerOptions["fallbackModels"]): DagDefinition {
  const missing: string[] = []
  const nodes = definition.nodes.map((node) => {
    if (isGate(node) || node.model !== undefined || node.agent === undefined) return node
    const model = defaultModel?.(node.agent)
    if (model === undefined) { missing.push(`${node.id} (${node.agent})`); return node }
    const fallbacks = node.fallbackModels ?? fallbackModels?.(node.agent) ?? []
    return { ...node, model, ...(fallbacks.length ? { fallbackModels: fallbacks } : {}) }
  })
  if (missing.length) throw new DagValidationError(`model_unavailable: no configured model for ${missing.join(", ")}; set model on the node or configure the lane in IOLAUS_HOME/iolaus.json`)
  return { ...definition, nodes }
}

/** The text a child reported: a string payload or its `text` field. */
export function replyText(payload: JsonValue): string | undefined {
  if (typeof payload === "string") return payload
  return payload !== null && typeof payload === "object" && !Array.isArray(payload) && typeof payload.text === "string" ? payload.text : undefined
}

/** A deep-low child that cannot settle its central decision from evidence ends its reply with this line. */
export const ESCALATE_LINE = /^ESCALATE:\s*deep-high\s*$/m

/** Runs synchronous validation code as a typed Effect failure. */
function validated<A>(compute: () => A): Effect.Effect<A, DagValidationError> {
  return Effect.try({ try: compute, catch: (error) => error instanceof DagValidationError ? error : new DagValidationError(error instanceof Error ? error.message : String(error)) })
}

export function createDagController(options: DagControllerOptions): DagController {
  const path = options.databasePath ?? resolveDagDatabasePath(options.directory)
  const databasePath = canonicalProject(join(canonicalProject(dirname(path)), basename(path)))
  const project = canonicalProject(options.directory)
  const key = JSON.stringify([databasePath, project])
  const existing = sharedControllers.get(key)
  if (existing) {
    if (!options.replaceExisting) {
      existing.refs += 1
      return { ...existing.controller, close: Effect.sync(() => releaseSharedController(key, existing)) }
    }
    Effect.runSync(existing.controller.close)
  }
  const store = new DagStore(databasePath, project)
  const runner = options.runner
  const now = options.now ?? Date.now
  const maxParallel = options.maxParallel ?? 5
  const locks = createKeyedLock()
  const waiters = new Map<string, Set<Deferred.Deferred<DagRunRecord>>>()
  // Every launch fiber lives in this scope; closing the controller interrupts them.
  const scope = Scope.makeUnsafe()
  let closed = false

  const trace = (event: string, data: Record<string, unknown> = {}) => options.trace?.(event, data)
  const prepareStored = (input: DagDefinition, validation?: { readonly maxLoopRounds?: number }): DagDefinition => {
    const definition = applyDefaultModels(input, options.defaultModel, options.fallbackModels)
    validateDefinition(definition, validation)
    return definition
  }
  const prepare = (input: DagDefinition, validation?: { readonly maxLoopRounds?: number }) => Effect.gen(function* () {
    const definition = yield* validated(() => prepareStored(input, validation))
    const routed = [definition, ...definition.nodes].some((target) => target.directory !== undefined || target.reference !== undefined)
    const references = routed && options.resolveReferences ? yield* options.resolveReferences() : []
    return yield* validated(() => resolveDirectories(definition, project, references, options.directoryAllowed))
  })
  const emit = (event: DagEvent, ownerSessionID: string): void => {
    const result = options.onEvent?.(event, ownerSessionID)
    if (result && typeof result === "object" && "then" in result) void (result as Promise<void>).catch(() => undefined)
    else if (result && Effect.isEffect(result)) Effect.runFork(Effect.ignore(result as Effect.Effect<void, unknown>))
  }
  type RunEvent = Pick<DagEvent, "type" | "nodeID" | "payload">
  const eventRows = (run: DagRunRecord, events: readonly RunEvent[]) => events.map((event) => ({ runID: run.runID, generation: run.generation, createdAt: now(), ...event }))
  const publishEvents = (run: DagRunRecord, committed: readonly DagEvent[], foreign = false) => {
    for (const created of committed) {
      trace(`iolaus.dag.${created.type}`, { runID: run.runID, generation: run.generation, ...(created.nodeID ? { nodeID: created.nodeID } : {}), sequence: created.sequence, ...(foreign ? { foreignChild: true } : {}) })
      if (!foreign) emit(created, run.ownerSessionID)
      if (options.notifier) Effect.runFork(Effect.forkIn(deliverNotice(created.eventID, foreign ? run.runID : undefined), scope))
    }
  }
  const commitEvents = (run: DagRunRecord, events: readonly RunEvent[], questions: readonly QuestionMutation[], foreign = false, steering: readonly DagSteerRequest[] = []) =>
    publishEvents(run, store.saveRun(run, eventRows(run, events), steering, options.notifier !== undefined, questions, foreign), foreign)
  const createWithEvents = (run: DagRunRecord, events: readonly RunEvent[]) =>
    publishEvents(run, store.createRun(run, eventRows(run, events), options.notifier !== undefined))
  const event = (run: DagRunRecord, type: DagEvent["type"], nodeID?: string, payload?: JsonValue, questions: readonly QuestionMutation[] = []) =>
    commitEvents(run, [{ type, ...(nodeID ? { nodeID } : {}), ...(payload === undefined ? {} : { payload }) }], questions)
  /** Per-run critical section. Each run has one permit, so state transitions never interleave. */
  const locked = <A, E>(runID: string, task: Effect.Effect<A, E>): Effect.Effect<A, E> => locks.withLock(runID, task)
  const operating = <A, E>(runID: string, task: Effect.Effect<A, E>): Effect.Effect<A, E> => locked(`operation:${runID}`, task)
  const deliverNotice = (eventID: string, foreignRunID?: string): Effect.Effect<void> => locked(`notice:${eventID}`, Effect.gen(function* () {
    if (closed || !options.notifier) return
    const notice = store.notice(eventID, foreignRunID)
    if (!notice || notice.state === "admitted") return
    const fresh = notice.state === "pending"
    if (fresh && !store.transitionNotice({ ...notice, state: "reserved" }, foreignRunID)) return
    const result = yield* Effect.exit(fresh ? options.notifier.send(notice) : options.notifier.reconcile(notice))
    if (closed) return
    const receipt = Exit.isSuccess(result) && result.value?.messageID === notice.messageID ? result.value : undefined
    store.transitionNotice({ ...notice, error: undefined, state: receipt ? "admitted" : "unresolved", ...(receipt ? { receipt } : { error: Exit.isFailure(result) ? errorMessage(Cause.squash(result.cause)) : "Notice admission is unresolved; nothing was replayed" }) }, foreignRunID)
  }))
  const owned = (runID: string, ownerSessionID: string): Effect.Effect<DagRunRecord, DagValidationError> => Effect.suspend(() => {
    if (closed) return Effect.fail(new DagValidationError("Iolaus DAG controller closed"))
    const run = store.getRun(runID)
    if (!run) return Effect.fail(new DagValidationError(`Unknown Iolaus DAG run: ${runID}`))
    if (run.ownerSessionID !== ownerSessionID) return Effect.fail(new DagValidationError("Iolaus DAG run belongs to another session"))
    return Effect.succeed(run)
  })
  const notify = (run: DagRunRecord) => {
    if (!terminal(run.status)) return
    const pending = waiters.get(run.runID)
    if (!pending) return
    waiters.delete(run.runID)
    for (const waiter of pending) Deferred.doneUnsafe(waiter, Exit.succeed(run))
  }
  const save = (run: DagRunRecord): DagRunRecord => { store.saveRun(run); return run }
  const questionFor = (runID: string, node: DagNodeRecord, foreign = false) => store.questions(runID, node.definition.id, foreign).findLast((question) => matchesQuestion(node, question) && activeQuestion(question))
  const showQuestions = (run: DagRunRecord, questions = store.questions(run.runID)): DagRunRecord => ({ ...run, nodes: run.nodes.map((node) => {
    const question = questions.findLast((value) => matchesQuestion(node, value))
    return question ? { ...node, question } : node
  }) })
  /** The run is cancelled either way, but a child that kept running is still editing and spending: say so on its node. */
  const cancelFailed = (runID: string, node: DagNodeRecord, ref: DagExecutionRef, cause: Cause.Cause<unknown>): void => {
    const message = `Cancelled, but its session could not be stopped: ${errorMessage(Cause.squash(cause))}`
    trace("iolaus.dag.cancel-failed", { runID, nodeID: ref.nodeID, sessionID: ref.sessionID, error: message })
    retryConflict(() => {
      const run = store.getRun(runID)
      const live = run?.nodes.find((value) => value.definition.id === ref.nodeID)
      if (!run || run.status !== "cancelled" || live?.status !== "cancelled" || !sameExecution(live, node)) return
      const updated = updateNode(run, ref.nodeID, (value) => ({ ...value, error: message, updatedAt: now() }))
      event(updated, "node.failed", ref.nodeID, { message, status: "cancelled" })
    })
  }
  const activeCount = (run: DagRunRecord): number => run.nodes.filter((node) => node.status === "starting" || node.status === "running").length
  const updateNode = (run: DagRunRecord, nodeID: string, update: (node: DagNodeRecord) => DagNodeRecord): DagRunRecord => ({
    ...run,
    updatedAt: now(),
    nodes: run.nodes.map((node) => node.definition.id === nodeID ? update(node) : node),
  })
  /** A loop whose newest review failed with rounds left is about to grow one more fix round. */
  const growthPending = (run: DagRunRecord): boolean => {
    const state = run.definition.loop ? loopState(run.definition) : undefined
    return state !== undefined && growLoop(run, state.latestReview) !== undefined
  }
  const deriveRunStatus = (run: DagRunRecord): DagRunRecord["status"] => {
    const active = run.nodes.some((node) => node.status === "starting" || node.status === "running" || node.status === "ready" || node.status === "needs_retry")
    const pending = run.nodes.some((node) => node.status === "pending")
    const waiting = run.nodes.some((node) => node.status === "waiting_approval" || node.status === "waiting_input")
    if (waiting && !active) return "paused"
    if (active || pending) return run.status === "paused" ? "running" : run.status
    if (!run.nodes.every((node) => node.status === "completed" || node.status === "reused" || node.status === "skipped")) return run.status === "cancelled" ? "cancelled" : "failed"
    // A flow whose review is its last node reaches this point before `grow` runs. Completing here would emit the
    // terminal event and stop the growth, so a rejected review could never repair itself.
    return growthPending(run) ? "running" : loopExhausted(run) ? "failed" : "completed"
  }
  const commitStatus = (run: DagRunRecord, events: readonly RunEvent[], questions: readonly QuestionMutation[] = [], steering: readonly DagSteerRequest[] = []): DagRunRecord => {
    const status = deriveRunStatus(run)
    const updated = status === run.status ? run : { ...run, status, updatedAt: now() }
    let nextEvents: readonly RunEvent[] = updated !== run && (status === "paused" || terminal(status)) ? [...events, { type: `run.${status}` } as const] : events
    const exhausted = loopExhausted(run)
    if (updated !== run && status === "failed" && exhausted && run.nodes.every((node) => node.status === "completed" || node.status === "reused" || node.status === "skipped")) {
      const stopped = exhausted.stopReason === "judge_stopped"
      const message = exhausted.stopReason === "same_failure_signature" ? "Two consecutive reviews reported the same blocking failure signature; stopped early"
        : stopped
        ? `Continuation judge (${exhausted.judgeNodeID}) stopped the review loop after round ${exhausted.rounds} of ${exhausted.maxRounds} instead of entering round ${exhausted.rounds + 1}`
        : `Review loop reached its ${exhausted.maxRounds}-round limit without passing`
      const payload = { stopReason: exhausted.stopReason, reviewNodeID: exhausted.nodeID,
        ...(stopped ? { judgeNodeID: exhausted.judgeNodeID! } : {}), rounds: exhausted.rounds, maxRounds: exhausted.maxRounds, message }
      const nodeID = stopped ? exhausted.judgeNodeID : exhausted.nodeID
      nextEvents = [...events,
        { type: "loop.exhausted", nodeID, payload },
        { type: "run.failed", nodeID, payload: { reason: "loop_exhausted", ...payload } },
      ]
    }
    commitEvents(updated, nextEvents, questions, false, steering)
    notify(updated)
    return updated
  }

  /** Advances the dependency frontier: blocks, skips, gates and launches; returns the nodes to start. */
  const advance = (runID: string): DagNodeRecord[] | "growth" => {
    const launches: DagNodeRecord[] = []
    let run = store.getRun(runID)
    if (!run || closed || terminal(run.status)) return launches
    // Checked under the run's lock: a review that settled FAIL since this pass began owes a round, and advancing
    // now would skip its tail (gate, executor) on that verdict before the growth rewires it.
    if (growthPending(run)) return "growth"
    const events: RunEvent[] = []
    const questions: QuestionMutation[] = []
    const records = new Map(run.nodes.map((node) => [node.definition.id, node]))
    // A skip or block settled in this pass may unblock a node visited earlier in it; repeat until the frontier is stable.
    let settled = true
    do {
      settled = true
      for (const node of run.nodes) {
        if (node.status === "waiting_input" && node.execution && node.runtime) {
          const question = questionFor(runID, node)
          if (question?.phase !== "open" || question.parkedAt === undefined || question.answer === undefined
            || activeCount(run) >= Math.min(maxParallel, run.definition.maxParallel ?? maxParallel)) continue
          const previous = question
          const next: DagQuestion = { ...question, phase: "reserved" }
          const turnMessageID = question.continuationMessageID
          run = updateNode(run, node.definition.id, (value) => ({ ...value, status: "starting", updatedAt: now(),
            runtime: { ...node.runtime!, turnMessageID }, execution: { ...node.execution!, turnMessageID, claimNudge: undefined, questionID: question.questionID } }))
          questions.push({ previous, next })
          launches.push({ ...run.nodes.find((candidate) => candidate.definition.id === node.definition.id)!, question: next })
          continue
        }
        if (node.status !== "pending" && node.status !== "needs_retry") continue
        const state = dependencyState(node.definition, records)
        if (state === "blocked") {
          run = updateNode(run, node.definition.id, (current) => ({ ...current, status: "blocked", error: "A dependency did not complete successfully", updatedAt: now() }))
          events.push({ type: "node.blocked", nodeID: node.definition.id })
          records.set(node.definition.id, run.nodes.find((candidate) => candidate.definition.id === node.definition.id)!)
          settled = false
          continue
        }
        if (state !== "ready") continue
        if (node.definition.when && !evaluateCondition(node.definition.when, conditionSource(run))) {
          run = updateNode(run, node.definition.id, (current) => ({ ...current, status: "skipped", error: undefined, updatedAt: now() }))
          events.push({ type: "node.skipped", nodeID: node.definition.id, payload: { reason: "condition_false" } })
          records.set(node.definition.id, run.nodes.find((candidate) => candidate.definition.id === node.definition.id)!)
          settled = false
          continue
        }
        if (isGate(node.definition)) {
          run = updateNode(run, node.definition.id, (current) => ({ ...current, status: "waiting_approval", attempt: current.attempt + 1, error: undefined, updatedAt: now() }))
          events.push({ type: "node.waiting", nodeID: node.definition.id, payload: { message: node.definition.prompt, inputs: jsonText(resolveInputs(node, run)) } })
          continue
        }
        // run already marks this pass's launches as starting, so activeCount includes them.
        if (activeCount(run) >= Math.min(maxParallel, run.definition.maxParallel ?? maxParallel)) continue
        const token = randomUUID()
        const next = updateNode(run, node.definition.id, (current) => ({ ...current, status: "starting", attempt: current.attempt + 1, execution: undefined,
          runtime: { identity: { token, agent: current.definition.agent!, model: current.definition.model! }, initial: "pending", inputRevision: 0, turnMessageID: initialMessageID(token),
            ...(current.recovery?.continueFrom ? { receiptWatermark: current.runtime?.receiptWatermark, claimNudges: current.runtime?.claimNudges } : {}) }, updatedAt: now() }))
        run = next
        events.push({ type: "node.ready", nodeID: node.definition.id })
        launches.push(next.nodes.find((candidate) => candidate.definition.id === node.definition.id)!)
      }
    } while (!settled)
    if (events.length || questions.length || deriveRunStatus(run) !== run.status) commitStatus(run, events, questions)
    return launches
  }

  const schedule = (runID: string): Effect.Effect<void> => Effect.suspend(() => {
    if (closed) return Effect.void
    // A round the loop owes is grown before the frontier advances: advancing first would skip the tail (gate,
    // executor) on the failed verdict, and a skipped tail stays skipped when the growth rewires it. The frontier
    // re-checks under the lock, because another settlement can commit a FAIL between the two steps; it then defers
    // to another growth instead of advancing. A growth either lands, fails the run or loses to a newer generation,
    // so the passes end; the bound only keeps a defect from spinning.
    const pass = (attempt: number): Effect.Effect<DagNodeRecord[]> => growOwed(runID).pipe(
      Effect.andThen(locked(runID, Effect.sync(() => retryConflict(() => advance(runID))))),
      Effect.flatMap((result) => result !== "growth" ? Effect.succeed(result)
        : attempt < 8 ? pass(attempt + 1)
        : Effect.sync(() => { trace("iolaus.dag.growth-deferred", { runID }); return [] })))
    return pass(0).pipe(
      Effect.flatMap((launches) => Effect.forEach(launches, (node) => Effect.forkIn(Effect.interruptible(node.question ? continueQuestion(runID, node, node.question) : launch(runID, node)), scope), { discard: true })),
    )
  })

  const inRescueDomain = (run: DagRunRecord, node: DagNodeRecord): boolean =>
    (node.definition.kind ?? "agent") === "agent" && !run.definition.observed && !run.authorizedPlan
    && !run.definition.nodes.some((value) => value.agent === "atlas") && node.definition.agent !== "prometheus"

  /** Recovery after a settled execution: no continuation pending, and a rescue that ran is no longer live. */
  const closedRecovery = (recovery: NodeRecovery | undefined): NodeRecovery | undefined => recovery
    ? { failedModels: recovery.failedModels, ...(recovery.rescue ? { rescue: { ...recovery.rescue, settled: true } } : {}) } : undefined

  type SettlementValue = { ref: DagExecutionRef; payload: JsonValue; receipt?: DagResultEnvelope["provenance"]["receipt"]; git?: DagResultEnvelope["provenance"]["git"] }
  type SettlementOutcome = Exit.Exit<SettlementValue, DagRunnerError>
  const publishSettlement = (runID: string, node: DagNodeRecord, outcome: SettlementOutcome, decision?: Exit.Exit<string, DagRunnerError>) =>
    retryConflict(() => {
      const nodeID = node.definition.id
      const current = store.getRun(runID)
      const live = activeExecution(current, node)
      if (!current || !live) return
      const requests = executionRequests(runID, live)
      if (requests.some((request) => request.state === "reserved" || request.state === "unresolved")) return
      const steered = store.steering(runID).some((request) => request.nodeID === nodeID)
      // A failed model turn that already received a supplement leaves it in the session's history, so it is delivered.
      const failed = Exit.isFailure(outcome) ? Cause.squash(outcome.cause) : undefined
      const reached = (request: DagSteerRequest) => Exit.isSuccess(outcome)
        || (failed instanceof DagRunnerError && failed.model === true && failed.deliveredRequests?.includes(request.requestID) === true)
      const steering: DagSteerRequest[] = requests.map((request) => reached(request) ? { ...request, state: "delivered" } : { ...request, state: "unresolved", error: errorMessage(failed) })
      const events: RunEvent[] = []
      const commit = (updated: DagRunRecord, type: DagEvent["type"], payload: JsonValue, questions: readonly QuestionMutation[] = []) => {
        commitStatus(updated, [...events, { type, nodeID, payload }], questions, steering)
      }
      const question = questionFor(runID, live)
      if (question?.phase === "open") {
        const parked = Exit.isSuccess(outcome) && live.execution !== undefined
        const error = parked ? undefined : `Question turn did not quiesce cleanly: ${errorMessage(failed)}`
        const updated = updateNode(current, nodeID, (value) => ({ ...value, status: parked ? "waiting_input" : "interrupted", result: undefined, error,
          recovery: parked ? { failedModels: [], ...value.recovery, continueFrom: live.execution } : closedRecovery(value.recovery), updatedAt: now() }))
        return commit(updated, parked ? "node.input_parked" : "node.failed", { questionID: question.questionID, ...(error ? { message: error } : {}) },
          [{ previous: question, next: parked ? { ...question, parkedAt: now() } : { ...question, phase: "unresolved", error } }])
      }
      const answered = store.questions(runID, nodeID).some((item) => item.answer !== undefined)
      const rescue = live.recovery?.rescue
      const rescued = rescue !== undefined && !rescue.settled && normalizedModel(live.definition.model ?? "") === rescue.model
      const emptyReply = Exit.isSuccess(outcome) && (outcome.value.payload === null || replyText(outcome.value.payload)?.trim() === "")
      if (Exit.isSuccess(outcome) && !emptyReply) {
        const { ref, payload } = outcome.value
        const text = replyText(payload)
        const escalated = live.definition.agent === "deep-low" && text !== undefined && ESCALATE_LINE.test(text) ? options.defaultModel?.("deep-high") : undefined
        if (escalated && !steered && !rescued && !answered) {
          // The goal's central decision needs the escalation lane: rerun it there with the findings so far.
          const fallbacks = options.fallbackModels?.("deep-high") ?? []
          const definition: DagNodeDefinition = { ...live.definition, agent: "deep-high", model: escalated, fallbackModels: fallbacks.length ? fallbacks : undefined,
            prompt: `${live.definition.prompt}\n\n<iolaus-escalation from="deep-low">\nA deep-low attempt escalated this goal because its central decision cannot be settled from evidence alone. Its findings follow; build on them, settle the decision, and deliver.\n${text}\n</iolaus-escalation>` }
          const updated = updateNode(current, nodeID, (value) => ({ ...value, definition, ...(value.recovery ? { recovery: closedRecovery(value.recovery) } : {}), status: "needs_retry", error: undefined, updatedAt: now() }))
          return commit(updated, "node.escalated", { from: "deep-low", to: "deep-high", model: escalated })
        }
        if (outcome.value.receipt?.status === "unverified") events.push({ type: "node.claim_unverified", nodeID, payload: { ...outcome.value.receipt, mutatedFiles: [...outcome.value.receipt.mutatedFiles], checksPassed: [...outcome.value.receipt.checksPassed], unverifiedClaims: [...outcome.value.receipt.unverifiedClaims ?? []] } })
        const envelope: DagResultEnvelope = { runID, nodeID, generation: current.generation, attempt: node.attempt, inputRevision: live.runtime?.inputRevision ?? 0, status: "completed", payload, provenance: { parentNodeIDs: node.definition.dependsOn, execution: ref, agent: live.definition.agent ?? "", model: live.definition.model ?? "",
          ...(ref.reusedFrom ? { sessionReusedFrom: ref.reusedFrom } : {}), ...(ref.reuseFallback ? { sessionReuseFallback: ref.reuseFallback } : {}),
          ...(outcome.value.receipt ? { receipt: outcome.value.receipt } : {}), ...(outcome.value.git ? { git: outcome.value.git } : {}),
          ...(rescued ? { rescue: { decisionID: rescue.decisionID, model: rescue.model, from: rescue.from } } : {}) }, createdAt: now() }
        const updated = updateNode(current, nodeID, (value) => ({ ...value, status: "completed", result: envelope, error: undefined, ...(value.recovery ? { recovery: closedRecovery(value.recovery) } : {}), updatedAt: now() }))
        return commit(updated, "node.completed", envelope.payload)
      }
      const message = emptyReply ? "The child finished with an empty reply" : errorMessage(failed)
      const modelFailure = emptyReply || (failed instanceof DagRunnerError && failed.model === true)
      const [next, ...rest] = live.definition.fallbackModels ?? []
      const nonRetryable = failed instanceof DagRunnerError && failed.nonRetryable === true
      // Every supplement reached the session's history, so continuing that session on another model keeps them.
      const delivered = requests.every(reached)
      // A session-backed model failure continues in the same session: switch its model and tell it to continue.
      // Without a continuable session (judge, failed create, a host without switchModel) a retry starts afresh,
      // which is only safe for a node that was never steered.
      // The session to continue is this execution's once its prompt was admitted, or, when this attempt failed before
      // taking the session over (the model switch itself failed), the one it was meant to continue.
      const session = (live.definition.kind ?? "agent") === "agent" && runner.continues
        ? live.execution && live.runtime?.initial === "admitted" ? live.execution : live.recovery?.continueFrom : undefined
      const continuable = modelFailure && !nonRetryable && delivered && (session !== undefined || (!steered && !answered))
      const failedModels = live.definition.model ? [...new Set([...(live.recovery?.failedModels ?? []), normalizedModel(live.definition.model)])] : live.recovery?.failedModels ?? []
      const retryRecovery: NodeRecovery = { failedModels, ...(session ? { continueFrom: session } : {}), ...(rescue ? { rescue } : {}) }
      const retry = (definition: DagNodeDefinition, type: "node.fallback" | "node.rescued", payload: JsonValue, recovery: NodeRecovery = retryRecovery) => {
        const updated = updateNode(current, nodeID, (value) => ({ ...value, definition, recovery, status: "needs_retry", error: message, updatedAt: now() }))
        commit(updated, type, payload)
      }
      if (continuable && !rescued && next !== undefined) {
        // A model failure moves to the next model in the lane's chain; the chain, not maxAttempts, bounds it.
        return retry({ ...live.definition, model: next, fallbackModels: rest.length ? rest : undefined }, "node.fallback", { from: live.definition.model ?? null, to: next, message, ...(session ? { continued: true } : {}) })
      }
      const maxAttempts = live.definition.maxAttempts ?? 1
      if (continuable && !rescued && live.attempt < maxAttempts) {
        // Remaining attempts stay on the last model and continue in the same session too.
        const updated = updateNode(current, nodeID, (value) => ({ ...value, recovery: retryRecovery, status: "needs_retry", error: message, updatedAt: now() }))
        return commit(updated, "node.failed", { message, status: "needs_retry", ...(session ? { continued: true } : {}) })
      }
      if (options.rescue?.ownerModel && continuable && !rescued && inRescueDomain(current, live)) {
        let reason = "owner_rescue_spent"
        if (!rescue) {
          if (!decision) return { ownerSessionID: current.ownerSessionID, session }
          if (Exit.isFailure(decision)) reason = errorMessage(Cause.squash(decision.cause))
          else if (failedModels.includes(normalizedModel(decision.value))) reason = "owner_model_already_failed"
          else {
            const model = decision.value
            const reserved: NonNullable<NodeRecovery["rescue"]> = { decisionID: randomUUID(), model: normalizedModel(model), from: live.definition.model ?? "", preRescueDefinition: live.definition, settled: false, decidedAt: now() }
            return retry({ ...live.definition, model, fallbackModels: undefined }, "node.rescued", { decisionID: reserved.decisionID, from: reserved.from, to: model, message, ...(session ? { continued: true } : {}) }, { ...retryRecovery, rescue: reserved })
          }
        }
        events.push({ type: "node.rescue-skipped", nodeID, payload: { reason } })
      }
      const status: DagNodeRecord["status"] = (requests.length && !delivered) || (live.execution?.questionID && message.startsWith("question_delivery_unresolved:")) ? "interrupted"
        : !modelFailure && !nonRetryable && !steered && !answered && live.attempt < maxAttempts ? "needs_retry" : "failed"
      const recovery = live.recovery || failedModels.length ? { ...closedRecovery(live.recovery ?? { failedModels }), failedModels } : undefined
      const updated = updateNode(current, nodeID, (value) => ({ ...value, status, error: message, ...(recovery ? { recovery } : {}), updatedAt: now() }))
      return commit(updated, "node.failed", { message, status })
    })

  const settle = (runID: string, nodeID: string, node: DagNodeRecord, outcome: SettlementOutcome): Effect.Effect<void> =>
    locked(runID, Effect.gen(function* () {
      const current = store.getRun(runID)
      const live = activeExecution(current, node)
      if (!current || !live) return
      const requests = executionRequests(runID, live)
      if (requests.some((request) => request.state === "reserved" || request.state === "unresolved")) return
      if (live.execution && runner.verify) {
        const checked = yield* Effect.exit(runner.verify(live.execution))
        if (Exit.isFailure(checked)) outcome = Exit.failCause(checked.cause)
      }
      if (requests.length) {
        const checked = yield* Effect.exit(authorizeSteer(current, live))
        if (Exit.isFailure(checked)) outcome = Exit.fail(new DagRunnerError({ message: errorMessage(Cause.squash(checked.cause)), nodeID }))
      }
      const rescue = publishSettlement(runID, node, outcome)
      if (!rescue) return
      const decision = yield* Effect.exit(Effect.gen(function* () {
        if (!runner.ownerModel) return yield* new DagRunnerError({ message: "owner_model_unavailable" })
        const rescueRoleAllowed = options.rescueRoleAllowed
        if (rescueRoleAllowed) {
          const allowed = (sessionID: string) => rescueRoleAllowed(sessionID).pipe(Effect.mapError((error) => new DagRunnerError({ message: error.message })))
          const ownerAllowed = yield* allowed(rescue.ownerSessionID)
          const childAllowed = rescue.session ? yield* allowed(rescue.session.sessionID) : true
          if (!ownerAllowed || !childAllowed) return yield* new DagRunnerError({ message: "rescue_role_excluded" })
        }
        return yield* runner.ownerModel(rescue.ownerSessionID)
      }))
      publishSettlement(runID, node, outcome, decision)
    }))

  const launch = (runID: string, node: DagNodeRecord): Effect.Effect<void> => Effect.gen(function* () {
    const nodeID = node.definition.id
    const run = store.getRun(runID)
    if (!run || activeExecution(run, node)?.status !== "starting") return
    let executionRef: DagExecutionRef | undefined
    const execution = Effect.gen(function* () {
      // Atlas authorization covers the node as planned; a fallback model does not change what the node is.
      const planned = run.definition.nodes.find((candidate) => candidate.id === nodeID) ?? node.definition
      yield* checkAtlas(run, { ...run.definition, nodes: [planned] }).pipe(Effect.mapError((error) => new DagRunnerError({ message: error.message, nodeID })))
      if (options.admit) yield* options.admit(run.ownerSessionID, { ...run.definition, nodes: [node.definition] }, run.authorizedPlan).pipe(
        Effect.mapError((error) => new DagRunnerError({ message: error.message, nodeID })))
      const continueFrom = node.recovery?.continueFrom
      const inputs = buildInputs(node, run)
      const wantsReuse = node.definition.sessionFrom !== undefined && node.attempt === 1 && !continueFrom
      const source = wantsReuse ? reuseSource(run, node) : undefined
      const started = yield* runner.start({ node: node.definition, prompt: node.definition.prompt, ...(inputs ? { inputs } : {}), attempt: node.attempt, identity: node.runtime?.identity, runID, runName: run.definition.name, ownerSessionID: run.ownerSessionID,
        ...(source ? { reuseSession: { fromNodeID: node.definition.sessionFrom!, ref: source } } : {}),
        ...(continueFrom ? { continueFrom } : {}), ...(run.definition.directory ? { directory: run.definition.directory } : {}), ...(run.authorizedPlan ? { planDirectory: join(run.definition.directory ?? options.directory, PLANS_DIR, run.authorizedPlan) } : {}) })
      const ref: DagExecutionRef = { ...started, identity: node.runtime?.identity, turnMessageID: node.runtime?.turnMessageID,
        ...(wantsReuse && !started.reusedFrom && !started.reuseFallback ? { reuseFallback: source ? "host_unsupported" : "missing_source" } : {}) }
      const published = yield* locked(runID, Effect.sync(() => retryConflict(() => {
        const current = store.getRun(runID)
        if (!current || activeExecution(current, node)?.status !== "starting") return false
        // The continuation is consumed: this execution owns the session now, and a later failure continues from it.
        const updated = updateNode(current, nodeID, (value) => ({ ...value, status: "running", execution: ref,
          ...(value.runtime && options.receiptStore && (value.definition.kind ?? "agent") === "agent" ? { runtime: { ...value.runtime,
            receiptWatermark: continueFrom?.sessionID === ref.sessionID && value.runtime.receiptWatermark !== undefined ? value.runtime.receiptWatermark : options.receiptStore.latestID(ref.sessionID) } } : {}),
          ...(value.recovery?.continueFrom ? { recovery: { ...value.recovery, continueFrom: undefined } } : {}), updatedAt: now() }))
        commitEvents(updated, [{ type: "node.started", nodeID },
          ...(ref.reusedFrom ? [{ type: "node.session_reused" as const, nodeID, payload: { ...ref.reusedFrom } }] : []),
          ...(ref.reuseFallback ? [{ type: "node.session_reuse_fallback" as const, nodeID, payload: { reason: ref.reuseFallback } }] : [])], [])
        return true
      })))
      if (!published) {
        // The child was created after the run stopped waiting for it, so nobody else knows its session.
        const stopped = yield* Effect.exit(runner.cancel(ref))
        if (Exit.isFailure(stopped)) yield* locked(runID, Effect.sync(() => cancelFailed(runID, node, ref, stopped.cause)))
        return yield* new DagRunnerError({ message: "Execution was cancelled before initial admission", nodeID })
      }
      executionRef = ref
      const expected = { ...node, execution: ref }
      yield* operating(runID, Effect.gen(function* () {
        const admitted = yield* locked(runID, Effect.gen(function* () {
          const current = store.getRun(runID)
          const live = activeExecution(current, expected)
          if (!current || live?.status !== "running" || live.runtime?.initial !== "pending") return false
          if (options.admit) yield* options.admit(current.ownerSessionID, { ...current.definition, nodes: [live.definition] }, current.authorizedPlan).pipe(Effect.mapError((error) => new DagRunnerError({ message: error.message, nodeID, nonRetryable: true })))
          return activeExecution(store.getRun(runID), expected)?.runtime?.initial === "pending"
        }))
        if (!admitted) return yield* new DagRunnerError({ message: "Execution was cancelled before initial admission", nodeID })
        const admission = yield* Effect.exit(runner.admit?.(ref) ?? Effect.void)
        const initial = Exit.isFailure(admission) ? "unresolved" : "admitted"
        const recorded = yield* locked(runID, Effect.sync(() => retryConflict(() => {
          const current = store.getRun(runID)
          const live = activeExecution(current, expected)
          if (!current || live?.status !== "running") return false
          if (live.runtime?.initial === "pending") save(updateNode(current, nodeID, (value) => ({ ...value, runtime: { ...value.runtime!, initial } })))
          return true
        })))
        if (Exit.isFailure(admission)) {
          yield* runner.cancel(ref).pipe(Effect.catch((error) => Effect.sync(() => trace("iolaus.dag.initial.cancel-failed", { runID, nodeID, error: error.message }))))
          return yield* new DagRunnerError({ message: `Initial prompt admission unresolved: ${errorMessage(Cause.squash(admission.cause))}. Nothing will be replayed.`, nodeID, nonRetryable: true })
        }
        if (!recorded) return yield* new DagRunnerError({ message: "Execution changed during initial admission", nodeID, nonRetryable: true })
      }))
      const result = yield* runner.wait(ref)
      return { ref, payload: result.payload }
    })
    const outcome = yield* Effect.exit(execution)
    yield* finish(runID, nodeID, { ...node, execution: executionRef }, outcome)
  })

  const finish = (runID: string, nodeID: string, node: DagNodeRecord, outcome: SettlementOutcome): Effect.Effect<void> => Effect.gen(function* () {
    const current = store.getRun(runID)
    const live = activeExecution(current, node)
    if (!current || !live) return
    if (Exit.isFailure(outcome) && live.execution?.claimNudge && errorMessage(Cause.squash(outcome.cause)).startsWith("claim_nudge_delivery_unresolved:")) {
      yield* locked(runID, Effect.sync(() => retryConflict(() => {
        const latest = store.getRun(runID)
        const entry = activeExecution(latest, node)
        if (latest && entry?.runtime) save(updateNode(latest, nodeID, (record) => ({ ...record,
          runtime: { ...entry.runtime!, claimNudge: { messageID: entry.execution!.turnMessageID!, phase: "unresolved" } } })))
      })))
      const interrupted = yield* interrupt(runID, node, errorMessage(Cause.squash(outcome.cause)))
      if (interrupted) yield* runner.cancel(live.execution).pipe(Effect.catch(() => Effect.void))
      return yield* schedule(runID)
    }
    if (Exit.isSuccess(outcome) && outcome.value.payload !== null && replyText(outcome.value.payload)?.trim() !== ""
      && (node.definition.kind ?? "agent") === "agent" && !current.definition.observed && !questionFor(runID, live)) {
      const value = outcome.value
      const policy = options.claimReceipt ?? { mode: "nudge", maxNudges: 1 }
      const receipts = options.receiptStore && policy.mode !== "off" ? options.receiptStore.listAfter(value.ref.sessionID, live.runtime?.receiptWatermark ?? 0) : []
      const text = replyText(value.payload) ?? ""
      const summary = options.receiptStore && policy.mode !== "off" && (receipts.length || detectPassedClaims(text).length)
        ? evaluateReceipts(receipts, text, live.runtime?.claimNudges ?? 0) : undefined
      if (summary?.status === "unverified" && policy.mode === "nudge" && (live.runtime?.claimNudges ?? 0) < policy.maxNudges && runner.nudge) {
        const nudged = yield* operating(runID, Effect.gen(function* () {
          const reserved = yield* locked(runID, Effect.gen(function* () {
            const run = store.getRun(runID)
            const target = activeExecution(run, node)
            if (!run || !target?.runtime || !target.execution || questionFor(runID, target)) return undefined
            const requests = executionRequests(runID, target)
            if (requests.some((request) => request.state === "reserved" || request.state === "unresolved")) return undefined
            if (runner.verify) {
              const checked = yield* Effect.exit(runner.verify(target.execution))
              if (Exit.isFailure(checked)) return undefined
            }
            const allowed = yield* Effect.exit(Effect.gen(function* () {
              yield* checkAtlas(run, { ...run.definition, nodes: [run.definition.nodes.find((entry) => entry.id === nodeID)!] })
              if (options.admit) yield* options.admit(run.ownerSessionID, { ...run.definition, nodes: [target.definition] }, run.authorizedPlan)
              if (options.admitReply) yield* options.admitReply(run, target)
              if (requests.length) yield* authorizeSteer(run, target)
            }))
            if (Exit.isFailure(allowed)) return undefined
            return retryConflict(() => {
              const latest = store.getRun(runID)
              const entry = activeExecution(latest, target)
              if (!latest || !entry?.runtime || !entry.execution || questionFor(runID, entry)) return undefined
              const messageID = initialMessageID(randomUUID())
              const ref = { ...entry.execution, turnMessageID: messageID, questionID: undefined, claimNudge: true as const }
              const updated = updateNode(latest, nodeID, (record) => ({ ...record, execution: ref, runtime: { ...entry.runtime!, turnMessageID: messageID,
                claimNudges: (entry.runtime!.claimNudges ?? 0) + 1, claimNudge: { messageID, phase: "reserved" } } }))
              commitEvents(updated, [{ type: "node.claim_nudged", nodeID, payload: { messageID, nudges: (entry.runtime.claimNudges ?? 0) + 1 } }], [], false,
                requests.map((request) => ({ ...request, state: "delivered" })))
              return updated.nodes.find((record) => record.definition.id === nodeID)!
            })
          }))
          if (!reserved) return undefined
          const ref = reserved.execution!
          const sent = yield* Effect.exit(runner.nudge!(ref, buildClaimReceiptNudge(summary), ref.turnMessageID!))
          const admitted = Exit.isSuccess(sent) && sent.value.messageID === ref.turnMessageID
          yield* locked(runID, Effect.sync(() => retryConflict(() => {
            const latest = store.getRun(runID)
            const entry = activeExecution(latest, reserved)
            if (latest && entry?.runtime) save(updateNode(latest, nodeID, (record) => ({ ...record, runtime: { ...entry.runtime!, claimNudge: { messageID: ref.turnMessageID!, phase: admitted ? "admitted" : "unresolved" } } })))
          })))
          if (!admitted) {
            const interrupted = yield* interrupt(runID, reserved, "claim_nudge_delivery_unresolved: receipt could not be confirmed; nothing was replayed")
            if (interrupted) yield* runner.cancel(ref).pipe(Effect.catch(() => Effect.void))
          }
          return { node: reserved, admitted }
        }))
        if (nudged) {
          if (nudged.admitted) {
            const ref = nudged.node.execution!
            const result = yield* Effect.exit(runner.wait(ref, executionRequests(runID, nudged.node)).pipe(Effect.map((reply) => ({ ref, payload: reply.payload }))))
            return yield* finish(runID, nodeID, nudged.node, result)
          }
          return yield* schedule(runID)
        }
      }
      outcome = Exit.succeed({ ...value, ...(summary ? { receipt: summary } : {}), git: gitSnapshot(value.ref.directory ?? node.definition.directory ?? current.definition.directory ?? options.directory) })
    }
    yield* settle(runID, nodeID, node, outcome)
    yield* schedule(runID)
  })

  const resumeQuestionNode = (run: DagRunRecord, nodeID: string) =>
    updateNode(run, nodeID, (value) => ({ ...value, status: "running", updatedAt: now(),
      ...(value.recovery?.continueFrom ? { recovery: { ...value.recovery, continueFrom: undefined } } : {}) }))
  const promoteQuestion = (run: DagRunRecord, node: DagNodeRecord, question: DagQuestion): void =>
    event(resumeQuestionNode(run, node.definition.id), "node.input_resumed", node.definition.id, { questionID: question.questionID }, [{ previous: question, next: { ...question, phase: "admitted" } }])

  const continueQuestion = (runID: string, node: DagNodeRecord, question: DagQuestion): Effect.Effect<void> => Effect.gen(function* () {
    const ref = node.execution!
    const admission = yield* operating(runID, Effect.gen(function* () {
      const outcome = yield* Effect.exit(Effect.gen(function* () {
        const run = store.getRun(runID)
        if (!run || !stranded(runID, node)) return false
        const planned = run.definition.nodes.find((candidate) => candidate.id === node.definition.id)!
        yield* checkAtlas(run, { ...run.definition, nodes: [planned] })
        if (options.admit) yield* options.admit(run.ownerSessionID, { ...run.definition, nodes: [node.definition] }, run.authorizedPlan)
        if (options.admitReply) yield* options.admitReply(run, node)
        if (!runner.reply) return yield* new DagRunnerError({ message: "Runner cannot resume a question" })
        const receipt = yield* runner.reply(ref, question)
        if (receipt.messageID !== question.continuationMessageID) return yield* new DagRunnerError({ message: "Host returned a different reply message ID" })
        return true
      }))
      if (Exit.isSuccess(outcome) && !outcome.value) return false
      const confirmed = Exit.isSuccess(outcome) || (runner.verifyTurn ? yield* runner.verifyTurn(ref).pipe(Effect.orElseSucceed(() => false)) : false)
      if (closed) return false
      const disposition = yield* locked(runID, Effect.sync(() => retryConflict(() => {
        const run = store.getRun(runID)
         const live = activeExecution(run, node)
        const recorded = store.questions(runID, ref.nodeID).find((value) => value.questionID === question.questionID)
         if (!run || !live || !recorded) return "ignore"
        if (recorded.phase === "admitted") return "admitted"
        if (confirmed && recorded.phase === "reserved" && live.status === "starting") {
          promoteQuestion(run, live, recorded)
          return "admitted"
        }
        return recorded.phase === "reserved" ? "failed" : "ignore"
      })))
      if (disposition === "failed") {
        const interrupted = yield* interrupt(runID, node, `question_delivery_unresolved: ${Exit.isFailure(outcome) ? errorMessage(Cause.squash(outcome.cause)) : "no matching receipt"}. Nothing was replayed.`, "reserved")
        if (interrupted) yield* runner.cancel(ref).pipe(Effect.catch((error) => Effect.sync(() => trace("iolaus.dag.question.cancel-failed", { runID, nodeID: ref.nodeID, error: error.message }))))
        else return store.questions(runID, ref.nodeID).some((item) => item.questionID === question.questionID && item.phase === "admitted")
      }
      return disposition === "admitted"
    }))
    if (!admission) return yield* schedule(runID)
    const outcome = yield* Effect.exit(runner.wait(ref).pipe(Effect.map((result) => ({ ref, payload: result.payload }))))
    yield* finish(runID, ref.nodeID, node, outcome)
  })

  const interrupt = (runID: string, node: DagNodeRecord, message: string, expectedQuestionPhase?: DagQuestion["phase"], initialUnresolved = false): Effect.Effect<boolean> => locked(runID, Effect.sync(() => retryConflict(() => {
    const current = store.getRun(runID)
    const live = activeExecution(current, node)
    if (!current || !live) return false
    if (expectedQuestionPhase && !store.questions(runID, node.definition.id).some((item) => item.questionID === node.execution?.questionID && item.phase === expectedQuestionPhase)) return false
    const updated = updateNode(current, node.definition.id, (value) => ({ ...value, status: "interrupted", error: message,
      ...(initialUnresolved && value.runtime?.initial === "pending" ? { runtime: { ...value.runtime, initial: "unresolved" as const } } : {}),
      ...(value.recovery ? { recovery: closedRecovery(value.recovery) } : {}), updatedAt: now() }))
    const question = questionFor(runID, live)
    commitStatus(updated, [{ type: "node.failed", nodeID: node.definition.id, payload: { message, status: "interrupted" } }],
      question ? [{ previous: question, next: { ...question, phase: "unresolved", error: message } }] : [])
    return true
  })))

  /**
   * Whether a node read when the controller was built is still that same stranded execution. Recovery runs later
   * (it waits for the plugin to finish registering) and its reattach later still, so everything it writes is
   * fenced by the node's status, attempt and execution identity as they were then.
   */
  const stranded = (runID: string, node: DagNodeRecord): boolean => {
    const run = store.getRun(runID)
    if (!run || terminal(run.status)) return false
    const live = run.nodes.find((candidate) => candidate.definition.id === node.definition.id)
    return live !== undefined && live.status === node.status && sameExecution(live, node)
  }

  /**
   * An observed run's correlation with its subagent sessions lives in the observer's memory, so after a reload the
   * child's completion never reaches the node. Wait on the recorded session again and record its own outcome.
   */
  const recoverObserved = (run: DagRunRecord): Effect.Effect<void> => Effect.gen(function* () {
    for (const node of run.nodes) {
      if (node.status !== "running" || !stranded(run.runID, node)) continue
      // The live observer may follow the call up while recovery waits; its newer state wins over the stranded one.
      const settle = (update: DagObservedUpdate) => Effect.sync(() => observed(run.runID, node.definition.id, update, node))
      const ref = node.execution
      if (!ref) {
        trace("iolaus.dag.recovered", { runID: run.runID, nodeID: node.definition.id, outcome: "interrupted" })
        yield* settle({ status: "interrupted", error: "The controller stopped before the subagent session was known" })
        continue
      }
      trace("iolaus.dag.recovered", { runID: run.runID, nodeID: node.definition.id, outcome: "reattached", sessionID: ref.sessionID })
      yield* Effect.forkIn(Effect.gen(function* () {
        const outcome = yield* Effect.exit(runner.reattach(ref))
        if (!Exit.isSuccess(outcome)) return yield* settle({ status: "failed", error: errorMessage(Cause.squash(outcome.cause)) })
        if (outcome.value === undefined) return yield* settle({ status: "interrupted", error: "The controller stopped before the subagent session received its prompt" })
        const payload = outcome.value.payload
        const text = payload !== null && typeof payload === "object" && !Array.isArray(payload) && typeof payload.text === "string" ? payload.text : ""
        yield* settle({ status: "completed", text })
      }), scope)
    }
  })

  /**
   * A controller that stopped mid-run (plugin reload, restart) left nodes starting or running with nobody waiting on
   * them. A child that received its prompt is waited on again and settles with its own outcome, even if it finished
   * while no controller was listening; a node whose prompt never reached a child is interrupted for an explicit retry.
   */
  const recover = (run: DagRunRecord): Effect.Effect<void> => Effect.gen(function* () {
    if (run.definition.observed) return yield* recoverObserved(run)
    for (const captured of run.nodes) {
      if (captured.status !== "starting" && captured.status !== "running") continue
      const node = activeExecution(store.getRun(run.runID), captured)
      if (!node) continue
      const ref = node.execution
      if (!ref) {
        trace("iolaus.dag.recovered", { runID: run.runID, nodeID: node.definition.id, outcome: "interrupted" })
        yield* interrupt(run.runID, node, "The controller stopped before this node started; retry it to run again")
        continue
      }
      trace("iolaus.dag.recovered", { runID: run.runID, nodeID: node.definition.id, outcome: "reattached", sessionID: ref.sessionID })
      yield* Effect.forkIn(Effect.gen(function* () {
        const requests = executionRequests(run.runID, node)
        const outcome = yield* Effect.exit(runner.reattach(ref, requests))
        if (ref.claimNudge) {
          const delivered = (Exit.isSuccess(outcome) && outcome.value !== undefined)
            || (runner.verifyTurn ? yield* runner.verifyTurn(ref).pipe(Effect.orElseSucceed(() => false)) : false)
          yield* locked(run.runID, Effect.sync(() => retryConflict(() => {
            const latest = store.getRun(run.runID)
            const live = activeExecution(latest, node)
            if (latest && live?.runtime) save(updateNode(latest, ref.nodeID, (record) => ({ ...record,
              runtime: { ...live.runtime!, claimNudge: { messageID: ref.turnMessageID!, phase: delivered ? "admitted" : "unresolved" } } })))
          })))
          if (!delivered) {
            const interrupted = yield* interrupt(run.runID, node, "claim_nudge_delivery_unresolved: recovery found no delivered nudge; nothing was replayed")
            if (interrupted) yield* runner.cancel(ref).pipe(Effect.catch(() => Effect.void))
            return yield* schedule(run.runID)
          }
        }
        if (ref.questionID) {
          const delivered = (Exit.isSuccess(outcome) && outcome.value !== undefined)
            || (runner.verifyTurn ? yield* runner.verifyTurn(ref).pipe(Effect.orElseSucceed(() => false)) : false)
          const reconciled = yield* locked(run.runID, Effect.sync(() => retryConflict(() => {
            const latest = store.getRun(run.runID)
            const live = activeExecution(latest, node)
            if (!latest || !live) return undefined
             const question = store.questions(run.runID, ref.nodeID).find((value) => value.questionID === ref.questionID)
            if (question?.phase === "admitted") return "admitted"
            if (question?.phase !== "reserved" || live.status !== "starting") return undefined
            if (!delivered) return "reserved"
            promoteQuestion(latest, live, question)
            return "admitted"
          })))
          if (reconciled !== "admitted" || !delivered) {
            if (reconciled) yield* interrupt(run.runID, node, "question_delivery_unresolved: reply admission could not be reconciled; nothing was replayed", reconciled)
            return yield* schedule(run.runID)
          }
        }
        if (requests.length) {
          const failure = Exit.isFailure(outcome) ? Cause.squash(outcome.cause) : undefined
          const recovered = (Exit.isSuccess(outcome) && outcome.value !== undefined)
            || (failure instanceof DagRunnerError && failure.model && requests.every((request) => failure.deliveredRequests?.includes(request.requestID)))
          const current = yield* locked(run.runID, Effect.sync(() => retryConflict(() => {
            const latest = store.getRun(run.runID)
            const live = activeExecution(latest, node)
            if (!latest || !live) return false
            const updates: DagSteerRequest[] = executionRequests(run.runID, live).filter((request) => request.state === "reserved" || (!recovered && request.state === "admitted"))
              .map((request) => ({ ...request, state: recovered ? "admitted" : "unresolved",
                ...(recovered ? { receipt: request.receipt ?? { messageID: request.messageID } } : { error: "Host delivery or resulting execution could not be reconciled; nothing was replayed" }) }))
            if (updates.length) commitEvents(latest, updates.map((request) => ({ type: "node.steering", nodeID: request.nodeID,
              payload: { requestID: request.requestID, state: request.state, ...(request.error ? { error: request.error } : {}) } })), [], false, updates)
            return true
          })))
          if (!current) return
          if (!recovered) {
            yield* interrupt(run.runID, node, "Steering delivery unresolved after recovery; nothing was replayed")
            return yield* schedule(run.runID)
          }
        }
        if (Exit.isSuccess(outcome) && outcome.value === undefined) {
          yield* interrupt(run.runID, node, node.runtime?.initial === "pending"
            ? "Initial prompt admission is unresolved after recovery; nothing was replayed"
            : "The controller stopped before the child session received its prompt; retry it to run again", undefined, true)
          return yield* schedule(run.runID)
        }
        yield* finish(run.runID, node.definition.id, node, Exit.isSuccess(outcome) ? Exit.succeed({ ref, payload: outcome.value!.payload }) : Exit.failCause(outcome.cause))
      }), scope)
    }
    // A controller that stopped between settling a loop's newest review and growing its fix round left the run open
    // with nothing to launch; `schedule` grows the round it still owes, or fails the run when that is refused.
    yield* schedule(run.runID)
  })

  /** Dynamic review loop: after a review settles FAIL with rounds left, append the next fix/review pair. */
  const grow = (runID: string, nodeID: string, attempted?: (generation: number) => void): Effect.Effect<void, DagValidationError> => locked(runID, Effect.gen(function* () {
    const run = store.getRun(runID)
    if (!run || !run.definition.loop || terminal(run.status)) return
    const next = growLoop(run, nodeID)
    if (!next) return
    attempted?.(run.generation)
    const definition = yield* prepare(next, { maxLoopRounds: Math.max(MAX_LOOP_ROUNDS, run.definition.loop?.maxRounds ?? MAX_LOOP_ROUNDS) })
    yield* checkAtlas(run, definition)
    if (options.admit) yield* options.admit(run.ownerSessionID, definition, run.authorizedPlan)
    retryConflict(() => {
      const latest = store.getRun(runID)
      if (!latest || latest.generation !== run.generation || terminal(latest.status)) return
      const remaining = growLoop(latest, nodeID)
      if (!remaining || graphFingerprint(remaining) !== graphFingerprint(next)) return
      const previousByID = new Map(latest.nodes.map((node) => [node.definition.id, node]))
      const fingerprints = fingerprintNodes(definition)
      const nodes = definition.nodes.map((node) => {
        const old = previousByID.get(node.id)
        if (old && old.fingerprint === fingerprints.get(node.id)) return old
        // Existing nodes with a changed definition (the loop tail rewired to the newest review) keep their status if untouched.
        if (old) return { ...old, definition: node, fingerprint: fingerprints.get(node.id)!, updatedAt: now() }
        return { definition: node, fingerprint: fingerprints.get(node.id)!, status: "pending" as const, attempt: 0, createdAt: now(), updatedAt: now() }
      })
      const grown: DagRunRecord = { ...latest, definition, fingerprint: graphFingerprint(definition), generation: latest.generation + 1, status: "running", nodes, updatedAt: now() }
      const previousState = loopState(latest.definition)!
      const nextState = loopState(definition)!
      const addedJudge = definition.nodes.find((node) => !previousByID.has(node.id) && isLoopJudgeID(node.id, definition.loop!))
      const judgeNode = continuationJudge(latest.definition, nodeID)
      if (addedJudge) event(grown, "loop.grown", nodeID, { phase: "judge", judgeNodeID: addedJudge.id, round: previousState.rounds, nextRound: previousState.rounds + 1 })
      else event(grown, "loop.grown", judgeNode?.id ?? nodeID, { round: nextState.rounds })
    })
  }))

  /**
   * A refused growth (an invalid definition, a denied admission) fails the run the way any settlement failure does.
   * The refusal answers the generation it was decided for: a run amended or retried meanwhile, or one that no longer
   * owes that round, is left alone, exactly as a successful growth would have been dropped.
   */
  const growOrFail = (runID: string, nodeID: string): Effect.Effect<void> => Effect.suspend(() => {
    let generation: number | undefined
    return grow(runID, nodeID, (value) => { generation = value }).pipe(Effect.catch((error) => locked(runID, Effect.sync(() => retryConflict(() => {
      const current = store.getRun(runID)
      if (!current || terminal(current.status) || current.generation !== generation || !growLoop(current, nodeID)) return
      const failed: DagRunRecord = { ...current, status: "failed", updatedAt: now(), nodes: current.nodes.map((value) =>
        value.status === "pending" || value.status === "needs_retry" ? { ...value, status: "blocked", error: error.message, updatedAt: now() } : value) }
      event(failed, "run.failed", nodeID, { message: error.message }); notify(failed)
    })))))
  })

  /** Grows the round a loop owes: its newest review failed with rounds left and nothing answers it yet. */
  const growOwed = (runID: string): Effect.Effect<void> => Effect.suspend(() => {
    const run = store.getRun(runID)
    if (!run || terminal(run.status) || !run.definition.loop) return Effect.void
    const state = loopState(run.definition)
    return state && growLoop(run, state.latestReview) ? growOrFail(runID, state.latestReview) : Effect.void
  })

  /** A node's fingerprint covers everything upstream of it, wherever its dependencies sit in the node list. */
  const fingerprintNodes = (definition: DagDefinition): Map<string, string> => {
    const nodes = new Map(definition.nodes.map((node) => [node.id, node]))
    const fingerprints = new Map<string, string>()
    const of = (id: string): string => {
      const known = fingerprints.get(id)
      if (known !== undefined) return known
      const node = nodes.get(id)!
      const computed = nodeFingerprint(node, node.dependsOn.map(of))
      fingerprints.set(id, computed)
      return computed
    }
    for (const node of definition.nodes) of(node.id)
    return fingerprints
  }

  const writable = (runID: string, ownerSessionID: string, expectedGeneration?: number): DagRunRecord => {
    if (closed) throw new DagValidationError("Iolaus DAG controller closed")
    const run = store.getRun(runID)
    if (!run) throw new DagValidationError(`Unknown Iolaus DAG run: ${runID}`)
    if (run.ownerSessionID !== ownerSessionID) throw new DagValidationError("Iolaus DAG run belongs to another session")
    if (expectedGeneration !== undefined && run.generation !== expectedGeneration) throw new DagValidationError("DAG generation has changed")
    return run
  }

  const gateNode = (run: DagRunRecord, nodeID: string): DagNodeRecord => {
    const gate = run.nodes.find((node) => node.definition.id === nodeID)
    if (!gate || !isGate(gate.definition)) throw new DagValidationError(`Not a gate node: ${nodeID}`)
    if (gate.status !== "waiting_approval") throw new DagValidationError(`Gate is not waiting for approval: ${nodeID}`)
    return gate
  }

  const current = (runID: string): Effect.Effect<DagRunRecord> => Effect.sync(() => store.getRun(runID)!)

  const executionRequests = (runID: string, node: DagNodeRecord, foreign = false): readonly DagSteerRequest[] => store.steering(runID, foreign).filter((request) =>
    request.execution.identity?.token === node.runtime?.identity.token && request.nodeID === node.definition.id
    && (request.execution.turnMessageID === node.execution?.turnMessageID || request.state !== "delivered"))
  const steeringTarget = (run: DagRunRecord, expected: DagNodeRecord, request: DagSteerRequest): DagNodeRecord | undefined => {
    const node = run.nodes.find((value) => value.definition.id === request.nodeID)
    // An unrelated retry may advance the generation; the reservation still belongs to this exact execution.
    return run.generation >= request.generation && !terminal(run.status) && node?.status === "running" && node.runtime?.initial === "admitted"
      && node.runtime.inputRevision >= request.revision && sameExecution(node, { ...expected, runtime: { ...expected.runtime!, inputRevision: node.runtime.inputRevision } }) ? node : undefined
  }

  const authorizeSteer = (run: DagRunRecord, node: DagNodeRecord): Effect.Effect<void, DagValidationError> => Effect.gen(function* () {
    if (run.definition.observed) return yield* Effect.fail(new DagValidationError("Steering observed native subagent runs is not supported"))
    if (run.authorizedPlan || run.definition.nodes.some((value) => value.agent === "atlas")) return yield* Effect.fail(new DagValidationError("Steering Atlas or authorized-plan flows is not supported"))
    if (options.admit) yield* options.admit(run.ownerSessionID, { ...run.definition, nodes: [node.definition] })
    if (options.admitSteer) yield* options.admitSteer(run.ownerSessionID, node)
  })

  const steeringNode = (run: DagRunRecord, nodeID: string): Effect.Effect<DagNodeRecord, DagValidationError> => Effect.gen(function* () {
    const node = run.nodes.find((value) => value.definition.id === nodeID)
    if (!node) return yield* Effect.fail(new DagValidationError(`Unknown DAG node: ${nodeID}`))
    yield* authorizeSteer(run, node)
    if (terminal(run.status)) return yield* Effect.fail(new DagValidationError(`Steering requires an active flow; this flow is ${run.status}`))
    if (isGate(node.definition) || node.definition.kind === "judge") return yield* Effect.fail(new DagValidationError("Steering requires a session-backed agent node, not a gate or judge"))
    if (node.status !== "running" || !node.execution) return yield* Effect.fail(new DagValidationError(`Steering requires an active running node; ${nodeID} is ${node.status}`))
    if (questionFor(run.runID, node)) return yield* Effect.fail(new DagValidationError("A Flow question is pending; use reply instead of steer"))
    if (node.runtime?.claimNudge && node.runtime.claimNudge.phase !== "admitted") return yield* Effect.fail(new DagValidationError("Claim nudge admission is unresolved"))
    if (!node.runtime || node.runtime.initial !== "admitted") return yield* Effect.fail(new DagValidationError("Steering is unavailable before initial prompt admission or for legacy unpinned executions"))
    if (!runner.admit || !runner.verify || !runner.steer) return yield* Effect.fail(new DagValidationError("This runner does not support steering"))
    yield* runner.verify(node.execution).pipe(Effect.mapError((error) => new DagValidationError(error.message)))
    return node
  })

  const schedulable = (run: DagRunRecord): Effect.Effect<void, DagValidationError> => run.definition.observed
    ? Effect.fail(new DagValidationError("This run records native subagent calls; it cannot be retried, resumed or amended. Call the subagent again, or build an iolaus_flow definition when the work needs scheduling."))
    : Effect.void

  const checkAtlas = (run: DagRunRecord, definition: DagDefinition): Effect.Effect<void, DagValidationError> => validated(() => {
    if (!run.authorizedPlan) return
    if (definition.directory !== run.definition.directory || definition.reference !== run.definition.reference)
      throw new DagValidationError("The authorized /start-work plan directory cannot be amended")
    for (const node of definition.nodes) {
      if (node.agent === "atlas" && run.authorizedAtlasNodes?.[node.id] !== nodeFingerprint(node))
        throw new DagValidationError(`Atlas node ${node.id} is not part of the authorized /start-work plan`)
    }
  })

  const slug = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "subagent"

  const activeChild = (identity: DagChildIdentity) => {
    if (closed) return undefined
    const run = store.getRun(identity.runID, true)
    const node = run?.nodes.find((value) => value.definition.id === identity.nodeID)
    if (!run || terminal(run.status) || run.definition.observed || !node || (node.definition.kind ?? "agent") !== "agent"
      || !["running", "starting", "waiting_input"].includes(node.status) || node.execution?.sessionID !== identity.sessionID
      || node.runtime?.identity.token !== identity.token || node.execution.identity?.token !== identity.token) return undefined
    const ownerProject = store.ownerProject(identity.runID)!
    const base = node.definition.directory ?? run.definition.directory ?? ownerProject
    const expected = node.execution.directory ?? (node.definition.worktree ? nodeWorktree(base, run.runID, node.definition.id).path : base)
    const directoryDrift = canonicalProject(expected) !== canonicalProject(identity.directory)
      ? `Execution directory drift for ${identity.nodeID}; expected ${expected}, got ${identity.directory}. Stop this turn.` : undefined
    return { run, node, ownerProject, directoryDrift }
  }
  const ownerController = (identity: DagChildIdentity) => {
    const owner = activeChild(identity)?.ownerProject
    return owner === project ? controller : sharedControllers.get(JSON.stringify([databasePath, owner]))?.controller
  }
  const validateText = (text: string, name: string) => validated(() => {
    const value = text.trim()
    if (!value || value.length > 4000) throw new DagValidationError(`${name} must contain 1 to 4000 characters`)
    return value
  })
  const questionWrite = <A>(op: () => A) => validated(() => retryConflict(op))
  const proof = (run: DagRunRecord, node: DagNodeRecord, messageID: string, foreign: boolean) => Effect.gen(function* () {
    const requests = executionRequests(run.runID, node, foreign)
    if (requests.some((request) => request.state === "reserved" || request.state === "unresolved")) return false
    if (!runner.verifyTurn) return node.runtime?.initial === "admitted" && !node.execution?.questionID && requests.length === 0
    return yield* runner.verifyTurn(node.execution!, messageID, requests).pipe(Effect.orElseSucceed(() => false))
  })

  const controller: DagController = {
    recordTurnDelivery: (identity, messageID, deliveredAt) => Effect.sync(() => {
      const child = activeChild(identity)
      const execution = child && !child.directoryDrift ? child.node.execution : undefined
      const turn = execution && turnIdentity(execution)
      if (turn?.messageID === messageID && store.turnDeliveredAt(turn) === undefined) store.recordTurnDelivery(identity.runID, turn, deliveredAt)
    }),
    turnDeliveredAt: (turn) => closed ? undefined : store.turnDeliveredAt(turn),
    activeChild: (identity) => Effect.suspend(() => {
      const owner = ownerController(identity)
      if (owner && owner !== controller) return owner.activeChild(identity).pipe(Effect.map((found) => found && { ...found, owned: false }))
      const found = activeChild(identity)
      if (!found) return Effect.succeed(undefined)
      const owned = found.ownerProject === project
      const question = store.questions(identity.runID, identity.nodeID, !owned).findLast((item) => matchesQuestion(found.node, item))
      return Effect.succeed({ run: found.run, node: question ? { ...found.node, question } : found.node, owned, directoryDrift: found.directoryDrift })
    }),
    guardChildTool: (identity, messageID, tool, callID) => Effect.suspend(() => {
      const owner = ownerController(identity)
      if (owner && owner !== controller) return owner.guardChildTool(identity, messageID, tool, callID)
      return locked(identity.runID, Effect.gen(function* () {
        const binding = activeChild(identity)
        if (!binding) return
        if (binding.directoryDrift) return yield* Effect.fail(new DagValidationError(binding.directoryDrift))
        if (tool === "question") return yield* Effect.fail(new DagValidationError("Scheduled Flow children cannot use question; call iolaus_ask instead."))
        const { run, node } = binding
        const question = questionFor(run.runID, node, binding.ownerProject !== project)
        if (question?.phase === "open") {
          if (tool === "iolaus_ask" && question.askingMessageID === messageID && question.callID === callID) return
          return yield* Effect.fail(new DagValidationError("A Flow question was recorded. End this turn immediately without calling another tool."))
        }
        if ((node.execution?.questionID || node.execution?.claimNudge) && (!runner.verifyTurn || !(yield* runner.verifyTurn(node.execution, messageID).pipe(Effect.orElseSucceed(() => false))))) {
          return yield* Effect.fail(new DagValidationError("Tool call does not belong to the active Flow turn. End this turn immediately."))
        }
      }))
    }),
    ask: (input) => Effect.suspend(() => {
      const owner = ownerController(input)
      if (owner && owner !== controller) return owner.ask(input)
      return locked(input.runID, Effect.gen(function* () {
        const found = activeChild(input)
        if (found?.directoryDrift) return yield* Effect.fail(new DagValidationError(found.directoryDrift))
        if (!found || !runner.reply) return yield* Effect.fail(new DagValidationError("iolaus_ask requires an active scheduled Flow child"))
        const text = yield* validateText(input.question, "question")
        const { run, node } = found
        const foreign = found.ownerProject !== project
        const prior = store.questions(run.runID, input.nodeID, foreign).find((item) => matchesQuestion(node, item) && item.askingMessageID === input.messageID && item.callID === input.callID)
        if (prior && prior.question !== text) return yield* Effect.fail(new DagValidationError("This tool call already recorded a different question"))
        if (prior) return prior
        if (node.status === "waiting_input" || !(yield* proof(run, node, input.messageID, foreign))) return yield* Effect.fail(new DagValidationError("This call is not from the admitted Flow turn, or a supplement is still being delivered"))
        return yield* questionWrite(() => {
          const latest = activeChild(input)
          if (latest?.directoryDrift) throw new DagValidationError(latest.directoryDrift)
          if (!latest || latest.node.runtime?.turnMessageID !== node.runtime?.turnMessageID || latest.node.runtime?.inputRevision !== node.runtime?.inputRevision) throw new DagValidationError("Flow turn changed before the question could be recorded")
          const questions = store.questions(input.runID, input.nodeID, foreign)
          const previous = questions.find((item) => matchesQuestion(latest.node, item) && item.askingMessageID === input.messageID && item.callID === input.callID)
          if (previous && previous.question !== text) throw new DagValidationError("This tool call already recorded a different question")
          if (previous) return previous
          if (latest.node.status === "waiting_input") throw new DagValidationError("Flow turn changed before the question could be recorded")
          const pending = questions.findLast((item) => matchesQuestion(latest.node, item) && activeQuestion(item))
          if (pending?.phase === "open") throw new DagValidationError("A question is already pending. End this turn immediately.")
          const identity = latest.node.runtime!.identity
          const question: DagQuestion = { questionID: randomUUID(), runID: input.runID, nodeID: input.nodeID, generation: latest.run.generation,
            fingerprint: latest.node.fingerprint, attempt: latest.node.attempt, token: identity.token, sessionID: input.sessionID, agent: identity.agent, model: identity.model,
            askingMessageID: input.messageID, callID: input.callID, question: text, createdAt: now(), phase: "open", continuationMessageID: initialMessageID(randomUUID()) }
          const events: Array<Pick<DagEvent, "type" | "nodeID" | "payload">> = []
          const mutations: QuestionMutation[] = []
          let currentRun = latest.run
          if (pending?.phase === "reserved") {
            currentRun = resumeQuestionNode(currentRun, input.nodeID)
            events.push({ type: "node.input_resumed", nodeID: input.nodeID, payload: { questionID: pending.questionID } })
            mutations.push({ previous: pending, next: { ...pending, phase: "admitted" } })
          }
          if (latest.node.runtime?.initial === "pending") currentRun = updateNode(currentRun, input.nodeID,
            (value) => ({ ...value, runtime: { ...value.runtime!, initial: "admitted" } }))
          events.push({ type: "node.waiting_input", nodeID: input.nodeID, payload: { questionID: question.questionID } })
          mutations.push({ next: question })
          commitEvents(currentRun, events, mutations, foreign)
          return question
        })
      }))
    }),
    reply: (runID, ownerSessionID, nodeID, answer, answeredBy, questionID, generation) => Effect.gen(function* () {
      const text = yield* validateText(answer, "answer")
      const result = yield* locked(runID, questionWrite((): DagReply => {
        const run = store.getRun(runID)
        if (!run || run.ownerSessionID !== ownerSessionID) throw new DagValidationError("question_not_owned: No matching Flow belongs to this session")
        if (generation !== undefined && run.generation !== generation) throw new DagValidationError("stale_generation: DAG generation has changed")
        const questions = store.questions(runID, nodeID)
        if (questionID === undefined && questions.length > 1) throw new DagValidationError("question_id_required: This node has asked more than one question")
        const question = questionID === undefined ? questions[0] : questions.find((item) => item.questionID === questionID)
        if (!question) throw new DagValidationError("question_not_found: No matching Flow question")
        if (question.answeredBy) {
          if (question.answer !== text) throw new DagValidationError(`question_already_answered: The ${question.answeredBy} already answered this question`)
          return { question_id: question.questionID, status: "already_answered", answered_by: question.answeredBy }
        }
        const node = run.nodes.find((value) => value.definition.id === nodeID)
        if (!node || terminal(run.status) || question.phase !== "open" || !matchesQuestion(node, question)) throw new DagValidationError("question_not_open: The question no longer belongs to an active execution")
        event(run, "node.input_replied", nodeID, { questionID: question.questionID, answeredBy }, [{ previous: question,
          next: { ...question, answer: text, answeredBy, answeredAt: now() } }])
        return { question_id: question.questionID, status: "accepted", answered_by: answeredBy }
      }))
      if (result.status === "accepted") yield* schedule(runID)
      return result
    }).pipe(Effect.uninterruptible),
    lineage: (runID, nodeID, sessionID) => Effect.sync(() => {
      // A child of a run whose directory is this project (a /start-work worktree) is served by this project's plugin
      // instance, while the run belongs to the project that started it; that run is its lineage too.
      const foreign = store.getRun(runID) ? undefined : store.getRun(runID, true)
      const candidate = foreign?.nodes.find((node) => node.definition.id === nodeID)
      const directory = candidate?.execution?.directory ?? candidate?.result?.provenance.execution?.directory ?? candidate?.definition.directory ?? foreign?.definition.directory
      const run = foreign ? (directory !== undefined && canonicalProject(directory) === project ? foreign : undefined) : store.getRun(runID)
      if (!run || run.definition.observed) return undefined
      const node = run.nodes.find((candidate) => candidate.definition.id === nodeID)
      if (node?.execution?.sessionID !== sessionID && node?.result?.provenance.execution?.sessionID !== sessionID) return undefined
      return run.authorizedPlan ? { ...run, atlasPlanDirectory: run.definition.directory ?? store.ownerProject(runID) } : run
    }),
    create: (input, ownerSessionID, authorizedPlan) => Effect.gen(function* () {
      const definition = yield* prepare(input)
      if (options.admit) yield* options.admit(ownerSessionID, definition, authorizedPlan)
      const createdAt = now()
      const runID = randomUUID()
      const fingerprints = fingerprintNodes(definition)
      const run: DagRunRecord = { runID, ownerSessionID, ...(authorizedPlan ? { authorizedPlan, authorizedAtlasNodes: Object.fromEntries(definition.nodes.filter((node) => node.agent === "atlas").map((node) => [node.id, nodeFingerprint(node)])) } : {}), name: definition.name, definition, fingerprint: graphFingerprint(definition), generation: 1, status: "running", nodes: definition.nodes.map((node) => ({ definition: node, fingerprint: fingerprints.get(node.id)!, status: "pending", attempt: 0, createdAt, updatedAt: createdAt })), createdAt, updatedAt: createdAt }
      createWithEvents(run, [{ type: "run.started" }])
      yield* schedule(runID)
      return yield* current(runID)
    }),
    list: (ownerSessionID, listing) => Effect.sync(() => {
      const runs = store.listRuns(ownerSessionID, listing)
      return listing?.includeQuestions === false ? runs : runs.map((run) => showQuestions(run))
    }),
    countRuns: (ownerSessionID) => Effect.sync(() => store.countRuns(ownerSessionID)),
    // A run left `running` by a location that is no longer loaded has nobody to finish it, so it does not count.
    ownerRunning: (ownerSessionID) => Effect.sync(() => !closed && store.runningProjects(ownerSessionID)
      .some((owner) => owner === project || sharedControllers.has(JSON.stringify([databasePath, owner])))),
    viewRun: (runID, ownerSessionID) => owned(runID, ownerSessionID).pipe(
      Effect.map((run) => showQuestions(run)),
      Effect.catch(() => Effect.succeed(undefined)),
    ),
    snapshot: (runID, ownerSessionID) => owned(runID, ownerSessionID).pipe(Effect.map((run) => {
      const questions = store.questions(runID)
      return { run: showQuestions(run, questions), events: store.events(runID), steering: store.steering(runID), notices: store.notices(runID), questions }
    })),
    node: (runID, ownerSessionID, nodeID) => owned(runID, ownerSessionID).pipe(Effect.flatMap((run) => {
      const record = showQuestions(run).nodes.find((candidate) => candidate.definition.id === nodeID)
      return record ? Effect.succeed(record) : Effect.fail(new DagValidationError(`Unknown DAG node: ${nodeID}`))
    })),
    // The waiter is registered and its removal installed with interruption masked: a caller that stops waiting,
    // even the moment it registered, leaves nothing behind for a run that may never finish.
    wait: (runID, ownerSessionID) => Effect.uninterruptibleMask((restore) => Effect.gen(function* () {
      const run = yield* owned(runID, ownerSessionID)
      if (terminal(run.status)) return run
      const waiter = yield* Deferred.make<DagRunRecord>()
      const set = waiters.get(runID) ?? new Set<Deferred.Deferred<DagRunRecord>>()
      set.add(waiter); waiters.set(runID, set)
      return yield* restore(Deferred.await(waiter)).pipe(Effect.ensuring(Effect.sync(() => {
        set.delete(waiter)
        if (set.size === 0 && waiters.get(runID) === set) waiters.delete(runID)
      })))
    })),
    cancel: (runID, ownerSessionID, expectedGeneration) => operating(runID, locked(runID, Effect.gen(function* () {
      const committed = yield* questionWrite(() => {
        if (closed) throw new DagValidationError("Iolaus DAG controller closed")
        const live = store.getRun(runID)
        if (!live || live.ownerSessionID !== ownerSessionID) throw new DagValidationError("No matching Flow belongs to this session")
        if (expectedGeneration !== undefined && live.generation !== expectedGeneration) throw new DagValidationError("DAG generation has changed")
        if (terminal(live.status)) return { run: live, refs: [] }
        const cancellable = ["pending", "ready", "starting", "running", "needs_retry", "waiting_approval", "waiting_input"]
        const refs = live.nodes.flatMap((node) => node.execution && ["starting", "running", "waiting_input"].includes(node.status) ? [{ node, ref: node.execution }] : [])
        const questions = store.questions(runID).filter(activeQuestion).map((previous): QuestionMutation => ({ previous, next: { ...previous, phase: "cancelled" } }))
        const run: DagRunRecord = { ...live, status: "cancelled", updatedAt: now(), nodes: live.nodes.map((node) => cancellable.includes(node.status)
          ? { ...node, status: "cancelled", ...(node.recovery ? { recovery: closedRecovery(node.recovery) } : {}), updatedAt: now() } : node) }
        event(run, "run.cancelled", undefined, undefined, questions)
        return { run, refs }
      })
      const cancelledSessions = new Set<string>()
      for (const { node, ref } of committed.refs) {
        if (cancelledSessions.has(ref.sessionID)) continue
        cancelledSessions.add(ref.sessionID)
        const stopped = yield* Effect.exit(runner.cancel(ref))
        if (Exit.isFailure(stopped)) cancelFailed(runID, node, ref, stopped.cause)
      }
      const run = store.getRun(runID)!
      notify(run)
      return run
    }))),
    retry: (runID, ownerSessionID, nodeID, expectedGeneration) => Effect.gen(function* () {
      yield* operating(runID, locked(runID, Effect.gen(function* () {
      const authorized = yield* owned(runID, ownerSessionID)
      yield* schedulable(authorized)
      yield* checkAtlas(authorized, authorized.definition)
      if (options.admit) yield* options.admit(ownerSessionID, authorized.definition, authorized.authorizedPlan)
      yield* questionWrite(() => {
      let run = writable(runID, ownerSessionID, expectedGeneration ?? authorized.generation)
      if (run.generation !== authorized.generation) throw new DagValidationError("DAG generation has changed")
      if (nodeID !== undefined && !run.nodes.some((node) => node.definition.id === nodeID)) throw new DagValidationError(`Unknown DAG node: ${nodeID}`)
      if (!terminal(run.status) && !run.nodes.some((node) => node.status === "needs_retry" || node.status === "interrupted")) throw new DagValidationError("Retry requires a terminal run or a node needing retry")
      // Without a node id: whatever did not finish, which for a cancelled run is what the cancel stopped.
      const unfinished = (node: DagNodeRecord) => node.status === "failed" || node.status === "interrupted" || node.status === "needs_retry" || (run.status === "cancelled" && node.status === "cancelled")
      const selected = nodeID !== undefined ? new Set([nodeID]) : new Set(run.nodes.filter(unfinished).map((node) => node.definition.id))
      if (!selected.size) {
        const exhausted = loopExhausted(run)
        if (exhausted?.stopReason === "judge_stopped") throw new DagValidationError(`Nothing to retry: continuation judge (${exhausted.judgeNodeID}) stopped the review loop after round ${exhausted.rounds} of ${exhausted.maxRounds}; rethink the approach or retry a specific node`)
        if (exhausted?.stopReason === "same_failure_signature") throw new DagValidationError("Nothing to retry: consecutive reviews repeat the same blockers; rethink the approach or retry a specific node")
        if (exhausted) throw new DagValidationError(`Nothing to retry: review loop reached its ${exhausted.maxRounds}-round limit without passing; rethink the approach or retry a specific node`)
        throw new DagValidationError("Nothing to retry: no node of this run failed, was interrupted or was cancelled")
      }
      // Whatever ran on a retried node's previous result is stale, so everything downstream of it runs again too.
      for (let grew = true; grew;) {
        grew = false
        for (const node of run.nodes) {
          if (selected.has(node.definition.id) || !node.definition.dependsOn.some((id) => selected.has(id))) continue
          selected.add(node.definition.id); grew = true
        }
      }
      if (run.nodes.some((node) => selected.has(node.definition.id) && (node.status === "starting" || node.status === "running"))) throw new DagValidationError("Cannot retry a live execution")
      // Fix rounds grown for a review that runs again answered a verdict that no longer exists; its new verdict decides.
      const shrunk = shrinkLoop(run.definition, selected)
      const definition = shrunk ? prepareStored(shrunk, { maxLoopRounds: Math.max(MAX_LOOP_ROUNDS, run.definition.loop?.maxRounds ?? MAX_LOOP_ROUNDS) }) : run.definition
      const kept = new Set(definition.nodes.map((node) => node.id))
      // A restarted node runs in a fresh session, which would not have the supplements an earlier execution of it was
      // given: any steering in the node's history refuses the retry, whichever execution finished it.
      const restarted = (node: DagNodeRecord) => kept.has(node.definition.id) && (selected.has(node.definition.id) || node.status === "blocked")
      const steered = new Set(store.steering(runID).map((request) => request.nodeID))
      // A dropped review round may be grown again under the same ID. Dropping it must not bypass the replay guard.
      const invalidated = (node: DagNodeRecord) => selected.has(node.definition.id) || restarted(node)
      if (store.questions(runID).some((item) => (activeQuestion(item) || item.phase === "unresolved" || item.answer !== undefined)
        && run.nodes.some((node) => node.definition.id === item.nodeID && invalidated(node)))) throw new DagValidationError("Cannot retry a node with pending, answered, or unresolved Flow input. Create a new Flow with complete context.")
      if (run.nodes.some((node) => invalidated(node) && steered.has(node.definition.id))) throw new DagValidationError("Cannot retry a steered execution: reconcile its delivery or create a new flow with the complete task")
      if (run.nodes.some((node) => invalidated(node) && node.runtime?.initial === "unresolved")) throw new DagValidationError("Initial prompt admission is unresolved; refusing to replay the original task")
      if (run.nodes.some((node) => invalidated(node) && node.runtime?.claimNudge?.phase === "unresolved")) throw new DagValidationError("Claim nudge admission is unresolved; refusing to replay")
      // Blocked nodes return to pending too; the frontier blocks them again if another dependency still failed.
      // A retried node starts again from its planned model chain; an escalated node stays on its escalation lane.
      const planned = new Map(definition.nodes.map((node) => [node.id, node]))
      const fingerprints = shrunk ? fingerprintNodes(definition) : undefined
      // An explicit retry is a fresh session: it continues nothing, and a spent rescue stays spent.
      const restart = (node: DagNodeRecord): DagNodeDefinition => {
        const original = planned.get(node.definition.id)
        if (original && original.agent === node.definition.agent) return original
        const rescue = node.recovery?.rescue
        return rescue && normalizedModel(node.definition.model ?? "") === rescue.model ? rescue.preRescueDefinition : node.definition
      }
      // A restarted node keeps nothing of its earlier run: a result left on it would be read as current if it is skipped this time.
      run = { ...run, definition, ...(shrunk ? { fingerprint: graphFingerprint(definition) } : {}), generation: run.generation + 1, status: "running", updatedAt: now(),
        nodes: run.nodes.filter((node) => kept.has(node.definition.id)).map((node) => restarted(node)
          ? { ...node, definition: restart(node), ...(fingerprints ? { fingerprint: fingerprints.get(node.definition.id)! } : {}), ...(node.recovery ? { recovery: { ...closedRecovery(node.recovery)!, failedModels: [] } } : {}),
              status: "pending", error: undefined, execution: undefined, result: undefined, runtime: undefined, updatedAt: now() } : node) }
      event(run, "node.retrying", nodeID)
      })
      })))
      yield* schedule(runID)
      return yield* current(runID)
    }),
    resume: (runID, ownerSessionID) => controller.retry(runID, ownerSessionID),
    approve: (runID, ownerSessionID, nodeID, note, expectedGeneration) => Effect.gen(function* () {
      yield* locked(runID, questionWrite(() => {
        const run = writable(runID, ownerSessionID, expectedGeneration)
        const gate = gateNode(run, nodeID)
        const payload: JsonValue = { decision: "approved", ...(note === undefined ? {} : { note }) }
        const envelope: DagResultEnvelope = { runID, nodeID, generation: run.generation, attempt: gate.attempt, status: "completed", payload, provenance: { parentNodeIDs: gate.definition.dependsOn, agent: "human", model: "gate" }, createdAt: now() }
        const updated = updateNode(run, nodeID, (value) => ({ ...value, status: "completed", result: envelope, error: undefined, updatedAt: now() }))
        commitStatus(updated, [{ type: "node.approved", nodeID, payload }])
      }))
      yield* schedule(runID)
      return yield* current(runID)
    }),
    reject: (runID, ownerSessionID, nodeID, note, expectedGeneration) => locked(runID, questionWrite(() => {
      const run = writable(runID, ownerSessionID, expectedGeneration)
      gateNode(run, nodeID)
      const message = note?.trim() ? `Rejected by approver: ${note.trim()}` : "Rejected by approver"
      let updated = updateNode(run, nodeID, (value) => ({ ...value, status: "failed", error: message, updatedAt: now() }))
      const events: RunEvent[] = [{ type: "node.rejected", nodeID, payload: { decision: "rejected", ...(note === undefined ? {} : { note }) } }]
      // Everything downstream of the rejected gate is blocked, not only its direct dependents: a node left pending keeps the run open forever.
      const records = new Map(updated.nodes.map((node) => [node.definition.id, node]))
      for (let settled = false; !settled;) {
        settled = true
        for (const node of updated.nodes) {
          if (node.status !== "pending" && node.status !== "needs_retry") continue
          if (dependencyState(node.definition, records) !== "blocked") continue
          updated = updateNode(updated, node.definition.id, (value) => ({ ...value, status: "blocked", error: "A dependency did not complete successfully", updatedAt: now() }))
          events.push({ type: "node.blocked", nodeID: node.definition.id })
          records.set(node.definition.id, updated.nodes.find((candidate) => candidate.definition.id === node.definition.id)!)
          settled = false
        }
      }
      return commitStatus(updated, events)
    })),
    amend: (runID, ownerSessionID, input) => Effect.gen(function* () {
      yield* operating(runID, locked(runID, Effect.gen(function* () {
      const authorized = yield* owned(runID, ownerSessionID)
      yield* schedulable(authorized)
      const definition = yield* prepare(input)
      yield* checkAtlas(authorized, definition)
      if (options.admit) yield* options.admit(ownerSessionID, definition, authorized.authorizedPlan)
      yield* questionWrite(() => {
      const previous = writable(runID, ownerSessionID, authorized.generation)
      if (activeCount(previous) > 0) throw new DagValidationError("Cannot amend while live executions exist")
       if (previous.nodes.some((node) => node.runtime?.initial === "unresolved")) throw new DagValidationError("Cannot amend with unresolved initial prompt admission")
       if (previous.nodes.some((node) => node.runtime?.claimNudge?.phase === "unresolved")) throw new DagValidationError("Cannot amend with unresolved claim nudge admission")
      if (store.steering(runID).some((request) => request.state !== "delivered")) throw new DagValidationError("Cannot amend with unresolved steering deliveries")
      const questions = store.questions(runID)
      if (questions.some((item) => activeQuestion(item) || item.phase === "unresolved")) throw new DagValidationError("Cannot amend with pending or unresolved Flow questions")
      const previousByID = new Map(previous.nodes.map((node) => [node.definition.id, node]))
      const fingerprints = fingerprintNodes(definition)
      const affected = new Set([...store.steering(runID).map((request) => request.nodeID), ...questions.filter((item) => item.answer !== undefined).map((item) => item.nodeID)])
      let changed = true
      while (changed) {
        changed = false
        for (const node of [...previous.definition.nodes, ...definition.nodes]) {
          if (!affected.has(node.id) && node.dependsOn.some((id) => affected.has(id))) { affected.add(node.id); changed = true }
        }
      }
      // A result produced in another directory is not this run's result.
      const moved = previous.definition.directory !== definition.directory
      const nextNodes = definition.nodes.map((node) => {
        const old = previousByID.get(node.id)
        const same = old && !moved && !affected.has(node.id) && old.fingerprint === fingerprints.get(node.id) && (old.status === "completed" || old.status === "reused")
        // A removed and re-added node keeps its spent rescue; an amended node continues nothing.
        const recovery = closedRecovery(old?.recovery ?? store.recovery(runID, node.id))
        return { definition: node, fingerprint: fingerprints.get(node.id)!, status: same ? "reused" as const : "pending" as const, attempt: same ? old.attempt : 0, ...(recovery ? { recovery } : {}), ...(same && old.result ? { result: old.result } : {}), createdAt: old?.createdAt ?? now(), updatedAt: now() }
      })
      const next: DagRunRecord = { ...previous, definition, fingerprint: graphFingerprint(definition), generation: previous.generation + 1, status: "running", nodes: nextNodes, updatedAt: now() }
      save(next)
      })
      })))
      yield* schedule(runID)
      return yield* current(runID)
    }),
    steer: (runID, ownerSessionID, nodeID, text, requestID) => Effect.gen(function* () {
      if (!text.trim() || !requestID.trim()) return yield* Effect.fail(new DagValidationError("text and request_id are required"))
      const reserved = yield* locked(runID, Effect.gen(function* () {
        const run = yield* owned(runID, ownerSessionID)
        const previous = store.steering(runID).find((request) => request.requestID === requestID)
        if (previous) {
          if (previous.nodeID !== nodeID || previous.text !== text) return yield* Effect.fail(new DagValidationError("request_id already identifies a different steering request"))
          const node = run.nodes.find((value) => value.definition.id === nodeID)
          if (!node) return yield* Effect.fail(new DagValidationError("The steering target was removed"))
          yield* authorizeSteer(run, node)
          return { request: previous, fresh: false } as const
        }
        const node = yield* steeringNode(run, nodeID)
        return yield* questionWrite(() => {
          const latest = writable(runID, ownerSessionID, run.generation)
          const existing = store.steering(runID).find((request) => request.requestID === requestID)
          if (existing) {
            if (existing.nodeID !== nodeID || existing.text !== text) throw new DagValidationError("request_id already identifies a different steering request")
            return { request: existing, fresh: false } as const
          }
          const live = activeExecution(latest, node)
          if (live?.status !== "running" || live.runtime?.initial !== "admitted" || questionFor(runID, live)) throw new DagValidationError("Steering execution changed before reservation")
          if (executionRequests(runID, live).some((request) => request.state === "unresolved")) throw new DagValidationError("Steering delivery is unresolved; no additional input can be admitted")
          const revision = live.runtime.inputRevision + 1
          const request: DagSteerRequest = { runID, nodeID, requestID, text, execution: live.execution!, generation: latest.generation, revision, messageID: `msg_${randomUUID().replaceAll("-", "")}`, state: "reserved", createdAt: now() }
          const next = updateNode(latest, nodeID, (value) => ({ ...value, runtime: { ...value.runtime!, inputRevision: revision } }))
          store.saveRun(next, [], [request])
          return { request, node: live, fresh: true } as const
        })
      }))
      if (!reserved.fresh) return reserved.request
      return yield* operating(runID, Effect.gen(function* () {
        const request = reserved.request
        const admission = yield* Effect.exit(Effect.gen(function* () {
          yield* locked(runID, Effect.gen(function* () {
            const run = yield* owned(runID, ownerSessionID)
            yield* steeringNode(run, nodeID)
            const latest = yield* owned(runID, ownerSessionID)
            const node = steeringTarget(latest, reserved.node, request)
            if (!node || questionFor(runID, node) || !executionRequests(runID, node).some((item) => item.requestID === requestID && item.state === "reserved"))
              return yield* Effect.fail(new DagValidationError("Steering execution changed before admission"))
          }))
          return yield* runner.steer!(request.execution, request).pipe(Effect.mapError((error) => new DagValidationError(error.message)))
        }))
        const finalized = yield* locked(runID, Effect.gen(function* () {
          const run = yield* owned(runID, ownerSessionID)
          const checked = yield* Effect.exit(steeringNode(run, nodeID))
          return yield* questionWrite(() => {
            const latest = writable(runID, ownerSessionID)
            const saved = store.steering(runID).find((item) => item.requestID === requestID)!
            if (saved.state !== "reserved") return { request: saved }
            const node = steeringTarget(latest, reserved.node, request)
            const error = Exit.isFailure(admission) ? errorMessage(Cause.squash(admission.cause))
              : Exit.isFailure(checked) ? errorMessage(Cause.squash(checked.cause))
              : !node || questionFor(runID, node) ? "Steering execution changed during admission" : undefined
            const updated: DagSteerRequest = { ...saved, state: error ? "unresolved" : "admitted", ...(Exit.isSuccess(admission) ? { receipt: admission.value } : {}), ...(error ? { error } : {}) }
            commitEvents(latest, [{ type: "node.steering", nodeID, payload: { requestID, state: updated.state, ...(error ? { error } : {}) } }], [], false, [updated])
            return { request: updated, node }
          })
        }))
        if (finalized.node) {
          if (finalized.request.state === "unresolved") {
            yield* runner.cancel(request.execution).pipe(Effect.catch((error) => Effect.sync(() => trace("iolaus.dag.steering.cancel-failed", { runID, nodeID, error: error.message }))))
            yield* interrupt(runID, finalized.node, `Steering delivery unresolved: ${finalized.request.error}`)
            yield* schedule(runID)
          } else if (finalized.node.runtime?.inputRevision === request.revision) {
            const node = finalized.node
            const requests = executionRequests(runID, node)
            yield* Effect.forkIn(Effect.gen(function* () {
              const outcome = yield* Effect.exit(runner.wait(request.execution, requests).pipe(Effect.map((result) => ({ ref: request.execution, payload: result.payload }))))
              yield* finish(runID, nodeID, node, outcome)
            }), scope)
          }
        }
        return finalized.request
      }))
    }).pipe((dispatch) => Effect.uninterruptibleMask((restore) => Effect.gen(function* () {
      const fiber = yield* Effect.forkIn(restore(dispatch), scope)
      return yield* restore(Fiber.join(fiber))
    }))),
    // These writes are synchronous in this controller and retry revisions changed by another connection.
    observe: (input) => Effect.sync(() => retryConflict(() => {
      const at = now()
      const batch = input.batch ?? { kind: "call" as const, id: randomUUID() }
      const run = input.runID ? store.getRun(input.runID) : store.observedRun(input.ownerSessionID, batch)
      if (input.runID && (!run?.definition.observed || run.ownerSessionID !== input.ownerSessionID)) throw new Error("Unknown observed batch")
      if (input.parentNodeID && !run?.nodes.some((node) => node.definition.id === input.parentNodeID)) throw new Error("Parent must belong to the observed batch")
      const nodeID = `${(run?.nodes.length ?? 0) + 1}-${slug(input.title)}`
      const definition: DagNodeDefinition = { id: nodeID, title: input.title, agent: input.agent, ...(input.model ? { model: input.model } : {}), prompt: input.prompt, dependsOn: input.parentNodeID ? [input.parentNodeID] : [] }
      const record: DagNodeRecord = { definition, fingerprint: nodeFingerprint(definition), status: "running", attempt: 1, ...(input.sessionID ? { execution: { nodeID, attempt: 1, sessionID: input.sessionID, ...(input.directory ? { directory: input.directory } : {}) } } : {}), createdAt: at, updatedAt: at }
      if (!run) {
        const created: DagDefinition = { name: "Subagent calls", observed: true, observedBatch: batch, nodes: [definition] }
        const next: DagRunRecord = { runID: randomUUID(), ownerSessionID: input.ownerSessionID, name: created.name, definition: created, fingerprint: graphFingerprint(created), generation: 1, status: "running", nodes: [record], createdAt: at, updatedAt: at }
        createWithEvents(next, [{ type: "run.started" }, { type: "node.started", nodeID }])
        return { runID: next.runID, nodeID }
      }
      const grown: DagDefinition = { ...run.definition, nodes: [...run.definition.nodes, definition] }
      const next: DagRunRecord = { ...run, definition: grown, fingerprint: graphFingerprint(grown), status: "running", nodes: [...run.nodes, record], updatedAt: at }
      event(next, "node.started", nodeID)
      return { runID: run.runID, nodeID }
    })),
    observed: (runID, nodeID, update) => Effect.sync(() => observed(runID, nodeID, update)),
    observedChild: (sessionID) => Effect.sync(() => {
      const found = store.observedNode(sessionID)
      return found ? { runID: found.runID, nodeID: found.nodeID, owner: found.ownerSessionID } : undefined
    }),
    close: Effect.sync(() => {
      if (closed) return
      closed = true
      Effect.runFork(Scope.close(scope, Exit.void))
      for (const set of waiters.values()) for (const waiter of set) Deferred.doneUnsafe(waiter, Exit.fail(new DagValidationError("Iolaus DAG controller closed")) as never)
      waiters.clear()
      store.close()
    }),
  }
  function observed(runID: string, nodeID: string, update: DagObservedUpdate, expected?: DagNodeRecord): void {
    retryConflict(() => {
      const run = store.getRun(runID)
      const node = run?.nodes.find((candidate) => candidate.definition.id === nodeID)
      if (!run || !node || !run.definition.observed) return
      if (expected && (node.status !== expected.status || !sameExecution(node, expected))) return
      if (update.status === "running" && update.woke && (node.status !== "completed" || run.status === "cancelled")) return
      const at = now()
      // A child's settle can arrive twice (its idle event and the tool result); the first one wins, a later one only fills a missing model.
      if (update.status !== "running" && node.status !== "running") {
        if (update.status !== "completed" || !update.model || node.definition.model) return
        const definition = { ...node.definition, model: update.model }
        const patched: DagRunRecord = { ...run, definition: { ...run.definition, nodes: run.definition.nodes.map((candidate) => candidate.id === nodeID ? definition : candidate) },
          nodes: run.nodes.map((candidate) => candidate.definition.id === nodeID ? { ...candidate, definition, updatedAt: at } : candidate), updatedAt: at }
        save(patched)
        return
      }
      let next: DagNodeRecord
      if (update.status === "running") {
        const sessionID = update.sessionID ?? node.execution?.sessionID
        const execution = sessionID && (update.sessionID || update.directory)
          ? { ...node.execution, nodeID, attempt: node.attempt, sessionID, ...(update.directory ? { directory: update.directory } : {}) }
          : node.execution
        const definition = update.model && !node.definition.model ? { ...node.definition, model: update.model } : node.definition
        if (node.status === "running") {
          if (execution === node.execution && definition === node.definition) return
          next = { ...node, definition, ...(execution ? { execution } : {}), updatedAt: at }
        } else {
          const attempt = node.attempt + 1
          next = { ...node, definition, status: "running", attempt, error: undefined, ...(execution ? { execution: { ...execution, attempt } } : {}), updatedAt: at }
        }
      } else if (update.status === "completed") {
        const model = node.definition.model ?? update.model
        const result: DagResultEnvelope = { runID, nodeID, generation: run.generation, attempt: node.attempt, status: "completed", payload: { text: update.text }, provenance: { parentNodeIDs: node.definition.dependsOn, ...(node.execution ? { execution: node.execution } : {}), agent: node.definition.agent ?? "", model: model ?? "" }, createdAt: at }
        next = { ...node, ...(model && !node.definition.model ? { definition: { ...node.definition, model } } : {}), status: "completed", result, error: undefined, updatedAt: at }
      } else next = { ...node, status: update.status, error: update.error, updatedAt: at }
      const nodes = run.nodes.map((candidate) => candidate.definition.id === nodeID ? next : candidate)
      const definitionNodes = next.definition === node.definition ? run.definition.nodes : run.definition.nodes.map((candidate) => candidate.id === nodeID ? next.definition : candidate)
      const active = nodes.some((candidate) => candidate.status === "running")
      const status: DagRunRecord["status"] = active ? "running" : run.status === "cancelled" ? "cancelled"
        : nodes.some((candidate) => candidate.status === "failed" || candidate.status === "interrupted") ? "failed" : "completed"
      const definition = definitionNodes === run.definition.nodes ? run.definition : { ...run.definition, nodes: definitionNodes }
      const updated: DagRunRecord = { ...run, definition, nodes, status, updatedAt: at }
      const events: RunEvent[] = [{ type: update.status === "running" ? "node.started" : update.status === "completed" ? "node.completed" : "node.failed", nodeID,
        payload: update.status === "completed" ? { text: update.text } : update.status === "running" ? undefined : { message: update.error, status: update.status } }]
      if (status !== run.status && (status === "completed" || status === "failed")) events.push({ type: `run.${status}` })
      commitEvents(updated, events, [])
      notify(updated)
    })
  }
  const shared: SharedController = { controller, refs: 1 }
  sharedControllers.set(key, shared)
  if (options.notifier) Effect.runFork(Effect.forkIn(Effect.andThen(options.recoveryReady ?? Effect.void,
    Effect.suspend(() => Effect.forEach(store.undeliveredNotices(), (notice) => deliverNotice(notice.eventID), { discard: true }))), scope))
  // Read now, recovered later: a run created while recovery waits is this controller's own live work, not a stray,
   // and recovery only reattaches the executions already present in this startup snapshot.
  const open = store.listRuns(undefined, { open: true })
  Effect.runFork(Effect.forkIn(Effect.andThen(options.recoveryReady ?? Effect.void, Effect.forEach(open, recover, { discard: true })), scope))
  return { ...controller, close: Effect.sync(() => releaseSharedController(key, shared)) }
}

function releaseSharedController(path: string, shared: SharedController): void {
  shared.refs -= 1
  if (shared.refs > 0) return
  if (sharedControllers.get(path) === shared) sharedControllers.delete(path)
  Effect.runSync(shared.controller.close)
}

export { fingerprint }
