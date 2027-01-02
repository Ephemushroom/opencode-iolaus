import type { SessionStateStore } from "../state/database"
import type { HomeRepoStore } from "../state/home-repo-store"
import { Cause, Effect, Exit, Stream, type Scope } from "effect"
import { Agent, Skill, Tool } from "@opencode/plugin/effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { Session } from "@opencode/schema/session"
import type { Options } from "../config/options"
import type { DagController, DagControllerOptions } from "../dag/controller"
import { DAG_CHILD_MARKER } from "../prompts/modes/mode-dag"
import { agentName, categoryName } from "../prompts/catalog"
import { commandMarker, commandOwner, parseCommand, wikiRequest } from "./command"
import { clearGoal, createGoalRuntime, createGoalTools, extendGoal, GOAL_CONTROLS, readGoal, resumeGoal, saveGoal, setGoal, updateGoal } from "./goal"
import { denial, inheritPlanning, resolvePolicy, type RoleRecord } from "./guard"
import { PLANNING_MARKER, resolvePlan } from "./plan"
import { parseStartWork } from "./startwork"
import { prepareStartWorkWithBaselines } from "./targets"
import { atlasTicketValid } from "./authorization"
import type { DagReference } from "../dag/directory"
import { isTopLevel, nativeSessionTree, subagentTargets, tierDenial, type TierSource } from "./tier"
import { INDEPENDENT_SESSION_TOOLS, SESSION_PROMPT_TOOL } from "../host/session-tools"
import { agentMarker } from "../host/registration"
import { asRecord } from "../shared/record"
import { DagValidationError } from "../dag/errors"
import { HOMEREPO_MUTATION_TOOLS } from "../homerepo/schema"
import { homeRepoMutationAncestry } from "../homerepo/ancestry"
import type { WorktreeHydrator } from "../homerepo/worktrunk"
import { mutatedPaths } from "../verify/run"
import { MUTATION_TOOLS } from "../config/verification"

type Trace = (event: string, data?: Record<string, unknown>) => void

export interface RoleHost {
  readonly hasBlockingShell?: (sessionID: string, shellID: string) => boolean
  readonly beforePlan?: (sessionID: string) => Effect.Effect<void>
  readonly projectConflict?: (paths: string[], sessionID: string) => boolean
  readonly resolveRepositories?: DagControllerOptions["resolveRepositories"]
  readonly baselineAccess?: (owner: string) => Effect.Effect<(path: string) => boolean, DagValidationError>
  readonly hydrateWorktree?: WorktreeHydrator
  readonly controller: DagController
  readonly source: (sessionID: string) => Effect.Effect<TierSource, DagValidationError>
  /** Where plans are read: the session's directory. */
  readonly directory: (sessionID: string) => Effect.Effect<string>
  readonly state: SessionStateStore
  readonly homeRepoStore?: HomeRepoStore
  readonly trace: Trace
}

export function readRole(state: SessionStateStore, sessionID: string): RoleRecord | undefined {
  const role = state.read("role", sessionID) as RoleRecord | undefined
  return role !== undefined && role !== null && ["planning", "ticket", "orchestrator"].includes(role.role) ? role : undefined
}

export function saveRole(state: SessionStateStore, sessionID: string, role: RoleRecord): void {
  state.save("role", sessionID, role)
}

// Registration leaves a user's same-named agent alone. Only an independent session
// at this location may rely on the host's own edit rules instead of our planner globs.
function customPrometheus(ctx: Context, sessionID: Session.ID) {
  return Effect.gen(function* () {
    const session = yield* ctx.session.get({ sessionID })
    if (session.id !== sessionID || session.agent !== "prometheus" || !isTopLevel(session) || session.fork || session.metadata?.iolaus_dag_run !== undefined ||
      session.location?.directory !== ctx.location.directory || session.location.workspaceID !== ctx.location.workspaceID) return false
    const { data } = yield* ctx.agent.get({ agentID: session.agent, location: session.location })
    return data?.id === session.agent && typeof data.system === "string" && !!data.system.trim() && data.system !== agentMarker("prometheus")
  }).pipe(Effect.orElseSucceed(() => false))
}

