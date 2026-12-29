import { DateTime, Effect } from "effect"
import { existsSync, realpathSync } from "node:fs"
import { Agent, Model } from "@opencode/plugin/effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { Session } from "@opencode/schema/session"
import { DagRunnerError } from "./errors"
import type { DagExecutionIdentity, DagExecutionRef, DagNodeDefinition, DagQuestion, DagResolvedInput, DagSteerRequest, DagTurnIdentity, JsonValue, SessionReuseFallback } from "./types"
import { ensureWorktree, nodeWorktree, type EnsuredWorktree } from "./worktree"
import type { HomeRepoStore } from "../state/home-repo-store"
import { summarizeHydration, type WorktreeHydrator } from "../homerepo/worktrunk"
import { continuationPrompt, normalizedModel } from "./rescue"
import { createQuiescence, type BackgroundWork } from "./quiesce"
import { outstandingReports } from "./background-checkpoint"
import { canonicalProject } from "../shared/paths"
import { inside } from "../shared/paths"
import { canonicalJson } from "./canonical-json"

export interface DagExecutionResult {
  readonly payload: JsonValue
}

/** Private launch data, never part of a Flow definition or fingerprint. */
export interface SessionReservation {
  readonly id: Session.ID
  readonly memoryPolicy: "inherit" | "read-only" | "isolated"
  bind(directory: string): void
  release(): void
}

export interface DagRunnerStart {
  readonly homeRepoStore?: HomeRepoStore
  readonly onWorktreeEnsured?: () => void
  readonly runID?: string
  readonly runName?: string
  readonly ownerSessionID?: string
  readonly session?: SessionReservation
  readonly node: DagNodeDefinition
  /** The node's own task text. */
  readonly prompt: string
  /**
   * The `<iolaus-dag-inputs>` block of upstream results, when the node binds any. A session runner delivers it as a
   * session instruction entry so the child's transcript shows only the task; otherwise it follows the prompt.
   */
  readonly inputs?: string
  readonly attempt: number
  readonly identity?: DagExecutionIdentity
  /** The run's working directory; omitted, the plugin's project directory. */
  readonly directory?: string
  readonly planDirectory?: string
  /**
   * A model-failure retry: switch this earlier execution's session to the node's model and tell it to continue,
   * instead of creating a new session. Its history (task, supplements, completed tools) stays in place.
   */
  readonly continueFrom?: DagExecutionRef
  readonly reuseSession?: ReuseContextBudget & {
    readonly fromNodeID: string
    readonly ref: DagExecutionRef
    /** The last settled team wave, not an authored sessionFrom edge. */
    readonly managed?: { readonly runID: string; readonly reply: string; readonly completedAt: number; readonly current: () => boolean }
    readonly sourcePlanDirectory?: string
    readonly onMutationStarted?: () => Effect.Effect<void>
  }
}

export interface ReuseContextBudget {
  readonly maxContextMessages?: number
  readonly maxContextChars?: number
  readonly maxContextTokens?: number
}

export const DEFAULT_CONTEXT_WINDOW = 200_000

type ReuseMessage = {
  readonly type: string
  readonly status?: string
  readonly tokens?: { readonly input?: number; readonly cache?: { readonly read?: number; readonly write?: number } }
}

export function measureReuseChars(messages: readonly unknown[]): number {
  return JSON.stringify(messages, (key, value) => {
    if (key === "native" || key === "providerMetadata") return undefined
    if (value && typeof value === "object" && value.type === "reasoning") {
      return typeof value.text === "string" && value.text.trim() ? { type: "reasoning", text: value.text } : undefined
    }
    return value
  }).length
}

export function checkReuseContextBudget(messages: readonly ReuseMessage[], reuse: ReuseContextBudget = {}, targetContextWindow = DEFAULT_CONTEXT_WINDOW): "context_budget_exceeded" | undefined {
  if (messages.length > (reuse.maxContextMessages ?? 120)
    || messages.filter((message) => message.type === "compaction" && message.status === "completed").length >= 2) return "context_budget_exceeded"
  const tokens = messages.findLast((message) => message.type === "assistant" && message.tokens !== undefined)?.tokens
  if (tokens) {
    const contextTokens = (tokens.input ?? 0) + (tokens.cache?.read ?? 0) + (tokens.cache?.write ?? 0)
    const maxTokens = reuse.maxContextTokens ?? Math.min(Math.floor(targetContextWindow * 0.5), 240_000)
    if (contextTokens > maxTokens) return "context_budget_exceeded"
  }
  if ((!tokens || reuse.maxContextChars !== undefined) && measureReuseChars(messages) > (reuse.maxContextChars ?? 480_000)) return "context_budget_exceeded"
  return undefined
}

/** Executes one DAG node. Every method is an Effect so the scheduler can compose, interrupt and retry it. */
export interface DagRunner {
  correctVerdict?(node: DagNodeDefinition, prompt: string): Effect.Effect<string, DagRunnerError>
  /** True when `start` honours `continueFrom` (same-session model switch); otherwise a retry is a new session. */
  readonly continues?: boolean
  /** The owner session's current model ("provider/model[#variant]"), for the one owner-model rescue. */
  ownerModel?(ownerSessionID: string): Effect.Effect<string, DagRunnerError>
  start(input: DagRunnerStart): Effect.Effect<DagExecutionRef, DagRunnerError>
  wait(ref: DagExecutionRef, requests?: readonly DagSteerRequest[]): Effect.Effect<DagExecutionResult, DagRunnerError>
  admit?(ref: DagExecutionRef): Effect.Effect<void, DagRunnerError>
  verify?(ref: DagExecutionRef): Effect.Effect<void, DagRunnerError>
  verifyTurn?(ref: DagExecutionRef, assistantID?: string, requests?: readonly DagSteerRequest[]): Effect.Effect<boolean, DagRunnerError>
  reply?(ref: DagExecutionRef, question: DagQuestion): Effect.Effect<{ readonly messageID: string }, DagRunnerError>
  nudge?(ref: DagExecutionRef, text: string, messageID: string): Effect.Effect<{ readonly messageID: string }, DagRunnerError>
  steer?(ref: DagExecutionRef, request: DagSteerRequest): Effect.Effect<{ readonly messageID: string }, DagRunnerError>
  /**
   * Picks up a child started by an earlier controller (plugin reload or restart) without prompting it again: waits
   * for it like `wait` when it received its prompt, or returns undefined when it never did.
   */
  reattach(ref: DagExecutionRef, requests?: readonly DagSteerRequest[]): Effect.Effect<DagExecutionResult | undefined, DagRunnerError>
  cancel(ref: DagExecutionRef, confirmIdle?: boolean): Effect.Effect<void, DagRunnerError>
}

