import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { isAbsolute, join } from "node:path"
import { compileFlowInput } from "../src/dag/compile"
import { Agent, Model } from "@opencode/plugin"
import { Session } from "@opencode/schema/session"
import type { SessionContext } from "@opencode/plugin/effect/session"
import { Effect } from "effect"
import { composeContext } from "../src/host/context"
import { resolveHomePolicy } from "../src/config/home-policy"
import { parseHomeRepo, parseOptions } from "../src/config/options"
import { agentMarker, categoryMarker } from "../src/host/registration"
import { buildIolausFlowSection } from "../src/prompts/sections/iolaus-flow-section"
import { astraSpecialists } from "../src/prompts/sections/astra-specialists"
import { buildSisyphusPromptForModel } from "../src/prompts/agents/sisyphus/route"
import { buildGeminiSisyphusPrompt } from "../src/prompts/agents/sisyphus/gemini"
import { buildDynamicHephaestusPrompt, getHephaestusPromptSource } from "../src/prompts/agents/hephaestus/route"
import { buildSisyphusJuniorPrompt, getSisyphusJuniorPromptSource } from "../src/prompts/agents/junior/route"
import { buildGpt63AstraSisyphusPrompt } from "../src/prompts/agents/sisyphus/gpt-6-3-astra"
import { buildGpt6AstraSisyphusPrompt } from "../src/prompts/agents/sisyphus/gpt-6-astra"
import { momusPromptMetadata } from "../src/prompts/agents/specialists/momus"
import { buildDelegationTable } from "../src/prompts/sections/dynamic-agent-core-sections"
import { buildCategorySkillsDelegationGuide } from "../src/prompts/sections/dynamic-agent-category-skills-guide"
import type { AvailableCategory, AvailableSkill } from "../src/prompts/sections/dynamic-agent-prompt-types"
import { bindNative, renderAgent, renderCategory, renderMode } from "../src/prompts/render"
import { capabilityContract, nativeBindings, NATIVE_ROUTING_GATE } from "../src/prompts/native-bindings"
import { DAG_CHILD_MARKER, modeDagInstruction, parseUltraworkDirective } from "../src/prompts/modes/mode-dag"
import { AGENT_NAMES, CATEGORY_NAMES, MODE_NAMES, modeMarker } from "../src/prompts/catalog"
import { categorizeTools, getToolsPromptDisplay } from "../src/prompts/sections/dynamic-agent-tool-categorization"
import { homerepoSkill } from "../src/skills"
import { HOMEREPO_MUTATION_TOOLS } from "../src/homerepo/schema"
import { PLAN_FORMAT } from "../src/config/plan-format"
import { ROLE_CONTRACTS } from "../src/roles/contract"
import { MUTATION_TOOLS } from "../src/config/verification"
import { ASTRA_63_ORACLE_METADATA, ORACLE_PROMPT_METADATA } from "../src/prompts/agents/specialists/oracle"
import { buildClaudeOpus5SisyphusPrompt } from "../src/prompts/agents/sisyphus/claude-opus-5"
import { buildClaudeOpus55SisyphusPrompt } from "../src/prompts/agents/sisyphus/claude-opus-5-5"

/**
 * The failure this guards against: a prompt told the model to call `todowrite`
 * or `task_create`, or to wait for a `[SYSTEM REMINDER - TODO CONTINUATION]`
 * hook, none of which this harness registers. A model that follows such a line
 * either calls a missing tool or stops waiting for a nudge that never comes.
 */
