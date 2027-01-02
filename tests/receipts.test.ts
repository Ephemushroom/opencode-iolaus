import { afterEach, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { Effect } from "effect"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openDatabase } from "../src/state/database"
import { parseOptions } from "../src/config/options"
import { registerVerifyHook } from "../src/verify/hook"
import { mutatedPaths } from "../src/verify/run"
import { createAstGrepTools } from "../src/ast-grep/tools"
import { resolveAstGrepBinary } from "../src/ast-grep/binary"
import {
  ReceiptStore, buildClaimReceiptNudge, classifyShellCommand, detectPassedClaims, evaluateReceipts,
  registerCommandReceiptHook, shellCommandSucceeded, type ReceiptEntry, type ReceiptRecord,
} from "../src/dag/receipts"

const directories: string[] = []
const stores: ReceiptStore[] = []
afterEach(() => {
  for (const store of stores.splice(0)) store.close()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})
function project(): string {
  const directory = mkdtempSync(join(tmpdir(), "iolaus-receipts-"))
  directories.push(directory)
  return directory
}
function ledger(path = join(project(), "iolaus.db")): ReceiptStore {
  const store = new ReceiptStore(path)
  stores.push(store)
  return store
}
function record(id: number, kind: ReceiptRecord["kind"], category: string, extra: Partial<ReceiptRecord> = {}): ReceiptRecord {
  return { id, sessionID: "s", messageID: "m", callID: `call-${id}`, kind, category, summary: '["/p/a.ts"]', ok: true, issueCount: 0, createdAt: Date.now(), ...extra }
}
function hookHost() {
  let handler!: (event: unknown) => Effect.Effect<void>
  const ctx = { tool: { hook: (_name: string, callback: unknown) => Effect.sync(() => { handler = callback as typeof handler; return { dispose: Effect.void } }) } }
  return { ctx: ctx as unknown as Parameters<typeof registerVerifyHook>[0], run: (event: unknown) => Effect.runPromise(handler(event)) }
}

test("legacy databases gain receipts and their index without changing old data or positional inserts", () => {
  const path = join(project(), "legacy.db")
  const raw = new Database(path)
  raw.exec("CREATE TABLE session_state (session_id TEXT NOT NULL, kind TEXT NOT NULL, value_json TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(session_id, kind)); INSERT INTO session_state VALUES ('old', 'goal', '{}', 1)")
  const db = openDatabase(path)
  expect(db.query("SELECT * FROM session_state").all()).toEqual([{ session_id: "old", kind: "goal", value_json: "{}", updated_at: 1 }])
  expect(db.query("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'session_receipts_session'").get()).toEqual({ name: "session_receipts_session" })
  raw.exec("INSERT INTO session_state VALUES ('new', 'goal', '{}', 2)")
  db.close()
  raw.close()
  const store = ledger(path)
  store.record(record(1, "mutation", "patch"))
  expect(store.listAfter("s", 0)).toHaveLength(1)
})

test("receipt storage is idempotent, bounded, shared, chronological and session/watermark scoped", () => {
  const path = join(project(), "iolaus.db")
  const store = ledger(path), other = ledger(path)
  expect(store.latestID("s")).toBe(0)
  const first = store.record(record(1, "mutation", "patch"))
  expect(other.latestID("s")).toBe(first)
  expect(other.record(record(1, "mutation", "patch", { summary: "duplicate ignored" }))).toBe(first)
  const foreign = other.record(record(2, "command", "build", { sessionID: "other" }))
  const next = store.record(record(3, "command", "test", { summary: "x".repeat(400) }))
  expect(next).toBeGreaterThan(foreign)
  expect(other.listAfter("s", first)).toEqual([{ ...record(3, "command", "test"), id: next, summary: "x".repeat(200), createdAt: expect.any(Number) }])
  expect(other.listAfter("s", next)).toEqual([])
  expect(other.listAfter("other", first).map((entry) => entry.id)).toEqual([foreign])
  expect(other.listAfter("s", 0).map((entry) => entry.id)).toEqual([first, next])
})

