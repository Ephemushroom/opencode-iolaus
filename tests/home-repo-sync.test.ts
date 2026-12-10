import { afterEach, expect, test } from "bun:test"
import { Effect, Queue, Stream } from "effect"
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseOptions } from "../src/config/options"
import { registerHomeRepoSync } from "../src/homerepo/sync"
import { HomeRepoStore } from "../src/state/home-repo-store"

const roots: string[] = []
const stores: HomeRepoStore[] = []
afterEach(() => {
  for (const store of stores.splice(0)) store.close()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

type Host = Parameters<typeof registerHomeRepoSync>[0]

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-home-sync-")))
  roots.push(root)
  const docs = join(root, "docs")
  mkdirSync(docs)
  const store = new HomeRepoStore(join(root, "iolaus.db"))
  stores.push(store)
  const events = Effect.runSync(Queue.unbounded<unknown>()), receipts = Effect.runSync(Queue.unbounded<string>())
  let paths = [docs], fail = false, lists = 0, active = 0, peak = 0
  const ctx: Host = {
    location: { directory: root } as Host["location"],
    reference: { list: () => Effect.gen(function* () {
      lists++
      active++
      peak = Math.max(peak, active)
      yield* Effect.yieldNow
      active--
      if (fail) return yield* Effect.fail(new Error("host unavailable"))
      return { location: { directory: root }, data: paths.map((path) => ({ name: "docs", path, source: { type: "local", path } })) } as never
    }) },
    event: { subscribe: (input) => {
      expect(input?.types?.map(String)).toEqual(["reference.updated"])
      return Stream.fromQueue(events) as never
    } },
  }
  const log = (event: string) => { Effect.runSync(Queue.offer(receipts, event)) }
  return { root, docs, store, ctx, log, receipts, events,
    set paths(value: string[]) { paths = value }, set fail(value: boolean) { fail = value }, get lists() { return lists }, get peak() { return peak } }
}

test("sync initializes local observations and serializes event and explicit refreshes in scope", async () => {
  const host = fixture()
  await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    const sync = (yield* registerHomeRepoSync(host.ctx, host.store, parseOptions({}), host.log))!
    expect(sync.listStatus).toBe("ok")
    expect(host.store.listReferences(host.root)).toHaveLength(1)
    expect(host.store.listRepositories(host.root)).toEqual([])
    expect(yield* Queue.take(host.receipts)).toBe("iolaus.home_repo.synced")
    const values = yield* Effect.all([sync.refresh(), sync.refresh(), sync.refresh()], { concurrency: 3 })
    expect(values.every((refs) => refs[0]?.path === host.docs)).toBe(true)
    expect(host.peak).toBe(1)
    for (let index = 0; index < 3; index++) yield* Queue.take(host.receipts)
    host.paths = []
    yield* Queue.offer(host.events, { type: "reference.updated" })
    expect(yield* Queue.take(host.receipts)).toBe("iolaus.home_repo.synced")
    expect(host.store.listReferences(host.root)).toEqual([])
  })))
  const lists = host.lists
  await Effect.runPromise(Effect.gen(function* () {
    yield* Queue.offer(host.events, { type: "reference.updated" })
    yield* Effect.yieldNow
  }))
  expect(host.lists).toBe(lists)
})

test("live list failure retains last observations but rejects refresh until recovery", async () => {
  const host = fixture()
  await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    const sync = (yield* registerHomeRepoSync(host.ctx, host.store, parseOptions({}), host.log))!
    host.fail = true
    const failed = yield* sync.refresh().pipe(Effect.map(() => false), Effect.catch((error) => Effect.succeed(error.message)))
    expect(failed).toBe("Live references unavailable")
    expect(sync.listStatus).toBe("unavailable")
    expect(host.store.listReferences(host.root)).toHaveLength(1)
    host.fail = false
    expect(yield* sync.refresh()).toHaveLength(1)
    expect(sync.listStatus).toBe("ok")
  })))
})

test("initial failure exposes unavailable state and disabled or absent host support never lists", async () => {
  const host = fixture()
  host.fail = true
  await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    const sync = (yield* registerHomeRepoSync(host.ctx, host.store, parseOptions({})))!
    expect(sync.listStatus).toBe("unavailable")
    expect(host.store.listReferences(host.root)).toEqual([])
    const before = host.lists
    expect(yield* registerHomeRepoSync(host.ctx, host.store, parseOptions({ homeRepo: false }))).toBeUndefined()
    expect(yield* registerHomeRepoSync({ location: host.ctx.location }, host.store, parseOptions({}))).toBeUndefined()
    expect(host.lists).toBe(before)
  })))
})
