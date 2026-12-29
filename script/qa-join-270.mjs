// QA_OPENCODE_BIN=... node script/qa-join-270.mjs [fresh .iolaus/evidence/... directory]
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { once } from "node:events"
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join, relative, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"

const root = realpathSync(fileURLToPath(new URL("..", import.meta.url)))
const dist = join(process.env.IOLAUS_QA_PACKAGE_ROOT ?? root, "dist")
const baseline = process.argv.includes("--baseline")
const binary = process.env.QA_OPENCODE_BIN ?? "/opt/homebrew/bin/opencode"
const evidence = resolve(process.argv[2] ?? join(root, ".iolaus/evidence/join-270", `live-${Date.now()}`))
assert.ok(relative(root, evidence).startsWith(".iolaus/evidence/"))
for (let p = dirname(evidence); p !== root; p = dirname(p)) {
  const stat = lstatSync(p, { throwIfNoEntry: false })
  assert.ok(!stat || stat.isDirectory(), "Linked evidence parent")
}
const digest = file => createHash("sha256").update(readFileSync(join(dist, file))).digest("hex")
const receipt = { command: `node script/qa-join-270.mjs ${relative(root, evidence)}${baseline ? " --baseline" : ""}`, binary, baseline,
  hashes: { plugin: digest("index.js"), manifest: digest("package.json") },
  isolation: "temporary HOME/XDG/IOLAUS_HOME; loopback Responses mock", cases: {}, cleanup: {} }
mkdirSync(dirname(evidence), { recursive: true })
mkdirSync(evidence)
const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-join-")))
const directory = join(sandbox, "project"), home = join(sandbox, "home")
const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, OPENCODE_TEST_HOME: home, TMPDIR: sandbox,
  XDG_CONFIG_HOME: join(sandbox, "config"), XDG_CACHE_HOME: join(sandbox, "cache"), XDG_DATA_HOME: join(sandbox, "data"),
  XDG_STATE_HOME: join(sandbox, "state"), IOLAUS_HOME: join(home, ".iolaus"), OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1" }
const started = Date.now(), elapsed = () => Date.now() - started
const file = (kind, suffix) => join(directory, `${kind}.${suffix}`)
const exists = (kind, suffix) => existsSync(file(kind, suffix))
const release = kind => writeFileSync(file(kind, "release"), "")
const token = randomUUID()
let server, stopped, failure, sequence = 0

async function until(label, check, timeout = 30000) {
  const deadline = Date.now() + timeout
  do {
    if (failure) throw failure
    const result = await check()
    if (result) return result
    await sleep(60)
  } while (Date.now() < deadline)
  throw new Error(`Timeout: ${label}`)
}

async function reply(body) {
  const items = body.input ?? []
  const first = JSON.stringify(items.find(i => i.type === "message" && i.role === "user")) ?? ""
  const match = first.match(/JOIN270_(shell|persistent|native|cancel)_(owner|worker|leaf|next)/)
  if (!match || !body.tools?.length) return { text: "Join QA" }
  const [, kind, role] = match, c = receipt.cases[kind]
  const input = JSON.stringify(items)
  const event = { role, ms: elapsed() - c.startMs }
  c.requests.push(event)
  assert.ok(c.requests.length < 20, "Unexpected model loop")
  const call = (name, args) => {
    assert.ok(body.tools.some(t => t.name === name), `${role} missing ${name}`)
    event.tool = name
    return { name, args }
  }
  const text = value => ({ text: event.text = value })
  const prefix = `JOIN270_${kind}_`
  if (role === "owner") {
    if (c.dispatched) return text("OWNER_OK")
    c.dispatched = true
    const spec = { name: prefix, stages: [
      { id: "worker", agent: kind === "native" ? "sisyphus" : "quick", prompt: `${prefix}worker` },
      { id: "next", agent: "quick", prompt: `${prefix}next` },
    ] }
    return call("execute", { code: `return await tools.flow.start(${JSON.stringify(spec)})` })
  }
  if (role === "leaf") {
    c.leafHeld = true
    await until("native release", () => exists(kind, "release"), 40000)
    return text("LEAF_REPORTED")
  }
  if (role === "next") {
    if (baseline && kind === "shell" && !c.final) { c.premature = true; return text("PREMATURE") }
    assert.ok(kind !== "cancel" && c.final && (kind === "persistent" || exists(kind, "release")), "Premature dependent request")
    assert.ok(JSON.stringify(body).includes("WORKER_FINAL"), "Dependent lacks final input")
    return text("NEXT_OK")
  }
  if (!c.launched) {
    c.launched = true
    if (kind === "native") return call("subagent", { agent: "general", description: "held leaf", prompt: `${prefix}leaf` })
    const command = `echo $$ > ${kind}.pid; i=0; while [ ! -f ${kind}.release ] && [ "$i" -lt 450 ]; do sleep 0.1; i=$((i+1)); done; touch ${kind}.done; cat report.txt`
    return call("shell", { command, description: `bounded ${kind} probe`, background: true, persistent: kind === "persistent" })
  }
  if (kind !== "persistent" && !input.includes(kind === "native" ? "LEAF_REPORTED" : token)) return text("WORKER_INTERIM")
  c.final = true
  return text("WORKER_FINAL")
}