test("old receipts are pruned explicitly and opportunistically on open", () => {
  const path = join(project(), "iolaus.db")
  const store = ledger(path)
  store.record(record(1, "mutation", "patch", { createdAt: 1 }))
  store.record(record(2, "command", "test"))
  const other = ledger(path)
  expect(other.listAfter("s", 0).map((entry) => entry.kind)).toEqual(["command"])
  other.pruneOlderThan(Date.now() + 1)
  expect(store.listAfter("s", 0)).toEqual([])
  expect(store.record(record(3, "mutation", "patch"))).toBeGreaterThan(2)
})

test.each([
  ["test", ["bun test tests/a.test.ts", "/opt/homebrew/bin/bun test", "npm test", "npm run test", "pnpm test", "yarn test:unit", "npx vitest run", "bunx jest", "pytest -q", "python3 -m pytest", "cargo test", "go test ./...", "node --test", "CI=1 bun test"]],
  ["typecheck", ["tsc --noEmit", "./node_modules/.bin/tsc --pretty false --noEmit", "bun run typecheck", "pnpm typecheck", "typecheck", "mypy .", "pyright", "cargo check"]],
  ["build", ["bun run build", "npm run build", "pnpm build", "cargo build", "go build", "vite build", "bun run check:package", "build"]],
  ["lint", ["eslint .", "pnpm exec eslint .", "biome lint .", "biome check .", "ruff check .", "cargo clippy", "clippy", "golangci-lint run", "npm run lint"]],
] as const)("classifies %s commands", (category, commands) => {
  for (const command of commands) expect(classifyShellCommand(command)).toBe(category)
})

test.each(["ls", "git status", "cat tests/a.ts", "echo bun test", "echo 'tests passed'", "cat build", "npm install", "tsc --version", "biome format .", "bun test || true", "false && bun test", "bun test; true", "echo $(bun test)", "bun test --help", "pytest --collect-only", "jest --listTests"])("does not classify non-checks or ambiguous compound commands: %s", (command) => {
  expect(classifyShellCommand(command)).toBeUndefined()
})

test("command success checks tool status, nested metadata, output, signals and background results", () => {
  for (const result of [undefined, { output: "ok" }, { metadata: { exitCode: 0 } }, { output: "Exit code: 0" }]) expect(shellCommandSucceeded("completed", result)).toBe(true)
  for (const result of [
    { metadata: { exitCode: 1 } }, { output: { metadata: { exit_code: "2" } } }, { metadata: { exit: 1 } },
    { content: [{ type: "text", text: "Process exited with code 1" }] }, { output: "exit status -1" },
    { output: '{"exitCode": 1}' }, { output: "Exit code: 0\ncommand timed out" },
    { metadata: { signal: "SIGTERM" } }, { output: "Command still running" }, { output: { status: "running" } },
  ]) expect(shellCommandSucceeded("completed", result)).toBe(false)
  for (const status of ["error", "running", "cancelled"]) expect(shellCommandSucceeded(status, { metadata: { exitCode: 0 } })).toBe(false)
})

test.each([
  ["All 42 tests passed.", ["test"]], ["Tests passing", ["test"]], ["Tests are clean", ["test"]],
  ["**typecheck**: clean; `tsc --noEmit`: 0 errors", ["typecheck"]],
  ["Build succeeded. Lint passed. 0 lint errors.", ["build", "lint"]],
  ["测试全部通过；单测通过。类型检查通过。构建成功。代码检查通过", ["test", "typecheck", "build", "lint"]],
  ["tests passed\ntypecheck passes\nbuild clean\nlinter clean", ["test", "typecheck", "build", "lint"]],
] as const)("extracts explicit passing claims: %s", (text, expected) => expect(detectPassedClaims(text)).toEqual(expected))

test.each([
  "Did not run tests", "Not verified: tests passed", "Unable to run tests; build failed", "tests failed", "tests skipped", "No tests passed",
  "I didn't run tests, so I cannot claim tests passed", "Tests should pass", "If tests pass, ship it", "Tests passed?", "Build will succeed",
  "未运行测试", "未验证：测试通过", "测试失败", "跳过测试，不能说测试通过", "类型检查未通过", "无法验证构建成功", "预计测试通过",
  "Checks are available via bun test", "tests passed, but not verified after the edit",
])("ignores negated, future and disclaimer contexts: %s", (text) => expect(detectPassedClaims(text)).toEqual([]))

