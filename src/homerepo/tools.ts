import { join, relative } from "node:path"
import type { Info, ToolContext } from "@opencode/plugin/promise/tool"
import type { z } from "zod"
import { blockedResources, type PermissionRule } from "../ast-grep/permissions"
import type { HomeRepoRepositoryConfig, HomeRepoWorktrunkConfig } from "../config/options"
import { hydrateWorktree, type WorktrunkBinary } from "./worktrunk"
import { resolvePolicy, type RoleRecord } from "../roles/guard"
import { loadPlan } from "../roles/plan"
import { canonicalTargetPath, inside, realpathStrict } from "../shared/paths"
import { HomeRepoStore, type BindingScope, type HomeRepository, type WorktreeBinding } from "../state/home-repo-store"
import { homeRepoMutationAncestry, type HomeRepoSession } from "./ancestry"
import { createWorktreeFromOid, fetchOrigin, inspectRepository, inspectWorktreeAt, listWorktrees, resolveCreateBase, type WorktreeInfo } from "./git"
import { HomeRepoError, fail, removeCheckout, pruneRepository } from "./cleanup"
import { HOMEREPO_MUTATION_TOOLS, homerepoBindSchema, homerepoCreateSchema, homerepoJsonSchema, homerepoPruneSchema, homerepoRemoveSchema, homerepoResolveSchema, homerepoStatusSchema, homerepoUnbindSchema, type repo, type scope, type selector } from "./schema"

export { HOMEREPO_MUTATION_TOOLS } from "./schema"
export const HOMEREPO_NAMESPACE = "homerepo"
export const HOMEREPO_NAMESPACE_DESCRIPTION = "Inspect, create, bind, and clean up task worktrees across the Home Repo and registered local references, backed by iolaus.db."

export interface HomeRepoHost {
  readonly worktrunk?: { readonly binary?: WorktrunkBinary; readonly config: HomeRepoWorktrunkConfig; readonly trace?: (event: string, data?: Record<string, unknown>) => void }
  readonly homeDirectory: string
  readonly repositories: readonly HomeRepoRepositoryConfig[]
  readonly listStatus: "ok" | "unavailable"
  refreshReferences(): Promise<unknown>
  sessionInfo(sessionID: string): Promise<HomeRepoSession>
  rules(sessionID: string, agent: string): Promise<readonly PermissionRule[]>
  role(sessionID: string): RoleRecord | undefined
}

type Repo = z.output<typeof repo>
type Scope = z.output<typeof scope>
type Selector = z.output<typeof selector>
type Call = { sessionID: string; directory: string; rules: readonly PermissionRule[] }
type Target = { repository: HomeRepository; reference?: string; source?: string }

function scopeKey(homeRoot: string, commonDir: string, scope: Scope, sessionID: string): BindingScope {
  return { homeRoot, commonDir, ...("task" in scope ? { scopeKind: "task" as const, scopeKey: scope.task }
    : "plan" in scope ? { scopeKind: "plan" as const, scopeKey: scope.plan } : { scopeKind: "session" as const, scopeKey: sessionID }) }
}

function permitted(call: Call, paths: readonly string[], edit = false): boolean {
  let canonical: string[]
  try { canonical = paths.map(canonicalTargetPath) } catch { return false }
  if (blockedResources("external_directory", canonical.filter((path) => !inside(call.directory, path)), call.rules).length) return false
  return !edit || !blockedResources("edit", [inside(call.directory, canonical[0]) ? relative(call.directory, canonical[0]) || "." : canonical[0]], call.rules).length
}

function requirePermission(call: Call, paths: readonly string[], edit = false): void {
  if (!permitted(call, paths, edit)) fail("PERMISSION_DENIED", "Explicit external_directory and edit permission (for mutations) is required for the target checkout and repository metadata")
}

