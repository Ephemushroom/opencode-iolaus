import { afterEach, expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parseOptions } from "../src/config/options"
import { hydrateWorktree, resolveEffectiveWorktrunkMode, resolveWorktrunkBinary, summarizeHydration, type WorktreeHydrationResult } from "../src/homerepo/worktrunk"

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
const defaults = { mode: "copy-ignored" as const, requireInclude: true, timeoutMs: 60_000 }
const counts = { outcome: "copied", files: 42, bytes: 2048, reflinked: 42, written: 0 }
test("repository tags and dependency selectors are strict bounded lists", () => {
  const parse = (fields: object) => parseOptions({ homeRepo: { homes: [{ root: process.cwd(), repositories: [{ path: ".", ...fields }] }] } }).homeRepo.repositories[0]
  expect(Object.keys(parse({})).sort()).toEqual(["homeRoot", "repoRoot"])
  const tags = ["Core", "api.v1", "svc_2-1"], dependsOn = ["shared", "../my repo", "/repos/shared"]
  expect(parse({ tags, dependsOn })).toMatchObject({ tags, dependsOn })
  for (const invalid of ["tag", null, [""], [" a"], ["a\n"], ["x,y"], ["a", "a"], ["é"], ["a".repeat(33)], Array.from({ length: 17 }, (_, i) => String(i))]) expect(() => parse({ tags: invalid })).toThrow()
  for (const invalid of [null, [""], [" "], [12], ["x\x7f"], ["x", "x"], Array.from({ length: 33 }, (_, i) => String(i))]) expect(() => parse({ dependsOn: invalid })).toThrow()
})
function fixture(body = `console.log(${JSON.stringify(JSON.stringify(counts))})`) {
  const parent = join(process.cwd(), ".iolaus/evidence")
  mkdirSync(parent, { recursive: true })
  const root = mkdtempSync(join(parent, "worktrunk-unit-")); roots.push(root)
  const path = join(root, "wt")
  writeFileSync(path, `#!${process.execPath}\n${body}\n`); chmodSync(path, 0o755)
  return { root, binary: { path, version: "0.40.0", supportsCopyIgnoredJson: true } }
}

test("worktrunk defaults, shorthands, object settings and repository modes", () => {
  expect(parseOptions({}).homeRepo.worktrunk).toEqual(defaults)
  expect(parseOptions({ homeRepo: false }).homeRepo.worktrunk.mode).toBe("off")
  for (const value of [undefined, false, "off", "copy-ignored", "hooks", {}]) {
    const mode = value === false ? "off" : typeof value === "string" ? value : "copy-ignored"
    expect(parseOptions({ homeRepo: { worktrunk: value } }).homeRepo.worktrunk).toMatchObject({ ...defaults, mode })
  }
  expect(parseOptions({ homeRepo: { worktrunk: { mode: "hooks", requireInclude: false, timeoutMs: 1000 } } }).homeRepo.worktrunk).toEqual({ mode: "hooks", requireInclude: false, timeoutMs: 1000 })
  for (const worktrunk of [false, "off", "copy-ignored", "hooks"] as const) {
    const config = parseOptions({ homeRepo: { homes: [{ root: process.cwd(), repositories: [{ path: ".", worktrunk }] }] } }).homeRepo
    expect(config.repositories[0].worktrunk).toBe(worktrunk)
    expect(resolveEffectiveWorktrunkMode(config.worktrunk, config.repositories[0])).toBe(worktrunk === false ? "off" : worktrunk)
  }
  expect(resolveEffectiveWorktrunkMode(defaults)).toBe("copy-ignored")
})

