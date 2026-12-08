import assert from "node:assert/strict"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import http from "node:http"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"

const root = process.cwd(), evidence = resolve(import.meta.dirname)
const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-interrupt-qa-")))
const binary = process.env.QA_OPENCODE_BIN ?? "/opt/homebrew/bin/opencode"
const home = join(sandbox, "home"), config = join(sandbox, "config"), project = join(sandbox, "project"), pkg = join(sandbox, "plugin")
for (const directory of [home, project, pkg, join(home, ".iolaus"), join(config, "opencode")]) mkdirSync(directory, { recursive: true })
const hostPaths = [join(homedir(), ".iolaus/iolaus.json"), join(homedir(), ".config/opencode/opencode.json")]
const hostState = () => hostPaths.map((path) => existsSync(path) ? createHash("sha256").update(readFileSync(path)).digest("hex") : "absent")
const before = hostState(), requests = [], checks = [], errors = []
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const until = async (read, label) => {
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) { const value = await read(); if (value) return value; await sleep(50) }
  throw new Error(`timeout: ${label}`)
}
const events = (id, call) => {
  const result = [{ type: "response.created", response: { id, created_at: Math.floor(Date.now() / 1000), model: "gpt-5.5" } }]
  if (call) {
    const args = JSON.stringify(call.args)
    result.push({ type: "response.output_item.added", output_index: 0, item: { type: "function_call", id, call_id: id, name: call.name, arguments: "" } },
      { type: "response.function_call_arguments.delta", item_id: id, output_index: 0, delta: args },
      { type: "response.output_item.done", output_index: 0, item: { type: "function_call", id, call_id: id, name: call.name, arguments: args, status: "completed" } })
  } else result.push({ type: "response.output_item.added", output_index: 0, item: { type: "message", id } },
    { type: "response.output_text.delta", item_id: id, output_index: 0, delta: "QA_DONE" },
    { type: "response.output_item.done", output_index: 0, item: { type: "message", id } })
  result.push({ type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } })
  return result
}
const mock = http.createServer(async (request, response) => {
  try {
    if (request.url !== "/v1/responses" || request.method !== "POST") return response.writeHead(404).end()
    const chunks = []; for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString()), input = body.input ?? []
    const lastUser = input.findLastIndex((item) => item.type === "message" && item.role === "user" && /QA_COMMAND:/.test(JSON.stringify(item)))
    const command = JSON.stringify(input[lastUser] ?? {}).match(/QA_COMMAND:([A-Za-z0-9+/=]+)/)?.[1]
    const outputs = input.slice(lastUser).filter((item) => ["function_call_output", "custom_tool_call_output"].includes(item.type))
    requests.push({ command, outputs })
    assert.ok(requests.length < 200)
    const call = body.tools?.length && command && !outputs.length ? JSON.parse(Buffer.from(command, "base64").toString()) : undefined
    response.writeHead(200, { "content-type": "text/event-stream" })
    for (const event of events(`qa_${requests.length}`, call)) response.write(`data: ${JSON.stringify(event)}\n\n`)
    response.end("data: [DONE]\n\n")
  } catch (error) { errors.push(String(error)); response.writeHead(500).end() }
})
const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: sandbox, PWD: project,
  XDG_CONFIG_HOME: config, XDG_DATA_HOME: join(sandbox, "data"), XDG_CACHE_HOME: join(sandbox, "cache"), XDG_STATE_HOME: join(sandbox, "state"),
  OPENCODE_TEST_HOME: home, IOLAUS_HOME: join(home, ".iolaus"), OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1" }
