import { Effect, Semaphore, Stream, type Scope } from "effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { Options } from "../config/options"
import type { DagReference } from "../dag/directory"
import type { HomeRepoStore } from "../state/home-repo-store"
import { trace } from "../shared/trace"
import { inspectRepository } from "./git"

export interface HomeRepoSync {
  readonly listStatus: "ok" | "unavailable"
  read(): Effect.Effect<readonly DagReference[], Error>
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
    const read = () => Effect.gen(function* () {
      const result = yield* references.list().pipe(Effect.mapError((cause) => new Error("Live references unavailable", { cause })))
      return result.data.map((entry) => ({ name: entry.name, path: String(entry.path), source: { type: entry.source.type } }))
    })
    const refresh = () => mutex.withPermit(Effect.gen(function* () {
      const refs = yield* read()
      yield* Effect.try({ try: () => store.syncReferences(String(ctx.location.directory), refs, options.homeRepo.repositories, inspectRepository),
        catch: (cause) => new Error("Home Repo synchronization failed", { cause }) })
      listStatus = "ok"
      emit("iolaus.home_repo.synced", { count: refs.length })
      if (onSynced) yield* Effect.forkIn(onSynced(String(ctx.location.directory), refs.length).pipe(Effect.ignore), scope)
      return refs
    }).pipe(Effect.catchCause((cause) => {
      listStatus = "unavailable"
      emit("iolaus.home_repo.unavailable")
      return Effect.fail(new Error("Live references unavailable", { cause }))
    })))
    const safely = () => refresh().pipe(Effect.catch(() => Effect.void))
    if (ctx.event) yield* Effect.forkScoped(Stream.runForEach(ctx.event.subscribe({ types: ["reference.updated"] }), safely).pipe(
      Effect.catchCause(() => Effect.sync(() => { listStatus = "unavailable"; emit("iolaus.home_repo.unavailable") })),
    ))
    yield* safely()
    return { get listStatus() { return listStatus }, read, refresh }
  })
}
