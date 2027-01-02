import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join, sep } from "node:path"
import { tmpdir } from "node:os"
import { Agent, Model } from "@opencode/plugin"
import { Effect } from "effect"
import type { AgentEditor } from "@opencode/plugin/effect/agent"
import type { SessionContext } from "@opencode/plugin/effect/session"
import { Session } from "@opencode/schema/session"
import { registerAgents, registerModes, agentMarker, categoryMarker, modeDispatchText } from "../src/host/registration"
import { evaluate } from "../src/ast-grep/permissions"
import { FLOW_PERMISSION } from "../src/dag/tool"
import { SESSION_INTERRUPT_TOOL } from "../src/host/session-tools"
import { parseOptions } from "../src/config/options"
import { resolveHome } from "../src/config/home"
import { expandTemplate } from "../src/dag/templates"
import { composeContext, NATIVE_DEFAULT_PROMPT_PREFIX, skillLocation } from "../src/host/context"
import { agentID, modeMarker, explicitMode, AGENT_NAMES, CATEGORY_NAMES, type AgentName } from "../src/prompts/catalog"
import { ALL_LANES } from "./lanes"
import { bindNative, renderAgent, renderMode } from "../src/prompts/render"
import { EXPLORE_PROMPT_METADATA } from "../src/prompts/agents/specialists/explore"
import { LIBRARIAN_PROMPT_METADATA } from "../src/prompts/agents/specialists/librarian"
import { MULTIMODAL_LOOKER_PROMPT_METADATA } from "../src/prompts/agents/specialists/multimodal-looker"
import { ORACLE_PROMPT_METADATA } from "../src/prompts/agents/specialists/oracle"
import { metisPromptMetadata } from "../src/prompts/agents/specialists/metis"
import { momusPromptMetadata } from "../src/prompts/agents/specialists/momus"
import { type AgentPromptMetadata } from "../src/prompts/sections/metadata"
import { homerepoSkill } from "../src/skills"
import { capabilityProfile, agentPermissionRules, categoryPermissionRules, delegationContractFor, registerInternalApiGuard } from "../src/host/permissions"
import { PLANNER_WRITE_GLOBS, plannerWritable } from "../src/roles/guard"
import { GOAL_TOOL_NAMES } from "../src/roles/goal"

function registry() {
  const agents = new Map<string, ReturnType<AgentEditor["list"]>[number]>()
  for (const id of ["build", "plan", "explore", "general"]) agents.set(id, Agent.Info.default(Agent.ID.make(id)))
  let defaultAgent = "build"
  const editor: AgentEditor = {
    list: () => [...agents.values()], get: (id) => agents.get(id),
    default: (id) => { defaultAgent = id ?? "" }, remove: (id) => { agents.delete(id) },
    update: (id, update) => {
      const value = agents.get(id) ?? Agent.Info.default(Agent.ID.make(id))
      update(value)
      agents.set(id, value)
    },
  }
  return { agents, editor, get defaultAgent() { return defaultAgent },
    ctx: { agent: { transform: (run: (editor: AgentEditor) => void) => Effect.sync(() => { run(editor); return { dispose: Effect.void } }) } },
  }
}

test("registrations keep native agents and user definitions, and take over only the host's explore", async () => {
  const fixture = registry()
  fixture.editor.update("oracle", (agent) => { agent.system = "user-owned" })
  const before = structuredClone([...fixture.agents.values()])
  await Effect.runPromise(Effect.scoped(registerAgents(fixture.ctx, parseOptions({}), ALL_LANES)))
  for (const value of before.filter((agent) => agent.id !== "explore")) expect(fixture.agents.get(String(value.id))).toEqual(value)
  const explore = fixture.agents.get("explore")!
  expect(explore.system).toBe(agentMarker("explore"))
  expect(String(explore.name)).toBe("Explore")
  expect(explore.mode).toBe("subagent")
  expect(fixture.defaultAgent).toBe("build")
  for (const name of AGENT_NAMES) expect(fixture.agents.has(agentID(name))).toBe(true)
  expect(fixture.agents.get("sisyphus")?.model).toEqual(Model.Ref.parse("anthropic/claude-opus-5-5#max"))
  const once = structuredClone([...fixture.agents.values()])
  await Effect.runPromise(Effect.scoped(registerAgents(fixture.ctx, parseOptions({}), ALL_LANES)))
  expect([...fixture.agents.values()]).toEqual(once)
})

test("Explore retains the host Code Mode allowlist and explicit restrictions", async () => {
  const fixture = registry()
  const rules = fixture.agents.get("explore")!.permissions
  rules.push({ action: "*", resource: "*", effect: "deny" },
    { action: "execute", resource: "*", effect: "allow" }, { action: "webfetch", resource: "*", effect: "allow" },
    { action: "webfetch", resource: "https://private/*", effect: "deny" })
  await Effect.runPromise(Effect.scoped(registerAgents(fixture.ctx, parseOptions({}), ALL_LANES)))
  expect(evaluate("execute", "*", rules)).toBe("allow")
  expect(evaluate("webfetch", "https://private/a", rules)).toBe("deny")
  expect(evaluate("webfetch", "https://public/a", rules)).toBe("allow")
  expect(evaluate("unknown_write", "*", rules)).toBe("deny")
  const restricted = registry()
  restricted.agents.get("explore")!.permissions.push({ action: "execute", resource: "*", effect: "deny" })
  await Effect.runPromise(Effect.scoped(registerAgents(restricted.ctx, parseOptions({}), ALL_LANES)))
  expect(evaluate("execute", "*", restricted.agents.get("explore")!.permissions)).toBe("deny")
})