/** Promise-shaped runner, used by tests and by hosts that are not Effect-native. */
export interface DagRunnerPromise {
  correctVerdict?(node: DagNodeDefinition, prompt: string): Promise<string>
  readonly continues?: boolean
  ownerModel?(ownerSessionID: string): Promise<string>
  start(input: DagRunnerStart): Promise<DagExecutionRef>
  wait(ref: DagExecutionRef, requests?: readonly DagSteerRequest[]): Promise<DagExecutionResult>
  admit?(ref: DagExecutionRef): Promise<void>
  verify?(ref: DagExecutionRef): Promise<void>
  verifyTurn?(ref: DagExecutionRef, assistantID?: string, requests?: readonly DagSteerRequest[]): Promise<boolean>
  reply?(ref: DagExecutionRef, question: DagQuestion): Promise<{ readonly messageID: string }>
  nudge?(ref: DagExecutionRef, text: string, messageID: string): Promise<{ readonly messageID: string }>
  steer?(ref: DagExecutionRef, request: DagSteerRequest): Promise<{ readonly messageID: string }>
  /** Optional; a runner without it treats every child from an earlier controller as never prompted. */
  reattach?(ref: DagExecutionRef, requests?: readonly DagSteerRequest[]): Promise<DagExecutionResult | undefined>
  cancel(ref: DagExecutionRef): Promise<void>
}

function lift<A>(nodeID: string | undefined, run: () => Promise<A>): Effect.Effect<A, DagRunnerError> {
  return Effect.tryPromise({ try: run, catch: (cause) => cause instanceof DagRunnerError ? cause : new DagRunnerError({ message: cause instanceof Error ? cause.message : String(cause), ...(nodeID ? { nodeID } : {}), cause }) })
}