function stale(binding: WorktreeBinding, worktrees: readonly WorktreeInfo[]): boolean {
  return !worktrees.some((worktree) => worktree.accessible && !worktree.prunable && !worktree.detached
    && worktree.canonicalPath === binding.boundPath && worktree.branch === binding.branch && worktree.worktreeGitDir === binding.worktreeGitDir)
}

export function createHomeRepoTools(store: HomeRepoStore, host: HomeRepoHost): Info[] {
  const homeRoot = canonicalTargetPath(host.homeDirectory)
  const configFor = (commonDir: string, call: Call) => {
    const matches = host.repositories.filter((config) => {
      if (canonicalTargetPath(config.homeRoot) !== homeRoot) return false
      requirePermission(call, [config.repoRoot])
      const info = inspectRepository(config.repoRoot)
      if (!info) fail("CONFIG_UNAVAILABLE", "Configured repository identity is unavailable")
      return info.commonDir === commonDir
    })
    if (matches.length > 1) fail("AMBIGUOUS_CONFIG", "Multiple configurations identify the same repository")
    return matches[0]
  }
  const refresh = async () => {
    try { await host.refreshReferences() } catch { fail("REFERENCES_UNAVAILABLE", "Live reference registry is unavailable") }
    if (host.listStatus !== "ok") fail("REFERENCES_UNAVAILABLE", "Live reference registry is unavailable")
  }
  const target = async (repo: Repo, call: Call): Promise<Target> => {
    if ("reference" in repo) {
      await refresh()
      const ref = store.listReferences(homeRoot).find((entry) => entry.alias === repo.reference)
      if (!ref) fail("NOT_FOUND", `Unknown local reference: ${repo.reference}`)
      requirePermission(call, [ref.referencePath])
      if (!ref.commonDir) fail("NOT_A_REPOSITORY", `Reference ${repo.reference} is not a usable local Git repository`)
      const repository = store.getRepository(homeRoot, ref.commonDir)
      if (!repository) fail("NOT_FOUND", "Repository record is unavailable")
      requirePermission(call, [repository.mainRoot, repository.commonDir])
      return { repository, reference: repo.reference, source: ref.referencePath }
    }
    requirePermission(call, [call.directory])
    let info = inspectRepository(call.directory)
    if (!info && call.directory !== homeRoot) {
      requirePermission(call, [homeRoot])
      info = inspectRepository(homeRoot)
    }
    if (!info) fail("NOT_A_REPOSITORY", "The session and Home Repo directories are not Git repositories")
    requirePermission(call, [info.mainRoot, info.commonDir])
    return { repository: store.ensureRepository(homeRoot, info, configFor(info.commonDir, call)), source: info.topLevel }
  }
  const repositoryInfo = (target: Target, call: Call) => {
    const { repository } = target
    requirePermission(call, [repository.mainRoot, repository.commonDir])
    const info = inspectRepository(target.source ?? repository.mainRoot)
    if (!info || info.commonDir !== repository.commonDir || info.mainRoot !== repository.mainRoot) fail("REPOSITORY_UNAVAILABLE", "Repository identity is missing or changed")
    return info
  }
  const live = (target: Target, call: Call) => listWorktrees(target.repository.mainRoot, { containerDir: target.repository.containerDir, canInspect: (path) => permitted(call, [path]) })
  const targetsFor = async (repo: Repo | undefined, call: Call): Promise<Target[]> => {
    if (repo) return [await target(repo, call)]
    await refresh()
    const refs = store.listReferences(homeRoot)
    return store.listRepositories(homeRoot).filter((repository) => permitted(call, [repository.mainRoot, repository.commonDir])).map((repository) => {
      const ref = refs.find((entry) => entry.commonDir === repository.commonDir && permitted(call, [entry.referencePath]))
      return { repository, reference: ref?.alias, source: ref?.referencePath }
    })
  }
  const resolve = (target: Target, selector: Selector, call: Call, cleanup = false) => {
    const { repository } = target
    const info = repositoryInfo(target, call)
    if (cleanup && info.colocatedJj) fail("JJ_COLOCATED_UNSUPPORTED", "Cleanup is disabled for colocated Jujutsu repositories")
    let binding: WorktreeBinding | undefined
    if ("binding" in selector) {
      binding = store.findBinding(scopeKey(homeRoot, repository.commonDir, selector.binding, call.sessionID))
      if (!binding) fail("NOT_FOUND", "No binding exists for this scope")
      requirePermission(call, [binding.boundPath, repository.commonDir, binding.worktreeGitDir])
    }
    const selectedPath = "path" in selector ? canonicalTargetPath(selector.path) : binding?.boundPath
    if (selectedPath) requirePermission(call, [selectedPath])
    const worktrees = live(target, call)
    const matches = worktrees.filter((entry) => selectedPath ? (entry.canonicalPath ?? canonicalTargetPath(entry.path)) === selectedPath
      : "branch" in selector && entry.branch === selector.branch)
    if (binding && stale(binding, worktrees)) fail("STALE_BINDING", "Bound checkout no longer matches its recorded identity", { bound: binding, actual: matches })
    if (!matches.length) fail("NOT_FOUND", "No worktree matches the selector")
    if (matches.length > 1) fail("AMBIGUOUS", "Multiple worktrees match; select an explicit path")
    const match = matches[0]
    requirePermission(call, [match.canonicalPath ?? match.path, ...(match.worktreeGitDir ? [match.worktreeGitDir] : [])])
    if (match.prunable) fail("PRUNABLE", "Selected worktree is prunable")
    if (!match.accessible || match.missing) fail("WORKTREE_UNAVAILABLE", "Selected checkout is missing or inaccessible")
    if ("branch" in selector && match.detached) fail("DETACHED", "Branch selector requires a symbolic branch")
    if (cleanup) for (const path of [match.canonicalPath!, repository.mainRoot, repository.commonDir, match.worktreeGitDir!]) requirePermission(call, [path], true)
    const current = inspectWorktreeAt(match.canonicalPath!)
    if (!current || current.commonDir !== repository.commonDir || current.branch !== match.branch || current.worktreeGitDir !== match.worktreeGitDir) {
      fail(binding ? "STALE_BINDING" : "WORKTREE_CHANGED", "Checkout identity changed during resolution")
    }
    requirePermission(call, [current.topLevel, current.worktreeGitDir])
    return { ...target, current, match }
  }
  const tool = <Schema extends z.ZodType>(name: string, schema: Schema, description: string,
    run: (input: z.output<Schema>, call: Call) => unknown | Promise<unknown>): Info => ({
    name, description, input: homerepoJsonSchema(schema),
    output: { type: "object", properties: { ok: { type: "boolean" }, kind: { type: "string" } }, required: ["ok", "kind"], additionalProperties: true },
    options: { namespace: HOMEREPO_NAMESPACE, permission: HOMEREPO_MUTATION_TOOLS.has(`homerepo_${name}`) ? "edit" : "grep" },
    execute: async (raw: unknown, context: ToolContext) => {
      try {
        const parsed = schema.safeParse(raw)
        if (!parsed.success) fail("INVALID_ARGUMENT", parsed.error.message)
        const sessionID = String(context.sessionID)
        let session: HomeRepoSession
        try {
          if (HOMEREPO_MUTATION_TOOLS.has(`homerepo_${name}`)) {
            const ancestry = await homeRepoMutationAncestry(sessionID, (id) => host.sessionInfo(id))
            session = ancestry[0].session
            for (const entry of ancestry) {
              const policy = resolvePolicy(entry.session.agent ?? "", host.role(entry.sessionID), false)
              if (["planner", "planning", "atlas-unbound", "atlas-orchestrator"].includes(policy)) fail("ROLE_DENIED", `${policy} sessions cannot mutate Home Repo worktrees or bindings`)
            }
          } else session = await host.sessionInfo(sessionID)
        } catch (error) {
          if (error instanceof HomeRepoError) throw error
          fail("IDENTITY_DENIED", error instanceof Error ? error.message : "Caller identity is unavailable")
        }
        if (!session.agent || session.agent !== String(context.agent) || !session.location?.directory) fail("IDENTITY_DENIED", "Caller agent or directory is unavailable or changed")
        const call: Call = { sessionID, directory: canonicalTargetPath(session.location.directory), rules: await host.rules(sessionID, session.agent) }
        const result = await run(parsed.data, call)
        return { output: JSON.parse(JSON.stringify({ ok: true, kind: name, ...result as object })) }
      } catch (error) {
        return { output: { ok: false, kind: name, error: { code: error instanceof HomeRepoError ? error.code : "OPERATION_FAILED",
          message: error instanceof Error ? error.message : String(error), ...(error instanceof HomeRepoError && error.details !== undefined ? { details: JSON.parse(JSON.stringify(error.details)) } : {}) } } }
      }
    },
  })
  return [
    tool("status", homerepoStatusSchema, "List repository, worktree and binding records. limit bounds the combined record page; pass nextCursor unchanged. Dirty counts are inspected only with dirtyOnly.", async (input, call) => {
      const targets = await targetsFor(input.repo, call)
      const records: { key: string; value: object }[] = []
      const query = input.query?.toLowerCase()
      const contains = (...values: (string | undefined)[]) => !query || values.some((value) => value?.toLowerCase().includes(query))
      for (const selected of targets) {
        const { repository, reference } = selected
        let entries: WorktreeInfo[]
        let vcs: string
        try { vcs = repositoryInfo(selected, call).colocatedJj ? "jj-colocated" : "git"; entries = live(selected, call) } catch (error) { if (input.repo) throw error; continue }
        entries = entries.filter((entry) => permitted(call, [entry.canonicalPath ?? entry.path, ...(entry.worktreeGitDir ? [entry.worktreeGitDir] : [])]))
        const repoMatches = contains(reference, repository.mainRoot, repository.commonDir)
        const worktrees = entries.filter((entry) => repoMatches || contains(entry.path, entry.branch)).flatMap((entry) => {
          if (!input.dirtyOnly) return [entry]
          if (!entry.accessible || entry.prunable) return []
          const current = inspectWorktreeAt(entry.canonicalPath!)
          return current?.dirtyCount !== undefined && current.dirtyCount > 0 ? [{ ...entry, dirtyCount: current.dirtyCount }] : []
        })
        const bindings = store.listBindings(homeRoot).filter((binding) => binding.commonDir === repository.commonDir
          && permitted(call, [binding.boundPath, binding.worktreeGitDir]) && (repoMatches || contains(binding.scopeKey, binding.boundPath, binding.branch))
          && (!input.dirtyOnly || worktrees.some((entry) => entry.canonicalPath === binding.boundPath)))
        if (!worktrees.length && !bindings.length && (!repoMatches || input.dirtyOnly)) continue
        const prefix = repository.commonDir
        records.push({ key: `${prefix}\u0000repo`, value: { type: "repository", ...repository, reference, vcs } })
        for (const entry of worktrees) records.push({ key: `${prefix}\u0000worktree\u0000${entry.path}`, value: { type: "worktree", commonDir: prefix, reference, ...entry } })
        for (const binding of bindings) records.push({ key: `${prefix}\u0000binding\u0000${binding.scopeKind}\u0000${binding.scopeKey}`, value: { type: "binding", ...binding, stale: stale(binding, entries) } })
      }
      records.sort((left, right) => left.key < right.key ? -1 : left.key > right.key ? 1 : 0)
      let offset = 0
      if (input.cursor) {
        if (!/^\d+$/.test(input.cursor) || !Number.isSafeInteger(Number(input.cursor))) fail("INVALID_CURSOR", "Invalid status cursor")
        offset = Number(input.cursor)
      }
      const remaining = records.slice(offset)
      const page = remaining.slice(0, input.limit ?? 50)
      return { items: page.map((entry) => entry.value), ...(remaining.length > page.length ? { nextCursor: String(offset + page.length) } : {}), observedAt: Date.now() }
    }),
    tool("resolve", homerepoResolveSchema, "Resolve one live checkout by branch, absolute path or binding; stale bindings fail closed.", async (input, call) => {
      const { repository, reference, current } = resolve(await target(input.repo, call), input.selector, call)
      return { reference, commonDir: repository.commonDir, mainRoot: repository.mainRoot, directory: current.topLevel,
        branch: current.branch, headOid: current.headOid, role: current.role, dirtyCount: current.dirtyCount, observedAt: Date.now() }
    }),
    tool("create", homerepoCreateSchema, "Create a new topic worktree from production or an explicit baseRef. Existing branches must be resolved, not recreated. Only non-Flow implementation sessions may mutate.", async (input, call) => {
      const selected = await target(input.repo, call)
      const { repository, reference } = selected
      if (repositoryInfo(selected, call).colocatedJj) fail("JJ_COLOCATED_UNSUPPORTED", "Git worktree creation is disabled for colocated Jujutsu repositories")
      const slug = input.slug ?? input.branch.toLowerCase().replaceAll("/", "-").slice(0, 64)
      const directory = canonicalTargetPath(join(repository.containerDir, slug))
      requirePermission(call, [directory, repository.mainRoot, repository.commonDir], true)
      if (live(selected, call).some((entry) => entry.branch === input.branch && entry.accessible && !entry.prunable)) {
        fail("BRANCH_EXISTS", `Branch ${input.branch} already has a live worktree; use homerepo.resolve instead`)
      }
      if (store.getCreationByBranch(repository.commonDir, input.branch) || store.getCreationByPath(directory)) fail("CREATION_EXISTS", "Branch or target path already has an active creation reservation")
      if (input.fetch) fetchOrigin(repository.mainRoot)
      const repoConfig = configFor(repository.commonDir, call)
      const base = resolveCreateBase(repository.mainRoot, { ...repoConfig, baseRef: input.baseRef })
      const creationID = crypto.randomUUID()
      store.reserveCreation({ creationID, commonDir: repository.commonDir, targetPath: directory, branch: input.branch,
        ownerKind: "manual", ownerKey: call.sessionID, requestedBaseRef: base.requestedBaseRef, baseOid: base.baseOid })
      try {
        const created = createWorktreeFromOid(repository.mainRoot, directory, input.branch, base.baseOid)
        const actual = realpathStrict(created.targetPath)
        if (!actual || actual !== directory) fail("WORKTREE_CHANGED", "Created path no longer matches the reserved target")
        requirePermission(call, [actual, repository.mainRoot, repository.commonDir, created.worktreeGitDir], true)
        if (!store.markCreationCreated(creationID, created.worktreeGitDir)) fail("CREATION_CHANGED", "Creation reservation changed")
        const hydration = input.hydrate !== false && host.worktrunk ? hydrateWorktree({ ...host.worktrunk, repoConfig, targetPath: actual }) : undefined
        return { creationID, reference, directory: actual, branch: input.branch, baseRef: base.requestedBaseRef, baseOid: base.baseOid,
          baseSource: base.source, integrationAncestor: base.integrationAncestor, worktreeGitDir: created.worktreeGitDir, ...(hydration ? { hydration } : {}) }
      } catch (error) {
        store.markCreationUnresolved(creationID)
        fail("CREATION_UNRESOLVED", error instanceof Error ? error.message : String(error), { creationID, directory })
      }
    }),
    tool("bind", homerepoBindSchema, "Bind a task, session or valid plan to a live symbolic checkout. replace is required to change an existing binding.", async (input, call) => {
      if ("plan" in input.scope) {
        requirePermission(call, [homeRoot])
        const plan = loadPlan(homeRoot, input.scope.plan)
        if (!plan.ok) fail("INVALID_PLAN", plan.errors.join("; "))
      }
      const { repository, current } = resolve(await target(input.repo, call), input.selector, call)
      if (!current.branch || current.detached) fail("DETACHED", "Bindings require a symbolic branch")
      requirePermission(call, [current.topLevel, repository.commonDir, current.worktreeGitDir], true)
      const key = scopeKey(homeRoot, repository.commonDir, input.scope, call.sessionID)
      const previous = store.findBinding(key)
      if (previous?.boundPath === current.topLevel && previous.branch === current.branch && previous.worktreeGitDir === current.worktreeGitDir) return { binding: previous, stale: false }
      if (previous && !input.replace) fail("BINDING_EXISTS", "A different binding already exists; use replace: true to replace it")
      const binding: WorktreeBinding = { ...key, boundPath: current.topLevel, branch: current.branch, worktreeGitDir: current.worktreeGitDir, boundBySession: call.sessionID, boundAt: Date.now() }
      store.upsertBinding(binding)
      return { binding, stale: false }
    }),
    tool("unbind", homerepoUnbindSchema, "Remove a binding only when its recorded path and branch match the expected values.", async (input, call) => {
      const { repository } = await target(input.repo, call)
      const binding = store.findBinding(scopeKey(homeRoot, repository.commonDir, input.scope, call.sessionID))
      if (!binding) fail("NOT_FOUND", "No binding exists for this scope")
      requirePermission(call, [binding.boundPath, repository.commonDir, binding.worktreeGitDir], true)
      if (binding.boundPath !== canonicalTargetPath(input.expectedPath) || binding.branch !== input.expectedBranch) fail("BINDING_MISMATCH", "Stored binding does not match expectedPath and expectedBranch")
      if (!store.deleteMatchingBinding(binding)) fail("BINDING_MISMATCH", "Binding changed before removal")
      return { removed: true }
    }),
    tool("remove", homerepoRemoveSchema, "Remove one managed linked worktree. Preview with dryRun:true. Safe branch deletion keeps unmerged commits unless reachable from live origin refs.", async (input, call) => {
      const selected = await target(input.repo, call)
      if (repositoryInfo(selected, call).colocatedJj) fail("JJ_COLOCATED_UNSUPPORTED", "Cleanup is disabled for colocated Jujutsu repositories")
      if (input.branchPolicy === "force" && !input.force) fail("INVALID_ARGUMENT", "Forced branch deletion requires force:true")
      const read = () => resolve(selected, input.selector, call, true)
      const initial = read()
      return removeCheckout(store, initial, input, call.directory, read, host.worktrunk && { ...host.worktrunk, repoConfig: configFor(selected.repository.commonDir, call) })
    }),
    tool("prune", homerepoPruneSchema, "Preview cleanup of orphan receipts and stale bindings. Opt in to removing aged, clean, managed merged worktrees; apply with dryRun:false.", async (input, call) => {
      const reports = [], skipped = []
      for (const selected of await targetsFor(input.repo, call)) {
        const { repository, reference } = selected
        const canEdit = (...paths: string[]) => paths.every((path) => permitted(call, [path], true))
        const identity = { commonDir: repository.commonDir, reference }
        if (!canEdit(repository.mainRoot, repository.commonDir)) {
          if (input.repo) fail("PERMISSION_DENIED", "Edit permission is required on repository metadata")
          continue
        }
        try {
          if (repositoryInfo(selected, call).colocatedJj) { skipped.push({ ...identity, reason: "jj_colocated" }); continue }
          reports.push(pruneRepository(store, selected, input, call.directory, canEdit, () => live(selected, call),
            (path) => resolve(selected, { path }, call, true)))
        } catch (error) {
          if (input.repo) throw error
          skipped.push({ ...identity, reason: error instanceof HomeRepoError ? error.code : "repository_unavailable" })
        }
      }
      return { dryRun: input.dryRun, repositories: reports, skipped }
    }),
  ]
}