test("no mutation never blocks, even with unsupported claims", () => {
  expect(evaluateReceipts([], "tests passed")).toEqual({ status: "clean", mutatedFiles: [], checksPassed: [] })
  expect(evaluateReceipts([record(1, "command", "test")], "build succeeded", 1)).toEqual({ status: "clean", mutatedFiles: [], checksPassed: ["test"], nudges: 1 })
})

test("a post-edit passing test is verified; an unsupported or stale claim is unverified", () => {
  const edited = record(1, "mutation", "patch"), tested = record(2, "command", "test")
  expect(evaluateReceipts([edited, tested], "Tests passed")).toEqual({ status: "verified", mutatedFiles: ["/p/a.ts"], checksPassed: ["test"] })
  expect(evaluateReceipts([edited], "Tests passed")).toMatchObject({ status: "unverified", unverifiedClaims: ["test"] })
  expect(evaluateReceipts([edited, tested, record(3, "mutation", "edit")], "Tests passed")).toMatchObject({ status: "unverified", checksPassed: [], unverifiedClaims: ["test"] })
  expect(evaluateReceipts([tested, edited], "Tests passed").status).toBe("verified")
  expect(evaluateReceipts([edited, { ...tested, ok: false }], "Tests passed").status).toBe("unverified")
  expect(evaluateReceipts([edited], "Did not run tests").status).toBe("verified")
})

test("latest verification resolves re-edits without hiding failures from other checkers or files", () => {
  const edited = record(1, "mutation", "patch", { summary: '["/p/a.ts","/p/b.ts"]' })
  const failed = record(2, "verify", "tsc", { ok: false, issueCount: 2, summary: edited.summary })
  expect(evaluateReceipts([edited, failed], "")).toMatchObject({
    status: "unverified",
    unresolvedVerifyIssues: 2,
    unresolvedVerifyDetails: [{ checker: "tsc", kind: "issues", count: 2 }],
  })
  const reedited = record(3, "mutation", "edit"), passed = record(4, "verify", "tsc")
  expect(evaluateReceipts([edited, failed, reedited, passed], "typecheck passed")).toMatchObject({
    status: "unverified",
    unresolvedVerifyIssues: 2,
    unresolvedVerifyDetails: [{ checker: "tsc", kind: "issues", count: 2 }],
  })
  expect(evaluateReceipts([edited, failed, reedited, { ...passed, summary: edited.summary }], "typecheck passed")).toEqual({ status: "verified", mutatedFiles: ["/p/a.ts", "/p/b.ts"], checksPassed: ["typecheck"] })
  const lint = record(5, "verify", "eslint", { ok: false, issueCount: 1 })
  expect(evaluateReceipts([edited, failed, reedited, passed, lint, record(6, "command", "typecheck")], "")).toMatchObject({
    status: "unverified",
    unresolvedVerifyIssues: 1,
    unresolvedVerifyDetails: [{ checker: "eslint", kind: "issues", count: 1 }],
  })
  expect(evaluateReceipts([edited, failed, reedited, passed, lint, record(6, "command", "typecheck"), record(7, "command", "lint")], "").status).toBe("verified")
})

test.each(["tsc", "cargo", "eslint", "biome", "ruff"])("clean verify %s satisfies its check category", (category) => {
  const typecheck = category === "tsc" || category === "cargo"
  const records = [record(1, "mutation", "patch"), record(2, "verify", category)]
  expect(evaluateReceipts(records, typecheck ? "typecheck clean" : "lint clean").status).toBe("verified")
  expect(evaluateReceipts(records, "tests passed").unverifiedClaims).toEqual(["test"])
})

