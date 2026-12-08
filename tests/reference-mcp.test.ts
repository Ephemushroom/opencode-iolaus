import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { Effect, Queue, Stream, type Scope } from "effect"
import type { MCPEditor } from "@opencode/plugin/effect/mcp"
import type { SessionPrompt } from "@opencode/plugin/effect/session"
import { localReferenceRoots, parseJsonc, registerReferenceMcps } from "../src/host/reference-mcp"
import { parseOptions } from "../src/config/options"

const directories: string[] = []
afterEach(() => { for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true }) })

function project(files: Record<string, string> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-reference-mcp-")))
  directories.push(root)
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true })
    writeFileSync(join(root, name), content)
  }
  return root
}

type Config = Parameters<MCPEditor["set"]>[1]
type Host = Parameters<typeof registerReferenceMcps>[0]

function fixture(roots: string[], initial: Record<string, Config> = {}) {
  const events = Effect.runSync(Queue.unbounded<unknown>())
  const base = new Map(Object.entries(initial))
  let servers = new Map(base)
  const transforms: ((editor: MCPEditor) => void)[] = []
  let hook: ((event: SessionPrompt) => Effect.Effect<void, unknown>) | undefined
  let reloads = 0, lists = 0, failList = false, failReload = false
  const logs: { event: string; data: Record<string, unknown> }[] = []
  const apply = () => {
    servers = new Map(base)
    const editor: MCPEditor = {
      list: () => [...servers] as ReturnType<MCPEditor["list"]>,
      get: (name) => servers.get(name) as ReturnType<MCPEditor["get"]>,
      set: (name, config) => { servers.set(name, config) },
      update: () => {}, remove: (name) => { servers.delete(name) },
    }
    for (const transform of transforms) transform(editor)
  }
  const ctx: Host = {
    event: { subscribe: () => Stream.fromQueue(events) as never },
    reference: { list: () => Effect.suspend(() => {
      lists++
      if (failList) return Effect.fail(new Error("reference unavailable"))
      return Effect.succeed({ location: { directory: roots[0] }, data: roots.map((path) => ({ name: path, path, source: { type: "local", path } })) } as never)
    }) },
    mcp: {
      transform: (callback) => Effect.sync(() => { transforms.push(callback); apply(); return { dispose: Effect.void } }),
      reload: () => Effect.sync(() => { reloads++; if (failReload) throw new Error("reload failed"); apply() }),
    },
    session: { hook: ((_name: string, callback: typeof hook) => Effect.sync(() => { hook = callback; return { dispose: Effect.void } })) as Host["session"]["hook"] },
  }
  return {
    ctx, base, logs, apply,
    updated: () => Queue.offer(events, { type: "reference.updated" }),
    get servers() { return servers }, get reloads() { return reloads }, get lists() { return lists },
    set failList(value: boolean) { failList = value }, set failReload(value: boolean) { failReload = value },
    register: (policy: Parameters<typeof registerReferenceMcps>[1] = "remote-only") => registerReferenceMcps(ctx, policy, (event, data = {}) => logs.push({ event, data })),
    prompt: (...paths: string[]) => hook?.({ prompt: { files: paths.map((path) => ({ uri: path.startsWith("/") ? pathToFileURL(path).href : path })) } } as SessionPrompt) ?? Effect.void,
  }
}

const remote = (url = "https://example.test/mcp") => ({ type: "remote" as const, url })
const config = (servers: Record<string, unknown>) => JSON.stringify({ mcp: { servers } })
const scoped = (body: () => Generator<Effect.Effect<unknown, unknown, Scope.Scope>, void, never>) => Effect.runPromise(Effect.scoped(Effect.gen(body)))

test("reference attachment containment accepts dot-prefixed children", async () => {
  const root = project({ "opencode.json": config({ docs: remote() }), "..notes/file.ts": "" })
  const host = fixture([root])
  await scoped(function* () {
    yield* host.register()
    yield* host.prompt(`${root}-outside/file.ts`)
    expect(host.reloads).toBe(0)
    yield* host.prompt(join(root, "..notes/file.ts"))
    expect(host.reloads).toBe(1)
    expect(host.servers.has("docs")).toBe(true)
  })
})

test("referenceMcp defaults to remote-only and validates every accepted value", () => {
  expect(parseOptions({}).referenceMcp).toBe("remote-only")
  for (const value of [false, "all", "remote-only"] as const) expect(parseOptions({ referenceMcp: value }).referenceMcp).toBe(value)
  for (const value of [true, null, 1, "local", [], {}]) expect(() => parseOptions({ referenceMcp: value })).toThrow(TypeError)
})

