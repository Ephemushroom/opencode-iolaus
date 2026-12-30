import { Deferred, Effect, Stream } from "effect"
import { Agent, Plugin } from "@opencode/plugin/effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import { parseOptions, type Options } from "./config/options"
import { agentMarker, readOnlyMomus, registerAgents, registerModes } from "./host/registration"
import { registerSkills } from "./skills"
import { registerMcps } from "./host/mcp"
import { localReferenceRoots, registerReferenceMcps } from "./host/reference-mcp"
import { registerVerifyHook } from "./verify/hook"
import { MODEL_DESCRIPTION, MODEL_PERMISSION, modelTool } from "./verify/model/tool"
import { composeContext } from "./host/context"
import { createHomeSkillBridge } from "./host/home-skills"
import { registerHomeSkillSource } from "./host/home-skill-sources"
import { createSessionMemoryPolicy } from "./host/session-memory-policy"
import { registerHomeMemoryScope } from "./host/home-memory-scope"
import { registerHandoff } from "./host/flow-handoff"
import { flowKnowledgeHint, knowledgeReportHint } from "./host/flow-knowledge"
import { createHomeSkillScope } from "./homerepo/skill-scope"
import { createHomeSkillCatalog } from "./homerepo/skill-catalog"
import { trace } from "./shared/trace"
import { createDagController } from "./dag/controller"
import { createOpenCodeDagRunner } from "./dag/runner"
import { settlingWork } from "./dag/quiesce"
import { createBackgroundWork } from "./host/background-work"
import { createFlowTools, FLOW_NAMESPACE, FLOW_NAMESPACE_DESCRIPTION } from "./dag/tool"
import { autoInspection } from "./dag/review-policy"
import { registerDagRpc } from "./dag/register-rpc"
import { laneFallbacks, parseModelsConfig, modelString, resolveLane } from "./config/models"
import { agentName, categoryName } from "./prompts/catalog"
import { resolveAstGrepBinary } from "./ast-grep/binary"
import { AST_GREP_NAMESPACE, AST_GREP_NAMESPACE_DESCRIPTION, createAstGrepTools, type AstGrepPermissions } from "./ast-grep/tools"
import { allowsPath, evaluate, type PermissionRule } from "./ast-grep/permissions"
import { registerInternalApiGuard } from "./host/permissions"
import { resolveGhBinary } from "./gh/binary"
import { GH_NAMESPACE, GH_NAMESPACE_DESCRIPTION, createGhTools } from "./gh/tools"
import { effectTool } from "./host/effect-bridge"
import { provisionHome, resolveHome } from "./config/home"
import { HIDDEN_PLANS } from "./config/plan-root"
import { resolveDirectories } from "./dag/directory"
import { loadGlobalConfig } from "./config/global-config"
import { SessionStateStore } from "./state/database"
import { HomeRepoStore } from "./state/home-repo-store"
import { registerHomeRepoSync, type HomeRepoSync } from "./homerepo/sync"
import { resolveHomePolicy } from "./config/home-policy"
import type { DagReference } from "./dag/directory"
import { createHomeRepoTools, HOMEREPO_NAMESPACE, HOMEREPO_NAMESPACE_DESCRIPTION } from "./homerepo/tools"
import { hydrateWorktree, resolveWorktrunkBinary, type WorktrunkBinary } from "./homerepo/worktrunk"
import { inspectRepository } from "./homerepo/git"
import { canonicalTargetPath } from "./shared/paths"
import { readRole, registerRoles } from "./roles/register"
import { readGoal } from "./roles/goal"
import { admitAtlasReply, atlasTicketValid, verifyPlanTargets } from "./roles/authorization"
import { registerSubagentObserver } from "./dag/observe"
import { registerFlowContinuationGuard } from "./dag/continuation"
import { createStateSync } from "./state/session-state"
import { ProjectStore } from "./state/project-store"
import { WorkspaceProjects } from "./projects/runtime"
import { projectHost } from "./host/projects"
import { ReviewStore } from "./state/review-store"
import { nativeReviews, reviewCapture } from "./host/reviews"
import { TeamStore } from "./team/store"
import { registerTeamPublisher } from "./team/events"
import { admitTeam, createTeamTools } from "./team/tools"
import { DagValidationError } from "./dag/errors"
import { admitTier, tierSource, type TierSession } from "./roles/tier"
import { admitSteering, rescueRoleAllowed } from "./roles/steering"
import { createOpenCodeDagNotifier, QUIET_NOTICE } from "./dag/notices"
import { createDagAskTool, flowChildContext, flowChildIdentity, registerDagQuestionGuard } from "./dag/ask"
import { createHostPromptObserver } from "./dag/host-prompts"
import { createGateFormBridge } from "./dag/gate-forms"
import { createFlowHold, type FlowHold } from "./dag/hold"
import type { DagEvent } from "./dag/types"
import { ReceiptStore, registerCommandReceiptHook } from "./dag/receipts"
import { isTopLevel } from "./roles/tier"
import { PLANNING_MARKER } from "./roles/plan"
import { applyPlanningNotice, denial, plannerWritable, resolvePolicy, teamRoleRestricted } from "./roles/guard"

