import assert from "node:assert/strict"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import http from "node:http"
import { join, resolve } from "node:path"

const evidence = import.meta.dirname, root = resolve(evidence, "../../..")
const sandbox = join(evidence, "sandbox"), project = join(sandbox, "project"), foreign = join(sandbox, "foreign")
const home = join(sandbox, "home"), config = join(sandbox, "config"), plugin = join(sandbox, "plugin")
const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, PWD: project, TMPDIR: sandbox,
  IOLAUS_HOME: join(home, ".iolaus"), XDG_CONFIG_HOME: config, XDG_DATA_HOME: join(sandbox, "data"),
  XDG_CACHE_HOME: join(sandbox, "cache"), XDG_STATE_HOME: join(sandbox, "state"), OPENCODE_TEST_HOME: home,
  OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1" }
const binary = process.env.QA_OPENCODE_BIN ?? "/opt/homebrew/bin/opencode"
const checks = [], errors = [], childPIDs = new Set()
let server, exited, log = "", failure, version
const sleep = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds))
const until = async (read, label) => {
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) { const result = await read(); if (result) return result; await sleep(50) }
  throw new Error(`Timeout: ${label}`)
}
const definition = { name: "Ownership metadata QA", nodes: [
  { id: "local", agent: "quick", prompt: "QA_CHILD:local" },
  { id: "reuse", agent: "quick", prompt: "QA_CHILD:reuse", dependsOn: ["local"], sessionFrom: "local" },
  { id: "reference", agent: "quick", prompt: "QA_CHILD:reference", reference: "foreign" },
  { id: "directory", agent: "quick", prompt: "QA_CHILD:directory", directory: foreign },
] }
const mock = http.createServer(async (request, response) => {
  try {
    if (request.method !== "POST" || request.url !== "/v1/responses") return response.writeHead(404).end()
    const chunks = []; for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const first = JSON.stringify((body.input ?? []).find((item) => item.type === "message" && item.role === "user") ?? "")
    const outputs = (body.input ?? []).filter((item) => item.type === "function_call_output")
    const call = first.includes("QA_OWNER") && !outputs.length && body.tools?.length
    const id = `qa_${Date.now()}`, send = (event) => response.write(`data: ${JSON.stringify(event)}\n\n`)
    response.writeHead(200, { "content-type": "text/event-stream" })
    send({ type: "response.created", response: { id, created_at: Math.floor(Date.now() / 1000), model: body.model } })
    const item = call ? { type: "function_call", id, call_id: id, name: "iolaus_flow", arguments: "" } : { type: "message", id }
    send({ type: "response.output_item.added", output_index: 0, item })
    if (call) {
      const args = JSON.stringify({ action: "create", definition })
      send({ type: "response.function_call_arguments.delta", item_id: id, output_index: 0, delta: args })
      send({ type: "response.output_item.done", output_index: 0, item: { ...item, arguments: args, status: "completed" } })
    } else {
      send({ type: "response.output_text.delta", item_id: id, output_index: 0, delta: "QA_COMPLETE" })
      send({ type: "response.output_item.done", output_index: 0, item })
    }
    send({ type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } })
    response.end("data: [DONE]\n\n")
  } catch (error) { errors.push(String(error)); response.writeHead(500).end() }
})
const cleanup = { processGone: false, descendantsGone: false, mockClosed: false, sandboxRemoved: false }
try {
  assert.equal(existsSync(sandbox), false)
  for (const path of [project, foreign, home, plugin, env.IOLAUS_HOME, join(config, "opencode")]) mkdirSync(path, { recursive: true })
  cpSync(join(root, "dist"), join(plugin, "dist"), { recursive: true })
  symlinkSync(join(root, "node_modules"), join(plugin, "node_modules"), "dir")
  writeFileSync(join(plugin, "package.json"), JSON.stringify({ name: "opencode-iolaus", type: "module", main: "./dist/index.js" }))
  writeFileSync(join(project, "opencode.json"), JSON.stringify({ references: { foreign: { path: foreign } } }))
  mock.listen(0, "127.0.0.1"); await once(mock, "listening")
  writeFileSync(join(env.IOLAUS_HOME, "iolaus.json"), JSON.stringify({ mcps: [], gh: false, astGrep: false, verify: false, claimReceipt: false,
    models: { agents: { sisyphus: "openai/gpt-5.5" }, categories: { quick: "openai/gpt-5.5" } } }))
  writeFileSync(join(config, "opencode/opencode.json"), JSON.stringify({ plugins: [{ package: join(plugin, "dist") }], model: "openai/gpt-5.5",
    permissions: [{ action: "*", resource: "*", effect: "allow" }], provider: { openai: { options: { apiKey: "mock", baseURL: `http://127.0.0.1:${mock.address().port}/v1` },
      models: { "gpt-5.5": { tool_call: true, limit: { context: 200000, output: 8192 } } } } } }))
  version = execFileSync(binary, ["--version"], { env, cwd: project, encoding: "utf8" }).trim()
  server = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", "0"], { cwd: project, env, detached: true, stdio: ["ignore", "pipe", "pipe"] })
  exited = once(server, "exit")
  for (const output of [server.stdout, server.stderr]) output.on("data", (data) => { log += data })
  const address = await until(() => log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0], "server")
  const password = await until(() => log.match(/server password (\S+)/)?.[1], "password")
  const api = async (method, path, body) => {
    const response = await fetch(`${address}${path}`, { method, signal: AbortSignal.timeout(30000), headers: { "content-type": "application/json", authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` }, ...(body ? { body: JSON.stringify(body) } : {}) })
    const text = await response.text(); assert.ok(response.ok, `${method} ${path}: ${response.status} ${text}`)
    return text ? JSON.parse(text) : undefined
  }
  const owner = (await api("POST", "/api/session", { agent: "sisyphus", location: { directory: project } })).data.id
  await api("POST", `/api/session/${owner}/prompt`, { text: "QA_OWNER", delivery: "queue" })
  const run = await until(async () => {
    const snapshot = await api("POST", `/api/rpc/iolaus-dag/snapshot?location[directory]=${encodeURIComponent(project)}`, { input: { sessionID: owner } })
    const candidate = snapshot.output.runs[0]
    return candidate && ["completed", "failed"].includes(candidate.status) ? candidate : undefined
  }, "Flow completion")
  assert.equal(run.status, "completed", JSON.stringify(run))
  for (const entry of run.nodes) {
    const session = (await api("GET", `/api/session/${entry.sessionID}`)).data
    assert.equal(session.metadata.owner_session_id, owner)
    assert.equal("delegated" in session.metadata, false)
    assert.equal(session.location.directory, ["reference", "directory"].includes(entry.id) ? foreign : project)
    checks.push({ name: entry.id, sessionID: session.id, ownerSessionID: owner, metadata: session.metadata, verdict: "PASS" })
  }
  assert.equal(run.nodes.find((entry) => entry.id === "local").sessionID, run.nodes.find((entry) => entry.id === "reuse").sessionID)
  assert.equal((await api("GET", `/api/session/${owner}`)).data.metadata?.owner_session_id, undefined)
  checks.push({ name: "reuse retains session; owner has no delegation metadata", verdict: "PASS" })
  const table = execFileSync("ps", ["-axo", "pid=,ppid="], { cwd: root, encoding: "utf8" }).trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number))
  const pids = [server.pid]
  for (const parent of pids) for (const [pid, ppid] of table) if (parent === ppid) pids.push(pid)
  for (const pid of pids) childPIDs.add(pid)
  const files = spawnSync("lsof", ["-Fn", "-p", pids.join(",")], { cwd: root, encoding: "utf8" })
  assert.equal(files.error, undefined)
  const databases = [...new Set(files.stdout.split("\n").filter((line) => /^n.*\.db(?:-(?:wal|shm))?$/.test(line)).map((line) => line.slice(1)))]
  assert.ok(databases.includes(join(env.IOLAUS_HOME, "iolaus.db")))
  assert.ok(databases.includes(join(env.XDG_DATA_HOME, "opencode/opencode.db")))
  assert.ok(databases.every((path) => path.startsWith(`${sandbox}/`)))
  checks.push({ name: "database isolation", verdict: "PASS", databases })
  assert.deepEqual(errors, [])
} catch (error) { failure = String(error.stack ?? error) }
finally {
  const signal = (name) => { if (!server?.pid) return false; try { process.kill(-server.pid, name); return true } catch (error) { if (error.code !== "ESRCH") throw error; return false } }
  signal("SIGTERM")
  if (exited) await Promise.race([exited, sleep(5000)])
  signal("SIGKILL")
  cleanup.processGone = await until(() => !signal(0), "process cleanup")
  cleanup.descendantsGone = await until(() => [...childPIDs].every((pid) => { try { process.kill(pid, 0); return false } catch (error) { if (error.code !== "ESRCH") throw error; return true } }), "descendant cleanup")
  mock.closeAllConnections()
  if (mock.listening) await new Promise((done) => mock.close(done))
  cleanup.mockClosed = !mock.listening
  rmSync(sandbox, { recursive: true, force: true })
  cleanup.sandboxRemoved = !existsSync(sandbox)
}
writeFileSync(join(evidence, "server.log"), log.replace(/server password \S+/g, "server password <REDACTED>"))
const receipt = { verdict: failure ? "FAIL" : "PASS", failure, version, checks, errors, cleanup,
  pluginSha256: createHash("sha256").update(readFileSync(join(root, "dist/index.js"))).digest("hex"),
  limitations: ["Live QA covers fresh, cross-repository and reused sessions; model-failure continuation is covered by unit tests.", "Only isolated sandbox state was inspected; no real host configuration or database was opened."] }
writeFileSync(join(evidence, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n")
console.log(JSON.stringify(receipt, null, 2))
process.exitCode = failure ? 1 : 0
