import { existsSync } from "node:fs"
import type { ProjectRequest, ProjectView } from "../projects/schema"
import { Effect } from "effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { DagController } from "./controller"
import type { DagNodeRecord, DagNodeStatus, DagRunRecord, DagRunStatus, JsonValue, PlanTargetManifest } from "./types"
import { IOLAUS_DAG_RPC, type DagListCursor, type DagListView, type DagView } from "./rpc"
import type { HostPromptObserver } from "./host-prompts"
import { DagValidationError } from "./errors"
import { pendingGateNodes } from "./gate-forms"
import { classifyReview } from "./loop"
import { gitWorktreeMeta } from "./worktree"
import { normalizedModel } from "./rescue"
import { buildHomeRepoView, unbindHomeRepoBinding, type HomeRepoViewOptions } from "../homerepo/view"
import { canonicalTargetPath, realpathStrict } from "../shared/paths"
import type { HomeRepoStore } from "../state/home-repo-store"
import type { TeamView } from "../team/types"

const SETTLED_RUN: readonly DagRunStatus[] = ["completed", "failed", "cancelled", "interrupted"]
const IN_FLIGHT: readonly DagNodeStatus[] = ["ready", "starting", "running", "cancel_requested", "waiting_input"]
const SNAPSHOT_LIMITS = { task: 4000, result: 16000 }
const DETAIL_LIMITS = { task: 32000, result: 64000 }
const SNAPSHOT_LIMIT = 50
const LIST_LIMIT = 200

type RunView = DagView["runs"][number]
type NodeView = RunView["nodes"][number]
type HostProjection = Pick<HostPromptObserver, "project">
type SetLookup = Pick<HomeRepoStore, "findActiveSetForPath">

/** A reply's text is cut on its own, so a long reply still arrives as JSON and renders as Markdown; other payloads are cut as JSON. */
function projectResult(payload: JsonValue, limit: number) {
  if (payload !== null && typeof payload === "object" && !Array.isArray(payload)) {
    const text = payload.text
    if (typeof text === "string") {
      const truncatedResult = text.length > limit
      const excerpt = truncatedResult ? `${text.slice(0, limit)}…` : text
      const result = JSON.stringify({ ...payload, text: excerpt })
      // A reply can also carry structured fields. Bound their contribution independently of escaped text.
      if (result.length > limit && result.length - JSON.stringify(excerpt).length > limit) {
        return { result: JSON.stringify({ text: excerpt }), truncatedResult: true }
      }
      return { result, truncatedResult }
    }
  }
  const json = JSON.stringify(payload)
  return { result: json.slice(0, limit), truncatedResult: json.length > limit }
}

export function resultExcerpt(payload: JsonValue): string {
  return projectResult(payload, SNAPSHOT_LIMITS.result).result
}

/** A finished run has no work in flight; rows written before cancel settled every node show how the run ended instead. */
export function viewNodeStatus(run: DagRunStatus, node: DagNodeStatus): DagNodeStatus {
  if (!SETTLED_RUN.includes(run) || !IN_FLIGHT.includes(node)) return node
  return run === "cancelled" ? "cancelled" : "interrupted"
}