/** Session directory for a call, falling back to the plugin's own location. */
function sessionDirectory(ctx: Context, sessionID: string): Effect.Effect<string> {
  return ctx.session.get({ sessionID: sessionID as never }).pipe(
    Effect.map((session) => String(session.location?.directory ?? ctx.location.directory)),
    Effect.catch(() => Effect.succeed(String(ctx.location.directory))),
  )
}

/** Agent rules plus any session-level rules, for tools that must re-check permissions in-process. */
function astGrepPermissions(ctx: Context, sessionID: string, agent: string): Effect.Effect<AstGrepPermissions> {
  return Effect.all([
    ctx.agent.get({ agentID: Agent.ID.make(agent) }).pipe(Effect.map((result) => result.data), Effect.orElseSucceed(() => undefined)),
    ctx.session.get({ sessionID: sessionID as never }).pipe(Effect.map((session) => (session as { permissions?: readonly PermissionRule[] }).permissions ?? []), Effect.catch(() => Effect.succeed([] as readonly PermissionRule[]))),
  ], { concurrency: 2 }).pipe(Effect.map(([info, sessionRules]) => ({
    rules: info ? [...info.permissions, ...sessionRules] : [],
    allowEdit: agent === "prometheus" && info?.system === agentMarker("prometheus") ? plannerWritable : undefined,
  })))
}

