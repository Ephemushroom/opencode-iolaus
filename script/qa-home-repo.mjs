import assert from "node:assert/strict"
import { flowCommand } from "./qa-flow-command.mjs"
import { spawn, spawnSync, execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import http from "node:http"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { cellStyle, contrast } from "./qa-tui-controls.mjs"
import { assertC2, assertH2 } from "./qa-tui-header.mjs"

const root = fileURLToPath(new URL("../", import.meta.url))
const evidence = resolve(process.argv[2] ?? join(root, `.iolaus/evidence/${new Date().toISOString().replace(/[:.]/g, "-")}-home-repo`))
assert.ok(evidence.startsWith(join(root, ".iolaus/evidence/")) || evidence.startsWith(join(realpathSync(tmpdir()), "opencode", "qa-m3-")))
assert.ok(!existsSync(evidence), "Use a new evidence directory; previous receipts are immutable")
mkdirSync(evidence, { recursive: true })
const sandbox = realpathSync(mkdtempSync(join(evidence, "sandbox-")))
const project = join(sandbox, "project"), repoA = join(sandbox, "repo-a"), repoB = join(sandbox, "repo-b"), outside = join(sandbox, "outside")
const linked = join(sandbox, "linked-a")
const home = join(sandbox, "home"), config = join(sandbox, "config"), iolaus = join(home, ".iolaus")
const binary = process.env.QA_OPENCODE_BIN ?? "/opt/homebrew/bin/opencode"
const trace = join(evidence, "trace.ndjson"), localReceipt = join(sandbox, "local-cwd.txt")
const results = [], requests = [], mockErrors = [], processes = []
const longReferences = process.env.IOLAUS_QA_LONG_REFERENCES === "1"
const flowReferences = longReferences ? { a: "opencode-iolaus-upstream", b: "oh-my-openagent-fork" } : { a: "repo-a", b: "repo-b" }
const cardReferences = longReferences ? { a: "@op", b: "@oh" } : { a: "@repo-a", b: "@repo-b" }
const themeMode = process.env.IOLAUS_QA_THEME ?? "dark"
assert.ok(themeMode === "light" || themeMode === "dark")
const tuiProcesses = new Set()
let tuiEnv
const socket = `.qa-${process.pid}.sock`
const tmux = (...args) => execFileSync("tmux", ["-S", socket, ...args], { cwd: root, env: tuiEnv, encoding: "utf8" })
const processTable = () => execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number))
function trackTui() {
  for (const pid of tuiProcesses) for (const [child, parent] of processTable()) if (parent === pid) tuiProcesses.add(child)
}
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
function hostState() {
  const db = join(homedir(), ".local/share/opencode/opencode.db")
  const sql = (query) => execFileSync("sqlite3", ["-readonly", db, query], { encoding: "utf8" }).trim()
  const tables = existsSync(db) ? sql("SELECT name FROM sqlite_master WHERE type='table'").split("\n") : []
  const files = [".iolaus/iolaus.json", ".config/opencode/opencode.json", ".config/opencode/opencode.jsonc"]
  return {
    files: Object.fromEntries(files.map((name) => { const path = join(homedir(), name); return [name, existsSync(path) ? createHash("sha256").update(readFileSync(path)).digest("hex") : "absent"] })),
    sandboxSessions: Object.fromEntries(["session", "session_v2"].map((table) => [table, tables.includes(table) ? sql(`SELECT count(*) FROM ${table} WHERE directory LIKE '${sandbox.replaceAll("'", "''")}%'`) : "absent"])),
  }
}
const before = hostState()
const delay = (ms) => new Promise((done) => setTimeout(done, ms))
async function until(read, label, ms = 60000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) { const value = await read(); if (value) return value; await delay(100) }
  throw new Error(`Timed out: ${label}`)
}
const traces = () => existsSync(trace) ? readFileSync(trace, "utf8").split("\n").filter(Boolean).map(JSON.parse) : []
const outputOf = (body) => (body.input ?? []).filter((item) => ["function_call_output", "custom_tool_call_output"].includes(item.type)).map((item) => typeof item.output === "string" ? item.output : JSON.stringify(item.output))
const node = (id, extra = {}) => ({ id, agent: "quick", prompt: `QA_NODE:${id}`, ...extra })
const cases = {
  template: { action: "create", template: { template: "ultrawork", task: "QA_TEMPLATE", reference: "repo-a", gate: false, iterations: 1 } },
  flow: { action: "create", definition: { name: "Home Repo parallel", maxParallel: 2, nodes: [
    node("a", { reference: flowReferences.a, worktree: true }), node("b", { reference: flowReferences.b, worktree: true }),
    node("join", { dependsOn: ["a", "b"], inputs: [{ node: "*" }] }),
  ] } },
  unknown: { action: "create", definition: { name: "Unknown alias", nodes: [node("bad", { reference: "unknown" })] } },
  outside: { action: "create", definition: { name: "Unregistered directory", nodes: [node("bad", { directory: outside })] } },
}
const parallel = new Set()
function reply(body) {
  const tools = (body.tools ?? []).map((tool) => tool.name)
  if (!tools.length) return { text: "VERDICT: PASS" }
  const first = JSON.stringify((body.input ?? []).find((item) => item.type === "message" && item.role === "user") ?? "")
  const outputs = outputOf(body)
  if (first.includes("QA_AST")) return outputs.length ? { text: "AST_DONE" } : { call: { name: "execute", args: { code: `
    const item = search({ namespace: "ast_grep" }).items.find(i => i.path === "tools.ast_grep.search")
    if (!item?.signature.includes("reference")) throw new Error("missing reference search")
    return await tools.ast_grep.search({ reference: "repo-a", pattern: "export const $NAME: $TYPE = $VALUE", language: "typescript", paths: ["a.ts"] })` } } }
  if (first.includes("QA_TEMPLATE")) return outputs.length ? { text: `TEMPLATE_DONE ${outputs.join(" ")}` } : { call: { name: "shell", args: { command: "pwd" } } }
  if (first.includes("QA_NESTED")) return outputs.length ? { text: "NESTED_DONE" } : { call: { name: "patch", args: { patchText: '*** Begin Patch\n*** Update File: packages/sub/a.ts\n@@\n-export const nested: number = 1\n+export const nested: number = "bad"\n*** End Patch' } } }
  const qaCase = first.match(/QA_CASE:(\w+)/)?.[1]
  if (qaCase) return outputs.length ? { text: `QA_OWNER_${qaCase}` } : { call: flowCommand(cases[qaCase]) }
  const child = first.match(/QA_NODE:(\w+)/)?.[1]
  if (child === "join") {
    const context = `${body.instructions ?? ""}${JSON.stringify(body.input ?? [])}`
    assert.ok(context.includes("A_DONE") && context.includes("B_DONE") && context.includes("provenance"), "join did not receive both upstream results")
    return { text: "JOIN_DONE" }
  }
  if (child === "a" || child === "b") {
    if (!outputs.length) parallel.add(child)
    return outputs.length ? { text: `${child.toUpperCase()}_DONE ${outputs.join(" ")}` } : { parallel: true, call: { name: "shell", args: { command: "pwd" } } }
  }
  if (first.includes("QA_EDIT")) {
    const checkout = first.includes("QA_EDIT_LINKED") ? linked : repoA
    return outputs.length ? { text: "EDIT_DONE" } : { call: { name: "patch", args: { patchText: `*** Begin Patch\n*** Update File: ${join(checkout, "a.ts")}\n@@\n-export const value: number = 1\n+export const value: number = "bad"\n*** End Patch` } } }
  }
  if (first.includes("QA_GLOSSARY")) return outputs.length ? { text: "GLOSSARY_DONE" } : { call: { name: "patch", args: { patchText: "*** Begin Patch\n*** Add File: GLOSSARY.md\n+# QA Glossary\n*** End Patch" } } }
  if (first.includes("QA_SOURCE")) return outputs.length ? { text: "SOURCE_DENIED" } : { call: { name: "patch", args: { patchText: "*** Begin Patch\n*** Add File: src/blocked.ts\n+export const blocked = true\n*** End Patch" } } }
  return { text: "ATTACH_DONE" }
}
function stream(response, id, result) {
  const send = (event) => response.write(`data: ${JSON.stringify(event)}\n\n`)
  response.writeHead(200, { "content-type": "text/event-stream" })
  send({ type: "response.created", response: { id, created_at: Math.floor(Date.now() / 1000), model: "gpt-5.5" } })
  const item = result.call ? { type: "function_call", id, call_id: id, name: result.call.name, arguments: "" } : { type: "message", id }
  send({ type: "response.output_item.added", output_index: 0, item })
  if (result.call) {
    const args = JSON.stringify(result.call.args)
    send({ type: "response.function_call_arguments.delta", item_id: id, output_index: 0, delta: args })
    send({ type: "response.output_item.done", output_index: 0, item: { ...item, arguments: args, status: "completed" } })
  } else {
    send({ type: "response.output_text.delta", item_id: id, output_index: 0, delta: result.text })
    send({ type: "response.output_item.done", output_index: 0, item })
  }
  send({ type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } })
  response.end("data: [DONE]\n\n")
}
const mock = http.createServer(async (request, response) => {
  try {
    if (request.method !== "POST") return response.writeHead(405).end()
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    if (request.url === "/mcp") {
      if (body.id === undefined) return response.writeHead(202).end()
      const result = body.method === "initialize" ? { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "qa", version: "1" } }
        : body.method === "tools/list" ? { tools: [] } : {}
      return response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }))
    }
    if (request.url !== "/v1/responses") return response.writeHead(404).end()
    const result = reply(body), id = `qa_${requests.length}`
    const first = JSON.stringify((body.input ?? []).find((item) => item.type === "message" && item.role === "user") ?? "")
    requests.push({ marker: first.match(/QA_(?:CASE|NODE):\w+|QA_EDIT|QA_GLOSSARY|QA_SOURCE|QA_AST|QA_TEMPLATE|QA_NESTED/)?.[0] ?? "attachment-or-title", call: result.call?.name ?? null, outputs: outputOf(body).map((output) => output.slice(0, 2500)), text: result.text?.slice(0, 500) })
    assert.ok(requests.length < 100, "Unexpected model loop")
    if (result.parallel) await until(() => parallel.size === 2, "both referenced children in flight", 15000)
    stream(response, id, result)
  } catch (error) { mockErrors.push(String(error)); response.writeHead(500).end(String(error)) }
})
let server, closed, log = "", failure
try {
  mock.listen(0, "127.0.0.1")
  await once(mock, "listening")
  const port = mock.address().port
  for (const path of [home, project, repoA, repoB, outside, join(config, "opencode"), iolaus, join(repoA, "node_modules/.bin"), join(project, "src")]) mkdirSync(path, { recursive: true })
  const remote = { type: "remote", url: `http://127.0.0.1:${port}/mcp`, oauth: false, protocol: "legacy" }
  writeFileSync(join(repoA, "server.mjs"), `import { createInterface } from 'node:readline'; import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(localReceipt)}, process.cwd()+'\\n'); createInterface({input:process.stdin}).on('line', (line) => { const message = JSON.parse(line); if (message.id === undefined) return; const result = message.method === 'initialize' ? {protocolVersion:'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'local-qa',version:'1'}} : message.method === 'tools/list' ? {tools:[]} : {}; console.log(JSON.stringify({jsonrpc:'2.0',id:message.id,result})); });`)
  writeFileSync(join(repoA, "opencode.json"), JSON.stringify({ mcp: { servers: { ref_alpha: remote, ref_local: { type: "local", command: [process.execPath, join(repoA, "server.mjs")], protocol: "legacy" } } } }))
  writeFileSync(join(outside, "opencode.json"), JSON.stringify({ mcp: { servers: { forbidden: remote } } }))
  writeFileSync(join(repoA, "a.ts"), "export const value: number = 1\n")
  writeFileSync(join(repoA, "tsconfig.json"), '{"compilerOptions":{"types":[]},"include":["a.ts"]}')
  symlinkSync(join(root, "node_modules/.bin/tsc"), join(repoA, "node_modules/.bin/tsc"))
  mkdirSync(join(project, "packages/sub"), { recursive: true })
  mkdirSync(join(project, "node_modules/.bin"), { recursive: true })
  symlinkSync(join(root, "node_modules/.bin/tsc"), join(project, "node_modules/.bin/tsc"))
  writeFileSync(join(project, "packages/sub/tsconfig.json"), '{"compilerOptions":{"types":[]},"include":["a.ts"]}')
  writeFileSync(join(project, "packages/sub/a.ts"), "export const nested: number = 1\n")
  writeFileSync(join(project, "opencode.json"), JSON.stringify({ references: { "repo-a": { path: repoA }, "repo-b": { path: repoB }, [flowReferences.a]: { path: repoA }, [flowReferences.b]: { path: repoB } } }))
  for (const directory of [project, repoA, repoB]) {
    git(directory, "init", "-q", "-b", "main")
    writeFileSync(join(directory, ".gitignore"), "node_modules/\n.iolaus/\n")
    writeFileSync(join(directory, "README.md"), "QA fixture\n")
    git(directory, "add", ".")
    git(directory, "-c", "user.name=QA", "-c", "user.email=qa@example.test", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture")
  }
  writeFileSync(join(iolaus, "iolaus.json"), JSON.stringify({ mcps: [], gh: false, astGrep: true, models: { agents: { sisyphus: "openai/gpt-5.5", prometheus: "openai/gpt-5.5", momus: "openai/gpt-5.5" }, categories: { quick: "openai/gpt-5.5" } } }))
  writeFileSync(join(config, "opencode/opencode.json"), JSON.stringify({
    plugins: [{ package: join(root, "dist") }], model: "openai/gpt-5.5", default_agent: "build",
    permissions: [{ action: "*", resource: "*", effect: "allow" }, { action: "external_directory", resource: "*", effect: "deny" }],
    provider: { openai: { options: { apiKey: "mock", baseURL: `http://127.0.0.1:${port}/v1` }, models: { "gpt-5.5": { tool_call: true, limit: { context: 200000, output: 8192 } } } } },
  }))
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: sandbox, IOLAUS_HOME: iolaus, IOLAUS_TRACE: trace,
    XDG_CONFIG_HOME: config, XDG_DATA_HOME: join(sandbox, "data"), XDG_CACHE_HOME: join(sandbox, "cache"), XDG_STATE_HOME: join(sandbox, "state"), OPENCODE_TEST_HOME: home, OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1" }
  server = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", "0"], { cwd: project, env, detached: true, stdio: ["ignore", "pipe", "pipe"] })
  closed = once(server, "close")
  processes.push({ pid: server.pid })
  server.stdout.on("data", (data) => { log += data })
  server.stderr.on("data", (data) => { log += data })
  const address = await until(() => log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0], "server address")
  const password = await until(() => log.match(/server password (\S+)/)?.[1], "server password")
  const api = async (method, path, body) => {
    const response = await fetch(`${address}${path}`, { method, signal: AbortSignal.timeout(60000), headers: { "content-type": "application/json", authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` }, ...(body ? { body: JSON.stringify(body) } : {}) })
    const text = await response.text()
    assert.ok(response.ok, `${method} ${path}: ${response.status} ${text.slice(0, 500)}`)
    return text ? JSON.parse(text) : undefined
  }
   const create = async (agent = "build", permissions) => (await api("POST", "/api/session", { agent, location: { directory: project }, ...(permissions ? { permissions } : {}) })).data.id
  const prompt = (id, text, path) => api("POST", `/api/session/${id}/prompt`, { text, delivery: "queue", ...(path ? { files: [{ uri: pathToFileURL(path).href }] } : {}) })
  const wait = (id) => api("POST", `/api/experimental/session/${id}/wait`)
  const rpc = (owner) => api("POST", `/api/rpc/iolaus-dag/snapshot?location[directory]=${encodeURIComponent(project)}`, { input: { sessionID: owner } })
  const attachment = await create()
  await prompt(attachment, "Attach outside", outside)
  await wait(attachment)
  assert.equal(traces().filter((item) => item.event === "iolaus.reference_mcp.activated").length, 0)
  results.push({ name: "unregistered attachment does not activate MCP", verdict: "PASS" })
  await prompt(attachment, "Attach repo-a", repoA)
  await wait(attachment)
  const activation = traces().filter((item) => item.event === "iolaus.reference_mcp.activated")
  assert.equal(activation.length, 1)
  assert.deepEqual(activation[0].registered, ["ref_alpha"])
  assert.ok(traces().some((item) => item.event === "iolaus.reference_mcp.skipped" && item.name === "ref_local" && item.reason === "local_disallowed"))
  assert.equal(existsSync(localReceipt), false)
  await prompt(attachment, "Attach again", repoA)
  await wait(attachment)
  assert.equal(traces().filter((item) => item.event === "iolaus.reference_mcp.activated").length, 1)
  results.push({ name: "default remote-only activates ref_alpha once and skips local stdio", verdict: "PASS" })
  writeFileSync(join(repoA, "opencode.json"), JSON.stringify({ mcp: { servers: { ref_alpha: { ...remote, headers: { "x-qa": "updated" } }, ref_beta: remote } } }))
  await prompt(attachment, "Attach updated repo-a", repoA)
  await wait(attachment)
  assert.ok(traces().some((item) => item.event === "iolaus.reference_mcp.updated" && item.names.includes("ref_alpha")))
  assert.ok(traces().some((item) => item.event === "iolaus.reference_mcp.activated" && item.registered.includes("ref_beta")))
  results.push({ name: "in-session reference config edits update and add MCP servers", verdict: "PASS" })
  const searcher = await create()
  await prompt(searcher, "QA_AST")
  await wait(searcher)
  assert.ok(requests.some((item) => item.marker === "QA_AST" && item.outputs.some((output) => output.includes('"ok":true') && output.includes("a.ts"))), "Reference search failed under external_directory deny")
  results.push({ name: "ast_grep reference search with external_directory denied globally", verdict: "PASS" })
  const templateOwner = await create("sisyphus")
  await prompt(templateOwner, "QA_CASE:template")
  const templateRun = await until(async () => { const run = (await rpc(templateOwner)).output.runs[0]; return run && ["completed", "failed"].includes(run.status) ? run : undefined }, "reference template")
  assert.equal(templateRun.status, "completed", JSON.stringify(templateRun.nodes))
  const worker = templateRun.nodes.find((node) => node.id === "work")
  assert.equal((await api("GET", `/api/session/${worker.sessionID}`)).data.location.directory, repoA)
  assert.ok(worker.result.includes(repoA))
  results.push({ name: "ultrawork template reference routes execution to repo-a", verdict: "PASS" })
  const nested = await create()
  await prompt(nested, "QA_NESTED")
  await wait(nested)
  assert.ok(requests.some((item) => item.marker === "QA_NESTED" && item.outputs.some((output) => output.includes("tsc (packages/sub)") && output.includes("packages/sub/a.ts:1") && output.includes("TS2322"))))
  results.push({ name: "nested checker uses hoisted tsc and reports package-relative diagnostics", verdict: "PASS" })
  for (const [name, expected] of [["unknown", "Unknown reference"], ["outside", "not a worktree"]]) {
    const owner = await create("sisyphus")
    await prompt(owner, `QA_CASE:${name}`)
    await wait(owner)
    assert.ok(requests.some((item) => item.marker === `QA_CASE:${name}` && item.outputs.some((output) => output.includes(expected))), `Missing validation error for ${name}`)
    assert.equal((await rpc(owner)).output.runs.length, 0)
    results.push({ name: `reject ${name} target`, verdict: "PASS" })
  }
  const owner = await create("sisyphus")
  await prompt(owner, "QA_CASE:flow")
  const run = await until(async () => { const run = (await rpc(owner)).output.runs[0]; return run && ["completed", "failed"].includes(run.status) ? run : undefined }, "cross-repository flow")
  assert.equal(run.status, "completed", JSON.stringify(run.nodes))
  const locations = {}
  for (const [id, repository] of [["a", repoA], ["b", repoB]]) {
    const child = run.nodes.find((node) => node.id === id)
    const session = (await api("GET", `/api/session/${child.sessionID}`)).data
    const expected = `${repository}-wt/iolaus-${run.runID.slice(0, 8)}-${id}`
    assert.equal(session.location.directory, expected)
    assert.equal(child.reference, flowReferences[id])
    assert.equal(child.directory, expected)
    assert.equal(child.worktree, true)
    assert.equal(child.branch, `iolaus/${run.runID.slice(0, 8)}-${id}`)
    const common = (path) => realpathSync(resolve(path, git(path, "rev-parse", "--git-common-dir")))
    assert.equal(common(expected), common(repository))
    assert.notEqual(common(expected), common(project))
    assert.match(child.result, new RegExp(`${id.toUpperCase()}_DONE`))
    assert.ok(child.result.includes(expected), "pwd output did not match child worktree")
    locations[id] = expected.replace(sandbox, "<sandbox>")
  }
  assert.match(run.nodes.find((node) => node.id === "join").result, /JOIN_DONE/)
  assert.equal(parallel.size, 2)
  results.push({ name: "parallel reference worktrees and downstream fan-in", verdict: "PASS", runID: run.runID, locations })
  const sharedLocation = { reference: flowReferences.a, directory: run.nodes.find((node) => node.id === "a").directory }
  cases.shared = { action: "create", definition: {
    name: "Shared worktree header", ...sharedLocation,
    nodes: [node("shared1", sharedLocation), node("shared2", sharedLocation), node("shared3", sharedLocation),
      { id: "review", kind: "judge", agent: "quick", prompt: "QA_SHARED_REVIEW", dependsOn: ["shared1", "shared2", "shared3"], review: true },
      { id: "accept", kind: "gate", prompt: "Approve shared worktree?", dependsOn: ["review"] }],
  } }
  const sharedOwner = await create("sisyphus")
  await prompt(sharedOwner, "QA_CASE:shared")
  const sharedRun = await until(async () => { const current = (await rpc(sharedOwner)).output.runs[0]; return current?.status === "paused" ? current : undefined }, "shared-worktree flow")
  for (const child of sharedRun.nodes.filter((node) => node.kind === "agent")) {
    assert.equal(child.worktree, true)
    assert.equal(child.reference, flowReferences.a)
    assert.equal(child.branch, run.nodes.find((node) => node.id === "a").branch)
  }
  const editor = await create("build", [{ action: "external_directory", resource: `${repoA}/*`, effect: "allow" }])
  await prompt(editor, "QA_EDIT")
  await wait(editor)
  assert.match(readFileSync(join(repoA, "a.ts"), "utf8"), /"bad"/)
  assert.ok(requests.some((item) => item.marker === "QA_EDIT" && item.outputs.some((output) => output.includes("TS2322") && output.includes(repoA))))
  results.push({ name: "external edit returns reference repository checker diagnostics", verdict: "PASS" })
  git(repoA, "worktree", "add", "--detach", linked, "HEAD")
  mkdirSync(join(linked, "node_modules/.bin"), { recursive: true })
  symlinkSync(join(root, "node_modules/.bin/tsc"), join(linked, "node_modules/.bin/tsc"))
  const mainFile = join(repoA, "a.ts"), mainBefore = readFileSync(mainFile)
  const linkedEditor = await create("build", [{ action: "external_directory", resource: `${linked}/*`, effect: "allow" }])
  await prompt(linkedEditor, "QA_EDIT_LINKED")
  await wait(linkedEditor)
  assert.deepEqual(readFileSync(mainFile), mainBefore)
  assert.equal(readFileSync(join(linked, "a.ts"), "utf8"), 'export const value: number = "bad"\n')
  assert.ok(requests.some(item => item.outputs.some(output => output.includes("TS2322") && output.includes(join(linked, "a.ts")))))
  assert.ok(traces().some(t => t.event === "iolaus.verify.ran" && t.directory === linked && t.checkers.some(c => c.name === "tsc" && c.diagnostics === 1)))
  results.push({ name: "native patch checks the linked checkout, preserving the dirty reference root", verdict: "PASS" })
  const planner = await create("prometheus")
  await prompt(planner, "QA_GLOSSARY")
  await wait(planner)
  assert.match(readFileSync(join(project, "GLOSSARY.md"), "utf8"), /QA Glossary/)
  const blocked = await create("prometheus")
  await prompt(blocked, "QA_SOURCE")
  await wait(blocked)
  assert.equal(existsSync(join(project, "src/blocked.ts")), false)
  assert.ok(requests.some((item) => item.marker === "QA_SOURCE" && item.outputs.some((output) => /read-only|denied|not allowed|Blocked/i.test(output))), "Missing source-write refusal")
  results.push({ name: "Prometheus can write glossary but cannot write source", verdict: "PASS" })
  const localPackage = join(sandbox, "tui-package")
  mkdirSync(localPackage)
  symlinkSync(join(root, "dist"), join(localPackage, "dist"))
  writeFileSync(join(localPackage, "package.json"), JSON.stringify({ name: "opencode-iolaus", type: "module", exports: { ".": "./dist/index.js", "./tui": "./dist/tui.js" } }))
  writeFileSync(join(config, "opencode/cli.json"), JSON.stringify({ plugins: [localPackage], theme: { name: "opencode", mode: themeMode } }))
  tuiEnv = { ...env, TERM: "xterm-256color", LANG: "en_US.UTF-8" }
  tmux("new-session", "-d", "-s", "home-repo", "-x", "180", "-y", "45", "-c", project, `${JSON.stringify(binary)} --standalone --session ${owner}`)
  tuiProcesses.add(Number(tmux("display-message", "-p", "-t", "home-repo:0.0", "#{pane_pid}").trim()))
  let tuiTarget = "home-repo:0.0"
  const pane = () => tmux("capture-pane", "-p", "-t", tuiTarget)
  const ansiPane = () => tmux("capture-pane", "-p", "-e", "-t", tuiTarget)
  const keys = (...values) => tmux("send-keys", "-t", tuiTarget, ...values)
  await until(() => traces().some((item) => item.event === "iolaus.tui.loaded") && pane().includes("Home Repo parallel"), "TUI flow sidebar")
  trackTui()
  keys("C-x")
  await delay(150)
  keys("d")
   await until(() => /All \d+ +Flows \d+ +Calls \d+/.test(pane()), "TUI flow list")
  keys("Enter")
  await until(() => pane().includes(cardReferences.a) && pane().includes(cardReferences.b), "reference labels on node cards")
  writeFileSync(join(evidence, "tui-cards.txt"), pane())
  const branch = `⎇ iolaus/${run.runID.slice(0, 8)}-a`
  const assertCardCapsules = (screen) => {
    for (const reference of Object.values(cardReferences)) {
      const line = screen.split("\n").find((line) => line.includes(reference))
      assert.ok(line, `missing reference ${reference}`)
      const contents = line.split(/[│┃]/).find((part) => part.includes(reference))
      assert.ok(contents.includes("⎇"), `reference and worktree must remain inside the same card: ${line}`)
    }
  }
  assertCardCapsules(pane())
  if (!longReferences) assert.ok(pane().includes(branch), "short reference leaves room for the full branch")
  assert.doesNotMatch(pane(), /wt ·|\uE0B6|\uE0B4/, "tmux uses flat capsules without legacy prefixes")
  const cardAnsi = ansiPane()
  writeFileSync(join(evidence, "tui-cards.ansi"), cardAnsi)
  const blue = cellStyle(cardAnsi, "⎇")
  assert.ok(contrast(blue.fg, blue.bg) >= 4.5)
  const [red, , blueChannel] = blue.fg.split(",").map(Number)
  assert.ok(blueChannel > red, "only the branch glyph is slate blue")
  const chroma = (color) => { const channels = color.split(",").map(Number); return Math.max(...channels) - Math.min(...channels) }
  const branchText = cellStyle(cardAnsi, "⎇", 2)
  assert.ok(chroma(blue.bg) <= 12, "worktree fill is neutral")
  assert.ok(chroma(branchText.fg) <= 16, "branch text is muted gray")
  assert.equal(branchText.bg, blue.bg)
  assert.ok(contrast(branchText.fg, branchText.bg) >= 4.5)
  assert.notEqual(blue.bg, cellStyle(cardAnsi, cardReferences.a).bg, "reference has its own tint")
  assert.match(pane(), /◎ quick/, "reference cards show a crisp model glyph and agent")
  keys("Enter")
  await until(() => pane().includes("Node details") && pane().includes(`@${flowReferences.a}:`), "reference detail metadata")
  assertCardCapsules(pane())
  const detailText = (screen) => {
    const lines = screen.split("\n"), column = lines.find((line) => line.includes("Node details")).indexOf("╭─ Node details")
    return lines.map((line) => line.slice(column)).join("").replace(/[│┃\s]/g, "")
  }
  assert.ok(detailText(pane()).includes(`repo-a-wt/iolaus-${run.runID.slice(0, 8)}-a`), "details must show actual worktree, not repository base")
  assert.ok(!detailText(pane()).includes(`(wt·iolaus/${run.runID.slice(0, 8)}-a)`))
  assert.doesNotMatch(pane(), /Worktree|\(wt|\(main\)/, "wide details omit duplicate worktree metadata")
  assert.match(pane(), /→ {3}»/, "wide details keep open and collapse separated on the title row")
  assert.doesNotMatch(pane(), /↗ Open session/)
  writeFileSync(join(evidence, "tui-details.txt"), pane())
  assert.match(pane(), /Status +Done · quick · ◎ openai\/gpt-5\.5/)
  assert.match(pane(), new RegExp(`Dir +@${flowReferences.a}:`))
  assert.match(pane(), /✕/)
  assert.doesNotMatch(pane(), /Fallback|dir:|· · ·/)
  tmux("resize-window", "-t", "home-repo", "-x", "80", "-y", "30")
  await until(() => pane().includes("Graph") && pane().includes(`@${flowReferences.a}:`), "narrow reference details")
  await until(() => pane().includes(`Worktree`) && pane().includes(branch), "narrow neutral worktree capsule")
  assert.match(pane(), /Worktree +⎇ iolaus\//)
  assert.match(pane(), /→ {3}»/, "narrow details keep open and collapse separated on the title row")
  assert.doesNotMatch(pane(), /wt ·|\uE0B6|\uE0B4/)
  const narrowAnsi = ansiPane()
  writeFileSync(join(evidence, "tui-narrow.ansi"), narrowAnsi)
  const neutral = cellStyle(narrowAnsi, branch)
  const channels = neutral.bg.split(",").map(Number)
  assert.equal(Math.max(...channels) - Math.min(...channels), 0, "narrow detail capsule is neutral gray")
  assert.ok(contrast(neutral.fg, neutral.bg) >= 4.5)
  assert.ok(contrast(neutral.bg, cellStyle(narrowAnsi, "Worktree").bg) >= 1.10)
  writeFileSync(join(evidence, "tui-narrow.txt"), pane())
  keys("Escape")
  await until(() => !pane().includes("Node details") && pane().includes(cardReferences.a), "close narrow detail page")
  results.push({ name: "real TUI reference cards and wide/narrow node details", verdict: "PASS", themeMode, flowReferences, longReferences })
  tmux("new-window", "-t", "home-repo", "-n", "shared", "-c", project, `${JSON.stringify(binary)} --standalone --session ${sharedOwner}`)
  tuiTarget = "home-repo:1.0"
  tuiProcesses.add(Number(tmux("display-message", "-p", "-t", tuiTarget, "#{pane_pid}").trim()))
  tmux("resize-window", "-t", "home-repo:1", "-x", "180", "-y", "45")
  await until(() => pane().includes("Shared worktree header"), "shared flow sidebar")
  trackTui()
  keys("C-x")
  await delay(150)
  keys("b")
  const composerLine = (screen) => screen.split("\n").find(line => /◈ Flow .*Shared worktree header.*waiting \d.*⏸ 4\/5/.test(line))
  await until(() => composerLine(pane())?.includes(branch), "wide C2 shared worktree capsule")
  // The waiting clock can tick between two tmux captures; inspect the same frame.
  const composerWideAnsi = ansiPane(), composerWide = composerWideAnsi.replace(/\x1b\[[0-9;:]*m/g, "")
   assertC2(composerWide, composerWideAnsi, "Shared worktree header")
  assert.ok(composerLine(composerWide).includes(`@${flowReferences.a}`))
  writeFileSync(join(evidence, "tui-composer-shared-wide.txt"), composerWide)
  writeFileSync(join(evidence, "tui-composer-shared-wide.ansi"), composerWideAnsi)
  tmux("resize-window", "-t", "home-repo:1", "-x", "80", "-y", "30")
   await until(() => { const line = composerLine(pane()); return line && !line.includes("⎇") && /waiting \d/.test(line) }, "narrow C2 preserves count and clock without worktree capsules")
  const composerNarrowAnsi = ansiPane(), composerNarrow = composerNarrowAnsi.replace(/\x1b\[[0-9;:]*m/g, "")
  assertC2(composerNarrow, composerNarrowAnsi, "Shared worktree header")
  assert.doesNotMatch(composerLine(composerNarrow), /@|⎇/)
  writeFileSync(join(evidence, "tui-composer-shared-narrow.txt"), composerNarrow)
  tmux("resize-window", "-t", "home-repo:1", "-x", "180", "-y", "45")
   await until(() => composerLine(pane())?.includes(branch), "C2 capsule returns after resize")
  keys("C-x")
  await delay(150)
  keys("b")
   await until(() => !composerLine(pane()) && /▼ Iolaus/.test(pane()) && pane().includes("Shared worktree header"), "sidebar restores Capsule Card title and hides C2")
   assert.doesNotMatch(pane(), /Flow · Shared worktree header|╌|╎/)
   assert.match(pane(), /╭─+╮/)
   assert.match(pane(), /⎇/)
   assert.match(pane(), new RegExp(`@${flowReferences.a}`))
   writeFileSync(join(evidence, "tui-sidebar-shared.txt"), pane())
   writeFileSync(join(evidence, "tui-sidebar-shared.ansi"), ansiPane())
   results.push({ name: "C2 wide shared worktree, narrow clock priority and sidebar visibility", verdict: "PASS" })
  keys("C-x")
  await delay(150)
  keys("d")
  await until(() => /‹ All flows +✕[^\n]*\n[^\n]*─{20,}[^\n]*\n[^\n]*◈ Flow .*Shared worktree header/.test(pane()) && pane().includes("⎇"), "hoisted shared worktree header")
  const assertSharedHeader = (screen, visible, columns) => {
    const { metadataRow } = assertH2(screen, "Shared worktree header", { singleRow: columns === 180, review: "Review pass", alert: /Awaiting approval: accept/ })
    const rightEdge = screen.split("\n").find((line) => line.includes("‹ All flows")).indexOf("✕") + 2
    const lines = screen.split("\n").map((line) => line.slice(0, rightEdge))
    const status = lines.find((line) => line.includes("waiting approval"))
    assert.ok(status?.includes("4/5"), "status and progress remain intact")
    assert.equal(status.includes("⎇"), visible, "header capsule visibility follows remaining space")
    assert.equal(status.includes("@"), visible, "reference hides with the worktree capsule")
    assert.ok(screen.includes("✕"), "resize completed without clipping dialog controls")
    assert.equal((screen.match(/⎇/g) ?? []).length, visible ? 1 : 0, "shared cards have no duplicate branch capsules")
    // The header itself uses a │ separator between location and clock.
    const cardLines = lines.slice(metadataRow + 1).filter((line) => /[│┃]/.test(line))
    assert.ok(cardLines.every((line) => !line.includes("⎇") && !line.includes(cardReferences.a)), "shared cards omit both location capsules")
    assert.ok(screen.split("\n").every((line) => line.trimEnd().length <= columns), "no horizontal spills")
  }
  writeFileSync(join(evidence, "tui-shared-header.txt"), pane())
  writeFileSync(join(evidence, "tui-shared-header.ansi"), ansiPane())
  assertSharedHeader(pane(), true, 180)
  assert.ok(pane().split("\n").find((line) => line.includes("waiting approval")).includes(branch))
  tmux("resize-window", "-t", "home-repo:1", "-x", "80", "-y", "30")
  await until(() => pane().split("\n").some(line => line.includes("‹ All flows") && line.indexOf("✕") === 76) && pane().includes("4/5") && pane().includes("⎇"), "narrow shared header fits")
  writeFileSync(join(evidence, "tui-shared-narrow.txt"), pane())
  assertSharedHeader(pane(), true, 80)
  assert.match(pane().split("\n").find((line) => line.includes("waiting approval")), /⎇\s*\S/, "narrow header retains branch text")
  writeFileSync(join(evidence, "tui-shared-narrow.ansi"), ansiPane())
  tmux("resize-window", "-t", "home-repo:1", "-x", "72", "-y", "30")
  await until(() => !pane().includes("⎇") && !pane().includes("@") && pane().includes("✕") && pane().includes("4/5"), "tight shared header hides capsules")
  assertSharedHeader(pane(), false, 72)
  writeFileSync(join(evidence, "tui-shared-tight.txt"), pane())
  tmux("resize-window", "-t", "home-repo:1", "-x", "80", "-y", "30")
  await until(() => {
    const screen = pane()
    const navigation = screen.split("\n").find((line) => line.includes("‹ All flows"))
    return (navigation?.match(/✕/g) ?? []).length === 1 && navigation?.indexOf("✕") === 76 && screen.includes("⎇")
  }, "shared header finishes resizing before opening details")
  keys("k", "k", "Enter")
  await until(() => pane().includes("Node details") && pane().includes("Worktree"), "shared narrow details retain worktree")
  assert.match(pane(), /Worktree +⎇ iolaus\//)
  writeFileSync(join(evidence, "tui-shared-narrow-details.txt"), pane())
  results.push({ name: "shared-worktree hoisted header, deduplicated cards and narrow fallback", verdict: "PASS", themeMode, runID: sharedRun.runID })
  assert.deepEqual(mockErrors, [])
} catch (error) { failure = String(error?.stack ?? error) }
finally {
  if (tuiEnv) {
    trackTui()
    spawnSync("tmux", ["-S", socket, "kill-server"], { cwd: root, env: tuiEnv })
    rmSync(join(root, socket), { force: true })
    for (const pid of tuiProcesses) { try { process.kill(pid, "SIGTERM") } catch {} }
    await until(() => [...tuiProcesses].every((pid) => { try { process.kill(pid, 0); return false } catch { return true } }), "TUI cleanup", 5000).catch(() => {
      for (const pid of tuiProcesses) { try { process.kill(pid, "SIGKILL") } catch {} }
    })
  }
  if (server) {
    try { process.kill(-server.pid, "SIGTERM") } catch {}
    const kill = setTimeout(() => { try { process.kill(-server.pid, "SIGKILL") } catch {} }, 5000)
    await closed
    clearTimeout(kill)
    try { process.kill(-server.pid, "SIGKILL") } catch {}
    await until(() => { try { process.kill(-server.pid, 0); return false } catch { return true } }, "process group cleanup", 5000).catch((error) => { failure ??= String(error) })
    processes[0].closed = server.exitCode !== null || server.signalCode !== null
    processes[0].groupGone = (() => { try { process.kill(-server.pid, 0); return false } catch { return true } })()
  }
  mock.closeAllConnections()
  await new Promise((done) => mock.close(done))
  writeFileSync(join(evidence, "host.log"), log.replace(/server password \S+/g, "server password [redacted]"))
  rmSync(sandbox, { recursive: true, force: true })
  const after = hostState()
  const hostUnchanged = JSON.stringify(before) === JSON.stringify(after)
  if (!hostUnchanged) failure ??= "Host state changed"
  const tuiGone = [...tuiProcesses].every((pid) => { try { process.kill(pid, 0); return false } catch { return true } })
  const isolation = { hostUnchanged, sandboxRemoved: !existsSync(sandbox), mockClosed: !mock.listening, noLeakedProcesses: tuiGone && processes.every((item) => item.closed && item.groupGone) }
  if (Object.values(isolation).some((value) => !value)) failure ??= "Isolation or cleanup failed"
  const receipt = { verdict: failure ? "FAIL" : "PASS", version: execFileSync(binary, ["--version"], { encoding: "utf8" }).trim(), results, failure, processes, isolation, before, after, requestCount: requests.length, mockErrors }
  writeFileSync(join(evidence, "requests.json"), JSON.stringify(requests, null, 2))
  writeFileSync(join(evidence, "receipt.json"), JSON.stringify(receipt, null, 2))
  console.log(JSON.stringify(receipt, null, 2))
  if (failure) process.exitCode = 1
}