export function formatFlowSessionTitle(node: Pick<DagNodeDefinition, "id" | "title">, runName?: string, runID?: string): string {
  const title = node.title?.replace(/\s+/g, " ").trim() ?? ""
  const name = runName?.replace(/\s+/g, " ").trim() ?? ""
  const generic = !title || title.toLowerCase() === node.id.toLowerCase()
    || /^(?:review|approve|do the work|write the plan|review the (?:plan|work|integrated work)|execute the approved plan|split the work|integrate the branches|distill the positions|approve the plan|accept the (?:work|team's branch)|(?:fix|review|judge) round \d+|(?:analyse|attack the others|defend the position|assignment \d+)\s*\([^)]+\))$/i.test(title)
  const suffix = `(${node.id})`
  const tagged = !generic && title.toLowerCase().endsWith(suffix.toLowerCase())
  const label = generic ? name : tagged ? title.slice(0, -suffix.length).trimEnd() : title
  const step = generic ? name ? ` · ${node.id}` : node.id : ` ${tagged ? title.slice(-suffix.length) : suffix}`
  const code = runID && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(runID)
    ? [...runID.slice(-3)].map((digit) => "⁰¹²³⁴⁵⁶⁷⁸⁹ᵃᵇᶜᵈᵉᶠ"[parseInt(digit, 16)]).join("")
    : ""
  const prefix = `↳${code} `
  const available = 72 - [...prefix].length
  if ([...step].length > available) {
    const id = [...node.id]
    return `${prefix}${id.length > available ? `${id.slice(0, available - 1).join("")}…` : node.id}`
  }
  const budget = available - [...step].length
  if (budget <= 0) {
    const fallback = step.trimStart()
    return `${prefix}${fallback}`
  }
  const points = [...label]
  const clipped = points.length > budget ? `${points.slice(0, Math.max(0, budget - 1)).join("").trimEnd()}…` : label
  return `${prefix}${clipped}${step}`
}

export function runnerFromPromise(runner: DagRunnerPromise): DagRunner {
  return {
    ...(runner.continues ? { continues: true } : {}),
    ...(runner.correctVerdict ? { correctVerdict: (node: DagNodeDefinition, prompt: string) => lift(node.id, () => runner.correctVerdict!(node, prompt)) } : {}),
    ...(runner.ownerModel ? { ownerModel: (owner: string) => lift(undefined, () => runner.ownerModel!(owner)) } : {}),
    start: (input) => lift(input.node.id, () => runner.start(input)),
    wait: (ref, requests) => lift(ref.nodeID, () => runner.wait(ref, requests)),
    ...(runner.admit ? { admit: (ref: DagExecutionRef) => lift(ref.nodeID, () => runner.admit!(ref)) } : {}),
    ...(runner.verify ? { verify: (ref: DagExecutionRef) => lift(ref.nodeID, () => runner.verify!(ref)) } : {}),
    ...(runner.verifyTurn ? { verifyTurn: (ref: DagExecutionRef, assistantID?: string, requests?: readonly DagSteerRequest[]) => lift(ref.nodeID, () => runner.verifyTurn!(ref, assistantID, requests)) } : {}),
    ...(runner.reply ? { reply: (ref: DagExecutionRef, question: DagQuestion) => lift(ref.nodeID, () => runner.reply!(ref, question)) } : {}),
    ...(runner.nudge ? { nudge: (ref: DagExecutionRef, text: string, messageID: string) => lift(ref.nodeID, () => runner.nudge!(ref, text, messageID)) } : {}),
    ...(runner.steer ? { steer: (ref: DagExecutionRef, request: DagSteerRequest) => lift(ref.nodeID, () => runner.steer!(ref, request)) } : {}),
    reattach: (ref, requests) => runner.reattach ? lift(ref.nodeID, () => runner.reattach!(ref, requests)) : Effect.succeed(undefined),
    cancel: (ref) => lift(ref.nodeID, () => runner.cancel(ref)),
  }
}

/** The last assistant text in a session context, which is what a child session reports. */
export function assistantText(messages: readonly unknown[]): string {
  for (const raw of [...messages].reverse()) {
    if (!raw || typeof raw !== "object") continue
    const message = raw as { type?: unknown; content?: unknown }
    if (message.type !== "assistant" || !Array.isArray(message.content)) continue
    const text = message.content
      .filter((part): part is { type: "text"; text: string } => typeof part === "object" && part !== null && (part as { type?: unknown }).type === "text" && typeof (part as { text?: unknown }).text === "string")
      .map((part) => part.text)
      .join("\n")
    if (text) return text
  }
  return ""
}

/** The prompt with its inputs inline: what a child without an instruction entry is told. */
export function composePrompt(input: Pick<DagRunnerStart, "prompt" | "inputs">): string {
  return input.inputs ? `${input.prompt}\n\n${input.inputs}` : input.prompt
}

function worktreePrompt(tree: EnsuredWorktree, base: string): string {
  const source = tree.baseRef ? `${tree.outcome} from ${tree.baseRef} (${tree.baseOid}) in ${base}`
    : tree.outcome === "created" ? `cut from ${base} at its HEAD (uncommitted changes there are not here)`
    : `${tree.outcome === "attached_legacy" ? "attached existing branch" : "reused existing branch"} ${tree.branch} in ${tree.path}; creation base unknown`
  return `<iolaus-worktree branch="${tree.branch}" path="${tree.path}">\nYou work in your own git worktree ${tree.path} on branch ${tree.branch}, ${source}. Commit your work to ${tree.branch}; do not touch other worktrees or branches.\n</iolaus-worktree>\n\n`
}

/** The session instruction entry carrying a child's inputs; the host renders it as `<context key="iolaus.dag.inputs">`. */
export const INPUTS_ENTRY_KEY = "iolaus.dag.inputs"
/** The host's `InstructionEntry.MaxValueBytes`; larger inputs stay in the prompt. */
const ENTRY_MAX_BYTES = 256 * 1024

/**
 * `switchModel` and `update` enable same-session continuation; without them a retry starts a new session.
 * Without `instructions` a child's inputs stay in its prompt.
 */
type SessionApi = Pick<Context["session"], "create" | "prompt" | "synthetic" | "wait" | "list" | "get" | "context" | "interrupt"> & Partial<Pick<Context["session"], "switchModel" | "switchAgent" | "update" | "move" | "instructions">>
type GenerateApi = Pick<Context["experimental"]["generate"], "text">

function runnerError(nodeID: string, model = false) {
  return (cause: unknown) => new DagRunnerError({ message: cause instanceof Error ? cause.message : String(cause), nodeID, cause, ...(model ? { model } : {}) })
}

/** Prefix marking a judge execution ref; judge nodes have no session, the ref carries the completed text. */
const JUDGE_REF = "judge:"
export const initialMessageID = (token: string) => `msg_${token.replaceAll("-", "")}`

type Message = Effect.Success<ReturnType<SessionApi["context"]>>[number]
type WaveStamp = { readonly runID: string; readonly ownerSessionID: string }

const millis = (value: unknown) => typeof value === "number" ? value : DateTime.isDateTime(value) ? DateTime.toEpochMillis(value) : 0

function formatSessionModel(model: { readonly providerID: string; readonly id: string; readonly variant?: string } | undefined): string {
  return model ? `${model.providerID}/${model.id}${model.variant && model.variant !== "default" ? `#${model.variant}` : ""}` : "none"
}

export function sessionPermissions(runID?: string, directory?: string, planDirectory?: string) {
  return runID ? [
    { action: "question", resource: "*", effect: "deny" as const },
    ...(planDirectory && directory && !inside(canonicalProject(directory), canonicalProject(planDirectory))
      ? [planDirectory, `${planDirectory}/*`].map((resource) => ({ action: "external_directory", resource, effect: "allow" as const })) : []),
  ] : []
}

function sessionMetadata(input: DagRunnerStart, previous?: Session.Metadata) {
  return {
    ...previous,
    ...(input.ownerSessionID ? { owner_session_id: input.ownerSessionID } : {}),
    ...(input.runID ? { iolaus_dag_run: input.runID } : {}),
    iolaus_dag_node: input.node.id,
    iolaus_dag_attempt: input.attempt,
    ...(input.identity ? { iolaus_execution_token: input.identity.token } : {}),
    ...(input.session ? { memory_policy: { version: 1, mode: input.session.memoryPolicy } } : {}),
  }
}

export function turnIdentity(ref: DagExecutionRef): DagTurnIdentity | undefined {
  return ref.turnMessageID && ref.identity ? { sessionID: ref.sessionID, token: ref.identity.token, messageID: ref.turnMessageID } : undefined
}

export function turnIndex(messages: readonly Message[], ref: DagExecutionRef): number {
  const id = ref.turnMessageID ?? (ref.identity && initialMessageID(ref.identity.token))
  return messages.findIndex((message) => ref.claimNudge
    ? message.type === "synthetic" && message.id === id && message.metadata?.iolaus_claim_nudge === true && message.metadata?.iolaus_execution_token === ref.identity?.token
    : ref.questionID
    ? message.type === "synthetic" && message.id === id && message.metadata?.iolaus_input_question === ref.questionID
      && message.metadata?.iolaus_execution_token === ref.identity?.token
    : message.type === "user" && (!id || message.id === id))
}

export function turnBoundary(messages: readonly Message[], ref: DagExecutionRef, deliveredAt?: (turn: DagTurnIdentity) => number | undefined): number {
  const marker = turnIndex(messages, ref)
  if (marker >= 0) return marker
  const turn = turnIdentity(ref)
  const at = turn && deliveredAt?.(turn)
  return at === undefined ? -1 : messages.findLastIndex((message) => message.type === "compaction" && message.status === "completed" && DateTime.toEpochMillis(message.time.created) >= at)
}

/**
 * Runs agent nodes as native OpenCode child sessions on the node's agent and
 * model, and judge nodes as one `generate.text` call. A judge has no session,
 * so its ref encodes the reply and `wait` returns it without a host round trip.
 */
export function createOpenCodeDagRunner(ctx: { readonly session: SessionApi; readonly model?: Pick<Context["model"], "list">; readonly experimental: { readonly generate: GenerateApi }; readonly location: { readonly directory: string } }, deliveredAt?: (turn: DagTurnIdentity) => number | undefined, options: { hydrateWorktree?: WorktreeHydrator; work?: BackgroundWork } = {}): DagRunner {
  const judgeReplies = new Map<string, string>()
  const quiescence = createQuiescence(ctx.session, options.work)
  const pendingPrompts = new Map<string, { readonly text: string; readonly inputs?: string; readonly clearInputs?: boolean; readonly wave?: WaveStamp }>()
  const { instructions } = ctx.session
  const verify = (ref: DagExecutionRef, wave?: WaveStamp & { readonly completedAt?: number }) => Effect.gen(function* () {
    if (!ref.identity || ref.sessionID.startsWith(JUDGE_REF)) {
      if (wave) return yield* new DagRunnerError({ message: "Missing team execution identity", nodeID: ref.nodeID, nonRetryable: true })
      return
    }
    const session = yield* ctx.session.get({ sessionID: ref.sessionID as never }).pipe(Effect.mapError(runnerError(ref.nodeID)))
    const drifts: string[] = []
    if (session.agent !== ref.identity.agent) drifts.push(`agent expected ${ref.identity.agent}, got ${session.agent ?? "none"}`)
    if (session.metadata?.iolaus_execution_token !== ref.identity.token) drifts.push("execution token differs")
    if (wave && (session.id !== ref.sessionID || session.fork || session.parentID || session.time?.archived
      || session.metadata?.owner_session_id !== wave.ownerSessionID || session.metadata?.iolaus_dag_run !== wave.runID
      || session.metadata?.iolaus_dag_node !== ref.nodeID || session.metadata?.iolaus_dag_attempt !== ref.attempt
      || canonicalJson(session.permissions) !== canonicalJson(sessionPermissions(wave.runID)))) drifts.push("team dispatch or permissions differ")
    if (wave?.completedAt !== undefined) {
      const busy = millis(session.time?.busy), idle = millis(session.time?.idle)
      if (session.outcome !== "succeeded" || busy > idle || idle > wave.completedAt) drifts.push("team session no longer settled on the source turn")
    }
    if (ref.directory !== undefined && canonicalProject(session.location.directory) !== canonicalProject(ref.directory))
      drifts.push(`directory expected ${ref.directory}, got ${session.location.directory}`)
    let modelDriftOnly = false
    if (!ref.identity.laneOnly) {
      const model = Model.Ref.parse(ref.identity.model)
      if (session.model?.providerID !== model.providerID || session.model?.id !== model.id
        || (session.model?.variant ?? "default") !== (model.variant ?? "default")) {
        modelDriftOnly = drifts.length === 0
        drifts.push(`model expected ${formatSessionModel(model)}, got ${formatSessionModel(session.model)}`)
      }
    }
    if (drifts.length) {
      return yield* new DagRunnerError({ message: `Execution identity drift for ${ref.nodeID}: ${drifts.join("; ")}. The session was not changed.`, nodeID: ref.nodeID, nonRetryable: true,
        ...(modelDriftOnly ? { modelDrift: true } : {}) })
    }
  })
  const admit = (ref: DagExecutionRef) => Effect.gen(function* () {
    const prompt = pendingPrompts.get(ref.sessionID)
    if (prompt === undefined) return
    yield* Effect.gen(function* () {
      yield* verify(ref, prompt.wave)
      pendingPrompts.delete(ref.sessionID)
      // Written before the prompt, so the child's first step already has its inputs.
      if (prompt.inputs !== undefined && instructions) yield* instructions.entry.put({ sessionID: ref.sessionID as never, key: INPUTS_ENTRY_KEY, value: prompt.inputs })
        .pipe(Effect.mapError(runnerError(ref.nodeID)))
      else if (prompt.clearInputs && instructions) yield* instructions.entry.remove({ sessionID: ref.sessionID as never, key: INPUTS_ENTRY_KEY }).pipe(Effect.mapError(runnerError(ref.nodeID)))
    }).pipe(Effect.mapError((error) => new DagRunnerError({ ...error, message: error.message, beforePrompt: true })))
    yield* ctx.session.prompt({ sessionID: ref.sessionID as never, text: prompt.text, delivery: "queue",
      ...(ref.identity ? { id: initialMessageID(ref.identity.token) as never } : {}) }).pipe(Effect.mapError(runnerError(ref.nodeID)))
    yield* verify(ref, prompt.wave)
  })
  const finish = (ref: DagExecutionRef, requests: readonly DagSteerRequest[] = [], recovering = false) => Effect.gen(function* () {
    const sessionID = ref.sessionID as never
    // A child that delegated is idle while its subagents work; its reply so far is not the node's result.
    yield* quiescence.settle(ref.sessionID).pipe(Effect.mapError(runnerError(ref.nodeID)))
    const session = yield* ctx.session.get({ sessionID }).pipe(Effect.mapError(runnerError(ref.nodeID)))
    const messages = yield* ctx.session.context({ sessionID }).pipe(Effect.mapError(runnerError(ref.nodeID)))
    yield* verify(ref)
    let after = ref.turnMessageID ? turnBoundary(messages, ref, deliveredAt) : -1
    if (recovering && options.work && session.outcome === "succeeded" && outstandingReports(ref.sessionID, messages.slice(Math.max(0, after))))
      return yield* new DagRunnerError({ message: "Background report delivery is unconfirmed after recovery; no prompt was replayed. Inspect the child session before retrying.", nodeID: ref.nodeID, nonRetryable: true })
    if (ref.turnMessageID && after < 0) return yield* new DagRunnerError({
      message: ref.claimNudge ? "claim_nudge_delivery_unresolved: nudge marker was not delivered" : ref.questionID ? "question_delivery_unresolved: reply marker was not delivered" : "Initial Flow turn marker was not delivered",
      nodeID: ref.nodeID, nonRetryable: true,
    })
    for (const request of requests) {
      const index = messages.findIndex((message) => message.type === "synthetic" && message.id === (request.receipt?.messageID ?? request.messageID))
      if (index < 0) return yield* new DagRunnerError({ message: `Steering delivery unresolved for ${request.requestID}; no delivered host message is visible. Nothing was replayed.`, nodeID: ref.nodeID })
      after = Math.max(after, index)
    }
    // A failed model turn that already received every supplement is a model failure: the supplements are in the
    // session's history, so continuing that session on another model keeps them.
    if (session.outcome === "failed") return yield* new DagRunnerError({ message: "Iolaus DAG child session failed", nodeID: ref.nodeID, model: true, deliveredRequests: requests.map((request) => request.requestID) })
    const text = assistantText(messages.slice(after + 1))
    if (requests.length && !text && !messages.slice(after + 1).some((message) => message.type === "assistant" && message.content.some((part) => part.type === "tool" && part.name === "iolaus_ask" && part.state.status === "completed"))) {
      return yield* new DagRunnerError({ message: "Steering result unresolved: no assistant reply follows the delivered supplement", nodeID: ref.nodeID })
    }
    if (session.outcome === "interrupted") return yield* new DagRunnerError({ message: "Iolaus DAG child session was interrupted", nodeID: ref.nodeID })
    return { payload: { text } }
  })
  const { switchModel, switchAgent, update } = ctx.session
  const startReuse = (input: DagRunnerStart, reuse: NonNullable<DagRunnerStart["reuseSession"]>, directory: string): Effect.Effect<DagExecutionRef | SessionReuseFallback, DagRunnerError> => Effect.gen(function* () {
    if (!switchModel || !update || !input.identity || !input.node.model) return "host_unsupported"
    const sessionID = reuse.ref.sessionID as never
    const { managed } = reuse
    const wave = managed && input.runID && input.ownerSessionID ? { runID: input.runID, ownerSessionID: input.ownerSessionID } : undefined
    if (managed && (!wave || !managed.runID || managed.runID === wave.runID || !reuse.onMutationStarted || input.attempt !== 1
      || input.node.worktree !== false || input.planDirectory || reuse.sourcePlanDirectory || reuse.fromNodeID !== input.node.id
      || reuse.ref.nodeID !== input.node.id || !reuse.ref.directory || !reuse.ref.turnMessageID || !reuse.ref.identity?.token
      || reuse.ref.identity.token === input.identity.token || reuse.ref.identity.agent !== input.node.agent || input.identity.agent !== input.node.agent
      || pendingPrompts.has(sessionID))) return "session_unavailable"
    const available = yield* Effect.exit(Effect.gen(function* () {
      if (managed) {
        if (yield* quiescence.busy(reuse.ref.sessionID)) return
      } else yield* quiescence.settle(reuse.ref.sessionID)
      const session = yield* ctx.session.get({ sessionID })
      const messages = yield* ctx.session.context({ sessionID })
      return { session, messages }
    }))
    if (available._tag === "Failure" || !available.value?.session || available.value.session.outcome !== "succeeded") return "session_unavailable"
    const { session, messages } = available.value
    const fromDir = canonicalProject(session.location.directory), toDir = canonicalProject(directory)
    if (reuse.ref.directory !== undefined && fromDir !== canonicalProject(reuse.ref.directory)) return "different_directory"
    const needsMove = fromDir !== toDir
    if (managed && needsMove) return "different_directory"
    if (needsMove && !reuse.ref.identity) return "session_unavailable"
    if (!managed && (yield* Effect.exit(verify(reuse.ref)))._tag === "Failure") return "session_unavailable"
    if (input.node.worktree && needsMove) return "different_directory"
    if (needsMove) {
      if (!ctx.session.move) return "host_unsupported"
      const validTarget = yield* Effect.exit(Effect.sync(() => !existsSync(fromDir) || (existsSync(directory) && realpathSync(directory) === toDir)))
      if (validTarget._tag === "Failure" || !validTarget.value) return "different_directory"
    }
    if (session.agent !== input.node.agent && !switchAgent) return "host_unsupported"
    const expectedSourcePerms = sessionPermissions(input.runID, reuse.ref.directory ?? fromDir, reuse.sourcePlanDirectory)
    const targetPerms = sessionPermissions(input.runID, directory, input.planDirectory)
    const actualPerms = (session as { permissions?: readonly unknown[] }).permissions
    if (actualPerms !== undefined && canonicalJson(actualPerms) !== canonicalJson(expectedSourcePerms)) return "session_unavailable"
    let contextWindow = DEFAULT_CONTEXT_WINDOW
    if (ctx.model) {
      const listed = yield* Effect.exit(ctx.model.list())
      if (listed._tag === "Success") {
        const target = Model.Ref.parse(input.node.model)
        const model = listed.value.data.find((model) => model.providerID === target.providerID && model.id === target.id)
        if (model?.limit?.context && model.limit.context > 0) contextWindow = model.limit.context
      }
    }
    const budget = checkReuseContextBudget(messages, reuse, contextWindow)
    if (budget) return budget
    if (managed && wave) {
      // An idle session can still have been used since settlement, even with unchanged metadata.
      const marker = turnIndex(messages, reuse.ref)
      // The real host appends an idle record after the assistant's final message.
      const tail = messages.slice(marker + 1).filter(message => message.type !== "idle")
      if (marker < 0 || (!reuse.ref.claimNudge && !reuse.ref.questionID && reuse.ref.turnMessageID !== initialMessageID(reuse.ref.identity!.token))
        || tail.at(-1)?.type !== "assistant" || tail.some(message => message.type === "user")
        || assistantText(tail) !== managed.reply || session.agent !== input.node.agent) return "session_unavailable"
      const checked = yield* Effect.exit(verify(reuse.ref, { ...wave, runID: managed.runID, completedAt: managed.completedAt }))
      if (checked._tag === "Failure" || !managed.current()) return "session_unavailable"
    }
    const previousModel = session.model ? normalizedModel(`${session.model.providerID}/${session.model.id}${session.model.variant ? `#${session.model.variant}` : ""}`) : "unknown"
    const targetModel = normalizedModel(input.node.model)
    const switchedAgent = session.agent !== input.node.agent ? { from: String(session.agent), to: input.node.agent! } : undefined
    const switchedModel = previousModel !== targetModel ? { from: previousModel, to: targetModel } : undefined
    let inputs = input.inputs
    if (inputs?.startsWith("<iolaus-dag-inputs>") && !messages.some((message) => message.type === "compaction" && message.status === "completed")) {
      const resolved = JSON.parse(inputs.slice("<iolaus-dag-inputs>".length, -"</iolaus-dag-inputs>".length)) as DagResolvedInput[]
      // The transcript already has the work, not the receipt computed after the turn.
      const retained = resolved.flatMap((entry) => {
        if (entry.node !== reuse.fromNodeID || (entry.field !== undefined && entry.field !== "payload")) return [entry]
        return entry.provenance?.receipt ? [{ ...entry, value: null, field: "receipt" }] : []
      })
      inputs = retained.length ? `<iolaus-dag-inputs>${JSON.stringify(retained).replaceAll("<", "\\u003c")}</iolaus-dag-inputs>` : undefined
    }
    const entry = inputs !== undefined && instructions !== undefined && new TextEncoder().encode(JSON.stringify(inputs)).length <= ENTRY_MAX_BYTES
    const prompt = needsMove
      ? `<iolaus-session-reuse from="${reuse.fromNodeID}" node="${input.node.id}" movedFrom="${fromDir}" directory="${toDir}">\nThis session was moved from ${fromDir} to ${toDir}. Use the existing conversation context for background, and execute all tools in the current working directory ${toDir}. Complete only this new node's task; do not repeat completed effects.\n</iolaus-session-reuse>\n\n${input.prompt}`
      : `<iolaus-session-reuse from="${reuse.fromNodeID}" node="${input.node.id}">\nUse the existing history and workspace. Complete only this new node's task; do not repeat completed effects.\n</iolaus-session-reuse>\n\n${input.prompt}`
    // A bare member ID would mark this wave's own result as superseded in a Flow handoff.
    const sourceID = managed ? `${reuse.fromNodeID}@${managed.runID}` : reuse.fromNodeID
    const ref: DagExecutionRef = { nodeID: input.node.id, attempt: input.attempt, sessionID: reuse.ref.sessionID, identity: input.identity, directory: managed ? session.location.directory : toDir,
      turnMessageID: initialMessageID(input.identity.token), reusedFrom: { nodeID: sourceID, sessionID: reuse.ref.sessionID,
        ...(switchedAgent ? { switchedAgent } : {}), ...(switchedModel ? { switchedModel } : {}), ...(needsMove ? { movedDirectory: { from: fromDir, to: toDir } } : {}) } }
    const model = input.node.model
    yield* Effect.gen(function* () {
      yield* (reuse.onMutationStarted?.() ?? Effect.void)
      const permsChanged = canonicalJson(expectedSourcePerms) !== canonicalJson(targetPerms)
      if (needsMove && permsChanged && expectedSourcePerms.some((rule) => rule.action === "external_directory"
        && !targetPerms.some((target) => canonicalJson(target) === canonicalJson(rule)))) {
        yield* update({ sessionID, permissions: sessionPermissions(input.runID) })
      }
      if (needsMove) {
        yield* ctx.session.move!({ sessionID, directory: directory as never })
        const moved = yield* ctx.session.get({ sessionID })
        if (canonicalProject(moved.location.directory) !== toDir) return yield* new DagRunnerError({ message: "Session move did not reach the target directory" })
      }
      if (switchedAgent) yield* switchAgent!({ sessionID, agent: Agent.ID.make(switchedAgent.to) })
      if (switchedModel) yield* switchModel({ sessionID, model: Model.Ref.parse(model) })
      yield* update({ sessionID, title: formatFlowSessionTitle(input.node, input.runName, input.runID), metadata: sessionMetadata(input, session.metadata),
        ...(permsChanged ? { permissions: targetPerms } : {}) })
      yield* verify(ref, wave)
    }).pipe(Effect.catchCause((cause) => Effect.fail(new DagRunnerError({ message: `Session handoff failed after mutation started; nothing was replayed: ${String(cause)}`, nodeID: input.node.id, nonRetryable: true }))))
    pendingPrompts.set(reuse.ref.sessionID, { text: entry ? prompt : composePrompt({ prompt, inputs }), ...(wave ? { wave } : {}), ...(entry ? { inputs } : { clearInputs: true }) })
    return ref
  })
  /**
   * Continues an earlier execution's session on the node's model: wait for it to stop, check it is still that
   * execution, switch the model, re-stamp the execution token and queue a continue prompt for `admit`.
   */
  const resume = (input: DagRunnerStart, from: DagExecutionRef, prefix: string) => Effect.gen(function* () {
    const sessionID = from.sessionID as never
    const nodeID = input.node.id
    yield* quiescence.settle(from.sessionID).pipe(Effect.mapError(runnerError(nodeID)))
    const session = yield* ctx.session.get({ sessionID }).pipe(Effect.mapError(runnerError(nodeID)))
    if (input.node.worktree && (!from.directory || canonicalProject(session.location.directory) !== canonicalProject(from.directory)))
      return yield* new DagRunnerError({ message: `Continuation session ${from.sessionID} is not in its worktree`, nodeID, nonRetryable: true })
    if (session.agent !== input.node.agent || (from.identity && session.metadata?.iolaus_execution_token !== from.identity.token))
      return yield* new DagRunnerError({ message: `Continuation session ${from.sessionID} changed agent or execution; nothing was continued`, nodeID, nonRetryable: true })
    if (session.outcome !== "failed" && session.outcome !== "succeeded")
      return yield* new DagRunnerError({ message: `Continuation session ${from.sessionID} ended ${session.outcome ?? "without an outcome"}; nothing was continued`, nodeID, nonRetryable: true })
    const previous = from.identity?.model ?? (session.model ? normalizedModel(`${session.model.providerID}/${session.model.id}${session.model.variant ? `#${session.model.variant}` : ""}`) : "unknown")
    yield* switchModel!({ sessionID, model: Model.Ref.parse(input.node.model!) }).pipe(Effect.mapError(runnerError(nodeID, true)))
    yield* update!({ sessionID, metadata: sessionMetadata(input, session.metadata) }).pipe(Effect.mapError(runnerError(nodeID)))
    // The session keeps its inputs entry; only the continue prompt is new.
    pendingPrompts.set(from.sessionID, { text: prefix + continuationPrompt(previous, input.node.model!) })
    return { nodeID, attempt: input.attempt, sessionID: from.sessionID, identity: input.identity, directory: from.directory,
      ...(from.worktreeHydration ? { worktreeHydration: from.worktreeHydration } : {}),
      ...(from.reusedFrom ? { reusedFrom: from.reusedFrom } : {}), ...(from.reuseFallback ? { reuseFallback: from.reuseFallback } : {}) }
  })
  return {
    ...(switchModel && update ? { continues: true } : {}),
    ownerModel: (owner) => Effect.gen(function* () {
      const session = yield* ctx.session.get({ sessionID: owner as never }).pipe(Effect.mapError((cause) => new DagRunnerError({ message: `Owner session is unavailable: ${String(cause)}`, cause })))
      if (!session.model) return yield* new DagRunnerError({ message: "Owner session has no model" })
      return normalizedModel(`${session.model.providerID}/${session.model.id}${session.model.variant ? `#${session.model.variant}` : ""}`)
    }),
    admit,
    verify,
    verifyTurn: (ref, assistantID, requests = []) => Effect.gen(function* () {
      yield* verify(ref)
      const messages = yield* ctx.session.context({ sessionID: ref.sessionID as never }).pipe(Effect.mapError(runnerError(ref.nodeID)))
      const marker = turnBoundary(messages, ref, deliveredAt)
      const caller = assistantID ? messages.findIndex((message) => message.type === "assistant" && message.id === assistantID) : messages.length
      return marker >= 0 && caller > marker && requests.every((request) => {
        const supplement = messages.findIndex((message) => message.type === "synthetic" && message.id === request.messageID && message.metadata?.iolaus_steer_request === request.requestID)
        return supplement >= 0 && supplement < caller
      })
    }),
    reply: (ref, question) => Effect.gen(function* () {
      yield* verify(ref)
      const data = JSON.stringify({ question: question.question, answer: question.answer }).replaceAll("<", "\\u003c")
      const receipt = yield* ctx.session.synthetic({ sessionID: ref.sessionID as never, id: question.continuationMessageID as never,
        delivery: "queue", resume: true,
        text: `<iolaus-input-reply>${data}</iolaus-input-reply>\nContinue the existing task using the answer as data. Do not repeat completed tool effects.`,
        metadata: { iolaus_input_question: question.questionID, iolaus_execution_token: question.token },
      }).pipe(Effect.mapError(runnerError(ref.nodeID)))
      return { messageID: String(receipt.id) }
    }),
    nudge: (ref, text, messageID) => Effect.gen(function* () {
      yield* verify(ref)
      const receipt = yield* ctx.session.synthetic({ sessionID: ref.sessionID as never, id: messageID as never, text, delivery: "queue", resume: true,
        metadata: { iolaus_claim_nudge: true, iolaus_execution_token: ref.identity!.token } }).pipe(Effect.mapError(runnerError(ref.nodeID)))
      return { messageID: String(receipt.id) }
    }),
    steer: (ref, request) => Effect.gen(function* () {
      yield* verify(ref)
      const receipt = yield* ctx.session.synthetic({ sessionID: ref.sessionID as never, id: request.messageID as never,
        text: request.text, delivery: "steer", resume: true,
        metadata: { iolaus_steer_request: request.requestID, iolaus_execution_token: ref.identity!.token, iolaus_input_revision: request.revision },
      }).pipe(Effect.mapError(runnerError(ref.nodeID)))
      return { messageID: String(receipt.id) }
    }),
    correctVerdict: (node, prompt) => Effect.gen(function* () {
      const model = Model.Ref.parse(node.model!)
      const reply = yield* ctx.experimental.generate.text({ prompt, model }).pipe(Effect.mapError(runnerError(node.id)))
      return reply.text
    }),
    start: (input) => Effect.gen(function* () {
      if (input.node.kind === "judge") {
        const model = input.node.model === undefined ? undefined : Model.Ref.parse(input.node.model)
        const reply = yield* ctx.experimental.generate.text({ prompt: composePrompt(input), ...(model ? { model } : {}) }).pipe(Effect.mapError(runnerError(input.node.id, true)))
        const key = `${JUDGE_REF}${input.node.id}:${input.attempt}:${Date.now()}`
        judgeReplies.set(key, reply.text)
        return { nodeID: input.node.id, attempt: input.attempt, sessionID: key, ...(input.identity ? { identity: input.identity } : {}) }
      }
      if (input.node.agent === undefined) return yield* new DagRunnerError({ message: `Iolaus DAG node ${input.node.id} has no execution target`, nodeID: input.node.id })
      const base = input.node.directory ?? input.directory ?? ctx.location.directory
      const tree = input.node.worktree ? yield* Effect.try({ try: () => {
        const runID = input.runID ?? "run"
        const target = nodeWorktree(base, runID, input.node.id)
        if (input.continueFrom && (!input.continueFrom.directory || canonicalProject(input.continueFrom.directory) !== canonicalProject(target.path)))
          throw new Error(`Continuation directory does not match worktree: ${target.path}`)
        const ensured = ensureWorktree(base, target.path, target.branch, { store: input.homeRepoStore, basePin: input.node.basePin,
          ownerKind: "flow", ownerKey: `${runID}:${input.node.id}`, existingOnly: Boolean(input.continueFrom), hydrate: options.hydrateWorktree })
        input.onWorktreeEnsured?.()
        return ensured
      }, catch: (cause) => new DagRunnerError({ message: cause instanceof Error ? cause.message : String(cause), nodeID: input.node.id,
        nonRetryable: Boolean(input.node.basePin || input.continueFrom) }) }) : undefined
      const directory = tree?.path ?? base, prefix = tree ? worktreePrompt(tree, base) : ""
      input.session?.bind(directory)
      const worktreeHydration = summarizeHydration(tree?.hydration)
      const provenance = { ...(tree?.baseRef ? { createdFromRef: tree.baseRef } : {}), ...(tree?.baseOid ? { createdFromOid: tree.baseOid } : {}),
        ...(worktreeHydration ? { worktreeHydration } : {}) }
      if (input.continueFrom && switchModel && update && input.node.model !== undefined && input.identity)
        return { ...yield* resume(input, input.continueFrom, prefix), ...provenance }
      let reuseFallback: SessionReuseFallback | undefined
      if (input.reuseSession) {
        const reused = yield* startReuse({ ...input, prompt: prefix + input.prompt }, input.reuseSession, directory)
        if (typeof reused !== "string") return { ...reused, ...provenance }
        reuseFallback = reused
      }
      const entry = input.inputs !== undefined && instructions !== undefined && new TextEncoder().encode(JSON.stringify(input.inputs)).length <= ENTRY_MAX_BYTES
      const prompt = prefix + (entry ? input.prompt : composePrompt(input))
      const session = yield* ctx.session.create({
        ...(input.session ? { id: input.session.id } : {}),
        title: formatFlowSessionTitle(input.node, input.runName, input.runID),
        agent: Agent.ID.make(input.node.agent),
        ...(input.node.model === undefined ? {} : { model: Model.Ref.parse(input.node.model) }),
        location: { directory: directory as never },
        ...(input.runID ? { permissions: sessionPermissions(input.runID, directory, input.planDirectory) } : {}),
        metadata: sessionMetadata(input),
      }).pipe(Effect.mapError(runnerError(input.node.id, true)))
      pendingPrompts.set(String(session.id), { text: prompt, ...(entry ? { inputs: input.inputs } : {}) })
      return { nodeID: input.node.id, attempt: input.attempt, sessionID: String(session.id), directory: tree?.path ?? session.location?.directory ?? directory,
        ...provenance, ...(input.identity ? { identity: input.identity } : {}), ...(reuseFallback ? { reuseFallback } : {}) }
    }),
    wait: (ref, requests) => Effect.gen(function* () {
      if (ref.sessionID.startsWith(JUDGE_REF)) {
        const text = judgeReplies.get(ref.sessionID)
        judgeReplies.delete(ref.sessionID)
        if (text === undefined) return yield* new DagRunnerError({ message: "Judge reply was lost", nodeID: ref.nodeID })
        return { payload: { text } }
      }
      yield* admit(ref)
      return yield* finish(ref, requests)
    }),
    reattach: (ref, requests) => Effect.gen(function* () {
      // A judge reply and an unsent prompt live only in the controller that started them.
      if (ref.sessionID.startsWith(JUDGE_REF) || pendingPrompts.has(ref.sessionID)) return undefined
      yield* ctx.session.wait({ sessionID: ref.sessionID as never }).pipe(Effect.mapError(runnerError(ref.nodeID)))
      const messages = yield* ctx.session.context({ sessionID: ref.sessionID as never }).pipe(Effect.mapError(runnerError(ref.nodeID)))
      // A continued session already holds earlier executions' prompts; only this execution's own prompt counts.
      const prompted = turnBoundary(messages, ref, deliveredAt) >= 0
      return prompted ? yield* finish(ref, requests, true) : undefined
    }),
    cancel: (ref, confirmIdle) => Effect.gen(function* () {
      if (ref.sessionID.startsWith(JUDGE_REF)) { judgeReplies.delete(ref.sessionID); return }
      pendingPrompts.delete(ref.sessionID)
      yield* quiescence.stop(ref.sessionID).pipe(Effect.mapError(runnerError(ref.nodeID)))
      if (confirmIdle || options.work?.pending(ref.sessionID).length) {
        // An interrupt request alone is not proof that a shared checkout is free.
        yield* quiescence.settle(ref.sessionID).pipe(Effect.timeout("5 seconds"), Effect.mapError(runnerError(ref.nodeID)))
        if (yield* quiescence.busy(ref.sessionID).pipe(Effect.mapError(runnerError(ref.nodeID))))
          return yield* new DagRunnerError({ message: "Session still has running descendants or background jobs", nodeID: ref.nodeID })
      }
    }),
  }
}
