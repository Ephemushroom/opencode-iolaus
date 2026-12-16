import assert from "node:assert/strict"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import http from "node:http"
import { homedir, tmpdir } from "node:os"
import { join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(fileURLToPath(new URL("..", import.meta.url)))
const evidence = resolve(process.argv[2] ?? join(root, ".iolaus/evidence/ulw-tier-flags"))
assert.ok(relative(root, evidence).startsWith(".iolaus/evidence/"))
mkdirSync(evidence, { recursive: true })
const binary = process.env.QA_OPENCODE_BIN ?? "/opt/homebrew/bin/opencode"
const checks = [], requests = [], errors = [], childPIDs = new Set()
const cleanup = { processGone: false, descendantsGone: false, mockClosed: false, sandboxRemoved: false, hostConfigUnchanged: false }
const sleep = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds))
const until = async (read, label, timeout = 30000) => {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) { const value = await read(); if (value) return value; await sleep(50) }
  throw new Error(`timeout: ${label}`)
}
const save = (name, value) => writeFileSync(join(evidence, name), JSON.stringify(value, null, 2) + "\n")
const digest = (path) => existsSync(path) ? createHash("sha256").update(readFileSync(path)).digest("hex") : "absent"
const hostState = () => Object.fromEntries([
  ".iolaus/iolaus.json", ".config/opencode/opencode.json", ".config/opencode/opencode.jsonc", ".config/opencode/cli.json",
].map((path) => [path, digest(join(homedir(), path))]))
const before = hostState()
let sandbox, server, exited, startupError, failure, version, active, log = ""
writeFileSync(join(evidence, "trace.ndjson"), "")

const mock = http.createServer(async (request, response) => {
  if (request.method !== "POST" || request.url !== "/v1/responses") return response.writeHead(404).end()
  try {
    const chunks = []; for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const instructions = [body.instructions, ...(body.input ?? []).filter((item) => item.role === "developer" || item.role === "system")
      .map((item) => typeof item.content === "string" ? item.content : item.content.map((part) => part.text ?? "").join("\n"))].filter(Boolean).join("\n")
    const tools = (body.tools ?? []).map((tool) => tool.name ?? tool.function?.name)
    const user = JSON.stringify((body.input ?? []).filter(item => item.role === "user"))
    const launch = active?.live && tools.includes("execute") && instructions.includes("<iolaus-mode-dag") && !requests.some(item => item.launch)
    if (tools.length || instructions.includes("<iolaus-home>")) requests.push({ name: active.name, instruction: instructions.match(/<iolaus-mode-dag[\s\S]*?<\/iolaus-mode-dag>/)?.[0] ?? null,
      modes: instructions.match(/<iolaus-mode-dag\b/g)?.length ?? 0, routing: instructions.includes("<iolaus-delegation-routing>"),
      launch, wake: JSON.stringify(body.input).includes("Iolaus Flow notice "), completed: JSON.stringify(body.input).includes("The run completed."), childTask: user.includes("<iolaus-dag-child>"),
      roleLeak: /<agent-identity>|<iolaus-(?:mode-dag|native-contract|flow-child|planner|delegation-routing)\b/.test(user),
      inactive: /no longer active|cannot be verified/i.test(instructions),
      child: instructions.includes("<iolaus-flow-child>"), cookbook: instructions.includes("<Iolaus_Flow>"),
      requestedTask: active.task ? user.includes(active.task) : undefined,
      duplicatedTask: active.task ? instructions.includes(active.task) : undefined,
      missingTask: /missing task/i.test(instructions), tools })
    const id = `qa_${requests.length}_${Date.now()}`
    const send = (event) => response.write(`data: ${JSON.stringify(event)}\n\n`)
    response.writeHead(200, { "content-type": "text/event-stream" })
    send({ type: "response.created", response: { id, created_at: Math.floor(Date.now() / 1000), model: body.model } })
    if (launch) {
      const args = JSON.stringify({ code: `return await tools.flow.template({template:"ultrawork",tier:"light",gate:false,task:"QA_LIVE_WORK"})` })
      const item = { type: "function_call", id, call_id: id, name: "execute" }
      send({ type: "response.output_item.added", output_index: 0, item: { ...item, arguments: "" } })
      send({ type: "response.function_call_arguments.delta", item_id: id, output_index: 0, delta: args })
      send({ type: "response.output_item.done", output_index: 0, item: { ...item, arguments: args, status: "completed" } })
    } else {
      send({ type: "response.output_item.added", output_index: 0, item: { type: "message", id } })
      send({ type: "response.output_text.delta", item_id: id, output_index: 0, delta: "QA_CONTEXT_OBSERVED" })
      send({ type: "response.output_item.done", output_index: 0, item: { type: "message", id } })
    }
    send({ type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } })
    response.end("data: [DONE]\n\n")
  } catch (error) { errors.push(String(error.stack ?? error)); response.writeHead(500).end() }
})

