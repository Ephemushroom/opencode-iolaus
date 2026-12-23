// Real OpenCode sessions, a loopback-only scripted provider and disposable workspace fixtures.
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import { tmpdir } from "node:os"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { flowCommand } from "./qa-flow-command.mjs"

const root = realpathSync(fileURLToPath(new URL("..", import.meta.url)))
const evidence = resolve(process.argv[2] ?? join(root, ".iolaus/evidence/knowledge-v2", `flow-${Date.now()}`))
assert.ok(relative(root, evidence).startsWith(".iolaus/evidence/"), "Use an evidence directory in this worktree")
for (let path = dirname(evidence); path !== root; path = dirname(path)) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  assert.ok(!stat || stat.isDirectory(), "Evidence parent must not be linked")
}
mkdirSync(dirname(evidence), { recursive: true })
mkdirSync(evidence) // fresh receipts only
const binary = process.env.QA_OPENCODE_BIN ?? "/opt/homebrew/bin/opencode"
const dist = join(root, "dist"), helper = join(dist, "workspace.js")
const digest = file => createHash("sha256").update(readFileSync(file)).digest("hex")
const sleep = ms => new Promise(done => setTimeout(done, ms))
async function until(read, label, ms = 30000) {
  const end = Date.now() + ms
  while (Date.now() < end) { const result = await read(); if (result) return result; await sleep(40) }
  throw Error(`Timeout: ${label}`)
}
const checks = [], errors = []
const cleanup = { processGone: false, mockClosed: false, sandboxRemoved: false }
const before = "export const key = (project, id) => id"
const after = "export const key = (project, id) => project + ':' + id"
const decision = "Namespace cache entries by project"
const delivery = `Decision: ${decision}\nBasis: Project isolation test\nUnknowns: API key PRIVATE_VALUE\nPRIVATE_LOG`
const scenarios = ["tasks", "delivery", "unchanged", "redacted", "failed-review"]
let sandbox, server, exited, startupError, version, hashes, failure, current, sequence = 0

function respond(res, id, model, text, call) {
  const send = event => res.write(`data: ${JSON.stringify(event)}\n\n`)
  res.writeHead(200, { "content-type": "text/event-stream" })
  send({ type: "response.created", response: { id, created_at: Math.floor(Date.now() / 1000), model } })
  const item = call ? { type: "function_call", id, call_id: id, name: call.name, arguments: "" } : { type: "message", id }
  send({ type: "response.output_item.added", output_index: 0, item })
  if (call) {
    const args = JSON.stringify(call.args)
    send({ type: "response.function_call_arguments.delta", item_id: id, output_index: 0, delta: args })
    send({ type: "response.output_item.done", output_index: 0, item: { ...item, arguments: args, status: "completed" } })
  } else {
    send({ type: "response.output_text.delta", item_id: id, output_index: 0, delta: text })
    send({ type: "response.output_item.done", output_index: 0, item })
  }
  send({ type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } })
  res.end("data: [DONE]\n\n")
}

