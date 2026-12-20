// Real OpenCode CLI + Desktop, disposable configuration, loopback scripted model.
// Pass the extracted package root or dist/ as argv[2]. No installed profiles are used.
import assert from "node:assert/strict"
import { spawn, execFileSync } from "node:child_process"
import { once } from "node:events"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { flowCommand } from "./qa-flow-command.mjs"

const root = resolve(import.meta.dirname, "..")
const source = realpathSync(process.argv.slice(2).find(arg => arg !== "--web") ?? join(root, "dist"))
const binary = process.env.QA_OPENCODE_BIN ?? "/opt/homebrew/bin/opencode"
const desktop = process.env.QA_DESKTOP_BIN ?? "/Applications/OpenCode.app/Contents/MacOS/OpenCode"
const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-desktop-")))
const home = join(sandbox, "home"), project = join(home, "workspace"), plugins = join(sandbox, "plugins")
const config = join(sandbox, "config"), data = join(sandbox, "data")
const save = (file, value) => {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value, null, 2))
}
const until = async (check, message) => {
  const end = Date.now() + 20000
  while (Date.now() < end) {
    const result = await check()
    if (result) return result
    await new Promise(done => setTimeout(done, 100))
  }
  throw Error(message)
}
const definition = {
  name: "Desktop QA · Request tracing",
  nodes: [
    { id: "explore", title: "Inspect request chain", agent: "explore", prompt: "Read-only QA request chain" },
    { id: "accept", title: "User acceptance", kind: "gate", prompt: "Review QA evidence", dependsOn: ["explore"] },
  ],
}
let requests = 0, started = false
async function respond(req, res) {
  if (req.method !== "POST" || req.url !== "/v1/responses") return res.writeHead(404).end()
  assert.ok(++requests <= 20, "Unexpected request loop")
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = JSON.parse(Buffer.concat(chunks).toString())
  const id = `qa_${requests}`
  res.writeHead(200, { "content-type": "text/event-stream" })
  const send = (type, data) => res.write(`data: ${JSON.stringify({ type, ...data })}\n\n`)
  send("response.created", { response: { id, created_at: Math.floor(Date.now() / 1000), model: "gpt-5.5" } })
  if (!started && body.tools?.length && JSON.stringify(body.input).includes("QA_START")) {
    started = true
    const call = flowCommand({ action: "create", definition })
    const args = JSON.stringify(call.args)
    const item = { type: "function_call", id, call_id: id, name: call.name, arguments: "" }
    send("response.output_item.added", { output_index: 0, item })
    send("response.function_call_arguments.delta", { item_id: id, output_index: 0, delta: args })
    send("response.output_item.done", { output_index: 0, item: { ...item, arguments: args, status: "completed" } })
  } else {
    const item = { id, type: "message" }
    send("response.output_item.added", { output_index: 0, item })
    send("response.output_text.delta", { item_id: id, output_index: 0, delta: "QA child result" })
    send("response.output_item.done", { output_index: 0, item })
  }
  send("response.completed", { response: { usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } })
  res.end("data: [DONE]\n\n")
}