try {
  sandbox = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-ulw-tier-qa-")))
  const home = join(sandbox, "home"), project = join(sandbox, "project"), config = join(sandbox, "config"), plugin = join(sandbox, "plugin"), iolaus = join(home, ".iolaus")
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, PWD: project, TMPDIR: sandbox, IOLAUS_HOME: iolaus,
    IOLAUS_TRACE: join(evidence, "trace.ndjson"), XDG_CONFIG_HOME: config, XDG_DATA_HOME: join(sandbox, "data"), XDG_CACHE_HOME: join(sandbox, "cache"), XDG_STATE_HOME: join(sandbox, "state"),
    OPENCODE_TEST_HOME: home, OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1" }
  for (const path of [home, project, join(config, "opencode"), plugin, iolaus]) mkdirSync(path, { recursive: true })
  cpSync(join(root, "dist"), join(plugin, "dist"), { recursive: true })
  symlinkSync(join(root, "node_modules"), join(plugin, "node_modules"), "dir")
  writeFileSync(join(plugin, "package.json"), JSON.stringify({ name: "opencode-iolaus", type: "module", main: "./dist/index.js" }))
  mock.listen(0, "127.0.0.1"); await once(mock, "listening")
  writeFileSync(join(iolaus, "iolaus.json"), JSON.stringify({ mcps: [], gh: false, astGrep: false, verify: false, claimReceipt: false,
    models: { agents: { sisyphus: "openai/gpt-5.5", prometheus: "openai/gpt-5.5" } } }))
  writeFileSync(join(config, "opencode/opencode.json"), JSON.stringify({ plugins: [{ package: join(plugin, "dist") }], model: "openai/gpt-5.5", default_agent: "build",
    permissions: [{ action: "*", resource: "*", effect: "allow" }], provider: { openai: { options: { apiKey: "mock", baseURL: `http://127.0.0.1:${mock.address().port}/v1` },
      models: { "gpt-5.5": { tool_call: true, limit: { context: 200000, output: 8192 } } } } } }))
  version = execFileSync(binary, ["--version"], { env, cwd: project, encoding: "utf8" }).trim()
  server = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", "0"], { cwd: project, env, detached: true, stdio: ["ignore", "pipe", "pipe"] })
  exited = new Promise((done) => { server.once("exit", done); server.once("error", (error) => { startupError = error; done() }) })
  for (const output of [server.stdout, server.stderr]) output.on("data", (data) => { log += data })
  const base = await until(() => { if (startupError) throw startupError; return log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0] }, "server")
  const password = await until(() => log.match(/server password (\S+)/)?.[1], "password")
  const api = async (method, path, body) => {
    const response = await fetch(`${base}${path}`, { method, signal: AbortSignal.timeout(30000), headers: { "content-type": "application/json", authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` }, ...(body ? { body: JSON.stringify(body) } : {}) })
    const text = await response.text(); assert.ok(response.ok, `${method} ${path}: ${response.status}`)
    return text ? JSON.parse(text) : undefined
  }
  const scenarios = [
    { name: "bare-heavy", text: "ulw heavy fix auth", tier: "heavy", task: "fix auth" },
    { name: "flag-heavy", text: "ulw --heavy fix auth", tier: "heavy", task: "fix auth" },
    { name: "slash-long", text: "/ultrawork --heavy fix auth", tier: "heavy", task: "fix auth" },
    { name: "slash-short", text: "/ulw heavy fix auth", tier: "heavy", task: "fix auth" },
    { name: "slash-ultra", text: "/ultra --heavy QA_keep_task_in_user_role", tier: "heavy", task: "QA_keep_task_in_user_role" },
    { name: "slash-plan", text: "/ulw plan QA_plan", planning: true, task: "QA_plan" },
    { name: "flags-only", text: "/ulw --heavy", tier: "heavy", empty: true },
    { name: "marker-heavy", text: "<iolaus-mode:ultrawork>\n--heavy fix auth", tier: "heavy", task: "fix auth" },
    { name: "marker-bare", text: "<iolaus-mode:ultrawork>\nheavy fix auth", tier: "heavy", task: "fix auth" },
    { name: "bare-light", text: "ulw light fix typo", tier: "light", task: "fix typo" },
    { name: "flag-light", text: "ulw --light fix typo", tier: "light", task: "fix typo" },
    { name: "no-review", text: "ulw --no-review fix typo", review: false, task: "fix typo" },
    { name: "heavy-no-review", text: "ulw --heavy --no-review fix auth", tier: "heavy", review: false, task: "fix auth" },
    { name: "quoted", text: '"/ulw --heavy fix auth"', tier: "heavy", task: "fix auth" },
    { name: "task-word", text: "ulw fix heavy query" },
    { name: "bare-only", text: "ulw heavy" },
    { name: "default", text: "ulw fix typo" },
    { name: "unverified-metadata", text: "<iolaus-mode:ultrawork>\n--heavy fix auth", stale: true },
    { name: "scheduled-child-and-wake", text: "ulw light QA_LIVE_WORK", task: "QA_LIVE_WORK", tier: "light", live: true },
  ]
  for (const scenario of scenarios) {
    active = scenario
    const session = (await api("POST", "/api/session", { agent: "sisyphus", model: { providerID: "openai", id: "gpt-5.5" }, location: { directory: project },
      ...(scenario.stale ? { metadata: { iolaus_dag_run: "qa", iolaus_dag_node: "work" } } : {}) })).data.id
    await api("POST", `/api/session/${session}/prompt`, { text: scenario.text, delivery: "queue" })
    await api("POST", `/api/experimental/session/${session}/wait`)
    const request = await until(() => requests.find((item) => item.name === scenario.name), scenario.name)
    assert.equal(request.modes, scenario.stale || scenario.empty ? 0 : 1, "unexpected initial mode count")
    assert.equal(request.child || request.routing || request.cookbook || request.roleLeak, false, "initial owner/stop request leaked unrelated directives")
    if (scenario.task) {
      assert.equal(request.requestedTask, true, "task missing from user input")
      assert.equal(request.duplicatedTask, false, "task copied into instructions")
    }
    if (scenario.stale) {
      assert.equal(request.inactive, true, "unverified execution lacks stop guidance")
    } else if (scenario.empty) {
      assert.equal(request.instruction, null)
      assert.equal(request.missingTask, true)
    } else if (scenario.planning) {
      assert.ok(request.instruction?.includes('template="hyperplan"'), "missing hyperplan mandate")
    } else if (scenario.task) {
      const call = request.instruction?.match(/tools\.flow\.template\(\s*(\{[^}]*\})\s*\)/)?.[1]
      assert.ok(call && request.tools.includes("execute"), "missing executable template guidance")
      const template = JSON.parse(call.replace(/"task":\s*<[^>]*>/, '"task": null'))
      assert.deepEqual(template, { template: "ultrawork", task: null, ...(scenario.tier ? { tier: scenario.tier } : {}), ...(scenario.review === false ? { review: false } : {}) })
    } else {
      assert.ok(/"tier":\s*<[^>]*light[^>]*heavy/.test(request.instruction), "expected classification, not a pinned tier")
      assert.ok(/light.{0,20}default|default.{0,20}light/i.test(request.instruction), "missing light default")
    }
    if (scenario.live) {
      assert.ok(request.launch, "no mock template launch")
      const turns = () => requests.filter(item => item.name === scenario.name)
      const child = await until(() => turns().find(item => item.childTask), "scheduled work request")
      assert.ok(child.child && child.requestedTask && !child.tools.includes("question"), "active work lacks child contract/task or exposes native question")
      assert.ok(!child.cookbook && !child.routing && !child.modes && !child.roleLeak, "child received owner or user-role directives")
      const wake = await until(() => turns().find(item => item.wake), "owner completion notice")
      assert.equal(turns().filter(item => item.modes).length, 1, "template mandate repeated after creation")
      assert.ok(wake.completed, "scheduled work did not complete successfully")
      assert.ok(!wake.child && !wake.modes && !wake.roleLeak && wake.tools.includes("flow_inspect"), "wake replayed creation or lost inspection")
    }
    const traces = readFileSync(join(evidence, "trace.ndjson"), "utf8").trim().split("\n").map((line) => JSON.parse(line))
      .filter((entry) => entry.event === "iolaus.mode.rendered" && entry.sessionID === session)
    if (scenario.stale) assert.equal(traces.length, 0)
    else if (scenario.planning) assert.deepEqual(traces.map(entry => entry.mode), ["hyperplan"])
    else { assert.ok(traces.length > 0); assert.ok(traces.every((entry) => entry.tier === (scenario.tier ?? null))) }
    checks.push({ name: scenario.name, verdict: "PASS", session, tier: scenario.tier ?? null })
  }
  const table = execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number))
  const pids = [server.pid]
  for (const parent of pids) for (const [pid, ppid] of table) if (parent === ppid) pids.push(pid)
  for (const pid of pids) childPIDs.add(pid)
  const files = spawnSync("lsof", ["-Fn", "-p", pids.join(",")], { encoding: "utf8" })
  const databases = [...new Set(files.stdout.split("\n").filter((line) => /^n.*\.db(?:-(?:wal|shm))?$/.test(line)).map((line) => line.slice(1)))]
  assert.ok(databases.includes(join(iolaus, "iolaus.db")))
  assert.ok(databases.includes(join(env.XDG_DATA_HOME, "opencode/opencode.db")))
  assert.ok(databases.every((path) => path.startsWith(`${sandbox}/`)))
  checks.push({ name: "database isolation", verdict: "PASS", databases: databases.map((path) => relative(sandbox, path)) })
  assert.deepEqual(errors, [])
} catch (error) { failure = `${active?.name ?? "setup"}: ${error.stack ?? error}` }
finally {
  const signal = (name) => {
    if (!server?.pid) return false
    try { process.kill(-server.pid, name); return true } catch (error) { if (error.code !== "ESRCH") throw error; return false }
  }
  try {
    signal("SIGTERM")
    if (server?.pid) await Promise.race([exited, sleep(5000)])
    signal("SIGKILL")
    cleanup.processGone = await until(() => !signal(0), "process cleanup", 5000)
    cleanup.descendantsGone = await until(() => [...childPIDs].every((pid) => {
      try { process.kill(pid, 0); return false } catch (error) { if (error.code !== "ESRCH") throw error; return true }
    }), "descendant cleanup", 5000)
  } catch (error) { failure ??= String(error.stack ?? error) }
  mock.closeAllConnections()
  if (mock.listening) await new Promise((done) => mock.close(done))
  cleanup.mockClosed = !mock.listening
  save("requests.json", requests.map(({ instruction, ...record }) => ({ ...record, mode: instruction?.split(">")[0] ?? null })))
  writeFileSync(join(evidence, "server.log"), log.replace(/server password \S+/g, "server password <REDACTED>"))
  if (sandbox) rmSync(sandbox, { recursive: true, force: true })
  cleanup.sandboxRemoved = !sandbox || !existsSync(sandbox)
}
const after = hostState()
cleanup.hostConfigUnchanged = Object.keys(before).every((path) => before[path] === after[path])
save("host-state.json", { before, after })
if (!Object.values(cleanup).every(Boolean)) failure ??= "sandbox cleanup or host config isolation failed"
const receipt = { verdict: failure ? "FAIL" : "PASS", failure, version, checks, errors, cleanup, pluginSha256: digest(join(root, "dist/index.js")),
  limitations: ["Local mock provider observes host requests and scripts one light Flow; it does not test external model compliance."] }
save("receipt.json", receipt)
console.log(JSON.stringify(receipt, null, 2))
process.exitCode = failure ? 1 : 0