export default Plugin.define({
  id: "iolaus",
  effect: (ctx) => Effect.gen(function* () {
    const home = resolveHome(ctx.location.directory)
    const global = loadGlobalConfig(home.user)
    const options = parseOptions(global)
    trace("iolaus.loaded", { enabled: options.enabled, host: ctx.app.version })
    if (!options.enabled) return
    const provisioned = provisionHome(home)
    trace("iolaus.home.ready", { user: home.user, project: home.project, created: provisioned.created })
    const models = parseModelsConfig(global.models ?? {})
    trace("iolaus.models.loaded", { source: global.models === undefined ? "none" : "iolaus.json" })
    yield* registerAgents(ctx, options, models)
    yield* registerModes(ctx, options)
    yield* registerSkills(ctx)
    yield* registerMcps(ctx, options.mcps)
    const rpcReady = yield* Deferred.make<Effect.Success<ReturnType<typeof registerDagRpc>>>()
    const homeRepoStore = new HomeRepoStore(home.database)
    yield* Effect.addFinalizer(() => Effect.sync(() => homeRepoStore.close()))
    yield* registerReferenceMcps(ctx, options.referenceMcp)
    const homeRepoSync = yield* registerHomeRepoSync(ctx, homeRepoStore, options, trace, (homeRoot) =>
      Deferred.await(rpcReady).pipe(Effect.flatMap((rpc) => rpc.events.emit("homeRepoChanged", { homeRoot }))))
    const homeRoot = canonicalTargetPath(String(ctx.location.directory))
    const projectStore = new ProjectStore(home.database)
    yield* Effect.addFinalizer(() => Effect.sync(() => projectStore.close()))
    const background = createBackgroundWork(ctx, home.database)
    yield* background.register
    const work = settlingWork(background)
    const projects = new WorkspaceProjects(projectStore, homeRepoStore, options.homeRepo.enabled, work.pending)
    const homeRepositories = options.homeRepo.repositories.filter((repo) => canonicalTargetPath(repo.homeRoot) === homeRoot)
    const resolveRepositories = homeRepoSync && ((refs?: readonly DagReference[]) => {
      const repositories = refs ? Effect.try({ try: () => homeRepoSync.policy(refs).repositories, catch: cause => cause as Error })
        : homeRepoSync.snapshot("self").pipe(Effect.map(result => result.repositories))
      return repositories.pipe(Effect.mapError(error => new DagValidationError(error.message)))
    })
    const worktrunkNeeded = options.homeRepo.enabled && (options.homeRepo.worktrunk.mode !== "off" || homeRepositories.some((repo) => repo.worktrunk && repo.worktrunk !== "off"))
    const wt = worktrunkNeeded ? resolveWorktrunkBinary() : { reason: "disabled" as const }
    trace(wt.binary ? "iolaus.worktrunk.registered" : "iolaus.worktrunk.unavailable", { ...wt })
    const hydrateWorktreeFor = (targetPath: string, mainRoot: string) => {
      if (!options.homeRepo.enabled) return undefined
      const commonDir = inspectRepository(mainRoot)?.commonDir
      if (!commonDir) return undefined
      let repositories = homeRepositories
      if (homeRepoSync) {
        if (!homeRepoSync.current) return undefined
        try { repositories = [...homeRepoSync.policy(homeRepoSync.current.refs).repositories] } catch { return undefined }
      }
      const matches = repositories.filter((repo) => inspectRepository(repo.repoRoot)?.commonDir === commonDir)
      if (matches.length > 1) return undefined
      return hydrateWorktree({ binary: wt.binary, config: options.homeRepo.worktrunk, repoConfig: matches[0], targetPath, trace })
    }
    const defaultModel = (agent: string): string | undefined => {
      const lane = agentName(agent) ?? categoryName(agent)
      const assignment = lane ? resolveLane(lane, models) : undefined
      return assignment ? modelString(assignment) : undefined
    }
    const fallbackModels = (agent: string): readonly string[] => {
      const lane = agentName(agent) ?? categoryName(agent)
      return lane ? laneFallbacks(lane, models) : []
    }
    const listeners: Array<(event: DagEvent, sessionID: string) => Effect.Effect<void, unknown>> = []
    const state = new SessionStateStore(home.database)
    yield* Effect.addFinalizer(() => Effect.sync(() => state.close()))
    const teams = options.modes.includes("team") ? new TeamStore(home.database, ctx.location.directory) : undefined
    const restrictedTeam = (owner: string, agent: string) => !teams || teamRoleRestricted(agent, readRole(state, owner))
    if (teams) yield* Effect.addFinalizer(() => Effect.sync(() => teams.close()))
    const teamEvents = teams && registerTeamPublisher(home.database, ctx.location.directory,
      sessionID => Deferred.await(rpcReady).pipe(Effect.flatMap(rpc => rpc.events.emit("teamChanged", { sessionID }))))
    if (teamEvents) yield* Effect.addFinalizer(() => Effect.sync(teamEvents.close))
    const receipts = new ReceiptStore(home.database)
    yield* Effect.addFinalizer(() => Effect.sync(() => receipts.close()))
    const reviewStore = new ReviewStore(home.database)
    yield* Effect.addFinalizer(() => Effect.sync(() => reviewStore.close()))
    const reviewSnapshot = reviewCapture(ctx)
    const reviews = nativeReviews(ctx, reviewStore, options.claimReceipt.mode === "off" ? undefined : receipts, reviewSnapshot)
    const getTierSession = (sessionID: string): Effect.Effect<TierSession, DagValidationError> => ctx.session.get({ sessionID: sessionID as never }).pipe(
      Effect.map((session) => session as TierSession), Effect.mapError(() => new DagValidationError("Session ancestry is unavailable")))
    const source = (sessionID: string) => tierSource(sessionID, getTierSession, (runID, nodeID, childID) => controller.lineage(runID, nodeID, childID))
    const recoveryReady = yield* Deferred.make<void>()
    const baselineAccess = (owner: string) => Effect.gen(function* () {
      const session = yield* ctx.session.get({ sessionID: owner as never }).pipe(Effect.mapError(() => new DagValidationError("Baseline owner is unavailable")))
      if (!session.agent || !session.location?.directory) return yield* Effect.fail(new DagValidationError("Baseline owner identity is unavailable"))
      const directory = canonicalTargetPath(String(session.location.directory))
      const { rules } = yield* astGrepPermissions(ctx, owner, String(session.agent))
      return (path: string) => allowsPath("edit", directory, canonicalTargetPath(path), rules)
    })
    const memoryPolicy = options.memoryPolicy ? createSessionMemoryPolicy(ctx.location) : undefined
    const canInspect = (owner: string, directory?: string) => Effect.gen(function* () {
      const session = yield* ctx.session.get({ sessionID: owner as never })
      if (!session.agent) return false
      const caller = yield* ctx.agent.get({ agentID: session.agent })
      const reviewer = yield* ctx.agent.get({ agentID: Agent.ID.make("momus"), location: { directory: directory ?? String(ctx.location.directory) } })
      if (!caller.data || !readOnlyMomus(reviewer.data)) return false
      const permissions = [...caller.data.permissions, ...(session.permissions ?? [])]
      return evaluate("subagent", "momus", permissions) === "allow" && evaluate("iolaus_flow", "*", permissions) === "allow"
    }).pipe(Effect.orElseSucceed(() => false))
    const controller: ReturnType<typeof createDagController> = createDagController({
      directory: ctx.location.directory,
      databasePath: home.database,
      homeRepoStore,
      baselineRepositories: options.homeRepo.enabled ? homeRepositories : undefined,
      resolveRepositories,
      baselineAccess,
      verifyPlanTargets: (plan, directory, targets, preparing) => verifyPlanTargets(plan, directory, targets, undefined, homeRepoStore, preparing),
      runner: createOpenCodeDagRunner(ctx, (turn) => controller.turnDeliveredAt(turn), { hydrateWorktree: hydrateWorktreeFor, work }),
      pendingWork: work.pending,
      reserveSession: memoryPolicy?.reserveSession,
      replaceExisting: true,
      rescue: options.rescue,
      receiptStore: receipts,
      reviewSnapshot,
      claimReceipt: options.claimReceipt,
      recoveryReady: Deferred.await(recoveryReady),
      defaultModel,
      fallbackModels,
      resolveReferences: () => ctx.reference.list().pipe(
        Effect.map((result) => result.data),
        Effect.mapError(() => new DagValidationError("Reference registry is unavailable"))),
      maxParallel: options.defaultConcurrency,
      admit: (owner, definition, authorizedPlan) => Effect.gen(function* () {
        const session = yield* getTierSession(owner).pipe(Effect.mapError(() => new DagValidationError("DAG owner session is unavailable")))
        if (definition.managed) yield* admitTeam(ctx, restrictedTeam, owner, String(session.agent ?? ""), definition)
        for (const node of definition.nodes) {
          if (node.review && node.agent === "momus" && autoInspection(node.prompt) && !(yield* canInspect(owner, node.directory ?? definition.directory)))
            return yield* Effect.fail(new DagValidationError("Automatic review requires the authorized built-in read-only Momus"))
        }
        const caller = yield* source(owner).pipe(Effect.mapError(() => new DagValidationError("DAG owner ancestry is unavailable")))
        yield* Effect.try({ try: () => admitTier(caller, session, definition, authorizedPlan), catch: (error) => error instanceof DagValidationError ? error : new DagValidationError(String(error)) })
      }),
      trace,
      admitSteer: (owner, node, managed) => admitSteering(ctx, state, owner, node, managed),
      admitReply: (run, node) => admitAtlasReply(run, node, (sessionID) => readRole(state, sessionID), source, homeRepoStore),
      rescueRoleAllowed: (sessionID) => rescueRoleAllowed(ctx, state, sessionID),
      reuseRoleAllowed: (sourceSessionID, targetNode, run) => Effect.gen(function* () {
        const role = readRole(state, sourceSessionID)
        if (role?.role === "ticket") return run.authorizedPlan !== undefined && role.plan === run.authorizedPlan
        if (role?.role !== "planning" || targetNode.prompt.includes(PLANNING_MARKER) || targetNode.agent === "prometheus") return true
        const owner = yield* getTierSession(run.ownerSessionID)
        const policy = resolvePolicy(String(owner.agent ?? ""), readRole(state, run.ownerSessionID), false)
        return policy === "planner" || policy === "planning"
      }),
      notifier: createOpenCodeDagNotifier(ctx.session, completion => flowKnowledgeHint(ctx, controller, completion, options.memoryPolicy)),
      workReportHint: node => knowledgeReportHint(ctx.location.directory, node),
      onEvent: (event, sessionID) => {
        if (event.type === "run.started") {
          try {
            workspace.track(sessionID, event.runID)
          } catch { trace("iolaus.project.track_failed", { runID: event.runID }) }
        }
        return Effect.forEach(listeners, (listener) => listener(event, sessionID), { discard: true })
      },
      onManagedStop: teamEvents?.emit,
    })
    const hold = createFlowHold({
      eligible: (sessionID) => getTierSession(sessionID).pipe(Effect.map(isTopLevel), Effect.catch(() => Effect.succeed(false))),
      running: (sessionID) => controller.ownerRunning(sessionID),
      // A delivered inbox item is a message of the session under the same id.
      delivered: (sessionID, inboxIDs) => ctx.session.context({ sessionID: sessionID as never }).pipe(
        Effect.map((messages) => new Set(messages.map((message) => String(message.id)).filter((id) => inboxIDs.includes(id)))),
        Effect.catch(() => Effect.succeed(new Set<string>()))),
      trace,
    })
    // Registered before the controller's finalizer, so it runs after the controller closed: a session held in another
    // location on a flow this one was running checks again and finds nobody left to finish it.
    yield* Effect.addFinalizer(() => Effect.sync(() => hold.recheck()))
    yield* Effect.addFinalizer(() => controller.close)
    if (memoryPolicy) yield* memoryPolicy.register(controller)
    const stateSync = createStateSync(ctx.session.instructions, { controller, state, trace })
    // Reference validation is independent of opting in to inherited skills.
    const homeSource = homeRepoSync ? yield* registerHomeSkillSource(ctx, home.database) : undefined
    const workspace = projectHost(ctx, projects, controller, homeRepoSync, id => readRole(state, id),
      root => Deferred.await(rpcReady).pipe(Effect.flatMap(rpc => rpc.events.emit("projectsChanged", { homeRoot: root })), Effect.ignore),
      dir => homeSource?.(dir)?.reference)
    yield* ctx.session.hook("compaction", event => workspace.compacting(event.sessionID))
    yield* registerInternalApiGuard(ctx, id => !!readRole(state, id) || !!controller.sessionAssignment(id, true))
    const hostPrompts = createHostPromptObserver(ctx, controller,
      (change) => Deferred.await(rpcReady).pipe(Effect.flatMap((rpc) => rpc.events.emit("hostPromptChanged", change))), trace)
    const gateForms = createGateFormBridge(ctx, controller, trace, Deferred.await(recoveryReady))
    listeners.push(gateForms.onEvent)
    listeners.push((event, sessionID) => Effect.gen(function* () {
      hold.changed(sessionID)
      yield* stateSync.refresh(sessionID)
      const rpc = yield* Deferred.await(rpcReady)
      yield* rpc.events.emit("updated", { sessionID, runID: event.runID, sequence: event.sequence, type: event.type })
      yield* hostPrompts.prune()
    }))
    state.onSave = (sessionID) => { Effect.runFork(stateSync.refresh(sessionID)) }
    const skillSource = options.homeRepo.inheritSkills ? homeSource : undefined
    const homeSkills = skillSource
      ? createHomeSkillBridge(ctx, createHomeSkillScope(ctx, controller, homeRepoStore, (dir) => skillSource(dir)?.reference,
          (dir, refs) => resolveHomePolicy(dir, options.homeRepo, refs).config.inheritSkills),
        createHomeSkillCatalog((dir) => skillSource(dir)?.skill))
      : undefined
    yield* ctx.session.hook("context", (event) => Effect.gen(function* () {
      const session = yield* ctx.session.get({ sessionID: event.sessionID }).pipe(Effect.orElseSucceed(() => null))
      const flowChild = yield* flowChildContext(controller, ctx.session, event, session)
      const teamActive = !!teams && !!session && isTopLevel(session) && teams.active(event.sessionID)
      const member = session && flowChild.teamMember && !flowChild.drainingQuestion && flowChildIdentity(session)
      const renderHost = { agent: ctx.agent, skill: ctx.skill, session: ctx.session, snapshot: session, flowChild, teamActive, reviews,
        teamMail: !!teams && (member ? teams.pending(event.sessionID, member) : teamActive && teams.pending(event.sessionID)),
        goalStatus: event.agent === "hephaestus" ? readGoal(state, event.sessionID)?.status ?? null : undefined,
        role: readRole(state, event.sessionID), openRuns: () => controller.list(event.sessionID, { open: true }),
        homeRepo: event.agent === "sisyphus" && homeRepoSync?.listStatus === "ok" && (homeRepoStore.homeSummary(homeRoot)?.references ?? 0) > 0 }
      yield* composeContext(event, renderHost, options, home, (sessionID, runID, nodeID) => Effect.gen(function* () {
        if (event.agent === "atlas") {
          if (!session || renderHost.role?.role !== "ticket" || (nodeID && !flowChild.scheduledChild)) return undefined
          // Historical lineage locates a plan but cannot establish an active assignment.
          const caller = yield* tierSource(sessionID, id => id === sessionID ? Effect.succeed(session) : getTierSession(id),
            (run, node, child) => controller.lineage(run, node, child).pipe(Effect.map(link => {
              if (!link || !["running", "paused"].includes(link.status)) return undefined
              const live = link.nodes.find(n => n.definition.id === node)
              return live && ["starting", "running", "waiting_input"].includes(live.status) && live.execution?.sessionID === child ? link : undefined
            }))).pipe(Effect.orElseSucceed(() => undefined))
          if (!caller?.atlasPlanDirectory || !atlasTicketValid(renderHost.role, caller, homeRepoStore)) return undefined
          return { directory: caller.atlasPlanDirectory, root: caller.atlasTargets?.[0]?.planRoot ?? HIDDEN_PLANS, node: caller.atlasNodeID }
        }
        if (runID && nodeID) {
          const run = yield* controller.lineage(runID, nodeID, sessionID)
          if (run?.authorizedPlan && run.atlasPlanDirectory)
            return { directory: run.atlasPlanDirectory, root: run.authorizedTargets?.[0]?.planRoot ?? HIDDEN_PLANS }
        }
      }))
      if (homeSkills) yield* homeSkills.supplement(event)
      if (session) yield* workspace.context(event, session, flowChild)
    }))
    // The host copies the parent's instruction entries into a fork, but the goal, role and runs they describe stay
    // with the parent: the fork owns none of them, so its entry is recomputed (and normally removed).
    yield* ctx.session.hook("fork", (event) => stateSync.refresh(String(event.sessionID)))
    yield* ctx.tool.transform((editor) => {
      editor.namespace({ name: FLOW_NAMESPACE, description: FLOW_NAMESPACE_DESCRIPTION })
      for (const tool of createFlowTools(controller, {
        canInspect,
        planningDirectory: (sessionID, input) => Effect.gen(function* () {
          const project = yield* sessionDirectory(ctx, sessionID)
          if (!input.reference && !input.directory) return project
          const refs = yield* ctx.reference.list().pipe(Effect.mapError(() => new DagValidationError("Reference registry is unavailable")))
          return resolveDirectories({ ...input, name: "planning", nodes: [] }, project, refs.data).directory ?? project
        }),
        transformDefinition: (sessionID, definition, tool) => Effect.gen(function* () {
          const session = yield* getTierSession(sessionID)
          const agent = String(session.agent ?? "")
          const policy = resolvePolicy(agent, readRole(state, sessionID), false)
          if (policy !== "planner" && policy !== "planning") return definition
          const reason = denial(policy, tool, definition, yield* sessionDirectory(ctx, sessionID))
          if (reason) return yield* Effect.fail(new DagValidationError(reason))
          trace("iolaus.role.inherited", { sessionID, agent, tool })
          return applyPlanningNotice(definition)
        }),
      })) editor.add(tool)
      editor.add(createDagAskTool(controller, ctx.session))
      editor.namespace({ name: "projects", description: "Workspace business projects across sessions, repositories and Flows. Membership and focus never grant permissions." })
      editor.add(workspace.tool(false))
      editor.add(workspace.tool(true))
      editor.namespace({ name: "verify", description: MODEL_DESCRIPTION })
      editor.add(modelTool((sessionID, agent) => Effect.gen(function* () {
        const session = yield* ctx.session.get({ sessionID: sessionID as never })
        if (session.id !== sessionID || session.agent !== agent) return false
        const info = yield* ctx.agent.get({ agentID: Agent.ID.make(agent) })
        return !!info.data && evaluate(MODEL_PERMISSION, "*", [...info.data.permissions, ...(session.permissions ?? [])]) === "allow"
      }).pipe(Effect.orElseSucceed(() => false))))
      if (teams && teamEvents) for (const tool of createTeamTools(ctx, controller, teams, restrictedTeam, teamEvents.emit)) editor.add(tool)
      homeSkills?.wrap(editor)
    })
    yield* registerDagQuestionGuard(ctx, controller)
    yield* registerRoles(ctx, options, { controller, source, directory: (sessionID) => sessionDirectory(ctx, sessionID), state, trace, homeRepoStore, baselineAccess, resolveRepositories, hydrateWorktree: hydrateWorktreeFor,
      hasBlockingShell: background.hasBlockingShell, beforePlan: workspace.beforePlan, projectConflict: (paths, sessionID) => projects.delivery.conflicts(paths, sessionID) })
    yield* registerFlowContinuationGuard(ctx, controller)
    // The host has no call that marks a session busy; an execution that has not ended is what busy means. While a
    // flow this session owns runs, its idle hook waits, so the session keeps working until it has input to read or
    // nothing left to wait for. Registered after the roles so a goal continuation is admitted before the wait starts.
    yield* registerFlowHold(ctx, hold)
    // Registered after the hook, so it runs before the hook is removed: a scope that closes (reload, an evicted
    // location) releases its holds first instead of waiting on them.
    yield* Effect.addFinalizer(() => Effect.sync(() => hold.close()))
    // After the role guard, so a refused subagent call is not recorded.
    yield* registerSubagentObserver(ctx, controller, trace, work)
    const homeRepoChanged = () => Deferred.await(rpcReady).pipe(Effect.flatMap((rpc) => rpc.events.emit("homeRepoChanged", { homeRoot })), Effect.ignore)
    yield* registerCapabilities(ctx, options, receipts, homeRepoStore, homeRepoSync, state, projects, wt.binary, homeRepoChanged)
    yield* Effect.forkScoped(Stream.runForEach(ctx.event.subscribe({ types: ["session.deleted", "session.archived"] }), event => Effect.sync(() => {
      projects.delivery.releaseSession(event.data.sessionID)
      projectStore.detach(event.data.sessionID)
    })))
    if (homeRepoSync && memoryPolicy) yield* registerHomeMemoryScope(ctx, id => controller.sessionAssignment(id, true))
    if (memoryPolicy) yield* registerHandoff(ctx, controller)
    yield* registerVerification(ctx, options, receipts)
    const rpc = yield* registerDagRpc(ctx, controller, hostPrompts, {
      homeRoot: String(ctx.location.directory), enabled: options.homeRepo.enabled, store: homeRepoStore,
      sync: homeRepoSync,
      worktrunk: { binary: wt.binary, config: options.homeRepo.worktrunk }, onChanged: homeRepoChanged,
    }, teams && ((owner, runID) => teams.dashboard(owner, runID)), workspace.request, work.reasons).pipe(Effect.orDie)
    yield* Deferred.succeed(rpcReady, rpc)
    yield* hostPrompts.start
    yield* gateForms.start
    // Everything is registered: recovery may settle and launch nodes now. The host publishes `plugin.updated` only
    // when its plugin inventory changes, which a hot reload of this plugin does not, so that event cannot be the signal.
    yield* Deferred.succeed(recoveryReady, undefined)
  }),
})