const model = "openai/gpt-5.5"
const env = {
  HOME: home, USERPROFILE: home, TMPDIR: sandbox, PATH: process.env.PATH, OPENCODE_TEST_HOME: home,
  XDG_CONFIG_HOME: config, XDG_DATA_HOME: data, XDG_CACHE_HOME: join(sandbox, "cache"), XDG_STATE_HOME: join(sandbox, "state"),
  RUNE_DIRS_ROOT: join(sandbox, "rune"), IOLAUS_HOME: join(home, ".iolaus"),
  OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1",
}
const mock = createServer((req, res) => respond(req, res).catch(() => res.writeHead(500).end()))
mkdirSync(project, { recursive: true })
const version = execFileSync(binary, ["--version"], { env, cwd: project, encoding: "utf8" }).trim()
console.log(`Isolated Desktop QA: ${sandbox}`)
mock.listen(0, "127.0.0.1")
await once(mock, "listening")
let server, exited, failure
const receipt = { version, checks: [], passed: false }
try {
  save(join(env.IOLAUS_HOME, "iolaus.json"), { mcps: [], gh: false, astGrep: false, verify: false, models: { agents: { sisyphus: model, explore: model } } })
  save(join(config, "opencode/opencode.json"), {
    plugins: [source], model, default_agent: "build",
    permissions: [{ action: "*", resource: "*", effect: "allow" }],
    provider: { openai: { options: { apiKey: "mock", baseURL: `http://127.0.0.1:${mock.address().port}/v1` },
      models: { "gpt-5.5": { tool_call: true, limit: { context: 200000, output: 8192 } } } } },
  })
  server = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", "0"], { env, cwd: project, stdio: ["ignore", "pipe", "pipe"] })
  exited = once(server, "exit")
  let log = ""
  for (const s of [server.stdout, server.stderr]) s.on("data", chunk => { log += chunk })
  const password = await until(() => log.match(/server password (\S+)/)?.[1], "No test service")
  const url = log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
  assert.ok(url)
  const api = async (path, body) => {
    const response = await fetch(url + path, { method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(10000),
      headers: { authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined })
    const value = await response.text()
    if (!response.ok) throw Error(`${response.status}: ${value.slice(0, 240)}`)
    return value && JSON.parse(value)
  }
  const sessionID = (await api("/api/session", { title: "Iolaus QA owner", agent: "build", model: { providerID: "openai", id: "gpt-5.5" }, location: { directory: project } })).data.id
  const location = `location[directory]=${encodeURIComponent(project)}`
  const info = await until(async () => (await api(`/api/plugin?${location}`)).data.find(p => p.id === "iolaus" && p.state.status === "active"), "Plugin inactive")
  for (const part of ["server", "tui", "gui"]) assert.ok(info.features[part], `Missing ${part}`)
  const gui = (await api(`/api/plugin/gui?id=iolaus&${location}`)).data
  assert.ok(gui.directory.startsWith(source + "/") && gui.manifest)
  receipt.checks.push("server, TUI and GUI discovered")
  receipt.manifest = gui.revision
  receipt.server = createHash("sha256").update(readFileSync(join(gui.directory, "../index.js"))).digest("hex")
  const bundlePath = `/api/plugin/gui?id=iolaus&include=files&${location}`
  const bundle = (await api(bundlePath)).data
  assert.equal(bundle.filesError, undefined)
  assert.ok(bundle.revision && bundle.files?.length, "Expected inline GUI files from OpenCode 2.6.6+")
  const local = readdirSync(gui.directory, { recursive: true, withFileTypes: true })
    .filter(f => f.isFile()).map(f => join(f.parentPath, f.name).slice(gui.directory.length + 1)).sort()
  assert.deepEqual(bundle.files.map(f => f.path).sort(), local)
  for (const file of bundle.files) {
    assert.ok(readFileSync(join(gui.directory, file.path)).equals(Buffer.from(file.content)), `Remote GUI differs: ${file.path}`)
    save(join(plugins, "iolaus", file.path), file.content)
  }
  const cached = (await api(`${bundlePath}&revision=${encodeURIComponent(bundle.revision)}`)).data
  assert.equal(cached.revision, bundle.revision)
  assert.equal(cached.filesError, undefined)
  assert.equal(cached.files, undefined)
  receipt.bundle = { revision: bundle.revision, files: local.length, bytes: bundle.files.reduce((n, file) => n + Buffer.byteLength(file.content), 0) }
  receipt.checks.push("remote GUI files match the package byte-for-byte; same revision omits files")
  const rpc = async (method, input) => (await api(`/api/rpc/iolaus-dag/${method}?${location}`, { input })).output
  await api(`/api/session/${sessionID}/prompt`, { text: "QA_START", delivery: "queue" })
  const run = await until(async () => (await rpc("list", { sessionID })).runs.find(r => r.status === "paused"), "No pending gate")
  const target = { sessionID, runID: run.runID }
  const detail = await until(async () => {
    const [r] = (await rpc("detail", target)).runs
    return r?.nodes[1]?.nativeGatePending && r
  }, "No live native gate")
  assert.ok(detail.nodes[0].timeline?.some(e => e.type === "node.completed"))
  assert.deepEqual((await rpc("detail", { ...target, sessionID: detail.nodes[0].sessionID })).runs, [])
  receipt.checks.push("native form, scoped detail and event timeline")

  // Render the downloaded files, not a local copy. --plugin-dir does not test the client's trust UI.
  save(join(plugins, "driver/plugin.toml"), 'id="qa-driver"\nname="QA driver"\nversion="1.0.0"\ncontract="1.22"\nentry="init.ts"\n')
  save(join(plugins, "driver/init.ts"), `import plugin from "@opencode/plugin"
    export default plugin.defineWindow(ctx => {
      setTimeout(() => ctx.GetService("Layout").OpenPanel("iolaus:main", { sessionId: ${JSON.stringify(sessionID)} }), 1100)
    })`)
  const tree = join(sandbox, "desktop.json")
  const input = join(sandbox, "input.json")
  save(input, { events: [
    { type: "tap", t: 2.3, key: `panel:${run.runID}:node:explore` },
    { type: "key", t: 3, name: "t" },
  ] })
  const app = spawn(desktop, ["--live", "--realtime", "--server", url, "--directory", project, "--session", sessionID,
    "--plugin-index", "--plugin-dir", plugins, "--plugins-eager", "--snap", join(sandbox, "desktop.png"), "--tree", tree, "--script", input,
    "--at", "4", "--size", "1400x860", "--scale", "1", "--theme", "dark"], {
    env: { ...env, OPENCODE_SERVER_PASSWORD: password }, cwd: project, stdio: ["ignore", "pipe", "pipe"], timeout: 25000,
  })
  let output = ""
  for (const stream of [app.stdout, app.stderr]) stream.on("data", chunk => { output += chunk })
  const [code] = await once(app, "close")
  assert.equal(code, 0)
  assert.match(output, /plugin index: plugin: iolaus .*Dev, On/)
  assert.doesNotMatch(output, /plugin index: error: iolaus/)
  // Native Markdown wraps mixed-direction spans in Unicode bidi isolates.
  const texts = JSON.parse(readFileSync(tree, "utf8")).elements.map(e => e.text ?? "").join("\n").replace(/[\u2066-\u2069]/g, "")
  assert.ok(texts.includes(definition.name), "The Desktop panel did not render the RPC run name")
  assert.ok(texts.includes(definition.nodes[0].prompt), "Selecting a node and pressing T did not show the original task")
  receipt.checks.push("Desktop rendered the real Flow via RPC and switched to the selected node's task via T")

  const decide = (action, attempt = run.nodes[1].attempt) => rpc("action", { ...target, nodeID: "accept", generation: run.generation, attempt, action })
  await assert.rejects(decide("approve", run.nodes[1].attempt + 1), /stale_attempt/)
  const race = await Promise.allSettled([decide("approve"), decide("reject")])
  assert.equal(race.filter(v => v.status === "fulfilled").length, 1)
  receipt.checks.push("stale approval rejected, exactly one concurrent decision committed")
  if (process.argv.includes("--web")) {
    const { checkWeb } = await import("./qa-gui-web.mjs")
    await checkWeb({ url, password, sandbox, definition })
    receipt.checks.push("Web package trust, remote file discovery, Flow panel and node task via T")
  }
  receipt.passed = true
} catch (error) {
  failure = error
} finally {
  if (server && server.exitCode === null) server.kill("SIGTERM")
  const deadline = setTimeout(() => { if (server?.exitCode === null) server.kill("SIGKILL") }, 3500)
  await exited
  clearTimeout(deadline)
  mock.closeAllConnections()
  mock.close()
  save(join(sandbox, "receipt.json"), receipt)
  console.log(receipt)
}
if (failure) throw failure
