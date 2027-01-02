/**
 * Live QA for vendor-lane prompt rendering.
 *
 * Runs real sessions in isolated HOME/XDG against a loopback mock. Captures
 * distinguish Iolaus agent turns from auxiliary host requests (such as titles).
 * Use --compact to retain only the receipt and assertions. This verifies prompt
 * delivery and advertised tools, not model behavior or performance.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import { homedir, tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const args = process.argv.slice(2)
const compact = args.includes("--compact")
const evidence = resolve(args.find((arg) => arg !== "--compact") ?? join(root, `.iolaus/evidence/${new Date().toISOString().replace(/[:.]/g, "-")}-prompt-lanes`))
assert.ok(evidence.startsWith(`${join(root, ".iolaus/evidence")}/`), "evidence dir must stay under .iolaus/evidence")
const digest = (value) => createHash("sha256").update(value).digest("hex")
const buildSHA256 = digest(readFileSync(join(root, "dist/index.js")))
mkdirSync(evidence, { recursive: false })
const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-prompt-qa-")))
const binary = process.env.QA_OPENCODE_BIN ?? "/opt/homebrew/bin/opencode"
const results = [], requests = [], processes = [], errors = [], captures = []
const MOCK_REPLY = "IOLAUS_PROMPT_QA_DONE"
let scenarioRequests = 0
let activeScenario

const isAgentTurn = ({ instructions }) => instructions.includes("<iolaus-native-contract>")
function hostState() {
  const home = homedir()
  const config = process.env.XDG_CONFIG_HOME ?? join(home, ".config")
  const files = [join(config, "opencode/opencode.json"), join(config, "opencode/opencode.jsonc"), join(home, ".iolaus/iolaus.json"), join(home, ".local/share/opencode/auth.json")]
  return Object.fromEntries(files.map((p) => [p, existsSync(p) ? digest(readFileSync(p)) : "absent"]))
}
const before = hostState()

async function check(name, fn) {
  try { await fn(); results.push({ name, verdict: "PASS" }) }
  catch (error) { results.push({ name, verdict: "FAIL", error: String(error) }) }
  writeFileSync(join(evidence, "assertions.json"), JSON.stringify(results, null, 2))
  console.error(`${results.at(-1).verdict} ${name}${results.at(-1).error ? `: ${results.at(-1).error}` : ""}`)
}

function events(text, model) {
  const id = `resp_${requests.length}`, item = `item_${requests.length}`
  return [
    { type: "response.created", response: { id, created_at: Math.floor(Date.now() / 1000), model } },
    { type: "response.output_item.added", output_index: 0, item: { type: "message", id: item } },
    { type: "response.output_text.delta", item_id: item, output_index: 0, delta: text },
    { type: "response.output_item.done", output_index: 0, item: { type: "message", id: item } },
    { type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } },
  ]
}

/** Anthropic Messages API stream: the same text, in the wire format /v1/messages expects. */
function messageEvents(text) {
  return [
    { event: "message_start", data: { type: "message_start", message: { id: `msg_${requests.length}`, type: "message", role: "assistant", model: "claude", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } } },
    { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } },
    { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } } },
    { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
    { event: "message_delta", data: { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } } },
    { event: "message_stop", data: { type: "message_stop" } },
  ]
}

const server = http.createServer(async (req, res) => {
  try {
    const path = (req.url ?? "").split("?")[0]
    if (req.method !== "POST" || (path !== "/v1/responses" && path !== "/v1/messages")) return res.writeHead(404).end()
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const anthropicWire = path === "/v1/messages"
    // Responses can carry stable instructions in developer/system input messages.
    const inputInstructions = Array.isArray(body.input) ? body.input
      .filter((item) => item.role === "developer" || item.role === "system")
      .map((item) => typeof item.content === "string" ? item.content : (item.content ?? []).map((part) => part.text ?? "").join("\n")) : []
    const systemText = Array.isArray(body.system)
      ? body.system.filter((block) => block?.type === "text").map((block) => block.text).join("\n")
      : body.system ?? [body.instructions, ...inputInstructions].filter(Boolean).join("\n")
    const record = {
      scenario: activeScenario,
      wire: anthropicWire ? "messages" : "responses",
      model: body.model,
      instructions: systemText,
      user: JSON.stringify((body.messages ?? body.input ?? []).filter(item => item.role === "user")),
      tools: (body.tools ?? []).map((tool) => tool.name ?? tool.function?.name),
    }
    requests.push(record)
    if (!compact) appendFileSync(join(evidence, "requests.ndjson"), JSON.stringify({ scenario: record.scenario, wire: record.wire, model: record.model, chars: record.instructions.length, tools: record.tools }) + "\n")
    scenarioRequests += 1
    assert.ok(scenarioRequests < 8, "unexpected model loop")
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
    if (anthropicWire) {
      for (const { event, data } of messageEvents(MOCK_REPLY)) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
      res.end()
    } else {
      for (const event of events(MOCK_REPLY, body.model)) res.write(`data: ${JSON.stringify(event)}\n\n`)
      res.end("data: [DONE]\n\n")
    }
  } catch (error) { errors.push(String(error)); res.writeHead(500).end("mock error") }
})

