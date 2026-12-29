import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { Cause, Deferred, Effect, Exit, Scope } from "effect"
import { DagRunnerError, DagValidationError, errorMessage } from "./errors"
import { clearInferredSessionReuse, isGate, resolveDefaultSessionReuse, validateDefinition } from "./graph"
import { classifyReview, growLoop, isReviewRole, loopExhausted, loopState, MAX_LOOP_ROUNDS, shrinkLoop } from "./loop"
import { correctionPrompt, STRICT_REVIEW_MARKER, strictReviewText } from "./verdict"
import { fingerprint, fingerprintNodes, graphFingerprint, nodeFingerprint } from "./fingerprint"
import { initialMessageID, turnIdentity, type DagRunner, type SessionReservation } from "./runner"
import { managedReuseSource } from "./managed-reuse"
import { needsReviewBasis } from "./review-policy"
import { captureReviewBaseline, checkReviewSnapshot, isSnapshotReview, type ReviewSnapshotReader } from "./review-snapshot"
import { DagStore, sameRunRevision, type ListRunsOptions, type QuestionMutation, type RunEnrollment } from "./store"
import { controllerRegistry } from "./registry"
import { createObservedBatches } from "./observed"
import { createSteeringController } from "./steering-controller"
import { recoverRuns } from "./recovery"
import { createRunCommit, type RunEvent } from "./commit"
import { acceptGrowth, activeCount, advanceFrontier, blockDownstream, proposeGrowth, statusChange } from "./frontier"
import { activeExecution, activeQuestion, matchesQuestion, resumeQuestionNode as resumeQuestion, sameExecution, terminal, updateNode as changeNode } from "./execution-state"
import { buildInputs } from "./inputs"
import { closedRecovery, decideSettlement, executionRequests as requestsForExecution, replayRestrictions, replyText, ESCALATE_LINE, type RescueLookup, type SettlementOutcome } from "./settlement"
import { createKeyedLock } from "../shared/keyed-lock"
import { assertPlanPath, HIDDEN_PLANS, planRoot, planSlug } from "../config/plan-root"
import { resolveDirectories, type DagReference } from "./directory"
import type { DagNotifier } from "./notices"
import { normalizedModel } from "./rescue"
import { buildClaimReceiptNudge, detectPassedClaims, evaluateReceipts, type ReceiptStore } from "./receipts"
import type { ClaimReceiptMode } from "../config/options"
import { gitSnapshot } from "./git-snapshot"
import { nodeWorktree } from "./worktree"
import { resolveBasePins } from "./base-pins"
import { BaselineBatch } from "../homerepo/baseline"
import type { HomeRepoRepositoryConfig } from "../config/options"
import { HomeRepoStore } from "../state/home-repo-store"
import { SESSION_MOVE_TOOL } from "../host/session-tools"
import type { DagAsk, DagChildIdentity, DagDefinition, DagEvent, DagExecutionRef, DagNodeDefinition, DagNodeRecord, DagObservedStart, DagObservedUpdate, DagPlanTargets, DagQuestion, DagReply, DagResultEnvelope, DagRunRecord, DagSnapshot, DagSteerRequest, DagTurnIdentity, JsonValue, PlanTargetManifest } from "./types"

export { DagValidationError }
export { buildInputs, conditionSource, resolveInputs } from "./inputs"
export { replyText, ESCALATE_LINE } from "./settlement"

export type DagLineage = DagRunRecord & { readonly atlasPlanDirectory?: string; readonly atlasNodeID?: string; readonly authorizedTargets?: readonly PlanTargetManifest[] }
export type SessionAssignment = Omit<DagChildIdentity, "sessionID"> & { readonly agent: string; readonly attempt: number; readonly review: boolean }

/**
 * Every operation is an Effect. Failures are typed (`DagValidationError`); node
 * execution failures never escape, they become node retry/failure state.
 */
export interface DagController {
  readonly sessionAssignment: (sessionID: string, local: boolean, runHint?: string) => SessionAssignment | "retired" | undefined
  planTargets?(runID: string): readonly PlanTargetManifest[]
  readonly lineage: (runID: string, nodeID: string, sessionID: string) => Effect.Effect<DagLineage | undefined>
  /** When a caller message is supplied, also require proof it follows all admitted inputs. */
  readonly activeChild: (identity: DagChildIdentity, callerMessageID?: string) => Effect.Effect<{ run: DagRunRecord; node: DagNodeRecord; ownerProject: string; owned: boolean; directoryDrift?: string; canEscalate?: boolean } | undefined>
  readonly recordTurnDelivery: (identity: DagChildIdentity, messageID: string, deliveredAt: number) => Effect.Effect<void>
  readonly turnDeliveredAt: (turn: DagTurnIdentity) => number | undefined
  readonly ask: (input: DagAsk) => Effect.Effect<DagQuestion, DagValidationError>
  readonly guardChildTool: (identity: DagChildIdentity, messageID: string, tool: string, callID: string) => Effect.Effect<void, DagValidationError>
  readonly reply: (runID: string, ownerSessionID: string, nodeID: string, answer: string, answeredBy: "owner" | "user", questionID?: string, generation?: number) => Effect.Effect<DagReply, DagValidationError>
  readonly create: (definition: DagDefinition, ownerSessionID: string, authorizedPlan?: string, planTargets?: DagPlanTargets, enroll?: RunEnrollment) => Effect.Effect<DagRunRecord, DagValidationError>
  /** Newest first. `open` leaves out finished runs; `limit` bounds how much history is read. */
  readonly list: (ownerSessionID?: string, options?: ListRunsOptions & { readonly includeQuestions?: boolean }) => Effect.Effect<readonly DagRunRecord[]>
  readonly countRuns: (ownerSessionID: string) => Effect.Effect<number>
  /**
   * Whether this session owns a scheduled run that is running under a live controller of this process, in this
   * project or another: a session moved to another worktree still owns the flow it started. Only the fact, no content.
   */
  readonly ownerRunning: (ownerSessionID: string) => Effect.Effect<boolean>
  readonly viewRun: (runID: string, ownerSessionID: string) => Effect.Effect<DagRunRecord | undefined>
  readonly recentNodeEvents: (run: DagRunRecord) => ReturnType<DagStore["recentNodeEvents"]>
  readonly snapshot: (runID: string, ownerSessionID: string) => Effect.Effect<DagSnapshot, DagValidationError>
  readonly node: (runID: string, ownerSessionID: string, nodeID: string) => Effect.Effect<DagNodeRecord, DagValidationError>
  readonly wait: (runID: string, ownerSessionID: string) => Effect.Effect<DagRunRecord, DagValidationError>
  readonly cancel: (runID: string, ownerSessionID: string, expectedGeneration?: number) => Effect.Effect<DagRunRecord, DagValidationError>
  readonly retry: (runID: string, ownerSessionID: string, nodeID?: string, expectedGeneration?: number) => Effect.Effect<DagRunRecord, DagValidationError>
  readonly resume: (runID: string, ownerSessionID: string) => Effect.Effect<DagRunRecord, DagValidationError>
  readonly approve: (runID: string, ownerSessionID: string, nodeID: string, note?: string, expectedGeneration?: number, expectedAttempt?: number) => Effect.Effect<DagRunRecord, DagValidationError>
  readonly reject: (runID: string, ownerSessionID: string, nodeID: string, note?: string, expectedGeneration?: number, expectedAttempt?: number) => Effect.Effect<DagRunRecord, DagValidationError>
  readonly amend: (runID: string, ownerSessionID: string, definition: DagDefinition) => Effect.Effect<DagRunRecord, DagValidationError>
  readonly steer: (runID: string, ownerSessionID: string, nodeID: string, text: string, requestID: string) => Effect.Effect<DagSteerRequest, DagValidationError>
  /** Appends a native subagent call to its exact inherited run or owner-scoped batch. */
  readonly observe: (input: DagObservedStart) => Effect.Effect<{ readonly runID: string; readonly nodeID: string }>
  /** Moves an observed node to running again (a follow-up), or settles it. */
  readonly observed: (runID: string, nodeID: string, update: DagObservedUpdate) => Effect.Effect<void>
  /** The observed node a child session belongs to, read from the store so it survives a reload. */
  readonly observedChild: (sessionID: string) => Effect.Effect<{ readonly runID: string; readonly nodeID: string; readonly owner: string } | undefined>
  readonly observedProject: (owner: string, child: string) => Effect.Effect<string | undefined>
  readonly close: Effect.Effect<void>
}

