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
  console.error(`${results.at(-1).verdict} ${name}`)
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
  let output = "", stdout = ""
  child.stdout.on("data", (data) => { stdout += data })
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => { output += data; if (!compact) appendFileSync(join(evidence, `${name}.log`), data) })
  const deadline = setTimeout(() => { try { process.kill(-child.pid, "SIGKILL") } catch {} }, 90000)
  try {
    const [code] = await once(child, "close")
    return { code, output, stdout }
  } finally { clearTimeout(deadline) }
}

/** Models, each with the lane config that makes the host route it to an Iolaus agent. */
const SCENARIOS = [
  { name: "opus-5-5", agent: "sisyphus", model: "anthropic/claude-opus-5-5", expectName: "claude-opus-5-5" },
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
  { name: "ulw-opus", agent: "sisyphus", model: "anthropic/claude-opus-5-5", expectName: "claude-opus-5-5", task: "ulw Fix the failing build.", keyword: "ultrawork" },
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
  { name: "audit-neon-owner", agent: "sisyphus", model: "bryan/gemini-4-neon", audit: "owner", gemini: true },
  { name: "audit-neon-hephaestus", agent: "hephaestus", model: "bryan/gemini-4-neon", audit: "autonomous-worker" },
  { name: "audit-hydrogen-explore", agent: "explore", model: "bryan/gemini-4-hydrogen", expectName: "codebase search specialist", noDelegation: true },
  ...[["hydrogen", "visual-engineering"], ["carbon", "quick"], ["neon", "deep-low"]].flatMap(([model, category]) => [
    { name: `audit-${model}-junior`, agent: "sisyphus-junior", model: `bryan/gemini-4-${model}`, audit: "worker" },
    { name: `audit-${model}-${category}`, agent: category, model: `bryan/gemini-4-${model}`, audit: "worker", category },
  ]),
  { name: "audit-hydrogen-writing", agent: "writing", model: "bryan/gemini-4-hydrogen", audit: "worker", category: "writing" },
]

const DEAD_TOOL = /todowrite|task_create|TaskCreate|TaskUpdate|task_update|TODO CONTINUATION|TASK CONTINUATION|background_output|background_cancel|load_skills|run_in_background|call_omo_agent|subagent_type|delegate_task|team_(?:create|task|send|shutdown|delete|approve|list)|update_plan|oh-my-opencode|interactive_bash|task_id|Final Verification Wave|DURABLE NOTEPAD|All todos marked completed|Manage todos|\blsp_\w+|LspDiagnostics|LspGotoDefinition|LspFindReferences|LspSymbols|AstGrepSearch|LINE#ID|\btask\(|context7_resolve-library-id|grep_app_searchGitHub|websearch_exa|\bapply_patch\b|\blsp\s+(?:clean|checks)\b|\bcreate todos\b|\bvia Bash\b|\bUse Bash\b/i
const TOOL_EDITS = ["edit", "write", "patch"]
const DELEGATION_TOOLS = ["subagent", "flow_inspect", "flow_control"]

