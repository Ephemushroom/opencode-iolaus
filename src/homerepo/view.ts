import { existsSync } from "node:fs"
import { basename, join } from "node:path"
import { Effect } from "effect"
import type { HomeRepoRepositoryConfig, HomeRepoWorktrunkConfig } from "../config/options"
import type { HomeRepoBindingView, HomeRepoRepoView, HomeRepoView } from "../dag/rpc"
import { canonicalTargetPath } from "../shared/paths"
import type { BindingScope, HomeRepoStore, WorktreeBinding } from "../state/home-repo-store"
import { listViewWorktrees, viewCommonDir, type ViewWorktree, type WorktreeInfo } from "./git"
import { baselineHealth } from "./baseline"
import { resolveEffectiveWorktrunkMode, type WorktrunkBinary } from "./worktrunk"
import type { HomeRepoSync } from "./sync"

export type HomeRepoViewOptions = {
  homeRoot: string
  enabled: boolean
  store?: HomeRepoStore
  sync?: Pick<HomeRepoSync, "refresh" | "listStatus" | "current">
  repositories?: readonly HomeRepoRepositoryConfig[]
  includeDirty?: boolean
  preview?: boolean
  cachedRegistry?: boolean
  worktrunk?: { binary?: WorktrunkBinary; config: HomeRepoWorktrunkConfig }
  onChanged?: () => Effect.Effect<void>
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
    const cached = options.cachedRegistry && options.sync?.listStatus === "ok" && store.listReferences(homeRoot).length > 0
      && store.listRepositories(homeRoot).length > 0
    const syncStatus = options.preview || cached ? options.sync?.listStatus ?? "ok" : options.sync
      ? yield* options.sync.refresh().pipe(Effect.map(() => "ok" as const), Effect.catchCause(() => Effect.succeed("unavailable" as const)))
      : "ok" as const
    if (!options.preview) store.reconcileClaims()
    const references = store.listReferences(homeRoot)
    const repositories = store.listRepositories(homeRoot)
    if (!references.length) return { homeRoot, isHomeRepo: false, syncStatus, observedAt: Date.now(), repositories: [] }
    const bindings = options.preview ? [] : store.listBindings(homeRoot)
    const claims = options.preview ? [] : store.listActiveClaims(repositories.map((repo) => repo.commonDir))
    const configured = options.preview ? [] : (options.sync?.current?.repositories ?? options.repositories ?? []).filter(config => canonicalTargetPath(config.homeRoot) === homeRoot)
    const configs = new Map(yield* Effect.forEach(configured, config => Effect.promise(async () =>
      [await viewCommonDir(config.repoRoot), config] as const), { concurrency: 4 }))
    const views = yield* Effect.forEach(repositories, repo => Effect.promise(async (): Promise<HomeRepoRepoView> => {
      const alias = references.find((ref) => ref.commonDir === repo.commonDir)?.alias
      const prodBranch = repo.configuredProdBranch ?? repo.detectedDefaultBranch
      const config = configs.get(repo.commonDir)
      const colocatedJj = !options.preview && existsSync(join(repo.mainRoot, ".jj"))
      const worktrunkReady = !options.preview && options.worktrunk?.binary && resolveEffectiveWorktrunkMode(options.worktrunk.config, config) !== "off"
        && existsSync(join(repo.mainRoot, ".worktreeinclude"))
      const repoBindings = bindings.filter((binding) => binding.commonDir === repo.commonDir)
      let trees: ViewWorktree[] = []
      let error: string | undefined
      try {
        trees = await listViewWorktrees(repo, { prodBranch, preview: options.preview, includeDirty: options.includeDirty })
      } catch (cause) { error = cause instanceof Error ? cause.message : String(cause) }
      const main = trees.find((tree) => tree.role === "main")
      const health = !options.preview && prodBranch ? baselineHealth(store, repo.commonDir, prodBranch, main?.productionOid, config) : undefined
      return {
        ...(health ? { baseline: health } : {}),
        ...(alias !== undefined ? { alias } : {}), commonDir: repo.commonDir, mainRoot: repo.mainRoot, containerDir: repo.containerDir,
        ...(prodBranch !== undefined ? { prodBranch } : {}),
        ...(repo.integrationBranch !== undefined ? { integrationBranch: repo.integrationBranch } : {}),
        ...(main?.branch !== undefined ? { mainBranch: main.branch } : {}),
        ...(main && prodBranch !== undefined ? { mainOffProd: main.detached || main.branch !== prodBranch } : {}),
        ...(main?.dirtyCount !== undefined ? { mainDirtyCount: main.dirtyCount } : {}),
        ...(error !== undefined ? { error } : {}),
        ...(config?.tags?.length ? { tags: [...config.tags] } : {}),
        ...(colocatedJj ? { colocatedJj: true } : {}),
        ...(worktrunkReady ? { worktrunkReady: true } : {}),
        worktrees: trees.map((tree) => {
          const path = tree.canonicalPath ?? tree.path
          const worktreeSet = options.preview ? undefined : store.findActiveSetForPath(path)?.taskKey
          const receipt = tree.accessible && tree.branch && tree.worktreeGitDir ? store.getCreationByBranch(repo.commonDir, tree.branch) : undefined
          return {
          ...(receipt?.phase === "created" && receipt.targetPath === path && receipt.worktreeGitDir === tree.worktreeGitDir
            ? { createdFrom: { ref: receipt.requestedBaseRef, oid: receipt.baseOid } } : {}),
          path: tree.canonicalPath ?? tree.path, role: tree.role, detached: tree.detached, missing: tree.missing, outsideContainer: tree.outsideContainer,
          ...(tree.branch !== undefined ? { branch: tree.branch } : {}), ...(tree.headOid !== undefined ? { headOid: tree.headOid } : {}),
          ...(tree.locked !== undefined ? { locked: tree.locked } : {}), ...(tree.prunable !== undefined ? { prunable: tree.prunable } : {}),
          ...(tree.dirtyCount !== undefined ? { dirtyCount: tree.dirtyCount } : {}),
          ...(tree.changes !== undefined ? { changes: tree.changes } : {}),
          ...(tree.commitSubject !== undefined ? { commitSubject: tree.commitSubject } : {}),
          ...(tree.commitTime !== undefined ? { commitTime: tree.commitTime } : {}),
          ...(tree.mergedInProd !== undefined ? { mergedInProd: tree.mergedInProd } : {}),
          ...(worktreeSet ? { worktreeSet } : {}),
          ...(tree.ahead ? { ahead: tree.ahead } : {}),
          ...(tree.behind ? { behind: tree.behind } : {}),
          bindings: repoBindings.filter((binding) => matchesBinding(tree, binding)).map((binding) => bindingView(binding, false)),
          claims: claims.flatMap((claim) => claim.commonDir === repo.commonDir && claim.targetPath === (tree.canonicalPath ?? tree.path)
            && claim.status !== "released" ? [{ plan: claim.plan, status: claim.status, homeRoot: claim.homeRoot }] : []),
          }
        }),
        staleBindings: repoBindings.filter((binding) => !trees.some((tree) => matchesBinding(tree, binding))).map((binding) => bindingView(binding, true)),
      }
    }), { concurrency: options.preview ? 4 : 2 })
    views.sort((left, right) => (left.alias ?? basename(left.mainRoot)).localeCompare(right.alias ?? basename(right.mainRoot)) || left.commonDir.localeCompare(right.commonDir))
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