let server, exited, log = "", failure, databases = [], version
try {
  mock.listen(0, "127.0.0.1"); await once(mock, "listening")
  symlinkSync(join(root, "dist"), join(pkg, "dist"), "dir")
  symlinkSync(join(root, "node_modules"), join(pkg, "node_modules"), "dir")
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "opencode-iolaus", type: "module", main: "./dist/index.js" }))
  const model = "openai/gpt-5.5"
  writeFileSync(join(home, ".iolaus/iolaus.json"), JSON.stringify({ mcps: [], gh: false, astGrep: false, verify: false,
    models: { agents: { sisyphus: model, oracle: model, prometheus: model }, categories: { quick: model } } }))
  writeFileSync(join(config, "opencode/opencode.json"), JSON.stringify({ plugins: [{ package: join(pkg, "dist") }], model, experimental: { subagent_depth: 4 },
    agents: { "qa-worker": { mode: "all", description: "Isolated QA native worker" } },
    provider: { openai: { options: { apiKey: "mock", baseURL: `http://127.0.0.1:${mock.address().port}/v1` }, models: { "gpt-5.5": { tool_call: true, limit: { context: 200000, output: 8192 } } } } } }))
  version = execFileSync(binary, ["--version"], { env, cwd: project, encoding: "utf8" }).trim()
  assert.equal(version, "opencode v2.4.6")
  server = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", "0"], { cwd: project, env, detached: true, stdio: ["ignore", "pipe", "pipe"] })
  exited = once(server, "exit")
  server.stdout.on("data", (data) => { log += data }); server.stderr.on("data", (data) => { log += data })
  const base = await until(() => log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0], "server")
  const password = await until(() => log.match(/server password (\S+)/)?.[1], "password")
  const api = async (method, path, body) => {
    const response = await fetch(`${base}${path}`, { method, signal: AbortSignal.timeout(35000), headers: { "content-type": "application/json", authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` }, ...(body ? { body: JSON.stringify(body) } : {}) })
    const text = await response.text()
    assert.ok(response.ok, `${method} ${path}: ${response.status} ${text}`)
    return text ? JSON.parse(text) : undefined
  }
  const create = async (agent = "sisyphus") => (await api("POST", "/api/session", { agent, model: { providerID: "openai", id: "gpt-5.5" }, location: { directory: project } })).data.id
  const command = async (sessionID, name, args) => {
    const encoded = Buffer.from(JSON.stringify({ name, args })).toString("base64")
    const start = requests.length
    await api("POST", `/api/session/${sessionID}/prompt`, { text: `QA_COMMAND:${encoded}`, delivery: "queue" })
    const record = await until(() => requests.slice(start).find((item) => item.command === encoded && item.outputs.length), `tool ${name}`)
    return record.outputs.at(-1).output
  }
  const interrupt = (caller, target) => command(caller, "execute", { code: `return await tools.opencode.session.interrupt({sessionID: ${JSON.stringify(target)}})` })
  const owner = await create(), foreign = await create()
  const native = async (caller, label) => {
    const output = await command(caller, "subagent", { agent: "qa-worker", description: label, prompt: "QA_NATIVE" })
    const sessionID = output.match(/sessionID[=: ]+(ses_\w+)/)?.[1]
    assert.ok(sessionID, output)
    await api("POST", `/api/experimental/session/${sessionID}/wait`)
    return sessionID
  }
  const direct = await native(owner, "direct"), nested = await native(direct, "nested")
  for (const target of [direct, nested]) {
    const output = await interrupt(owner, target)
    assert.doesNotMatch(output, /\[iolaus|error|not available|not a function/i)
    checks.push({ name: "native descendant interrupt allowed", target, output })
  }
  for (const target of [foreign, "ses_missing_qa"]) {
    const output = await interrupt(owner, target)
    assert.match(output, /\[iolaus session\]/)
    checks.push({ name: "unrelated or unavailable refused", target, output })
  }
  for (const agent of ["oracle", "quick"]) {
    const caller = await create(agent)
    const output = await interrupt(caller, direct)
    assert.match(output, /Unknown tool 'opencode\.session\.interrupt'|is not a function|Cannot read properties of undefined|not available|denied/i)
    checks.push({ name: "restricted lane lacks session interrupt", agent, output })
  }
  {
    const caller = await create("prometheus")
    const output = await interrupt(caller, direct)
    assert.match(output, /\[iolaus planner\]|Unknown tool 'opencode\.session\.interrupt'|is not a function|Cannot read properties of undefined|not available|denied/i)
    checks.push({ name: "prometheus session interrupt denied", output })
  }
  const created = JSON.parse(await command(owner, "iolaus_flow", { action: "create", definition: { name: "Interrupt QA", nodes: [
    { id: "work", agent: "sisyphus", prompt: "QA_FLOW", dependsOn: [] },
    { id: "gate", kind: "gate", prompt: "QA pending", dependsOn: ["work"] },
  ] } }))
  const runID = created.runID
  assert.ok(runID)
  await until(async () => {
    const view = await api("POST", `/api/rpc/iolaus-dag/snapshot?location[directory]=${encodeURIComponent(project)}`, { input: { sessionID: owner } })
    return view.output.runs.find((run) => run.runID === runID && run.status === "paused")
  }, "paused flow")
  const snapshot = JSON.parse(await command(owner, "iolaus_flow", { action: "snapshot", run_id: runID }))
  const flowChild = snapshot.run.nodes.find((node) => node.definition.id === "work").execution.sessionID
  for (const caller of [owner, foreign]) {
    const output = await interrupt(caller, flowChild)
    assert.match(output, /\[iolaus flow\]/)
    assert.match(output, /cancel/)
    if (caller === owner) assert.ok(output.includes(runID))
    else assert.match(output, /owning Flow session/)
    checks.push({ name: "Flow child interrupt refused", caller, output })
  }
  const workerNative = await native(flowChild, "worker native")
  const workerOutput = await interrupt(flowChild, workerNative)
  assert.doesNotMatch(workerOutput, /\[iolaus|error|not available|not a function/i)
  checks.push({ name: "Flow worker may interrupt its own native subagent", output: workerOutput })
  const cancelled = JSON.parse(await command(owner, "iolaus_flow", { action: "cancel", run_id: runID }))
  assert.equal(cancelled.status, "cancelled")
  checks.push({ name: "Flow cancellation uses scheduler", runID })
  const processes = execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number))
  const pids = [server.pid]
  for (const parent of pids) for (const [pid, ppid] of processes) if (ppid === parent) pids.push(pid)
  const opened = spawnSync("lsof", ["-Fn", "-p", pids.join(",")], { encoding: "utf8" })
  databases = opened.stdout.split("\n").filter((line) => /^n.*\.db(?:-(?:wal|shm))?$/.test(line)).map((line) => line.slice(1))
  assert.ok(databases.length, JSON.stringify({ pids, status: opened.status, stderr: opened.stderr, stdout: opened.stdout }))
  assert.ok(databases.every((path) => path.startsWith(`${sandbox}/`)))
  assert.deepEqual(errors, [])
} catch (error) { failure = String(error.stack ?? error) }
finally {
  if (server) { try { process.kill(-server.pid, "SIGTERM") } catch {} await exited }
  mock.closeAllConnections(); await new Promise((done) => mock.close(done))
  assert.deepEqual(hostState(), before)
  writeFileSync(join(evidence, "server.log"), log.replace(/server password \S+/g, "server password [redacted]"))
  writeFileSync(join(evidence, "requests.json"), JSON.stringify(requests, null, 2))
  rmSync(sandbox, { recursive: true, force: true })
  writeFileSync(join(evidence, "receipt.json"), JSON.stringify({ verdict: failure ? "FAIL" : "PASS", version, failure, checks, databases, hostConfigUnchanged: true, sandboxRemoved: !existsSync(sandbox), processExited: server?.exitCode !== null }, null, 2))
}
if (failure) throw new Error(failure)
console.log(JSON.stringify({ verdict: "PASS", checks: checks.length, evidence }, null, 2))