test("failed checker execution without diagnostics still remains unresolved and nudges explain the gaps", () => {
  const summary = evaluateReceipts([record(1, "mutation", "patch"), record(2, "verify", "tsc", { ok: false })], "Tests passed", 2)
  expect(summary).toMatchObject({
    status: "unverified",
    unresolvedVerifyIssues: 1,
    unresolvedVerifyDetails: [{ checker: "tsc", kind: "failed", count: 1 }],
    unverifiedClaims: ["test"],
    nudges: 2,
  })
  const grouped = evaluateReceipts([
    record(1, "mutation", "edit", { summary: '["/p/a.ts"]' }),
    record(2, "verify", "eslint", { ok: false, issueCount: 0, summary: '["/p/a.ts"]' }),
    record(3, "mutation", "edit", { summary: '["/p/b.ts"]' }),
    record(4, "verify", "eslint", { ok: false, issueCount: 0, summary: '["/p/b.ts"]' }),
    record(5, "verify", "tsc", { ok: false, issueCount: 3, summary: '["/p/b.ts"]' }),
  ], "")
  expect(grouped).toMatchObject({
    status: "unverified",
    unresolvedVerifyIssues: 5,
    unresolvedVerifyDetails: [
      { checker: "eslint", kind: "failed", count: 2 },
      { checker: "tsc", kind: "issues", count: 3 },
    ],
  })
  const nudge = buildClaimReceiptNudge(summary)
  expect(nudge).toContain("<iolaus-claim-receipt>")
  expect(nudge).toContain("test")
  expect(nudge).toContain("1 verify issue(s)")
})

test("file checkers cannot establish a pass for an unchecked external path", () => {
  const changes = record(1, "mutation", "patch", { summary: '["/p/a.ts","/other/b.ts"]' })
  const local = record(2, "verify", "tsc")
  const external = record(3, "verify", "tsc", { summary: '["/other/b.ts"]' })
  expect(evaluateReceipts([changes, local], "typecheck passed")).toMatchObject({ status: "unverified", checksPassed: [] })
  expect(evaluateReceipts([changes, local, external], "typecheck passed")).toMatchObject({ status: "verified", checksPassed: ["typecheck"] })
  expect(evaluateReceipts([changes, local, record(3, "command", "typecheck")], "typecheck passed").status).toBe("verified")
})

test("truncated path summaries retain known paths and never discard an unresolved checker failure", () => {
  const prefix = `/p/${"long/".repeat(42)}`
  const summary = JSON.stringify(["/p/a.ts", `${prefix}failed.ts`]).slice(0, 200)
  const other = JSON.stringify(["/p/a.ts", `${prefix}passed.ts`]).slice(0, 200)
  expect(other).toBe(summary)
  const edited = record(1, "mutation", "patch", { summary })
  const failed = record(2, "verify", "tsc", { summary, ok: false, issueCount: 2 })
  const partial = evaluateReceipts([edited, failed, record(3, "verify", "tsc")], "")
  expect(partial).toMatchObject({ status: "unverified", mutatedFiles: ["/p/a.ts"], unresolvedVerifyIssues: 2 })
  const collision = evaluateReceipts([edited, failed, record(3, "verify", "tsc", { summary: other })], "typecheck passed")
  expect(collision).toMatchObject({ status: "unverified", unresolvedVerifyIssues: 2, checksPassed: [], unverifiedClaims: ["typecheck"] })
  // A truncated name can itself end in a closing bracket. Only a complete path list proves scope.
  const cut = JSON.stringify(["/p/a.ts", "x".repeat(187) + "]file.ts"]).slice(0, 200)
  expect(cut).toEndWith("]")
  expect(evaluateReceipts([record(1, "mutation", "patch"), record(2, "verify", "tsc", { summary: cut })], "typecheck passed").status).toBe("unverified")
  expect(evaluateReceipts([edited, record(2, "verify", "tsc")], "typecheck passed").status).toBe("unverified")
  const hiddenFailure = record(2, "verify", "eslint", { summary: '["/p/not-in-visible-prefix.ts"]', ok: false })
  expect(evaluateReceipts([edited, hiddenFailure], "").unresolvedVerifyIssues).toBe(1)
  expect(evaluateReceipts([edited, failed, record(3, "command", "typecheck")], "").status).toBe("verified")
})

test("claimReceipt defaults, shorthands and objects are strictly validated", () => {
  expect(parseOptions({}).claimReceipt).toEqual({ mode: "nudge", maxNudges: 1 })
  expect(parseOptions({ claimReceipt: false }).claimReceipt).toEqual({ mode: "off", maxNudges: 1 })
  for (const mode of ["off", "shadow", "nudge"] as const) expect(parseOptions({ claimReceipt: mode }).claimReceipt).toEqual({ mode, maxNudges: 1 })
  expect(parseOptions({ claimReceipt: {} }).claimReceipt).toEqual({ mode: "nudge", maxNudges: 1 })
  expect(parseOptions({ claimReceipt: { mode: "shadow", maxNudges: 2 } }).claimReceipt).toEqual({ mode: "shadow", maxNudges: 2 })
  for (const value of [true, null, [], "yes", 2, { mode: null }, { mode: "yes" }, { other: 1 }, { maxNudges: 0 }, { maxNudges: 3 }, { maxNudges: 1.5 }, { maxNudges: "1" }, { maxNudges: null }]) {
    expect(() => parseOptions({ claimReceipt: value })).toThrow(/claimReceipt/)
  }
})

