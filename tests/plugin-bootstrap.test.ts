import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Deferred, Effect, Stream } from "effect"
import type { Tool } from "@opencode/plugin/effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import plugin from "../src/plugin"

test.each([undefined, false])("bootstrap wires guards and disposes only its own memory resolver (memoryPolicy=%s)", async (memoryPolicy) => {
  const directory = mkdtempSync(join(tmpdir(), "iolaus-bootstrap-"))
  const home = join(directory, "home")
  mkdirSync(home)
  writeFileSync(join(home, "iolaus.json"), JSON.stringify({ memoryPolicy, agents: ["hephaestus"], categories: [], modes: [], mcps: [], referenceMcp: false, astGrep: false, gh: false, verify: false, claimReceipt: false }))
  const previous = process.env.IOLAUS_HOME
  process.env.IOLAUS_HOME = home
  const installed: string[] = [], removed: string[] = [], observations: string[] = []
  const before: Array<(event: unknown) => Effect.Effect<unknown, unknown>> = []
  const tools = new Map<string, Tool.Info>()
  const namespaces = new Set<string>()
  const paused = Effect.runSync(Deferred.make<void>())
  let agent = "build"
  let runID = ""
  const install = (name: string) => Effect.gen(function* () {
    const id = `${installed.length}:${name}`
    installed.push(id)
    yield* Effect.addFinalizer(() => Effect.sync(() => { removed.push(id) }))
  })
  const call = (name: string, input: unknown) => tools.get(name)!.execute(input, { sessionID: "owner" } as never)
  const ctx = {
    app: { version: "2.4.6" }, location: { directory },
    agent: { transform: () => install("agents") },
    permission: { hook: (name: string) => install(`permission.${name}`) },
    command: { transform: () => install("commands") },
    skill: { transform: () => install("skills") },
    event: { subscribe: () => Stream.empty },
    session: {
      get: ({ sessionID }: { sessionID: string }) => Effect.succeed({ id: sessionID, agent, location: { directory } }),
      context: () => Effect.succeed([]),
      hook: (name: string) => install(`session.${name}`),
      instructions: { entry: {
        put: () => Effect.sync(() => { observations.push("state") }),
        remove: () => Effect.sync(() => { observations.push("state") }),
      } },
      synthetic: (input: { messageID: string }) => Effect.succeed({ messageID: input.messageID }),
    },
    tool: {
      transform: (apply: (editor: { add: (tool: Tool.Info) => void; namespace: (input: { name: string }) => void }) => void) => Effect.gen(function* () {
        apply({ add: (tool) => { tools.set(tool.name, tool) }, namespace: (input) => { namespaces.add(input.name) } })
        yield* install("tools")
      }),
      hook: (name: string, hook: (event: unknown) => Effect.Effect<unknown, unknown>) => Effect.gen(function* () {
        if (name === "execute.before") before.push(hook)
        yield* install(`tool.${name}`)
      }),
    },
    rpc: { register: () => Effect.gen(function* () {
      const result = yield* call("start", { name: "startup", stages: [{ id: "approval", kind: "gate", prompt: "Approve?" }] })
      runID = (result.output as { runID: string }).runID
      expect(runID).toBeString()
      yield* Effect.yieldNow
      expect(observations).toContain("state")
      expect(observations).not.toContain("rpc")
      yield* install("rpc")
      return { events: { emit: (_name: string, data: { type: string }) => Effect.gen(function* () {
        expect(observations).toContain("state")
        observations.push("rpc")
        if (data.type === "run.paused") yield* Deferred.succeed(paused, undefined)
      }) } }
    }) },
  } as unknown as Context
  const key = Symbol.for("opencode.session-memory-policy.v1")
  const registry: typeof globalThis & { [key]?: Set<(session: unknown) => unknown> } = globalThis
  const prior = registry[key], other = () => undefined
  const resolvers = registry[key] = new Set<(session: unknown) => unknown>([other])
  try {
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      yield* plugin.effect(ctx)
      expect(registry[key]).toBe(resolvers)
      expect(resolvers.size).toBe(memoryPolicy === false ? 1 : 2)
      const policy = [...resolvers].find(fn => fn !== other)
      expect(policy?.({ id: "child", parentID: "owner", agent: "quick", location: { directory } })).toBe(memoryPolicy === false ? undefined : "isolated")
      yield* Deferred.await(paused)
      const names = installed.map((id) => id.slice(id.indexOf(":") + 1))
      expect(names).toEqual([
        "agents", "commands", "skills", "session.experimental.idle", "session.compaction", "permission.evaluate", "session.context", "session.fork", "tools",
        "tool.execute.before", "session.prompt", "tool.execute.before", "tools", "session.experimental.idle",
        "tool.execute.before", "session.experimental.idle", "tool.execute.before", "tool.execute.after",
        ...(memoryPolicy === false ? [] : ["tools"]), "rpc",
      ])
      expect(tools.has("handoff")).toBe(memoryPolicy !== false)
      expect([...namespaces]).toEqual(["flow", "projects", "verify"])
      expect(tools.get("manage")?.options).toMatchObject({ namespace: "projects", permission: "edit" })
      expect(tools.get("model")?.options).toMatchObject({ namespace: "verify", permission: "iolaus_model_check", codemode: {} })
      if (memoryPolicy !== false) expect(tools.get("handoff")?.options?.permission).toBe("iolaus_flow")
      agent = "sisyphus-junior"
      const refused = yield* Effect.exit(Effect.forEach(before, (hook) => hook({ tool: "subagent", agent, sessionID: "owner", id: "blocked", messageID: "message", input: { agent: "hephaestus", prompt: "not allowed" } })))
      expect(refused._tag).toBe("Failure")
      const snapshot = yield* call("flow_inspect", { run_id: runID, verbose: true })
      expect(JSON.parse((snapshot as { content: string }).content).run.nodes).toHaveLength(1)
      expect(observations).toContain("rpc")
    })))
    expect(removed).toEqual([...installed].reverse())
    expect([...resolvers]).toEqual([other])
  } finally {
    if (prior) registry[key] = prior
    else delete registry[key]
    if (previous === undefined) delete process.env.IOLAUS_HOME
    else process.env.IOLAUS_HOME = previous
    rmSync(directory, { recursive: true, force: true })
  }
})