const ABSENT = [
  /interactive_bash/, /task_id/, /Final Verification Wave/, /DURABLE NOTEPAD/,
  /All todos marked completed/i, /Manage todos/i, /\blsp_\w+/, /\btask\(/,
  /\bLspDiagnostics\b/, /\bLspGotoDefinition\b/, /\bLspFindReferences\b/, /\bLspSymbols\b/, /\bAstGrepSearch\b/, /LINE#ID/,
  /context7_resolve-library-id|context7_query-docs|grep_app_searchGitHub|websearch_exa/,
  /<system-reminder>/, /\.omo\//,
  /todowrite/i, /task_create/i, /TaskCreate/, /TaskUpdate/, /task_update/,
  /TODO CONTINUATION/, /TASK CONTINUATION/, /background_output/, /background_cancel/,
  /no cancel tool/i,
  /load_skills/, /run_in_background/, /subagent_type/, /call_omo_agent/, /delegate_task/,
  // OMO's tool names are distinct from the scoped team_lead / team_member pair.
  /team_(?:create|task|send|shutdown|delete|approve|list)/, /update_plan/, /oh-my-opencode/,
  // The retained planning skill is not shipped; the planner doctrine is the prompt.
  /`ulw-plan`|skill\(name="ulw-plan"\)/,
  /git-master/, /tauri-macos-craft/, /`frontend`/,
  // There is no `plan` agent in the catalog, and goal tools are Hephaestus-only.
  // Commit discipline belongs to the user's authorization, not to a mode prompt.
  /agent:\s*"plan"/, /\bplan agent\b/i, /\bCommit frequently\b/,
  /\bapply_patch\b/, /\blsp\s+(?:clean|checks)\b/i, /\bcreate todos\b/i, /\bvia Bash\b/, /\bUse Bash\b/,
  /background task IDs/, /Use the flow for (?:progress )?tracking/, /\btaskId\b/,
]

function expectNoAbsentTools(text: string, where: string, goalOwner = false) {
  for (const pattern of ABSENT) expect({ where, match: text.match(pattern)?.[0] }).toEqual({ where, match: undefined })
  if (!goalOwner) expect({ where, goal: text.match(/\bcreate_goal\b/)?.[0] }).toEqual({ where, goal: undefined })
}

const GEMINI_MODELS = ["google/gemini-4", "bryan/gemini-4-neon", "bryan/gemini-4-hydrogen", "bryan/gemini-4-carbon"]

const CONTRACT_MODELS = [
  "openai/gpt-5.3-codex", "openai/gpt-6.2-astra",
  "anthropic/claude-opus-4-7", "anthropic/claude-opus-4-8", "anthropic/claude-opus-5", "anthropic/claude-opus-5-5",
  "anthropic/claude-opus-5-6", "anthropic/claude-sonnet-5-6",
  "anthropic/claude-fable-5", "openai/gpt-5.4", "openai/gpt-5.5", "openai/gpt-5.6", "openai/gpt-6-astra",
  "openai/gpt-6.3-astra", "openai/gpt-6.2-sol", ...GEMINI_MODELS, "xai/grok-4-6", "moonshot/kimi-k2.6", "moonshot/kimi-k2.7",
  "moonshot/kimi-k3", "zhipu/glm-5.2", "custom/deepseek-v4", "custom/unknown-model",
]

for (const model of CONTRACT_MODELS) {
  test(`all rendered and composed prompt surfaces use native contracts on ${model}`, async () => {
    const catalogs = {
      agent: { list: () => Effect.succeed({ location: { directory: "/test" }, data: [
        ...AGENT_NAMES, ...CATEGORY_NAMES,
      ].map((name) => ({ ...Agent.Info.default(Agent.ID.make(name)), mode: "subagent" as const, description: name })) }) },
      skill: { list: () => Effect.succeed({ location: { directory: "/test" }, data: [] }) },
      session: { get: () => Effect.succeed({ parentID: undefined, metadata: {} }) },
    } as never as Parameters<typeof composeContext>[1]
    const options = parseOptions({})
    const compose = async (name: string, marker: string, mode?: typeof MODE_NAMES[number], scheduledChild = false) => {
      const event: SessionContext = {
        sessionID: Session.ID.make("ses_contract"), agent: Agent.ID.make(name), model: Model.Ref.parse(model),
        system: [{ type: "text", text: marker }],
        messages: mode ? [{ role: "user", content: [{ type: "text", text: `${modeMarker(mode)}\nVerify the requested change.` }] }] : [],
        tools: Object.fromEntries(["read", "glob", "grep", "shell", "skill", "execute", "subagent", "flow_inspect", "flow_control", "question", "iolaus_ask", "team_lead", "team_member"]
          .map((name) => [name, { description: name, input: { type: "object" as const } }])), options: {},
      }
      await Effect.runPromise(composeContext(event, {
        ...catalogs, flowChild: { scheduledChild, askAvailable: scheduledChild, drainingQuestion: false, canEscalate: scheduledChild },
      }, options))
      const text = event.system.map((part) => part.text).join("\n")
      expect(text).toContain("<iolaus-native-contract>")
      expect("team_lead" in event.tools).toBe(mode === "team")
      expect("team_member" in event.tools).toBe(false)
      expectNoAbsentTools(text, `composed ${name}/${mode ?? "agent"}/${model}`, name === "hephaestus")
      if (name === "sisyphus-junior" || CATEGORY_NAMES.some((category) => category === name)) {
        const denied = /\b(?:sub-?agents?|oracle|librarian|explore agents?|research children|tools\.flow\.|iolaus_flow|flow_(?:inspect|control)|(?:get|create|update)_goal|(?:opencode[._])?session[._]interrupt)\b/i
        expect({ name, scheduledChild, match: text.match(denied)?.[0] }).toEqual({ name, scheduledChild, match: undefined })
        expect(text.includes("ESCALATE: deep-high")).toBe(name === "deep-low")
        expect(text.includes("<iolaus-flow-child>")).toBe(scheduledChild)
        expect(text.includes("iolaus_ask")).toBe(scheduledChild)
        expect("iolaus_ask" in event.tools).toBe(scheduledChild)
        expect("question" in event.tools).toBe(!scheduledChild)
      }
    }
    for (const name of AGENT_NAMES) {
      expectNoAbsentTools(renderAgent(name, { model }), `agent ${name}/${model}`)
      await compose(name, agentMarker(name))
      if (name === "sisyphus-junior") await compose(name, agentMarker(name), undefined, true)
    }
    for (const name of CATEGORY_NAMES) {
      expectNoAbsentTools(renderCategory(name, model), `category ${name}/${model}`)
      await compose(name, categoryMarker(name))
      await compose(name, categoryMarker(name), undefined, true)
    }
    for (const mode of MODE_NAMES) {
      expectNoAbsentTools(renderMode(mode, model, "sisyphus"), `mode ${mode}/${model}`)
      const owner = mode === "hyperplan" ? "prometheus" : "sisyphus"
      await compose(owner, agentMarker(owner), mode)
    }
  })
}

test("homerepo exposes all three intents on one manually attached skill", () => {
  const { id, autoinvoke, content } = homerepoSkill()
  expect(String(id)).toBe("homerepo")
  expect(autoinvoke).toBe(false)
  for (const intent of ["init", "audit", "upgrade"]) expect(content).toContain(`@${id} ${intent}`)
  expectNoAbsentTools(content, "homerepo")
  expect(content).not.toMatch(/omo-0p3nc0d32|task-tools|iolaus_dag|\.iolaus\/worktrees\.local\.md/)
})

test("homerepo uses native worktree operations and routing selectors", () => {
  const { content } = homerepoSkill()
  const operations = ["status", "resolve", ...Array.from(HOMEREPO_MUTATION_TOOLS, name => name.slice("homerepo_".length))]
  for (const [, name] of content.matchAll(/\btools\.homerepo\.(\w+)/g)) expect(operations).toContain(name)
  for (const name of operations) expect(content).toMatch(new RegExp(`\\b${name}\\b`))
  for (const key of ["includeHealth", "nextCursor", "baseRef", "includeDependents", "flowTargets", "dryRun",
    "inheritSkills", "referenceMcp", "--base-ref", "--parallel", "--make-pr", "--ship"]) expect(content).toContain(key)
  for (const field of ["Repo", "Worktree", "Base ref"]) expect(content).toContain(`**${field}:**`)
})

test("homerepo policy examples validate Home-local, scoped global grant, and legacy schemas", () => {
  const { content } = homerepoSkill()
  const examples = [...content.matchAll(/```json\s+([\s\S]*?)```/g)]
    .map(([, json]) => JSON.parse(json) as Record<string, unknown>)
    .filter(example => "homeRepo" in example && typeof example.homeRepo === "object" && example.homeRepo !== null)
  const local = examples.filter(example => "repositories" in (example.homeRepo as Record<string, unknown>))
  const global = examples.filter(example => !("repositories" in (example.homeRepo as Record<string, unknown>)))
  expect(local.length).toBeGreaterThan(0)
  expect(global.length).toBeGreaterThan(0)
  const root = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-homerepo-skill-")))
  try {
    for (const example of local) {
      const repositories = (example.homeRepo as { repositories: Record<string, unknown> }).repositories
      const aliases = Object.keys(repositories)
      expect(aliases.length).toBeGreaterThan(0)
      const refs = aliases.map(name => {
        const dir = join(root, name)
        mkdirSync(dir, { recursive: true })
        return { name, path: dir, source: { type: "local" } }
      })
      writeFileSync(join(root, "iolaus.json"), JSON.stringify(example))
      const resolved = resolveHomePolicy(root, parseHomeRepo({}), refs)
      expect(resolved.local).toBe(true)
      expect(resolved.config.repositories.length).toBe(aliases.length)
      for (const repo of Object.values(repositories) as Array<Record<string, unknown>>) {
        expect("path" in repo).toBe(false)
        if (typeof repo.containerDir === "string") expect(isAbsolute(repo.containerDir)).toBe(false)
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
  let sawScopedGrant = false, sawLegacy = false
  for (const example of global) {
    const parsed = parseOptions(example)
    const homes = (example.homeRepo as { homes?: Array<Record<string, unknown>> }).homes ?? []
    if (homes.some(home => home.baseline !== undefined && home.repositories === undefined)) {
      sawScopedGrant = true
      expect(homes.every(home => typeof home.root === "string" && isAbsolute(home.root) && home.repositories === undefined)).toBe(true)
      expect(parsed.homeRepo.baselineGrants?.byHome.size).toBe(homes.length)
    }
    if (homes.some(home => Array.isArray(home.repositories))) {
      sawLegacy = true
      expect(parsed.homeRepo.repositories.length).toBeGreaterThan(0)
    }
  }
  expect(sawScopedGrant).toBe(true)
  expect(sawLegacy).toBe(true)
})

test("homerepo health and cleanup examples cannot double as creation scripts", () => {
  const scripts = [...homerepoSkill().content.matchAll(/```(?:javascript|js)\s+([\s\S]*?)```/g)].map(([, code]) => code)
  const health = scripts.filter(code => code.includes("tools.homerepo.status("))
  const cleanup = scripts.filter(code => /tools\.homerepo\.(remove|prune)\(/.test(code))
  expect(health.length).toBeGreaterThan(0)
  expect(cleanup.some(code => code.includes("tools.homerepo.remove("))).toBe(true)
  for (const code of health) {
    expect(code).toMatch(/includeHealth:\s*true/)
    expect(code).toContain("nextCursor")
    for (const name of HOMEREPO_MUTATION_TOOLS) expect(code).not.toContain(`tools.${name.replace("_", ".")}(`)
  }
  for (const code of cleanup) {
    expect(code).not.toMatch(/tools\.homerepo\.create(?:_set)?\(/)
    expect(code).not.toMatch(/dryRun:\s*false/)
    if (code.includes("tools.homerepo.remove(")) expect(code).toMatch(/dryRun:\s*true/)
  }
})

test("homerepo limits optional installs to specific skills and keeps DBA setup project-local", () => {
  const { content } = homerepoSkill()
  for (const path of ["AGENTS.md", "DESIGN.md", "DATABASE.md", ".agents/skills/", ".worktreeinclude", ".env"]) expect(content).toContain(path)
  const installs = content.match(/npx skills(?:@latest)? add [^`\n]+/g) ?? []
  expect(installs.some(command => command.includes("emilkowalski/skills"))).toBe(true)
  for (const command of installs) {
    expect(command).toContain("--skill ")
    expect(command).toContain("--agent opencode")
  }
  const dba = installs.filter(command => command.includes("postgres-ai/postgresai"))
  expect(dba.length).toBeGreaterThan(0)
  for (const command of dba) {
    expect(command).not.toMatch(/\s(?:--global|-g|postgresai|postgres-hacking|\*)(?:\s|$)/)
    for (const id of ["postgres-migrations", "postgres-query-tuning", "postgres-schema-design", "postgres-operations"]) expect(command.split(/\s+/)).toContain(id)
  }
})

test("tool display uses advertised native names without inventing tool families", () => {
  const tools = categorizeTools(["grep", "glob", "read", "execute", "skill", "opencode_session_get"])
  expect(tools).toEqual([
    { name: "grep", category: "search" }, { name: "glob", category: "search" },
    { name: "read", category: "other" }, { name: "execute", category: "other" },
    { name: "skill", category: "command" }, { name: "opencode_session_get", category: "other" },
  ])
  expect(getToolsPromptDisplay(tools)).toBe("`grep`, `glob`")
  expectNoAbsentTools("Implement the task (including tests) and report its result.", "ordinary English")
})

test("visual-engineering delivers the same lane contract across model families without dead tools or orchestration", () => {
  const contracts = ["google/gemini-4-hydrogen", "anthropic/claude-opus-5-5", "openai/gpt-6-astra"].map((model) => {
    const body = renderCategory("visual-engineering", model)
    expectNoAbsentTools(body, `visual-engineering ${model}`)
    const contract = body.match(/<Category_Context name="visual-engineering">([\s\S]*?)<\/Category_Context>/)?.[1]
    expect(contract).toBeDefined()
    expect(contract).toContain("DESIGN.md")
    expect(contract).not.toContain("skill({id})") // only when advertised, in the native contract
    expect(contract).toContain("prefers-reduced-motion")
    expect(contract).toMatch(/rendered result.*target surface/)
    expect(contract).not.toMatch(/\b(?:subagent|flow_inspect|flow_control|tools\.flow\.\w+|lsp_\w+)\b/)
    if (model.startsWith("google/")) expect(body).not.toMatch(/\b(?:subagent|flow_inspect|flow_control|tools\.flow\.\w+|lsp_\w+)\b/)
    return contract
  })
  expect(new Set(contracts).size).toBe(1)
})

test("writing delivers the same lane contract across model families without dead tools or orchestration", () => {
  const contracts = ["google/gemini-4-hydrogen", "anthropic/claude-opus-5-5", "openai/gpt-6-astra"].map((model) => {
    const body = renderCategory("writing", model)
    expectNoAbsentTools(body, `writing ${model}`)
    const contract = body.match(/<Category_Context name="writing">([\s\S]*?)<\/Category_Context>/)?.[1]
    expect(contract).toBeDefined()
    expect(contract).not.toContain("skill({id})")
    expect(contract).toMatch(/requested language.*code identifiers/)
    expect(contract).toMatch(/verify every named path.*repository or primary sources/)
    expect(contract).not.toMatch(/\b(?:subagent|flow_inspect|flow_control|tools\.flow\.\w+|lsp_\w+)\b/)
    if (model.startsWith("google/")) expect(body).not.toMatch(/\b(?:subagent|flow_inspect|flow_control|tools\.flow\.\w+|lsp_\w+)\b/)
    return contract
  })
  expect(new Set(contracts).size).toBe(1)
})

test("the flow section describes a capability, not a progress ledger", () => {
  const section = buildIolausFlowSection()
  expectNoAbsentTools(section, "flow section")
  expect(section).toContain("tools.flow.start")
  // It must say what the tool buys (fresh context, dependency order) ...
  expect(section).toContain("Fresh context per node")
  expect(section).toContain("dependsOn")
  // ... and must not turn itself into the todo list it replaced. "not a
  // checklist" is the disclaimer, so the assertions target the framing itself.
  expect(section).not.toMatch(/is (?:your|the) (?:ledger|checklist)/i)
  expect(section).not.toMatch(/stays tracked/i)
  expect(section).not.toMatch(/multi-part work is tracked/i)
  expect(section).not.toMatch(/while nodes are open, keep working/i)
  // The worker contract carries no orchestration.
  const worker = buildIolausFlowSection({ worker: true })
  expect(worker).not.toMatch(/flow_inspect|flow_control|tools\.flow\./)
  expect(worker).toContain("Do not create a flow of your own")
})

test("native contracts distinguish native interrupts, Flow cancellation and model-supported media", () => {
  for (const delegate of [true, false]) {
    const contract = nativeBindings(delegate)
    expectNoAbsentTools(contract, `native bindings ${delegate}`)
    expect(contract).toMatch(/Native read.*images.*PDFs.*audio or video.*models that accept them/)
  }
  const contract = nativeBindings(true)
  expect(contract).toContain('action: "cancel"')
  expect(contract).toMatch(/not by interrupting its children/)
  const media = bindNative(renderAgent("multimodal-looker", { model: "openai/gpt-6-astra" }), undefined, { access: "media", delegation: false })
  expect(media).toMatch(/Native read.*audio or video.*models that accept them/)
  expect(media).not.toMatch(/execute|subagent|tools\.flow/)
  expect(media).not.toContain("Never call tools")
})

test("subagent-only bindings provide native child guidance without Flow contracts", () => {
  const contract = nativeBindings("subagent-only")
  expect(contract).toMatch(/subagent.*agent, description and prompt.*sessionID/)
  expect(contract).toContain("skill({id})")
  expect(contract).toContain("own native child")
  expect(contract).toContain("tier boundaries")
  expect(contract).not.toMatch(/flow_inspect|flow_control|tools\.flow\.|sessionFrom|stages|gates|steering|rescue/)
  expect(bindNative("prompt", undefined, { delegation: "subagent-only" })).toBe(`prompt\n\n${contract}`)
  expect(nativeBindings()).toBe(nativeBindings(true))
  expect(nativeBindings("full")).toBe(nativeBindings(true))
  expect(nativeBindings("none")).toBe(nativeBindings(false))
})

test("every Sisyphus family receives the flow rule and no dead tool", () => {
  for (const model of CONTRACT_MODELS) {
    const prompt = buildSisyphusPromptForModel(model, [], [], [], [])
    expectNoAbsentTools(prompt, model)
    expect({ model, flow: prompt.includes("tools.flow.start") }).toEqual({ model, flow: true })
  }
})

test("prompt tool modernization retains mutation compatibility and registered lane IDs", () => {
  expect(MUTATION_TOOLS.has("apply_patch")).toBe(true)
  for (const model of ["openai/gpt-5.4", "openai/gpt-5.5"]) {
    const owner = renderAgent("sisyphus", { model })
    const worker = renderAgent("sisyphus-junior", { model })
    expect(owner).not.toMatch(/`(?:deep|git|Read)`|likely git|`final` channel/)
    expect(owner).toContain("`patch`")
    expect(worker).not.toMatch(/the flow you started|mode[^\n]*\bdeep,/)
  }
})
test("Atlas phase selection separates authorization from approval operations", () => {
  for (const model of CONTRACT_MODELS) {
    const ticket = renderAgent("atlas", { model, profile: "atlas-ticket" })
    const coordinator = renderAgent("atlas", { model, profile: "atlas-orchestrator" })
    expect(ticket).toContain("<ticket_work>")
    expect(ticket).not.toMatch(/flow_control|flow_inspect|<coordination>/)
    expect(coordinator).toContain("<coordination>")
    expect(coordinator).not.toContain("<ticket_work>")
  }
})

test("Claude selects installed browser guidance without assuming a provider", () => {
  for (const name of ["agent-browser", "browser-use", "playwright"]) {
    const prompt = renderAgent("sisyphus", { model: "anthropic/claude-opus-5-5", skills: [{ name, description: "Browser QA", location: "user" }] })
    expect(prompt).toContain(`${name} (user)`)
    expect(prompt).not.toContain("load the `playwright` skill")
  }
})

test("Opus calibrations are independent of workflow instructions", () => {
  const model = "anthropic/claude-opus-5-5"
  const prompt = renderAgent("sisyphus", { model })
  expect(prompt).toBe(buildClaudeOpus55SisyphusPrompt(model, []))
  expect(prompt).not.toBe(buildClaudeOpus5SisyphusPrompt(model, []))
  expect(prompt.match(/<opus_5_5>([\s\S]+)<\/opus_5_5>/)?.[1]).not.toMatch(/flow_inspect|flow_control|tools\.flow\./)
})


test("native file guidance follows the offered editor without assuming an AST tool", () => {
  for (const editors of [["patch"], ["edit", "write"], []]) {
    for (const execution of [["execute"], []]) {
      const body = capabilityContract({ tools: new Set(["grep", "read", ...execution, ...editors]),
        access: "standard", profile: "owner", author: false, delegate: false, inspect: false, operate: false, homeRepo: false })
      expect(body).not.toMatch(/ast[_-]grep|\bapply_patch\b/)
      for (const name of ["patch", "edit", "write"]) expect(body.includes(`\`${name}\``)).toBe(editors.includes(name))
      expect(body.includes("No direct file editor")).toBe(!editors.length)
      expect(body.includes("verify renames by compilation")).toBe(!!editors.length)
    }
  }
})

test("planner and librarian prose respect their enforced tool boundaries", () => {
  const planner = renderAgent("prometheus", { model: "openai/gpt-5.5" })
  for (const artifact of ["GLOSSARY.md", "GLOSSARY-MAP.md"]) expect(planner).toContain(artifact)
  expect(planner).toContain("including nested paths")
  expect(planner).toContain("no shell")
  expect(planner).not.toContain("no shell commands that change state")
  const librarian = renderAgent("librarian", { model: "openai/gpt-5.5" })
  expect(librarian).not.toContain("you have no shell")
  expect(librarian).toContain("read-only")
  expect(librarian).not.toMatch(/tools\.gh\.|shell/)
})

test("Metis does not prescribe unconditional subagent examples", () => {
  const metis = renderAgent("metis", { model: "anthropic/claude-fable-5-2" })
  expect(metis).not.toMatch(/subagent\(|tools\.flow\./)
  expect(metis).toContain("unresolved dissent")
})

test("Gemini Sisyphus routes directly to its native body with shared delegation capabilities", () => {
  const agents = [{ name: "momus", description: "Reviewer", metadata: momusPromptMetadata }]
  const categories: AvailableCategory[] = [{ name: "quick", description: "Scoped implementation" }]
  const skills: AvailableSkill[] = [{ name: "project-verification", description: "Project checks", location: "project" }]
  for (const model of GEMINI_MODELS) {
    const prompt = buildSisyphusPromptForModel(model, agents, [], skills, categories)
    expect(prompt === buildGeminiSisyphusPrompt(model, agents, [], skills, categories)).toBe(model !== "google/gemini-4")
    expect(prompt).toContain(buildDelegationTable(agents))
    expect(prompt).toContain(buildCategorySkillsDelegationGuide(categories, skills))
    expect(prompt).toContain(buildIolausFlowSection())
    expect(prompt).toContain("tools.flow.start")
    for (const entry of momusPromptMetadata.avoidWhen!) expect(prompt).toContain(entry)
    expect(prompt).not.toMatch(/<GEMINI_INTENT_GATE_ENFORCEMENT>|I detect/)
    expectNoAbsentTools(prompt, `Gemini Sisyphus ${model}`)
  }
})

test("worker, orchestrator and Explore prompts keep intent analysis internal", () => {
  for (const model of [...CONTRACT_MODELS, "openai/gpt-5", "proxy-codex/gpt-6.2-astra"]) {
    for (const agent of ["sisyphus", "hephaestus", "sisyphus-junior", "explore"] as const) {
      const prompt = renderAgent(agent, { model, agents: [{ name: "oracle", description: "Advice", metadata: ORACLE_PROMPT_METADATA }] })
      expect({ model, agent, template: prompt.match(/I detect\s*\[|I read this as\s*\[|<analysis>/i)?.[0] })
        .toEqual({ model, agent, template: undefined })
      expect(prompt).not.toMatch(/announce[^\n]*before invocation|before the first tool call|State your read in one line before acting/i)
    }
  }
})

test("Gemini Hephaestus receives the native worker body and shared capabilities", () => {
  const agents = [{ name: "oracle", description: "Advice", metadata: ORACLE_PROMPT_METADATA }]
  const categories: AvailableCategory[] = [{ name: "quick", description: "Scoped implementation" }]
  const skills: AvailableSkill[] = [{ name: "project-verification", description: "Project checks", location: "project" }]
  for (const model of GEMINI_MODELS) {
    expect(getHephaestusPromptSource(model)).toBe("gemini")
    const prompt = renderAgent("hephaestus", { model, agents, categories, skills })
    expect(prompt).toContain("You are Hephaestus")
    expect(prompt).toContain(buildCategorySkillsDelegationGuide(categories, skills, { worker: true }))
    expect(prompt).toContain(buildDelegationTable(agents))
    expect(prompt).toContain(buildIolausFlowSection({ worker: true }))
    expectNoAbsentTools(prompt, `Gemini Hephaestus ${model}`)
    expect(prompt).not.toMatch(/GPT|I detect|before the first tool|<Iolaus_Flow>/)
  }
})

test("legacy parallel pressure contributes nothing for any model family", () => {
  for (const model of [...CONTRACT_MODELS, "custom/unknown-model"]) {
    const prompt = renderAgent("sisyphus", { model, categories: [{ name: "deep-low", description: "Implementation" }] })
    expect(prompt).not.toMatch(/always delegate|must (?:always )?(?:launch|spawn) .*in parallel|fire .*immediately/i)
  }
})

test("Astra 6.3 adapts only the built-in Oracle triggers, preserving caller metadata", () => {
  const builtin = { name: "oracle", description: "Advice", metadata: ORACLE_PROMPT_METADATA }
  const custom = { ...builtin, metadata: { ...ORACLE_PROMPT_METADATA, triggers: [] } }
  const [adapted, unchanged] = astraSpecialists([builtin, custom])
  expect(adapted.metadata).toBe(ASTRA_63_ORACLE_METADATA)
  expect(unchanged).toBe(custom)
  expect(builtin.metadata).toBe(ORACLE_PROMPT_METADATA)
})

test("Astra 6.3 selects independent builders with live catalogs and requested model identity", () => {
  const agents = [{ name: "oracle", description: "Advice", metadata: ORACLE_PROMPT_METADATA }]
  const categories = [{ name: "quick", description: "Scoped implementation" }]
  const skills: AvailableSkill[] = [{ name: "project-verification", description: "Project checks", location: "project" }]
  for (const [model, identity] of [
    ["proxy-codex/gpt-6.3-astra#high", "GPT-6.3 Astra"],
    ["azure/GPT-6-3-ASTRA-FAST", "GPT-6.3 Astra"],
    ["gateway/us.openai.gpt-6.4-astra", "GPT-6.4 Astra"],
    ["gpt-7-astra", "GPT-7 Astra"],
  ]) {
    const ctx = { model, agents, categories, skills }
    const lead = renderAgent("sisyphus", ctx)
    const worker = renderAgent("hephaestus", ctx)
    const junior = renderAgent("sisyphus-junior", ctx)
    expect(lead === buildGpt63AstraSisyphusPrompt(model, agents, [], skills, categories)).toBe(identity === "GPT-6.3 Astra")
    expect(worker).toContain("You are Hephaestus")
    expect(junior).toContain("You are Sisyphus-Junior")
    expect(lead).not.toContain(buildGpt6AstraSisyphusPrompt(model, agents, [], skills, categories))
    for (const text of [lead, worker, junior]) expect(text).toContain(identity)
    for (const text of [lead, worker]) expect(text).toContain(buildDelegationTable(astraSpecialists(agents)))
    expect(lead).toContain(buildCategorySkillsDelegationGuide(categories, skills))
    expect(worker).toContain(buildCategorySkillsDelegationGuide(categories, skills, { worker: true }))
    expect(lead).toContain(buildIolausFlowSection())
    expect(worker).not.toMatch(/tools\.flow\.|flow_inspect|flow_control/)
    expect(() => buildSisyphusJuniorPrompt(model, "file://task.md")).toThrow("inline text")
  }
})

test("Astra Junior and every category retain worker-only permissions and append contracts", () => {
  for (const model of ["gpt-6-astra", "proxy-codex/gpt-6.2-astra", "openai/gpt-6.3-astra", "azure/gpt-6-4-astra"]) {
    const junior = renderAgent("sisyphus-junior", { model })
    expect(junior).toContain(buildIolausFlowSection({ worker: true }))
    const prompts = CATEGORY_NAMES.map((name) => {
      const prompt = renderCategory(name, model)
      expect(prompt).toStartWith(`${junior}\n\n<Category_Context name="${name}">`)
      expect(prompt).toEndWith("</Category_Context>")
      return prompt
    })
    for (const prompt of [junior, ...prompts]) {
      expect(bindNative(prompt, undefined, { delegation: false })).not.toMatch(
        /subagent|oracle|research child|tools\.flow\.|flow_inspect|flow_control|(?:get|create|update)_goal|session\.interrupt/i,
      )
    }
  }
})

test("Astra Junior routes to its dedicated worker body and preserves inline append contracts", () => {
  for (const model of ["openai/gpt-6-astra", "openai-codex/gpt-6-astra-fast", "proxy-codex/gpt-6.2-astra"]) {
    expect(getSisyphusJuniorPromptSource(model)).toBe("gpt-6-astra")
    expect(buildSisyphusJuniorPrompt(model)).toContain("Astra")
    const append = '<Category_Context name="quick">Scoped work</Category_Context>'
    const prompt = buildSisyphusJuniorPrompt(model, append)
    expect(prompt).toEndWith(append)
    expect(prompt).toContain(buildIolausFlowSection({ worker: true }))
    expect(prompt).toContain("Use `patch` for file edits")
    expect(prompt).not.toMatch(/tools\.flow\.|flow_inspect|flow_control|before the first tool|intent line/i)
    expect(() => buildSisyphusJuniorPrompt(model, "file://task.md")).toThrow("inline text")
  }
  for (const model of ["openai/gpt-6", "proxy-codex/gpt-6.2-sol", "openai/gpt-5.6", "openai/gpt-5.5"]) {
    expect(getSisyphusJuniorPromptSource(model)).toBe("gpt-5-5")
    expect(buildSisyphusJuniorPrompt(model)).not.toContain("Astra")
  }
})

test("Oracle variants deliver their recommendation to the consulting agent without routine tool narration", () => {
  for (const model of ["anthropic/claude-opus-5", "openai/gpt-5.4", "openai/gpt-5.5", "openai/gpt-6-astra"]) {
    const prompt = renderAgent("oracle", { model })
    expect(prompt).toContain("directly to the consulting agent")
    expect(prompt).not.toContain("directly to the user")
    expect(prompt).not.toMatch(/After using tools, briefly state/)
  }
})

test("Gemini Atlas and Ultrawork retain scope gates without requiring pre-tool text", () => {
  for (const model of GEMINI_MODELS) {
    for (const prompt of [renderAgent("atlas", { model }), renderMode("ultrawork", model, "sisyphus")]) {
      const gate = prompt.match(/<(?:GEMINI_INTENT_GATE|ticket_work)>([\s\S]*?)<\/(?:GEMINI_INTENT_GATE|ticket_work)>/)?.[1]
      expect(gate).toBeDefined()
      expect(gate).not.toMatch(/state[^\n]*in one sentence/i)
      expectNoAbsentTools(prompt, `Gemini scope gate ${model}`)
    }
  }
})

test("Momus skip metadata reaches Sisyphus alongside its delegation triggers", () => {
  const agents = [{ name: "momus", description: "Reviewer", metadata: momusPromptMetadata }]
  for (const model of [
    "anthropic/claude-opus-4-7", "anthropic/claude-opus-4-8", "anthropic/claude-opus-5", "anthropic/claude-opus-5-5",
    "anthropic/claude-fable-5", "openai/gpt-5.4", "openai/gpt-5.5", "openai/gpt-6-astra",
    "moonshot/kimi-k3", "xai/grok-4-6", "zhipu/glm-5.2", ...GEMINI_MODELS, "custom/unknown-model",
  ]) {
    const prompt = buildSisyphusPromptForModel(model, agents, [], [], [])
    expectNoAbsentTools(prompt, `Momus metadata on ${model}`)
    for (const entry of momusPromptMetadata.avoidWhen!) expect(prompt).toContain(entry)
    for (const trigger of momusPromptMetadata.triggers) expect(prompt).toContain(trigger.trigger)
  }
  expect(buildDelegationTable([])).not.toContain("Skip Momus")
  expect(buildDelegationTable([{ name: "momus", description: "Reviewer", metadata: { category: "advisor", cost: "EXPENSIVE", triggers: [] } }])).not.toContain("Skip Momus")
})

test("the first Flow example coordinates work without adding a reviewer", () => {
  const section = buildIolausFlowSection()
  const example = section.match(/<flow_example>\s*await tools\.flow\.start\(([\s\S]*?)\)\s*<\/flow_example>/)
  expect(example).not.toBeNull()
  const definition = compileFlowInput(JSON.parse(example![1]))
  expect(definition.loop).toBeUndefined()
  expect(definition.nodes.some((node) => node.agent === "momus" || node.review || node.kind === "judge")).toBe(false)
  expect(definition.nodes.at(-1)!.dependsOn).toEqual(["read", "tests"])
  expect(definition.nodes.at(-1)!.inputs).toEqual([{ node: "*" }])
  expect(definition.nodes.every((node) => Boolean(node.title?.trim()))).toBe(true)
  expect(section).toMatch(/review.*written plan.*high risk.*explicit request/i)
  expect(section).toContain("sessionFrom")
  expect(section).toContain("Delta-only re-review")
})

test("routing uses the task ladder and documents review-free and evidence contracts", () => {
  for (const contract of [NATIVE_ROUTING_GATE, nativeBindings(true)]) {
    expectNoAbsentTools(contract, "task ladder")
    for (const tier of ["L0 Trivial", "L1 Light", "L2 Heavy", "L3 Spec / Multi-repo"]) expect(contract).toContain(tier)
    for (const option of ['review: false', 'tier: "light"', '"heavy"', "0-token claim-receipt"]) expect(contract).toContain(option)
    expect(contract).not.toContain("If you cannot tell whether delivery stages are independent, choose Flow")
  }
  expect(nativeBindings(false)).not.toContain("sessionFrom")
  const ultrawork = modeDagInstruction("ultrawork")!
  expect(ultrawork).toContain('tier: "light" | "heavy"')
  expect(ultrawork).toContain("light is the default")
  expect(ultrawork).toContain("no extra reviewer")
  expect(ultrawork).toContain('"tier":')
  expect(modeDagInstruction("hyperplan")).not.toContain('"tier":')
  expect(modeDagInstruction("team")).not.toContain('"tier":')
})

test("owner contracts distinguish waking notices from silent ones and reply from steering", () => {
  for (const contract of [nativeBindings(true), bindNative(renderAgent("sisyphus", { model: "bryan/gemini-4-neon" }))]) {
    expect(contract).toMatch(/completion, failure, gates.*child questions.*wake.*owner/i)
    expect(contract).toMatch(/cancellation and .*rescue.*(?:without waking|do not wake)/i)
    expect(contract).toContain("waiting_input")
    expect(contract).toMatch(/reply.*run_id.*node_id.*question_id.*answer/i)
    expect(contract).toContain("TUI")
    expect(contract).toContain("same child session")
    expect(contract).toContain("native approval form")
    expect(contract).toContain("concise summary of upstream results")
    expect(contract).toMatch(/do not open a duplicate question prompt/i)
    expect(contract).toContain("explicitly answers in chat")
    expect(contract).toContain("Prefer native question")
  }
  for (const mode of ["ultrawork", "hyperplan", "team", "mass-ulw"] as const) {
    const instruction = modeDagInstruction(mode)
    expect(instruction).toMatch(/wake notice.*inspect the existing run/i)
    expect(instruction).not.toMatch(/then wait for it|queued without waking this conversation/i)
  }
})

test("review contracts document default inference, explicit opt-out and directory handoffs", () => {
  for (const contract of [nativeBindings(true), bindNative(renderAgent("sisyphus", { model: "bryan/gemini-4-neon" }))]) {
    for (const text of ["unique upstream session", "sessionFrom: false", 'reviewSessionMode: "fresh"', "directory after handoff", "worktree: true", "team"])
      expect(contract).toContain(text)
    expect(contract).not.toContain('default to "fresh"')
  }
})
test("Home Repo, approval and recovery contracts are conditional and never duplicated in the cookbook", () => {
  const base = { profile: "owner", tools: new Set(["execute"]), access: "standard", delegate: false, author: true, inspect: true, operate: true, homeRepo: false } as const
  const ordinary = capabilityContract(base)
  const relevant = capabilityContract({ ...base, homeRepo: true }, { active: true, gate: true, recovery: true, rescue: true })
  for (const marker of ["tools.homerepo.resolve", "tools.homerepo.status", "native approval form", "Owner-model rescue", "fresh retry"]) {
    expect(ordinary).not.toContain(marker)
    expect(buildIolausFlowSection()).not.toContain(marker)
    expect(relevant.split(marker)).toHaveLength(2)
  }
  for (const token of ["baseRef", "HEAD", "absolute directory without worktree: true"]) expect(ordinary).toContain(token)
  expect(relevant).not.toContain("Prefer native question")
})


test("Atlas and plan contracts distinguish borrowed targets from pinned-base creation", () => {
  for (const contract of [ROLE_CONTRACTS.atlas!, PLAN_FORMAT]) {
    for (const option of ["**Repo:**", "**Worktree:**", "branch:<", "path:<", "**Base ref:** <ref>", "--base-ref <ref>", "--ship"]) expect(contract).toContain(option)
    expect(contract).toMatch(/existing clean linked worktree/)
    expect(contract).toMatch(/never removed on --ship/)
    expect(contract).toContain("locally resolved pinned base")
    expect(contract).toContain("single-repository plan")
    expect(contract).toContain("mutually exclusive per repository")
    expect(contract).toMatch(/(?:its other tickets|other tickets in that repository) inherit the target/)
    expect(contract).toMatch(/[Tt]icket selectors enforce checkout routing/)
    expectNoAbsentTools(contract, "plan target contract")
  }
  expect(ROLE_CONTRACTS.atlas).toContain("--make-pr implies --worktree")
  expect(ROLE_CONTRACTS.atlas).toContain("--ship implies --make-pr")
  expect(ROLE_CONTRACTS.atlas).toContain("removes only created worktrees, preserving borrowed checkouts")
})

test("ultrawork directives consume only leading options and preserve task text", () => {
  for (const prefix of ["ulw", "ultrawork", "/ulw", "/ultrawork", "/ultra", `${modeMarker("ultrawork")}\n`]) {
    for (const tier of ["heavy", "light"] as const) {
      for (const option of [tier, `--${tier}`]) {
        expect(parseUltraworkDirective(`${prefix} ${option} fix auth`)).toEqual({ tier, task: "fix auth" })
      }
    }
    expect(parseUltraworkDirective(`${prefix} --no-review fix typo`)).toEqual({ review: false, task: "fix typo" })
  }
  expect(parseUltraworkDirective('"/ulw --heavy fix auth"')).toEqual({ tier: "heavy", task: "fix auth" })
  expect(parseUltraworkDirective('  "ULW HeAvY fix auth"  ')).toEqual({ tier: "heavy", task: "fix auth" })
  expect(parseUltraworkDirective("/ULTRA LIGHT fix typo")).toEqual({ tier: "light", task: "fix typo" })
  expect(parseUltraworkDirective("ulw --heavy --no-review fix auth")).toEqual({ tier: "heavy", review: false, task: "fix auth" })
  expect(parseUltraworkDirective("ulw --no-review --light fix typo")).toEqual({ tier: "light", review: false, task: "fix typo" })
  expect(parseUltraworkDirective("ulw heavy --no-review fix auth")).toEqual({ tier: "heavy", review: false, task: "fix auth" })
  expect(parseUltraworkDirective("ulw --heavy --light fix typo")).toEqual({ tier: "light", task: "fix typo" })
  expect(parseUltraworkDirective("ulw --light --heavy fix auth")).toEqual({ tier: "heavy", task: "fix auth" })
  expect(parseUltraworkDirective('ulw --heavy fix  "auth"\nkeep\tspacing')).toEqual({ tier: "heavy", task: 'fix  "auth"\nkeep\tspacing' })
  for (const [option, expected] of [["--heavy", { tier: "heavy" }], ["--light", { tier: "light" }], ["--no-review", { review: false }]] as const) {
    expect(parseUltraworkDirective(option)).toEqual({ ...expected, task: "" })
    expect(parseUltraworkDirective(`ulw ${option}`)).toEqual({ ...expected, task: "" })
  }
  for (const task of ["fix heavy query", "fix light query", "heavy", "light", "heavylifting now", "--heavyish fix auth", "fix --heavy auth", "--unknown --heavy fix auth"]) {
    expect(parseUltraworkDirective(`ulw ${task}`)).toEqual({ task })
  }
  expect(parseUltraworkDirective("ulw --no-review heavy query")).toEqual({ review: false, task: "heavy query" })
  expect(parseUltraworkDirective("ulw --light heavy query")).toEqual({ tier: "light", task: "heavy query" })
  for (const text of ["heavy fix auth", "light fix typo", "ulwish --heavy fix auth", "ultra heavy fix auth", `${DAG_CHILD_MARKER}\nulw --heavy fix auth`]) {
    expect(parseUltraworkDirective(text)).toEqual({ task: text })
  }
  expect(parseUltraworkDirective(`${modeMarker("ultrawork")}\n${DAG_CHILD_MARKER}\n--heavy fix auth`)).toEqual({ task: `${DAG_CHILD_MARKER}\n--heavy fix auth` })
})

test("explicit ultrawork options pin template fields without promoting task text to system", () => {
  for (const [text, expected] of [
    ["ulw heavy fix auth", { tier: "heavy", task: "fix auth" }],
    ["ulw --heavy fix auth", { tier: "heavy", task: "fix auth" }],
    ["ulw light fix typo", { tier: "light", task: "fix typo" }],
    ["ulw --light fix typo", { tier: "light", task: "fix typo" }],
    ["ulw --no-review fix typo", { review: false, task: "fix typo" }],
    ["ulw --heavy --no-review fix auth", { tier: "heavy", review: false, task: "fix auth" }],
    ['"/ulw --heavy fix \\"auth\\""', { tier: "heavy", task: 'fix \\"auth\\"' }],
    ['ulw --heavy fix  "auth"\nkeep\tspacing', { tier: "heavy", task: 'fix  "auth"\nkeep\tspacing' }],
  ] as const) {
    const instruction = modeDagInstruction("ultrawork", text)!
    const { task, ...options } = expected
    expect(instruction).not.toContain(task)
    expect(instruction).not.toContain(JSON.stringify(task))
    for (const [key, value] of Object.entries(options)) expect(instruction).toContain(`"${key}": ${JSON.stringify(value)}`)
    expect(instruction).not.toContain('"tier": <')
  }
  for (const text of ["ulw fix typo", "ulw fix heavy query", "ulw heavy", `${modeMarker("ultrawork")}\nDo the work`]) {
    expect(modeDagInstruction("ultrawork", text)).toBe(modeDagInstruction("ultrawork"))
  }
  for (const mode of ["hyperplan", "team", "mass-ulw"] as const) {
    expect(modeDagInstruction(mode, "ulw --heavy task")).toBe(modeDagInstruction(mode))
  }
})

test("Hephaestus and the category lanes work under the completion contract, without orchestration", () => {
  for (const model of ["openai/gpt-5.5", "openai/gpt-6-astra", "openai/gpt-6.1-sol"]) {
    const prompt = buildDynamicHephaestusPrompt({ model })
    expectNoAbsentTools(prompt, `hephaestus ${model}`)
    expect(prompt).toContain("Do not create a flow of your own")
  }
  for (const model of ["openai/gpt-5.5", "openai/gpt-6-astra", "moonshot/kimi-k3", "zhipu/glm-5.2"]) {
    expectNoAbsentTools(buildSisyphusJuniorPrompt(model), `junior ${model}`)
  }
})

for (const [model, identity] of [
  ["proxy-codex/gpt-6.2-astra", "GPT-6.2 Astra"],
  ["proxy-codex/gpt-6.2-sol", "GPT-6.2 Sol"],
  ["proxy-codex/gpt-6.2", "GPT-6.2"],
  ["proxy-codex/gpt-6.2-nova", "a GPT-family model"],
  ["openai-codex/gpt-6-astra-fast", "GPT-6 Astra"],
  ["openai/gpt-6-sol", "GPT-6 Sol"],
  ["openai/gpt-6.1-sol", "GPT-6.1 Sol"],
  ["openai/gpt-6-luna-fast", "GPT-6 Luna"],
  ["openai/gpt-5-6-sol", "GPT-5.6 Sol"],
  ["openai/gpt-5.6-terra", "GPT-5.6 Terra"],
  ["openai/gpt-5.5", "GPT-5.5"],
  ["openai/gpt-5.5-sol", "GPT-5.5 Sol"],
]) {
  test(`agent prompts identify ${model} independently of their prompt families`, () => {
    for (const agent of ["sisyphus", "sisyphus-junior", "hephaestus"] as const) {
      const prompt = renderAgent(agent, { model })
      expect(prompt).toContain(identity)
      if (model === "proxy-codex/gpt-6.2") expect(prompt).not.toContain("GPT-6.2 Sol")
    }
  })
}

test("mode prompts delegate with the native subagent contract", () => {
  for (const mode of ["ultrawork", "hyperplan", "team"] as const) {
    const prompt = renderMode(mode, "anthropic/claude-opus-5-5", "sisyphus")
    expect({ mode, legacy: /\btask\(/.test(prompt) }).toEqual({ mode, legacy: false })
    expectNoAbsentTools(prompt, `mode ${mode}`)
  }
  expect(renderMode("ultrawork", "openai/gpt-6-astra", "sisyphus")).not.toContain("subagent(")
})

test("the Anthropic-idiom carriers read the Anthropic bodies, and no reachable body names a dead tool", () => {
  // GLM, Kimi and DeepSeek borrow the Anthropic idiom; they must reach the same
  // Claude-shaped bodies as an Opus model and must not be told they are Claude.
  for (const model of ["zhipu/glm-5.2", "moonshot/kimi-k3", "custom/deepseek-v4"]) {
    const atlas = renderAgent("atlas", { model })
    expect({ model, ticket: atlas.includes("<ticket_work>") }).toEqual({ model, ticket: true })
    expect({ model, legacyWave: atlas.includes("Final Verification Wave") }).toEqual({ model, legacyWave: false })
    expectNoAbsentTools(atlas, `atlas ${model}`)
    expectNoAbsentTools(renderMode("ultrawork", model, "sisyphus"), `ultrawork ${model}`)
    expectNoAbsentTools(renderAgent("sisyphus", { model }), `sisyphus ${model}`)
    expectNoAbsentTools(renderAgent("hephaestus", { model }), `hephaestus ${model}`)
    expectNoAbsentTools(renderAgent("sisyphus-junior", { model }), `junior ${model}`)
  }
  // OpenAI and Gemini keep their own mode bodies.
  expect(renderMode("ultrawork", "openai/gpt-6-astra", "sisyphus")).toContain("<output_verbosity_spec>")
  expect(renderMode("ultrawork", "google/gemini-4", "sisyphus")).toContain("<GEMINI_INTENT_GATE>")
})
