import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"

// node script/qa-opencode-270.mjs [.iolaus/evidence/<fresh-case>]
const root = fileURLToPath(new URL("../", import.meta.url))
const parent = join(root, ".iolaus/evidence")
const evidence = resolve(process.argv[2] ?? join(parent, `opencode-270-${Date.now()}`))
assert.ok(evidence.startsWith(`${parent}/`))
mkdirSync(evidence, { recursive: true })
assert.equal(realpathSync(evidence), evidence)
const binary = process.env.QA_OPENCODE_BIN ?? "/opt/homebrew/bin/opencode"
const started = performance.now()
const elapsed = since => Math.round(performance.now() - since)
const hashes = Object.fromEntries(["index.js", "prompts.js", "tui.js"].map(file =>
  [file, createHash("sha256").update(readFileSync(join(root, "dist", file))).digest("hex")]))
const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-270-")))
const home = join(sandbox, "home"), project = join(sandbox, "project"), config = join(sandbox, "config")
const env = {
  PATH: process.env.PATH, HOME: home, USERPROFILE: home, OPENCODE_TEST_HOME: home, TMPDIR: sandbox,
  XDG_CONFIG_HOME: config, XDG_DATA_HOME: join(sandbox, "data"), XDG_STATE_HOME: join(sandbox, "state"),
  XDG_CACHE_HOME: join(sandbox, "cache"), XDG_RUNTIME_DIR: join(sandbox, "runtime"), IOLAUS_HOME: join(home, ".iolaus"),
  OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1",
}
const report = { command: process.argv.slice(1), binary, sandbox, hashes, cases: [], errors: [] }
const probes = new Map()
const hits = []
const nonce = randomUUID()
const mock = createServer(async (req, res) => {
  if (req.method === "GET" && ["/allowed", "/blocked"].includes(req.url)) {
    hits.push(req.url)
    return res.end(nonce)
  }
  if (req.method !== "POST" || req.url !== "/v1/responses") return res.writeHead(404).end()
  try {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const session = req.headers["x-opencode-session-id"] ?? req.headers["x-opencode-session"]
    const probe = probes.get(session)
    assert.ok(probe, `Unexpected model session ${session}`)
    const id = `qa_${randomUUID()}`
    const output = body.input.find(item => ["custom_tool_call_output", "function_call_output"].includes(item.type) && item.call_id === probe.callID)
    res.writeHead(200, { "content-type": "text/event-stream" })
    const send = (type, data) => res.write(`data: ${JSON.stringify({ type, ...data })}\n\n`)
    send("response.created", { response: { id, created_at: Math.floor(Date.now() / 1000), model: body.model } })
    if (!probe.callID) {
      probe.callID = id
      probe.tools = body.tools.map(tool => tool.name)
      const item = { type: "function_call", id, call_id: id, name: "execute", arguments: "" }
      const args = JSON.stringify({ code: probe.code })
      send("response.output_item.added", { output_index: 0, item })
      send("response.function_call_arguments.delta", { output_index: 0, item_id: id, delta: args })
      send("response.output_item.done", { output_index: 0, item: { ...item, arguments: args, status: "completed" } })
    } else {
      const item = { type: "message", id }
      send("response.output_item.added", { output_index: 0, item })
      send("response.output_text.delta", { output_index: 0, item_id: id, delta: "QA_DONE" })
      send("response.output_item.done", { output_index: 0, item })
      if (output) probe.output = typeof output.output === "string" ? output.output : JSON.stringify(output.output)
    }
    send("response.completed", { response: { usage: { input_tokens: 10, output_tokens: 5,
      input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } })
    res.end("data: [DONE]\n\n")
  } catch (error) {
    report.errors.push(String(error))
    if (!res.headersSent) res.writeHead(500)
    res.end()
  }
})

let server, closed, log = ""
async function until(read, label) {
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) {
    if (server.exitCode !== null || server.signalCode) throw new Error("QA server exited")
    const result = read()
    if (result) return result
    await sleep(50)
  }
  throw new Error(`Timeout waiting for ${label}`)
}

