import { expect, test } from "bun:test"
import type { HomeRepoView } from "../src/dag/rpc"
import { createHomeRepoQuery, type HomeRepoState } from "../src/tui/data"

const target = { sessionID: "s", directory: "/home" }
const view = (observedAt: number, homeRoot = target.directory): HomeRepoView => ({
  homeRoot, observedAt, isHomeRepo: true, syncStatus: "ok",
  repositories: [{ commonDir: "/repo/.git", mainRoot: "/repo", containerDir: "/wt", staleBindings: [],
    worktrees: [{ path: "/repo", role: "main", branch: "main", bindings: [], claims: [] }] }],
})

test("cold preview survives a failed full scan; retries and warm refresh keep rows without another preview", async () => {
  const states: HomeRepoState[] = []
  let previews = 0, scans = 0
  const requests: { cachedRegistry?: boolean }[] = []
  const query = createHomeRepoQuery(async input => {
    requests.push(input)
    if (++scans === 1) throw new Error("timeout")
    return view(scans)
  }, state => states.push(state), async () => view(++previews))
  await query.refresh(target)
  expect(states[1]).toEqual({ status: "ready", refreshing: true, preview: true, view: view(1) })
  expect(states[2]).toEqual({ ...states[1], refreshing: false, error: "timeout" })
  await query.refresh(target)
  await query.refresh({ ...target })
  expect(previews).toBe(1)
  expect(requests.map(input => input.cachedRegistry)).toEqual([true, undefined, undefined])
  expect(states.slice(1).every(state => state.status === "ready" && state.view)).toBe(true)
  expect(states.at(-2)).toMatchObject({ refreshing: true, view: view(2) })
  expect(states.at(-1)).toEqual({ status: "ready", refreshing: false, view: view(3) })
})

test("target changes fence late previews; apply and dispose fence late full results", async () => {
  const states: HomeRepoState[] = []
  const cold = Promise.withResolvers<HomeRepoView>()
  const full = Promise.withResolvers<HomeRepoView>()
  const started = Promise.withResolvers<void>()
  let scans = 0
  const query = createHomeRepoQuery(() => { scans++; started.resolve(); return full.promise }, state => states.push(state),
    async (_, options) => options.location.directory === target.directory ? cold.promise : view(2, "/other"))
  const first = query.refresh(target)
  const next = query.refresh({ ...target, directory: "/other" })
  query.apply(view(99))
  expect(states.at(-1)?.status).toBe("loading")
  await started.promise
  cold.resolve(view(1))
  await first
  expect(scans).toBe(1)
  expect(states.at(-1)?.view).toEqual(view(2, "/other"))
  query.apply(view(4, "/other"))
  full.resolve(view(3, "/other"))
  await next
  const pending = query.refresh(target)
  query.dispose()
  const count = states.length
  await pending
  query.apply(view(5))
  expect(states).toHaveLength(count)
  expect(states.at(-2)).toEqual({ status: "ready", refreshing: false, view: view(4, "/other") })
  expect(scans).toBe(1)
})

test("preview failure falls through to the full scan", async () => {
  const states: HomeRepoState[] = []
  const query = createHomeRepoQuery(async () => view(1), state => states.push(state), async () => { throw new Error("offline") })
  await query.refresh(target)
  expect(states.at(-1)).toEqual({ status: "ready", refreshing: false, view: view(1) })
})