async function run(name, args, fixture) {
  const child = spawn(binary, args, { cwd: fixture.project, env: fixture.env, detached: true, stdio: ["ignore", "pipe", "pipe"] })
  processes.push({ name, pid: child.pid })
  let stdout = ""
  child.stdout.on("data", (data) => { stdout += data })
  child.stderr.resume()
  const deadline = setTimeout(() => { try { process.kill(-child.pid, "SIGKILL") } catch {} }, 90000)
  try {
    const [code] = await once(child, "close")
    return { code, stdout }
  } finally { clearTimeout(deadline) }
}

/** Models, each with the lane config that makes the host route it to an Iolaus agent. */
const SCENARIOS = [
  { name: "opus-5-5", agent: "sisyphus", model: "anthropic/claude-opus-5-5", expectName: "Claude Opus 5.5" },
  { name: "opus-4-8", agent: "sisyphus", model: "anthropic/claude-opus-4-8", expectName: "Opus 4.8" },
  // Same model id behind an OpenAI-compatible gateway: the name must still decide
  // the vendor, class and version. This is the reseller case, not a protocol test.
  { name: "opus-4-8-gateway", agent: "sisyphus", model: "openai/claude-opus-4-8", expectName: "Opus 4.8" },
  { name: "gpt-6-astra", agent: "sisyphus", model: "openai/gpt-6-astra", expectName: "Astra" },
  { name: "gpt-5-5", agent: "sisyphus", model: "openai/gpt-5.5", expectName: "GPT-5.5", skillMapping: true },
  { name: "hephaestus-astra", agent: "hephaestus", model: "openai/gpt-6-astra", expectName: "Astra" },
  ...["6", "6.2", "6.3"].map((version) => ({
    name: `junior-${version}-astra`, agent: "sisyphus-junior", model: `openai/gpt-${version}-astra`,
    expectName: `GPT-${version} Astra`, identity: true, astraJunior: true,
  })),
  { name: "audit-astra-63-owner", agent: "sisyphus", model: "proxy-codex/gpt-6.3-astra", audit: "owner", astra63: true },
  { name: "audit-astra-63-goal", agent: "hephaestus", model: "proxy-codex/gpt-6.3-astra", audit: "goal", astra63: true },
  { name: "audit-astra-63-category", agent: "deep-low", category: "deep-low", model: "proxy-codex/gpt-6.3-astra", audit: "worker", astra63: true },
  ...["sisyphus", "hephaestus"].flatMap((agent) => ["Astra", "Sol"].map((family) => ({
    name: `${agent}-6-2-${family.toLowerCase()}`, agent,
    model: `openai/gpt-6.2-${family.toLowerCase()}`, expectName: `GPT-6.2 ${family}`, identity: true,
  }))),
  // Claude's large models are Hephaestus carriers too; they must get the Claude
  // body, not the generic GPT one.
  { name: "hephaestus-opus", agent: "hephaestus", model: "anthropic/claude-opus-5-5", expectName: "Claude Opus 5.5" },
  { name: "hephaestus-sonnet", agent: "hephaestus", model: "anthropic/claude-sonnet-5-2", expectName: "Claude Sonnet" },
  { name: "hephaestus-haiku", agent: "hephaestus", model: "anthropic/claude-haiku-4-5", expectName: "Claude Haiku" },
  { name: "hephaestus-unknown", agent: "hephaestus", model: "openai/unknown-model", expectName: "on unknown-model" },
  // Prometheus renders one model-independent prompt. It is run on two different
  // models so the harness proves that, instead of implying a binding.
  { name: "prometheus-astra", agent: "prometheus", model: "openai/gpt-6-astra", expectName: "Prometheus" },
  { name: "prometheus-opus", agent: "prometheus", model: "anthropic/claude-opus-5-5", expectName: "Prometheus" },
  // OMO-style keywords. `ulw` must enter ultrawork and the run must be a flow;
  // `mass-ulw` must make the agent author the graph itself.
  { name: "ulw-opus", agent: "sisyphus", model: "anthropic/claude-opus-5-5", expectName: "Claude Opus 5.5", task: "ulw Fix the failing build.", keyword: "ultrawork" },
  { name: "mass-ulw-astra", agent: "sisyphus", model: "openai/gpt-6-astra", expectName: "Astra", task: "mass-ulw Migrate every service.", keyword: "mass-ulw" },
  { name: "ulw-gpt", agent: "sisyphus", model: "openai/gpt-5.5", expectName: "GPT-5.5", task: "ulw Fix the failing build.", keyword: "ultrawork" },
  { name: "ulw-gemini", agent: "sisyphus", model: "openai/gemini-4", expectName: "Sisyphus", task: "ulw Fix the failing build.", keyword: "ultrawork" },
  { name: "ulw-native-build", agent: "build", model: "openai/gpt-5.5", expectName: "tools.flow.template", task: "ulw Fix the failing build.", keyword: "ultrawork" },
  ...["explore", "librarian", "multimodal-looker"].map((agent) => ({
    name: `non-delegating-${agent}`, agent, model: "openai/gpt-5.5", expectName: "<iolaus-native-contract>", noDelegation: true,
  })),
  ...["openai/gpt-5.5", "openai/gemini-4", "openai/unknown-model", "anthropic/claude-opus-4-7", "anthropic/claude-opus-5-5"].map((model) => ({
    name: `atlas-${model.split("/")[1]}`, agent: "atlas", model, expectName: "Atlas",
  })),
  { name: "audit-astra-oracle", agent: "oracle", model: "proxy-codex/gpt-6.2-astra", audit: "adviser" },
  ...["momus", "metis"].map((agent) => ({ name: `audit-${agent}`, agent, model: "openai/gpt-5.5", audit: "delegating-advisor" })),
  ...["gpt-5", "gpt-5.4", "gpt-5.5", "gpt-6.2-sol", "claude-opus-5-5"].map((id) => ({
    name: `audit-worker-${id}`, agent: "quick", category: "quick", model: `openai/${id}`, audit: "worker",
  })),
  { name: "audit-fable-owner", agent: "sisyphus", model: "proxy-cc/claude-fable-5-2", audit: "owner" },
  { name: "audit-fable-planner", agent: "prometheus", model: "proxy-cc/claude-fable-5-2", audit: "planner" },
  { name: "audit-opus-owner", agent: "sisyphus", model: "proxy-cc/claude-opus-5-5", audit: "owner", opus: true },
  ...["opus", "sonnet"].flatMap(claude56 => {
    const id = `claude-${claude56}-5-6`
    return [
      { name: `audit-${id}-owner`, agent: "sisyphus", model: `anthropic/${id}`, audit: "owner", claude56 },
      { name: `audit-${id}-goal`, agent: "hephaestus", model: `proxy-cc/${id}`, audit: "goal", claude56 },
      { name: `audit-${id}-category`, agent: "quick", category: "quick", model: `openai/${id}`, audit: "worker", claude56 },
    ]
  }),
  { name: "audit-neon-owner", agent: "sisyphus", model: "bryan/gemini-4-neon", audit: "owner", gemini: true },
  { name: "audit-neon-hephaestus", agent: "hephaestus", model: "bryan/gemini-4-neon", audit: "autonomous-worker" },
  { name: "audit-hydrogen-explore", agent: "explore", model: "bryan/gemini-4-hydrogen", expectName: "Explore", noDelegation: true },
  ...[["hydrogen", "visual-engineering"], ["carbon", "quick"], ["neon", "deep-low"]].flatMap(([model, category]) => [
    { name: `audit-${model}-junior`, agent: "sisyphus-junior", model: `bryan/gemini-4-${model}`, audit: "worker" },
    { name: `audit-${model}-${category}`, agent: category, model: `bryan/gemini-4-${model}`, audit: "worker", category },
  ]),
  { name: "audit-hydrogen-writing", agent: "writing", model: "bryan/gemini-4-hydrogen", audit: "worker", category: "writing" },
]

