import { lstatSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import type { z } from "zod"
import type { HomeRepoRepositoryConfig } from "../config/options"
import { canonicalTargetPath, inside } from "../shared/paths"
import type { HomeRepoStore, ReferenceObservation, WorktreeBinding } from "../state/home-repo-store"
import { fail } from "./cleanup"
import { createWorktreeFromOid, deleteLocalBranch, inspectRepository, inspectWorktreeAt, listWorktrees, localBranchExists,
  removeWorktree, resolveBaseRef, type RepositoryInfo } from "./git"
import { BaselineBatch, creationHealth } from "./baseline"
import type { homerepoCreateSetSchema } from "./schema"
import { hydrateWorktree } from "./worktrunk"

type Input = z.output<typeof homerepoCreateSetSchema>
type Entry = NonNullable<Input["repos"]>[number]
type Context = {
  homeRoot: string; directory: string; sessionID: string; refs: readonly ReferenceObservation[]; configs: readonly HomeRepoRepositoryConfig[]
  allowed(path: string, edit?: boolean): boolean; require(path: string, edit?: boolean): void
  worktrunk?: Omit<Parameters<typeof hydrateWorktree>[0], "targetPath" | "repoConfig">
}

function select(input: Input, ctx: Context) {
  const refs = ctx.refs.filter(r => r.source.type === "local")
  const configs = ctx.configs.filter(c => canonicalTargetPath(c.homeRoot) === ctx.homeRoot)
  const inspected = new Map<string, RepositoryInfo | undefined>()
  const inspect = (path: string) => {
    ctx.require(path)
    if (!inspected.has(path)) inspected.set(path, inspectRepository(path))
    return inspected.get(path)
  }
  const same = (path: string, info: RepositoryInfo) => ctx.allowed(path) && (canonicalTargetPath(path) === info.mainRoot || inspect(path)?.commonDir === info.commonDir)
  const policies = new Map<string, HomeRepoRepositoryConfig>()
  for (const config of configs) {
    const info = inspect(config.repoRoot)
    if (!info) fail("CONFIG_UNAVAILABLE", "Configured repository identity is unavailable")
    if (policies.has(info.commonDir)) fail("AMBIGUOUS_CONFIG", "Multiple configurations identify the same repository")
    policies.set(info.commonDir, config)
  }
  const selected = new Map<string, { info: RepositoryInfo; config?: HomeRepoRepositoryConfig; reference?: string; entry?: Entry }>()
  const add = (info: RepositoryInfo | undefined, entry?: Entry) => {
    if (!info) fail("NOT_A_REPOSITORY", "Set member is not a usable local Git repository")
    if (selected.has(info.commonDir)) {
      if (entry) fail("DUPLICATE_REPOSITORY", "Two explicit set entries identify the same repository")
      return
    }
    const reference = entry && "reference" in entry.repo ? entry.repo.reference : refs.find(r => same(r.path, info))?.name
    selected.set(info.commonDir, { info, reference, config: policies.get(info.commonDir), entry })
    if (selected.size > 16) fail("SET_TOO_LARGE", "A set may contain at most 16 repositories")
  }
  for (const entry of input.repos ?? []) {
    const { repo } = entry
    if ("self" in repo) add(inspect(ctx.directory) ?? inspect(ctx.homeRoot), entry)
    else {
      const ref = refs.find(r => r.name === repo.reference)
      if (!ref) fail("NOT_FOUND", `Unknown local reference: ${repo.reference}`)
      add(inspect(ref.path), entry)
    }
  }
  if (input.tag) {
    const tagged = configs.filter(c => c.tags?.includes(input.tag!))
    if (!tagged.length) fail("NOT_FOUND", `Unknown repository tag: ${input.tag}`)
    for (const c of tagged) add(inspect(c.repoRoot))
  }
  // Map iteration visits entries appended during expansion; commonDir is the visited key even for aliases and cycles.
  if (input.includeDependents) for (const { info } of selected.values()) {
    for (const config of configs) if (config.dependsOn?.some(dep => {
      const alias = refs.find(r => r.name === dep)
      const path = alias?.path ?? resolve(ctx.homeRoot, dep)
      return canonicalTargetPath(path) === info.commonDir || same(path, info)
    })) add(inspect(config.repoRoot))
  }
  if (!selected.size) fail("NOT_FOUND", "No repositories selected")
  return [...selected.values()]
}

const present = (path: string) => !!lstatSync(path, { throwIfNoEntry: false })

export async function createWorktreeSet(store: HomeRepoStore, input: Input, ctx: Context) {
  const { homeRoot, sessionID } = ctx, { task } = input
  const setID = crypto.randomUUID()
  if (store.hasOpenSetTask(homeRoot, task)) fail("SET_EXISTS", `A set already exists for ${task}`)
  const members = select(input, ctx).map(({ info, entry, config, reference }) => {
    const { mainRoot, commonDir } = info, branch = entry?.branch ?? input.branch
    const container = config?.containerDir ?? join(dirname(mainRoot), `${basename(mainRoot)}-wt`)
    const path = join(container, entry?.slug ?? task), directory = canonicalTargetPath(path)
    for (const resource of [directory, mainRoot, commonDir]) ctx.require(resource, true)
    if (info.colocatedJj) fail("JJ_COLOCATED_UNSUPPORTED", "Git worktree sets do not support colocated Jujutsu")
    if (present(path) || inside(mainRoot, directory)) fail("TARGET_EXISTS", "Set worktrees require unused paths outside their main checkout")
    if (localBranchExists(mainRoot, branch) || listWorktrees(mainRoot, { canInspect: () => false }).some(w => w.branch === branch)) fail("BRANCH_EXISTS", `Branch already exists: ${branch}`)
    if (store.getCreationByPath(directory) || store.getCreationByBranch(commonDir, branch)) fail("CREATION_EXISTS", "Set member already has a creation reservation")
    if (store.hasActivePlanClaim(commonDir, directory)) fail("ACTIVE_PLAN_CLAIM", "A plan claims this checkout")
    const scope = { homeRoot, commonDir, scopeKind: "task" as const, scopeKey: task }
    if (input.bind && !input.replaceBindings && store.findBinding(scope)) fail("BINDING_EXISTS", "Task binding already exists")
    return { info, config, reference, directory, branch, scope, baseRef: entry?.baseRef ?? input.baseRef, creationID: crypto.randomUUID() }
  })
  if (members.some(m => members.some(other => m !== other && inside(other.directory, m.directory)))) fail("DUPLICATE_PATH", "Set member worktree paths overlap")
  const batch = new BaselineBatch(store, path => ctx.allowed(path, true))
  const plans = []
  for (const m of members) plans.push({ ...m, base: await batch.resolve({ ...m.info, topLevel: m.info.mainRoot }, m.config, m.baseRef, input.fetch) })
  try {
    store.reserveWorktreeSet({ homeRoot, setID, branch: input.branch, taskKey: task, createdBySession: sessionID }, plans.map(m => ({
      creationID: m.creationID, repository: m.info, config: m.config, commonDir: m.info.commonDir, targetPath: m.directory, branch: m.branch,
      ownerKind: "manual", ownerKey: sessionID, requestedBaseRef: m.base.requestedBaseRef, baseOid: m.base.baseOid,
    })))
  } catch (error) {
    if (store.hasOpenSetTask(homeRoot, task)) fail("SET_EXISTS", `A set already exists for ${task}`)
    throw error
  }

  const completed: { member: typeof plans[number]; worktreeGitDir: string }[] = []
  try {
    await batch.syncLocal()
    for (const member of plans) {
      const { info, directory, branch, base, creationID } = member
      const live = inspectRepository(info.topLevel)
      if (live?.commonDir !== info.commonDir || live.mainRoot !== info.mainRoot || live.colocatedJj || canonicalTargetPath(directory) !== directory) throw new Error("Member identity changed")
      const created = createWorktreeFromOid(info.mainRoot, directory, branch, base.baseOid, info.commonDir)
      if (created.targetPath !== directory) throw new Error("Worktree path changed")
      ctx.require(created.worktreeGitDir, true)
      if (!store.markCreationCreated(creationID, created.worktreeGitDir)) throw new Error("Creation receipt changed")
      completed.push({ member, worktreeGitDir: created.worktreeGitDir })
    }
    const bindings: WorktreeBinding[] = input.bind ? completed.map(({ member, worktreeGitDir }) => ({ ...member.scope, boundPath: member.directory,
      branch: member.branch, worktreeGitDir, boundBySession: sessionID, boundAt: Date.now() })) : []
    store.activateWorktreeSet(setID, bindings, Date.now(), input.replaceBindings)
  } catch (error) {
    const failed = plans[completed.length], rolledBack: string[] = [], unresolved: string[] = []
    for (const { member: m, worktreeGitDir } of completed.reverse()) {
      try {
        store.withCleanupFence(() => {
          const live = inspectWorktreeAt(m.directory)
          if (!live || live.topLevel !== m.directory || live.role !== "linked" || live.mainRoot !== m.info.mainRoot || live.commonDir !== m.info.commonDir || live.colocatedJj || live.branch !== m.branch || live.worktreeGitDir !== worktreeGitDir ||
            live.dirtyCount !== 0 || live.headOid !== m.base.baseOid || store.hasActivePlanClaim(live.commonDir, m.directory) || store.getCreationByPath(m.directory)?.creationID !== m.creationID) throw new Error("Rollback identity changed")
          removeWorktree(m.info.mainRoot, m.directory, true)
          if (resolveBaseRef(m.info.mainRoot, `refs/heads/${m.branch}`) !== m.base.baseOid) throw new Error("Branch changed after removal")
          deleteLocalBranch(m.info.mainRoot, m.branch, true)
          store.retireCreation(m.creationID)
        })
        rolledBack.push(m.directory)
      } catch { store.markCreationUnresolved(m.creationID); unresolved.push(m.directory) }
    }
    if (failed) {
      let absent = false
      try { absent = inspectRepository(failed.info.mainRoot)?.commonDir === failed.info.commonDir && !present(failed.directory) && !localBranchExists(failed.info.mainRoot, failed.branch) } catch { /* Unconfirmed absence retains the reservation. */ }
      if (absent) store.retireCreation(failed.creationID)
      else { store.markCreationUnresolved(failed.creationID); unresolved.push(failed.directory) }
      for (const m of plans.slice(completed.length + 1)) store.retireCreation(m.creationID)
    }
    store.markWorktreeSetStatus(setID, "rolled_back")
    fail("SET_CREATE_FAILED", error instanceof Error ? error.message : String(error), { setID, task, failed: failed?.directory ?? "activation", rolledBack, unresolved })
  }
  const items = completed.map(({ member: m, worktreeGitDir }) => ({ creationID: m.creationID, directory: m.directory, reference: m.reference,
    ...(m.base.production ? { baseline: creationHealth(store, m.info, m.base.production, m.config) } : {}),
    commonDir: m.info.commonDir, branch: m.branch, baseOid: m.base.baseOid, baseRef: m.base.requestedBaseRef, worktreeGitDir,
    ...(input.hydrate && ctx.worktrunk ? { hydration: hydrateWorktree({ ...ctx.worktrunk, targetPath: m.directory, repoConfig: m.config }) } : {}) }))
  return { setID, task, items, flowTargets: items.map(({ directory, reference }) => ({ directory, ...(reference ? { reference } : {}) })) }
}