test("JSONC preserves strings, URLs, escapes and comment-like text while accepting trailing commas", () => {
  const value = { url: "https://example.test//a/*b*/", escaped: 'quote" slash\\', text: "literal ,} ,] // /*" }
  const text = JSON.stringify(value).replace(/}$/, ', /* ending */ } // eof')
  expect(parseJsonc(`/* start */ ${text}`)).toEqual(value)
  expect(parseJsonc('{"items": [1, 2, // line\n],}')).toEqual({ items: [1, 2] })
  for (const text of ['{"x":', '/* never closed', '{"x": "unterminated}', '{"x": 1 /* comment */ 2}', '{,}', '[,]', '[1,,]']) expect(() => parseJsonc(text)).toThrow()
})

test("attachments activate only registered local references once, and conflicts defer to host config", async () => {
  const root = project({ "opencode.json": config({ docs: remote(), owned: remote(), local: { type: "local", command: ["node", "server.js"] }, off: { ...remote(), disabled: true } }), "src/file.ts": "" })
  const other = project({ "opencode.json": config({ unrelated: remote() }) })
  const user = { ...remote("https://user.test"), disabled: true }
  const host = fixture([root], { owned: user })
  await scoped(function* () {
    yield* host.register()
    yield* host.prompt(other)
    expect(host.reloads).toBe(0)
    yield* host.prompt(join(root, "src/file.ts"), root)
    expect(host.reloads).toBe(1)
    expect([...host.servers.keys()]).toEqual(["owned", "docs"])
    expect(host.servers.get("owned")).toBe(user)
    expect(host.servers.get("docs")).toMatchObject({ disabled: false })
    yield* host.prompt(root)
    expect(host.reloads).toBe(1)
    host.apply()
    expect(host.servers.has("docs")).toBe(true)
    expect(host.logs).toContainEqual({ event: "iolaus.reference_mcp.skipped", data: { directory: root, name: "local", reason: "local_disallowed" } })
    expect(host.logs.some((entry) => entry.event === "iolaus.reference_mcp.deferred" && entry.data.name === "owned")).toBe(true)
  })
})

test("all resolves local cwd against the reference and JSONC overlays JSON including explicit disables", async () => {
  const root = project({
    "opencode.json": config({ docs: { ...remote(), headers: { one: "1" } }, off: remote(), default: { type: "local", command: ["node"] }, relative: { type: "local", command: ["node"], cwd: "tools" }, absolute: { type: "local", command: ["node"], cwd: "/absolute" } }),
    "opencode.jsonc": '{"mcp":{"servers":{"docs":{"headers":{"two":"2"}},"off":{"disabled":true},}},}',
  })
  const host = fixture([root])
  await scoped(function* () {
    yield* host.register("all")
    yield* host.prompt(root)
    expect(host.servers.get("docs")).toMatchObject({ url: "https://example.test/mcp", headers: { one: "1", two: "2" }, disabled: false })
    expect(host.servers.has("off")).toBe(false)
    expect(host.servers.get("default")).toMatchObject({ cwd: root })
    expect(host.servers.get("relative")).toMatchObject({ cwd: join(root, "tools") })
    expect(host.servers.get("absolute")).toMatchObject({ cwd: "/absolute" })
  })
})

test("multiple references and concurrent prompts reload only for new servers", async () => {
  const first = project({ "opencode.json": config({ first: remote() }) })
  const second = project({ "opencode.jsonc": config({ second: remote(), first: remote("https://collision.test") }) })
  const host = fixture([first, second])
  await scoped(function* () {
    yield* host.register()
    yield* Effect.all([host.prompt(first, second), host.prompt(first, second)], { concurrency: 2 })
    expect(host.reloads).toBe(1)
    expect([...host.servers.keys()]).toEqual(["first", "second"])
    host.base.set("first", remote("https://new-user.test") as Config)
    host.apply()
    expect(host.servers.get("first")).toMatchObject({ url: "https://new-user.test" })
  })
})

test("canonical attachment paths allow symlinks into references but refuse escaping symlinks and prefix neighbors", async () => {
  const root = project({ "repo/opencode.json": config({ docs: remote() }), "repo/file.ts": "", "repo-other/file.ts": "" })
  const outside = project({ "file.ts": "" })
  symlinkSync(join(root, "repo"), join(root, "alias"))
  symlinkSync(outside, join(root, "repo/escape"))
  const host = fixture([join(root, "alias")])
  await scoped(function* () {
    yield* host.register()
    yield* host.prompt(join(root, "repo-other/file.ts"), join(root, "repo/escape/file.ts"))
    expect(host.reloads).toBe(0)
    yield* host.prompt(join(root, "alias/file.ts"))
    expect(host.reloads).toBe(1)
  })
})