const mock = createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/v1/responses") return res.writeHead(404).end()
  try {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString()), id = `qa_${++sequence}`
    const result = await reply(body)
    const item = result.name ? { type: "function_call", id, call_id: id, name: result.name, arguments: "" } : { type: "message", id }
    const send = event => res.write(`data: ${JSON.stringify(event)}\n\n`)
    res.writeHead(200, { "content-type": "text/event-stream" })
    send({ type: "response.created", response: { id, created_at: Math.floor(Date.now() / 1000), model: body.model } })
    send({ type: "response.output_item.added", output_index: 0, item })
    if (result.name) {
      const args = JSON.stringify(result.args)
      send({ type: "response.function_call_arguments.delta", item_id: id, output_index: 0, delta: args })
      send({ type: "response.output_item.done", output_index: 0, item: { ...item, arguments: args, status: "completed" } })
    } else {
      send({ type: "response.output_text.delta", output_index: 0, item_id: id, delta: result.text })
      send({ type: "response.output_item.done", output_index: 0, item })
    }
    send({ type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 5,
      input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } })
    res.end("data: [DONE]\n\n")
  } catch (error) { failure ??= error; res.writeHead(500).end() }
})

try {
  const config = join(env.XDG_CONFIG_HOME, "opencode")
  for (const path of [config, env.IOLAUS_HOME, directory]) mkdirSync(path, { recursive: true })
  writeFileSync(join(directory, "report.txt"), token)
  receipt.host = execFileSync(binary, ["--version"], { cwd: directory, env, encoding: "utf8", timeout: 30000 }).trim()
  assert.match(receipt.host, /^(?:opencode v)?2\.7\.0$/)
  mock.listen(0, "127.0.0.1")
  await once(mock, "listening")
  const model = "openai/gpt-5.5"
  writeFileSync(join(env.IOLAUS_HOME, "iolaus.json"), JSON.stringify({ mcps: [], gh: false, astGrep: false,
    referenceMcp: false, verify: false, models: { agents: { sisyphus: model }, categories: { quick: model } } }))
  writeFileSync(join(config, "opencode.json"), JSON.stringify({ plugins: [{ package: dist }], model,
    default_agent: "build", update: "disable", experimental: { subagent_depth: 2 },
    permissions: ["shell", "subagent", "iolaus_flow"].map(action => ({ action, resource: "*", effect: "allow" })),
    policies: [{ action: "provider.use", resource: "*", effect: "deny" }, { action: "provider.use", resource: "openai", effect: "allow" }],
    providers: { openai: { package: "@opencode/ai/providers/openai/responses",
      settings: { apiKey: "mock", baseURL: `http://127.0.0.1:${mock.address().port}/v1` },
      models: { "gpt-5.5": { tool_call: true, limit: { context: 200000, output: 8192 } } } } } }))
  server = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", "0"], {
    cwd: directory, env, detached: true, stdio: ["ignore", "pipe", "pipe"] })
  stopped = new Promise(done => {
    server.once("exit", () => done(true))
    server.once("error", error => { failure = error; done(true) })
  })
  let log = ""
  for (const stream of [server.stdout, server.stderr]) stream.on("data", chunk => { log = (log + chunk).slice(-32000) })
  await until("server startup", () => {
    assert.equal(server.exitCode, null, "Isolated server exited")
    return /http:\/\/127\.0\.0\.1:\d+/.test(log) && /server password \S+/.test(log)
  })
  const base = log.match(/http:\/\/127\.0\.0\.1:\d+/)[0], password = log.match(/server password (\S+)/)[1]
  async function post(path, body) {
    const url = new URL(path, base)
    url.searchParams.set("location[directory]", directory)
    const response = await fetch(url, { method: "POST", signal: AbortSignal.timeout(15000), redirect: "error",
      headers: { authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`, "content-type": "application/json" },
      body: JSON.stringify(body) })
    const text = await response.text()
    assert.ok(response.ok, `${path}: ${response.status} ${text.slice(0, 300)}`)
    return text && JSON.parse(text)
  }
  for (const kind of baseline ? ["native", "shell"] : ["shell", "persistent", "native", "cancel"]) {
    const c = receipt.cases[kind] = { startMs: elapsed(), requests: [] }
    const sessionID = (await post("/api/session", { agent: "build", location: { directory } })).data.id
    const name = `JOIN270_${kind}_`
    await post(`/api/session/${sessionID}/prompt`, { text: `${name}owner`, delivery: "queue" })
    async function snapshot() {
      const { output } = await post("/api/rpc/iolaus-dag/snapshot", { input: { sessionID } })
      const run = output.runs.find(r => r.name === name)
      if (!run) return
      c.last = run.nodes.map(({ id, status, settling, result }) => ({ id, status, settling, result }))
      assert.ok(["running", "completed"].includes(run.status) || kind === "cancel" && run.status === "cancelled", `${kind}: ${run.status}`)
      return run
    }
    if (baseline && kind === "shell") {
      await until("old runner completes with interim result", async () => (await snapshot())?.status === "completed")
      assert.ok(c.premature && !exists(kind,"done"))
      c.requestCount = c.requests.length
      c.latencyMs = elapsed() - c.startMs
      release(kind)
      continue
    }
    if (kind !== "persistent") {
      async function held() {
        const run = await snapshot()
        if (!run) return false
        const [worker, next] = run.nodes
        assert.equal(next.status, "pending")
        assert.ok(!c.final && !c.requests.some(r => r.role === "next"))
        return worker.status === "running" && c.requests.some(r => r.text === "WORKER_INTERIM") &&
          (kind === "native" ? c.leafHeld : exists(kind, "pid") && !exists(kind, "done") &&
            Array.isArray(worker.settling) && worker.settling.includes("shell"))
      }
      await until(`${kind} held`, held)
      await sleep(400)
      assert.ok(await held(), "Lost held state")
      c.held = c.last
      c.releaseMs = elapsed() - c.startMs
      if (kind === "cancel") {
        const run = await snapshot()
        const stopping = post("/api/rpc/iolaus-dag/action", {input:{sessionID,runID:run.runID,generation:run.generation,action:"cancel"}})
        await until("cancellation accepted", async () => (await snapshot())?.status === "cancelled")
        release(kind)
        await stopping
        await until("cancelled shell settled", () => exists(kind, "done"), 5000)
        await post(`/api/experimental/session/${run.nodes[0].sessionID}/wait`)
        assert.equal((await snapshot()).status, "cancelled")
        assert.ok(!c.requests.some(r => r.role === "next"))
        c.pass = true
        continue
      }
      release(kind)
    }
    await until(`${kind} completion`, async () => (await snapshot())?.status === "completed")
    c.latencyMs = elapsed() - c.startMs
    if (c.releaseMs != null) c.releaseToCompletionMs = c.latencyMs - c.releaseMs
    assert.equal(JSON.parse(c.last[0].result).text, "WORKER_FINAL")
    assert.equal(JSON.parse(c.last[1].result).text, "NEXT_OK")
    if (kind === "persistent") {
      await until("persistent startup", () => exists(kind, "pid"), 3000)
      assert.ok(!exists(kind, "done"))
      process.kill(Number(readFileSync(file(kind, "pid"), "utf8")), 0)
      c.completedWhileAlive = true
      release(kind)
    }
    if (kind !== "native") await until(`${kind} exit marker`, () => exists(kind, "done"), 3000)
    await post(`/api/experimental/session/${sessionID}/wait`)
    c.requestCount = c.requests.length
    c.pass = true
  }
  if (failure) throw failure
} catch (error) {
  receipt.error = String(error)
  throw error
} finally {
  if (existsSync(directory)) for (const kind of ["native", "shell", "persistent", "cancel"]) release(kind)
  for (const kind of ["shell", "persistent", "cancel"]) {
    if (!exists(kind, "pid")) continue
    const pid = Number(readFileSync(file(kind, "pid"), "utf8"))
    const alive = () => { try { process.kill(pid, 0); return true } catch { return false } }
    for (let i = 0; i < 50 && alive(); i++) await sleep(50)
    receipt.cleanup[kind] = !alive()
  }
  if (server?.pid && server.exitCode === null && server.signalCode === null) {
    for (const signal of ["SIGTERM", "SIGKILL"]) {
      try { process.kill(-server.pid, signal) } catch (error) { if (error.code !== "ESRCH") throw error }
      if (await Promise.race([stopped, sleep(3000, false, { ref: false })])) break
    }
  }
  receipt.cleanup.host = !server?.pid || server.exitCode !== null || server.signalCode !== null
  mock.closeAllConnections()
  if (mock.listening) await new Promise(done => mock.close(done))
  receipt.cleanup.mock = !mock.listening
  rmSync(sandbox, { recursive: true, force: true })
  receipt.cleanup.sandbox = !existsSync(sandbox)
  receipt.modelRequests = sequence
  receipt.totalMs = elapsed()
  receipt.pass = !receipt.error && Object.values(receipt.cleanup).every(Boolean)
  writeFileSync(join(evidence, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n")
  console.log(evidence, receipt.pass ? "PASS" : "FAIL")
  if (!receipt.pass) process.exitCode = 1
}