test("permission evaluation fences API overrides and native descendants without changing public fetch", async () => {
  const sessions = new Map([ ["native", { agent: "build" }], ["owner", { agent: "sisyphus" }], ["explorer", { agent: "explore" }],
    ["child", { agent: "general", parentID: "owner" }], ["planning", { agent: "general" }] ])
  let run!: (event: unknown) => Effect.Effect<void>
  const ctx = {
    agent: { get: () => Effect.succeed({ data: { permissions: [
      { action: "webfetch", resource: "https://private/*", effect: "deny" },
      { action: "web*", resource: "https://internal/*", effect: "deny" },
      { action: "*", resource: "*", effect: "allow" },
    ] } }) },
    permission: { hook: (_: string, fn: typeof run) => Effect.sync(() => { run = fn }) },
    session: { get: ({ sessionID }: { sessionID: string }) => Effect.succeed(sessions.get(sessionID)) },
  } as unknown as Parameters<typeof registerInternalApiGuard>[0]
  await Effect.runPromise(Effect.scoped(registerInternalApiGuard(ctx, id => id === "planning")))
  const check = async (sessionID: string, action = "opencode_api", effect = "allow", agent = "general", target = "owner") => {
    const event = { sessionID, action, agent, effect, resources: [target], metadata: { input: { sessionID: target } } }
    await Effect.runPromise(run(event))
    return event.effect
  }
  for (const id of ["owner", "child", "planning", "missing"]) expect(await check(id)).toBe("deny")
  for (const agent of [...AGENT_NAMES, ...CATEGORY_NAMES]) expect(await check("native", "opencode_api", "allow", agent)).toBe("deny")
  expect(await check("native")).toBe("allow")
  expect(await check("child", "webfetch", "allow", "explore", "https://private/a")).toBe("deny")
  expect(await check("child", "webfetch", "allow", "explore", "https://internal/a")).toBe("deny")
  const implicit = { sessionID: "explorer", action: "edit", effect: "allow", resources: ["a"] }
  await Effect.runPromise(run(implicit))
  expect(implicit.effect).toBe("deny")
  expect(await check("child", "webfetch", "ask", "explore", "https://public/a")).toBe("ask")
  expect(await check("child", "execute", "allow", "explore")).toBe("allow")
  expect(await check("child", "edit", "allow", "explore")).toBe("deny")
  expect(await check("native", "opencode_session_move")).toBe("deny")
  expect(await check("native", "opencode_session_move", "allow", "build", "native")).toBe("allow")
  for (const effect of ["allow", "deny", "ask"]) expect(await check("owner", "opencode_session_move", effect, "sisyphus")).toBe(effect)
  expect(await check("owner", "opencode_session_move", "allow", "sisyphus", "native")).toBe("deny")
  expect(await check("child", "opencode_session_move", "allow", "general", "child")).toBe("deny")
  for (const effect of ["allow", "deny", "ask"]) expect(await check("child", "webfetch", effect)).toBe(effect)
})

test("specialists keep read-only execution and profile delegation boundaries", async () => {
  const fixture = registry()
  await Effect.runPromise(Effect.scoped(registerAgents(fixture.ctx, parseOptions({}), ALL_LANES)))
  const permission = (name: string, action: string) => evaluate(action, "*", fixture.agents.get(name)!.permissions)
  for (const name of ["oracle", "explore", "librarian", "metis", "momus"]) {
    expect(permission(name, "edit")).toBe("deny")
    for (const action of ["read", "grep", "shell", "execute", "webfetch"]) expect(permission(name, action)).toBe("allow")
  }
  for (const name of ["oracle", "explore", "librarian"]) {
    expect(permission(name, "subagent")).toBe("deny")
    expect(permission(name, FLOW_PERMISSION)).toBe("deny")
  }
  for (const name of ["metis", "momus"]) expect(permission(name, "subagent")).toBe("allow")
  expect(permission("multimodal-looker", "read")).toBe("allow")
  for (const action of ["shell", "edit", "grep", "subagent"]) expect(permission("multimodal-looker", action)).toBe("deny")
  expect(permission("sisyphus-junior", "subagent")).toBe("deny")
  for (const name of ["oracle", "librarian", "explore", "metis", "momus", "multimodal-looker", "prometheus", "sisyphus-junior", ...CATEGORY_NAMES]) {
    expect({ name, interrupt: permission(name, SESSION_INTERRUPT_TOOL) }).toEqual({ name, interrupt: "deny" })
  }
  for (const name of ["sisyphus", "hephaestus", "atlas"]) expect(permission(name, SESSION_INTERRUPT_TOOL)).toBe("allow")
})

test("all 20 roles follow the capability permission matrix", async () => {
  const fixture = registry()
  await Effect.runPromise(Effect.scoped(registerAgents(fixture.ctx, parseOptions({}), ALL_LANES)))
  // Expected values are independent of the production profile table.
  const rows = [
    ...["sisyphus", "hephaestus", "atlas"].map((id) => [id, "orchestrator", true, true, true, true, true, true, "full"] as const),
    ["prometheus", "planner", false, false, true, true, true, false, "full"],
    ...["sisyphus-junior", ...CATEGORY_NAMES].map((id) => [id, "worker", true, true, false, false, true, false, "none"] as const),
    ...["metis", "momus"].map((id) => [id, "delegating-advisor", false, true, true, false, true, false, "subagent-only"] as const),
    ...["oracle", "explore", "librarian"].map((id) => [id, "readonly-specialist", false, true, false, false, true, false, "none"] as const),
    ["multimodal-looker", "media-reader", false, false, false, false, false, false, "none"],
  ] as const
  expect(rows).toHaveLength(20)
  expect(rows.map(([id]) => id).sort()).toEqual([...AGENT_NAMES, ...CATEGORY_NAMES].sort())
  for (const [rawID, profile, edit, shell, subagent, flow, gh, interrupt, delegation] of rows) {
    const id = rawID as AgentName | typeof CATEGORY_NAMES[number]
    const own = (AGENT_NAMES as readonly string[]).includes(id) ? agentPermissionRules(id as AgentName) : categoryPermissionRules(id as typeof CATEGORY_NAMES[number])
    const rules = fixture.agents.get(id)!.permissions
    expect(rules.slice(-own.length)).toEqual(own)
    expect(capabilityProfile(id)).toBe(profile)
    expect(delegationContractFor(id)).toBe(delegation)
    for (const action of ["opencode_session_create", "opencode_session_prompt", "opencode_api", "opencode_session_rename", "opencode_worktree_create", "opencode_worktree_remove"]) expect(evaluate(action, "*", rules)).toBe("deny")
    expect(evaluate("opencode_session_move", "*", rules)).toBe(["sisyphus", "hephaestus"].includes(id) ? "allow" : "deny")
    for (const [action, allowed] of [["edit", edit], ["shell", shell], ["subagent", subagent], [FLOW_PERMISSION, flow], ["gh", gh], [SESSION_INTERRUPT_TOOL, interrupt], ...GOAL_TOOL_NAMES.map((tool) => [tool, id === "hephaestus"] as const)] as const) {
      expect({ id, action, effect: evaluate(action, "*", rules) }).toEqual({ id, action, effect: allowed ? "allow" : "deny" })
    }
    const baseline = [{ action: "*", resource: "*", effect: "allow" as const }, { action: "external_directory", resource: "*", effect: "ask" as const }, ...own]
    for (const root of [tmpdir(), realpathSync(tmpdir())]) {
      expect(evaluate("external_directory", join(root, "iolaus-gh-abc/repo/src/a.ts"), baseline)).toBe(gh ? "allow" : "deny")
    }
    expect(evaluate("external_directory", "/unrelated/source", baseline)).toBe(gh ? "ask" : "deny")
    expect(own).not.toContainEqual({ action: "external_directory", resource: "*", effect: "ask" })
    expect(evaluate("read", "*", rules)).toBe("allow")
    // Allowed host capabilities stay inherited rather than pushing wildcard allows that could shadow finer host rules.
    const guardedHost = [{ action: "*", resource: "*", effect: "allow" as const }, { action: "edit", resource: "*.env", effect: "ask" as const }, { action: "shell", resource: "rm *", effect: "ask" as const }, ...own]
    if (edit) expect(evaluate("edit", ".env", guardedHost)).toBe("ask")
    if (shell) expect(evaluate("shell", "rm -rf /tmp/x", guardedHost)).toBe("ask")
  }
})