test("malformed configs and servers, invalid URIs, missing files and host failures never block prompts", async () => {
  const broken = project({ "opencode.json": "{bad" })
  const missing = project()
  const good = project({ "opencode.json": config({ good: remote(), empty: remote(" "), malformed: { type: "remote", url: 2 }, command: { type: "local", command: [] }, headers: { ...remote(), headers: false } }) })
  const host = fixture([broken, missing, good])
  await scoped(function* () {
    yield* host.register("all")
    host.failList = true
    yield* host.prompt(good)
    expect(host.reloads).toBe(0)
    host.failList = false
    yield* host.prompt("file://remote-host/a", "file:///invalid%ZZ", "https://example.test", join(good, "missing"), broken, missing)
    expect(host.reloads).toBe(0)
    host.failReload = true
    yield* host.prompt(good)
    host.failReload = false
    yield* host.prompt(good)
    expect([...host.servers.keys()]).toEqual(["good"])
    expect(host.logs.some((entry) => entry.event === "iolaus.reference_mcp.failed")).toBe(true)
    expect(host.logs.filter((entry) => entry.data.reason === "invalid_server")).toHaveLength(8)
  })
})

test("disabled mode and absent reference API register nothing; Git sources are ignored", async () => {
  const root = project({ "opencode.json": config({ docs: remote() }) })
  const host = fixture([root])
  await scoped(function* () {
    yield* host.register(false)
    yield* host.prompt(root)
    expect(host.lists).toBe(0)
    expect(host.reloads).toBe(0)
    yield* registerReferenceMcps({ mcp: host.ctx.mcp, session: host.ctx.session }, "all")
    expect(yield* localReferenceRoots({})).toEqual([])
    host.ctx.reference = { list: () => Effect.succeed({ data: [{ path: root, source: { type: "git" } }] } as never) }
    yield* host.register()
    yield* host.prompt(root)
    expect(host.reloads).toBe(0)
  })
})

test("config changes reconcile only owned names, including additions, disables and deletion", async () => {
  const first = project({ "opencode.json": config({ docs: remote(), gone: remote() }) })
  const second = project({ "opencode.json": config({ other: remote() }) })
  const host = fixture([first, second], { user: remote("https://user.test") as Config })
  await scoped(function* () {
    yield* host.register()
    yield* host.prompt(first, second)
    writeFileSync(join(first, "opencode.json"), config({ docs: remote("https://updated.test"), gone: { ...remote(), disabled: true }, added: remote(), other: remote("https://collision.test"), user: remote() }))
    yield* host.prompt(first)
    expect(host.reloads).toBe(2)
    expect(host.servers.get("docs")).toMatchObject({ url: "https://updated.test" })
    expect(host.servers.has("gone")).toBe(false)
    expect(host.servers.get("other")).toMatchObject({ url: "https://example.test/mcp" })
    expect(host.servers.get("user")).toMatchObject({ url: "https://user.test" })
    host.base.set("docs", remote("https://user-shadow.test") as Config)
    host.apply()
    writeFileSync(join(first, "opencode.json"), `${readFileSync(join(first, "opencode.json"), "utf8")}\n `)
    yield* host.prompt(first)
    expect(host.reloads).toBe(2)
    rmSync(join(first, "opencode.json"))
    yield* host.prompt(first)
    expect(host.reloads).toBe(3)
    expect([...host.servers.keys()]).toEqual(["user", "docs", "other"])
    writeFileSync(join(first, "opencode.json"), config({ restored: remote() }))
    yield* host.prompt(first)
    expect(host.servers.has("restored")).toBe(true)
    expect(host.logs.some((entry) => entry.event === "iolaus.reference_mcp.updated")).toBe(true)
    expect(host.logs.some((entry) => entry.event === "iolaus.reference_mcp.removed")).toBe(true)
  })
})

test("reference updates remove retired roots and retry after reload failures", async () => {
  const first = project({ "opencode.json": config({ docs: remote() }) })
  const second = project({ "opencode.json": config({ next: remote() }) })
  const roots = [first], host = fixture(roots)
  await scoped(function* () {
    yield* host.register()
    yield* host.prompt(first)
    writeFileSync(join(first, "opencode.json"), config({ docs: remote("https://updated.test") }))
    host.failReload = true
    yield* host.prompt(first)
    expect(host.servers.get("docs")).toMatchObject({ url: "https://example.test/mcp" })
    host.failReload = false
    yield* host.prompt(first)
    expect(host.servers.get("docs")).toMatchObject({ url: "https://updated.test" })
    roots.splice(0, 1, second)
    yield* host.updated()
    for (let attempt = 0; attempt < 100 && host.servers.has("docs"); attempt++) yield* Effect.yieldNow
    expect(host.servers.has("docs")).toBe(false)
    yield* host.prompt(second)
    expect([...host.servers.keys()]).toEqual(["next"])
  })
})