test("worktrunk rejects invalid values and unknown keys", () => {
  for (const worktrunk of [true, null, [], 1, "yes", { mode: false }, { mode: null }, { extra: true }, { requireInclude: 1 }, { requireInclude: null },
    ...[null, "1000", 999, 300001, 1000.5, NaN, Infinity].map((timeoutMs) => ({ timeoutMs }))])
    expect(() => parseOptions({ homeRepo: { worktrunk } })).toThrow()
  for (const worktrunk of [true, null, {}, [], 1, "bad"])
    expect(() => parseOptions({ homeRepo: { homes: [{ root: process.cwd(), repositories: [{ path: ".", worktrunk }] }] } })).toThrow()
  expect(parseOptions({ homeRepo: { worktrunk: { timeoutMs: 300000 } } }).homeRepo.worktrunk.timeoutMs).toBe(300000)
})

test("dual probe checks identity and flags, override wins, PATH directories work", () => {
  const valid = fixture(`console.log(process.argv[2] === '--version' ? 'wt 0.40.0' : '--require-include --format <FORMAT>')`)
  expect(resolveWorktrunkBinary({ env: { IOLAUS_WT_BIN: valid.binary.path } }).binary).toEqual(valid.binary)
  expect(resolveWorktrunkBinary({ env: { PATH: valid.root }, directories: [valid.root] }).binary).toEqual(valid.binary)
  expect(resolveWorktrunkBinary({ env: { IOLAUS_WT_BIN: join(valid.root, "missing") }, directories: [valid.root] }).reason).toBe("not_found")
  expect(resolveWorktrunkBinary({ enabled: false })).toEqual({ reason: "disabled" })
  for (const body of [`console.log('Windows Terminal 1.0.0')`, `console.log('wt 1.0.0')`, `console.log(process.argv[2] === '--version' ? 'worktrunk 1.2.3' : '--format')`, `process.exit(2)`]) {
    const invalid = fixture(body)
    expect(resolveWorktrunkBinary({ env: { IOLAUS_WT_BIN: invalid.binary.path } }).reason).toBe("incompatible")
  }
  const unrelated = fixture(`console.log('unrelated 1.2.3')`)
  expect(resolveWorktrunkBinary({ directories: [unrelated.root, valid.root], env: {} }).binary).toEqual(valid.binary)
})

test("copy uses target cwd, safe argv/environment and emits compact trace", () => {
  const f = fixture(`const fs = require('node:fs'); fs.writeFileSync('invocation.json', JSON.stringify({args:process.argv.slice(2), cwd:process.cwd(), prompt:process.env.GIT_TERMINAL_PROMPT, color:process.env.NO_COLOR})); console.log(${JSON.stringify(JSON.stringify(counts))})`)
  const events: unknown[] = []
  const result = hydrateWorktree({ ...f, config: defaults, targetPath: f.root, trace: (event, data) => events.push({ event, data }) })
  expect(result).toMatchObject({ status: "ok", copyIgnored: counts })
  expect(JSON.parse(readFileSync(join(f.root, "invocation.json"), "utf8"))).toEqual({ args: ["step", "copy-ignored", "--require-include", "--format=json"], cwd: f.root, prompt: "0", color: "1" })
  expect(events).toMatchObject([{ event: "iolaus.homerepo.hydrated", data: { status: "ok", targetPath: f.root } }])
  expect(summarizeHydration(result)).toEqual({ provider: "worktrunk", status: "ok", files: 42, reflinked: 42 })
})

test("required-include no-op, disabled and unavailable hydration stay quiet", () => {
  const f = fixture(`console.log(JSON.stringify({outcome:'copied',files:0,bytes:0,reflinked:0,written:0,reason:'require-include-no-worktreeinclude'}))`)
  const result = hydrateWorktree({ ...f, config: defaults, targetPath: f.root })
  expect(result.copyIgnored?.reason).toBe("require-include-no-worktreeinclude")
  expect(summarizeHydration(result)).toBeUndefined()
  expect(hydrateWorktree({ ...f, config: defaults, repoConfig: { worktrunk: false }, targetPath: f.root })).toMatchObject({ status: "skipped", reason: "disabled" })
  expect(hydrateWorktree({ config: defaults, targetPath: f.root })).toMatchObject({ status: "skipped", reason: "not_found" })
  expect(summarizeHydration({ provider: "worktrunk", status: "skipped", durationMs: 0 })).toBeUndefined()
})