function registerFlowHold(ctx: Context, hold: FlowHold) {
  return Effect.gen(function* () {
    yield* Effect.forkScoped(Stream.runForEach(ctx.event.subscribe({ types: ["session.inbox.enqueued", "session.inbox.delivered", "session.inbox.cancelled"] }), (event) => Effect.sync(() => {
      const sessionID = String(event.data.sessionID), inboxID = String(event.data.inboxID)
      if (event.type !== "session.inbox.enqueued") return hold.settled(sessionID, inboxID)
      // A notice that must not wake the owner (cancellation, rescue) must not end its hold either.
      const metadata = event.data.item.payload && "metadata" in event.data.item.payload ? event.data.item.payload.metadata : undefined
      if (metadata?.[QUIET_NOTICE] === true) return
      hold.enqueued(sessionID, inboxID)
    })).pipe(Effect.catchCause((cause) => Effect.sync(() => trace("iolaus.flow.hold.failed", { cause: String(cause).slice(0, 300) })))))
    // The host cannot unload a location while one of its sessions is still executing, and a held session is. Its
    // shutdown notice ends the holds, so an unload, a reload or a quit never waits for a flow to finish.
    yield* Effect.forkScoped(Stream.runForEach(ctx.event.subscribe({ types: ["location.shutdown"] }), (event) => Effect.sync(() => {
      const directory = event.location?.directory
      if (directory !== undefined && String(directory) !== String(ctx.location.directory)) return
      trace("iolaus.flow.hold.shutdown", { directory: String(ctx.location.directory) })
      hold.close()
    })).pipe(Effect.catchCause((cause) => Effect.sync(() => trace("iolaus.flow.hold.failed", { cause: String(cause).slice(0, 300) })))))
    yield* ctx.session.hook("experimental.idle", (event) => hold.hold(String(event.sessionID)).pipe(
      Effect.catchCause((cause) => Effect.sync(() => trace("iolaus.flow.hold.failed", { sessionID: String(event.sessionID), cause: String(cause).slice(0, 300) })))))
  })
}

