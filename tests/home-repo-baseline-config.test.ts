import { expect, test } from "bun:test"
import { parseOptions, type HomeRepoBaselineConfig } from "../src/config/options"

const defaults: HomeRepoBaselineConfig = {
  defaultBase: "production", fetch: "required", verifyRemote: true,
  syncLocal: { production: "off", integration: "off" },
  onDivergence: "warn", onRemoteRewrite: "block", reuseWorktree: "report-only",
}
const root = process.cwd()
const parse = (homeRepo: object) => parseOptions({ homeRepo }).homeRepo

test("baseline is opt-in and only materializes on listed repositories", () => {
  const homes = [{ root, repositories: [{ path: "." }] }]
  const { baselineGrants, ...withoutGrants } = parse({ baseline: true })
  expect(withoutGrants).toEqual(parse({}))
  expect(baselineGrants?.default).toEqual(defaults)
  expect(baselineGrants?.byHome.size).toBe(0)
  for (const config of [{ homes }, { homes, baseline: false }, { homes, enabled: false, baseline: true }]) {
    expect(parse(config).repositories[0]).not.toHaveProperty("baseline")
  }
  for (const baseline of [true, {}, defaults]) expect(parse({ homes, baseline }).repositories[0]?.baseline).toEqual(defaults)
})

test("baseline merges partial local sync settings, with false resetting inherited policy", () => {
  const { repositories } = parse({ baseline: { syncLocal: { production: "ff-only" } }, homes: [
    { root, baseline: { syncLocal: { integration: "ff-only" } }, repositories: [
      { path: "a", baseline: { syncLocal: { production: "off" } } }, { path: "b", baseline: true }, { path: "c", baseline: false },
    ] },
    { root: `${root}/other`, baseline: false, repositories: [{ path: "d" }, { path: "e", baseline: {} }] },
    { root: `${root}/third`, repositories: [{ path: "f" }] },
  ] })
  expect(repositories.map(repo => repo.baseline?.syncLocal)).toEqual([
    { production: "off", integration: "ff-only" }, { production: "ff-only", integration: "ff-only" },
    undefined, undefined, defaults.syncLocal, { production: "ff-only", integration: "off" },
  ])
  for (const index of [2, 3]) expect(repositories[index]).not.toHaveProperty("baseline")
})

test("invalid baseline settings fail at every level even without repository consumers", () => {
  for (const baseline of [null, [], "on", 1, { enabled: true }, { defaultBase: "HEAD" }, { fetch: false },
    { verifyRemote: false }, { onDivergence: "ignore" }, { onRemoteRewrite: "warn" }, { reuseWorktree: "reset" },
    { syncLocal: null }, { syncLocal: true }, { syncLocal: [] }, { syncLocal: { other: "off" } },
    { syncLocal: { production: "merge" } }, { syncLocal: { integration: false } }]) {
    expect(() => parse({ baseline })).toThrow(TypeError)
    expect(() => parse({ homes: [{ root, baseline }] })).toThrow(TypeError)
    expect(() => parse({ homes: [{ root, repositories: [{ path: ".", baseline }] }] })).toThrow(TypeError)
  }
})
