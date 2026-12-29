import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import type { z } from "zod"
import { inside } from "../shared/paths"
import type { HomeRepository, HomeRepoStore } from "../state/home-repo-store"
import { deleteLocalBranch, isAncestor, isCommitReachableOnRemote, lsRemoteRefs, protectedBranches, pruneWorktreeMetadata,
  removeWorktree, resolveBaseRef, resolveCreateBase, type LiveWorktree, type WorktreeInfo } from "./git"
import type { homerepoPruneSchema, homerepoRemoveSchema } from "./schema"
import { resolveEffectiveWorktrunkMode, runWorktrunkRemoveHook } from "./worktrunk"

export class HomeRepoError extends Error {
  constructor(readonly code: string, message: string, readonly details?: unknown) { super(message) }
}
export function fail(code: string, message: string, details?: unknown): never { throw new HomeRepoError(code, message, details) }

type Selected = { repository: HomeRepository; reference?: string }
type Checkout = Selected & { current: LiveWorktree; match: WorktreeInfo }
type Remove = Omit<z.output<typeof homerepoRemoveSchema>, "repo" | "selector">
type Prune = z.output<typeof homerepoPruneSchema>
type Hooks = Omit<Parameters<typeof runWorktrunkRemoveHook>[0], "cwd" | "phase">

function production(repository: HomeRepository) {
  try { return resolveCreateBase(repository.mainRoot, { prodBranch: repository.configuredProdBranch }).baseOid } catch { return undefined }
}

