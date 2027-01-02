import { afterEach, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Agent } from "@opencode/plugin"
import { executeRewrite, executeScan, normalizeMatch, rewriteInputSchema, scanInputSchema } from "@iolaus/ast-grep-core"
import { Effect } from "effect"
import type { AgentEditor } from "@opencode/plugin/effect/agent"
import { resolveAstGrepBinary } from "../src/ast-grep/binary"
import { blockedResources, evaluate, wildcardMatch, type PermissionRule } from "../src/ast-grep/permissions"
import { AST_GREP_NAMESPACE, createAstGrepTools, type AstGrepHost } from "../src/ast-grep/tools"
import { parseOptions } from "../src/config/options"
import { registerAgents } from "../src/host/registration"
import { agentPermissionRules } from "../src/host/permissions"
import { plannerWritable } from "../src/roles/guard"
import { agentID } from "../src/prompts/catalog"
import { ALL_LANES } from "./lanes"

const sgPath = resolveAstGrepBinary()
const withSg = test.skipIf(sgPath === undefined)
const replacement = { pattern: "console.log($A)", rewrite: "logger.info($A)", language: "typescript" }
const fixedRule = "id: no-console\nlanguage: typescript\nrule:\n  pattern: console.log($A)\nfix: logger.info($A)\n"
let directory: string | undefined
afterEach(() => { if (directory) rmSync(directory, { recursive: true, force: true }); directory = undefined })

const ALLOW_ALL: PermissionRule[] = [{ action: "*", resource: "*", effect: "allow" }]
const PLANNER: PermissionRule[] = [
  ...ALLOW_ALL,
  { action: "edit", resource: "*", effect: "deny" },
  { action: "edit", resource: ".iolaus/plans/*", effect: "allow" },
]

function project(): string {
  directory = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-ast-grep-")))
  mkdirSync(join(directory, "src"))
  mkdirSync(join(directory, ".iolaus", "plans"), { recursive: true })
  writeFileSync(join(directory, "src", "a.ts"), "console.log(add(1, 2))\nconsole.log(\"héllo\")\nconst x = 1\n")
  writeFileSync(join(directory, ".iolaus", "plans", "p.ts"), "console.log(plan)\n")
  return directory
}

function tools(root: string, rules: readonly PermissionRule[], references?: AstGrepHost["references"]) {
  const calls: Record<string, unknown>[] = []
  const list = createAstGrepTools(sgPath ?? "ast-grep", { directory: async () => root, permissions: async () => ({ rules }), references, trace: (_event, data) => calls.push(data) })
  const byName = Object.fromEntries(list.map((tool) => [tool.name, tool]))
  const context = { sessionID: "ses_test", agent: "iolaus-test", messageID: "msg", id: "call", signal: new AbortController().signal, progress: async () => {} }
  const call = async (name: string, input: Record<string, unknown>) => ((await byName[name]!.execute(input as never, context as never)) as { output: Record<string, any> }).output
  return { list, call, calls }
}

test("permission evaluation mirrors the host: last match wins, no match asks, trailing ' *' is optional", () => {
  expect(wildcardMatch(".iolaus/plans/p.ts", ".iolaus/plans/*")).toBe(true)
  expect(wildcardMatch("src/a.ts", ".iolaus/plans/*")).toBe(false)
  expect(wildcardMatch("git", "git *")).toBe(true)
  expect(wildcardMatch("src\\a.ts", "src/*")).toBe(true)
  expect(evaluate("edit", "src/a.ts", PLANNER)).toBe("deny")
  expect(evaluate("edit", ".iolaus/plans/p.ts", PLANNER)).toBe("allow")
  expect(evaluate("edit", "src/a.ts", [])).toBe("ask")
  expect(blockedResources("edit", ["src/a.ts", ".iolaus/plans/p.ts"], PLANNER)).toEqual(["src/a.ts"])
  expect(blockedResources("edit", ["x"], [{ action: "edit", resource: "*", effect: "ask" }])).toEqual(["x"])
})

test("planner checks see literal POSIX filenames even when a match resembles a Windows path", () => {
  const point = { line: 0, column: 0 }
  const range = { start: point, end: point, byteOffset: { start: 0, end: 0 } }
  const file = String.raw`C:\docs\adr\example.ts`
  const match = normalizeMatch({ file, range }, "/project")
  expect(match.path).toBe(file)
  if (process.platform !== "win32") expect(plannerWritable("/project", match.path)).toBe(false)
  expect(normalizeMatch({ file, range }, "C:\\docs").path).toBe("adr/example.ts")
})