const mock = http.createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/v1/responses") return res.writeHead(404).end()
  try {
    const chunks = []; for await (const chunk of req) chunks.push(chunk)
    const { model, input = [], tools, instructions } = JSON.parse(Buffer.concat(chunks).toString())
    const id = `qa_${++sequence}`
    assert.ok(sequence < 80, "Unexpected provider loop")
    const reply = (text, call) => respond(res, id, model, text, call)
    const content = x => typeof x.content === "string" ? x.content : (x.content ?? []).map(p => p.text).join("\n")
    const users = input.filter(x => x.role === "user").map(content)
    if (!tools?.length || users[0]?.includes("Here is the first message")) return reply("QA_TITLE")
    const output = input.filter(x => /^(function|custom_tool)_call_output$/.test(x.type)).map(x => x.output)
    const c = current
    if (users.some(u => u.includes("QA_KNOWLEDGE_PREVIEW"))) {
      assert.ok([instructions, ...input.map(content)].join("\n").includes(c.skill), "Missing explicitly attached @i-wiki body")
      if (!c.previewTurns++) return reply("", { name: "execute", args: { code: `search({namespace:"flow"});
        const run_id=${JSON.stringify(c.runID)}, preview=generation=>tools.flow.handoff({run_id,generation});
        const live=await preview(1), stale=await preview(2);
        if (!live.ok || live.candidate.version!==1 || live.candidate.findings.decision!==${JSON.stringify(decision)} ||
            /PRIVATE_|API key/.test(JSON.stringify(live)) || stale.ok) throw Error("Invalid preview");
        return "QA_PREVIEW_OK";` } })
      c.previewOK = JSON.stringify(output.at(-1))?.includes("QA_PREVIEW_OK")
      return reply("QA_PREVIEW_DONE")
    }
    if (users[0]?.includes(`QA_KNOWLEDGE_OWNER:${c.name}`)) {
      if (!c.ownerTurns++) {
        const nodes = [{ id: "work", agent: "quick", prompt: `QA_KNOWLEDGE_WORK:${c.name} PRIVATE_TASK` }]
        if (c.name === "failed-review") nodes.push({ id: "review", agent: "quick", review: true, sessionFrom: false, prompt: "QA_KNOWLEDGE_REVIEW", dependsOn: ["work"] })
        return reply("", flowCommand({ action: "create", definition: { name: c.name, nodes } }))
      }
      const notice = users.find(u => u.startsWith("Iolaus Flow notice "))
      if (notice) {
        assert.equal(notice.includes("wiki candidate TITLE"), c.name === "delivery", "Unexpected owner delivery hint")
        c.wakes++
        return reply("QA_OWNER_NOTIFIED")
      }
      assert.ok(output.length, "Missing start result")
      c.started = true
      return reply("QA_OWNER_READY")
    }
    if (users[0]?.includes("QA_KNOWLEDGE_REVIEW")) {
      c.reviewTurns++
      assert.doesNotMatch(users[0], /Decision:/)
      return reply("Not acceptable.\nVERDICT: FAIL")
    }
    assert.ok(users[0]?.includes(`QA_KNOWLEDGE_WORK:${c.name}`), "Unexpected tool-capable model turn")
    c.workTurns++
    // Settle only after the initiating tool turn; the normal completion should wake the owner exactly once.
    await until(() => c.started, "owner received start result")
    c.reportHint = users[0].includes("Decision:") && users[0].includes("Basis:")
    if (c.edit && !output.length) return reply("", { name: "patch", args: { patchText: `*** Begin Patch\n*** Update File: cache.ts\n@@\n-${before}\n+${after}\n*** End Patch` } })
    if (c.edit && output.length === 1) return reply("", { name: "shell", args: { command: "bun test cache.test.ts" } })
    if (c.name === "unchanged") return reply("决定：无长期增量\n依据：重复核实")
    if (c.name === "redacted") return reply("Decision: API key PRIVATE_VALUE\nBasis: tests")
    return reply(delivery)
  } catch (error) { errors.push(error.message); res.writeHead(500).end() }
})

