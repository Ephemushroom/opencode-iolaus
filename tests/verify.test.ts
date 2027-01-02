import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DEFAULT_COMMENT_PATTERN, detectCheckers, loadVerifyConfig, parseVerifyConfig } from "../src/config/verification"
import { externalProjectRoot, filterDiagnostics, mutatedPaths, projectRootForFile, renderReport, scanComments, verify } from "../src/verify/run"
import { registerVerifyHook } from "../src/verify/hook"
import { parseOptions } from "../src/config/options"
import { Effect, Fiber } from "effect"

function project(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "iolaus-verify-"))
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  return dir
}

test("mutated paths come from edit/write inputs and apply_patch headers", () => {
  expect(mutatedPaths({ filePath: "src/a.ts", oldString: "x", newString: "y" }, "/p")).toEqual(["/p/src/a.ts"])
  expect(mutatedPaths({ path: "/p/b.ts", content: "" }, "/p")).toEqual(["/p/b.ts"])
  const patch = "*** Begin Patch\n*** Update File: src/c.ts\n@@\n-a\n+b\n*** Add File: d.md\n+hi\n*** End Patch"
  expect(mutatedPaths({ patchText: patch }, "/p").sort()).toEqual(["/p/d.md", "/p/src/c.ts"])
  expect(mutatedPaths("nope", "/p")).toEqual([])
})

test("top-level patch headers accept indentation without treating context or new content as targets", () => {
  const patchText = ["*** Begin Patch", "  *** Add File: added.ts", "+*** Delete File: noise.ts", "  *** Update File: actual.ts",
    "*** Move to: renamed.ts", "@@", " *** Update File: example.ts", "-old", "+new", "*** End Patch"].join("\r\n")
  expect(mutatedPaths({ patchText }, "/p")).toEqual(["/p/added.ts", "/p/actual.ts", "/p/renamed.ts"])
})

test("native patchText includes both move endpoints, additions and deletions for preflight", () => {
  const patchText = `*** Begin Patch
*** Add File: src/a.ts
+export const a = 1
*** Add File: src/b.ts
+export const b = 2
*** Update File: src/old name.ts
*** Move to: src/new name.ts
@@
-export const value = 1
+export const value = 2
*** Delete File: src/obsolete.ts
*** End Patch`
  expect(mutatedPaths({ patchText }, "/p").sort()).toEqual([
    "/p/src/a.ts", "/p/src/b.ts", "/p/src/new name.ts", "/p/src/obsolete.ts", "/p/src/old name.ts",
  ])
})