function branchDecision({ repository, current }: Checkout, input: Remove): string {
  const { branch, detached, headOid } = current, { mainRoot } = repository
  if (!branch || detached) return "none"
  if (protectedBranches.has(branch) || [repository.configuredProdBranch, repository.integrationBranch].some((name) => name?.replace(/^origin\//, "") === branch)) return "kept_protected"
  if (!input.deleteBranch) return "kept_requested"
  if (input.branchPolicy === "force") return "deleted_forced"
  const prod = production(repository)
  if (headOid && prod && isAncestor(mainRoot, headOid, prod)) return "deleted_merged"
  if (input.branchPolicy === "merged-only") return "kept_unmerged"
  const remote = lsRemoteRefs(mainRoot)
  if (!remote.ok) return "kept_remote_unreachable"
  return headOid && isCommitReachableOnRemote(mainRoot, headOid, remote.refs) ? "deleted_pushed" : "kept_unpushed"
}

export function guardRemoval(store: HomeRepoStore, { current, match, repository }: Checkout, input: Remove, caller: string) {
  const { topLevel: path, commonDir } = current
  if (current.colocatedJj) fail("JJ_COLOCATED_UNSUPPORTED", "Cleanup is disabled for colocated Jujutsu repositories")
  if (current.role === "main" || match.role === "main") fail("MAIN_WORKTREE_FORBIDDEN", "Cannot remove the main checkout")
  if (store.hasActivePlanClaim(commonDir, path)) fail("ACTIVE_PLAN_CLAIM", "A preparing or active plan claims this checkout")
  if (store.hasProjectWriter(path)) fail("ACTIVE_PROJECT_WRITER", "A Project writer claims this checkout")
  if (store.isPreparingSetPath(path)) fail("SET_PREPARING", "A worktree set is preparing this checkout")
  if (inside(path, caller)) fail("ACTIVE_SESSION_DIRECTORY", "The session is inside this checkout")
  if (match.locked) fail("LOCKED_WORKTREE", "The checkout is locked")
  const receipt = store.getCreationByPath(path)
  const creation = receipt?.commonDir === repository.commonDir && receipt.worktreeGitDir === current.worktreeGitDir ? receipt : undefined
  if (!creation && !input.allowUnmanaged) fail("UNMANAGED_WORKTREE", "No matching worktree creation receipt")
  if (current.dirtyCount === undefined || (current.dirtyCount > 0 && !input.force)) fail("DIRTY_WORKTREE", "Checkout is dirty or its status could not be verified")
  return creation
}

export function removeCheckout(store: HomeRepoStore, initial: Checkout, input: Remove, caller: string, reread: () => Checkout, worktrunk?: Hooks) {
  const { current, repository, reference } = initial, { mainRoot, commonDir, homeRoot } = repository
  const { topLevel: directory, branch } = current
  const creation = guardRemoval(store, initial, input, caller)
  let branchAction = branchDecision(initial, input)
  const preview = { reference, commonDir, directory, branch, branchAction, removedBindings: 0 }
  if (input.dryRun) return { ...preview, removed: false, dryRun: true }
  const hooks = worktrunk && resolveEffectiveWorktrunkMode(worktrunk.config, worktrunk.repoConfig) === "hooks" ? worktrunk : undefined
  const preRemove = hooks && runWorktrunkRemoveHook({ ...hooks, cwd: directory, phase: "pre-remove" })
  // A hook can change origin as well as HEAD. Do network I/O outside the SQLite writer fence.
  if (preRemove && branchAction === "deleted_pushed") branchAction = branchDecision(initial, input)
  const result = store.withCleanupFence(() => {
    const fresh = reread(), receipt = guardRemoval(store, fresh, input, caller)
    if (fresh.current.topLevel !== directory || fresh.current.worktreeGitDir !== current.worktreeGitDir || fresh.current.branch !== branch ||
      fresh.current.headOid !== current.headOid || receipt?.creationID !== creation?.creationID) fail("WORKTREE_CHANGED", "Checkout changed before removal; inspect again")
    if (branchAction === "deleted_merged" && branchDecision(fresh, { ...input, branchPolicy: "merged-only" }) !== branchAction) fail("WORKTREE_CHANGED", "Production changed before removal")
    removeWorktree(mainRoot, directory, input.force)
    let branchError: string | undefined
    if (branch && branchAction.startsWith("deleted_")) {
      try {
        if (resolveBaseRef(mainRoot, `refs/heads/${branch}`) !== current.headOid) throw new Error("Branch tip changed after worktree removal")
        deleteLocalBranch(mainRoot, branch, branchAction !== "deleted_merged")
      } catch (error) { branchAction = "delete_failed"; branchError = error instanceof Error ? error.message : String(error) }
    }
    const retiredCreationID = receipt && store.retireCreation(receipt.creationID) ? receipt.creationID : undefined
    return { ...preview, dryRun: false, removed: true, branchAction, ...(branchError ? { branchError } : {}), ...(retiredCreationID ? { retiredCreationID } : {}),
      removedBindings: store.deleteBindingsForPath(homeRoot, commonDir, directory) }
  })
  return hooks ? { ...result, hooks: { preRemove, postRemove: runWorktrunkRemoveHook({ ...hooks, cwd: mainRoot, phase: "post-remove" }) } } : result
}

/** `git worktree prune` is repository-wide: unknown admin entries, inaccessible targets and claims veto it as a whole. */
function metadataEligible(entries: WorktreeInfo[], commonDir: string, canEdit: (path: string) => boolean, eligiblePath: (path: string, admin: string) => boolean): boolean {
  const prunable = new Set(entries.filter((entry) => entry.prunable).map((entry) => entry.path))
  if (!prunable.size) return false
  const adminRoot = join(commonDir, "worktrees")
  if (!canEdit(adminRoot)) return false
  for (const dir of readdirSync(adminRoot, { withFileTypes: true })) {
    if (!dir.isDirectory()) return false
    const admin = join(adminRoot, dir.name)
    if (entries.some((entry) => entry.accessible && !entry.prunable && entry.worktreeGitDir === admin)) continue
    if (!canEdit(admin) || !canEdit(join(admin, "gitdir"))) return false
    const gitdir = readFileSync(join(admin, "gitdir"), "utf8").replace(/\n$/, "")
    const path = dirname(resolve(admin, gitdir))
    if (!prunable.delete(path) || !eligiblePath(path, admin)) return false
  }
  return !prunable.size
}

export function pruneRepository(store: HomeRepoStore, selected: Selected, input: Prune, caller: string, canEdit: (...paths: string[]) => boolean,
  list: () => WorktreeInfo[], checkout: (path: string) => Checkout) {
  const { mainRoot, homeRoot, commonDir } = selected.repository, { dryRun } = input
  const orphans: { creationID: string; directory: string; retired: boolean }[] = [], staleBindings: { scopeKind: string; scopeKey: string; directory: string; removed: boolean }[] = []
  const merged: ReturnType<typeof removeCheckout>[] = [], skipped: { directory?: string; reason: string }[] = []
  const local = <T>(fn: () => T) => dryRun ? fn() : store.withCleanupFence(fn)
  const unclaimed = (path: string) => !inside(path, caller) && !store.hasActivePlanClaim(commonDir, path) && !store.hasProjectWriter(path) && !store.isPreparingSetPath(path)
  let metadata: "none" | "planned" | "pruned" | "skipped" = "none"
  local(() => {
    if (existsSync(join(mainRoot, ".jj"))) fail("JJ_COLOCATED_UNSUPPORTED", "Cleanup is disabled for colocated Jujutsu repositories")
    const entries = list()
    if (input.retireOrphanReceipts) {
      const eligible = (path: string, ...admin: string[]) => canEdit(path, ...admin) && unclaimed(path) && !lstatSync(path, { throwIfNoEntry: false })
      for (const creation of store.listActiveCreations(commonDir)) {
        if (!eligible(creation.targetPath, ...(creation.worktreeGitDir ? [creation.worktreeGitDir] : [])) || entries.some((item) => item.path === creation.targetPath && item.locked)) continue
        orphans.push({ creationID: creation.creationID, directory: creation.targetPath, retired: !dryRun && store.retireCreation(creation.creationID) })
      }
      if (entries.some((entry) => entry.prunable)) {
        metadata = "skipped"
        let safe = false
        try { safe = metadataEligible(entries, commonDir, canEdit, eligible) } catch { /* An unreadable Git admin entry vetoes the repository-wide operation. */ }
        if (safe) {
          if (!dryRun) pruneWorktreeMetadata(mainRoot)
          metadata = dryRun ? "planned" : "pruned"
        }
      }
    }
    if (input.cleanStaleBindings) for (const binding of store.listBindings(homeRoot)) {
      if (binding.commonDir !== commonDir || !canEdit(binding.boundPath, binding.worktreeGitDir) || !unclaimed(binding.boundPath)) continue
      const live = entries.find((entry) => (entry.canonicalPath ?? entry.path) === binding.boundPath)
      if (live && ((!live.accessible && !live.missing) || live.locked || existsSync(join(binding.boundPath, ".jj")) ||
        (live.accessible && !live.prunable && !live.detached && live.branch === binding.branch && live.worktreeGitDir === binding.worktreeGitDir))) continue
      staleBindings.push({ scopeKind: binding.scopeKind, scopeKey: binding.scopeKey, directory: binding.boundPath, removed: !dryRun && store.deleteMatchingBinding(binding) })
    }
  })
  if (input.includeMerged) {
    const minAge = input.minAgeHours * 3_600_000
    for (const creation of store.listActiveCreations(commonDir)) {
      const path = creation.targetPath
      if (creation.phase !== "created" || !creation.worktreeGitDir || !canEdit(path, creation.worktreeGitDir) || Date.now() - creation.createdAt < minAge || !unclaimed(path)) continue
      const read = () => {
        const target = checkout(path), { current } = target
        if (current.worktreeGitDir !== creation.worktreeGitDir || store.getCreationByPath(path)?.creationID !== creation.creationID) fail("WORKTREE_CHANGED", "Creation receipt changed")
        const prod = production(selected.repository)
        if (!current.headOid || !prod || !isAncestor(mainRoot, current.headOid, prod)) fail("NOT_MERGED", "Not merged into verified production")
        return target
      }
      try { merged.push(removeCheckout(store, read(), { dryRun, branchPolicy: "merged-only", force: false, allowUnmanaged: false, deleteBranch: true }, caller, read)) }
      catch (error) { skipped.push({ directory: path, reason: error instanceof HomeRepoError ? error.code : String(error) }) }
    }
  }
  return { commonDir, reference: selected.reference, orphans, staleBindings, metadata, merged, skipped }
}
