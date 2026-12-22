// Optional integration check, not a runtime dependency. Build both checkouts first:
// node script/qa-session-memory-policy.mjs /path/to/opencode-claude-mem /path/to/official/17.17.0 paired
// Use a trusted official plugin pair from the bridge's verified version cache.
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { flowCommand } from "./qa-flow-command.mjs"
import { memoryScenario } from "./qa-memory-scenario.mjs"

const [bridge, official, variant = "normal"] = process.argv.slice(2)
const paired = variant.startsWith("paired")
const features = ["scoped_recall", "advanced_search", "transcript_evidence", "handoff_save"]
const disabled = features.find(f => variant === `deny-${f}`)
const deniedPermission = disabled === "handoff_save" ? "claude_mem_save_memory" : `*${disabled}`
assert(bridge && official && (disabled || ["normal", "reverse", "off", "paired", "paired-reverse", "bridge-only", "iolaus-only"].includes(variant)), "Expected bridge checkout, official version directory and variant")
const version = basename(resolve(official))
assert.match(version, /^\d+\.\d+\.\d+$/)
const plugins = [fileURLToPath(new URL("../dist", import.meta.url)), realpathSync(bridge)]
const hasBridge = variant !== "iolaus-only", hasIolaus = variant !== "bridge-only"
if (!hasBridge) plugins.pop()
if (!hasIolaus) plugins.shift()
if (variant.endsWith("reverse")) plugins.reverse()
const active = variant !== "off"
const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "qa-session-memory-")))
const project = join(sandbox, "project"), home = join(sandbox, "home"), config = join(home, ".config")
const other = join(sandbox, "other")
const iolaus = join(home, ".iolaus"), memory = join(home, ".claude-mem"), cache = join(sandbox, "cache")
const cached = join(cache, "opencode-claude-mem", "official", version)
const token = "QA_STARTUP_MEMORY_MARKER", model = "openai/gpt-5.5"
const posts = [], requests = [], owners = [], errors = []
let scenario, catalogPaths, receipt
const started = Date.now()
const legacy = []
const routes = ["/api/search/observations", "/api/timeline", "/api/observations/batch"]
const scheduled = ["quick", "oracle", "review", ...(paired ? ["independent"] : [])]
const roles = [...scheduled, "nativeChild"]
const task = name => `QA:${name} read the sample file and report the result independently`
const flow = flowCommand({ action: "create", definition: { name: "Memory policy", review: false, nodes: [
  { id: "quick", agent: "quick", prompt: task("quick") },
  { id: "oracle", agent: "oracle", reference: "other", prompt: task("oracle") },
  { id: "review", agent: "oracle", reference: "other", review: true, dependsOn: ["oracle"], sessionFrom: "oracle", prompt: task("review") },
  ...(paired ? [{ id: "independent", agent: "oracle", review: true, sessionFrom: false, dependsOn: ["quick"], prompt: task("independent") }] : []),
] } })
const native = { name: "subagent", args: { agent: "quick", description: "Native quick", prompt: task("nativeChild") } }
const read = name => ({ name: "read", args: { path: join(name === "oracle" || name === "review" ? other : project, "sample.txt") } })