test("reference verification accepts in-root dot-prefixed names", () => {
  const directory = project({ "tsconfig.json": "{}", "..notes/file.ts": "" })
  try {
    const root = realpathSync(directory)
    expect(externalProjectRoot(join(root, "..notes/file.ts"), [root])).toBe(root)
    expect(externalProjectRoot(`${root}-outside/file.ts`, [root])).toBeUndefined()
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test("diagnostics are filtered to changed files across tsc and colon formats", () => {
  const out = [
    "src/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.",
    "src/other.ts(1,1): error TS1000: ignored",
    "src/a.ts:9:2 - error lint/x: unused",
    "Found 3 errors.",
  ].join("\n")
  const d = filterDiagnostics(out, "/p", ["/p/src/a.ts"])
  expect(d).toEqual([
    { path: "src/a.ts", line: 3, message: "error TS2322: Type 'string' is not assignable to type 'number'." },
    { path: "src/a.ts", line: 9, message: "error lint/x: unused" },
  ])
})

test("comment scan flags request-explaining comments only", () => {
  const dir = project({ "a.ts": "// added by AI as requested\nconst x = 1 // per user request\n// explains the algorithm\n// wait for the user to confirm\nlet y = 2 // changed as requested by the user\n" })
  const found = scanComments([join(dir, "a.ts")], dir, DEFAULT_COMMENT_PATTERN)
  expect(found.map((d) => d.line)).toEqual([1, 2, 5])
  expect(scanComments([join(dir, "a.ts")], dir, null)).toEqual([])
  rmSync(dir, { recursive: true, force: true })
})

test("diagnostics preserve spaces in relative and absolute paths", () => {
  const directory = "/project with spaces"
  expect(filterDiagnostics([
    "src/my file.ts(3,7): error TS2322: bad type",
    "/project with spaces/src/my file.ts:9:2: unused",
    "src/other file.ts(1,1): error TS1000: ignored",
  ].join("\n"), directory, [join(directory, "src/my file.ts")])).toEqual([
    { path: "src/my file.ts", line: 3, message: "error TS2322: bad type" },
    { path: "src/my file.ts", line: 9, message: "unused" },
  ])
})

test("config: detection, global section, disabled and validation", () => {
  const dir = project({ "tsconfig.json": "{}" })
  expect(detectCheckers(dir)[0]?.argv.slice(1)).toEqual(["--noEmit", "--pretty", "false"])
  writeFileSync(join(dir, "eslint.config.mjs"), "export default []\n")
  const eslintChecker = detectCheckers(dir).find((checker) => checker.name === "eslint")
  expect(eslintChecker?.argv.slice(1)).toEqual(["--format", "json", "."])
  expect(eslintChecker?.format).toBe("json")
  expect(loadVerifyConfig(dir).source).toBe("detected")
  mkdirSync(join(dir, ".iolaus"))
  writeFileSync(join(dir, ".iolaus", "verify.json"), JSON.stringify({ checkers: [{ argv: ["old-check"] }] }))
  expect(loadVerifyConfig(dir).source).toBe("detected")
  const fromFile = loadVerifyConfig(dir, { checkers: [{ argv: ["bun", "run", "lint"] }], timeoutMs: 5000 })
  expect(fromFile.source).toBe("config")
  expect(fromFile.checkers[0]).toEqual({ name: "bun", argv: ["bun", "run", "lint"] })
  expect(fromFile.timeoutMs).toBe(5000)
  expect(loadVerifyConfig(dir, { checkers: [], commentPattern: null }).source).toBe("disabled")
  expect(() => parseVerifyConfig({ checkers: [{ argv: [] }] })).toThrow(/argv/)
  expect(() => parseVerifyConfig({ nope: 1 })).toThrow(/Unknown verify keys/)
  expect(() => parseVerifyConfig({ commentPattern: "(" })).toThrow()
  rmSync(dir, { recursive: true, force: true })
})

test("verify runs a real checker without a shell and reports only changed-file issues", async () => {
  const dir = project({ "src/a.ts": "let n: number = 'x'\n// changed as requested by the user\n", "src/b.ts": "let m: number = 'y'\n" })
  const checker = { name: "fake", argv: ["node", "-e", "console.log('src/a.ts(1,5): error TS2322: bad'); console.log('src/b.ts(1,5): error TS2322: also bad'); process.exit(2)"] }
  const report = await verify({ checkers: [checker], timeoutMs: 10_000, commentPattern: DEFAULT_COMMENT_PATTERN, source: "config" }, dir, [join(dir, "src/a.ts")])
  expect(report.paths).toEqual(["src/a.ts"])
  expect(report.checkers[0].ok).toBe(false)
  expect(report.checkers[0].diagnostics).toEqual([{ path: "src/a.ts", line: 1, message: "error TS2322: bad" }])
  expect(report.comments).toEqual([{ path: "src/a.ts", line: 2, message: expect.stringContaining("comment explains a request") }])
  const text = renderReport(report)
  expect(text).toContain("[iolaus verify] 2 issues")
  expect(text).toContain("fake: src/a.ts:1 error TS2322: bad")
  const missing = await verify({ checkers: [{ name: "gone", argv: ["definitely-not-a-binary-xyz"] }], timeoutMs: 5000, commentPattern: null, source: "config" }, dir, [join(dir, "src/a.ts")])
  expect(missing.checkers[0].error).toMatch(/ENOENT|not found/)
  expect(renderReport({ paths: [], checkers: [], comments: [] })).toBe("")
  rmSync(dir, { recursive: true, force: true })
})

test("hook appends the report to completed mutations only", async () => {
  const dir = project({ "src/a.ts": "// added by AI\n" })
  let handler: ((event: unknown) => Effect.Effect<void>) | undefined
  const traces: unknown[] = []
  await Effect.runPromise(Effect.scoped(registerVerifyHook({ tool: { hook: (_name: string, callback: unknown) => Effect.sync(() => { handler = callback as never; return { dispose: Effect.void } }) } } as never,
    { directory: async () => dir, trace: (event, data) => traces.push({ event, ...data }), config: { checkers: [] } })))
  const event = { id: "call", messageID: "assistant", tool: "edit", status: "completed", sessionID: "ses_1", agent: "sisyphus", codemode: false, input: { filePath: "src/a.ts" }, result: { output: "ok", content: "Edited." } }
  await Effect.runPromise(handler!(event))
  expect(event.result.content).toContain("[iolaus verify] 1 issue")
  expect(event.result.content).toContain("comment-check: src/a.ts:1")
  const read = { ...event, tool: "read", result: { content: "text" } }
  await Effect.runPromise(handler!(read))
  expect(read.result.content).toBe("text")
  const failed = { ...event, status: "error", error: { message: "Edit failed" } }
  await Effect.runPromise(handler!(failed))
  expect(traces.filter((t) => (t as { event: string }).event === "iolaus.verify.ran")).toHaveLength(1)
  rmSync(dir, { recursive: true, force: true })
})

test("verify option accepts boolean or object", () => {
  expect(parseOptions({}).verify).toBe(true)
  expect(parseOptions({ verify: false }).verify).toBe(false)
  expect(parseOptions({ verify: { checkers: [] } }).verify).toEqual({ checkers: [] })
  expect(() => parseOptions({ verify: "yes" })).toThrow(/verify must be/)
})

test("checkers are detected per stack from marker files; every command is read-only", () => {
  const dir = project({ "tsconfig.json": "{}", "biome.json": "{}", "pyproject.toml": "", "Cargo.toml": "", "go.mod": "module x" })
  const names = detectCheckers(dir).map((c) => c.name)
  expect(names).toEqual(["tsc", "biome", "ruff", "cargo", "go vet"])
  for (const c of detectCheckers(dir)) expect(c.argv.join(" ")).not.toMatch(/--fix|--write|--apply/)
  rmSync(dir, { recursive: true, force: true })
  const eslintDir = project({ "eslint.config.js": "" })
  expect(detectCheckers(eslintDir).map((c) => c.name)).toEqual(["eslint"])
  rmSync(eslintDir, { recursive: true, force: true })
  expect(detectCheckers(project({}))).toEqual([])
})

test("location parser accepts tsc, unix, go/cargo relative paths and biome's github reporter", () => {
  const out = [
    "src/a.ts(3,7): error TS2322: bad type",
    "./a.go:9:2: unreachable code",
    "src/main.rs:4:5: error: mismatched types",
    "::error title=lint/suspicious/noDebugger,file=src/a.ts,line=12,endLine=12,col=1,endColumn=9::This is an unexpected use of the debugger statement.",
    "::error title=lint/x,file=src/other.ts,line=1,col=1::ignored",
    "warning: 1 warning emitted",
  ].join("\n")
  const d = filterDiagnostics(out, "/p", ["/p/src/a.ts", "/p/a.go", "/p/src/main.rs"])
  expect(d).toEqual([
    { path: "src/a.ts", line: 3, message: "error TS2322: bad type" },
    { path: "a.go", line: 9, message: "unreachable code" },
    { path: "src/main.rs", line: 4, message: "error: mismatched types" },
    { path: "src/a.ts", line: 12, message: "lint/suspicious/noDebugger: This is an unexpected use of the debugger statement." },
  ])
})

test("json format parses flat arrays, wrapped arrays and eslint's per-file groups", async () => {
  const { filterJsonDiagnostics } = await import("../src/verify/run")
  expect(filterJsonDiagnostics(JSON.stringify([{ file: "src/a.ts", line: 2, message: "m1" }, { path: "src/b.ts", line: 1, message: "other" }]), "/p", ["/p/src/a.ts"]))
    .toEqual([{ path: "src/a.ts", line: 2, message: "m1" }])
  expect(filterJsonDiagnostics(JSON.stringify({ diagnostics: [{ filename: "src/a.ts", location: { row: 7 }, code: "F401" }] }), "/p", ["/p/src/a.ts"]))
    .toEqual([{ path: "src/a.ts", line: 7, message: "F401" }])
  expect(filterJsonDiagnostics(JSON.stringify([{ filePath: "/p/src/a.ts", messages: [{ line: 4, message: "no-unused-vars" }, { line: 9, ruleId: "eqeqeq" }] }]), "/p", ["/p/src/a.ts"]))
    .toEqual([{ path: "src/a.ts", line: 4, message: "no-unused-vars" }, { path: "src/a.ts", line: 9, message: "eqeqeq" }])
  expect(filterJsonDiagnostics("not json", "/p", ["/p/src/a.ts"])).toEqual([])
  expect(() => parseVerifyConfig({ checkers: [{ argv: ["x"], format: "yaml" }] })).toThrow(/format/)
  expect(parseVerifyConfig({ checkers: [{ argv: ["x"], format: "json" }] }).checkers[0].format).toBe("json")
  const dir = project({ "src/a.ts": "x" })
  const report = await verify({ checkers: [{ name: "j", argv: ["node", "-e", `console.log(JSON.stringify([{file:"src/a.ts",line:1,message:"from json"}]))`], format: "json" }], timeoutMs: 10_000, commentPattern: null, source: "config" }, dir, [join(dir, "src/a.ts")])
  expect(report.checkers[0].diagnostics).toEqual([{ path: "src/a.ts", line: 1, message: "from json" }])
  rmSync(dir, { recursive: true, force: true })
})

test("a checker that fails without locating a problem is reported, not passed", async () => {
  const dir = project({ "src/a.ts": "export const a = 1\n" })
  const run = (checker: { name: string; argv: string[]; format?: "json" }) =>
    verify({ checkers: [checker], timeoutMs: 10_000, commentPattern: null, source: "config" }, dir, [join(dir, "src/a.ts")]).then((report) => ({ checker: report.checkers[0], text: renderReport(report) }))
  const script = (body: string) => ["node", "-e", body]

  const broken = await run({ name: "tsc", argv: script(`console.log("error TS5083: Cannot read file 'tsconfig.json'."); process.exit(1)`) })
  expect(broken.checker).toMatchObject({ ok: false, diagnostics: [], error: "exit code 1: error TS5083: Cannot read file 'tsconfig.json'." })
  expect(broken.text).toContain("tsc: check failed (exit code 1: error TS5083: Cannot read file 'tsconfig.json'.)")

  // Problems it located in other files are the project's, not this edit's.
  const elsewhere = await run({ name: "tsc", argv: script(`console.log("src/b.ts(1,5): error TS2322: bad"); process.exit(2)`) })
  expect(elsewhere.checker).toMatchObject({ ok: true, diagnostics: [] })
  expect(elsewhere.checker.error).toBeUndefined()
  expect(elsewhere.text).toBe("")

  const garbled = await run({ name: "lint", format: "json", argv: script(`console.log("Oops, something went wrong")`) })
  expect(garbled.checker).toMatchObject({ ok: false, error: "output is not JSON: Oops, something went wrong" })
  const crashed = await run({ name: "lint", format: "json", argv: script(`console.error("config error"); process.exit(2)`) })
  expect(crashed.checker).toMatchObject({ ok: false, error: "exit code 2: config error" })
  const clean = await run({ name: "lint", format: "json", argv: script(`console.log("[]")`) })
  expect(clean.checker).toMatchObject({ ok: true, diagnostics: [] })
  expect((await run({ name: "lint", format: "json", argv: script("") })).checker.ok).toBe(true)
  rmSync(dir, { recursive: true, force: true })
})

test("JSON checker rejects malformed reports without throwing and keeps unrelated diagnostics clean", async () => {
  const dir = project({ "a.ts": "export {}\n" })
  try {
    const run = (output: string, code = 0) => verify({
      checkers: [{ name: "json", format: "json", argv: ["node", "-e", `process.stdout.write(${JSON.stringify(output)}); process.exit(${code})`] }],
      timeoutMs: 10_000, commentPattern: null, source: "config",
    }, dir, [join(dir, "a.ts")])
    for (const output of ["{broken", "null", "42", '"text"', "{}", '{"results":{}}', "[null]", '[{"filePath":"a.ts","messages":[null]}]', '[{"filePath":" ","messages":[]}]', '[{"file":"a.ts","message":{"toString":null}}]']) {
      const report = await run(output)
      expect(report.checkers[0].ok).toBe(false)
      expect(renderReport(report)).toContain("json: check failed")
    }
    const unrelated = await run('[{"filePath":"other file.ts","messages":[{"line":1,"message":"unrelated"}]}]', 1)
    expect(unrelated.checkers[0]).toMatchObject({ ok: true, diagnostics: [] })
    expect(renderReport(unrelated)).toBe("")
    expect((await run('{"results":[]}')).checkers[0].ok).toBe(true)
    expect((await run('[{"filePath":"a.ts","messages":[]}]')).checkers[0].ok).toBe(true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("checker termination overrides numeric exits and partial unrelated diagnostics", async () => {
  const dir = project({ "a.ts": "export {}\n" })
  try {
    for (const body of [
      `process.on('SIGTERM', () => process.exit(2)); console.log('other.ts(1,1): error: unrelated'); setInterval(() => {}, 1000)`,
      `process.on('SIGTERM', () => process.exit(0)); console.log('other.ts(1,1): error: unrelated'); setInterval(() => {}, 1000)`,
      `console.log('other.ts(1,1): error: unrelated'); process.kill(process.pid, 'SIGTERM')`,
    ]) {
      const report = await verify({
        checkers: [{ name: "terminated", argv: ["node", "-e", body] }], timeoutMs: 250, commentPattern: null, source: "config",
      }, dir, [join(dir, "a.ts")])
      expect(report.checkers[0]).toMatchObject({ ok: false, diagnostics: [], error: expect.any(String) })
      expect(renderReport(report)).toContain("terminated: check failed")
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("timeout kills a checker ignoring TERM within a bounded grace period", async () => {
  const dir = project({ "a.ts": "export {}\n" })
  const ready = join(dir, "ready")
  const stopped = join(dir, "stopped")
  try {
    const started = Date.now()
    const report = await verify({
      checkers: [{ name: "ignores-term", argv: ["node", "-e", `const fs = require('node:fs'); process.on('SIGTERM', () => fs.writeFileSync(${JSON.stringify(stopped)}, 'TERM')); fs.writeFileSync(${JSON.stringify(ready)}, String(process.pid)); setTimeout(() => process.exit(0), 2500)`] }],
      timeoutMs: 250, commentPattern: null, source: "config",
    }, dir, [join(dir, "a.ts")])
    expect(Date.now() - started).toBeLessThan(1200)
    expect(existsSync(stopped)).toBe(true)
    expect(report.checkers[0]).toMatchObject({ ok: false, error: expect.any(String) })
    const pid = Number(readFileSync(ready, "utf8"))
    const deadline = Date.now() + 500
    while (Date.now() < deadline) {
      try { process.kill(pid, 0) } catch { break }
      await new Promise((done) => setTimeout(done, 10))
    }
    expect(() => process.kill(pid, 0)).toThrow()
  } finally {
    if (existsSync(ready)) {
      try { process.kill(Number(readFileSync(ready, "utf8")), "SIGKILL") } catch {}
    }
    rmSync(dir, { recursive: true, force: true })
  }
})

test("abort kills a checker ignoring TERM without waiting for its normal timeout", async () => {
  const dir = project({ "a.ts": "export {}\n" })
  const ready = join(dir, "ready")
  const stopped = join(dir, "stopped")
  const controller = new AbortController()
  const reason = new Error("cancel checker")
  const result = verify({
    checkers: [{ name: "ignores-term", argv: ["node", "-e", `const fs = require('node:fs'); process.on('SIGTERM', () => fs.writeFileSync(${JSON.stringify(stopped)}, 'TERM')); fs.writeFileSync(${JSON.stringify(ready)}, String(process.pid)); setTimeout(() => process.exit(0), 2500)`] }],
    timeoutMs: 10_000, commentPattern: null, source: "config",
  }, dir, [join(dir, "a.ts")], controller.signal).then(() => undefined, (error: unknown) => error)
  try {
    const deadline = Date.now() + 1000
    while (!existsSync(ready) && Date.now() < deadline) await new Promise((done) => setTimeout(done, 10))
    expect(existsSync(ready)).toBe(true)
    const started = Date.now()
    controller.abort(reason)
    expect(await result).toBe(reason)
    expect(Date.now() - started).toBeLessThan(1200)
    expect(existsSync(stopped)).toBe(true)
    const pid = Number(readFileSync(ready, "utf8"))
    const stoppedDeadline = Date.now() + 500
    while (Date.now() < stoppedDeadline) {
      try { process.kill(pid, 0) } catch { break }
      await new Promise((done) => setTimeout(done, 10))
    }
    expect(() => process.kill(pid, 0)).toThrow()
  } finally {
    controller.abort(reason)
    if (existsSync(ready)) {
      try { process.kill(Number(readFileSync(ready, "utf8")), "SIGKILL") } catch {}
    }
    await result
    rmSync(dir, { recursive: true, force: true })
  }
})

test("timeout and abort finish even when an exited checker's descendant holds its pipes", async () => {
  for (const cancel of [false, true]) {
    const dir = project({ "a.ts": "export {}\n" })
    const ready = join(dir, "ready")
    const controller = new AbortController()
    const reason = new Error("cancel inherited pipes")
    const descendant = `require('node:fs').writeFileSync(${JSON.stringify(ready)}, String(process.pid)); setTimeout(() => process.exit(0), 2500)`
    const started = Date.now()
    const result = verify({
      checkers: [{ name: "inherited-pipes", argv: ["node", "-e", `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(descendant)}], {stdio: ['ignore', 'inherit', 'inherit']}); process.exit(0)`] }],
      timeoutMs: cancel ? 10_000 : 250, commentPattern: null, source: "config",
    }, dir, [join(dir, "a.ts")], controller.signal).then((report) => report, (error: unknown) => error)
    try {
      const deadline = Date.now() + 1000
      while (!existsSync(ready) && Date.now() < deadline) await new Promise((done) => setTimeout(done, 10))
      expect(existsSync(ready)).toBe(true)
      if (cancel) controller.abort(reason)
      const outcome = await result
      expect(Date.now() - started).toBeLessThan(1200)
      if (cancel) expect(outcome).toBe(reason)
      else expect(outcome).toMatchObject({ checkers: [{ ok: false, error: expect.any(String) }] })
    } finally {
      controller.abort(reason)
      if (existsSync(ready)) {
        try { process.kill(Number(readFileSync(ready, "utf8")), "SIGKILL") } catch {}
      }
      await result
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

test("interrupting the registered hook stops its checker and suppresses late postprocessing", async () => {
  const dir = project({ "a.ts": "// added by AI\n" })
  let handler!: (event: unknown) => Effect.Effect<void>
  const traces: string[] = []
  const ready = join(dir, "ready")
  const stopped = join(dir, "stopped")
  const body = `const fs = require('node:fs'); process.on('SIGTERM', () => { fs.writeFileSync(${JSON.stringify(stopped)}, 'stopped'); process.exit(2) }); fs.writeFileSync(${JSON.stringify(ready)}, String(process.pid)); console.log('other.ts(1,1): error: unrelated'); setInterval(() => {}, 1000)`
  await Effect.runPromise(Effect.scoped(registerVerifyHook({ tool: { hook: (_name: string, callback: unknown) => Effect.sync(() => { handler = callback as never; return { dispose: Effect.void } }) } } as never,
    { directory: async () => dir, trace: (event) => traces.push(event), config: { checkers: [{ name: "waiting", argv: ["node", "-e", body] }], timeoutMs: 10_000 } })))
  const event = { id: "call", messageID: "assistant", tool: "patch", status: "completed", sessionID: "ses_cancel", agent: "sisyphus", codemode: false, input: { path: "a.ts" }, result: { content: "Edited." } }
  const fiber = Effect.runFork(handler(event))
  const waitFor = async (path: string) => {
    const deadline = Date.now() + 1000
    while (!existsSync(path) && Date.now() < deadline) await new Promise((done) => setTimeout(done, 10))
    expect(existsSync(path)).toBe(true)
  }
  try {
    await waitFor(ready)
    await Effect.runPromise(Fiber.interrupt(fiber))
    await waitFor(stopped)
    await new Promise((done) => setTimeout(done, 50))
    expect(event.result.content).toBe("Edited.")
    expect(traces).toEqual([])
  } finally {
    await Effect.runPromise(Fiber.interrupt(fiber))
    if (existsSync(ready)) {
      try { process.kill(Number(readFileSync(ready, "utf8")), "SIGKILL") } catch {}
    }
    rmSync(dir, { recursive: true, force: true })
  }
})

test("an interrupted hook does not resume after directory lookup finishes", async () => {
  const dir = project({ "a.ts": "// added by AI\n" })
  let handler!: (event: unknown) => Effect.Effect<void>
  let finishDirectory!: (directory: string) => void
  let enteredDirectory!: () => void
  const entered = new Promise<void>((done) => { enteredDirectory = done })
  const directory = new Promise<string>((done) => { finishDirectory = done })
  const traces: string[] = []
  await Effect.runPromise(Effect.scoped(registerVerifyHook({ tool: { hook: (_name: string, callback: unknown) => Effect.sync(() => { handler = callback as never; return { dispose: Effect.void } }) } } as never,
    { directory: () => { enteredDirectory(); return directory }, trace: (event) => traces.push(event), config: { checkers: [] } })))
  const event = { id: "call", messageID: "assistant", tool: "write", status: "completed", sessionID: "ses_lookup", agent: "sisyphus", codemode: false, input: { path: "a.ts" }, result: { content: "Written." } }
  const fiber = Effect.runFork(handler(event))
  try {
    await entered
    await Effect.runPromise(Fiber.interrupt(fiber))
    finishDirectory(dir)
    await new Promise((done) => setTimeout(done, 20))
    expect(event.result.content).toBe("Written.")
    expect(traces).toEqual([])
  } finally {
    finishDirectory(dir)
    await Effect.runPromise(Fiber.interrupt(fiber))
    rmSync(dir, { recursive: true, force: true })
  }
})

test("verify refuses an already cancelled signal before accessing checker configuration", async () => {
  const controller = new AbortController()
  const reason = new Error("verification cancelled")
  controller.abort(reason)
  await expect(verify({
    get checkers(): never { throw new Error("checker configuration accessed after cancellation") },
    timeoutMs: 1000, commentPattern: "(", source: "config",
  }, "/p", [], controller.signal)).rejects.toBe(reason)
})

test("ESLint JSON checker handles clean exit, per-file diagnostics, and exit-2 tool failures", async () => {
  const dir = project({
    "eslint.config.mjs": "export default []\n",
    "a.ts": "const x = 1\n",
    "mock-eslint.mjs": `
const mode = process.env.MOCK_ESLINT_MODE
if (mode === "clean") {
  console.log(JSON.stringify([{ filePath: process.cwd() + "/a.ts", messages: [], errorCount: 0 }]))
  process.exit(0)
}
if (mode === "diag") {
  console.log(JSON.stringify([{ filePath: process.cwd() + "/a.ts", messages: [{ line: 1, message: "'x' is assigned a value but never used.", ruleId: "no-unused-vars" }], errorCount: 1 }]))
  process.exit(1)
}
console.error("Oops! Something went wrong!")
process.exit(2)
`,
  })
  try {
    const checker = { name: "eslint", argv: [process.execPath, join(dir, "mock-eslint.mjs")], extensions: [".ts"], format: "json" as const }
    const cfg = { checkers: [checker], timeoutMs: 5000, commentPattern: null, source: "config" as const }
    process.env.MOCK_ESLINT_MODE = "clean"
    const clean = await verify(cfg, dir, [join(dir, "a.ts")])
    expect(clean.checkers[0]?.ok).toBe(true)
    expect(clean.checkers[0]?.diagnostics).toEqual([])
    process.env.MOCK_ESLINT_MODE = "diag"
    const diag = await verify(cfg, dir, [join(dir, "a.ts")])
    expect(diag.checkers[0]?.ok).toBe(false)
    expect(diag.checkers[0]?.error).toBeUndefined()
    expect(diag.checkers[0]?.diagnostics).toEqual([{ path: "a.ts", line: 1, message: "'x' is assigned a value but never used." }])
    process.env.MOCK_ESLINT_MODE = "crash"
    const crash = await verify(cfg, dir, [join(dir, "a.ts")])
    expect(crash.checkers[0]?.ok).toBe(false)
    expect(crash.checkers[0]?.diagnostics).toEqual([])
    expect(crash.checkers[0]?.error).toContain("exit code 2")
  } finally {
    delete process.env.MOCK_ESLINT_MODE
    rmSync(dir, { recursive: true, force: true })
  }
})

test("project roots use the nearest checker marker without crossing the reference boundary", () => {
  const dir = project({ "tsconfig.json": "{}", "repo/packages/ui/biome.jsonc": "{}", "repo/packages/ui/src/a.ts": "", "repo/docs/note.md": "" })
  try {
    const root = join(dir, "repo")
    expect(projectRootForFile(join(root, "packages/ui/src/a.ts"), root)).toBe(join(root, "packages/ui"))
    expect(projectRootForFile(join(root, "docs/note.md"), root)).toBe(root)
    const markers = ["tsconfig.json", "biome.json", "biome.jsonc", "eslint.config.js", "eslint.config.mjs", "eslint.config.cjs", "eslint.config.ts", ".eslintrc.json", ".eslintrc.cjs", ".eslintrc.js", ".eslintrc", "pyproject.toml", "ruff.toml", ".ruff.toml", "setup.py", "requirements.txt", "Cargo.toml", "go.mod"]
    for (const marker of markers) {
      const path = join(root, "docs", marker)
      writeFileSync(path, "{}")
      expect(projectRootForFile(join(root, "docs/note.md"), root)).toBe(join(root, "docs"))
      rmSync(path)
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("external project roots canonicalize references, reject symlink escapes and unrelated files", () => {
  const dir = realpathSync(project({ "ref/tsconfig.json": "{}", "ref/src/a.ts": "", "ref-other/a.ts": "", "unrelated/a.ts": "" }))
  try {
    const root = join(dir, "ref")
    symlinkSync(root, join(dir, "alias"))
    symlinkSync(join(dir, "unrelated"), join(root, "escape"))
    expect(externalProjectRoot(join(dir, "alias/src/a.ts"), [root])).toBe(root)
    expect(externalProjectRoot(join(root, "src/a.ts"), [join(dir, "alias")])).toBe(root)
    expect(externalProjectRoot(join(root, "escape/a.ts"), [root])).toBeUndefined()
    expect(externalProjectRoot(join(dir, "ref-other/a.ts"), [root])).toBeUndefined()
    expect(externalProjectRoot(join(root, "src/a.ts"), [])).toBeUndefined()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("external worktrees use their own checkout boundary, not the reference checkout", () => {
  const dir = realpathSync(project({ "reference/tsconfig.json": "{}", "reference/packages/lib/biome.json": "{}", "reference/packages/lib/a.ts": "" }))
  const reference = join(dir, "reference"), worktree = join(dir, "worktree"), unrelated = join(dir, "unrelated")
  const git = (directory: string, ...args: string[]) => execFileSync("git", args, { cwd: directory, stdio: "pipe" })
  try {
    git(reference, "init")
    git(reference, "add", ".")
    git(reference, "-c", "user.name=QA", "-c", "user.email=qa@example.test", "-c", "commit.gpgsign=false", "commit", "-m", "fixture")
    git(reference, "worktree", "add", "--detach", worktree)
    mkdirSync(unrelated)
    git(unrelated, "init")
    writeFileSync(join(unrelated, "a.ts"), "")
    expect(externalProjectRoot(join(worktree, "packages/lib/a.ts"), [reference])).toBe(join(worktree, "packages/lib"))
    expect(externalProjectRoot(join(worktree, "root.ts"), [reference])).toBe(worktree)
    expect(externalProjectRoot(join(unrelated, "a.ts"), [reference])).toBeUndefined()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("hook groups multi-root edits and reports external diagnostics with their repo paths", async () => {
  const dir = realpathSync(project({
    "home/a.ts": "", "home/nested/tsconfig.json": "{}", "home/nested/a.ts": "", "first/tsconfig.json": "{}", "first/a.ts": "",
    "second/packages/lib/biome.json": "{}", "second/packages/lib/a.ts": "", "unrelated/a.ts": "",
  }))
  let handler!: (event: unknown) => Effect.Effect<void>
  const traces: Record<string, unknown>[] = []
  const home = join(dir, "home")
  const first = join(dir, "first"), second = join(dir, "second/packages/lib")
  const script = "console.log('a.ts:1:1: cwd=' + process.cwd()); console.log('other.ts:1:1: unrelated'); process.exit(1)"
  try {
    await Effect.runPromise(Effect.scoped(registerVerifyHook({ tool: { hook: (_name: string, callback: unknown) => Effect.sync(() => { handler = callback as never; return { dispose: Effect.void } }) } } as never, {
      directory: async () => home, roots: async () => [first, join(dir, "second")],
      config: { checkers: [{ name: "probe", argv: ["node", "-e", script] }], commentPattern: null },
      trace: (event, data) => traces.push({ event, ...data }),
    })))
    const event = { tool: "patch", status: "completed", sessionID: "s", agent: "worker", input: { paths: [join(home, "a.ts"), join(home, "nested/a.ts"), join(first, "a.ts"), join(second, "a.ts"), join(dir, "unrelated/a.ts")] }, result: { content: "Edited." } }
    await Effect.runPromise(handler(event))
    expect(traces.filter((entry) => entry.event === "iolaus.verify.ran").map((entry) => entry.directory)).toEqual([home, first, second])
    expect(event.result.content).toContain(`probe: a.ts:1 cwd=${home}`)
    for (const root of [first, second]) expect(event.result.content).toContain(`${join(root, "a.ts")}:1 cwd=${root}`)
    expect(event.result.content).not.toContain("other.ts")
    expect(event.result.content).not.toContain("unrelated/a.ts")
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("hook detects checkers per external root and keeps local checks when reference lookup fails", async () => {
  const dir = realpathSync(project({ "home/a.ts": "// added by AI\n", "ref/tsconfig.json": "{}", "ref/a.ts": "let value: number = 'bad'\n" }))
  const home = join(dir, "home"), reference = join(dir, "ref")
  mkdirSync(join(reference, "node_modules/.bin"), { recursive: true })
  symlinkSync(join(process.cwd(), "node_modules/.bin/tsc"), join(reference, "node_modules/.bin/tsc"))
  let handler!: (event: unknown) => Effect.Effect<void>
  let fail = false
  let lookups = 0
  try {
    await Effect.runPromise(Effect.scoped(registerVerifyHook({ tool: { hook: (_name: string, callback: unknown) => Effect.sync(() => { handler = callback as never; return { dispose: Effect.void } }) } } as never, {
      directory: async () => home, roots: async () => { lookups++; if (fail) throw new Error("unavailable"); return [reference] },
    })))
    const make = (paths: string[]) => ({ tool: "edit", status: "completed", sessionID: "s", agent: "worker", input: { paths }, result: { content: [] as unknown[] } })
    const mixed = make([join(home, "a.ts"), join(reference, "a.ts")])
    await Effect.runPromise(handler(mixed))
    expect(JSON.stringify(mixed.result.content)).toContain("TS2322")
    expect(JSON.stringify(mixed.result.content)).toContain(join(reference, "a.ts"))
    fail = true
    const failed = make(mixed.input.paths)
    await Effect.runPromise(handler(failed))
    expect(JSON.stringify(failed.result.content)).toContain("comment-check: a.ts:1")
    expect(JSON.stringify(failed.result.content)).not.toContain("TS2322")
    await Effect.runPromise(handler(make([join(home, "a.ts")])))
    expect(lookups).toBe(2)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("local monorepo edits use nearest checker roots and hoisted binaries, with repo-relative reports", async () => {
  const directory = realpathSync(project({
    "tsconfig.json": '{"compilerOptions":{"types":[]},"include":["root.ts"]}',
    "root.ts": "export const root = 1\n",
    "packages/sub/tsconfig.json": '{"compilerOptions":{"types":[]},"include":["src/*.ts"]}',
    "packages/sub/src/a.ts": 'export const value: number = "bad"\n',
    "packages/other/tsconfig.json": '{"compilerOptions":{"types":[]},"include":["a.ts"]}',
    "packages/other/a.ts": 'export const other: number = "bad"\n',
  }))
  const traces: Record<string, unknown>[] = []
  let handler!: (event: unknown) => Effect.Effect<void>
  try {
    mkdirSync(join(directory, "node_modules/.bin"), { recursive: true })
    symlinkSync(join(process.cwd(), "node_modules/.bin/tsc"), join(directory, "node_modules/.bin/tsc"))
    const sub = join(directory, "packages/sub")
    expect(detectCheckers(sub, directory)[0].argv[0]).toBe(join(directory, "node_modules/.bin/tsc"))
    expect(detectCheckers(sub)[0].argv[0]).toBe("tsc")
    await Effect.runPromise(Effect.scoped(registerVerifyHook({ tool: { hook: (_name: string, callback: unknown) => Effect.sync(() => { handler = callback as never; return { dispose: Effect.void } }) } } as never, {
      directory: async () => directory, trace: (_event, data) => traces.push(data),
    })))
    const event = { tool: "patch", status: "completed", sessionID: "s", agent: "worker", input: { paths: ["root.ts", "packages/sub/src/a.ts", "packages/other/a.ts"] }, result: { content: "Edited." } }
    await Effect.runPromise(handler(event))
    expect(traces.map((entry) => entry.directory)).toEqual([directory, sub, join(directory, "packages/other")])
    expect(event.result.content).toContain("tsc (packages/sub): packages/sub/src/a.ts:1 error TS2322")
    expect(event.result.content).toContain("tsc (packages/other): packages/other/a.ts:1 error TS2322")
    expect(event.result.content).not.toContain(directory)
    symlinkSync(join(process.cwd(), "node_modules/.bin/tsc"), join(sub, "own-tsc"))
    mkdirSync(join(sub, "node_modules/.bin"), { recursive: true })
    symlinkSync(join(sub, "own-tsc"), join(sub, "node_modules/.bin/tsc"))
    expect(detectCheckers(sub, directory)[0].argv[0]).toBe(join(sub, "node_modules/.bin/tsc"))
  } finally { rmSync(directory, { recursive: true, force: true }) }
})
