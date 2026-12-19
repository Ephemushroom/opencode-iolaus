import { afterEach, beforeEach, expect, test } from "bun:test"
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { resolveHomePolicy } from "../src/config/home-policy"
import { parseHomeRepo } from "../src/config/options"

let root: string, file: string
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "home-policy-")))
  file = join(root, "iolaus.json")
  mkdirSync(join(root, "app"))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))
const ref = (name: string, path = name, type = "local") => ({ name, path, source: { type } })
const refs = [ref("app"), ref("api")]
const load = (homeRepo: unknown = {}, references = refs) => resolveHomePolicy(root, parseHomeRepo(homeRepo), references)
function write(app: unknown, home = {}) {
  writeFileSync(file, JSON.stringify({ homeRepo: { repositories: { app }, ...home } }))
}
const ff = { syncLocal: { production: "ff-only" } }

test("legacy is scoped, local replaces it wholesale and cannot enable inheritance", () => {
  const global = { inheritSkills: false, baseline: ff, homes: [
    { root, repositories: [{ path: "old" }] }, { root: join(root, "app"), repositories: [{ path: "other" }] },
  ] }
  const legacy = load(global)
  expect(legacy.local).toBe(false)
  expect(legacy.config.repositories.map(r => r.baseline?.syncLocal.production)).toEqual(["ff-only"])
  write({ prodBranch: "main", dependsOn: ["api"], tags: ["web"], containerDir: "../wt", worktrunk: false }, { inheritSkills: true })
  const result = load(global)
  expect(result).toMatchObject({ local: true, shadowed: true, config: { inheritSkills: false } })
  expect(result.config.repositories).toEqual([{ homeRoot: root, repoRoot: join(root, "app"), prodBranch: "main", dependsOn: ["api"], tags: ["web"], containerDir: join(root, "../wt"), worktrunk: false }])
  write({}, { inheritSkills: false })
  expect(load().config.inheritSkills).toBe(false)
})

test("baseline grant is scoped, inherited, never implicit or reopened by local overrides", () => {
  const scoped = { homes: [{ root, baseline: ff }] }
  write({})
  expect(load(scoped).config.repositories[0]?.baseline).toBeUndefined()
  write({ baseline: true })
  expect(load(scoped).config.repositories[0]?.baseline?.syncLocal.production).toBe("off")
  for (const global of [{}, { homes: [{ root: join(root, "app"), baseline: true }] }, { ...scoped, baseline: false }, { baseline: true, homes: [{ root, baseline: false }] }]) {
    expect(() => load(global)).toThrow(/baseline/)
  }
  write({ baseline: false }, { baseline: ff })
  expect(() => load({ baseline: true })).toThrow(/ff-only/)
  expect(load(scoped).config.repositories[0]?.baseline).toBeUndefined()
  write({ baseline: ff })
  expect(load({ baseline: ff, homes: [{ root, baseline: true }] }).config.repositories[0]?.baseline?.syncLocal.production).toBe("ff-only")
  write({ baseline: { syncLocal: { integration: "ff-only" } } })
  expect(() => load(scoped)).toThrow(/integration/)
})

test("rejects unsafe aliases, ambiguous paths, bad dependencies and unknown fields", () => {
  write({})
  symlinkSync(join(root, "app"), join(root, "alias"))
  for (const bad of [[], [ref("app", "remote", "git")], [...refs, ref("app", "other")], [...refs, ref("other", "alias")]]) {
    expect(() => load({}, bad)).toThrow(/alias|Ambiguous/)
  }
  for (const repo of [{ path: "/x" }, { containerDir: "/tmp" }, { containerDir: "C:\\tmp" }, { dependsOn: ["unknown"] }, { tags: ["!"] }, { prodBranch: "../bad" }, { extra: true }, null]) {
    write(repo)
    expect(() => load()).toThrow(/iolaus.json/)
  }
  write({ dependsOn: ["api"] })
  expect(() => load({}, [ref("app"), ref("api", "api", "git")])).toThrow(/dependsOn/)
  for (const doc of ["{secret", '{"secret":1}', '{"homeRepo":{"repositories":{"app":{},"a\\u0070p":{}}}}', '{"homeRepo":{"repositories":{},"enabled":true}}']) {
    writeFileSync(file, doc)
    expect(() => load()).toThrow(/iolaus.json/)
    expect(() => load()).not.toThrow(/secret/)
  }
})

test("worktrunk cannot exceed global mode", () => {
  write({ worktrunk: "hooks" })
  expect(() => load()).toThrow(/worktrunk/)
  expect(load({ worktrunk: "hooks" }).local).toBe(true)
  write({ worktrunk: "copy-ignored" })
  expect(() => load({ worktrunk: false })).toThrow(/worktrunk/)
  write({ worktrunk: "off" })
  expect(load({ worktrunk: "hooks" }).shadowed).toBe(false)
})

test("bounded regular files only; disabled policy bypasses local reads", () => {
  const target = join(root, "target")
  writeFileSync(target, '{"homeRepo":{"repositories":{}}}')
  for (const link of [symlinkSync, linkSync]) {
    link(target, file)
    expect(() => load()).toThrow(/regular/)
    rmSync(file)
  }
  writeFileSync(file, " ".repeat(256 * 1024 + 1))
  expect(() => load()).toThrow(/256/)
  expect(load(false).local).toBe(false)
  expect(load({ enabled: false }).local).toBe(false)
})