test("hooks execute in order without approval bypass, errors become warnings", () => {
  for (const denied of [false, true]) {
    const f = fixture(`const fs=require('node:fs'); fs.appendFileSync('calls',process.argv.slice(2).join(' ')+'\\n'); if(process.argv[2]==='step') console.log(${JSON.stringify(JSON.stringify(counts))}); else if(${denied} && process.argv[3]==='pre-start') { console.error('Cannot prompt for approval in non-interactive environment'); process.exit(1) }`)
    const result = hydrateWorktree({ ...f, config: { ...defaults, mode: "hooks", requireInclude: false }, targetPath: f.root })
    expect(result.status).toBe(denied ? "partial" : "ok")
    expect(result.hooks?.preStart?.ok).toBe(!denied)
    expect(result.hooks?.postStart?.ok).toBe(true)
    expect(readFileSync(join(f.root, "calls"), "utf8")).toBe("step copy-ignored --format=json\nhook pre-start\nhook post-start --foreground\n")
    expect(summarizeHydration(result)?.hooks).toBe(denied ? "partial" : "ok")
  }
})

test("timeout, malformed JSON, invalid counts and nonzero exits are non-fatal", () => {
  for (const body of [`while(true){}`, `console.log('not json')`, `console.log('{}')`, `console.log(${JSON.stringify(JSON.stringify({ ...counts, files: -1 }))})`, `console.error('copy failed'); process.exit(1)`]) {
    const f = fixture(body)
    const result = hydrateWorktree({ ...f, config: { ...defaults, timeoutMs: 1000 }, targetPath: f.root, trace: () => { throw new Error("trace failure") } })
    expect(result.status).toBe("failed")
    expect(result.copyIgnored?.error).toBeTruthy()
    expect(summarizeHydration(result)?.status).toBe("failed")
    expect(result.durationMs).toBeLessThan(4000)
  }
  const f = fixture(`console.log(${JSON.stringify(JSON.stringify(counts))}); console.error('partial copy'); process.exit(1)`)
  expect(hydrateWorktree({ ...f, config: defaults, targetPath: f.root })).toMatchObject({ status: "partial", copyIgnored: { outcome: "failed", files: 42, error: "partial copy" } })
}, 10000)

test("hydration timeout stays bounded when wt ignores SIGTERM", () => {
  const f = fixture(`process.on('SIGTERM', () => {}); setTimeout(() => process.exit(0), 7000)`)
  const started = Date.now()
  const result = hydrateWorktree({ ...f, config: { ...defaults, timeoutMs: 1000 }, targetPath: f.root })
  expect(result.status).toBe("failed")
  expect(result.copyIgnored?.error).toContain("ETIMEDOUT")
  expect(Date.now() - started).toBeLessThan(4000)
}, 10000)

test("binary probe timeout stays bounded when wt ignores SIGTERM", () => {
  const f = fixture(`process.on('SIGTERM', () => {}); setTimeout(() => process.exit(0), 9000)`)
  const started = Date.now()
  expect(resolveWorktrunkBinary({ env: { IOLAUS_WT_BIN: f.binary.path } })).toMatchObject({ reason: "incompatible", candidate: f.binary.path })
  expect(Date.now() - started).toBeLessThan(8000)
}, 12000)

test("summaries retain hooks and warnings but omit undefined properties and clean no-ops", () => {
  const result: WorktreeHydrationResult = { provider: "worktrunk", status: "ok", durationMs: 1, hooks: { preStart: { ok: true } } }
  expect(summarizeHydration(result)).toEqual({ provider: "worktrunk", status: "ok", hooks: "ok" })
  expect(summarizeHydration({ ...result, hooks: undefined })).toBeUndefined()
  expect(summarizeHydration({ ...result, status: "failed", hooks: { preStart: { ok: false, error: "unapproved" } } })).toEqual({ provider: "worktrunk", status: "failed", hooks: "failed", error: "unapproved" })
})