function checkAuditTurn(scenario, { tools, instructions }) {
  const body = instructions.split("<iolaus-native-contract>")[0]
  const binding = instructions.match(/<iolaus-native-contract>([\s\S]*?)<\/iolaus-native-contract>/)?.[1] ?? ""
  if (scenario.astra63) {
    const role = scenario.category ? "sisyphus-junior" : scenario.agent
    assert.ok(body.split("\n").some((line) => line.toLowerCase().startsWith(`you are ${role},`) && line.includes("GPT-6.3 Astra")), "wrong Astra role or identity")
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
      assert.ok(binding.includes("subagent({agent, description, prompt, sessionID?})"), "advisor lacks native child guidance")
      assert.doesNotMatch(binding, /flow_inspect|flow_control|tools\.flow\.|sessionFrom|stages|gates|steering|rescue/)
      assert.doesNotMatch(body, /flow_inspect|flow_control|tools\.flow\./)
      assert.doesNotMatch(instructions.slice(instructions.indexOf("# Code Mode")), /- flow \(/)
      break
    case "goal":
      assert.ok(body.includes("<iolaus-goal-loop>"), "top-level goal contract missing")
      assert.ok(tools.includes("update_goal"), "goal completion tool missing")
      assert.doesNotMatch(body, /<Iolaus_Flow>|<iolaus-delegation-routing>/)
      break
    case "adviser":
      assert.match(body, /\bYou are Oracle\b/i)
      assert.doesNotMatch(body, /\bGPT[- ]\d/i)
      assert.ok(![...TOOL_EDITS, ...DELEGATION_TOOLS].some((tool) => tools.includes(tool)), "Oracle was advertised an edit or delegation tool")
       assert.doesNotMatch(binding, /\b(?:subagent|flow_inspect|flow_control|tools\.flow\.\w+)\b/)
      break
    case "planner":
      assert.match(body, /\bYou are Prometheus\b/i)
      assert.doesNotMatch(body, /\bClaude[- ](?:Fable|Mythos)[- ]\d/i)
      assert.ok(!tools.includes("shell"), "planner was advertised shell")
      assert.ok(TOOL_EDITS.some((tool) => tools.includes(tool)), "planner has no editing surface for plans")
      assert.ok(DELEGATION_TOOLS.every((tool) => tools.includes(tool)), "planner delegation surface is incomplete")
      break
    case "owner":
      assert.match(body, /\bYou are \*{0,2}Sisyphus\b/i)
      if (scenario.opus) assert.ok(body.includes("<opus_5_5>"), "Opus 5.5 variant missing")
      else assert.ok(!body.match(/\bYou are\b[^\n]*\bClaude[- ](?:Fable|Mythos)[- ]\d/i), "Fable owner hardcodes a model identity")
      if (scenario.gemini) {
        assert.doesNotMatch(body, /<GEMINI_INTENT_GATE_ENFORCEMENT>|I detect/)
        assert.doesNotMatch(body, DEAD_TOOL)
        for (const surface of ["tools.flow.start", "flow_inspect", "flow_control", "skill({id})", "sessionID"]) {
          assert.ok(body.includes(surface), `Gemini Sisyphus missing ${surface} contract`)
        }
      }
      assert.ok(instructions.includes("<iolaus-delegation-routing>"), "owner delegation routing missing")
      assert.ok(DELEGATION_TOOLS.every((tool) => tools.includes(tool)), "owner delegation surface is incomplete")
      break
    case "worker":
      assert.match(body, /\bSisyphus-Junior\b/i)
      const category = body.match(/<Category_Context name="([^"]+)">/)?.[1]
      assert.equal(category, scenario.category)
      if (category === "visual-engineering") {
        const contract = body.match(/<Category_Context name="visual-engineering">([\s\S]*?)<\/Category_Context>/)?.[1]
        assert.ok(contract?.includes("DESIGN.md") && contract.includes("skill({id})") && contract.includes("prefers-reduced-motion"), "visual-engineering contract missing")
        assert.match(contract, /rendered result.*target surface/)
      }
      if (category === "writing") {
        const contract = body.match(/<Category_Context name="writing">([\s\S]*?)<\/Category_Context>/)?.[1]
        assert.ok(contract?.includes("skill({id})"), "writing contract missing skill({id})")
        assert.match(contract, /requested language.*code identifiers/)
        assert.match(contract, /verifying every named path.*repository or primary sources/)
      }
      assert.ok(!DELEGATION_TOOLS.some((tool) => tools.includes(tool)), "worker was advertised delegation")
      assert.doesNotMatch(instructions.slice(instructions.indexOf("# Code Mode")), /- flow \(/)
      assert.ok(tools.includes("shell") && TOOL_EDITS.some((tool) => tools.includes(tool)), "worker execution surface is incomplete")
      assert.doesNotMatch(body, /\b(?:sub-?agents?|flow_inspect|flow_control|tools\.flow\.\w+|lsp_\w+)\b/i)
      assert.doesNotMatch(binding, /\b(?:subagent|flow_inspect|flow_control|tools\.flow\.\w+)\b/)
      break
    case "autonomous-worker":
      assert.match(body, /\bYou are Hephaestus\b/)
      assert.ok(body.includes("# Completion") && body.includes("# Verification and recovery"), "Gemini worker body missing")
      assert.ok(body.includes("Do not create a flow of your own"), "worker completion contract missing")
      assert.doesNotMatch(body, /GPT|apply_patch|<Iolaus_Flow>|before the first tool/)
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
    writeFileSync(join(iolausHome, "iolaus.json"), JSON.stringify({ enabled: true, mcps: [], gh: false, models }))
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
      assert.equal(result.code, 0, result.output.slice(-2000))
      assert.ok(agentTurns().length, "the mock captured no Iolaus agent turn (host title requests do not count)")
      assert.ok(result.stdout.includes(MOCK_REPLY), result.output.slice(-2000))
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
    } else await check(`${scenario.name}: names the model it runs on`, () => {
      if (scenario.identity) {
        // OpenCode also appends the model name. Check Iolaus's self-description, not the host footer.
        const lines = agentTurns().filter((r) => r.model === served)
          .flatMap((r) => r.instructions.split("\n")).filter((line) => line.toLowerCase().startsWith(`you are ${scenario.agent},`))
        assert.ok(lines.length && lines.every((line) => line.includes(scenario.expectName)), `missing ${scenario.expectName} in ${JSON.stringify(lines)}`)
        return
      }
      const instructions = agentTurns().map((r) => r.instructions).join("\n")
      assert.ok(instructions.includes(scenario.expectName), `prompt does not name ${scenario.expectName}`)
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
          assert.doesNotMatch(body, /I detect\s*\[|I read this as\s*\[|<analysis>/i)
        }
      })
    }

    if (scenario.astraJunior) await check(`${scenario.name}: dedicated execution-only completion contract`, () => {
      for (const { instructions, tools } of agentTurns()) {
        const body = instructions.split("<iolaus-native-contract>")[0]
        assert.ok(body.includes("Do not create a flow of your own"))
        assert.ok(body.includes("Use `patch` for file edits"))
        assert.ok(tools.includes("patch"))
        assert.ok(!DELEGATION_TOOLS.some((tool) => tools.includes(tool)), "Junior was advertised delegation")
        assert.doesNotMatch(instructions.slice(instructions.indexOf("# Code Mode")), /- flow \(/)
        assert.doesNotMatch(body, /\bsubagent\b|tools\.flow\.|flow_inspect|flow_control|before the first tool|intent line/i)
      }
    })

    await check(`${scenario.name}: prompts omit upstream branding`, () => {
      const turns = agentTurns()
      assert.ok(turns.length, "no request carried the Iolaus contract")
      for (const turn of turns) assert.doesNotMatch(turn.instructions, /\bOMO\b|oh[\s_-]*my[\s_-]*open[\s_-]*code/i)
    })

    await check(`${scenario.name}: native and home bindings appear once`, () => {
      const turns = agentTurns()
      assert.ok(turns.length, "no Iolaus agent turn to check")
      for (const { instructions } of turns) {
        assert.equal((instructions.match(/<iolaus-native-contract>/g) ?? []).length, 1)
        assert.equal((instructions.match(/<iolaus-home>/g) ?? []).length, 1)
      }
    })

    if (scenario.noDelegation) await check(`${scenario.name}: delegation prose matches denied tools`, () => {
      const turns = agentTurns()
      assert.ok(turns.length, "no Iolaus agent turn to check")
      for (const { instructions, tools } of turns) {
        const binding = instructions.match(/<iolaus-native-contract>([\s\S]*?)<\/iolaus-native-contract>/)?.[1]
        assert.ok(binding, "native binding missing")
        assert.doesNotMatch(binding, /\b(?:subagent|flow_inspect|flow_control|tools\.flow\.\w+)\b/)
        assert.ok(!DELEGATION_TOOLS.some((tool) => tools.includes(tool)), "non-delegating specialist advertised delegation tools")
      }
    })

    if (scenario.skillMapping) await check(`${scenario.name}: host skill visibility and priority reach the prompt`, () => {
      const turns = agentTurns()
      assert.ok(turns.length, "no Iolaus agent turn to check")
      for (const { instructions } of turns) {
        const body = instructions.split("<iolaus-native-contract>")[0]
        assert.match(body, /YOUR SKILLS \(PRIORITY\).*qa-project-layout \(project\)/)
        assert.match(body, /YOUR SKILLS \(PRIORITY\).*qa-user-motion \(user\)/)
        assert.match(body, /Built-in.*opencode/)
        assert.doesNotMatch(body, /qa-manual-only/)
      }
    })

    if (!scenario.audit && scenario.agent === "sisyphus") {
      await check(`${scenario.name}: ordinary owner gets delegation routing, explicit mode keeps its template`, () => {
        const turns = agentTurns().filter((r) => r.model === served && r.tools.includes("flow_inspect"))
        assert.ok(turns.length)
        for (const turn of turns) assert.equal(turn.instructions.includes("<iolaus-delegation-routing>"), !scenario.keyword)
      })
      await check(`${scenario.name}: carries the flow rule`, () => {
        const instructions = agentTurns().map((r) => r.instructions).join("\n")
        for (const surface of ["flow_inspect", "flow_control", "tools.flow.start"]) assert.ok(instructions.includes(surface), `no ${surface} rule in the rendered prompt`)
        // The section is an orchestration capability, not a todo replacement: assert
        // what it promises and that it does not turn itself into a ledger.
        assert.ok(instructions.includes("Fresh context per node"), "flow section lacks its context rationale")
        assert.ok(!/stays tracked/i.test(instructions), "flow section is framed as progress tracking")
        assert.ok(!/multi-part work is tracked/i.test(instructions), "flow section is framed as progress tracking")
      })
    }
    if (scenario.keyword) {
      await check(`${scenario.name}: keyword "${scenario.keyword}" injects the flow mandate`, () => {
        const instructions = agentTurns().map((r) => r.instructions).join("\n")
        assert.ok(instructions.includes("tools.flow.template"), "keyword mode rendered without tools.flow.template")
        const marker = scenario.keyword === "mass-ulw" ? 'mode="mass-ulw"' : 'template="ultrawork"'
        assert.ok(instructions.includes(marker), `keyword mode rendered without ${marker}`)
        if (scenario.keyword === "mass-ulw") {
          assert.ok(instructions.includes("one run per phase"), "mass-ulw does not require a run per phase")
          assert.ok(instructions.includes("dependency graph"), "mass-ulw does not ask for a graph")
        } else {
          const mode = instructions.match(/<iolaus-mode-dag template="ultrawork">([\s\S]*?)<\/iolaus-mode-dag>/)?.[1]
          assert.ok(mode, "ultrawork has no mode instruction")
          assert.match(mode, /tools\.flow\.template\(\{"template": "ultrawork"/)
        }
      })
    }
    if (scenario.agent === "hephaestus") {
      await check(`${scenario.name}: worker contract, not orchestration`, () => {
        const instructions = agentTurns().map((r) => r.instructions).join("\n")
        assert.ok(instructions.includes("Do not create a flow of your own"), "hephaestus got no worker contract")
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
  await check("prometheus: the planner prompt is identical on every model", () => {
    // renderAgent drops the model for Prometheus, so the part Iolaus renders must
    // match byte for byte. The host appends its own fragments after the Iolaus
    // contract (sandbox paths, "# Your Model", "<env>"); those are compared out.
    const iolausPart = (text) => {
      // The home contract names the sandbox path, which differs per scenario by
      // construction; everything the renderer derives from the model is kept.
      const start = text.indexOf("<iolaus-home>")
      const end = text.indexOf("</iolaus-home>")
      const withoutHome = start !== -1 && end !== -1 ? text.slice(0, start) + text.slice(end + "</iolaus-home>".length) : text
      const model = withoutHome.indexOf("# Your Model")
      return model === -1 ? withoutHome : withoutHome.slice(0, model)
    }
    const rendered = ["prometheus-astra", "prometheus-opus"].map((name) =>
      requests.filter((r) => r.scenario === name && isAgentTurn(r)).map((r) => r.instructions).filter((text) => text.includes("You are Prometheus")).map(iolausPart))
    assert.ok(rendered[0].length > 0 && rendered[1].length > 0, "one of the two models rendered no planner prompt")
    assert.equal(rendered[0][0], rendered[1][0], "the Prometheus prompt differs by model")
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
  // Keep the rendered prompts for review; they contain no credentials.
  if (!compact) {
    writeFileSync(join(evidence, "prompts.json"), JSON.stringify(requests.map((r) => ({ scenario: r.scenario, model: r.model, length: r.instructions.length, tools: r.tools })), null, 2))
    writeFileSync(join(evidence, "full-prompts.txt"), requests.map((r) => `===== ${r.scenario} (${r.model}) =====\n${r.instructions}\n`).join("\n"))
  }
}
const failed = results.filter((r) => r.verdict === "FAIL")
console.log(JSON.stringify({ evidence, passed: results.length - failed.length, failed: failed.length }, null, 2))
process.exit(failed.length ? 1 : 0)
