import { Cause, Effect, Semaphore, Stream, type Scope } from "effect"
import { lstatSync } from "node:fs"
import { join } from "node:path"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { HomeRepoConfig, Options } from "../config/options"
import { resolveHomePolicy } from "../config/home-policy"
import { canonicalTargetPath } from "../shared/paths"
import type { DagReference } from "../dag/directory"
import type { HomeRepoStore } from "../state/home-repo-store"
import { trace } from "../shared/trace"
import { mapGitReads, observeRepository, withGitReads } from "./git"

export interface HomeSnapshot {
  readonly refs: readonly DagReference[]
  readonly repositories: HomeRepoConfig["repositories"]
  readonly shadowed: boolean
  readonly observations?: ReadonlyMap<string, Awaited<ReturnType<typeof observeRepository>>>
}

export class HomePolicyError extends Error {}

export interface HomeRepoSync {
  readonly listStatus: "ok" | "unavailable"
  readonly current?: HomeSnapshot
  policy(refs: readonly DagReference[]): HomeRepoConfig
  snapshot(mode: "refresh" | "read" | "self"): Effect.Effect<HomeSnapshot, Error>
  refresh(): Effect.Effect<readonly DagReference[], Error>
}

type SyncHost = {
  location: Pick<Context["location"], "directory">
  reference?: Pick<Context["reference"], "list">
  event?: Pick<Context["event"], "subscribe">
}

export function registerHomeRepoSync(
  ctx: SyncHost,
  store: HomeRepoStore,
  options: Options,
  log: typeof trace = trace,
  onSynced?: (homeRoot: string, count: number) => Effect.Effect<void, unknown>,
): Effect.Effect<HomeRepoSync | undefined, never, Scope.Scope> {
  if (!options.homeRepo.enabled || !ctx.reference) return Effect.succeed(undefined)
  const references = ctx.reference
  const emit: typeof trace = (event, data) => { try { log(event, data) } catch {} }
  return Effect.gen(function* () {
    const scope = yield* Effect.scope
    const mutex = yield* Semaphore.make(1)
    let listStatus: HomeRepoSync["listStatus"] = "unavailable"
    const root = canonicalTargetPath(String(ctx.location.directory))
    let current: HomeSnapshot | undefined
    const resolve = (refs: readonly DagReference[]) => {
      try {
        const policy = resolveHomePolicy(root, options.homeRepo, refs)
        if (policy.shadowed && !current?.shadowed) emit("iolaus.home_repo.legacy_shadowed", { homeRoot: root })
        return policy
      } catch (cause) {
        throw new HomePolicyError(`Invalid Home Repo policy: ${cause instanceof Error ? cause.message : "invalid configuration"}`)
      }
    }
    const read = () => Effect.gen(function* () {
      const result = yield* references.list().pipe(Effect.mapError((cause) => new Error("Live references unavailable", { cause })))
      return result.data.map((entry) => ({ name: entry.name, path: String(entry.path), source: { type: entry.source.type } }))
    })
    const load = (mode: "refresh" | "read" | "self") => Effect.gen(function* () {
      const persist = mode === "refresh"
      const refs = mode === "self" && !lstatSync(join(root, "iolaus.json"), { throwIfNoEntry: false }) ? [] : yield* read()
      const result = yield* Effect.tryPromise({ try: async signal => {
        const { config, shadowed, local } = resolve(refs)
        const { repositories } = config
        if (persist) {
          const paths = new Set([
            ...refs.filter(ref => ref.source.type === "local").map(ref => canonicalTargetPath(ref.path)),
            ...repositories.filter(repo => canonicalTargetPath(repo.homeRoot) === root).map(repo => canonicalTargetPath(repo.repoRoot)),
          ])
          const cache = new Map(await withGitReads(signal, false, () => mapGitReads([...paths], async path => [path, await observeRepository(path)] as const)))
          signal.throwIfAborted()
          const inspect = (path: string) => {
            const key = canonicalTargetPath(path)
            if (!cache.has(key)) throw new Error("Repository path changed during reference refresh")
            return cache.get(key)
          }
          if (local) {
            const identities = new Set<string>()
            for (const repo of repositories) {
              const info = inspect(repo.repoRoot)
              if (!info || identities.has(info.commonDir)) throw new HomePolicyError(`Missing or duplicate Git repository in ${root}/iolaus.json: ${repo.repoRoot}`)
              identities.add(info.commonDir)
            }
          }
          store.syncReferences(root, refs, repositories, inspect)
          return { refs, repositories, shadowed, observations: cache }
        }
        return { refs, repositories, shadowed }
      }, catch: (cause) => cause instanceof HomePolicyError ? cause : new Error("Home Repo synchronization failed", { cause }) })
      if (!persist) return result
      current = result
      listStatus = "ok"
      emit("iolaus.home_repo.synced", { count: refs.length })
      if (onSynced) yield* Effect.forkIn(onSynced(String(ctx.location.directory), refs.length).pipe(Effect.ignore), scope)
      return result
    }).pipe(Effect.catchCause((cause) => {
      const error = Cause.squash(cause)
      current = undefined
      listStatus = "unavailable"
      if (error instanceof HomePolicyError) {
        emit("iolaus.home_repo.invalid_policy", { message: error.message })
        return Effect.fail(error)
      }
      emit("iolaus.home_repo.unavailable")
      return Effect.fail(new Error("Live references unavailable", { cause }))
    }))
    const snapshot = (mode: "refresh" | "read" | "self") => mode === "refresh" ? mutex.withPermit(load(mode)) : load(mode)
    const refresh = () => snapshot("refresh").pipe(Effect.map(result => result.refs))
    const safely = () => refresh().pipe(Effect.catch(() => Effect.void))
    if (ctx.event) yield* Effect.forkScoped(Stream.runForEach(ctx.event.subscribe({ types: ["reference.updated"] }), safely).pipe(
      Effect.catchCause(() => Effect.sync(() => { listStatus = "unavailable"; emit("iolaus.home_repo.unavailable") })),
    ))
    yield* safely()
    return { get listStatus() { return listStatus }, get current() { return current }, policy: refs => resolve(refs).config, snapshot, refresh }
  })
}