const DEAD_TOOL = /todowrite|task_create|TaskCreate|TaskUpdate|task_update|TODO CONTINUATION|TASK CONTINUATION|background_output|background_cancel|load_skills|run_in_background|call_omo_agent|subagent_type|delegate_task|team_(?:create|task|send|shutdown|delete|approve|list)|update_plan|oh-my-opencode|interactive_bash|task_id|Final Verification Wave|DURABLE NOTEPAD|All todos marked completed|Manage todos|\blsp_\w+|LspDiagnostics|LspGotoDefinition|LspFindReferences|LspSymbols|AstGrepSearch|LINE#ID|\btask\(|context7_resolve-library-id|grep_app_searchGitHub|websearch_exa|\bapply_patch\b|\blsp\s+(?:clean|checks)\b|\bcreate todos\b|\bvia Bash\b|\bUse Bash\b/i
const TOOL_EDITS = ["edit", "write", "patch"]
const DELEGATION_TOOLS = ["subagent", "flow_inspect", "flow_control"]
const identityOf = text => text.match(/<agent-identity>([\s\S]*?)<\/agent-identity>/)?.[1] ?? ""
// Node's regexp assertions otherwise include the entire host request on failure.
function excludes(text, pattern) {
  assert.ok(!pattern.test(text), `unexpected instruction matching ${pattern}`)
}
function requires(text, pattern) {
  assert.ok(pattern.test(text), `missing instruction matching ${pattern}`)
}