test("verify hook emits mutation and every checker receipt, including failed checks and disabled verification", async () => {
  const directory = project(), host = hookHost(), entries: ReceiptEntry[] = []
  writeFileSync(join(directory, "a.ts"), "export {}")
  await Effect.runPromise(Effect.scoped(registerVerifyHook(host.ctx, {
    directory: async () => directory, onReceipt: (entry) => entries.push(entry),
    config: { commentPattern: null, checkers: [
      { name: "tsc", argv: ["node", "-e", ""] },
      { name: "eslint", argv: ["node", "-e", "console.log('a.ts:1:1: bad'); process.exit(1)"] },
    ] },
  })))
  const event = { tool: "patch", status: "completed", sessionID: "s", messageID: "m", id: "call", agent: "quick", input: { path: "a.ts" }, result: { content: "Edited" } }
  await host.run(event)
  expect(entries.map(({ kind, category, ok, issueCount = 0 }) => ({ kind, category, ok, issueCount }))).toEqual([
    { kind: "mutation", category: "patch", ok: true, issueCount: 0 },
    { kind: "verify", category: "tsc", ok: true, issueCount: 0 },
    { kind: "verify", category: "eslint", ok: false, issueCount: 1 },
  ])
  for (const entry of entries) expect(JSON.parse(entry.summary)).toEqual([join(directory, "a.ts")])
  expect(entries[0]).toMatchObject({ sessionID: "s", messageID: "m", callID: "call" })
  expect(event.result.content).toContain("eslint: a.ts:1")
  await host.run({ ...event, status: "error" })
  await host.run({ ...event, tool: "read" })
  expect(entries).toHaveLength(3)
  await Effect.runPromise(Effect.scoped(registerVerifyHook(host.ctx, { directory: async () => directory, onReceipt: (entry) => entries.push(entry), config: { checkers: [], commentPattern: null } })))
  for (const tool of ["edit", "write", "patch", "apply_patch"]) await host.run({ ...event, tool })
  expect(entries.slice(3).map((entry) => entry.kind)).toEqual(["mutation", "mutation", "mutation", "mutation"])
  expect(mutatedPaths({ patchText: "*** Delete File: a.ts" }, directory)).toEqual([join(directory, "a.ts")])
})

test("patch and apply_patch record one move mutation but check only the surviving target", async () => {
  const directory = project(), host = hookHost(), entries: ReceiptEntry[] = []
  writeFileSync(join(directory, "new.ts"), "export const n = 2")
  await Effect.runPromise(Effect.scoped(registerVerifyHook(host.ctx, {
    directory: async () => directory, onReceipt: (entry) => entries.push(entry),
    config: { commentPattern: null, checkers: [{ name: "tsc", argv: ["node", "-e", ""] }] },
  })))
  const patchText = `*** Begin Patch
*** Update File: old.ts
*** Move to: new.ts
@@
-export const n = 1
+export const n = 2
*** End Patch`
  for (const tool of ["patch", "apply_patch"]) {
    entries.length = 0
    await host.run({ tool, status: "completed", sessionID: "s", id: tool, agent: "quick", input: { patchText }, result: {} })
    expect(entries).toMatchObject([
      { kind: "mutation", category: tool, ok: true, callID: tool },
      { kind: "verify", category: "tsc", ok: true },
    ])
    const paths = [join(directory, "old.ts"), join(directory, "new.ts")]
    expect(entries[0]!.summary).toBe(JSON.stringify(paths).slice(0, 200))
    expect(entries[1]!.summary).toBe(JSON.stringify([paths[1]]))
  }
})