function registerCapabilities(ctx: Context, options: Options, receipts: ReceiptStore, homeRepoStore: HomeRepoStore, homeRepoSync: HomeRepoSync | undefined, state: SessionStateStore, projects: WorkspaceProjects, wt?: WorktrunkBinary, homeRepoChanged?: () => Effect.Effect<void>) {
  return Effect.gen(function* () {
    if (options.homeRepo.enabled && ctx.reference && homeRepoSync) {
      const tools = createHomeRepoTools(homeRepoStore, {
        homeDirectory: String(ctx.location.directory),
        worktrunk: { binary: wt, config: options.homeRepo.worktrunk, trace },
        snapshot: (mode, signal) => Effect.runPromise(homeRepoSync.snapshot(mode), { signal }),
        onChanged: homeRepoChanged && (() => Effect.runPromise(homeRepoChanged())),
        sessionInfo: (sessionID) => Effect.runPromise(ctx.session.get({ sessionID: sessionID as never })),
        role: (sessionID) => readRole(state, sessionID),
        rules: (sessionID, agent) => Effect.runPromise(Effect.all([
          ctx.agent.get({ agentID: Agent.ID.make(agent) }).pipe(Effect.map((result) => result.data?.permissions ?? [])),
          ctx.session.get({ sessionID: sessionID as never }).pipe(Effect.map((session) => session.permissions ?? [])),
        ], { concurrency: 2 }).pipe(Effect.map(([agentRules, sessionRules]) => [...agentRules, ...sessionRules]))),
      })
      yield* ctx.tool.transform((editor) => {
        editor.namespace({ name: HOMEREPO_NAMESPACE, description: HOMEREPO_NAMESPACE_DESCRIPTION })
        for (const tool of tools) editor.add(effectTool(tool))
      })
    }
    const sgPath = options.astGrep ? resolveAstGrepBinary() : undefined
    trace(sgPath ? "iolaus.ast_grep.registered" : "iolaus.ast_grep.unavailable", { enabled: options.astGrep, binary: sgPath ?? null })
    if (sgPath) {
      const tools = createAstGrepTools(sgPath, {
        projectConflict: (paths, sessionID) => projects.delivery.conflicts(paths, sessionID),
        directory: (sessionID) => Effect.runPromise(sessionDirectory(ctx, sessionID)),
        permissions: (sessionID, agent) => Effect.runPromise(astGrepPermissions(ctx, sessionID, agent)),
        references: () => ctx.reference ? Effect.runPromise(ctx.reference.list().pipe(Effect.map((result) => result.data))) : Promise.resolve([]),
        onMutation: (event) => { if (options.claimReceipt.mode !== "off") receipts.record({ sessionID: event.sessionID, messageID: event.messageID ?? "", callID: event.callID ?? crypto.randomUUID(), kind: "mutation", category: event.tool, summary: JSON.stringify(event.paths), ok: true }) },
        trace,
      })
      yield* ctx.tool.transform((editor) => {
        editor.namespace({ name: AST_GREP_NAMESPACE, description: AST_GREP_NAMESPACE_DESCRIPTION })
        for (const tool of tools) editor.add(effectTool(tool))
      })
    }

    const ghBinary = options.gh ? resolveGhBinary() : undefined
    trace(ghBinary?.authenticated ? "iolaus.gh.registered" : "iolaus.gh.unavailable", { enabled: options.gh, binary: ghBinary?.path ?? null, version: ghBinary?.version ?? null, authenticated: ghBinary?.authenticated ?? false })
    if (ghBinary?.authenticated) {
      const tools = createGhTools(ghBinary, { trace })
      yield* ctx.tool.transform((editor) => {
        editor.namespace({ name: GH_NAMESPACE, description: GH_NAMESPACE_DESCRIPTION })
        for (const tool of tools) editor.add(effectTool(tool))
      })
    }
  })
}

function registerVerification(ctx: Context, options: Options, receipts: ReceiptStore) {
  return Effect.gen(function* () {
    if (options.claimReceipt.mode !== "off") yield* registerCommandReceiptHook(ctx, receipts, trace)
    if (options.verify !== false || options.claimReceipt.mode !== "off") {
      yield* registerVerifyHook(ctx, {
        directory: (sessionID) => Effect.runPromise(sessionDirectory(ctx, sessionID)),
        roots: () => Effect.runPromise(localReferenceRoots(ctx)),
        trace,
        onReceipt: (entry) => { if (options.claimReceipt.mode !== "off") receipts.record(entry) },
        config: options.verify === false ? { checkers: [], commentPattern: null } : typeof options.verify === "object" ? options.verify : undefined,
      })
    }
    trace("iolaus.verify.registered", { enabled: options.verify !== false, configured: typeof options.verify === "object" })
  })
}