test("AST tools are discoverable on demand without changing read and edit permissions", () => {
  const { list } = tools("/tmp", ALLOW_ALL)
  const options = Object.fromEntries(list.map((tool) => [tool.name, tool.options]))
  expect(Object.keys(options).sort()).toEqual(["rewrite", "scan", "search"])
  for (const [name, option] of Object.entries(options)) {
    expect(option?.namespace).toBe(AST_GREP_NAMESPACE)
    expect(option?.pinned).not.toBe(true)
    expect(option?.permission).toBe(name === "rewrite" ? "edit" : "grep")
  }
  for (const tool of list) expect((tool.output as { required?: string[] }).required).toEqual(["ok"])
})

test("legacy apply requests fail before any process or reference lookup, even without ast-grep", async () => {
  const root = project(), fake = join(root, "probe")
  writeFileSync(fake, '#!/bin/sh\nprintf "%s\\n" "$@" >> invoked\n')
  chmodSync(fake, 0o755)
  const seen: Record<string, unknown>[] = []
  let lookups = 0
  const list = createAstGrepTools(fake, {
    directory: async () => root, permissions: async () => ({ rules: ALLOW_ALL }),
    references: async () => { lookups++; return [] }, trace: (_, event) => seen.push(event),
  })
  const context = { sessionID: "s", agent: "sisyphus", signal: new AbortController().signal } as never
  const search = list.find(t => t.name === "search")!
  // Search has never had an apply option, so even a stale client must not trigger a lookup.
  expect(await search.execute({ reference: "unknown", apply: true } as never, context)).toMatchObject({
    output: { ok: false, error: { code: "INVALID_ARGUMENT", message: expect.stringContaining("apply") } },
  })
  for (const [name, args, execute, schema] of [
    ["rewrite", replacement, executeRewrite, rewriteInputSchema],
    ["scan", { inlineRules: fixedRule }, executeScan, scanInputSchema],
    ["scan", { ruleFile: "not-found.yml" }, executeScan, scanInputSchema],
  ] as const) {
    const tool = list.find(t => t.name === name)!
    for (const apply of [true, "true", "false", 1, null]) {
      const input = { ...args, paths: ["src"], apply }
      const code = apply === true ? "PREVIEW_ONLY" : "INVALID_ARGUMENT"
      const expected = { ok: false, kind: name, error: { code, phase: "preflight", retryable: false } }
      const result = await execute({ ...input, workdir: root }, fake)
      expect(result).toMatchObject(expected)
      if (!result.ok && apply === true) expect(result.error.message).toMatch(/re-read.*native edit/i)
      expect(() => schema.parse(input)).toThrow()
      for (const reference of [undefined, "unknown"]) {
        expect(await tool.execute({ ...input, reference } as never, context)).toMatchObject({ output: expected })
        expect(seen.at(-1)).toMatchObject({ tool: name, code, ok: false, applied: false })
      }
    }
  }
  expect(lookups).toBe(0)
  expect(existsSync(join(root, "invoked"))).toBe(false)
})

test("both previews run one JSON pass with paths kept separate from options", async () => {
  const root = project(), fake = join(root, "probe")
  writeFileSync(fake, '#!/bin/sh\nprintf "%s\\n" "$@" > args\necho invoked >> calls\n')
  chmodSync(fake, 0o755)
  for (const [args, execute] of [[replacement, executeRewrite], [{ inlineRules: fixedRule }, executeScan]] as const) {
    const result = await execute({ ...args, paths: ["-unusual.ts"], workdir: root, apply: false }, fake)
    expect(result).toMatchObject({ ok: true, applied: false, application: { requested: false, performed: false, secondPassExitCode: null } })
    const argv = readFileSync(join(root, "args"), "utf8").trimEnd().split("\n")
    expect(argv).toContain("--json=stream")
    expect(argv).not.toContain("--update-all")
    expect(argv).not.toContain("-U")
    expect(argv.slice(-2)).toEqual(["--", "-unusual.ts"])
  }
  expect(readFileSync(join(root, "calls"), "utf8")).toBe("invoked\ninvoked\n")
})