function respond(body, res) {
  const input = body.input ?? []
  const turn = input.findLastIndex(item => item.role === "user" && JSON.stringify(item).includes("QA:"))
  const name = JSON.stringify(input[turn] ?? {}).match(/QA:(\w+)/)?.[1]
  const outputs = input.slice(turn).filter(item => ["function_call_output", "custom_tool_call_output"].includes(item.type))
  const first = body.tools?.length && name && !requests.some(item => item.name === name)
  const catalog = { name: "execute", args: { code: `const names = search({query:'claude_mem', limit:100}).items.map(i=>i.path);
    await tools.claude_mem_search({query:'fixture'});
    await tools.claude_mem_timeline({anchor:1});
    await tools.claude_mem_get_observations({ids:[1]});
    return {names, preview:${hasIolaus ? 'null' : 'await tools.claude_mem.scoped_recall({})'}}` } }
  const call = first ? name === "catalog" ? catalog : name === "flow" ? flow : name === "native" ? native : scenario?.call(name) ?? read(name) : undefined
  if (name === "catalog" && !first) {
    catalogPaths = JSON.stringify(input.findLast(item => item.type.endsWith("call_output"))?.output)
  }
  scenario?.observe(name, body, first)
  if (body.tools?.length) requests.push({ name, memory: JSON.stringify(body).includes(token), read: JSON.stringify(outputs).includes("QA_FILE_BYTES") })
  assert(requests.length < 50, "unexpected tool loop")
  const id = `qa_${requests.length}`, send = event => res.write(`data: ${JSON.stringify(event)}\n\n`)
  res.writeHead(200, { "content-type": "text/event-stream" })
  send({ type: "response.created", response: { id, created_at: Math.floor(Date.now() / 1000), model: body.model } })
  const item = call ? { type: "function_call", id, call_id: id, name: call.name, arguments: "" } : { type: "message", id }
  send({ type: "response.output_item.added", output_index: 0, item })
  if (call) {
    const args = JSON.stringify(call.args)
    send({ type: "response.function_call_arguments.delta", item_id: id, output_index: 0, delta: args })
    send({ type: "response.output_item.done", output_index: 0, item: { ...item, arguments: args, status: "completed" } })
  } else {
    send({ type: "response.output_text.delta", item_id: id, output_index: 0, delta: ["review", "independent"].includes(name) ? "VERDICT: PASS" : "QA_DONE" })
    send({ type: "response.output_item.done", output_index: 0, item })
  }
  send({ type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } })
  res.end("data: [DONE]\n\n")
}