test("Prometheus static edit globs share plannerWritable's in-project policy", () => {
  const rules = agentPermissionRules("prometheus")
  expect(rules.filter((rule) => rule.action === "edit" && rule.effect === "allow").map((rule) => rule.resource)).toEqual([...PLANNER_WRITE_GLOBS])
  for (const path of [
    ...PLANNER_WRITE_GLOBS.map((glob) => glob.replace("**/", "src/domain/").replace("*", "plan/spec.md")),
    "src/CONTEXT.md", "src/domain/docs/adr/0001.md", "src/a.ts", "src/CONTEXT-MAP.md", "GLOSSARY.md.ts", ".iolaus/plans-other/spec.md",
  ]) expect({ path, static: evaluate("edit", path, rules) === "allow" }).toEqual({ path, static: plannerWritable("/project", path) })
  for (const path of ["", ".", "../GLOSSARY.md", "..notes/GLOSSARY.md", "/outside/CONTEXT.md"]) expect(plannerWritable("/project", path)).toBe(false)
  if (sep === "/") expect(plannerWritable("/project", "docs\\adr\\example.ts")).toBe(false)
})

const catalogs = {
  agent: { list: () => Effect.succeed({ location: { directory: "/test" }, data: [] }) },
  skill: { list: () => Effect.succeed({ location: { directory: "/test" }, data: [] }) },
  session: { get: () => Effect.succeed({ parentID: undefined, metadata: {} }) },
} as never as Parameters<typeof composeContext>[1]
function context(agent: "build" | AgentName = "sisyphus", model = "openai/gpt-5.5"): SessionContext {
  return {
    sessionID: Session.ID.make("ses_test"), agent: Agent.ID.make(agent), model: Model.Ref.parse(model),
    system: [{ type: "text", text: agent === "build" ? "native" : agentMarker(agent) }, { type: "text", text: "project guidance" }],
    messages: [], tools: Object.fromEntries(["read", "skill", "execute", "flow_control", "flow_inspect", "subagent"].map(name => [name, { description: name, input: { type: "object" as const } }])), options: {},
  }
}

test("only a shell-capable Librarian gets the optional ctx7 hint, not planning or explicit MCP turns", async () => {
  for (const scenario of ["default", "child", "owner", "no-shell", "denied", "planning", "mcp"]) {
    const event = context(scenario === "owner" ? "sisyphus" : "librarian")
    if (scenario !== "no-shell") event.tools.shell = { description: "shell", input: { type: "object" } }
    const snapshot = { metadata: {}, parentID: scenario === "child" ? "ses_parent" : undefined,
      permissions: scenario === "denied" ? [{ action: "shell", resource: "*", effect: "deny" }] : [] }
    const host = { ...catalogs, snapshot: snapshot as never, role: scenario === "planning" ? { role: "planning" as const } : undefined }
    await Effect.runPromise(composeContext(event, host, parseOptions(scenario === "mcp" ? { mcps: ["context7"] } : {})))
    const body = event.system.map(part => part.text).join("\n")
    expect({ scenario, suggested: body.includes("ctx7 search") }).toEqual({ scenario, suggested: ["default", "child"].includes(scenario) })
    expect(body).not.toMatch(/ctx7 setup|npx ctx7|tools\.context7/)
  }
})