test("dot-prefixed targets retain ast-grep's stricter external-directory policy", async () => {
  const { call } = tools("/project", [...ALLOW_ALL, { action: "external_directory", resource: "*", effect: "ask" }])
  const result = await call("search", { pattern: "value", language: "typescript", paths: ["..notes/file.ts"] })
  expect(result.ok).toBe(false)
  expect(result.error.message).toContain("external_directory")
})

withSg("search returns structured, session-relative matches with metavariables", async () => {
  const root = project()
  const { call, calls } = tools(root, ALLOW_ALL)
  const result = await call("search", { pattern: "console.log($A)", language: "typescript", paths: ["src"] })
  expect(result.ok).toBe(true)
  expect(result.workdir).toBe(root)
  expect(result.matches.map((m: any) => [m.path, m.range.start.line, m.metavariables.single.A])).toEqual([["src/a.ts", 1, "add(1, 2)"], ["src/a.ts", 2, "\"héllo\""]])
  expect(result.counts.totalMatches).toBe(2)
  const limited = await call("search", { pattern: "console.log($A)", language: "typescript", paths: ["src"], maxMatches: 1 })
  expect(limited.truncation).toMatchObject({ truncated: true, reason: "match_limit" })
  expect(limited.counts.totalMatches).toBeNull()
  expect(calls.at(-1)).toMatchObject({ tool: "search", ok: true, truncated: true })
})

withSg("search rejects regex-shaped patterns before spawning and reports schema errors as payloads", async () => {
  const root = project()
  const { call } = tools(root, ALLOW_ALL)
  const hinted = await call("search", { pattern: "console\\.log\\(.*\\)", language: "typescript", paths: ["src"] })
  expect(hinted.ok).toBe(false)
  expect(hinted.error.code).toBe("PATTERN_HINT_REJECTED")
  expect(hinted.error.phase).toBe("preflight")
  const schema = await call("search", { pattern: "x", language: "cobol", paths: ["src"] })
  expect(schema).toMatchObject({ ok: false, error: { code: "INVALID_ARGUMENT" } })
})

withSg("workdir is fixed and paths outside the session need an external_directory allow", async () => {
  const root = project()
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-ast-grep-outside-")))
  writeFileSync(join(outside, "b.ts"), "console.log(1)\n")
  try {
    const denied = tools(root, [...ALLOW_ALL, { action: "external_directory", resource: "*", effect: "ask" }])
    expect(await denied.call("search", { pattern: "console.log($A)", language: "typescript", paths: ["src"], workdir: "/" })).toMatchObject({ ok: false, error: { code: "INVALID_ARGUMENT" } })
    const blocked = await denied.call("search", { pattern: "console.log($A)", language: "typescript", paths: [outside] })
    expect(blocked.ok).toBe(false)
    expect(blocked.error.message).toContain("external_directory")
    const allowed = tools(root, [...ALLOW_ALL, { action: "external_directory", resource: "*", effect: "ask" }, { action: "external_directory", resource: `${outside}*`, effect: "allow" }])
    const hit = await allowed.call("search", { pattern: "console.log($A)", language: "typescript", paths: [outside] })
    expect(hit.ok).toBe(true)
    expect(hit.matches).toHaveLength(1)
  } finally {
    rmSync(outside, { recursive: true, force: true })
  }
})

withSg("even an authorized writer gets only previews, including truncated and empty results", async () => {
  const root = project()
  const file = join(root, "src", "a.ts")
  const before = readFileSync(file)
  writeFileSync(join(root, "rule.yml"), fixedRule)
  writeFileSync(join(root, "empty.ts"), "const untouched = true\n")
  const { call, calls } = tools(root, ALLOW_ALL)
  for (const [name, args] of [["rewrite", replacement], ["scan", { inlineRules: fixedRule }], ["scan", { ruleFile: "rule.yml" }]] as const) {
    const input = { ...args, paths: ["src"] }
    const preview = await call(name, input)
    expect(preview).toMatchObject({ ok: true, applied: false, counts: { plannedMatches: 2, plannedFiles: 1 } })
    expect(preview.matches[0]).toMatchObject({ path: "src/a.ts", range: { start: { line: 1 } }, replacement: "logger.info(add(1, 2))" })
    if (name === "scan") expect(preview.matches[0].rule.ruleId).toBe("no-console")
    const limited = await call(name, { ...input, apply: false, maxMatches: 1 })
    expect(limited).toMatchObject({ ok: true, applied: false, truncation: { truncated: true, reason: "match_limit" } })
    expect(calls.at(-1)).toMatchObject({ tool: name, ok: true, applied: false, truncated: true })
    const empty = { ...args, paths: ["empty.ts"] }
    expect(await call(name, empty)).toMatchObject({ ok: true, applied: false, matches: [] })
    for (const request of [input, { ...input, maxMatches: 1 }, empty]) {
      expect(await call(name, { ...request, apply: true })).toMatchObject({ ok: false, error: { code: "PREVIEW_ONLY" } })
    }
    expect(readFileSync(file)).toEqual(before)
    expect(readFileSync(join(root, "empty.ts"), "utf8")).toBe("const untouched = true\n")
  }
})