// Real plugin hooks, fake inference and Worker. Keep no request bodies or credentials in evidence.
const mock = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, "http://localhost").pathname
    const chunks = []; for await (const chunk of req) chunks.push(chunk)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}
    if (path === "/v1/responses") return respond(body, res)
    if (scenario?.worker(new URL(req.url, "http://localhost"), body, res)) return
    if (routes.includes(path)) legacy.push(path)
    if (req.method === "POST") posts.push({ path, session: body.contentSessionId, marker: body.q?.match(/QA:(\w+)/)?.[1] })
    if (path === "/api/context/inject") return res.writeHead(200, { "content-type": "text/plain" }).end(token)
    const reply = path === "/api/health" ? { status: "ok", version, initialized: true, mcpReady: true }
      : path === "/api/context/semantic" ? { context: "" } : { status: "ok", sessionDbId: 1, promptNumber: 1 }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(reply))
  } catch (error) { errors.push(String(error)); res.writeHead(500).end() }
})
let server, exited, log = ""
async function until(read, label) {
  const end = Date.now() + 30000
  do {
    const value = await read()
    if (value) return value
    if (server.exitCode !== null || errors.length) break
    await delay(75)
  } while (Date.now() < end)
  throw new Error(`Missing ${label}: ${JSON.stringify({ requests, errors })}`)
}
try {
  for (const dir of [project, other, join(config, "opencode"), memory, iolaus, cached]) mkdirSync(dir, { recursive: true })
  for (const file of ["opencode-plugin.mjs", "mcp-server.cjs"]) copyFileSync(join(official, file), join(cached, file))
  mock.listen(0, "127.0.0.1"); await once(mock, "listening")
  const port = String(mock.address().port), baseURL = `http://127.0.0.1:${port}/v1`
  const worker = { CLAUDE_MEM_WORKER_HOST: "127.0.0.1", CLAUDE_MEM_WORKER_PORT: port }
  const json = (file, value) => writeFileSync(file, JSON.stringify(value))
  if (paired) {
    scenario = memoryScenario({ project, sandbox, memory, version, baseURL })
    plugins.unshift(scenario.display)
  }
  json(join(project, "opencode.json"), { references: { other: { path: other }, ...scenario?.references } })
  json(join(memory, "settings.json"), { ...worker, CLAUDE_MEM_SEMANTIC_INJECT: "true" })
  json(join(iolaus, "iolaus.json"), { mcps: [], gh: false, astGrep: false, verify: false, claimReceipt: false, referenceMcp: false, ...(!paired && !disabled && { homeRepo: false }),
    models: { agents: { sisyphus: model, oracle: model }, categories: { quick: model } }, ...(!active && { memoryPolicy: false }) })
  json(join(config, "opencode/opencode.json"), { plugins, default_agent: hasIolaus ? "sisyphus" : "build", model,
    permissions: [{ action: "*", resource: "*", effect: "allow" },
      ...(disabled ? [{ action: deniedPermission, resource: "*", effect: "deny" }] : [])],
    policies: [{ action: "provider.use", resource: "*", effect: "deny" }, { action: "provider.use", resource: "openai", effect: "allow" }],
    providers: { openai: { package: "@opencode/ai/providers/openai/responses", settings: { apiKey: "mock", baseURL },
      models: { "gpt-5.5": { tool_call: true, limit: { context: 200000, output: 8192 } } } } } })
  for (const root of [project, other]) writeFileSync(join(root, "sample.txt"), "QA_FILE_BYTES")
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: sandbox, PWD: project, XDG_CONFIG_HOME: config,
    XDG_CACHE_HOME: cache, XDG_DATA_HOME: join(sandbox, "data"), XDG_STATE_HOME: join(sandbox, "state"), OPENCODE_TEST_HOME: home,
    OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1", OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
    OPENCODE_DISABLE_EXTERNAL_SKILLS: "1", OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: "1", IOLAUS_HOME: iolaus,
    CLAUDE_MEM_DATA_DIR: memory, ...worker, CLAUDE_MEM_WORKER_AUTOSTART: "false" }
  server = spawn(process.env.QA_OPENCODE_BIN ?? "opencode", ["serve", "--hostname", "127.0.0.1", "--port", "0"], { env, cwd: project, stdio: ["ignore", "pipe", "pipe"] })
  exited = once(server, "exit")
  for (const stream of [server.stdout, server.stderr]) stream.on("data", chunk => { log += chunk })
  const address = await until(() => log.match(/http:\/\/127.0.0.1:\d+/)?.[0], "server")
  const password = await until(() => log.match(/server password (\S+)/)?.[1], "password")
  const post = async (path, body, method = "POST") => {
    const url = new URL(`/api/${path}`, address); url.searchParams.set("location[directory]", project)
    const response = await fetch(url, { method, headers: { "content-type": "application/json", authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` },
      body: body && JSON.stringify(body), signal: AbortSignal.timeout(30000) })
    assert(response.ok, `${path}: ${response.status}`)
    const text = await response.text(); return text ? JSON.parse(text) : undefined
  }
  receipt = await exercise(post)
} finally {
  if (server && server.exitCode === null) server.kill("SIGTERM")
  await exited
  mock.closeAllConnections(); mock.close()
  rmSync(sandbox, { recursive: true, force: true })
}
assert.ok(!existsSync(sandbox))
console.log(JSON.stringify({ version, variant, ...receipt, ms: Date.now()-started, cleanup: true, passed: true }))

async function exercise(post) {
  async function catalog(owner) {
    await post(`session/${owner}/prompt`, { text: "QA:catalog", delivery: "queue" })
    await until(() => catalogPaths, "catalog")
    await post(`experimental/session/${owner}/wait`)
    for (const f of features) assert.equal(catalogPaths.includes(f), f !== disabled, catalogPaths)
    for (const f of ["search", "timeline", "get_observations"]) assert.ok(catalogPaths.includes(`tools.claude_mem_${f}`), catalogPaths)
    assert.deepEqual(legacy, routes)
    assert.deepEqual(errors, [])
  }
  if (!hasIolaus) {
    const owner = (await post("session", { agent: "build", location: { directory: project } })).data.id
    await catalog(owner)
    assert.match(catalogPaths, /selection_unavailable|policy_denied/)
    return { legacy, scope: "unavailable" }
  }
  for (const name of ["flow", "native"]) {
    const session = (await post("session", { agent: "sisyphus", location: { directory: project } })).data.id
    owners.push(session)
    await post(`session/${session}/prompt`, { text: task(name), delivery: "queue" })
    await post(`experimental/session/${session}/wait`)
    for (const marker of name === "flow" ? scheduled : ["nativeChild"]) {
      await until(() => requests.some(r => r.name === marker && r.read), marker)
    }
  }
  const nodes = () => JSON.parse(execFileSync("sqlite3", ["-readonly", "-json", join(iolaus, "iolaus.db"),
    "SELECT node_id,status,json_extract(execution_json,'$.sessionID') AS session FROM dag_nodes"], { encoding: "utf8" }) || "[]")
  const rows = await until(() => { const r = nodes(); return r.length === roles.length && r.every(n => n.status === "completed") && r }, "settlement")
  const reviewer = rows.find(r => r.node_id === "review").session
  assert.equal(rows.find(r => r.node_id === "oracle").session, reviewer, "review must reuse Oracle")
  // Flush the host event bus before checking negative assertions.
  await delay(500)
  for (const name of ["flow", "native", ...roles]) {
    const turns = requests.filter(r => r.name === name)
    assert(turns.length >= 2, name)
    const expected = hasBridge && (!active || ["flow", "native", "oracle"].includes(name))
    assert(turns.every(r => r.memory === expected), `${name}: expected startup memory ${expected}`)
  }
  const capture = posts.filter(p => p.path.startsWith("/api/sessions/"))
  if (!hasBridge) {
    assert.deepEqual(posts, [])
    return { completedNodes: rows.length, posts: 0 }
  }
  for (const owner of owners) for (const route of ["init", "observations", "summarize"]) {
    assert(capture.some(p => p.path === `/api/sessions/${route}` && p.session === owner), `owner ${route}`)
  }
  const extra = capture.filter(p => !owners.includes(p.session))
  assert.equal(extra.length === 0, active, `unexpected child capture count: ${extra.length}`)
  assert.equal(posts.some(p => roles.includes(p.marker)), !active, "child semantic requests")
  // The completed Quick session is isolated. A new top-level fork of it must not
  // inherit the scheduler's assignment even when the host copies its metadata.
  const quick = rows.find(r => r.node_id === "quick").session
  const fork = (await post(`session/${quick}/fork`, {})).data.id
  await post(`session/${fork}/prompt`, { text: task("fork"), delivery: "queue" })
  await post(`experimental/session/${fork}/wait`)
  await until(() => posts.some(p => p.session === fork && p.path === "/api/sessions/summarize"), "fork summary")
  assert(requests.some(r => r.name === "fork" && r.memory && r.read), "fork has its own memory")
  assert(posts.some(p => p.session === fork && p.path === "/api/sessions/init"), "fork captured")
  assert.deepEqual(errors, [])
  if (paired) {
    assert.notEqual(rows.find(r => r.node_id === "independent").session, rows.find(r => r.node_id === "quick").session)
    await scenario.run({ post, until, owner: owners[0], iolaus })
    assert.ok(scenario.report.recalled, "Home + A + B verified leads in model context")
    assert.deepEqual(errors, [])
  }
  if (disabled) {
    await catalog(owners[0])
    assert.deepEqual(nodes(), rows)
  }
  return { childPosts: extra.length, ownerPosts: capture.length - extra.length, fork: true, legacy, ...scenario?.report }
}