test("planning prompts, native grants and templates follow the active checkout without rewriting input", async () => {
  const directory = mkdtempSync(join(tmpdir(), "iolaus-plan-prompts-"))
  try {
    const home = resolveHome(directory)
    mkdirSync(join(directory, ".iolaus"))
    const marker = join(directory, ".iolaus/plan-root")
    writeFileSync(join(directory, "Workspace.md"), "# Workspace")
    const render = async (name: AgentName, owner?: string) => {
      const event = context(name)
      if (name === "prometheus") event.messages = [{ role: "user", content: [{ type: "text", text: `${modeMarker("hyperplan")}\nAudit` }] }]
      const session = { get: () => Effect.succeed({ location: { directory: owner ? "/foreign" : directory },
        metadata: owner ? { iolaus_dag_run: "run", iolaus_dag_node: "ticket" } : {} }) } as never
      await Effect.runPromise(composeContext(event, { ...catalogs, session,
        ...(owner ? { flowChild: { scheduledChild: true, askAvailable: false, drainingQuestion: false }, role: { role: "ticket" as const, plan: "demo" } } : {}),
      }, parseOptions({}), home, () => Effect.succeed(owner ? { directory: owner, root: "work/plans" as const } : undefined)))
      return event.system.map(part => part.text).join("\n")
    }
    expect(await render("prometheus")).toContain(".iolaus/plans/<plan>/spec.md")
    writeFileSync(marker, "work/plans\n")
    const fixture = registry()
    await Effect.runPromise(Effect.scoped(registerAgents({ ...fixture.ctx, location: { directory } }, parseOptions({}), ALL_LANES)))
    const rules = fixture.agents.get("prometheus")!.permissions
    expect(evaluate("edit", "work/plans/demo/spec.md", rules)).toBe("allow")
    expect(evaluate("edit", ".iolaus/plans/demo/spec.md", rules)).toBe("deny")
    for (const name of ["prometheus", "momus", "sisyphus"] as const) {
      const text = await render(name)
      expect(text).toContain(join(directory, "work/plans"))
      expect(text).not.toContain(".iolaus/plans")
      if (name === "prometheus") expect(text).toContain("blocked_by")
    }
    expect(await render("atlas", directory)).toContain(join(directory, "work/plans"))
    rmSync(marker)
    expect(await render("atlas", directory)).toContain("Planning disabled")
    writeFileSync(marker, "work/plans\n")
    for (const template of ["hyperplan", "plan-review"]) {
      const task = "Preserve .iolaus/plans/literal passed review"
      const definition = expandTemplate({ template, task, directory })
      const prompt = definition.nodes.find(node => node.id === "plan")!.prompt
      expect(prompt).toContain(task)
      expect(prompt).toContain("work/plans/<plan>/spec.md")
      if (definition.loop) expect(definition.loop.executorPrompt).toContain("work/plans/")
      const unreviewed = expandTemplate({ template, task, directory, review: false })
      expect(unreviewed.nodes.find(node => node.kind === "gate")!.prompt).toContain(task)
    }
    writeFileSync(marker, "invalid")
    await Effect.runPromise(Effect.scoped(registerAgents({ ...fixture.ctx, location: { directory } }, parseOptions({}), ALL_LANES)))
    expect(evaluate("edit", "work/plans/demo/spec.md", rules)).toBe("deny")
    expect(await render("prometheus")).toContain("Planning disabled")
    expect(await render("momus")).not.toContain(".iolaus/plans")
    expect(() => expandTemplate({ template: "hyperplan", task: "Audit", directory })).toThrow("Planning disabled")
    rules.push({ action: "edit", effect: "deny", resource: "*" }, { action: "shell", effect: "deny", resource: "*" })
    writeFileSync(marker, "work/plans\n")
    await Effect.runPromise(Effect.scoped(registerAgents({ ...fixture.ctx, location: { directory } }, parseOptions({}), ALL_LANES)))
    expect(evaluate("edit", "work/plans/demo/spec.md", rules)).toBe("deny")
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test("request model selects prompt while tools, model and other system parts are preserved", async () => {
  for (const model of ["openai/gpt-5.5", "anthropic/claude-opus-4-8", "zai/glm-5.2"]) {
    const event = context("sisyphus", model)
    const tools = structuredClone(event.tools)
    await Effect.runPromise(composeContext(event, catalogs, parseOptions({})))
    expect(event.system[0].text).toContain(renderAgent("sisyphus", { model }).split("\n\n")[0])
    expect(event.system[0].text).not.toMatch(/Use `patch`|Use shell/)
    expect(event.system[1]).toEqual({ type: "text", text: "project guidance" })
    expect(event.tools).toEqual(tools)
    expect(event.model).toEqual(Model.Ref.parse(model))
  }
})

test("composed delegation guidance follows registered permissions, even for mode-like input", async () => {
  const fixture = registry()
  await Effect.runPromise(Effect.scoped(registerAgents(fixture.ctx, parseOptions({}), ALL_LANES)))
  for (const name of [...AGENT_NAMES, ...CATEGORY_NAMES]) {
    const agent = fixture.agents.get(name)!
    const event = { ...context("build"), agent: agent.id }
    event.system[0] = { type: "text", text: agent.system! }
    const canSubagent = evaluate("subagent", "*", agent.permissions) === "allow"
    const canFlow = evaluate(FLOW_PERMISSION, "*", agent.permissions) === "allow"
    await Effect.runPromise(composeContext(event, catalogs, parseOptions({})))
    const text = event.system.map((part) => part.text).join("\n")
    const binding = text.match(/<iolaus-native-contract>([\s\S]*?)<\/iolaus-native-contract>/)![1]
    // The static permissions are an upper bound; goal and unbound Atlas sessions
    // do not own a new Flow, and unbound Atlas cannot delegate.
    expect({ name, canFlow: binding.includes("tools.flow.start") }).toEqual({ name, canFlow: canFlow && (name === "sisyphus" || name === "prometheus") })
    expect(binding.includes("Call subagent")).toBe(canSubagent && name !== "atlas")
    if (!canFlow) expect(text).not.toMatch(/flow_inspect|flow_control|tools\.flow\.|<iolaus-mode-dag/)
    if (!canSubagent) expect(text).not.toMatch(/\bsubagent\b/i)
    if (evaluate(SESSION_INTERRUPT_TOOL, "*", agent.permissions) === "deny") expect(text).not.toContain("tools.opencode.session.interrupt")
    if (name === "multimodal-looker") expect(binding).not.toMatch(/shell|edit|execute|skill|glob|grep|tools\.\w/)
    if (!canFlow) {
      event.system[0] = { type: "text", text: agent.system! }
      event.messages = [{ role: "user", content: [{ type: "text", text: "ulw inspect this task" }] }]
      await Effect.runPromise(composeContext(event, catalogs, parseOptions({})))
      expect(event.system[0].text).toMatch(/switch did not take effect/)
      expect(event.system[0].text).not.toMatch(/flow_inspect|flow_control|tools\.flow\.|<iolaus-mode-dag/)
    }
  }
})

test("mode composition binds native and home contracts once for Iolaus and native agents", async () => {
  const home = "<iolaus-home>Config: /test/iolaus.json; state: /test/iolaus.db</iolaus-home>"
  for (const agent of ["sisyphus", "build"] as const) {
    const event = context(agent)
    event.messages = [{ role: "user", content: [{ type: "text", text: `${modeMarker("ultrawork")}\nDo the work` }] }]
    await Effect.runPromise(composeContext(event, catalogs, parseOptions({}), home))
    const text = event.system.map((part) => part.text).join("\n")
    expect(text.match(/<iolaus-native-contract>/g)).toHaveLength(1)
    expect(text.match(/<iolaus-home>/g)).toHaveLength(1)
    expect(event.system.at(-1)!.text).not.toContain("<iolaus-native-contract>")
    expect(event.system.at(-1)!.text).toContain('<iolaus-mode-dag template="ultrawork">')
    expect(event.system[1].text).toBe("project guidance")
  }
})

test("skill locations distinguish project files, user paths and virtual or packaged skills", () => {
  for (const [path, expected] of [
    ["/test/.agents/skills/layout/SKILL.md", "project"],
    ["/test/..notes/skills/layout/SKILL.md", "project"],
    ["/test/../custom/layout/SKILL.md", "user"],
    ["/test-other/skills/layout/SKILL.md", "user"],
    ["/Users/example/.agents/skills/layout/SKILL.md", "user"],
    ["/Users/example/.claude/skills/layout/SKILL.md", "user"],
    ["/Users/example/.config/opencode/skills/layout/SKILL.md", "user"],
    ["/Users/example/.opencode/skills/layout/SKILL.md", "user"],
    ["/custom/user-skills/layout/SKILL.md", "user"],
    ["/opt/homebrew/share/skills/layout/SKILL.md", "user"],
    ["/test/node_modules/plugin/skills/layout/SKILL.md", "plugin"],
    ["/Users/example/.cache/opencode/npm/package/node_modules/plugin/skills/layout/SKILL.md", "plugin"],
    ["/custom/node_modules-extra/layout/SKILL.md", "user"],
    ["skill://opencode/SKILL.md", "plugin"],
    ["embedded://layout/SKILL.md", "plugin"],
    ["https://example.com/skills/layout/SKILL.md", "plugin"],
    ["http://example.com/skills/layout/SKILL.md", "plugin"],
    ["skills/layout/SKILL.md", "plugin"],
    ["~/.claude/skills/layout/SKILL.md", "plugin"],
    ["", "plugin"],
    [undefined, "plugin"],
  ] as const) expect({ path, location: skillLocation(path, "/test") }).toEqual({ path, location: expected })
  expect(skillLocation("/custom/skills/layout/SKILL.md", undefined)).toBe("user")
  expect(skillLocation("/custom/skills/layout/SKILL.md", "")).toBe("user")
})

test("composeContext omits manual-only skills and renders project and user skills with priority", async () => {
  const data = [
    { id: "qa-project-layout", path: "/test/.agents/skills/layout/SKILL.md", autoinvoke: true },
    { id: "qa-user-motion", path: "/Users/example/.agents/skills/motion/SKILL.md" },
    { id: "qa-custom-browser", path: "/custom/skills/browser/SKILL.md", autoinvoke: true },
    { id: "qa-builtin", path: "skill://builtin/SKILL.md" },
    { id: "qa-package", path: "/test/node_modules/plugin/skills/layout/SKILL.md" },
    { id: "qa-missing-path" },
    { id: "qa-relative-path", path: "skills/layout/SKILL.md" },
    { id: "qa-manual-only", path: "/test/.agents/skills/manual/SKILL.md", autoinvoke: false },
    { id: "qa-manual-plugin", path: "skill://manual/SKILL.md", autoinvoke: false },
  ]
  const live = {
    ...catalogs,
    skill: { list: () => Effect.succeed({ location: { directory: "/test" }, data }) },
  } as never as typeof catalogs
  for (const model of ["openai/gpt-5.4", "anthropic/claude-opus-5-5"]) {
    const event = context("sisyphus", model)
    await Effect.runPromise(composeContext(event, live, parseOptions({})))
    const prompt = event.system[0].text
    expect(prompt).toMatch(/YOUR SKILLS \(PRIORITY\).*qa-project-layout \(project\).*qa-user-motion \(user\).*qa-custom-browser \(user\)/)
    expect(prompt).toMatch(/Built-in.*qa-builtin.*qa-package.*qa-missing-path.*qa-relative-path/)
    expect(prompt).not.toContain("qa-manual-only")
    expect(prompt).not.toContain("qa-manual-plugin")
  }
})

test("homerepo stays out of ambient catalogs without mutating the host registry", async () => {
  const data = [homerepoSkill(), { id: "qa-user-auto", path: "/user/.agents/skills/auto/SKILL.md", autoinvoke: true }]
  const before = structuredClone(data)
  const live = {
    ...catalogs,
    skill: { list: () => Effect.succeed({ location: { directory: "/test" }, data }) },
  } as never as typeof catalogs
  expect(skillLocation(homerepoSkill().path, "/test")).toBe("plugin")
  for (const agent of ["sisyphus", "hephaestus"] as const) {
    for (const model of ["openai/gpt-5.5", "anthropic/claude-opus-5-5"]) {
      const event = context(agent, model)
      await Effect.runPromise(composeContext(event, live, parseOptions({})))
      const prompt = event.system.map((part) => part.text).join("\n")
      expect(prompt).toContain("qa-user-auto")
      expect(prompt.replaceAll(/tools\.homerepo(?:\.\w+)?/g, "")).not.toContain("homerepo")
      expect(prompt).not.toContain(homerepoSkill().description!)
      expect(prompt).not.toContain(homerepoSkill().content)
      expect(data).toEqual(before)
    }
  }
})

test("composeContext canonicalizes symlinked project roots and skill files", async () => {
  const fixtures = join(process.cwd(), ".iolaus")
  mkdirSync(fixtures, { recursive: true })
  const root = mkdtempSync(join(fixtures, "skill-location-"))
  try {
    const project = join(root, "project")
    const linkedProject = join(root, "linked-project")
    mkdirSync(project)
    symlinkSync(project, linkedProject)
    const path = join(project, "SKILL.md")
    writeFileSync(path, "# Layout")
    const linkedSkill = join(root, "linked-skill.md")
    symlinkSync(path, linkedSkill)
    const packageDir = join(project, "node_modules", "plugin")
    mkdirSync(packageDir, { recursive: true })
    const packageSkill = join(packageDir, "SKILL.md")
    writeFileSync(packageSkill, "# Packaged")
    const linkedPackage = join(project, "packaged.md")
    symlinkSync(packageSkill, linkedPackage)
    expect(skillLocation(linkedPackage, project)).toBe("plugin")
    for (const [skillPath, projectDir] of [
      [realpathSync(path), linkedProject], [join(linkedProject, "SKILL.md"), project], [linkedSkill, linkedProject],
    ]) {
      const live = {
        ...catalogs,
        skill: { list: () => Effect.succeed({ location: { directory: projectDir }, data: [{ id: "qa-linked-layout", path: skillPath }] }) },
      } as never as typeof catalogs
      const event = context("sisyphus", "openai/gpt-5.4")
      await Effect.runPromise(composeContext(event, live, parseOptions({})))
      expect(event.system[0].text).toMatch(/YOUR SKILLS \(PRIORITY\).*qa-linked-layout \(project\)/)
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test("the routing gate is reserved for the top-level Sisyphus orchestrator", async () => {
  const sisyphus = context("sisyphus")
  sisyphus.tools.flow_inspect = sisyphus.tools.read
  await Effect.runPromise(composeContext(sisyphus, catalogs, parseOptions({})))
  expect(sisyphus.system[0].text).toContain("<iolaus-delegation-routing>")

  const worker = context("hephaestus")
  worker.tools.flow_inspect = worker.tools.read
  await Effect.runPromise(composeContext(worker, catalogs, parseOptions({})))
  expect(worker.system[0].text).not.toContain("<iolaus-delegation-routing>")
  expect(worker.system[0].text).toContain("Do not create a flow of your own")
  for (const session of [{ parentID: "ses_parent" }, { metadata: { iolaus_dag_node: "implement" } }]) {
    const child = context()
    child.tools.flow_inspect = child.tools.read
    const nested = { ...catalogs, session: { get: () => Effect.succeed(session) } } as never as typeof catalogs
    await Effect.runPromise(composeContext(child, nested, parseOptions({})))
    expect(child.system[0].text).not.toContain("<iolaus-delegation-routing>")
  }
})

test("Sisyphus lists the delegable specialists with OMO's prompt metadata and other subagents without triggers", async () => {
  const subagent = (id: string) => ({ ...Agent.Info.default(Agent.ID.make(id)), mode: "subagent" as const, description: `${id} agent.` })
  const listed = ["oracle", "explore", "librarian", "metis", "momus", "multimodal-looker", "general"].map(subagent)
  const live = {
    ...catalogs,
    agent: { list: () => Effect.succeed({ location: { directory: "/test" }, data: listed }) },
    skill: { list: () => Effect.succeed({ location: { directory: "/test" }, data: [] }) },
  } as never as Parameters<typeof composeContext>[1]
  const metadata: Record<string, AgentPromptMetadata> = {
    oracle: ORACLE_PROMPT_METADATA, explore: EXPLORE_PROMPT_METADATA, librarian: LIBRARIAN_PROMPT_METADATA,
    metis: metisPromptMetadata, momus: momusPromptMetadata, "multimodal-looker": MULTIMODAL_LOOKER_PROMPT_METADATA,
  }
  const untriggered: AgentPromptMetadata = { category: "specialist", cost: "CHEAP", triggers: [] }
  const available = (pick: (id: string) => AgentPromptMetadata) => listed.map((agent) => ({ name: String(agent.id), description: agent.description, metadata: pick(String(agent.id)) }))
  const tools = [{ name: "read", category: "other" as const }]
  for (const model of ["openai/gpt-5.5", "anthropic/claude-opus-5-5"]) {
    const expected = bindNative(renderAgent("sisyphus", { model, tools, agents: available((id) => metadata[id] ?? untriggered) }))
    // The metadata is observable: the same catalog without it renders a different prompt.
    expect(expected).not.toBe(bindNative(renderAgent("sisyphus", { model, tools, agents: available(() => untriggered) })))
    const event = context("sisyphus", model)
    await Effect.runPromise(composeContext(event, live, parseOptions({})))
    for (const [name, data] of Object.entries(metadata)) for (const trigger of data.triggers) {
      const entry = `→ \`${name}\` - ${trigger.trigger}`
      expect(expected).toContain(entry)
      expect(event.system[0].text).toContain(entry)
    }
  }
})

test("ordinary native requests and user-owned agent prompts remain unchanged", async () => {
  for (const agent of ["build", "sisyphus"] as const) {
    const event = context(agent)
    event.system = [{ type: "text", text: "user-owned" }, ...event.system.slice(1)]
    const before = structuredClone(event)
    await Effect.runPromise(composeContext(event, catalogs, parseOptions({})))
    expect(event).toEqual(before)
  }
})

test("mode requires explicit marker and resets with the next user request", async () => {
  expect(explicitMode("Explain ultrawork and team modes")).toBeUndefined()
  expect(explicitMode(`Quoted: ${modeMarker("team")}\n`)).toBeUndefined()
  expect(explicitMode("/team inspect this")).toBe("team")
  expect(explicitMode("/iolaus-team inspect this")).toBeUndefined()
  expect(explicitMode("/teamwork now")).toBeUndefined()
  // OMO-style keywords at the start of a prompt select the matching mode.
  expect(explicitMode("ulw fix the build")).toBe("ultrawork")
  expect(explicitMode("ultrawork fix the build")).toBe("ultrawork")
  expect(explicitMode("ulw plan the migration")).toBe("hyperplan")
  expect(explicitMode("ulw-plan the migration")).toBe("hyperplan")
  expect(explicitMode("mass-ulw migrate every service")).toBe("mass-ulw")
  expect(explicitMode("ulwish it worked")).toBeUndefined()
  const event = context("build")
  event.messages = [{ role: "user", content: [{ type: "text", text: `${modeMarker("ultrawork")}\nDo the work` }] }]
  await Effect.runPromise(composeContext(event, catalogs, parseOptions({})))
  const { modeDagInstruction } = await import("../src/prompts/modes/mode-dag")
  const ultraworkSystem = `${renderMode("ultrawork", "openai/gpt-5.5")}\n\n${modeDagInstruction("ultrawork")}`
  expect(event.system.at(-1)?.text).toBe(ultraworkSystem)
  const forwarded = context("build")
  forwarded.messages = [...event.messages, { role: "user", content: [{ type: "text", text: "/team work" }], metadata: { sessionOrigin: { sessionID: "ses_source" } } }]
  const original = structuredClone(forwarded)
  await Effect.runPromise(composeContext(forwarded, catalogs, parseOptions({})))
  expect(forwarded).toEqual(original)
  const wake = context("build")
  wake.messages = [...event.messages, {
    role: "user", content: [{ type: "text", text: "Iolaus Flow notice: The run completed." }],
    metadata: { iolaus_flow_notice: "event-id" },
  }]
  await Effect.runPromise(composeContext(wake, catalogs, parseOptions({})))
  expect(wake.system.some(part => part.text.includes("<iolaus-mode-dag"))).toBe(false)
  const next = context("build")
  next.messages = [...wake.messages, { role: "user", content: [{ type: "text", text: "A different request" }] }]
  const before = structuredClone(next)
  await Effect.runPromise(composeContext(next, catalogs, parseOptions({})))
  expect(next).toEqual(before)
})

test("mode dispatch preserves host and user parts, including a matching native prefix", async () => {
  const event = context("build")
  event.system = [
    { type: "text", text: `${NATIVE_DEFAULT_PROMPT_PREFIX}. Help the user.\n\n# Delegation\nDo not spawn subagents.` },
    { type: "text", text: "# Your Model\n- Name: GPT-5.5" },
    { type: "text", text: "Here is some useful information about the environment\n<env>...</env>\n# Code Mode\nUse execute." },
    { type: "text", text: "Instructions from: AGENTS.md\nproject guidance" },
  ]
  event.messages = [{ role: "user", content: [{ type: "text", text: `${modeMarker("ultrawork")}\nDo the work` }] }]
  await Effect.runPromise(composeContext(event, catalogs, parseOptions({})))
  const texts = event.system.map((part) => part.text)
  expect(texts[0]).toStartWith(NATIVE_DEFAULT_PROMPT_PREFIX)
  expect(texts[0]).toContain("Do not spawn subagents")
  expect(texts[1]).toBe("# Your Model\n- Name: GPT-5.5")
  expect(texts[2]).toContain("# Code Mode")
  expect(texts[3]).toContain("project guidance")
  const { modeDagInstruction } = await import("../src/prompts/modes/mode-dag")
  expect(texts.at(-1)).toBe(`${renderMode("ultrawork", "openai/gpt-5.5")}\n\n${modeDagInstruction("ultrawork")}`)
  expect(event.system).toHaveLength(6)
})

test("ultrawork context pins explicit tier and review flags from the latest real user request", async () => {
  for (const [text, expected] of [
    ["ulw heavy fix auth", { tier: "heavy", task: "fix auth" }],
    ["ulw --heavy fix auth", { tier: "heavy", task: "fix auth" }],
    ["/ultrawork --heavy fix auth", { tier: "heavy", task: "fix auth" }],
    ['"/ultra --heavy fix auth"', { tier: "heavy", task: "fix auth" }],
    ["/ulw heavy fix auth", { tier: "heavy", task: "fix auth" }],
    [`${modeMarker("ultrawork")}\n--heavy fix auth`, { tier: "heavy", task: "fix auth" }],
    [`${modeMarker("ultrawork")}\nheavy fix auth`, { tier: "heavy", task: "fix auth" }],
    ["ulw light fix typo", { tier: "light", task: "fix typo" }],
    ["ulw --light fix typo", { tier: "light", task: "fix typo" }],
    ["ulw --no-review fix typo", { review: false, task: "fix typo" }],
    ["ulw --heavy --no-review fix auth", { tier: "heavy", review: false, task: "fix auth" }],
  ] as const) {
    const event = context("build")
    event.messages = [
      { role: "user", content: [{ type: "text", text }] },
    ]
    await Effect.runPromise(composeContext(event, catalogs, parseOptions({})))
    const { task, ...options } = expected
    expect(event.messages[0].content).toEqual([{ type: "text", text }])
    const instruction = event.system.at(-1)!.text
    expect(instruction).not.toContain(task)
    for (const [key, value] of Object.entries(options)) expect(instruction).toContain(`"${key}": ${JSON.stringify(value)}`)
  }
})

test("native children and unreadable sessions never receive mode prompts", async () => {
  for (const agent of ["sisyphus", "build", "general"] as const) {
    for (const get of [() => Effect.succeed({ parentID: "parent" }), () => Effect.fail("missing")]) {
      const event = { ...context(agent === "general" ? "build" : agent), agent: Agent.ID.make(agent) }
      event.messages = [{ role: "user", content: [{ type: "text", text: "/ultra --heavy fix" }] }]
      await Effect.runPromise(composeContext(event, { ...catalogs, session: { get } as never }, parseOptions({})))
      expect(event.system.some((part) => part.text.includes("<iolaus-mode-dag"))).toBe(false)
    }
  }
})

test("empty mode requests ask for a task instead of starting a template", async () => {
  for (const text of ["/ultra --heavy --no-review", "ulw plan", "/team", "<iolaus-mode:ultrawork>\n"]) {
    const event = context("build")
    event.messages = [{ role: "user", content: [{ type: "text", text }] }]
    await Effect.runPromise(composeContext(event, catalogs, parseOptions({})))
    expect(event.system.at(-1)?.text).toMatch(/ask .*task/i)
    expect(event.system.at(-1)?.text).not.toContain("<iolaus-mode-dag")
  }
})

test("explicit ultrawork flags never inject owner mode instructions into scheduled children", async () => {
  const child = context("build")
  child.messages = [{ role: "user", content: [{ type: "text", text: `${modeMarker("ultrawork")}\n--heavy fix auth` }] }]
  await Effect.runPromise(composeContext(child, {
    ...catalogs, flowChild: { scheduledChild: true, askAvailable: false, drainingQuestion: false },
  }, parseOptions({})))
  expect(child.system.some((part) => part.text.includes("<iolaus-mode-dag"))).toBe(false)
  expect(child.system.at(-1)?.text).toContain("<iolaus-flow-child>")
})

test("omitted agent and mode selections disable their context paths", async () => {
  const event = context()
  event.messages = [{ role: "user", content: [{ type: "text", text: `${modeMarker("team")}\nWork` }] }]
  const before = structuredClone(event)
  await Effect.runPromise(composeContext(event, catalogs, parseOptions({ agents: [], modes: [] })))
  expect(event).toEqual(before)
})

test("owner modes launch a Flow but scheduled work and loop fixes never receive their mode body", async () => {
  const { modeDagInstruction, DAG_CHILD_MARKER } = await import("../src/prompts/modes/mode-dag")
  const { expandTemplate } = await import("../src/dag/templates")
  expect(modeDagInstruction("ultrawork")).toContain('"template": "ultrawork"')
  expect(modeDagInstruction("hyperplan")).toContain('"template": "hyperplan"')
  expect(modeDagInstruction("team")).toContain("team_lead start")
  expect(modeDagInstruction("team")).not.toContain("tools.flow.template")
  const definition = expandTemplate({ template: "ultrawork", tier: "heavy", task: "t" })
  for (const prompt of [definition.nodes.find((node) => node.id === "work")!.prompt, definition.loop!.executorPrompt]) {
    expect(prompt).toContain(DAG_CHILD_MARKER)
    const child = context("build")
    child.system[0] = { type: "text", text: NATIVE_DEFAULT_PROMPT_PREFIX }
    child.messages = [{ role: "user", content: [{ type: "text", text: prompt }] }]
    await Effect.runPromise(composeContext(child, {
      ...catalogs, flowChild: { scheduledChild: true, askAvailable: false, drainingQuestion: false },
    }, parseOptions({})))
    expect(child.system).toHaveLength(3)
    expect(child.system[0].text).toBe(NATIVE_DEFAULT_PROMPT_PREFIX)
    expect(child.system.at(-1)?.text).toContain("<iolaus-flow-child>")
    expect(child.system.some((part) => part.text.includes("<iolaus-mode-dag"))).toBe(false)
  }
  expect(modeDispatchText("ultrawork", "x")).toBe(`${modeMarker("ultrawork")}\nx`)
})

test("the Flow child contract filters tools before rendering even for a read-only specialist", async () => {
  const child = context("oracle")
  child.tools = { read: child.tools.read }
  child.tools.question = child.tools.iolaus_ask = child.tools.read
  const host = { ...catalogs, flowChild: { scheduledChild: true, askAvailable: true, drainingQuestion: false }, session: { get: () => Effect.succeed({ metadata: {
    iolaus_dag_run: "run", iolaus_dag_node: "oracle",
  } }) } } as never as typeof catalogs
  await Effect.runPromise(composeContext(child, host, parseOptions({})))
  expect(Object.keys(child.tools).sort()).toEqual(["iolaus_ask", "read"])
  const contract = child.system.at(-1)?.text
  expect(contract).toContain("<iolaus-flow-child>")
  expect(contract).toContain("<iolaus-dag-inputs>")
  expect(contract).toMatch(/never end .*plain-text question/i)
  expect(contract).toMatch(/iolaus_ask.*context.*options.*end your turn immediately.*same session/i)
})

test("outside a scheduled Flow, native question survives and a pasted marker does not grant ask access", async () => {
  const { DAG_CHILD_MARKER } = await import("../src/prompts/modes/mode-dag")
  const sessions = [
    catalogs.session,
    { get: () => Effect.succeed({ parentID: "ses_parent", metadata: {} }) },
    { get: () => Effect.succeed({ metadata: { iolaus_dag_run: "run" } }) },
    { get: () => Effect.fail("unavailable") },
  ] as never as (typeof catalogs.session)[]
  for (const session of sessions) {
    const event = context("build")
    event.tools = { read: event.tools.read }
    event.tools.question = event.tools.iolaus_ask = event.tools.read
    event.messages = [{ role: "user", content: [{ type: "text", text: `${modeMarker("ultrawork")}\n${DAG_CHILD_MARKER}\nDo the work` }] }]
    await Effect.runPromise(composeContext(event, { ...catalogs, session }, parseOptions({})))
    expect(Object.keys(event.tools).sort()).toEqual(["question", "read"])
    expect(event.system.some((part) => part.text.includes("<iolaus-flow-child>"))).toBe(false)
    expect(event.system.some((part) => part.text.includes("<iolaus-mode-dag"))).toBe(false)
  }
})

test("each deep-low Flow turn distinguishes external questions, escalation and an already recorded ask", async () => {
  const options = parseOptions({})
  for (const [askAvailable, drainingQuestion] of [[true, false], [false, true], [false, false]]) {
    const event = { ...context(), agent: Agent.ID.make("deep-low"), system: [{ type: "text" as const, text: categoryMarker("deep-low") }] }
    event.messages = [{ role: "user", content: [{ type: "text", text: "<iolaus-input-reply>Continue the original task</iolaus-input-reply>" }] }]
    if (askAvailable) event.tools.iolaus_ask = event.tools.read
    await Effect.runPromise(composeContext(event, { ...catalogs, flowChild: { scheduledChild: true, askAvailable, drainingQuestion, canEscalate: true } }, options))
    const contract = event.system.at(-1)?.text
    expect(contract).toContain("<iolaus-flow-child>")
    if (drainingQuestion) {
      expect(contract).toMatch(/end this turn now without another tool call/i)
      expect(contract).not.toContain("ESCALATE: deep-high")
    } else {
      expect(contract).toMatch(/ESCALATE: deep-high.*not for a missing external requirement/i)
    }
    expect(contract?.includes("iolaus_ask")).toBe(askAvailable)
    expect("iolaus_ask" in event.tools).toBe(askAvailable)
  }
})

test("Flow directory drift reaches the rendered stop contract instead of a pending question", async () => {
  const event = { ...context(), agent: Agent.ID.make("deep-low"), tools: {}, system: [{ type: "text" as const, text: categoryMarker("deep-low") }] }
  const directoryDrift = "Execution directory drift for work; expected /project, got /elsewhere. Stop this turn."
  await Effect.runPromise(composeContext(event, { ...catalogs, flowChild: { scheduledChild: true, askAvailable: false, drainingQuestion: false, directoryDrift } }, parseOptions({})))
  expect(event.system.at(-1)?.text).toContain(directoryDrift)
  expect(event.system.at(-1)?.text).not.toContain("Your question is pending")
  expect(Object.keys(event.tools)).toEqual([])
})

test("ids and display names are the bare lane names; explore replaces the host agent with its own rules", async () => {
  const fixture = registry()
  await Effect.runPromise(Effect.scoped(registerAgents(fixture.ctx, parseOptions({}), ALL_LANES)))
  const name = (id: string) => String(fixture.agents.get(id)?.name)
  expect(name("sisyphus")).toBe("Sisyphus")
  expect(name("sisyphus-junior")).toBe("Sisyphus Junior")
  expect(name("multimodal-looker")).toBe("Multimodal Looker")
  expect(name("deep-high")).toBe("Deep High")
  expect(name("quick")).toBe("Quick")
  expect(name("explore")).toBe("Explore")
  expect([...fixture.agents.keys()].some((id) => id.startsWith("iolaus-"))).toBe(false)
  // Preserve the host defaults underneath the role's restrictions. The separate
  // takeover test above covers a host-supplied restricted Explore allowlist.
  const rules = fixture.agents.get("explore")!.permissions
  const hostDefaults = Agent.Info.default(Agent.ID.make("explore")).permissions
  expect(rules.slice(0, hostDefaults.length)).toEqual(hostDefaults)
  expect(evaluate("shell", "*", rules)).toBe("allow")
  expect(evaluate("edit", "*", rules)).toBe("deny")
  // A second registration pass is a no-op.
  const once = structuredClone([...fixture.agents.values()])
  await Effect.runPromise(Effect.scoped(registerAgents(fixture.ctx, parseOptions({}), ALL_LANES)))
  expect([...fixture.agents.values()]).toEqual(once)
})

test("mode commands register under their short names", async () => {
  const names: string[] = []
  await Effect.runPromise(Effect.scoped(registerModes({
    command: { transform: (run) => Effect.sync(() => { run({ add: (definition) => { names.push(definition.name) } }); return { dispose: Effect.void } }) },
    session: { prompt: () => Effect.succeed(undefined) } as never,
  }, parseOptions({}))))
  // Mode commands, their OMO-style aliases, then the role commands. `mass-ulw`
  // and the aliases are registered from the same table the parser reads.
  expect(names).toEqual([
    "project", "wiki", "ultrawork", "hyperplan", "team", "mass-ulw",
    "ulw", "ultra", "ulw-plan", "ulw-execute",
    "goal", "start-work",
  ])
  const only: string[] = []
  await Effect.runPromise(Effect.scoped(registerModes({
    command: { transform: (run) => Effect.sync(() => { run({ add: (definition) => { only.push(definition.name) } }); return { dispose: Effect.void } }) },
    session: { prompt: () => Effect.succeed(undefined) } as never,
  }, parseOptions({ agents: ["sisyphus"], modes: ["ultrawork"] }))))
  expect(only).toEqual(["project", "wiki", "ultrawork", "ulw", "ultra"])
})