withSg("planner globs cannot authorize a reference or symlink outside the session", async () => {
  const root = project(), home = join(root, "home")
  const rules = [...ALLOW_ALL, ...agentPermissionRules("prometheus")]
  for (const dir of [root, home]) {
    mkdirSync(join(dir, "docs/adr"), { recursive: true })
    writeFileSync(join(dir, "docs/adr/example.ts"), "console.log(1)\n")
  }
  symlinkSync(join(root, "docs/adr"), join(home, "docs/adr/external"))
  expect(plannerWritable(home, "docs/adr/external/new.md")).toBe(false)
  const list = createAstGrepTools(sgPath!, {
    directory: async () => home, permissions: async () => ({ rules }),
    references: async () => [{ name: "external", path: root, source: { type: "local" } }],
  })
  const context = { sessionID: "ses_test", agent: "prometheus", signal: new AbortController().signal }
  const file = "docs/adr/example.ts"
  const rewrite = { pattern: "console.log($A)", rewrite: "logger.info($A)", language: "typescript" }
  const scan = { inlineRules: "id: console\nlanguage: typescript\nrule:\n  pattern: console.log($A)\nfix: logger.info($A)\n" }
  for (const [name, args] of [["rewrite", rewrite], ["scan", scan]] as const) {
    const tool = list.find((item) => item.name === name)!
    const call = (input: object) => tool.execute({ ...args, paths: [file], ...input } as never, context as never)
    expect(await call({ reference: "external" })).toMatchObject({ output: { ok: true, applied: false } })
    expect(await call({ reference: "external", apply: true })).toMatchObject({ output: { ok: false, error: { code: "PREVIEW_ONLY" } } })
    expect(await call({ paths: ["docs/adr/external/example.ts"], apply: true })).toMatchObject({ output: { ok: false, error: { code: "PREVIEW_ONLY" } } })
    expect(readFileSync(join(root, file), "utf8")).toBe("console.log(1)\n")
    expect(await call({ apply: true })).toMatchObject({ output: { ok: false, error: { code: "PREVIEW_ONLY" } } })
    expect(readFileSync(join(home, file), "utf8")).toBe("console.log(1)\n")
  }
})

withSg("rewrite rejects replacements that reference unbound metavariables", async () => {
  const root = project()
  const result = await tools(root, ALLOW_ALL).call("rewrite", { ...replacement, rewrite: "logger.info($B)", paths: ["src"] })
  expect(result).toMatchObject({ ok: false, error: { code: "REWRITE_UNBOUND_METAVARIABLE" } })
})

test("preview scope checks include the rule file and the matched paths", async () => {
  const root = project()
  const { call } = tools(root, [...ALLOW_ALL, { action: "external_directory", resource: "*", effect: "deny" }])
  const blocked = { ok: false, error: { message: expect.stringContaining("external_directory") } }
  expect(await call("rewrite", { ...replacement, paths: ["../other"] })).toMatchObject(blocked)
  expect(await call("scan", { inlineRules: fixedRule, paths: ["../other"] })).toMatchObject(blocked)
  expect(await call("scan", { ruleFile: "../external.yml", paths: ["src"] })).toMatchObject(blocked)
})