type SessionInfo = { readonly agent?: unknown; readonly parentID?: unknown; readonly metadata?: Record<string, unknown> }

/** A goal loops only in a top-level Hephaestus session: not a subagent, not a DAG node. */
export function isGoalSessionInfo(session: SessionInfo): boolean {
  return String(session.agent ?? "") === "hephaestus" && session.parentID === undefined && session.metadata?.iolaus_dag_node === undefined
}

/**
 * Wires the role policy into the host: the prompt hook switches a command's session
 * to its owning agent only at the top level, records planning and trusted ticket roles, starts /start-work runs and
 * sets Hephaestus goals; the tool hook enforces the policy before every tool call;
 * the event stream drives the goal loop.
 */
export function registerRoles(ctx: Context, options: Options, host: RoleHost): Effect.Effect<void, never, Scope.Scope> {
  return Effect.gen(function* () {
    const { state, trace } = host
    const sessionInfo = (sessionID: string) => ctx.session.get({ sessionID: sessionID as never }).pipe(
      Effect.map((session) => session as unknown as SessionInfo),
      Effect.catch(() => Effect.succeed(undefined as SessionInfo | undefined)))
    const isGoalSession = (sessionID: string) => options.agents.includes("hephaestus")
      ? sessionInfo(sessionID).pipe(Effect.map((session) => session !== undefined && isGoalSessionInfo(session)))
      : Effect.succeed(false)

    yield* ctx.session.hook("prompt", (event) => Effect.gen(function* () {
      if (event.metadata?.sessionOrigin !== undefined) return
      const text = event.prompt.text ?? ""
      const sessionID = String(event.sessionID)
      const session = yield* sessionInfo(sessionID)
      if (!session) return
      if (text.includes(PLANNING_MARKER) && !isTopLevel(session)) {
        saveRole(state, sessionID, { role: "planning" })
        trace("iolaus.role.recorded", { sessionID, role: "planning" })
      }
      const ticket = String(session.agent ?? "") === "atlas" && !isTopLevel(session)
        ? (yield* host.source(sessionID).pipe(Effect.catch(() => Effect.succeed(undefined))))?.atlasPlan : undefined
      if (ticket) {
        saveRole(state, sessionID, { role: "ticket", plan: ticket })
        trace("iolaus.role.recorded", { sessionID, role: "ticket", plan: ticket })
      }
      // DAG workers and planning consults carry markers of their own; their text is never a user command.
      if (!isTopLevel(session) || ticket || text.includes(PLANNING_MARKER) || text.includes(DAG_CHILD_MARKER)) return
      const command = parseCommand(text, options.modes)
      if (!command && wikiRequest(text)) {
        const skills = event.prompt.skills ??= []
        if (!skills.some(skill => skill.id === "wiki")) skills.push({ id: Skill.ID.make("wiki") })
      }
      let agent = String(session.agent ?? "")
      const owner = commandOwner(command?.name)
      if (owner && !options.agents.includes(owner)) {
        event.metadata = { ...event.metadata, iolaus_switch_failed: owner }
        return
      }
      if (owner && options.agents.includes(owner) && agent !== owner) {
        const switched = yield* Effect.exit(ctx.session.switchAgent({ sessionID: event.sessionID, agent: Agent.ID.make(owner) }))
        // Only the agent changes: the session keeps the model the user chose, whatever the owner's pinned lane model.
        trace("iolaus.command.agent", { sessionID, command: command?.name, from: agent || null, to: owner, ok: Exit.isSuccess(switched) })
        if (Exit.isSuccess(switched)) agent = owner
        else {
          event.metadata = { ...event.metadata, iolaus_switch_failed: owner }
          return
        }
      }
      if (command?.name === "start-work" && agent === "atlas") {
        const directory = yield* host.directory(sessionID)
        const reject = (errors: readonly string[]) => {
          event.prompt.text = `${commandMarker("start-work")}\n/start-work did not start. Tell the user what to fix and do not implement anything:\n${errors.map((error) => `- ${error}`).join("\n")}`
          trace("iolaus.startwork.rejected", { sessionID, errors })
        }
        const parsed = parseStartWork(command.args)
        if (!parsed.ok) return reject([parsed.error])
        const result = resolvePlan(directory, parsed.args.plan)
        if (!result.ok) return reject(result.errors)
        let references: readonly DagReference[] = []
        if (result.plan.tickets.some((ticket) => ticket.repo !== undefined)) {
          if (!ctx.reference) return reject(["Reference registry is unavailable; **Repo:** requires registered local references"])
          const listed = yield* Effect.exit(ctx.reference.list())
          if (Exit.isFailure(listed)) return reject(["Reference registry is unavailable; **Repo:** requires registered local references"])
          references = listed.value.data
        }
        if (host.beforePlan) yield* host.beforePlan(sessionID)
        const prepared = yield* Effect.exit(Effect.gen(function* () {
          const repositories = host.resolveRepositories ? yield* host.resolveRepositories(references.length ? references : undefined) : options.homeRepo.repositories
          const baselineAccess = host.baselineAccess && repositories.some(repo => repo.baseline) ? yield* host.baselineAccess(sessionID) : undefined
          return yield* Effect.tryPromise({ try: signal => prepareStartWorkWithBaselines(result.plan, directory, parsed.args, references,
            { store: host.homeRepoStore, repositories, hydrateWorktree: host.hydrateWorktree, baselineAccess, signal }),
            catch: error => new DagValidationError(error instanceof Error ? error.message : String(error)) })
        }))
        if (Exit.isFailure(prepared)) return reject([String((Cause.squash(prepared.cause) as Error)?.message ?? "the plan targets could not be prepared")])
        const { definition, deliveries, manifests, claimIDs, releaseClaims } = prepared.value
        for (const delivery of deliveries) trace("iolaus.startwork.worktree", { sessionID, path: delivery.directory, branch: delivery.branch, pr: delivery.pr, ship: delivery.ship,
          ...(prepared.value.hydrations.has(delivery.directory) ? { hydration: prepared.value.hydrations.get(delivery.directory) } : {}) })
        const created = yield* Effect.exit(host.controller.create(definition, sessionID, result.plan.slug, { manifests, claimIDs }).pipe(Effect.ensuring(Effect.sync(releaseClaims))))
        if (Exit.isFailure(created)) {
          const message = Cause.squash(created.cause) instanceof Error ? (Cause.squash(created.cause) as Error).message : "the run could not be created"
          event.prompt.text = `${commandMarker("start-work")}\n/start-work did not start: ${message}. Tell the user; do not implement anything.`
          trace("iolaus.startwork.rejected", { sessionID, errors: [message] })
          return
        }
        const run = created.value
        saveRole(state, sessionID, { role: "orchestrator", plan: result.plan.slug, runID: run.runID })
        trace("iolaus.startwork.started", { sessionID, plan: result.plan.slug, runID: run.runID, tickets: result.plan.tickets.map((t) => t.id) })
        const where = deliveries.length ? ` in ${deliveries.map((delivery) => `the worktree ${delivery.directory} on branch ${delivery.branch}`).join(", ")}` : ""
        const after = parsed.args.ship ? " After approval Atlas opens each repository's PR, watches CI and merges once checks pass. Only created delivery worktrees are removed after merge; borrowed worktrees are retained." : parsed.args.makePr ? " After approval Atlas opens each repository's PR; report its URL." : ""
        const reviews = parsed.args.noReview || (parsed.args.light && result.plan.tickets.length === 1)
          ? "no independent review (ticket verification and claim receipts), then an accept gate"
          : parsed.args.light ? "one combined Standards and Spec review, a fix pass if it fails, and an accept gate"
          : "Standards and Spec reviews, a fix pass if either fails, and an accept gate"
        event.prompt.text = `${commandMarker("start-work")}\nIolaus started run ${run.runID} for plan "${result.plan.slug}"${where}: ${result.plan.tickets.length} ticket(s), each in its own Atlas session, then ${reviews}.${after} Report the run_id and remain available while it continues in the background. Use flow_inspect with run_id and optional node_id on demand; wait:true blocks across gates and child questions. Use flow_control for reply and explicit user approval/rejection. Gate, question and completion/failure notices wake this conversation. When it pauses at the accept gate, show the user the verification evidence and any reviews and ask for their decision. Live steering of authorized-plan flows is not supported.`
        return
      }
      if (agent !== "hephaestus" || !isGoalSessionInfo({ ...session, agent })) return
      runtime.reset(sessionID)
      if (command?.name === "goal") {
        // The host's own `/goal pause | resume | clear` grammar, so the shared command name is not a defect.
        const control = (GOAL_CONTROLS as readonly string[]).includes(command.args.toLowerCase()) ? command.args.toLowerCase() : undefined
        if (control === "pause") {
          const goal = readGoal(state, sessionID)?.status === "active" ? updateGoal(state, sessionID, "paused", "Paused by the user") : null
          trace("iolaus.goal.updated", { sessionID, via: "command", status: goal?.status ?? null })
          event.prompt.text = `${commandMarker("goal")}\n${goal ? 'The user paused the goal. Tell them it is paused and stop working; only a new request resumes it.' : 'There is no active goal to pause. Say so and stop.'}`
          return
        }
        if (control === "clear") {
          const goal = clearGoal(state, sessionID)
          trace("iolaus.goal.updated", { sessionID, via: "command", status: null })
          event.prompt.text = `${commandMarker("goal")}\n${goal ? 'The user cleared the goal. Confirm it is cleared and stop working.' : 'There is no goal to clear. Say so and stop.'}`
          return
        }
        if (control === "resume") {
          const goal = resumeGoal(state, sessionID)
          trace("iolaus.goal.set", { sessionID, via: "command", active: goal?.status === "active" })
          event.prompt.text = `${commandMarker("goal")}\n${goal ? 'The user resumed the goal. Continue working toward it.' : 'There is no goal to resume. Say so and stop.'}`
          return
        }
        const current = readGoal(state, sessionID)
        const goal = command.args ? setGoal(state, sessionID, command.args) : current?.status === "active" ? current : resumeGoal(state, sessionID)
        trace("iolaus.goal.set", { sessionID, via: "command", active: goal?.status === "active" })
        if (!goal) event.prompt.text = `${commandMarker("goal")}\n/goal needs an objective or an existing goal. Ask the user what to pursue and stop.`
        return
      }
      if (command) return
      extendGoal(state, sessionID, text)
      trace("iolaus.goal.set", { sessionID, via: "prompt" })
    }))

    const runtime = createGoalRuntime({
      hasBlockingShell: host.hasBlockingShell,
      read: (sessionID) => readGoal(state, sessionID),
      save: (goal) => saveGoal(state, goal),
      isGoalSession: (sessionID) => isGoalSession(sessionID),
      dispatch: (sessionID, text) => ctx.session.synthetic({ sessionID: sessionID as never, text }).pipe(Effect.asVoid),
      trace,
    })

    yield* ctx.tool.hook("execute.before", (event) => Effect.gen(function* () {
      const sessionID = String(event.sessionID)
      yield* runtime.toolCalled(sessionID)
      const agent = String(event.agent)
      const role = readRole(state, sessionID)
      if (host.projectConflict && MUTATION_TOOLS.has(event.tool)) {
        const paths = mutatedPaths(event.input, yield* host.directory(sessionID))
        if (!paths.length) return yield* Effect.fail(new Tool.Error({ message: "[iolaus project] Cannot check writer claims without identifiable edit paths. Specify the target files." }))
        if (host.projectConflict(paths, sessionID)) return yield* Effect.fail(new Tool.Error({ message: "[iolaus project] Another session has claimed this worktree. Coordinate with its writer or use an isolated checkout." }))
      }
      const independent = INDEPENDENT_SESSION_TOOLS.has(event.tool)
      if (independent && !role && !agentName(agent) && !categoryName(agent)) {
        const native = (id: unknown) => nativeSessionTree(id, sessionInfo, (key) => !!readRole(state, key))
        if (!(yield* native(sessionID))) return yield* Effect.fail(new Tool.Error({ message: "[iolaus session] Independent session tools require verified native caller ancestry." }))
        // Create has no existing target. Leave explicit and default agent selection to the host.
        if (event.tool === SESSION_PROMPT_TOOL && !(yield* native(asRecord(event.input)?.sessionID))) {
          return yield* Effect.fail(new Tool.Error({ message: "[iolaus session] Independent session target is not verified native. Scheduled Flow tasks require the owner's flow_control, not direct prompting." }))
        }
        return
      }
      if (HOMEREPO_MUTATION_TOOLS.has(event.tool)) {
        yield* Effect.tryPromise({
          try: () => homeRepoMutationAncestry(sessionID, (id) => Effect.runPromise(ctx.session.get({ sessionID: id as never }))),
          catch: (error) => new Tool.Error({ message: `[iolaus homerepo] ${error instanceof Error ? error.message : String(error)}` }),
        })
      }
      if (event.tool === "subagent") {
        const input = event.input as { agent?: unknown; sessionID?: unknown }
        const targets = yield* subagentTargets(input, (id) => ctx.session.get({ sessionID: id as never }).pipe(
          Effect.map((session) => session as SessionInfo), Effect.mapError(() => new DagValidationError("Subagent continuation target is unavailable")))).pipe(
          Effect.catch(() => Effect.fail(new Tool.Error({ message: "[iolaus tier] Subagent continuation target is unavailable" }))))
        const caller = yield* host.source(sessionID).pipe(Effect.catch(() => Effect.fail(new Tool.Error({ message: "[iolaus tier] Caller ancestry is unavailable" }))))
        if (targets.every((target) => !target) && !caller.native) return yield* Effect.fail(new Tool.Error({ message: "[iolaus tier] Subagent target agent is required" }))
        const reason = targets.map((target) => tierDenial(caller, target)).find(Boolean)
        if (reason) return yield* Effect.fail(new Tool.Error({ message: `[iolaus tier] ${reason}` }))
      }
      if (!independent && role?.role !== "planning" && !agentName(agent) && !categoryName(agent)) return
      const directory = yield* host.directory(sessionID)
      const source = role?.role === "ticket" ? yield* host.source(sessionID).pipe(Effect.catch(() => Effect.succeed(undefined))) : undefined
      const policy = resolvePolicy(agent, role, atlasTicketValid(role, source, host.homeRepoStore))
      const reason = denial(policy, event.tool, event.input, directory)
      if (reason) {
        if (policy === "planner" && !role && MUTATION_TOOLS.has(event.tool) &&
          (yield* customPrometheus(ctx, event.sessionID)) && !readRole(state, sessionID)) return
        trace("iolaus.role.blocked", { sessionID, agent, policy, tool: event.tool })
        return yield* Effect.fail(new Tool.Error({ message: `[iolaus ${policy}] ${reason}` }))
      }
      if ((policy === "planner" || policy === "planning") && event.tool === "subagent" && inheritPlanning(event.tool, event.input)) {
        trace("iolaus.role.inherited", { sessionID, agent, tool: event.tool })
      }
    }))

    if (options.agents.includes("hephaestus")) {
      yield* Effect.forkScoped(Stream.runForEach(ctx.event.subscribe({ types: ["session.execution.failed", "session.execution.interrupted"] }), (event) => Effect.sync(() => {
        const data = (event as unknown as { data: { sessionID?: string } }).data
        if (data.sessionID) runtime.reset(data.sessionID)
      })))
      const tools = createGoalTools(state, isGoalSession, trace)
      yield* ctx.tool.transform((editor) => { for (const tool of tools) editor.add(tool) })
      // The host runs this hook when the session would go idle with nothing pending; input admitted here continues
      // the same execution, which is what a goal continuation is.
      yield* ctx.session.hook("experimental.idle", (event) => runtime.idle(String(event.sessionID), event.background).pipe(
        Effect.catchCause((cause) => Effect.sync(() => trace("iolaus.goal.failed", { sessionID: String(event.sessionID), cause: String(cause).slice(0, 300) })))))
    }
    trace("iolaus.roles.registered", { goal: options.agents.includes("hephaestus"), startWork: options.agents.includes("atlas") })
  })
}
