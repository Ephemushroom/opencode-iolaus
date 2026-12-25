import { expect, test } from "bun:test"
import { Effect } from "effect"
import { parseOptions } from "../src/config/options"
import { registerModes } from "../src/host/registration"
import { parseCommand } from "../src/roles/command"
import { registerRoles } from "../src/roles/register"

const options = parseOptions({ agents: ["sisyphus", "prometheus", "atlas"] })

async function switches(text: string, modes = options.modes, session: object | undefined = { agent: "build" }) {
  const agents: string[] = []
  const ctx = {
    session: {
      get: () => Effect.succeed(session),
      hook: (_: string, run: (event: unknown) => Effect.Effect<void>) => run({ sessionID: "ses_test", prompt: { text } }),
      switchAgent: ({ agent }: { agent: string }) => Effect.sync(() => { agents.push(agent) }),
    },
    tool: { hook: () => Effect.void },
  }
  await Effect.runPromise(Effect.scoped(registerRoles(ctx as never, { ...options, modes }, { trace: () => {} } as never)))
  return agents
}

test("registered ulw plan and raw planning forms select the same owner and task", async () => {
  let dispatched = ""
  let execute!: (args: unknown) => Effect.Effect<void>
  await Effect.runPromise(Effect.scoped(registerModes({
    command: { transform: (run) => Effect.sync(() => {
      run({ add: (definition) => { if (definition.name === "ulw") execute = definition.execute as typeof execute } })
      return { dispose: Effect.void }
    }) },
    session: { prompt: ({ text }: { text: string }) => Effect.sync(() => { dispatched = text }) } as never,
  }, options)))
  await Effect.runPromise(execute({ sessionID: "ses_test", prompt: { text: "plan migrate" } }))
  for (const text of [dispatched, "ulw plan migrate", '"/ulw plan migrate"', "/ulw-plan migrate"]) {
    expect(parseCommand(text)).toEqual({ name: "hyperplan", args: "migrate" })
    expect(await switches(text)).toEqual(["prometheus"])
    expect(await switches(text, ["ultrawork"])).toEqual([])
  }
})

test("mode switches require enabled modes and top-level sessions", async () => {
  for (const text of ["/ultra --heavy fix", '"/ulw fix"', "ulw fix", "<iolaus-mode:ultrawork>\nfix"]) {
    expect(await switches(text)).toEqual(["sisyphus"])
    expect(await switches(text, [])).toEqual([])
    expect(await switches(text, options.modes, { agent: "general", parentID: "parent" })).toEqual([])
    expect(await switches(text, options.modes, { metadata: { iolaus_dag_node: "work" } })).toEqual([])
  }
})

test("bare execution needs a plan and preserves start-work flags", () => {
  expect(parseCommand("ulw-execute cache --light")).toEqual(parseCommand("/start-work cache --light"))
  for (const text of ["ulw-execute", "ulw-execute --light", "ulw-execute   "]) expect(parseCommand(text)).toBeUndefined()
})

test("wiki attaches once to direct requests without rewriting text or changing agents", async () => {
  async function attachments(text: string, session = {}, metadata = {}, ids = ["demo"]) {
    const prompt = { text, skills: ids.map(id => ({ id })) }
    const ctx = {
      session: {
        get: () => Effect.succeed({ agent: "sisyphus", ...session }),
        hook: (_: string, run: (event: unknown) => Effect.Effect<void>) => run({ sessionID: "s", prompt, metadata }),
      },
      tool: { hook: () => Effect.void },
    }
    await Effect.runPromise(Effect.scoped(registerRoles(ctx as never, options, { trace: () => {} } as never)))
    expect(prompt.text).toBe(text)
    return prompt.skills.map(skill => skill.id)
  }
  for (const text of ["/wiki", "/wiki ask A\nB", "讨论很有建设性，先 /wiki 保存一下", "请用 /wiki 预览", "这部分的讨论我们也放进 /wiki 中"]) {
    expect(await attachments(text)).toEqual(["demo", "wiki"])
    expect(await attachments(text, {}, {}, ["wiki", "demo"])).toEqual(["wiki", "demo"])
  }
  for (const text of ["/wikipedia", "/wiki/Index.md", "什么是 /wiki 命令？", "`/wiki 保存`", "> 先 /wiki 保存", "示例：\n先 /wiki 保存", "ulw 先 /wiki 保存", "<iolaus-dag-child>先 /wiki 保存"]) {
    expect(await attachments(text)).toEqual(["demo"])
  }
  expect(await attachments("/wiki save", { parentID: "p" })).toEqual(["demo"])
  expect(await attachments("/wiki save", { metadata: { iolaus_dag_node: "worker" } })).toEqual(["demo"])
  expect(await attachments("/wiki save", {}, { sessionOrigin: { sessionID: "p" } })).toEqual(["demo"])
})