test("delete-only and unregistered external patches record mutations without checker receipts", async () => {
  const directory = project(), external = join(project(), "other.ts")
  const host = hookHost(), entries: ReceiptEntry[] = []
  writeFileSync(external, "export {}")
  await Effect.runPromise(Effect.scoped(registerVerifyHook(host.ctx, {
    directory: async () => directory, roots: async () => [], onReceipt: (entry) => entries.push(entry),
    config: { commentPattern: null, checkers: [{ name: "tsc", argv: ["node", "-e", ""] }] },
  })))
  for (const [id, body] of [["delete", "*** Delete File: gone.ts"], ["external", `*** Add File: ${external}\n+export {}`]]) {
    const patchText = `*** Begin Patch\n${body}\n*** End Patch`
    await host.run({ tool: "patch", status: "completed", sessionID: "s", id, agent: "quick", input: { patchText }, result: {} })
  }
  expect(entries).toMatchObject([
    { kind: "mutation", callID: "delete", ok: true, summary: JSON.stringify([join(directory, "gone.ts")]) },
    { kind: "mutation", callID: "external", ok: true, summary: JSON.stringify([external]) },
  ])
})

test("receipt callback failures never skip verification diagnostics or fail completed tools", async () => {
  const directory = project(), host = hookHost()
  writeFileSync(join(directory, "a.ts"), "export {}")
  await Effect.runPromise(Effect.scoped(registerVerifyHook(host.ctx, {
    directory: async () => directory, onReceipt: () => { throw new Error("database closed") },
    config: { commentPattern: null, checkers: [{ name: "tsc", argv: ["node", "-e", "console.log('a.ts:1:1: bad'); process.exit(1)"] }] },
  })))
  const event = { tool: "edit", status: "completed", sessionID: "s", agent: "quick", input: { path: "a.ts" }, result: { content: "Edited" } }
  await host.run(event)
  expect(event.result.content).toContain("tsc: a.ts:1")
})

test("command hook records matched checks only and survives SQLite or trace failures", async () => {
  const store = ledger(), host = hookHost()
  await Effect.runPromise(Effect.scoped(registerCommandReceiptHook(host.ctx, store)))
  const event = { id: "call", messageID: "m", sessionID: "s", tool: "shell", status: "completed", input: { command: "bun test" }, result: { metadata: { exitCode: 0 } } }
  await host.run(event)
  await host.run({ ...event, id: "fail", tool: "bash", result: { metadata: { exitCode: 1 } } })
  await host.run({ ...event, id: "error", status: "error" })
  await host.run({ ...event, input: { command: "git status" } })
  await host.run({ ...event, tool: "read" })
  expect(store.listAfter("s", 0).map((entry) => [entry.category, entry.ok])).toEqual([["test", true], ["test", false], ["test", false]])
  await Effect.runPromise(Effect.scoped(registerCommandReceiptHook(host.ctx, { record: () => { throw new Error("closed") } }, () => { throw new Error("trace unavailable") })))
  await host.run(event)
})

const sg = resolveAstGrepBinary()
test.skipIf(!sg)("ast-grep emits mutations only for applied rewrites and isolates receipt failures", async () => {
  const directory = project(), events: unknown[] = []
  const file = join(directory, "a.ts")
  writeFileSync(file, "console.log(1)\nconsole.log(2)\n")
  let fail = false
  const tools = createAstGrepTools(sg!, { directory: async () => directory, permissions: async () => ({ rules: [{ action: "*", resource: "*", effect: "allow" }] }),
    onMutation: (event) => { events.push(event); if (fail) throw new Error("closed") } })
  const rewrite = tools.find((tool) => tool.name === "rewrite")!
  const input = { pattern: "console.log($ARG)", rewrite: "console.info($ARG)", language: "typescript", paths: ["a.ts"] }
  const context = { sessionID: "s", messageID: "m", id: "c", agent: "quick", signal: new AbortController().signal, progress: async () => {} }
  await rewrite.execute(input as never, context as never)
  expect(events).toEqual([])
  fail = true
  await rewrite.execute({ ...input, apply: true } as never, context as never)
  expect(events).toEqual([{ sessionID: "s", messageID: "m", callID: "c", tool: "ast_grep.rewrite", paths: [file] }])
  expect(readFileSync(file, "utf8")).toBe("console.info(1)\nconsole.info(2)\n")
})