try {
  for (const dir of [project, env.IOLAUS_HOME, env.XDG_RUNTIME_DIR, join(config, "opencode")]) mkdirSync(dir, { recursive: true, mode: 0o700 })
  report.version = execFileSync(binary, ["--version"], { env, cwd: project, encoding: "utf8", timeout: 10000 }).trim()
  assert.match(report.version, /^(?:opencode v)?2\.7\.0$/)
  mock.listen(0, "127.0.0.1")
  await once(mock, "listening")
  const origin = `http://127.0.0.1:${mock.address().port}`
  const model = "openai/gpt-5.5"
  writeFileSync(join(env.IOLAUS_HOME, "iolaus.json"), JSON.stringify({ mcps: [], gh: false, verify: false,
    models: { agents: { explore: model, prometheus: model, momus: model }, categories: { quick: model } } }))
  writeFileSync(join(config, "opencode/opencode.json"), JSON.stringify({
    plugins: [{ package: join(root, "dist") }], model, default_agent: "build",
    // Exercise the hook even when user configuration appends a permissive API rule.
    permissions: [{ action: "opencode_api", resource: "*", effect: "allow" }, { action: "webfetch", resource: "*", effect: "deny" },
      { action: "webfetch", resource: `${origin}/allowed`, effect: "allow" }],
    policies: [{ action: "provider.use", resource: "*", effect: "deny" }, { action: "provider.use", resource: "openai", effect: "allow" }],
    providers: { openai: { package: "@opencode/ai/providers/openai/responses", settings: { apiKey: "fake-key", baseURL: `${origin}/v1` },
      models: { "gpt-5.5": { tool_call: true, limit: { context: 200000, output: 8192 } } } } },
  }))
  report.serve = ["serve", "--hostname", "127.0.0.1", "--port", "0"]
  server = spawn(binary, report.serve, { env, cwd: project, stdio: ["ignore", "pipe", "pipe"] })
  closed = new Promise(resolve => server.once("close", resolve))
  server.on("error", error => report.errors.push(String(error)))
  for (const stream of [server.stdout, server.stderr]) stream.on("data", chunk => { log += chunk })
  const base = await until(() => log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0], "server URL")
  const password = await until(() => log.match(/server password (\S+)/)?.[1], "server password")
  const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`
  report.startupMs = elapsed(started)
  async function api(path, body) {
    const response = await fetch(base + path, { method: body ? "POST" : "GET", signal: AbortSignal.timeout(30000),
      headers: { authorization, "content-type": "application/json" }, body: JSON.stringify(body) })
    const text = await response.text()
    assert.ok(response.ok, `${path}: ${response.status} ${text.slice(0, 200)}`)
    return text ? JSON.parse(text) : undefined
  }
  async function check(agent, name, code, verify, permissions) {
    const start = performance.now()
    const row = { agent, name, verdict: "FAIL" }
    report.cases.push(row)
    const probe = { code }
    try {
      const session = (await api("/api/session", { agent, title: `QA ${name}`, location: { directory: project }, permissions })).data.id
      row.session = session
      assert.equal((await api(`/api/session/${session}`)).data.agent, agent)
      probes.set(session, probe)
      await api(`/api/session/${session}/prompt`, { text: `QA ${name}` })
      await api(`/api/experimental/session/${session}/wait`, {})
      if (name === "execute-denied") {
        assert.ok(probe.tools && !probe.tools.includes("execute") && !probe.output?.includes(nonce))
        row.verdict = "PASS"
        return
      }
      assert.ok(probe.output, `${agent} ${name}: missing tool result`)
      assert.ok(probe.tools.includes("execute"), "execute not advertised")
      verify(probe.output, probe.tools)
      row.verdict = "PASS"
    } catch (error) { row.error = String(error).slice(0, 500) }
    finally {
      row.output = probe.output?.slice(0, 600)
      row.elapsedMs = elapsed(start)
    }
  }
  await check("explore", "loopback", `return await (await fetch('${origin}/allowed')).text()`, output => {
    assert.ok(output.includes(nonce))
    assert.deepEqual(hits, ["/allowed"])
  })
  const denied = action => output => {
    assert.match(output, /denied|not allowed|forbidden/i)
    assert.ok(output.includes(action), `Missing ${action} permission failure`)
    assert.ok(!output.includes("FETCH_SUCCEEDED"))
  }
  const attempt = url => `try { const r = await fetch('${url}'); return 'FETCH_SUCCEEDED ' + r.status } catch (e) { return String(e) }`
  await check("explore", "webfetch", attempt(`${origin}/blocked`), denied("webfetch"))
  // v2.7.0 packages/core/src/codemode/api.ts exposes GET /api/info; non-curated routes fail before permissions.
  for (const agent of ["explore", "prometheus", "momus", "quick"]) {
    await check(agent, "opencode_api", attempt("opencode:///api/info"), denied("opencode_api"))
    await check(agent, "cross-session", `
      const catalog = search({namespace:'opencode', limit:100})
      const paths = catalog.items.map(item => item.path)
      return { marker: !catalog.remaining ? 'CATALOG_OK' : 'INCOMPLETE', paths }
    `, (output, tools) => {
      assert.match(output, /CATALOG_OK/)
      assert.doesNotMatch(output, /opencode\.session\.(create|prompt|interrupt)\b/)
      for (const action of ["create", "prompt", "interrupt"]) assert.ok(!tools.includes(`opencode_session_${action}`))
    })
  }
  await check("explore", "execute-denied", `return await (await fetch('${origin}/allowed')).text()`, undefined,
    [{action:"execute",resource:"*",effect:"deny"}])
  assert.deepEqual(hits, ["/allowed"])
} catch (error) { report.errors.push(String(error)) }
finally {
  if (server) {
    if (server.exitCode === null && !server.signalCode) server.kill("SIGTERM")
    const timer = setTimeout(() => server.kill("SIGKILL"), 5000)
    await closed
    clearTimeout(timer)
    report.serverExit = { code: server.exitCode, signal: server.signalCode }
  }
  if (mock.listening) {
    const stopped = once(mock, "close")
    mock.close()
    mock.closeAllConnections()
    await stopped
  }
  rmSync(sandbox, { recursive: true, force: true })
  report.hits = hits
  report.elapsedMs = elapsed(started)
  report.cleaned = true
  report.verdict = !report.errors.length && report.cases.length === 11 && report.cases.every(row => row.verdict === "PASS") ? "PASS" : "FAIL"
  writeFileSync(join(evidence, "summary.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" })
  console.log(report.verdict, evidence, report.elapsedMs, "ms")
  if (report.verdict !== "PASS") process.exitCode = 1
}