export interface DagControllerOptions {
  readonly directory: string
  readonly databasePath?: string
  readonly homeRepoStore?: HomeRepoStore
  readonly baselineRepositories?: readonly HomeRepoRepositoryConfig[]
  readonly resolveRepositories?: (refs?: readonly DagReference[]) => Effect.Effect<readonly HomeRepoRepositoryConfig[], DagValidationError>
  readonly baselineAccess?: (owner: string) => Effect.Effect<(path: string) => boolean, DagValidationError>
  readonly verifyPlanTargets?: (plan: string, directory: string, targets: readonly PlanTargetManifest[], preparing?: boolean) => boolean
  readonly runner: DagRunner
  readonly pendingWork?: (sessionID: string) => readonly string[]
  /** Bind the host's creation event before the execution ref is committed. */
  readonly reserveSession?: (assignment: Omit<SessionAssignment, "directory">, existingID?: string) => SessionReservation
  readonly receiptStore?: Pick<ReceiptStore, "latestID" | "listAfter">
  readonly claimReceipt?: { readonly mode: ClaimReceiptMode; readonly maxNudges: number }
  readonly reviewSnapshot?: ReviewSnapshotReader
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
  readonly admitSteer?: (ownerSessionID: string, node: DagNodeRecord, managed?: boolean) => Effect.Effect<void, DagValidationError>
  readonly admitReply?: (run: DagRunRecord, node: DagNodeRecord) => Effect.Effect<void, DagValidationError>
  /** Whether a session's role permits an owner-model rescue (planning and plan-execution sessions do not). */
  readonly rescueRoleAllowed?: (sessionID: string) => Effect.Effect<boolean, DagValidationError>
  readonly reuseRoleAllowed?: (sourceSessionID: string, targetNode: DagNodeDefinition, run: DagRunRecord) => Effect.Effect<boolean, DagValidationError>
  readonly notifier?: DagNotifier
  /** Optional reporting convention for work turns, not a task edit or a review instruction. */
  readonly workReportHint?: (node: DagNodeDefinition) => string | undefined
  readonly maxParallel?: number
  readonly now?: () => number
  readonly trace?: (event: string, data?: Record<string, unknown>) => void
  readonly onEvent?: (event: DagEvent, ownerSessionID: string) => void | Promise<void> | Effect.Effect<void, unknown>
  readonly onManagedStop?: (ownerSessionID: string) => Effect.Effect<void, unknown>
}

function reuseSource(run: DagRunRecord, node: DagNodeRecord): DagExecutionRef | undefined {
  const records = new Map(run.nodes.map((entry) => [entry.definition.id, entry]))
  const source = typeof node.definition.sessionFrom === "string" ? records.get(node.definition.sessionFrom) : undefined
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
    return { ...node, model, modelFromLane: true as const, ...(fallbacks.length ? { fallbackModels: fallbacks } : {}) }
  })
  if (missing.length) throw new DagValidationError(`model_unavailable: no configured model for ${missing.join(", ")}; set model on the node or configure the lane in IOLAUS_HOME/iolaus.json`)
  return { ...definition, nodes }
}

/** Runs synchronous validation code as a typed Effect failure. */
function validated<A>(compute: () => A): Effect.Effect<A, DagValidationError> {
  return Effect.try({ try: compute, catch: (error) => error instanceof DagValidationError ? error : new DagValidationError(error instanceof Error ? error.message : String(error)) })
}