test("binary resolution requires a candidate that answers --version as ast-grep", () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-ast-grep-bin-"))
  const fake = join(directory, "ast-grep")
  writeFileSync(fake, "#!/bin/sh\necho not-it 1.0\n")
  chmodSync(fake, 0o755)
  expect(resolveAstGrepBinary({ env: { IOLAUS_AST_GREP_BIN: fake } })).toBeUndefined()
  expect(resolveAstGrepBinary({ env: { PATH: directory }, directories: [directory] })).toBeUndefined()
  expect(resolveAstGrepBinary({ env: { IOLAUS_AST_GREP_BIN: join(directory, "missing") } })).toBeUndefined()
  if (sgPath) expect(resolveAstGrepBinary({ env: { IOLAUS_AST_GREP_BIN: sgPath } })).toBe(sgPath)
})

withSg("local and git references allow scoped reads and previews only", async () => {
  const root = project(), home = join(root, "home")
  mkdirSync(home)
  const references: NonNullable<AstGrepHost["references"]> = async () => [
    { name: "repo", path: root, source: { type: "local" } },
    { name: "git", path: root, source: { type: "git" } },
  ]
  const rules: PermissionRule[] = [...ALLOW_ALL, { action: "external_directory", resource: "*", effect: "deny" }]
  const worker = tools(home, rules, references)
  const input = { reference: "repo", pattern: "console.log($A)", language: "typescript", paths: ["src"] }
  expect(await worker.call("search", input)).toMatchObject({ ok: true, workdir: root, counts: { totalMatches: 2 } })
  for (const reference of ["", " ", 42, "unknown"]) expect(await worker.call("search", { ...input, reference })).toMatchObject({ ok: false })
  expect(await tools(home, rules).call("search", input)).toMatchObject({ ok: false })
  expect(await worker.call("search", { ...input, paths: ["../"] })).toMatchObject({ ok: false, error: { message: expect.stringContaining("external_directory") } })
  const rewrite = { ...input, rewrite: "logger.info($A)" }
  const scan = { reference: "repo", inlineRules: "id: console\nlanguage: typescript\nrule:\n  pattern: console.log($A)\nfix: logger.info($A)\n", paths: ["src"] }
  expect(await worker.call("search", { ...input, reference: "git" })).toMatchObject({ ok: true })
  for (const [name, args] of [["rewrite", rewrite], ["scan", scan]] as const) {
    expect(await worker.call(name, { ...args, reference: "git" })).toMatchObject({ ok: true, applied: false })
    expect(await worker.call(name, { ...args, reference: "git", apply: true })).toMatchObject({ ok: false, error: { code: "PREVIEW_ONLY" } })
    expect(await tools(home, [...PLANNER, rules[1]], references).call(name, { ...args, paths: [".iolaus/plans"], includeHidden: true, apply: true })).toMatchObject({ ok: false, error: { code: "PREVIEW_ONLY" } })
  }
  expect(readFileSync(join(root, ".iolaus/plans/p.ts"), "utf8")).toBe("console.log(plan)\n")
  expect(await worker.call("rewrite", { ...rewrite, apply: true })).toMatchObject({ ok: false, error: { code: "PREVIEW_ONLY" } })
})

test("astGrep option is a boolean and read-only specialists may reach Code Mode", async () => {
  expect(parseOptions({}).astGrep).toBe(true)
  expect(parseOptions({ astGrep: false }).astGrep).toBe(false)
  expect(() => parseOptions({ astGrep: "no" })).toThrow()
  const agents = new Map<string, ReturnType<AgentEditor["list"]>[number]>()
  const editor: AgentEditor = {
    list: () => [...agents.values()], get: (id) => agents.get(id), default: () => undefined, remove: (id) => { agents.delete(id) },
    update: (id, update) => { const value = agents.get(id) ?? Agent.Info.default(Agent.ID.make(id)); update(value); agents.set(id, value) },
  }
  await Effect.runPromise(Effect.scoped(registerAgents({ agent: { transform: (run) => Effect.sync(() => { run(editor); return { dispose: Effect.void } }) } }, parseOptions({}), ALL_LANES)))
  const explore = agents.get(agentID("explore"))!.permissions as PermissionRule[]
  expect(evaluate("execute", "*", explore)).toBe("allow")
  expect(evaluate("grep", "*", explore)).toBe("allow")
  expect(evaluate("edit", "*", explore)).toBe("deny")
  expect(evaluate("shell", "*", explore)).toBe("allow")
})