try {
  hashes = { plugin: digest(join(dist, "index.js")), workspace: digest(helper) }
  sandbox = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-flow-knowledge-")))
  const home = join(sandbox, "home"), config = join(sandbox, "config"), iolaus = join(home, ".iolaus")
  const project = join(sandbox, "knowledge"), control = join(sandbox, "tasks")
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: sandbox, IOLAUS_HOME: iolaus,
    XDG_CONFIG_HOME: config, XDG_DATA_HOME: join(sandbox, "data"), XDG_CACHE_HOME: join(sandbox, "cache"), XDG_STATE_HOME: join(sandbox, "state"),
    OPENCODE_TEST_HOME: home, OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1" }
  for (const path of [iolaus, join(config, "opencode"), project, control]) mkdirSync(path, { recursive: true })
  const workspace = (cwd, ...args) => execFileSync(process.execPath, [helper, ...args], { cwd, env, encoding: "utf8" })
  for (const cwd of [control, project]) {
    workspace(cwd, "init", cwd === control ? "tasks" : "knowledge", "--apply")
    writeFileSync(join(cwd, "cache.ts"), before + "\n")
    writeFileSync(join(cwd, "cache.test.ts"), `import { expect, test } from "bun:test"\nimport { key } from "./cache"\ntest("scope", () => expect(key("A", "k")).not.toBe(key("B", "k")))\n`)
  }
  const vault = () => [control, project].map(cwd => readdirSync(cwd, { recursive: true }).sort()
    .filter(path => path !== ".opencode" && !path.startsWith(".opencode/") && path !== "cache.ts")
    .map(path => [path, lstatSync(join(cwd, path)).isFile() ? digest(join(cwd, path)) : null]))
  const baseline = vault()
  mock.listen(0, "127.0.0.1"); await once(mock, "listening")
  writeFileSync(join(iolaus, "iolaus.json"), JSON.stringify({ mcps: [], gh: false, astGrep: false, verify: false, claimReceipt: "shadow", referenceMcp: false,
    models: { categories: { quick: "openai/gpt-5.5" } } }))
  writeFileSync(join(config, "opencode/opencode.json"), JSON.stringify({ plugins: [{ package: dist }], model: "openai/gpt-5.5", default_agent: "build",
    update: "disable", permissions: [{ action: "*", resource: "*", effect: "allow" }],
    policies: [{ action: "provider.use", resource: "*", effect: "deny" }, { action: "provider.use", resource: "openai", effect: "allow" }],
    providers: { openai: { package: "@opencode/ai/providers/openai/responses", settings: { apiKey: "mock", baseURL: `http://127.0.0.1:${mock.address().port}/v1` },
      models: { "gpt-5.5": { tool_call: true, limit: { context: 200000, output: 8192 } } } } } }))
  version = execFileSync(binary, ["--version"], { env, cwd: project, encoding: "utf8" }).trim()
  server = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", "0"], { cwd: project, env, detached: true, stdio: ["ignore", "pipe", "pipe"] })
  exited = new Promise(done => { server.once("exit", done); server.once("error", e => { startupError = e; done() }) })
  let log = ""
  for (const output of [server.stdout, server.stderr]) output.on("data", data => { log += data })
  const base = await until(() => { if (startupError) throw startupError; return log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0] }, "server")
  const password = await until(() => log.match(/server password (\S+)/)?.[1], "password")
  for (const name of scenarios) {
    const directory = name === "tasks" ? control : project
    const api = async (method, path, body) => {
      const url = new URL(path, base)
      url.searchParams.set("location[directory]", directory)
      const response = await fetch(url, { method, signal: AbortSignal.timeout(45000), headers: { "content-type": "application/json",
        authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` }, body: JSON.stringify(body) })
      assert.ok(response.ok, `${method} ${path}: ${response.status}`)
      const text = await response.text()
      return text && JSON.parse(text)
    }
    const c = current = { name, edit: ["tasks", "delivery"].includes(name), ownerTurns: 0, workTurns: 0, reviewTurns: 0, previewTurns: 0, wakes: 0 }
    const owner = (await api("POST", "/api/session", { agent: "build", location: { directory },
      permissions: [{ action: "iolaus_flow", resource: "*", effect: "allow" }] })).data.id
    const wait = () => api("POST", `/api/experimental/session/${owner}/wait`)
    const snapshot = async () => (await api("POST", "/api/rpc/iolaus-dag/snapshot", { input: { sessionID: owner } })).output
    await api("POST", `/api/session/${owner}/prompt`, { text: `QA_KNOWLEDGE_OWNER:${name}`, delivery: "queue" })
    await until(() => { assert.deepEqual(errors, []); return c.wakes }, `${name} wake`, 45000)
    await wait()
    const view = await snapshot()
    assert.equal(view.total, 1)
    const [run] = view.runs
    c.runID = run.runID
    assert.equal(run.status, "completed")
    assert.equal(c.reportHint, name !== "tasks")
    assert.equal(c.wakes, 1)
    assert.equal(c.ownerTurns, 3)
    assert.equal(c.workTurns, c.edit ? 3 : 1)
    assert.equal(c.reviewTurns, name === "failed-review" ? 1 : 0)
    if (c.reviewTurns) assert.equal(run.nodes.find(n => n.id === "review").review.verdict, "fail")
    if (c.edit) {
      assert.equal(readFileSync(join(directory, "cache.ts"), "utf8").trim(), after)
      assert.equal(run.nodes[0].receipt?.status, "verified")
      assert.deepEqual(run.nodes[0].receipt.checksPassed, ["test"])
    }
    const notices = (await api("GET", `/api/session/${owner}/context`)).data.filter(m => m.type === "synthetic" && m.metadata?.iolaus_dag_run === run.runID)
    assert.equal(notices.length, 1)
    const text = notices[0].text
    assert.ok(text.includes("The run completed"))
    assert.ok(!/PRIVATE_|Namespace cache|isolation test|API key/.test(text), "Work content leaked in a notice")
    const suggested = name === "delivery"
    for (const marker of ["wiki candidate TITLE", "--no-change", "@i-wiki", "tools.flow.handoff({run_id, generation: 1})"]) assert.equal(text.includes(marker), suggested, marker)
    checks.push({ name, verdict: "PASS", runID: run.runID, suggested, wakes: c.wakes, ownerTurns: c.ownerTurns, workTurns: c.workTurns,
      reviewTurns: c.reviewTurns, checksPassed: run.nodes[0].receipt?.checksPassed })
    if (suggested) {
      c.skill = (await api("GET", "/api/skill")).data.find(skill => skill.id === "i-wiki")?.content
      assert.ok(c.skill)
      await api("POST", `/api/session/${owner}/prompt`, { text: "QA_KNOWLEDGE_PREVIEW Check the owner handoff, preview only.", skills: [{ id: "i-wiki" }], delivery: "queue" })
      await wait()
      assert.ok(c.previewOK && c.previewTurns === 2, "Expected an explicit redacted owner preview and stale-generation denial")
      assert.equal((await snapshot()).total, 1)
      const args = ["wiki", "candidate", "Project cache isolation", "--repo", "app", "--domain", "engineering", "--source", "app:cache.ts"]
      assert.match(workspace(project, ...args), /create:/)
      assert.match(workspace(project, ...args, "--no-change"), /skip:/)
      checks.push({ name: "explicit @i-wiki turn, handoff v1, stale refusal, CLI create/skip previews", verdict: "PASS" })
    }
    assert.deepEqual(vault(), baseline, "Workspace changed beyond the QA delivery fixture")
  }
  const processes = execFileSync("ps", ["-axo", "pid=,ppid="], { env, encoding: "utf8" }).trim().split("\n").map(line => line.trim().split(/\s+/).map(Number))
  const pids = [server.pid]
  for (const parent of pids) for (const [pid, ppid] of processes) if (ppid === parent) pids.push(pid)
  const files = execFileSync("lsof", ["-Fn", "-p", pids.join(",")], { env, encoding: "utf8" })
  const databases = files.split("\n").filter(line => /^n.*\.db(?:-(?:wal|shm))?$/.test(line)).map(line => line.slice(1))
  assert.ok(databases.includes(join(iolaus, "iolaus.db")) && databases.includes(join(env.XDG_DATA_HOME, "opencode/opencode.db")))
  assert.ok(databases.every(path => path.startsWith(`${sandbox}/`)))
  checks.push({ name: "database isolation and unchanged vaults", verdict: "PASS", databases: databases.map(path => relative(sandbox, path)) })
  assert.deepEqual(errors, [])
} catch (error) { failure = `${current?.name ?? "setup"}: ${error.message}` }
finally {
  const signal = name => {
    if (!server?.pid) return false
    try { process.kill(-server.pid, name); return true } catch (e) { if (e.code !== "ESRCH") throw e; return false }
  }
  try {
    if (signal("SIGTERM")) await Promise.race([exited, sleep(5000)])
    if (signal(0)) signal("SIGKILL")
    cleanup.processGone = await until(() => !signal(0), "server process group cleanup", 5000)
  } catch (error) { failure ??= error.message }
  mock.closeAllConnections()
  if (mock.listening) await new Promise(done => mock.close(done))
  cleanup.mockClosed = !mock.listening
  if (sandbox && cleanup.processGone) rmSync(sandbox, { recursive: true, force: true })
  cleanup.sandboxRemoved = !sandbox || !existsSync(sandbox)
}
if (!Object.values(cleanup).every(Boolean)) failure ??= "Incomplete cleanup"
const receipt = { verdict: failure ? "FAIL" : "PASS", failure, version, binary, hashes, command: `node script/qa-flow-knowledge.mjs ${relative(root, evidence)}`,
  checks, cleanup, limitations: ["Loopback scripted model exercises real host delivery, not a model's judgment about durable knowledge. No memory plugin or external provider."] }
writeFileSync(join(evidence, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n", { flag: "wx" })
console.log(JSON.stringify(receipt, null, 2))
process.exitCode = failure ? 1 : 0