export function nodeSummary(title: string | undefined, prompt: string): string | undefined {
  if (title?.trim()) return title.trim().slice(0, 160)
  const lines = prompt.split("\n").map((raw) => {
    const line = raw.replace(/<\/?iolaus-[^>]*>/g, "").trim()
      .replace(/^(?:(?:#{1,6}|\d+[.)])\s+)+/, "")
      .replace(/^(\*\*|__)(.+?)\1/, "$2")
      .trim()
    if (!line || /^(?:[-=*_]\s*){3,}$/.test(line)) return { text: "" }
    const bracket = /^\[([^\]]+)\]\s*:?$/.exec(line)
    if (bracket) return { section: bracket[1].trim(), text: "" }
    const label = /^(TASK|GOAL|REQUEST|CONTEXT)\s*(?::\s*(.*))?$/i.exec(line)
    if (label) return { section: label[1], text: label[2]?.trim() ?? "" }
    if (/^(EXPECTED OUTCOME|DOWNSTREAM)\s*:?$/i.test(line)) return { section: line, text: "" }
    return { text: line }
  })
  let preferred = false
  for (const line of lines) {
    if (line.section !== undefined) preferred = /^(TASK|GOAL|REQUEST)$/i.test(line.section)
    if (preferred && line.text) return line.text.length > 160 ? `${line.text.slice(0, 159)}…` : line.text
  }
  const first = lines.find((line) => line.text)?.text
  return first && first.length > 160 ? `${first.slice(0, 159)}…` : first
}

function projectPlanTarget(run: DagRunRecord, node: DagNodeRecord, targets: readonly PlanTargetManifest[]): NodeView["planTarget"] {
  if (!run.authorizedPlan) return undefined
  const directory = node.execution?.directory ?? node.result?.provenance.execution?.directory ?? node.definition.directory ?? run.definition.directory
  const canonical = directory ? canonicalTargetPath(directory) : undefined
  const target = targets.find((item) => item.ticketIDs.some((ticketID) => node.definition.id === `t${ticketID}`))
    ?? targets.find((item) => canonical !== undefined && (canonical === canonicalTargetPath(item.directory)
      || (item.workingDirectory !== undefined && canonical === canonicalTargetPath(item.workingDirectory))))
  if (!target) return undefined
  return { ownership: target.ownership, cleanupEligible: target.cleanupEligible,
    ...(target.baseRef !== undefined ? { baseRef: target.baseRef } : {}),
    ...(target.reviewBaseOid !== undefined ? { reviewBaseOid: target.reviewBaseOid } : {}),
    ...(target.prBaseBranch !== undefined ? { prBaseBranch: target.prBaseBranch } : {}) }
}

function nodeOverview(run: DagRunRecord, node: DagNodeRecord, targets: readonly PlanTargetManifest[] = [], sets?: SetLookup): NodeView {
  const { id, kind = "agent", agent = "", model = "", dependsOn, fallbackModels, prompt } = node.definition
  const title = kind === "gate" ? node.definition.title : nodeSummary(node.definition.title, prompt)
  const failedModels = node.recovery?.failedModels
  const review = classifyReview(node, run.definition)
  const createdFromRef = node.execution?.createdFromRef ?? node.result?.provenance.execution?.createdFromRef
  const createdFromOid = node.execution?.createdFromOid ?? node.result?.provenance.execution?.createdFromOid
  const hydration = node.execution?.worktreeHydration ?? node.result?.provenance.execution?.worktreeHydration
  const directory = kind === "agent" ? node.execution?.directory ?? node.result?.provenance.execution?.directory ?? node.definition.directory : undefined
  const base = directory ?? run.definition.directory
  const planTarget = projectPlanTarget(run, node, targets)
  const removed = directory && !existsSync(directory) && (node.definition.worktree || createdFromOid || hydration)
  const meta = kind === "agent" && base && !removed ? gitWorktreeMeta(base) : undefined
  const worktreeState = removed ? "removed" : meta?.colocatedJj ? "jj-colocated" : undefined
  const worktree = kind === "agent" && (node.definition.worktree || meta?.worktree || removed)
  const worktreeSet = directory && !removed && existsSync(directory) ? sets?.findActiveSetForPath(directory)?.taskKey : undefined
  return {
    id, status: viewNodeStatus(run.status, node.status), attempt: node.attempt,
    ...(title ? { title } : {}),
    kind, agent, model, dependsOn: [...dependsOn],
    ...(node.definition.reference === undefined ? {} : { reference: node.definition.reference }),
    ...(directory ? { directory } : {}),
    ...(worktree ? { worktree: true } : {}),
    ...(worktreeState ? { worktreeState } : {}),
    ...(worktreeSet === undefined ? {} : { worktreeSet }),
    ...(createdFromRef ? { createdFromRef } : {}), ...(createdFromOid ? { createdFromOid } : {}),
    ...(planTarget ? { planTarget } : {}),
    ...(hydration ? { worktreeHydration: { provider: hydration.provider, status: hydration.status,
      ...(hydration.files === undefined ? {} : { files: hydration.files }), ...(hydration.reflinked === undefined ? {} : { reflinked: hydration.reflinked }),
      ...(hydration.hooks === undefined ? {} : { hooks: hydration.hooks }), ...(hydration.error === undefined ? {} : { error: hydration.error }) } } : {}),
    ...(meta?.branch && (!node.definition.worktree || meta.worktree) ? { branch: meta.branch } : {}),
    ...(fallbackModels?.length ? { fallbackModels: [...fallbackModels] } : {}),
    ...(failedModels?.length ? { failedModels: [...failedModels] } : {}),
    ...(review ? { review } : {}),
    ...(node.execution?.sessionID !== undefined ? { sessionID: node.execution.sessionID } : {}),
    ...(node.result ? { resultAttempt: node.result.attempt } : {}),
  }
}

function runView(run: DagRunRecord, nodes: NodeView[]): RunView {
  return {
    runID: run.runID, name: run.name, generation: run.generation,
    status: run.status, createdAt: run.createdAt, updatedAt: run.updatedAt,
    ...(run.definition.observed ? { observed: true } : {}),
    ...(run.definition.observedBatch ? { observedBatch: run.definition.observedBatch } : {}),
    ...(run.definition.managed ? { managed: true } : {}),
    ...(run.definition.loop ? { reviewRounds: run.definition.loop.maxRounds } : {}),
    ...(run.definition.directory ? { directory: run.definition.directory } : {}),
    ...(run.definition.reference === undefined ? {} : { reference: run.definition.reference }),
    nodes,
  }
}

function projectSessionReusedFrom(node: DagNodeRecord): NodeView["sessionReusedFrom"] {
  const reused = node.result?.provenance.sessionReusedFrom ?? node.execution?.reusedFrom
  if (!reused) return undefined
  return {
    nodeID: reused.nodeID,
    ...(reused.switchedModel ? { switchedModel: { from: reused.switchedModel.from, to: reused.switchedModel.to } } : {}),
    ...(reused.switchedAgent ? { switchedAgent: { from: reused.switchedAgent.from, to: reused.switchedAgent.to } } : {}),
    ...(reused.movedDirectory ? { movedDirectory: { from: reused.movedDirectory.from, to: reused.movedDirectory.to } } : {}),
  }
}

function projectReceipt(node: DagNodeRecord): NodeView["receipt"] {
  const receipt = node.result?.provenance.receipt
  if (!receipt) return undefined
  return {
    status: receipt.status,
    checksPassed: [...receipt.checksPassed],
    ...(receipt.unverifiedClaims?.length ? { unverifiedClaims: [...receipt.unverifiedClaims] } : {}),
    ...(receipt.unresolvedVerifyIssues ? { unresolvedVerifyIssues: receipt.unresolvedVerifyIssues } : {}),
    ...(receipt.unresolvedVerifyDetails?.length ? { unresolvedVerifyDetails: receipt.unresolvedVerifyDetails.map((detail) => ({ ...detail })) } : {}),
    ...(receipt.nudges ? { nudges: receipt.nudges } : {}),
  }
}

function nodeDetails(run: DagRunRecord, node: DagNodeRecord, limits: typeof SNAPSHOT_LIMITS, host?: HostProjection, targets: readonly PlanTargetManifest[] = [], sets?: SetLookup): Effect.Effect<NodeView> {
  return Effect.gen(function* () {
    const { kind, prompt } = node.definition
    const truncatedTask = prompt.length > limits.task
    const question = node.question
    const phase = question?.phase === "open" ? question.answeredBy ? "answer_received" : "awaiting_answer"
      : question?.phase === "reserved" ? "resuming" : question?.phase === "unresolved" ? "unresolved" : undefined
    const prompts = host ? yield* host.project(run, node) : undefined
    const sessionReusedFrom = projectSessionReusedFrom(node)
    const sessionReuseFallback = node.result?.provenance.sessionReuseFallback ?? node.execution?.reuseFallback
    const rescued = node.result?.provenance.rescue || (node.recovery?.rescue && normalizedModel(node.definition.model ?? "") === node.recovery.rescue.model)
    const receipt = projectReceipt(node)
    return {
      ...nodeOverview(run, node, targets, sets),
      ...(kind === "gate" ? { prompt } : prompt ? { task: truncatedTask ? `${prompt.slice(0, limits.task - 1)}…` : prompt, truncatedTask } : {}),
      ...(node.error !== undefined ? { error: node.error } : {}),
      ...(node.result ? projectResult(node.result.payload, limits.result) : {}),
      ...(question && phase ? { question: { id: question.questionID, text: question.question, phase, createdAt: question.createdAt,
        ...(question.answeredBy ? { answeredBy: question.answeredBy } : {}) } } : {}),
      ...(prompts?.hostPrompts.length ? { hostPrompts: prompts.hostPrompts } : {}),
      ...(prompts?.promptSessions.length ? { promptSessions: prompts.promptSessions } : {}),
      ...(sessionReusedFrom ? { sessionReusedFrom } : {}),
      ...(sessionReuseFallback ? { sessionReuseFallback } : {}),
      ...(rescued ? { rescued: true } : {}),
      ...(receipt ? { receipt } : {}),
    }
  })
}

function projectRuns(controller: DagController, sessionID: string, records: readonly DagRunRecord[], limits: typeof SNAPSHOT_LIMITS, host?: HostProjection, homeRepo?: HomeRepoViewOptions): Effect.Effect<DagView> {
  return Effect.gen(function* () {
    const total = yield* controller.countRuns(sessionID)
    const runs = yield* Effect.forEach(records, (run) => {
      const targets = run.authorizedPlan ? controller.planTargets?.(run.runID) ?? [] : []
      return Effect.map(Effect.forEach(run.nodes, (node) => nodeDetails(run, node, limits, host, targets, homeRepo?.enabled ? homeRepo.store : undefined)), (nodes) => runView(run, nodes))
    })
    const summary = homeRepo?.enabled ? homeRepo.store?.homeSummary(homeRepo.homeRoot) : undefined
    return { runs, total, ...(summary ? { homeRepo: summary } : {}) }
  })
}

export function dagView(controller: DagController, sessionID: string, host?: HostProjection, runID?: string, homeRepo?: HomeRepoViewOptions): Effect.Effect<DagView> {
  return Effect.gen(function* () {
    const recent = yield* controller.list(sessionID, { limit: SNAPSHOT_LIMIT })
    const older = runID && !recent.some((run) => run.runID === runID) ? yield* controller.viewRun(runID, sessionID) : undefined
    return yield* projectRuns(controller, sessionID, older ? [...recent, older] : recent, SNAPSHOT_LIMITS, host, homeRepo)
  })
}

export function dagListView(controller: DagController, sessionID: string, cursor?: DagListCursor, homeRepo?: HomeRepoViewOptions): Effect.Effect<DagListView> {
  return Effect.gen(function* () {
    const records = yield* controller.list(sessionID, { limit: LIST_LIMIT + 1, includeQuestions: false, cursor })
    const total = yield* controller.countRuns(sessionID)
    const last = records.length > LIST_LIMIT ? records[LIST_LIMIT - 1] : undefined
    const summary = homeRepo?.enabled ? homeRepo.store?.homeSummary(homeRepo.homeRoot) : undefined
    return {
      runs: records.slice(0, LIST_LIMIT).map((run) => {
        const targets = run.authorizedPlan ? controller.planTargets?.(run.runID) ?? [] : []
        return runView(run, run.nodes.map((node) => nodeOverview(run, node, targets, homeRepo?.enabled ? homeRepo.store : undefined)))
      }),
      total,
      ...(summary ? { homeRepo: summary } : {}),
      ...(last ? { more: true, nextCursor: { updatedAt: last.updatedAt, runID: last.runID } } : {}),
    }
  })
}

function projectTeamView(view: TeamView): TeamView {
  return {
    id: view.id,
    goal: view.goal,
    status: view.status,
    members: view.members.map(({ id, agent }) => ({ id, agent })),
    tasks: view.tasks.map((task) => ({
      id: task.id,
      title: task.title,
      status: task.status,
      ...(task.assignee !== undefined ? { assignee: task.assignee } : {}),
      ...(task.dependsOn !== undefined ? { dependsOn: [...task.dependsOn] } : {}),
      ...(task.owner !== undefined ? { owner: task.owner } : {}),
      ...(task.report !== undefined ? { report: task.report } : {}),
      ...(task.interrupted === true ? { interrupted: true as const } : {}),
      ...(task.runID !== undefined ? { runID: task.runID } : {}),
      ...(task.attempt !== undefined ? { attempt: task.attempt } : {}),
    })),
    messages: view.messages.map(({ from, to, text, at }) => ({ from, to, text, at })),
    runs: view.runs.map((run) => ({
      runID: run.runID,
      status: run.status,
      members: run.members.map(({ id, status }) => ({ id, status })),
    })),
  }
}

export function registerDagRpc(ctx: Pick<Context, "rpc" | "location" | "session">, controller: DagController, host?: HostPromptObserver, homeRepo?: HomeRepoViewOptions, team?: (sessionID: string, runID?: string) => TeamView | undefined,
  projects?: (request: ProjectRequest) => Effect.Effect<ProjectView>, settling?: (sessionID: string) => readonly string[]) {
  const home = homeRepo ?? { homeRoot: ".", enabled: false }
  const activity = <T extends DagView | DagListView>(view: T): T => {
    if (settling) for (const run of view.runs) for (const node of run.nodes) {
      if (node.status !== "running" || !node.sessionID || node.question || node.hostPrompts?.length) continue
      const reasons = settling(node.sessionID)
      if (reasons.length) node.settling = [...reasons]
    }
    return view
  }
  return ctx.rpc.register(IOLAUS_DAG_RPC, {
    projects: request => projects ? projects(request) : Effect.succeed({ items: [], writable: false, error: "Projects unavailable" }),
    snapshot: ({ sessionID, runID }) => Effect.map(dagView(controller, sessionID, host, runID, homeRepo), activity),
    detail: ({ sessionID, runID }) => Effect.gen(function* () {
      const run = yield* controller.viewRun(runID, sessionID)
      const timelines = new Map<string, NonNullable<NodeView["timeline"]>>()
      if (run) for (const { nodeID, type, createdAt } of controller.recentNodeEvents(run)) {
        const events = timelines.get(nodeID) ?? []
        events.push({ type, createdAt })
        timelines.set(nodeID, events)
      }
      const pending = run && ctx.session.form && run.nodes.some(node => node.status === "waiting_approval")
        ? yield* ctx.session.form.list({ sessionID: run.ownerSessionID }).pipe(
          Effect.map(forms => pendingGateNodes(run, forms)),
          // If the host cannot say whether a form is already open, do not offer a second one.
          Effect.orElseSucceed(() => new Set(run.nodes.filter(n => n.status === "waiting_approval").map(n => n.definition.id))))
        : undefined
      const view = yield* projectRuns(controller, sessionID, run ? [run] : [], DETAIL_LIMITS, host, homeRepo)
      for (const node of view.runs[0]?.nodes ?? []) {
        if (pending?.has(node.id)) node.nativeGatePending = true
        const events = timelines.get(node.id)
        if (events) node.timeline = events
      }
      return activity(view)
    }),
    list: ({ sessionID, cursor }) => Effect.map(dagListView(controller, sessionID, cursor, homeRepo), activity),
    team: ({ sessionID, runID, summaryOnly }) => Effect.sync(() => {
      const view = team?.(sessionID, runID)
      // The always-mounted sidebar needs only task progress, never reports or mail.
      if (summaryOnly) return view?.status === "active"
        ? { summary: { done: view.tasks.filter(task => task.status === "done").length, total: view.tasks.length } }
        : {}
      return view ? { team: projectTeamView(view) } : {}
    }),
    homeRepo: ({ includeDirty, preview, cachedRegistry }) => buildHomeRepoView({ ...home, includeDirty, preview, cachedRegistry }),
    homeRepoUnbind: (input, call) => Effect.gen(function* () {
      if (!home.enabled || !home.store) return yield* Effect.fail(new Error("home_repo_disabled: Home Repo bindings are unavailable"))
      const store = home.store
      if (home.sync) yield* home.sync.refresh()
      yield* Effect.try({ try: () => unbindHomeRepoBinding(store, home.homeRoot, input), catch: cause => cause as Error })
    }).pipe(Effect.mapError(error => {
        const reason = error.message
        return call.error("rejected", reason, { reason, code: /^([a-z_]+):/.exec(reason)?.[1] ?? "invalid_action" })
      }), Effect.tap(() => home.onChanged?.() ?? Effect.void), Effect.flatMap(() => buildHomeRepoView({ ...home, cachedRegistry: true }))),
    action: (input, call) => {
      const nodeID = input.nodeID
      const act: Effect.Effect<unknown, Error> = input.action === "reply" ? controller.reply(input.runID, input.sessionID, input.nodeID, input.answer, "user", input.questionID, input.generation)
        : input.action === "permissionReply" ? (host?.permissionReply(input) ?? Effect.fail(new DagValidationError("host_prompt_unavailable: Host permission observer unavailable")))
        : input.action === "cancel" ? controller.cancel(input.runID, input.sessionID, input.generation)
        : input.action === "approve" || input.action === "reject" ? (nodeID
          ? controller[input.action](input.runID, input.sessionID, nodeID, input.note, input.generation, input.attempt)
          : Effect.fail(new Error("nodeID is required for gate decisions")))
        : controller.retry(input.runID, input.sessionID, nodeID, input.generation)
      // Desktop can outlive a session move. Check the host's authoritative location
      // before entering the controller, which fences generation and attempt on commit.
      const guarded = (input.action === "approve" || input.action === "reject") && input.attempt !== undefined
        ? ctx.session.get({ sessionID: input.sessionID as never }).pipe(
          Effect.mapError(() => new DagValidationError("owner_unavailable: Session no longer available")),
          Effect.flatMap((session) => {
            const owner = session.location?.directory
            const local = ctx.location.directory
            // Aliases of the exact same checkout are safe; a nested directory or
            // another worktree is not. Missing or unresolvable paths fail closed.
            if (session.id === input.sessionID && owner && local) {
              try {
                const root = realpathStrict(local)
                if (root && realpathStrict(owner) === root) return act
              } catch { /* Filesystem errors cannot grant approval. */ }
            }
            return Effect.fail(new DagValidationError("owner_moved: Session location changed"))
          }))
        : act
      return guarded.pipe(
        Effect.flatMap(() => dagView(controller, input.sessionID, host, undefined, homeRepo)),
        Effect.map(activity),
        Effect.catch((error) => {
          const reason = error.message
          const code = /^([a-z_]+):/.exec(reason)?.[1] ?? "invalid_action"
          return Effect.fail(call.error("rejected", reason, { reason, code }))
        }),
      )
    },
  })
}