export function createDagController(options: DagControllerOptions): DagController {
  const registry = controllerRegistry(options.directory, options.databasePath)
  const { databasePath, project } = registry
  function checkPlanRoot(run: DagRunRecord, targets: readonly PlanTargetManifest[]) {
    if (!run.authorizedPlan) return
    const directory = run.definition.directory ?? project
    const root = planRoot(directory)
    if (!planSlug(run.authorizedPlan) || (targets.length ? targets.some((target) => (target.planRoot ?? HIDDEN_PLANS) !== root) : root !== HIDDEN_PLANS))
      throw new DagValidationError("The authorized /start-work plan root is no longer valid")
    assertPlanPath(directory, `${root}/${run.authorizedPlan}`)
  }
  const existing = registry.acquire(options.replaceExisting)
  if (existing) return existing
  const store = new DagStore(databasePath, project)
  let ownedHomeStore: HomeRepoStore | undefined
  const homeStore = () => options.homeRepoStore ?? (ownedHomeStore ??= new HomeRepoStore(databasePath))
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
    const definition = applyDefaultModels(clearInferredSessionReuse(input), options.defaultModel, options.fallbackModels)
    validateDefinition(definition, validation)
    const resolved = resolveDefaultSessionReuse(definition)
    validateDefinition(resolved, validation)
    return resolved
  }
  const prepare = (input: DagDefinition, owner: string, authorizedPlan?: string, validation?: { readonly maxLoopRounds?: number }, existingRun?: DagRunRecord, growth = false) => Effect.gen(function* () {
    const definition = yield* validated(() => prepareStored(input, validation))
    const routed = [definition, ...definition.nodes].some((target) => target.directory !== undefined || target.reference !== undefined)
    const references = routed && options.resolveReferences ? yield* options.resolveReferences() : []
    const resolved = yield* validated(() => resolveDirectories(definition, project, references, options.directoryAllowed))
    const worktrees = resolved.nodes.some(node => node.worktree)
    const policies = worktrees && !growth ? (options.resolveRepositories ? yield* options.resolveRepositories(routed ? references : undefined) : options.baselineRepositories) : undefined
    const configs = policies?.some(repo => repo.baseline) ? policies : undefined
    if (configs) {
      if (existingRun?.authorizedPlan) yield* checkAtlas(existingRun, resolved)
      if (options.admit) yield* options.admit(owner, resolved, authorizedPlan)
    }
    const sources = existingRun && store.worktreeSources(existingRun.runID)
    if (!sources?.size && !worktrees) return { definition: resolved, batch: undefined }
    const allowed = configs && options.baselineAccess ? yield* options.baselineAccess(owner) : undefined
    const batch = configs && new BaselineBatch(homeStore(), allowed)
    const pinned = yield* Effect.tryPromise({ try: () => resolveBasePins(resolved, project,
      existingRun && sources ? { run: existingRun, sources, store: homeStore(), growth } : undefined,
      configs && batch ? { configs, batch } : undefined),
      catch: error => error instanceof DagValidationError ? error : new DagValidationError(error instanceof Error ? error.message : String(error)) })
    return { definition: pinned, batch }
  })
  const syncAdmitted = (batch: BaselineBatch) => Effect.promise(() => batch.syncLocal().catch(() => trace("iolaus.baseline.sync-failed"))).pipe(Effect.uninterruptible)
  /** Per-run critical section. Each run has one permit, so state transitions never interleave. */
  const locked = <A, E>(runID: string, task: Effect.Effect<A, E>): Effect.Effect<A, E> => locks.withLock(runID, task)
  const operating = <A, E>(runID: string, task: Effect.Effect<A, E>): Effect.Effect<A, E> => locked(`operation:${runID}`, task)
  const owned = (runID: string, ownerSessionID: string): Effect.Effect<DagRunRecord, DagValidationError> => Effect.suspend(() => {
    if (closed) return Effect.fail(new DagValidationError("Iolaus DAG controller closed"))
    const run = store.getRun(runID)
    if (!run) return Effect.fail(new DagValidationError(`Unknown Iolaus DAG run: ${runID}`))
    if (run.ownerSessionID !== ownerSessionID) return Effect.fail(new DagValidationError("Iolaus DAG run belongs to another session"))
    return Effect.succeed(run)
  })
  const notifyWaiters = (run: DagRunRecord) => {
    if (!terminal(run.status)) return
    const pending = waiters.get(run.runID)
    if (!pending) return
    waiters.delete(run.runID)
    for (const waiter of pending) Deferred.doneUnsafe(waiter, Exit.succeed(run))
  }
  const commits = createRunCommit(store, { now, trace, onEvent: options.onEvent, notifier: options.notifier }, { scope, locked, closed: () => closed, notify: notifyWaiters })
  const { recompute: retryConflict, commitEvents, createWithEvents, event, save, notify } = commits
  const observedBatches = createObservedBatches(store, commits, { now, scope, reattach: (ref) => runner.reattach(ref), trace })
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

  const updateNode = (run: DagRunRecord, nodeID: string, update: (node: DagNodeRecord) => DagNodeRecord) => changeNode(run, nodeID, now(), update)

  const commitStatus = (run: DagRunRecord, events: readonly RunEvent[], questions: readonly QuestionMutation[] = [], steering: readonly DagSteerRequest[] = []): DagRunRecord =>
    commits.commit(statusChange({ run, events, questions, steering }, now()))

  /** Advances the dependency frontier: blocks, skips, gates and launches; returns the nodes to start. */
  const advance = (runID: string): DagNodeRecord[] | "growth" => {
    const at = now()
    const reservation = randomUUID()
    return commits.mutateRun<DagNodeRecord[] | "growth">(runID, (run) => {
      if (!run || closed) return { value: [] }
      const decision = advanceFrontier(run, { questions: store.questions(runID), maxParallel, at, reservation })
      return decision === "growth" ? { value: "growth" as const } : { value: decision.launches, change: decision.change }
    })
  }

  const schedule = (runID: string): Effect.Effect<void> => Effect.suspend(() => {
    if (closed) return Effect.void
    // A round the loop owes is grown before the frontier advances: advancing first would skip the tail (gate,
    // executor) on the failed verdict, and a skipped tail stays skipped when the growth rewires it. The frontier
    // re-checks under the lock, because another settlement can commit a FAIL between the two steps; it then defers
    // to another growth instead of advancing. A growth either lands, fails the run or loses to a newer generation,
    // so the passes end; the bound only keeps a defect from spinning.
    const pass = (attempt: number): Effect.Effect<DagNodeRecord[]> => growOwed(runID).pipe(
      Effect.andThen(locked(runID, Effect.sync(() => advance(runID)))),
      Effect.flatMap((result) => result !== "growth" ? Effect.succeed(result)
        : attempt < 8 ? pass(attempt + 1)
        : Effect.sync(() => { trace("iolaus.dag.growth-deferred", { runID }); return [] })))
    return pass(0).pipe(
      Effect.flatMap((launches) => Effect.forEach(launches, (node) => Effect.forkIn(Effect.interruptible(node.question ? continueQuestion(runID, node, node.question) : launch(runID, node)), scope), { discard: true })),
    )
  })

  const publishSettlement = (runID: string, node: DagNodeRecord, outcome: SettlementOutcome, ownerModel?: Exit.Exit<string, DagRunnerError>): RescueLookup | undefined => {
    const at = now()
    const decisionID = randomUUID()
    const text = Exit.isSuccess(outcome) ? replyText(outcome.value.payload) : undefined
    const model = node.definition.agent === "deep-low" && text !== undefined && ESCALATE_LINE.test(text) ? options.defaultModel?.("deep-high") : undefined
    const escalation = model ? { model, fallbacks: options.fallbackModels?.("deep-high") ?? [] } : undefined
    const laneModel = !node.definition.modelFromLane && node.definition.agent ? options.defaultModel?.(node.definition.agent) : undefined
    const laneFallback = laneModel ? { model: laneModel, fallbacks: options.fallbackModels?.(node.definition.agent!) ?? [] } : undefined
    return commits.mutateRun<RescueLookup | undefined>(runID, (run) => {
      const decision = run && decideSettlement(run, node, outcome, { at, decisionID, ownerModel, escalation, laneFallback,
        steering: store.steering(runID), questions: store.questions(runID), continues: runner.continues === true, rescue: options.rescue?.ownerModel === true })
      return { value: decision && "lookup" in decision ? decision.lookup : undefined, change: decision && "change" in decision ? decision.change : undefined }
    })
  }

  const settle = (runID: string, nodeID: string, node: DagNodeRecord, outcome: SettlementOutcome): Effect.Effect<void> =>
    locked(runID, Effect.gen(function* () {
      const current = store.getRun(runID)
      const live = activeExecution(current, node)
      if (!current || !live) return
      if (current.authorizedPlan && Exit.isSuccess(outcome)) {
        const checked = yield* Effect.exit(validated(() => checkPlanRoot(current, store.planTargets(runID))))
        if (Exit.isFailure(checked)) outcome = Exit.fail(new DagRunnerError({ message: errorMessage(Cause.squash(checked.cause)), nodeID, nonRetryable: true }))
      }
      const requests = executionRequests(runID, live)
      if (requests.some((request) => request.state === "reserved" || request.state === "unresolved")) return
      if (live.execution && runner.verify && (!live.runtime || live.runtime.initial === "admitted")) {
        const checked = yield* Effect.exit(runner.verify(live.execution))
        if (Exit.isFailure(checked)) outcome = Exit.failCause(checked.cause)
      }
      if (requests.length) {
        const checked = yield* Effect.exit(authorizeSteer(current, live))
        if (Exit.isFailure(checked)) outcome = Exit.fail(new DagRunnerError({ message: errorMessage(Cause.squash(checked.cause)), nodeID }))
      }
      const failed = Exit.isFailure(outcome) ? Cause.squash(outcome.cause) : undefined
      if (failed instanceof DagRunnerError && failed.modelDrift && live.execution && live.runtime?.initial === "admitted") {
        const stopped = yield* Effect.exit(runner.cancel(live.execution, current.definition.managed))
        if (current.definition.managed && Exit.isFailure(stopped)) markUnconfirmed(runID, live)
        if (Exit.isFailure(stopped)) outcome = Exit.fail(new DagRunnerError({ message: `Could not stop drifted session: ${errorMessage(Cause.squash(stopped.cause))}`, nodeID, nonRetryable: true }))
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
    let reservation: SessionReservation | undefined
    const execution = Effect.gen(function* () {
      // Atlas authorization covers the node as planned; a fallback model does not change what the node is.
      const planned = run.definition.nodes.find((candidate) => candidate.id === nodeID) ?? node.definition
      yield* checkAtlas(run, { ...run.definition, nodes: [planned] }).pipe(Effect.mapError((error) => new DagRunnerError({ message: error.message, nodeID, nonRetryable: true })))
      if (options.admit) yield* options.admit(run.ownerSessionID, { ...run.definition, nodes: [node.definition] }, run.authorizedPlan).pipe(
        Effect.mapError((error) => new DagRunnerError({ message: error.message, nodeID })))
      const continueFrom = node.recovery?.continueFrom
      const inputs = buildInputs(node, run)
      const previousWave = run.definition.managed && node.definition.worktree === false && node.definition.sessionFrom === undefined
        ? run.definition.managedPrevious : undefined
      const fromNodeID = previousWave ? nodeID : typeof node.definition.sessionFrom === "string" ? node.definition.sessionFrom : undefined
      const wantsReuse = fromNodeID !== undefined && node.attempt === 1 && !continueFrom
      const member = wantsReuse && previousWave ? managedReuseSource(store, project, run, node) : undefined
      let source = !wantsReuse ? undefined : previousWave ? member?.ref : reuseSource(run, node)
      let unavailable = false
      if (source && options.reuseRoleAllowed) {
        const allowed = yield* options.reuseRoleAllowed(source.sessionID, node.definition, run).pipe(Effect.orElseSucceed(() => false))
        if (!allowed) { source = undefined; unavailable = true }
      }
      if (member && source && (!runner.verify || !runner.verifyTurn || !(yield* runner.verifyTurn(source).pipe(Effect.orElseSucceed(() => false))))) {
        source = undefined
        unavailable = true
      }
      const planDirectory = run.authorizedPlan ? join(run.definition.directory ?? project, store.planTargets(runID)[0]?.planRoot ?? HIDDEN_PLANS, run.authorizedPlan) : undefined
      const base = node.definition.directory ?? run.definition.directory ?? project
      const targetDirectory = source && node.definition.worktree ? nodeWorktree(base, runID, nodeID).path : base
      const handoff = source ? { sourceNodeID: fromNodeID!, sourceSessionID: source.sessionID, sourceToken: source.identity?.token,
        sourceDirectory: source.directory, targetDirectory, phase: "reserved" as const } : undefined
      const reserveHandoff = (phase: "reserved" | "mutated") => locked(runID, Effect.sync(() => retryConflict(() => {
        const current = !closed ? store.getRun(runID) : undefined
        const live = activeExecution(current, node)
        if (!current || live?.status !== "starting" || !live.runtime || (phase === "mutated" && live.runtime.handoff?.phase !== "reserved"))
          throw new DagRunnerError({ message: "Session handoff reservation is no longer active", nodeID, nonRetryable: true })
        save(updateNode(current, nodeID, (value) => ({ ...value, runtime: { ...value.runtime!, handoff: { ...handoff!, phase } } })))
      })))
      if (handoff) yield* reserveHandoff("reserved")
      let reportHint: string | undefined
      if (node.runtime && (node.definition.kind ?? "agent") === "agent") {
        const review = isReviewRole(node, run.definition)
        reservation = options.reserveSession?.({ runID, nodeID, attempt: node.attempt, token: node.runtime.identity.token,
          agent: node.runtime.identity.agent, review }, continueFrom?.sessionID ?? source?.sessionID)
        if (!review && !continueFrom) reportHint = options.workReportHint?.(node.definition)
      }
      const prompt = reportHint ? `${node.definition.prompt}\n\n${reportHint}` : node.definition.prompt
      const started = yield* runner.start({ node: node.definition, prompt, ...(inputs ? { inputs } : {}), attempt: node.attempt, identity: node.runtime?.identity, runID, runName: run.definition.name, ownerSessionID: run.ownerSessionID,
        ...(reservation ? { session: reservation } : {}),
        ...(node.definition.worktree ? { onWorktreeEnsured: () => store.markWorktreeMaterialized(runID, nodeID, base, node.definition.basePin) } : {}),
        ...(node.definition.basePin ? { homeRepoStore: homeStore() } : {}),
        ...(source ? { reuseSession: { fromNodeID: fromNodeID!, ref: source, sourcePlanDirectory: planDirectory,
          ...(member ? { managed: member.managed } : {}), onMutationStarted: () => reserveHandoff("mutated") } } : {}),
        ...(continueFrom ? { continueFrom } : {}), ...(run.definition.directory ? { directory: run.definition.directory } : {}), ...(planDirectory ? { planDirectory } : {}) })
      const ref: DagExecutionRef = { ...started, identity: node.runtime?.identity, turnMessageID: node.runtime?.turnMessageID,
        ...(wantsReuse && !started.reusedFrom && !started.reuseFallback ? { reuseFallback: unavailable ? "session_unavailable" : source ? "host_unsupported" : "missing_source" } : {}) }
      if (member && started.reusedFrom && (!runner.verify || Exit.isFailure(yield* Effect.exit(runner.verify(ref)))))
        return yield* new DagRunnerError({ message: "Team handoff identity changed before publication; nothing was replayed", nodeID, nonRetryable: true })
      const published = yield* locked(runID, Effect.sync(() => retryConflict(() => {
        const current = store.getRun(runID)
        const live = activeExecution(current, node)
        if (!current || live?.status !== "starting") return false
        if (run.definition.managed && !continueFrom && (started.reusedFrom || store.scheduledSession(started.sessionID, true))) {
          if (!member || !source || started.nodeID !== nodeID || started.attempt !== node.attempt || started.sessionID !== source.sessionID
            || started.reusedFrom?.sessionID !== source.sessionID || started.reusedFrom.switchedAgent || started.reusedFrom.movedDirectory
            || started.identity?.token !== live.runtime?.identity.token || started.turnMessageID !== live.runtime?.turnMessageID
            || live.runtime?.handoff?.phase !== "mutated" || !member.managed.current())
            throw new DagRunnerError({ message: "Unverified team session handoff; nothing was replayed", nodeID, nonRetryable: true })
        }
        // The continuation is consumed: this execution owns the session now, and a later failure continues from it.
        const updated = updateNode(current, nodeID, (value) => ({ ...value, status: "running", execution: ref,
          ...(value.runtime ? { runtime: { ...value.runtime, handoff: undefined,
            ...(options.receiptStore && (value.definition.kind ?? "agent") === "agent" ? {
              receiptWatermark: continueFrom?.sessionID === ref.sessionID && value.runtime.receiptWatermark !== undefined ? value.runtime.receiptWatermark : options.receiptStore.latestID(ref.sessionID) } : {}) } } : {}),
          ...(value.recovery?.continueFrom ? { recovery: { ...value.recovery, continueFrom: undefined } } : {}), updatedAt: now() }))
        commitEvents(updated, [{ type: "node.started", nodeID },
          ...(ref.reusedFrom ? [{ type: "node.session_reused" as const, nodeID, payload: { ...ref.reusedFrom } }] : []),
          ...(ref.reuseFallback ? [{ type: "node.session_reuse_fallback" as const, nodeID, payload: { reason: ref.reuseFallback } }] : [])], [])
        return true
      })))
      if (!published) {
        // The child was created after the run stopped waiting for it, so nobody else knows its session.
        const stillOwned = !ref.reusedFrom || (runner.verify && Exit.isSuccess(yield* Effect.exit(runner.verify(ref))))
        if (stillOwned) {
          const stopped = yield* Effect.exit(runner.cancel(ref, run.definition.managed))
          if (Exit.isFailure(stopped)) yield* locked(runID, Effect.sync(() => cancelFailed(runID, node, ref, stopped.cause)))
        }
        return yield* new DagRunnerError({ message: "Execution was cancelled before initial admission", nodeID })
      }
      executionRef = ref
      reservation?.release()
      reservation = undefined
      const expected = { ...node, execution: ref }
      // The runner has materialized the checkout but has not sent the prompt. Keep file I/O outside the run lock.
      const reviewBaseline = options.reviewSnapshot && !continueFrom && isSnapshotReview(run, node)
        ? yield* captureReviewBaseline(options.reviewSnapshot, run, expected, ref.directory ?? base, project, planDirectory) : undefined
      yield* operating(runID, Effect.gen(function* () {
        const admitted = yield* locked(runID, Effect.gen(function* () {
          const current = store.getRun(runID)
          const live = activeExecution(current, expected)
           if (!current || live?.status !== "running" || live.runtime?.initial !== "pending") return false
          if (options.admit) yield* options.admit(current.ownerSessionID, { ...current.definition, nodes: [live.definition] }, current.authorizedPlan).pipe(Effect.mapError((error) => new DagRunnerError({ message: error.message, nodeID, nonRetryable: true })))
          return retryConflict(() => {
            const latest = store.getRun(runID)
            if (!latest || activeExecution(latest, expected)?.runtime?.initial !== "pending") return false
            if (reviewBaseline) save(updateNode(latest, nodeID, value => ({ ...value, recovery: { failedModels: [], ...value.recovery, reviewBaseline } })))
            return true
          })
        }))
        if (!admitted) return yield* new DagRunnerError({ message: "Execution was cancelled before initial admission", nodeID })
        const admission = yield* Effect.exit(Effect.gen(function* () {
          if (run.authorizedPlan) yield* checkAtlas(run, { ...run.definition, nodes: [planned] }).pipe(Effect.mapError((error) => new DagRunnerError({ message: error.message, nodeID, beforePrompt: true, nonRetryable: true })))
          yield* runner.admit?.(ref) ?? Effect.void
        }))
        const rejection = Exit.isFailure(admission) ? Cause.squash(admission.cause) : undefined
        const beforePrompt = rejection instanceof DagRunnerError && rejection.beforePrompt === true
        const initial = Exit.isFailure(admission) ? beforePrompt ? "pending" : "unresolved" : "admitted"
        const recorded = yield* locked(runID, Effect.sync(() => retryConflict(() => {
          const current = store.getRun(runID)
          const live = activeExecution(current, expected)
          if (!current || live?.status !== "running") return false
          if (live.runtime?.initial === "pending") save(updateNode(current, nodeID, (value) => ({ ...value, runtime: { ...value.runtime!, initial } })))
          return true
        })))
        if (Exit.isFailure(admission)) {
          const stopped = yield* Effect.exit(runner.cancel(ref, run.definition.managed))
          if (Exit.isFailure(stopped)) {
            if (run.definition.managed) yield* locked(runID, Effect.sync(() => markUnconfirmed(runID, expected)))
            const message = errorMessage(Cause.squash(stopped.cause))
            trace("iolaus.dag.initial.cancel-failed", { runID, nodeID, error: message })
            if (beforePrompt) return yield* new DagRunnerError({ message: `Could not stop rejected session: ${message}`, nodeID, nonRetryable: true })
          }
          if (beforePrompt) return yield* Effect.failCause(admission.cause)
          return yield* new DagRunnerError({ message: `Initial prompt admission unresolved: ${errorMessage(Cause.squash(admission.cause))}. Nothing will be replayed.`, nodeID, nonRetryable: true })
        }
        if (!recorded) return yield* new DagRunnerError({ message: "Execution changed during initial admission", nodeID, nonRetryable: true })
      }))
      const result = yield* runner.wait(ref)
      return { ref, payload: result.payload }
    })
    const outcome = yield* Effect.exit(execution.pipe(Effect.ensuring(Effect.sync(() => reservation?.release()))))
    yield* finish(runID, nodeID, { ...node, execution: executionRef }, outcome)
  })

  const finish = (runID: string, nodeID: string, node: DagNodeRecord, outcome: SettlementOutcome): Effect.Effect<void> => Effect.gen(function* () {
    const current = store.getRun(runID)
    const live = activeExecution(current, node)
    if (!current || !live) return
    // A failed wait is not evidence of quiescence. Preserve genuine model failures
    // for same-session continuation; fence host/transport failures before settlement.
    if (current.definition.managed && live.execution && live.runtime?.initial === "admitted" && Exit.isFailure(outcome)) {
      const failure = Cause.squash(outcome.cause)
      if (!(failure instanceof DagRunnerError && failure.model) &&
        !(live.execution.claimNudge && errorMessage(failure).startsWith("claim_nudge_delivery_unresolved:"))) {
        yield* interrupt(runID, node, errorMessage(failure))
        return yield* schedule(runID)
      }
    }
    if (Exit.isFailure(outcome) && live.execution?.claimNudge && errorMessage(Cause.squash(outcome.cause)).startsWith("claim_nudge_delivery_unresolved:")) {
      yield* locked(runID, Effect.sync(() => retryConflict(() => {
        const latest = store.getRun(runID)
        const entry = activeExecution(latest, node)
        if (latest && entry?.runtime) save(updateNode(latest, nodeID, (record) => ({ ...record,
          runtime: { ...entry.runtime!, claimNudge: { messageID: entry.execution!.turnMessageID!, phase: "unresolved" } } })))
      })))
      const interrupted = yield* interrupt(runID, node, errorMessage(Cause.squash(outcome.cause)))
      if (interrupted && !current.definition.managed) yield* runner.cancel(live.execution).pipe(Effect.catch(() => Effect.void))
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
            if (interrupted && !current.definition.managed) yield* runner.cancel(ref).pipe(Effect.catch(() => Effect.void))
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
    if (Exit.isSuccess(outcome) && live.definition.prompt.startsWith(STRICT_REVIEW_MARKER)
      && classifyReview(live, current.definition) && !questionFor(runID, live)) {
      const value = outcome.value
      const text = replyText(value.payload)
      // Empty model replies retain the normal fallback/continuation path.
      if (value.payload !== null && text?.trim() !== "" && !strictReviewText(text ?? "")) {
        let corrected: string | undefined
        const escalationRequested = live.definition.agent === "deep-low" && text && ESCALATE_LINE.test(text)
        if (!escalationRequested && runner.correctVerdict && text && text.length <= 16_384) {
          // Reserve before I/O so recovery never replays a formatter call.
          const reserved = yield* locked(runID, Effect.sync(() => retryConflict(() => {
            const latest = store.getRun(runID)
            const target = activeExecution(latest, node)
            if (!latest || !target?.runtime || target.runtime.verdictCorrectionReserved || questionFor(runID, target)) return false
            if (executionRequests(runID, target).some((request) => request.state === "reserved" || request.state === "unresolved")) return false
            save(updateNode(latest, nodeID, (record) => ({ ...record, runtime: { ...target.runtime!, verdictCorrectionReserved: true } })))
            return true
          })))
          if (reserved) {
            const answer = yield* Effect.exit(runner.correctVerdict(live.definition, correctionPrompt(text)).pipe(Effect.timeoutOption("30 seconds")))
            if (Exit.isSuccess(answer) && answer.value._tag === "Some") corrected = strictReviewText(text, answer.value.value)
          }
        }
        outcome = Exit.succeed(corrected ? { ...value, payload: typeof value.payload === "object" && !Array.isArray(value.payload) ? { ...value.payload, text: corrected } : corrected }
          : { ...value, invalidVerdict: true })
      }
      if (Exit.isSuccess(outcome) && needsReviewBasis(live.definition.prompt) && replyText(outcome.value.payload)?.trim() === "VERDICT: PASS") {
        outcome = Exit.succeed({ ...outcome.value, invalidVerdict: "missing_review_evidence" })
      }
      if (Exit.isSuccess(outcome) && !outcome.value.invalidVerdict && text?.trim() && isSnapshotReview(current, live)) {
        const reviewSnapshot = yield* checkReviewSnapshot(options.reviewSnapshot, current.ownerSessionID, live)
        outcome = Exit.succeed({ ...outcome.value, reviewSnapshot })
      }
    }
    yield* settle(runID, nodeID, node, outcome)
    yield* schedule(runID)
  })

  const resumeQuestionNode = (run: DagRunRecord, nodeID: string) => resumeQuestion(run, nodeID, now())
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
        if (!interrupted) return store.questions(runID, ref.nodeID).some((item) => item.questionID === question.questionID && item.phase === "admitted")
        if (!store.getRun(runID)?.definition.managed) yield* runner.cancel(ref).pipe(Effect.catch((error) => Effect.sync(() => trace("iolaus.dag.question.cancel-failed", { runID, nodeID: ref.nodeID, error: error.message }))))
      }
      return disposition === "admitted"
    }))
    if (!admission) return yield* schedule(runID)
    const outcome = yield* Effect.exit(runner.wait(ref).pipe(Effect.map((result) => ({ ref, payload: result.payload }))))
    yield* finish(runID, ref.nodeID, node, outcome)
  })

  const markUnconfirmed = (runID: string, node: DagNodeRecord) => retryConflict(() => {
    const run = store.getRun(runID)
    const live = activeExecution(run, node)
    if (run?.definition.managed && live?.runtime) save(updateNode(run, node.definition.id, value => ({ ...value, runtime: { ...live.runtime!, managedStop: "unconfirmed" } })))
  })

  const interrupt = (runID: string, node: DagNodeRecord, message: string, expectedQuestionPhase?: DagQuestion["phase"], initialUnresolved = false): Effect.Effect<boolean> => Effect.gen(function* () {
    const committed = yield* locked(runID, Effect.sync(() => retryConflict(() => {
      const current = store.getRun(runID)
      const live = activeExecution(current, node)
      if (!current || !live) return false
      if (expectedQuestionPhase && !store.questions(runID, node.definition.id).some((item) => item.questionID === node.execution?.questionID && item.phase === expectedQuestionPhase)) return false
      const stop = current.definition.managed && live.runtime && live.execution
      const updated = updateNode(current, node.definition.id, (value) => ({ ...value, status: "interrupted", error: message,
        ...(value.runtime ? { runtime: { ...value.runtime, ...(initialUnresolved && value.runtime.initial === "pending" ? { initial: "unresolved" as const } : {}),
          ...(stop ? { managedStop: "pending" as const } : {}) } } : {}),
        ...(value.recovery ? { recovery: closedRecovery(value.recovery) } : {}), updatedAt: now() }))
      const question = questionFor(runID, live)
      const steering = stop ? executionRequests(runID, live).filter(item => item.state === "admitted")
        .map(item => ({ ...item, state: "unresolved" as const, error: message })) : []
      commitStatus(updated, [{ type: "node.failed", nodeID: node.definition.id, payload: { message, status: "interrupted" } }],
        question ? [{ previous: question, next: { ...question, phase: "unresolved", error: message } }] : [], steering)
      return stop ? { ref: stop, owner: current.ownerSessionID } : true
    })))
    if (typeof committed === "boolean") return committed
    // A failure notice can wake the lead before the host interrupt returns. The
    // committed per-member fence survives a crash and a concurrent run cancellation.
    const { ref, owner } = committed
    const stopped = yield* Effect.exit(Effect.andThen(runner.verify?.(ref) ?? Effect.void, () => runner.cancel(ref, true)))
    yield* locked(runID, Effect.sync(() => retryConflict(() => {
      if (closed) return
      const run = store.getRun(runID)
      const member = run?.nodes.find(n => n.definition.id === ref.nodeID)
      if (!run || member?.runtime?.managedStop !== "pending" || !sameExecution(member, node)) return
      save(updateNode(run, ref.nodeID, value => ({ ...value, runtime: { ...member.runtime!, managedStop: Exit.isSuccess(stopped) ? undefined : "unconfirmed" },
        ...(Exit.isFailure(stopped) ? { error: `${message}. Stop not confirmed: ${errorMessage(Cause.squash(stopped.cause))}` } : {}) })))
    })))
    if (options.onManagedStop) yield* options.onManagedStop(owner).pipe(Effect.ignore)
    return true
  })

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

  /** Dynamic review loop: after a review settles FAIL with rounds left, append the next fix/review pair. */
  const grow = (runID: string, nodeID: string, attempted?: (generation: number) => void): Effect.Effect<void, DagValidationError> => locked(runID, Effect.gen(function* () {
    const run = store.getRun(runID)
    const proposal = run && proposeGrowth(run, nodeID)
    if (!run || !proposal) return
    attempted?.(proposal.generation)
    const { definition } = yield* prepare(proposal.definition, run.ownerSessionID, run.authorizedPlan, { maxLoopRounds: Math.max(MAX_LOOP_ROUNDS, run.definition.loop?.maxRounds ?? MAX_LOOP_ROUNDS) }, run, true)
    yield* checkAtlas(run, definition)
    if (options.admit) yield* options.admit(run.ownerSessionID, definition, run.authorizedPlan)
    const at = now()
    commits.mutateRun(runID, (latest) => ({ value: undefined, change: latest && acceptGrowth(latest, proposal, definition, at) }))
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

  const writable = (runID: string, ownerSessionID: string, expectedGeneration?: number): DagRunRecord => {
    if (closed) throw new DagValidationError("Iolaus DAG controller closed")
    const run = store.getRun(runID)
    if (!run) throw new DagValidationError(`Unknown Iolaus DAG run: ${runID}`)
    if (run.ownerSessionID !== ownerSessionID) throw new DagValidationError("Iolaus DAG run belongs to another session")
    if (expectedGeneration !== undefined && run.generation !== expectedGeneration) throw new DagValidationError("DAG generation has changed")
    return run
  }

  const gateNode = (run: DagRunRecord, nodeID: string, expectedAttempt?: number): DagNodeRecord => {
    const gate = run.nodes.find((node) => node.definition.id === nodeID)
    if (!gate || !isGate(gate.definition)) throw new DagValidationError(`Not a gate node: ${nodeID}`)
    if (expectedAttempt !== undefined && gate.attempt !== expectedAttempt) throw new DagValidationError(`stale_attempt: Gate attempt has changed: ${nodeID}`)
    if (gate.status !== "waiting_approval" || terminal(run.status) || run.definition.observed) throw new DagValidationError(`Gate is not waiting for approval: ${nodeID}`)
    return gate
  }

  const current = (runID: string): Effect.Effect<DagRunRecord> => Effect.sync(() => store.getRun(runID)!)

  const executionRequests = (runID: string, node: DagNodeRecord, foreign = false) => requestsForExecution(store.steering(runID, foreign), node)

  const schedulable = (run: DagRunRecord): Effect.Effect<void, DagValidationError> => run.definition.observed
    ? Effect.fail(new DagValidationError("This run records native subagent calls; it cannot be retried, resumed or amended. Call the subagent again, or use tools.flow.start in Code Mode when the work needs scheduling."))
    : run.definition.managed ? Effect.fail(new DagValidationError("This run belongs to a team. Inspect its board and dispatch a new wave instead of retrying or amending it."))
    : Effect.void

  const checkAtlas = (run: DagRunRecord, definition: DagDefinition): Effect.Effect<void, DagValidationError> => validated(() => {
    if (!run.authorizedPlan) return
    if (definition.directory !== run.definition.directory || definition.reference !== run.definition.reference)
      throw new DagValidationError("The authorized /start-work plan directory cannot be amended")
    const targets = store.planTargets(run.runID)
    checkPlanRoot(run, targets)
    if (targets.length && !options.verifyPlanTargets?.(run.authorizedPlan, run.definition.directory ?? project, targets)) throw new DagValidationError("The authorized /start-work plan target is no longer valid")
    const planned = new Map(run.definition.nodes.map((node) => [node.id, node]))
    const proposed = new Map([...run.definition.nodes, ...definition.nodes].map((node) => [node.id, node]))
    const chain = (id: string, nodes: ReadonlyMap<string, DagNodeDefinition>) => {
      const result: string[] = []
      const seen = new Set<string>()
      for (let source = nodes.get(id)?.sessionFrom; typeof source === "string"; source = nodes.get(source)?.sessionFrom) {
        if (seen.has(source)) throw new DagValidationError("Cyclic Atlas session reuse chain")
        seen.add(source); result.push(source)
      }
      return JSON.stringify(result)
    }
    for (const node of definition.nodes) {
      if (node.agent === "atlas" && run.authorizedAtlasNodes?.[node.id] !== nodeFingerprint(node))
        throw new DagValidationError(`Atlas node ${node.id} is not part of the authorized /start-work plan`)
      if (node.agent === "atlas" && chain(node.id, planned) !== chain(node.id, proposed))
        throw new DagValidationError(`Atlas node ${node.id} has an unauthorized sessionFrom chain`)
    }
  })

  const activeChild = (identity: DagChildIdentity) => closed ? undefined : registry.findRun(store, identity)
  const ownerController = (identity: DagChildIdentity) => {
    const owner = activeChild(identity)?.ownerProject
    return owner === project ? controller : registry.ownerController(owner)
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

  const steering = createSteeringController(store, commits, { owned, writable, admit: options.admit, admitSteer: options.admitSteer },
    { runner, interrupt, finish, schedule }, { now, scope, locked, operating, trace })
  const authorizeSteer = steering.authorize
  const controller: DagController = {
    sessionAssignment: (sessionID, local, hint) => closed ? undefined : store.scheduledSession(sessionID, local, hint),
    planTargets: (runID) => closed ? [] : store.planTargets(runID),
    recordTurnDelivery: (identity, messageID, deliveredAt) => Effect.sync(() => {
      const child = activeChild(identity)
      const execution = child && !child.directoryDrift ? child.node.execution : undefined
      const turn = execution && turnIdentity(execution)
      if (turn?.messageID === messageID && store.turnDeliveredAt(turn) === undefined) store.recordTurnDelivery(identity.runID, turn, deliveredAt)
    }),
    turnDeliveredAt: (turn) => closed ? undefined : store.turnDeliveredAt(turn),
    activeChild: (identity, callerMessageID) => Effect.suspend((): ReturnType<DagController["activeChild"]> => {
      const owner = ownerController(identity)
      if (owner && owner !== controller) return owner.activeChild(identity, callerMessageID).pipe(Effect.map((found) => found && { ...found, owned: false }))
      const found = activeChild(identity)
      if (!found) return Effect.succeed(undefined)
      const owned = found.ownerProject === project
      const questions = store.questions(identity.runID, identity.nodeID, !owned)
      const question = questions.findLast((item) => matchesQuestion(found.node, item))
      const canEscalate = !found.run.definition.managed && found.node.definition.agent === "deep-low" && Boolean(options.defaultModel?.("deep-high")) &&
        replayRestrictions(found.node, store.steering(identity.runID, !owned), questions).canEscalate
      const binding = { ...found, node: question ? { ...found.node, question } : found.node, owned, canEscalate }
      if (callerMessageID === undefined) return Effect.succeed(binding)
      if (!callerMessageID || found.directoryDrift || found.node.status !== "running" || question && activeQuestion(question)) return Effect.succeed(undefined)
      return proof(found.run, found.node, callerMessageID, !owned).pipe(Effect.map(ok => ok ? binding : undefined))
    }),
    guardChildTool: (identity, messageID, tool, callID) => Effect.suspend(() => {
      const owner = ownerController(identity)
      if (owner && owner !== controller) return owner.guardChildTool(identity, messageID, tool, callID)
      return locked(identity.runID, Effect.gen(function* () {
        const binding = activeChild(identity)
        if (!binding) return
        if (binding.directoryDrift) return yield* Effect.fail(new DagValidationError(binding.directoryDrift))
        if (tool === SESSION_MOVE_TOOL) return yield* Effect.fail(new DagValidationError("Scheduled Flow children cannot call session.move: their working directory is pinned by the scheduler. Use absolute paths, shell workdir, or set directory/reference on the node."))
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
    lineage: (runID, nodeID, sessionID) => Effect.sync(() => registry.lineage(store, runID, nodeID, sessionID)),
    create: (input, ownerSessionID, authorizedPlan, planTargets, enroll) => Effect.gen(function* () {
      const { definition, batch } = yield* prepare(input, ownerSessionID, authorizedPlan)
      if (options.admit) yield* options.admit(ownerSessionID, definition, authorizedPlan)
      const createdAt = now()
      const runID = randomUUID()
      const fingerprints = fingerprintNodes(definition)
      const run: DagRunRecord = { runID, ownerSessionID, ...(authorizedPlan ? { authorizedPlan, authorizedAtlasNodes: Object.fromEntries(definition.nodes.filter((node) => node.agent === "atlas").map((node) => [node.id, nodeFingerprint(node)])) } : {}), name: definition.name, definition, fingerprint: graphFingerprint(definition), generation: 1, status: "running", nodes: definition.nodes.map((node) => ({ definition: node, fingerprint: fingerprints.get(node.id)!, status: "pending", attempt: 0, createdAt, updatedAt: createdAt })), createdAt, updatedAt: createdAt }
      if (authorizedPlan) yield* validated(() => checkPlanRoot(run, planTargets?.manifests ?? []))
      if (authorizedPlan && planTargets?.manifests.length && !options.verifyPlanTargets?.(authorizedPlan, definition.directory ?? project, planTargets.manifests, true))
        return yield* Effect.fail(new DagValidationError("The authorized /start-work plan target is no longer valid"))
      yield* validated(() => createWithEvents(run, [{ type: "run.started" }], planTargets, enroll))
      if (batch) yield* syncAdmitted(batch)
      yield* schedule(runID)
      return yield* current(runID)
    }),
    list: (ownerSessionID, listing) => Effect.sync(() => {
      const runs = store.listRuns(ownerSessionID, listing)
      return listing?.includeQuestions === false ? runs : runs.map((run) => showQuestions(run))
    }),
    countRuns: (ownerSessionID) => Effect.sync(() => store.countRuns(ownerSessionID)),
    // A run left `running` by a location that is no longer loaded has nobody to finish it, so it does not count.
    ownerRunning: (ownerSessionID) => Effect.sync(() => !closed && registry.ownerRunning(store, ownerSessionID)),
    recentNodeEvents: (run) => store.recentNodeEvents(run),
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
        if (terminal(live.status)) {
          const retry = live.definition.managed && live.status === "cancelled" && runner.verify ? store.claimFailedStops(live) : undefined
          return { run: live, refs: retry ?? [], fence: retry ? "retry" : undefined }
        }
        const cancellable = ["pending", "ready", "starting", "running", "needs_retry", "waiting_approval", "waiting_input"]
        const active = live.nodes.filter(node => ["starting", "running", "waiting_input"].includes(node.status))
        const refs = active.flatMap(node => node.execution ? [{ node, ref: node.execution }] : [])
        // An in-flight launch or prompt can outlive the interrupt, even if all known sessions stop.
        const unconfirmed = live.definition.managed && active.some(node => node.status === "starting" || !node.execution?.sessionID ||
          node.execution.nodeID !== node.definition.id || node.execution.attempt !== node.attempt ||
          node.runtime?.initial !== "admitted" || node.execution.identity?.token !== node.runtime.identity.token ||
          (node.runtime.claimNudge && node.runtime.claimNudge.phase !== "admitted") ||
          executionRequests(runID, node).some(request => request.state === "reserved" || request.state === "unresolved"))
        const questions = store.questions(runID).filter(activeQuestion).map((previous): QuestionMutation => ({ previous, next: { ...previous, phase: "cancelled" } }))
        const run: DagRunRecord = { ...live, status: "cancelled", updatedAt: now(), nodes: live.nodes.map((node) => cancellable.includes(node.status)
          ? { ...node, status: "cancelled", ...(node.recovery ? { recovery: closedRecovery(node.recovery) } : {}), updatedAt: now() } : node) }
        event(run, "run.cancelled", undefined, undefined, questions)
        return { run, refs, fence: !live.definition.managed ? undefined : unconfirmed ? "unconfirmed" : "pending" }
      })
      const verify = committed.fence && runner.verify
      const cancelledSessions = new Set<string>()
      const failed: DagExecutionRef[] = []
      for (const { node, ref } of committed.refs) {
        if (cancelledSessions.has(ref.sessionID)) continue
        cancelledSessions.add(ref.sessionID)
        const stop = () => runner.cancel(ref, !!committed.fence)
        const stopped = yield* Effect.exit(verify ? verify(ref).pipe(Effect.flatMap(stop)) : stop())
        if (committed.fence && closed) return yield* Effect.fail(new DagValidationError("Iolaus DAG controller closed"))
        if (Exit.isFailure(stopped)) {
          failed.push(ref)
          cancelFailed(runID, node, ref, stopped.cause)
        } else if (committed.fence === "retry") {
          yield* questionWrite(() => {
            const current = store.getRun(runID)
            const target = current?.nodes.find(n => n.definition.id === ref.nodeID)
            if (current?.status !== "cancelled" || current.generation !== committed.run.generation || target?.status !== "cancelled" || !sameExecution(target, node))
              throw new DagValidationError("Team execution changed during stop recovery")
            save(updateNode(current, ref.nodeID, value => ({ ...value, error: undefined, updatedAt: now() })))
          })
        }
      }
      if (committed.fence) yield* validated(() => store.finishManagedStop(committed.run, failed,
        committed.fence === "unconfirmed" || cancelledSessions.size !== committed.refs.length))
      if (committed.fence && options.onManagedStop) yield* options.onManagedStop(ownerSessionID).pipe(Effect.ignore)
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
      if (run.nodes.some(node => invalidated(node) && node.execution && options.pendingWork?.(node.execution.sessionID).length))
        throw new DagValidationError("Wait for background work from the previous attempt before retrying")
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
    approve: (runID, ownerSessionID, nodeID, note, expectedGeneration, expectedAttempt) => Effect.gen(function* () {
      yield* locked(runID, questionWrite(() => {
        const run = writable(runID, ownerSessionID, expectedGeneration)
        const gate = gateNode(run, nodeID, expectedAttempt)
        if (run.authorizedPlan) checkPlanRoot(run, store.planTargets(runID))
        const payload: JsonValue = { decision: "approved", ...(note === undefined ? {} : { note }) }
        const envelope: DagResultEnvelope = { runID, nodeID, generation: run.generation, attempt: gate.attempt, status: "completed", payload, provenance: { parentNodeIDs: gate.definition.dependsOn, agent: "human", model: "gate" }, createdAt: now() }
        const updated = updateNode(run, nodeID, (value) => ({ ...value, status: "completed", result: envelope, error: undefined, updatedAt: now() }))
        commitStatus(updated, [{ type: "node.approved", nodeID, payload }])
      }))
      yield* schedule(runID)
      return yield* current(runID)
    }),
    reject: (runID, ownerSessionID, nodeID, note, expectedGeneration, expectedAttempt) => locked(runID, questionWrite(() => {
      const run = writable(runID, ownerSessionID, expectedGeneration)
      gateNode(run, nodeID, expectedAttempt)
      const message = note?.trim() ? `Rejected by approver: ${note.trim()}` : "Rejected by approver"
      const updated = updateNode(run, nodeID, (value) => ({ ...value, status: "failed", error: message, updatedAt: now() }))
      const events: RunEvent[] = [{ type: "node.rejected", nodeID, payload: { decision: "rejected", ...(note === undefined ? {} : { note }) } }]
      return commits.commit(blockDownstream(updated, events, now()))
    })),
    amend: (runID, ownerSessionID, input) => Effect.gen(function* () {
      yield* operating(runID, locked(runID, Effect.gen(function* () {
      const authorized = yield* owned(runID, ownerSessionID)
      yield* schedulable(authorized)
      const checkAmend = (previous: DagRunRecord) => {
        if (activeCount(previous) > 0) throw new DagValidationError("Cannot amend while live executions exist")
        if (previous.nodes.some(node => node.runtime?.initial === "unresolved")) throw new DagValidationError("Cannot amend with unresolved initial prompt admission")
        if (previous.nodes.some(node => node.runtime?.claimNudge?.phase === "unresolved")) throw new DagValidationError("Cannot amend with unresolved claim nudge admission")
        if (store.steering(runID).some(request => request.state !== "delivered")) throw new DagValidationError("Cannot amend with unresolved steering deliveries")
        const questions = store.questions(runID)
        if (questions.some(item => activeQuestion(item) || item.phase === "unresolved")) throw new DagValidationError("Cannot amend with pending or unresolved Flow questions")
        return questions
      }
      yield* validated(() => checkAmend(authorized))
      const { definition, batch } = yield* prepare(input, ownerSessionID, authorized.authorizedPlan, undefined, authorized)
      yield* checkAtlas(authorized, definition)
      if (options.admit) yield* options.admit(ownerSessionID, definition, authorized.authorizedPlan)
      yield* questionWrite(() => {
      const previous = writable(runID, ownerSessionID, authorized.generation)
      if (!sameRunRevision(previous, authorized) && (definition.nodes.some((node) => node.worktree) || authorized.nodes.some((node) => node.definition.worktree)))
        throw new DagValidationError("Worktree run changed during amend; inspect it before amending again")
      const questions = checkAmend(previous)
      const previousByID = new Map(previous.nodes.map((node) => [node.definition.id, node]))
      const fingerprints = fingerprintNodes(definition)
      const affected = new Set([...store.steering(runID).map((request) => request.nodeID), ...questions.filter((item) => item.answer !== undefined).map((item) => item.nodeID)])
      for (const node of definition.nodes) {
        const old = previousByID.get(node.id)
        if (old && (typeof old.definition.sessionFrom === "string" ? old.definition.sessionFrom : null) !== (typeof node.sessionFrom === "string" ? node.sessionFrom : null)) affected.add(node.id)
      }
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
      if (batch) yield* syncAdmitted(batch)
      })))
      yield* schedule(runID)
      return yield* current(runID)
    }),
    steer: steering.steer,
    observe: observedBatches.observe,
    observed: observedBatches.observed,
    observedChild: observedBatches.observedChild,
    observedProject: (owner, child) => Effect.sync(() => store.observedProject(owner, child)),
    close: Effect.sync(() => {
      if (closed) return
      closed = true
      Effect.runFork(Scope.close(scope, Exit.void))
      for (const set of waiters.values()) for (const waiter of set) Deferred.doneUnsafe(waiter, Exit.fail(new DagValidationError("Iolaus DAG controller closed")) as never)
      waiters.clear()
      ownedHomeStore?.close()
      store.close()
    }),
  }

  const shared = registry.register(controller)
  store.reconcileClaims()
  if (options.notifier) Effect.runFork(Effect.forkIn(Effect.andThen(options.recoveryReady ?? Effect.void, commits.recoverNotices), scope))
  // Read now, recovered later: a run created while recovery waits is this controller's own live work, not a stray,
   // and recovery only reattaches the executions already present in this startup snapshot.
  const open = store.listRuns(undefined, { open: true })
  Effect.runFork(Effect.forkIn(recoverRuns(open, store, commits, { runner, interrupt, finish, schedule, observed: observedBatches.recover },
    { ready: options.recoveryReady ?? Effect.void, now, scope, locked, trace }), scope))
  return shared
}

export { fingerprint }