function checkAuditTurn(scenario, { tools, instructions }) {
  const body = instructions.split("<iolaus-native-contract>")[0]
  const binding = instructions.match(/<iolaus-native-contract>([\s\S]*?)<\/iolaus-native-contract>/)?.[1] ?? ""
  const identity = identityOf(body)
  const claudeTags = identity.match(/<(?:opus|sonnet)_5_6>/g) ?? []
  assert.deepEqual(claudeTags, scenario.claude56 && scenario.audit === "owner" ? [`<${scenario.claude56}_5_6>`] : [])
  if (scenario.claude56) {
    const role = scenario.category ? "sisyphus-junior" : scenario.agent
    assert.ok(identity.toLowerCase().includes(`you are ${role}, running on claude ${scenario.claude56} 5.6.`), "wrong Claude 5.6 role or identity")
    excludes(identity, /<opus_5_5>|\bGPT-/)
  }
  if (scenario.astra63) {
    const role = scenario.category ? "sisyphus-junior" : scenario.agent
    assert.ok(identityOf(body).toLowerCase().includes(`you are ${role}, running on gpt-6.3 astra`), "wrong Astra role or identity")
    assert.ok(tools.includes("patch"), "GPT edit tool missing")
    if (scenario.category === "deep-low") assert.ok(body.includes("ESCALATE: deep-high"), "category escalation contract missing")
  }
  assert.ok(tools.includes("read"), "the agent was not advertised the read tool")
  assert.ok(!tools.some((tool) => /^lsp_\w+$/.test(tool)), "unexpected LSP tool advertised")
  if (scenario.agent !== "hephaestus") assert.ok(!tools.some((tool) => /^(?:get_goal|create_goal|update_goal)$/.test(tool)), "unexpected goal tool advertised")
  switch (scenario.audit) {
    case "delegating-advisor":
      assert.ok(tools.includes("subagent"), "advisor lacks native delegation")
      assert.ok(![...TOOL_EDITS, "flow_inspect", "flow_control"].some((tool) => tools.includes(tool)), "advisor advertised edits or Flow")
      for (const key of ["subagent", "agent", "description", "prompt", "sessionID"]) requires(binding, new RegExp(`\\b${key}\\b`))
      excludes(binding, /flow_inspect|flow_control|tools\.flow\.|sessionFrom|stages|gates|steering|rescue/)
      excludes(body, /flow_inspect|flow_control|tools\.flow\./)
      excludes(instructions, /- flow \(/)
      break
    case "goal":
      assert.ok(body.includes("<iolaus-goal-loop>"), "top-level goal contract missing")
      assert.ok(tools.includes("update_goal"), "goal completion tool missing")
      excludes(body, /<Iolaus_Flow>|<iolaus-delegation-routing>/)
      break
    case "adviser":
      requires(body, /\bYou are Oracle\b/i)
      excludes(body, /\bGPT[- ]\d/i)
      assert.ok(![...TOOL_EDITS, ...DELEGATION_TOOLS].some((tool) => tools.includes(tool)), "Oracle was advertised an edit or delegation tool")
      excludes(binding, /\b(?:subagent|flow_inspect|flow_control|tools\.flow\.\w+)\b/)
      break
    case "planner":
      requires(body, /\bYou are Prometheus\b/i)
      excludes(body, /\bClaude[- ](?:Fable|Mythos)[- ]\d/i)
      assert.ok(!tools.includes("shell"), "planner was advertised shell")
      assert.ok(TOOL_EDITS.some((tool) => tools.includes(tool)), "planner has no editing surface for plans")
      assert.ok(DELEGATION_TOOLS.every((tool) => tools.includes(tool)), "planner delegation surface is incomplete")
      break
    case "owner":
      requires(identityOf(body), /\bYou are Sisyphus\b/i)
      if (scenario.opus) assert.ok(body.includes("<opus_5_5>"), "Opus 5.5 variant missing")
      else if (!scenario.astra63 && !scenario.claude56) excludes(identityOf(body), /running on|<opus_5_5>/i)
      if (scenario.gemini) {
        excludes(body, /<GEMINI_INTENT_GATE_ENFORCEMENT>|I detect/)
        requires(identityOf(body), /handoff.*scope.*evidence/i)
        requires(identityOf(body), /conflict.*redirect/i)
        if (tools.includes("skill")) requires(binding, /skill\(\{id\}\)/)
        requires(binding, /sessionID/)
      }
      assert.ok(instructions.includes("<iolaus-delegation-routing>"), "owner delegation routing missing")
      assert.ok(DELEGATION_TOOLS.every((tool) => tools.includes(tool)), "owner delegation surface is incomplete")
      break
    case "worker":
      requires(body, /\bSisyphus-Junior\b/i)
      const category = body.match(/<Category_Context name="([^"]+)">/)?.[1]
      assert.equal(category, scenario.category)
      if (category === "visual-engineering") {
        const contract = body.match(/<Category_Context name="visual-engineering">([\s\S]*?)<\/Category_Context>/)?.[1]
        assert.ok(contract?.includes("DESIGN.md") && contract.includes("prefers-reduced-motion"), "visual-engineering contract missing")
        requires(contract, /rendered result.*target surface/)
      }
      if (category === "writing") {
        const contract = body.match(/<Category_Context name="writing">([\s\S]*?)<\/Category_Context>/)?.[1]
        requires(contract, /requested language.*code identifiers/)
        requires(contract, /named path.*repository or primary sources/)
      }
      assert.ok(!DELEGATION_TOOLS.some((tool) => tools.includes(tool)), "worker was advertised delegation")
      excludes(instructions, /- flow \(/)
      assert.ok(tools.includes("shell") && TOOL_EDITS.some((tool) => tools.includes(tool)), "worker execution surface is incomplete")
      excludes(body, /\b(?:sub-?agents?|flow_inspect|flow_control|tools\.flow\.\w+|lsp_\w+)\b/i)
      excludes(binding, /\b(?:subagent|flow_inspect|flow_control|tools\.flow\.\w+)\b/)
      if (tools.includes("skill")) requires(binding, /skill\(\{id\}\)/)
      if (scenario.model.includes("gemini-4-")) requires(identityOf(body), /contradict.*discrepancy.*decisions/i)
      break
    case "autonomous-worker":
      requires(identityOf(body), /\bYou are Hephaestus\b/)
      requires(identityOf(body), /contradict.*discrepancy.*decisions/i)
      excludes(body, /GPT|apply_patch|<Iolaus_Flow>|before the first tool/)
      assert.ok(tools.includes("shell") && TOOL_EDITS.some((tool) => tools.includes(tool)), "autonomous worker execution surface incomplete")
      break
  }
}

let after
try {
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const mockURL = `http://127.0.0.1:${server.address().port}/v1`

  for (const scenario of SCENARIOS) {
    activeScenario = scenario.name
    const home = join(sandbox, scenario.name, "home")
    const project = join(home, "project")
    mkdirSync(project, { recursive: true })
    if (scenario.skillMapping) {
      for (const [base, id, invocation] of [
        [project, "qa-project-layout", "disable-model-invocation: false\n"],
        [home, "qa-user-motion", ""],
        [project, "qa-manual-only", "disable-model-invocation: true\n"],
      ]) {
        const directory = join(base, ".agents/skills", id)
        mkdirSync(directory, { recursive: true })
        writeFileSync(join(directory, "SKILL.md"), `---\nname: ${id}\ndescription: QA skill mapping fixture.\n${invocation}---\n\nQA fixture.\n`)
      }
    }
    const config = join(sandbox, scenario.name, "config")
    mkdirSync(join(config, "opencode"), { recursive: true })
    const iolausHome = join(home, ".iolaus")
    mkdirSync(iolausHome, { recursive: true })
    const [vendor, served] = scenario.model.split("/")
    const anthropic = vendor === "anthropic" || vendor === "proxy-cc"
    const providerPackage = anthropic ? "anthropic" : vendor === "bryan" ? "openai-compatible/responses" : "openai/responses"
    const models = scenario.agent === "build" ? { agents: { sisyphus: scenario.model } }
      : scenario.category ? { categories: { [scenario.category]: scenario.model } }
      : { agents: { [scenario.agent]: scenario.model }, categories: { quick: scenario.model } }
    writeFileSync(join(iolausHome, "iolaus.json"), JSON.stringify({ enabled: true, mcps: [], astGrep: false, gh: false, models }))
    writeFileSync(join(config, "opencode/opencode.json"), JSON.stringify({
      plugins: [{ package: join(root, "dist") }],
      model: scenario.model,
      default_agent: "build",
      update: "disable",
      policies: [
        { action: "provider.use", resource: "*", effect: "deny" },
        { action: "provider.use", resource: vendor, effect: "allow" },
      ],
      providers: { [vendor]: {
        package: `@opencode/ai/providers/${providerPackage}`,
        settings: { apiKey: "fake-key", baseURL: mockURL },
        models: { [served]: { tool_call: true, limit: { context: 200000, output: 8192 } } },
      } },
    }))
    const env = {
      PATH: process.env.PATH, TMPDIR: sandbox, HOME: home, USERPROFILE: home, PWD: project,
      XDG_CONFIG_HOME: config, XDG_DATA_HOME: join(home, "data"), XDG_CACHE_HOME: join(home, "cache"), XDG_STATE_HOME: join(home, "state"),
      OPENCODE_TEST_HOME: home, OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1",
      IOLAUS_HOME: iolausHome, OPENAI_API_KEY: "fake-key", ANTHROPIC_API_KEY: "fake-key",
    }
    if (!compact) writeFileSync(join(evidence, `${scenario.name}-isolation.json`), JSON.stringify({ project, env: Object.fromEntries(Object.entries(env).filter(([k]) => k !== "PATH" && !k.endsWith("_API_KEY"))) }, null, 2))

    scenarioRequests = 0
    const startIndex = requests.length
    const agentTurns = () => requests.slice(startIndex).filter(isAgentTurn)
    await check(`${scenario.name}: real session renders a prompt`, async () => {
      const result = await run(scenario.name, ["run", "--standalone", "--print-logs", "--agent", scenario.agent, "--model", scenario.model, scenario.task ?? `Return ${MOCK_REPLY}.`], { project, env })
      assert.equal(result.code, 0, `host exited ${result.code}; mock requests: ${scenarioRequests}`)
      assert.ok(agentTurns().length, "the mock captured no Iolaus agent turn (host title requests do not count)")
      assert.ok(result.stdout.includes(MOCK_REPLY), "host did not print mock reply")
    })

    if (scenario.audit) {
      const turns = agentTurns()
      const expectedWire = anthropic ? "messages" : "responses"
      captures.push({ scenario: scenario.name, agent: scenario.agent, configuredModel: scenario.model,
        transport: vendor === "bryan" ? "OpenAI-compatible Responses (not native Gemini wire)" : expectedWire,
        ignoredHostRequests: requests.length - startIndex - turns.length,
        agentTurns: turns.map(({ model, wire, tools }) => ({ model, wire, tools })) })
      await check(`${scenario.name}: actual agent turn uses the configured model and mock wire`, () => {
        assert.ok(turns.length, "no Iolaus agent turn to check")
        for (const turn of turns) {
          assert.equal(turn.model, served)
          assert.equal(turn.wire, expectedWire)
          assert.ok(turn.instructions.includes(`- Provider ID: ${vendor}\n`), "host model metadata names the wrong provider")
        }
      })
      await check(`${scenario.name}: ${scenario.audit} identity and tool contract`, () => {
        assert.ok(turns.length, "no Iolaus agent turn to check")
        for (const turn of turns) checkAuditTurn(scenario, turn)
      })
    } else await check(`${scenario.name}: configured model and role reach the agent request`, () => {
      assert.ok(agentTurns().length, "missing agent turn")
      for (const { model, instructions } of agentTurns()) {
        assert.equal(model, served)
        if (scenario.agent === "build") continue
        const identity = identityOf(instructions)
        assert.ok(identity, "missing agent identity")
        if (scenario.expectName !== "<iolaus-native-contract>") assert.ok(identity.includes(scenario.expectName), `identity lacks ${scenario.expectName}`)
        if (scenario.identity) requires(identity, new RegExp(`You are ${scenario.agent}\\b`, "i"))
        if (scenario.agent === "atlas") {
          requires(identity, /<unbound>/)
          excludes(instructions, /<ticket_work>|<fix_work>|<delivery>|<coordination>|<iolaus-mode-dag/)
        }
        if (scenario.agent === "sisyphus" && served.includes("gemini")) excludes(identity, /running on/i)
      }
    })

    await check(`${scenario.name}: carries no tool this harness does not register`, () => {
      const instructions = agentTurns().map((r) => r.instructions).join("\n")
      const hit = instructions.match(DEAD_TOOL)
      assert.equal(hit?.[0], undefined, `dead tool reference: ${hit?.[0]}`)
    })

    if (["sisyphus", "hephaestus", "sisyphus-junior", "explore"].includes(scenario.agent)) {
      await check(`${scenario.name}: intent analysis needs no public template`, () => {
        const turns = agentTurns()
        assert.ok(turns.length, "no Iolaus agent turn to check")
        for (const { instructions } of turns) {
          const body = instructions.split("<iolaus-native-contract>")[0]
          excludes(body, /I detect\s*\[|I read this as\s*\[|<analysis>/i)
        }
      })
    }

    if (scenario.astraJunior) await check(`${scenario.name}: dedicated execution-only completion contract`, () => {
      for (const { instructions, tools } of agentTurns()) {
        const body = instructions.split("<iolaus-native-contract>")[0]
        requires(body, /<completion>[\s\S]*not create a flow/i)
        requires(instructions, /<iolaus-native-contract>[\s\S]*`patch`/)
        assert.ok(tools.includes("patch"))
        assert.ok(!DELEGATION_TOOLS.some((tool) => tools.includes(tool)), "Junior was advertised delegation")
        excludes(instructions, /- flow \(/)
        excludes(body, /\bsubagent\b|tools\.flow\.|flow_inspect|flow_control|before the first tool|intent line/i)
      }
    })

    await check(`${scenario.name}: prompts omit upstream branding`, () => {
      const turns = agentTurns()
      assert.ok(turns.length, "no request carried the Iolaus contract")
      for (const turn of turns) excludes(turn.instructions, /\bOMO\b|oh[\s_-]*my[\s_-]*open[\s_-]*code/i)
    })

    await check(`${scenario.name}: native and home bindings appear once`, () => {
      const turns = agentTurns()
      assert.ok(turns.length, "no Iolaus agent turn to check")
      for (const { instructions, user } of turns) {
        assert.equal((instructions.match(/<iolaus-native-contract>/g) ?? []).length, 1)
        assert.equal((instructions.match(/<iolaus-home>/g) ?? []).length, 1)
        excludes(user, /<agent-identity>|<iolaus-(?:native-contract|planner|goal-loop|mode-dag|delegation-routing|flow-child)\b/)
      }
    })

    if (scenario.noDelegation) await check(`${scenario.name}: delegation prose matches denied tools`, () => {
      const turns = agentTurns()
      assert.ok(turns.length, "no Iolaus agent turn to check")
      for (const { instructions, tools } of turns) {
        const binding = instructions.match(/<iolaus-native-contract>([\s\S]*?)<\/iolaus-native-contract>/)?.[1]
        assert.ok(binding, "native binding missing")
        excludes(binding, /\b(?:subagent|flow_inspect|flow_control|tools\.flow\.\w+)\b/)
        assert.ok(!DELEGATION_TOOLS.some((tool) => tools.includes(tool)), "non-delegating specialist advertised delegation tools")
      }
    })

    if (scenario.skillMapping) await check(`${scenario.name}: host skill visibility and priority reach the prompt`, () => {
      const turns = agentTurns()
      assert.ok(turns.length, "no Iolaus agent turn to check")
      for (const { instructions } of turns) {
        const body = instructions.split("<iolaus-native-contract>")[0]
        requires(body, /PRIORITY.*qa-project-layout \(project\)/)
        requires(body, /PRIORITY.*qa-user-motion \(user\)/)
        requires(body, /Built-in.*opencode/)
        excludes(body, /qa-manual-only/)
      }
    })

    if (scenario.agent === "sisyphus" && !scenario.keyword) {
      await check(`${scenario.name}: ordinary owner gets routing and compact Flow guidance`, () => {
        const turns = agentTurns()
        assert.ok(turns.length)
        for (const { instructions, tools } of turns) {
          assert.ok([...DELEGATION_TOOLS, "execute"].every(tool => tools.includes(tool)), "incomplete owner tools")
          const contract = instructions.split("</iolaus-native-contract>")[0]
          requires(contract, /<iolaus-delegation-routing>/)
          requires(contract, /<Iolaus_Flow>/)
          for (const surface of ["flow_inspect", "flow_control", "tools.flow.start", "baseRef"]) assert.ok(contract.includes(surface), `missing ${surface}`)
          excludes(contract, /<flow_example>|<iolaus-mode-dag|waiting_approval|waiting_input|action: "steer"|stays tracked|multi-part work is tracked/i)
        }
      })
    }
    if (scenario.keyword) {
      await check(`${scenario.name}: keyword "${scenario.keyword}" injects the flow mandate`, () => {
        const { instructions, tools, user } = agentTurns()[0]
        assert.ok(tools.includes("execute"), "mode lacks Code Mode")
        excludes(instructions, /<iolaus-delegation-routing>|<Iolaus_Flow>|<completion>/)
        assert.equal(instructions.match(/<iolaus-mode-dag\b/g)?.length, 1)
        const task = scenario.task.slice(scenario.task.indexOf(" ") + 1)
        assert.ok(user.includes(task) && !instructions.includes(task), "task not confined to user message")
        const marker = scenario.keyword === "mass-ulw" ? 'mode="mass-ulw"' : 'template="ultrawork"'
        assert.ok(instructions.includes(marker), `keyword mode rendered without ${marker}`)
        if (scenario.keyword === "mass-ulw") {
          requires(instructions, /one run per phase/i)
          requires(instructions, /tools\.flow\.start\(/)
          assert.ok(instructions.includes("dependency graph"), "mass-ulw does not ask for a graph")
        } else {
          const mode = instructions.match(/<iolaus-mode-dag template="ultrawork">([\s\S]*?)<\/iolaus-mode-dag>/)?.[1]
          assert.ok(mode, "ultrawork has no mode instruction")
          requires(mode, /tools\.flow\.template\(\{\s*"template":\s*"ultrawork"/)
        }
      })
    }
    if (scenario.agent === "hephaestus") {
      await check(`${scenario.name}: worker contract, not orchestration`, () => {
        for (const { instructions } of agentTurns()) {
          // The host's Code Mode schema is present even when the role must not start a Flow.
          const role = instructions.match(/<agent-identity>[\s\S]*?<\/iolaus-native-contract>/)?.[0]
          assert.ok(role, "Hephaestus role and capabilities missing")
          requires(role, /<iolaus-goal-loop>/)
          excludes(role, /<Iolaus_Flow>|<iolaus-delegation-routing>|tools\.flow\./)
          excludes(instructions, /<iolaus-mode-dag/)
        }
      })
    }
    if (!scenario.audit && scenario.agent === "prometheus") {
      await check(`${scenario.name}: planner doctrine is real content`, () => {
        const planner = agentTurns().map((r) => r.instructions).filter((text) => text.includes("You are Prometheus"))
        assert.ok(planner.length > 0, "no request carried the Prometheus prompt")
        const text = planner.join("\n")
        assert.ok(text.includes("Blocked by"), "prometheus prompt has no ticket dependency contract")
        assert.ok(!text.includes("ulw-plan"), "prometheus still points at a skill this plugin does not ship")
      })
    }
  }
  await check("prometheus: model-independent planning limits with host-specific editors", () => {
    for (const name of ["prometheus-astra", "prometheus-opus", "audit-fable-planner"]) {
      const turns = requests.filter(r => r.scenario === name && isAgentTurn(r))
      assert.ok(turns.length, `no planner request for ${name}`)
      for (const { instructions, tools } of turns) {
        const planner = instructions.match(/<iolaus-planner>([\s\S]*?)<\/iolaus-planner>/)?.[1] ?? ""
        for (const term of [".iolaus/plans", "Blocked by", "/start-work"]) assert.ok(planner.includes(term), `${name}: missing ${term}`)
        assert.ok(!tools.includes("shell") && TOOL_EDITS.some(t => tools.includes(t)), `${name}: invalid planner tools`)
        excludes(instructions, /<iolaus-delegation-routing>|<Iolaus_Flow>/)
      }
    }
  })
  after = hostState()
  await check("host state untouched", () => assert.deepEqual(after, before))
  await check("mock protocol", () => assert.deepEqual(errors, []))
} finally {
  await new Promise((done) => server.close(done))
  for (const record of processes) { try { process.kill(-record.pid, "SIGKILL") } catch {} }
  rmSync(sandbox, { recursive: true, force: true })
  writeFileSync(join(evidence, "receipt.json"), JSON.stringify({ binary, buildSHA256,
    scope: "Local mock only. Prompt delivery and advertised tool surface, not model behavior or performance.",
    passed: results.filter(({ verdict }) => verdict === "PASS").length, failed: results.filter(({ verdict }) => verdict === "FAIL").length,
    hostStateUnchanged: !!after && JSON.stringify(before) === JSON.stringify(after), sandboxRemoved: !existsSync(sandbox), mockClosed: !server.listening,
    requestCount: requests.length, captures, ...(!compact && { results, before, after, processes }) }, null, 2))
  if (!compact) {
    writeFileSync(join(evidence, "prompts.json"), JSON.stringify(requests.map((r) => ({ scenario: r.scenario, model: r.model, length: r.instructions.length, tools: r.tools })), null, 2))
  }
}
const failed = results.filter((r) => r.verdict === "FAIL")
console.log(JSON.stringify({ evidence, passed: results.length - failed.length, failed: failed.length }, null, 2))
process.exit(failed.length ? 1 : 0)
