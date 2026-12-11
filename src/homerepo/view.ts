import { basename } from "node:path"
import { Effect } from "effect"
import type { HomeRepoRepositoryConfig } from "../config/options"
import type { HomeRepoBindingView, HomeRepoRepoView, HomeRepoView } from "../dag/rpc"
import { canonicalTargetPath } from "../shared/paths"
import type { BindingScope, HomeRepoStore, WorktreeBinding } from "../state/home-repo-store"
import { listWorktrees, resolveBaseRef, type WorktreeInfo } from "./git"
import type { HomeRepoSync } from "./sync"

export type HomeRepoViewOptions = {
  homeRoot: string
  enabled: boolean
  store?: HomeRepoStore
  sync?: Pick<HomeRepoSync, "refresh" | "listStatus">
  repositories?: readonly HomeRepoRepositoryConfig[]
  includeDirty?: boolean
}

function bindingView(binding: WorktreeBinding, stale: boolean): HomeRepoBindingView {
  const { scopeKind, scopeKey, boundPath, branch, worktreeGitDir } = binding
  return { scopeKind, scopeKey, boundPath, branch, worktreeGitDir, stale }
}

function matchesBinding(tree: WorktreeInfo, binding: WorktreeBinding): boolean {
  return tree.accessible && tree.canonicalPath === binding.boundPath && tree.branch === binding.branch
    && tree.worktreeGitDir === binding.worktreeGitDir
}

export function buildHomeRepoView(options: HomeRepoViewOptions): Effect.Effect<HomeRepoView> {
  return Effect.gen(function* () {
    const homeRoot = canonicalTargetPath(options.homeRoot)
    const store = options.store
    if (!options.enabled || !store) return { homeRoot, isHomeRepo: false, syncStatus: "disabled" as const, observedAt: Date.now(), repositories: [] }
    const syncStatus = options.sync
      ? yield* options.sync.refresh().pipe(Effect.map(() => "ok" as const), Effect.catchCause(() => Effect.succeed("unavailable" as const)))
      : "ok" as const
    store.reconcileClaims()
    const references = store.listReferences(homeRoot)
    const repositories = store.listRepositories(homeRoot)
    if (!references.length) return { homeRoot, isHomeRepo: false, syncStatus, observedAt: Date.now(), repositories: [] }
    const bindings = store.listBindings(homeRoot)
    const claims = store.listActiveClaims(repositories.map((repo) => repo.commonDir))
    const views = repositories.map((repo): HomeRepoRepoView => {
      const alias = references.find((ref) => ref.commonDir === repo.commonDir)?.alias
      const prodBranch = repo.configuredProdBranch ?? repo.detectedDefaultBranch
      const repoBindings = bindings.filter((binding) => binding.commonDir === repo.commonDir)
      let trees: WorktreeInfo[] = []
      let error: string | undefined
      let prodRef: string | undefined
      if (prodBranch) {
        try { resolveBaseRef(repo.mainRoot, `origin/${prodBranch}`); prodRef = `origin/${prodBranch}` } catch {}
      }
      try {
        trees = listWorktrees(repo.mainRoot, { prodRef, containerDir: repo.containerDir, includeDirty: options.includeDirty !== false })
      } catch (cause) { error = cause instanceof Error ? cause.message : String(cause) }
      const main = trees.find((tree) => tree.role === "main")
      return {
        ...(alias !== undefined ? { alias } : {}), commonDir: repo.commonDir, mainRoot: repo.mainRoot, containerDir: repo.containerDir,
        ...(prodBranch !== undefined ? { prodBranch } : {}),
        ...(repo.integrationBranch !== undefined ? { integrationBranch: repo.integrationBranch } : {}),
        ...(main?.branch !== undefined ? { mainBranch: main.branch } : {}),
        ...(main && prodBranch !== undefined ? { mainOffProd: main.detached || main.branch !== prodBranch } : {}),
        ...(main?.dirtyCount !== undefined ? { mainDirtyCount: main.dirtyCount } : {}),
        ...(error !== undefined ? { error } : {}),
        worktrees: trees.map((tree) => ({
          path: tree.canonicalPath ?? tree.path, role: tree.role, detached: tree.detached, missing: tree.missing, outsideContainer: tree.outsideContainer,
          ...(tree.branch !== undefined ? { branch: tree.branch } : {}), ...(tree.headOid !== undefined ? { headOid: tree.headOid } : {}),
          ...(tree.locked !== undefined ? { locked: tree.locked } : {}), ...(tree.prunable !== undefined ? { prunable: tree.prunable } : {}),
          ...(tree.dirtyCount !== undefined ? { dirtyCount: tree.dirtyCount } : {}),
          ...(tree.mergedInProd !== undefined ? { mergedInProd: tree.mergedInProd } : {}),
          bindings: repoBindings.filter((binding) => matchesBinding(tree, binding)).map((binding) => bindingView(binding, false)),
          claims: claims.flatMap((claim) => claim.commonDir === repo.commonDir && claim.targetPath === (tree.canonicalPath ?? tree.path)
            && claim.status !== "released" ? [{ plan: claim.plan, status: claim.status, homeRoot: claim.homeRoot }] : []),
        })),
        staleBindings: repoBindings.filter((binding) => !trees.some((tree) => matchesBinding(tree, binding))).map((binding) => bindingView(binding, true)),
      }
    }).sort((left, right) => (left.alias ?? basename(left.mainRoot)).localeCompare(right.alias ?? basename(right.mainRoot)) || left.commonDir.localeCompare(right.commonDir))
    return { homeRoot, isHomeRepo: true, syncStatus, observedAt: Date.now(), repositories: views }
  })
}

export function unbindHomeRepoBinding(store: HomeRepoStore, homeRoot: string,
  input: Pick<BindingScope, "commonDir" | "scopeKind" | "scopeKey"> & { expectedPath: string; expectedBranch: string }): void {
  const binding = store.findBinding({ homeRoot, commonDir: input.commonDir, scopeKind: input.scopeKind, scopeKey: input.scopeKey })
  if (!binding) throw new Error("binding_not_found: No matching Home Repo binding")
  if (binding.boundPath !== canonicalTargetPath(input.expectedPath) || binding.branch !== input.expectedBranch)
    throw new Error("binding_mismatch: Binding path or branch changed; refresh before unbinding")
  if (!store.deleteMatchingBinding(binding)) throw new Error("binding_changed: Binding changed before it could be removed; refresh before unbinding")
}
