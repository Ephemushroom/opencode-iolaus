import assert from "node:assert/strict"
import { flowCommand } from "./qa-flow-command.mjs"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { appendFileSync, createReadStream, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import http from "node:http"
import { homedir, tmpdir } from "node:os"
import { join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(fileURLToPath(new URL("..", import.meta.url)))
const evidence = resolve(process.argv[2] ?? join(root, ".iolaus/evidence/flow-efficiency"))
assert.ok(relative(root, evidence).startsWith(".iolaus/evidence/") || evidence.startsWith(join(realpathSync(tmpdir()), "opencode", "qa-m5-")))
mkdirSync(evidence, { recursive: true })
const binary = process.env.QA_OPENCODE_BIN ?? "/opt/homebrew/bin/opencode"
const model = "openai/gpt-5.5", fixModel = "openai/gpt-5.4"
const checks = [], requests = [], errors = [], runs = [], childPIDs = new Set()
const cleanup = { processGone: false, descendantsGone: false, mockClosed: false, sandboxRemoved: false, hostConfigUnchanged: false }
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const until = async (read, label, timeout = 60000) => {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) { const value = await read(); if (value) return value; await sleep(50) }
  throw new Error(`timeout: ${label}`)
}
const save = (name, value) => writeFileSync(join(evidence, name), JSON.stringify(value, null, 2) + "\n")
const passed = (name, detail = {}) => { checks.push({ name, verdict: "PASS", ...detail }); save("assertions.json", checks) }
const digest = async (path) => {
  if (!existsSync(path)) return "absent"
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest("hex")
}
const hostState = async () => Object.fromEntries(await Promise.all([
  ".iolaus/iolaus.json", ".config/opencode/opencode.json", ".config/opencode/opencode.jsonc", ".config/opencode/cli.json",
  ".iolaus/iolaus.db", ".iolaus/iolaus.db-wal", ".local/share/opencode/opencode.db", ".local/share/opencode/opencode.db-wal",
].map(async (path) => [path, await digest(join(homedir(), path))])))
const before = await hostState()
let sandbox, server, exited, startupError, failure, version, active, inspectTurn, log = ""
const handoffs = []
writeFileSync(join(evidence, "requests.ndjson"), "")
writeFileSync(join(evidence, "trace.ndjson"), "")

function stream(response, id, model, text, call, inputTokens = 10) {
  const send = (event) => response.write(`data: ${JSON.stringify(event)}\n\n`)
  response.writeHead(200, { "content-type": "text/event-stream" })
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
  send({ type: "response.completed", response: { usage: { input_tokens: inputTokens, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } })
  response.end("data: [DONE]\n\n")
}

const mock = http.createServer(async (request, response) => {
  if (request.method !== "POST" || request.url !== "/v1/responses") return response.writeHead(404).end()
  try {
    const chunks = []; for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString()), input = body.input ?? []
    const users = input.filter((entry) => entry.role === "user").map((entry) => typeof entry.content === "string" ? entry.content : (entry.content ?? []).map((part) => part.text ?? "").join("\n"))
    const tools = (body.tools ?? []).map((tool) => tool.name ?? tool.function?.name)
    const outputs = input.filter((entry) => /^(function|custom_tool)_call_output$/.test(entry.type ?? "")).map((entry) => entry.output)
    const first = users[0] ?? ""
    const owner = tools.length > 0 && first.startsWith("QA_EFF_OWNER")
    const task = users.findLast((text) => text.includes("QA_EFF_CHILD:")) ?? ""
    const marker = tools.length > 0 && !owner ? task.match(/QA_EFF_CHILD:([a-z-]+)/)?.[1] : undefined
    const record = { sequence: requests.length, scenario: active?.name, model: body.model, owner, marker,
      delta: task.includes("Delta-Only Re-Review"), nudge: users.some((text) => text.includes("<iolaus-claim-receipt>")), tools, outputs }
    requests.push(record)
    assert.ok(requests.length < 150, "unexpected provider loop")
    let text = "QA_TITLE", call
    if (owner) {
      if (!active.sent) { active.sent = true; call = flowCommand({ action: "create", ...active.args }) }
      else {
        if (!active.receipt && outputs.length) active.receipt = JSON.parse(outputs[0])
        text = "QA_OWNER_AVAILABLE"
      }
    } else if (marker === "drift") {
      if (task.includes("Review intent:")) {
        writeFileSync(join(sandbox, "project", "review-fixture.txt"), "changed during review\n")
        text = "Verified the initial fixture.\nVERDICT: PASS"
      } else text = "Checked fixture."
    } else if (marker === "property") {
      if (!task.includes("Review intent:")) {
        if (!outputs.length) call = { name: "patch", args: { patchText: "*** Begin Patch\n*** Add File: review-fixture.txt\n+checked\n*** End Patch" } }
        else text = "Changed the fixture. No tests run."
      } else {
        const instructions = JSON.stringify([body.instructions, ...input.filter(i => ["developer", "system"].includes(i.role))])
        record.hasReceipt = instructions.includes("receipt") && instructions.includes("mutations")
        record.hasLens = task.includes("Concurrency:") && instructions.includes("verify.model") && instructions.includes("user authorization")
        if (!outputs.length) call = { name: "execute", args: { code: `const toolsFound = search({namespace:'verify'}).items.map(i => i.path); const r = await tools.verify.model({ action:'mutate', name:'double-claim', tier:'standard' }); return {toolsFound, r}` } }
        else text = "Reviewed the exclusive-claim model; no inference about production coverage.\nVERDICT: PASS"
      }
    } else if (marker === "receipt") {
      if (!active.edited) {
        assert.ok(tools.includes("patch"))
        active.edited = true
        call = { name: "patch", args: { patchText: "*** Begin Patch\n*** Update File: value.ts\n@@\n-export const value = 1\n+export const value = 2\n*** End Patch" } }
      } else if (record.nudge && !active.tested) {
        assert.ok(tools.includes("shell"), "receipt nudge retains tool admission")
        active.tested = true
        call = { name: "shell", args: { command: "bun test" } }
      } else text = "All tests pass."
    } else if (marker?.startsWith("move-")) {
      const called = new Set(input.filter((entry) => entry.type === "function_call").map((entry) => entry.call_id))
      const id = `cwd_${marker}`
      if (!called.has(id)) {
        const instructions = [body.instructions, ...input.filter((entry) => ["system", "developer"].includes(entry.role)).map((entry) => typeof entry.content === "string" ? entry.content : (entry.content ?? []).map((part) => part.text ?? "").join("\n"))].filter(Boolean).join("\n")
        const bindings = [...instructions.matchAll(/<iolaus-dag-inputs>(\[[^\n]*\])<\/iolaus-dag-inputs>/g)].map((match) => JSON.parse(match[1])).flat()
        handoffs.push({ marker, bindings, ...await inspectTurn(marker) })
        call = { name: "shell", args: { command: "pwd" } }
        appendFileSync(join(evidence, "requests.ndjson"), JSON.stringify({ ...record, task, call }) + "\n")
        return stream(response, id, body.model, "", call)
      }
      if (!called.has(`test_${marker}`)) {
        call = { name: "shell", args: { command: "bun test handoff.test.ts" } }
        appendFileSync(join(evidence, "requests.ndjson"), JSON.stringify({ ...record, task, call }) + "\n")
        return stream(response, `test_${marker}`, body.model, "", call)
      }
      text = marker === "move-review" ? "Handoff needs the requested fix.\nVERDICT: FAIL"
        : marker === "move-review-next" ? "Handoff fix verified.\nVERDICT: PASS" : `QA_DONE:${marker}`
    } else if (marker === "review-first" || marker === "repeat-review" || marker === "repeat-next") {
      text = "Authentication still rejects every valid user token.\nVERDICT: FAIL"
    } else if (marker === "review-next") {
      assert.ok(record.delta, "real reviewer request must contain delta instructions")
      text = "Prior blocking defect resolved.\nVERDICT: PASS"
   } else if (["routine", "heavy", "fresh", "custom-review"].includes(marker)) text = "Checked the requested work.\nVERDICT: PASS"
    else if (marker) text = `QA_DONE:${marker}`
    appendFileSync(join(evidence, "requests.ndjson"), JSON.stringify({ ...record, task, reply: text, call }) + "\n")
    stream(response, `eff_${record.sequence}`, body.model, text, call, marker === "budget-source" ? 138_000 : 10)
  } catch (error) { errors.push(String(error.stack ?? error)); response.writeHead(500).end() }
})

try {
  sandbox = realpathSync(mkdtempSync(join(evidence, "sandbox-")))
  const home = join(sandbox, "home"), project = join(sandbox, "project"), config = join(sandbox, "config"), plugin = join(sandbox, "plugin"), iolaus = join(home, ".iolaus")
  const repoA = join(sandbox, "repo-a"), repoB = join(sandbox, "repo-b")
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, PWD: project, TMPDIR: sandbox, IOLAUS_HOME: iolaus,
    IOLAUS_TRACE: join(evidence, "trace.ndjson"), XDG_CONFIG_HOME: config, XDG_DATA_HOME: join(sandbox, "data"), XDG_CACHE_HOME: join(sandbox, "cache"), XDG_STATE_HOME: join(sandbox, "state"),
    OPENCODE_TEST_HOME: home, OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1" }
  for (const path of [home, project, repoA, repoB, join(config, "opencode"), plugin, iolaus]) mkdirSync(path, { recursive: true })
  writeFileSync(join(project, "opencode.json"), JSON.stringify({ references: { repoA: { path: repoA }, repoB: { path: repoB } } }))
  for (const directory of [project, repoA, repoB]) {
    writeFileSync(join(directory, "handoff.test.ts"), 'import { test, expect } from "bun:test"\ntest("handoff cwd", () => expect(process.cwd()).toBe(' + JSON.stringify(directory) + '))\n')
  }
  cpSync(join(root, "dist"), join(plugin, "dist"), { recursive: true })
  symlinkSync(join(root, "node_modules"), join(plugin, "node_modules"), "dir")
  writeFileSync(join(plugin, "package.json"), JSON.stringify({ name: "opencode-iolaus", type: "module", main: "./dist/index.js" }))
  assert.equal(await digest(join(plugin, "dist/index.js")), await digest(join(root, "dist/index.js")))
  writeFileSync(join(project, "value.ts"), "export const value = 1\n")
  writeFileSync(join(project, "value.test.ts"), 'import { test, expect } from "bun:test"\nimport { value } from "./value"\ntest("edited value", () => expect(value).toBe(2))\n')
  const git = (...args) => execFileSync("git", args, { cwd: project, env })
  git("init", "-q", "-b", "main")
  git("add", "value.ts", "value.test.ts")
  git("-c", "user.name=QA", "-c", "user.email=qa@example.invalid", "commit", "-qm", "fixture")
  mock.listen(0, "127.0.0.1"); await once(mock, "listening")
  writeFileSync(join(iolaus, "iolaus.json"), JSON.stringify({ mcps: [], gh: false, astGrep: false, verify: false, claimReceipt: "nudge",
    models: { agents: { sisyphus: model, momus: model }, categories: { quick: model } } }))
  writeFileSync(join(config, "opencode/opencode.json"), JSON.stringify({ plugins: [{ package: join(plugin, "dist") }], model, default_agent: "build",
    permissions: ["iolaus_flow", "iolaus_model_check", "subagent", "shell", "external_directory"].map(action => ({ action, resource: "*", effect: "allow" })), provider: { openai: { options: { apiKey: "mock", baseURL: `http://127.0.0.1:${mock.address().port}/v1` },
      models: Object.fromEntries(["gpt-5.5", "gpt-5.4"].map((id) => [id, { tool_call: true, limit: { context: id === "gpt-5.5" ? 1_000_000 : 200_000, output: 8192 } }])) } } }))
  version = execFileSync(binary, ["--version"], { env, cwd: project, encoding: "utf8" }).trim()
  server = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", "0"], { cwd: project, env, detached: true, stdio: ["ignore", "pipe", "pipe"] })
  exited = new Promise((done) => { server.once("exit", done); server.once("error", (error) => { startupError = error; done() }) })
  for (const output of [server.stdout, server.stderr]) output.on("data", (data) => { log += data })
  const base = await until(() => { if (startupError) throw startupError; return log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0] }, "server")
  const password = await until(() => log.match(/server password (\S+)/)?.[1], "password")
  const api = async (method, path, body) => {
    const response = await fetch(`${base}${path}`, { method, signal: AbortSignal.timeout(60000), headers: { "content-type": "application/json", authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` }, ...(body ? { body: JSON.stringify(body) } : {}) })
    const text = await response.text(); assert.ok(response.ok, `${method} ${path}: ${response.status} ${text}`)
    return text ? JSON.parse(text) : undefined
  }
  const sql = (query) => JSON.parse(execFileSync("sqlite3", ["-readonly", "-json", join(iolaus, "iolaus.db"), query], { encoding: "utf8" }) || "[]")
  inspectTurn = async (marker) => {
    const row = sql(`SELECT execution_json, value_json FROM dag_nodes JOIN dag_node_runtime USING (run_id, node_id) WHERE status = 'running' AND json_extract(node_json, '$.prompt') LIKE '%QA_EFF_CHILD:${marker}%'`)
    assert.equal(row.length, 1, `one active execution for ${marker}`)
    const execution = JSON.parse(row[0].execution_json), runtime = JSON.parse(row[0].value_json)
    const session = (await api("GET", `/api/session/${execution.sessionID}`)).data
    return { execution, runtime, session }
  }
  const isolation = (phase) => {
    const table = execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number))
    const pids = [server.pid]
    for (const parent of pids) for (const [pid, ppid] of table) if (parent === ppid) pids.push(pid)
    for (const pid of pids) childPIDs.add(pid)
    const files = spawnSync("lsof", ["-Fn", "-p", pids.join(",")], { encoding: "utf8" })
    const databases = [...new Set(files.stdout.split("\n").filter((line) => /^n.*\.db(?:-(?:wal|shm))?$/.test(line)).map((line) => line.slice(1)))]
    assert.ok(databases.includes(join(iolaus, "iolaus.db")))
    assert.ok(databases.includes(join(env.XDG_DATA_HOME, "opencode/opencode.db")))
    assert.ok(databases.every((path) => path.startsWith(`${sandbox}/`)))
    passed(`database isolation ${phase}`, { pids, databases: databases.map((path) => relative(sandbox, path)) })
  }
  const run = async (name, args, status = "completed") => {
    active = { name, args }
    const owner = (await api("POST", "/api/session", { agent: "sisyphus", model: { providerID: "openai", id: "gpt-5.5" }, location: { directory: project } })).data.id
    await api("POST", `/api/session/${owner}/prompt`, { text: `QA_EFF_OWNER:${name}`, delivery: "queue" })
    const initial = await until(() => active.receipt, `${name} creation`)
    assert.ok(initial.runID, JSON.stringify(initial))
    const view = await until(async () => {
      const snapshot = (await api("POST", `/api/rpc/iolaus-dag/snapshot?location[directory]=${encodeURIComponent(project)}`, { input: { sessionID: owner } })).output
      const value = snapshot.runs.find((item) => item.runID === initial.runID)
      return ["completed", "failed", "cancelled"].includes(value?.status) && value
    }, `${name} settlement`)
    await api("POST", `/api/experimental/session/${owner}/wait`)
    assert.equal(view.status, status, JSON.stringify(view))
    const stored = sql(`SELECT definition_json FROM dag_runs WHERE run_id = '${initial.runID}'`)[0]
    const nodes = sql(`SELECT * FROM dag_nodes WHERE run_id = '${initial.runID}'`)
    const events = sql(`SELECT event_type, node_id, payload_json FROM dag_events WHERE run_id = '${initial.runID}' ORDER BY sequence`)
      .map((event) => ({ type: event.event_type, nodeID: event.node_id, payload: event.payload_json ? JSON.parse(event.payload_json) : null }))
    const runtime = sql(`SELECT node_id, value_json FROM dag_node_runtime WHERE run_id = '${initial.runID}'`).map((row) => ({ nodeID: row.node_id, ...JSON.parse(row.value_json) }))
    const result = { name, owner, view, definition: JSON.parse(stored.definition_json), nodes, runtime, events }
    runs.push(result); save(`${name}.json`, result)
    return result
  }
  const worker = (id, marker, extra = {}) => ({ id, agent: "quick", prompt: `QA_EFF_CHILD:${marker}`, dependsOn: [], ...extra })
  const loop = (repeat) => ({ name: repeat ? "repeat" : "reuse", nodes: [worker("work", "work"), worker("review", repeat ? "repeat-review" : "review-first", { review: true, dependsOn: ["work"], inputs: [{ node: "work" }] })],
    loop: { fix: "work", review: "review", executorPrompt: "QA_EFF_CHILD:fix", reviewerPrompt: `QA_EFF_CHILD:${repeat ? "repeat-next" : "review-next"}`, failIncludes: "VERDICT: FAIL", passIncludes: "VERDICT: PASS", maxRounds: 3, fixModel } })

  const light = await run("light", { template: { template: "ultrawork", task: "QA_EFF_CHILD:light", executor: "quick", gate: false } })
  assert.deepEqual(light.view.nodes.map((node) => node.id), ["work"])
  assert.equal(light.definition.loop, undefined)
  assert.equal(requests.filter((request) => request.scenario === "light" && request.marker?.includes("review")).length, 0)
  assert.deepEqual([...new Set(requests.filter((request) => request.scenario === "light" && request.marker).map((request) => request.marker))], ["light"])
  passed("default Light ultrawork has one worker and zero reviews", { runID: light.view.runID, reviewRequests: 0 })
  isolation("start")

  const property = await run("risk-review", { template: { template: "ultrawork", task: "QA_EFF_CHILD:property Check concurrent cancellation with model checking", executor: "quick", tier: "heavy", gate: false } })
  const [implementer, inspector] = property.view.nodes
  assert.equal(inspector.agent, "momus")
  assert.notEqual(inspector.sessionID, implementer.sessionID)
  const turn = requests.find(r => r.scenario === "risk-review" && r.marker === "property" && r.hasLens && r.outputs.length)
  assert.ok(turn?.hasReceipt, "fresh reviewer receives the receipt and risk lens")
  const modelResult = JSON.parse(turn.outputs.at(-1))
  assert.ok(modelResult.toolsFound.includes("tools.verify.model"))
  assert.equal(modelResult.r.passed, true, JSON.stringify(modelResult))
  assert.equal(modelResult.r.broken.property, "one-owner")
  assert.equal(JSON.parse(property.nodes.find(n => n.node_id === "review").result_json).provenance.reviewSnapshot.status, "current")
  passed("high-risk fresh Momus sees evidence and runs isolated verify.model mutation", { runID: property.view.runID, result: modelResult.r })

  const drift = await run("stale-review", { template: { template: "ultrawork", task: "QA_EFF_CHILD:drift Review concurrent cancellation", executor: "quick", tier: "heavy", gate: false } }, "failed")
  assert.deepEqual(drift.view.nodes.map(n => n.id), ["work", "review"])
  const rejected = drift.events.find(event => event.type === "node.failed" && event.nodeID === "review")
  assert.match(rejected.payload.message, /^stale_review:/)
  assert.deepEqual(rejected.payload.reviewSnapshot.changed, ["review-fixture.txt"])
  passed("drift rejects PASS without creating a fix round", { runID: drift.view.runID, delta: rejected.payload.reviewSnapshot })

   for (const tier of [undefined, "heavy", "fresh"]) {
     const name = tier ?? "routine"
     const reviewed = await run(name, { template: { template: "ultrawork", task: `QA_EFF_CHILD:${name}`, executor: "quick", reviewer: "quick", review: "agent", ...(tier === "heavy" ? { tier } : tier === "fresh" ? { reviewSessionMode: "fresh" } : {}), gate: false } })
    const [work, review] = reviewed.view.nodes
     assert.equal(review.sessionID === work.sessionID, tier !== "fresh")
     assert.equal(reviewed.definition.nodes.find((node) => node.id === "review").sessionFrom, tier === "fresh" ? false : "work")
     passed(`${name} agent review uses ${tier === "fresh" ? "explicit fresh opt-out" : "same-session default"}`, { runID: reviewed.view.runID })
  }
  for (const fresh of [false, true]) {
    const name = fresh ? "custom-fresh" : "custom-inferred"
    const reviewed = await run(name, { definition: { name, nodes: [worker("work", "custom-work"), worker("review", "custom-review", {
      review: true, dependsOn: ["work"], ...(fresh ? { sessionFrom: false } : {}),
    })] } })
    const [work, review] = reviewed.view.nodes
    assert.equal(review.sessionID === work.sessionID, !fresh)
    const definition = reviewed.definition.nodes.find((node) => node.id === "review")
    assert.equal(definition.sessionFrom, fresh ? false : "work")
    assert.equal(definition.sessionFromInferred, fresh ? undefined : true)
    assert.equal(review.sessionReusedFrom?.nodeID, fresh ? undefined : "work")
    passed(`${name} custom review honors automatic reuse and explicit opt-out`, { runID: reviewed.view.runID, workSessionID: work.sessionID, reviewSessionID: review.sessionID })
  }
  for (const targetModel of [model, fixModel]) {
    const name = targetModel === model ? "budget-large" : "budget-small"
    const budget = await run(name, { definition: { name, nodes: [worker("source", "budget-source"), worker("next", "budget-next", { dependsOn: ["source"], sessionFrom: "source", model: targetModel })] } })
    const [source, next] = budget.view.nodes
    const messages = (await api("GET", `/api/session/${source.sessionID}/context`)).data
    assert.ok(messages.some((message) => message.type === "assistant" && message.tokens?.input === 138_000))
    assert.equal(next.sessionID === source.sessionID, targetModel === model)
    assert.equal(next.sessionReuseFallback, targetModel === model ? undefined : "context_budget_exceeded")
    passed(`138K real reported tokens ${targetModel === model ? "reuse on 1M" : "fall back fresh on 200K"} target window`, { runID: budget.view.runID, sessionReuseFallback: next.sessionReuseFallback })
  }

  const reuse = await run("reuse", { definition: loop(false) })
  assert.deepEqual(reuse.view.nodes.map((node) => node.id), ["work", "review", "work1", "review1"])
  const work = reuse.view.nodes.find((node) => node.id === "work"), fix = reuse.view.nodes.find((node) => node.id === "work1")
  assert.equal(reuse.definition.nodes.find((node) => node.id === "work1").sessionFrom, "work")
  assert.equal(fix.sessionID, work.sessionID)
  const session = (await api("GET", `/api/session/${fix.sessionID}`)).data
   assert.equal(session.metadata.iolaus_dag_node, "review1")
   assert.equal(session.model.id, "gpt-5.5")
   assert.equal(new Set(reuse.view.nodes.map((node) => node.sessionID)).size, 1)
  assert.equal(fix.sessionReusedFrom.nodeID, "work")
  assert.deepEqual(fix.sessionReusedFrom.switchedModel, { from: model, to: fixModel })
  assert.ok(requests.some((request) => request.scenario === "reuse" && request.marker === "fix" && request.model === "gpt-5.4"))
  assert.ok(requests.some((request) => request.scenario === "reuse" && request.marker === "review-next" && request.delta))
  assert.equal(reuse.view.nodes.find((node) => node.id === "review1").review.verdict, "pass")
  save("reuse-session.json", session)
   passed("grown fix reuses exact child session, switches model and re-stamps metadata; delta review passes", { runID: reuse.view.runID, sessionID: fix.sessionID })

    const moved = await run("directory-moves", { definition: { name: "Home Repo chained review", nodes: [
      worker("work-a", "move-work-a", { reference: "repoA" }),
      worker("work-b", "move-work-b", { reference: "repoB", dependsOn: ["work-a"] }),
      worker("review", "move-review", { review: true, directory: project, dependsOn: ["work-a", "work-b"], inputs: [{ node: "*" }] }),
    ], loop: { fix: "work-b", review: "review", executorPrompt: "QA_EFF_CHILD:move-fix", reviewerPrompt: "QA_EFF_CHILD:move-review-next",
      failIncludes: "VERDICT: FAIL", passIncludes: "VERDICT: PASS", maxRounds: 3 } } })
    assert.deepEqual(moved.view.nodes.map((node) => node.id), ["work-a", "work-b", "review", "work-b1", "review1"])
    const [moveA, moveB, moveReview, moveFix, moveReviewNext] = moved.view.nodes
    assert.notEqual(moveA.sessionID, moveB.sessionID)
    assert.equal(new Set([moveB, moveReview, moveFix, moveReviewNext].map((node) => node.sessionID)).size, 1)
    const reviewDefinition = moved.definition.nodes.find((node) => node.id === "review")
    assert.equal(reviewDefinition.sessionFrom, "work-b")
    assert.equal(reviewDefinition.sessionFromInferred, true)
    assert.equal(moveReview.sessionReusedFrom.nodeID, "work-b")
    assert.equal(moveFix.sessionReusedFrom.nodeID, "work-b")
    assert.equal(moveReviewNext.sessionReusedFrom.nodeID, "work-b1")
    assert.deepEqual(moveReview.sessionReusedFrom.movedDirectory, { from: repoB, to: project })
    assert.deepEqual(moveFix.sessionReusedFrom.movedDirectory, { from: project, to: repoB })
    assert.deepEqual(moveReviewNext.sessionReusedFrom.movedDirectory, { from: repoB, to: project })
    assert.equal(moveReview.review.verdict, "fail")
    assert.equal(moveReviewNext.review.verdict, "pass")
    assert.equal(moved.events.filter((event) => event.type === "loop.grown").length, 1)
    assert.ok(requests.some((request) => request.marker === "move-review-next" && request.delta))
    const bindings = handoffs.find((turn) => turn.marker === "move-review").bindings
    assert.equal(bindings.find((binding) => binding.node === "work-a")?.value.text, "QA_DONE:move-work-a")
    const retained = bindings.filter(binding => binding.node === "work-b")
    assert.equal(retained.length, 1)
    assert.equal(retained[0].field, "receipt")
    assert.equal(retained[0].value, null, "same-session handoff should not duplicate the worker payload")
    assert.equal(retained[0].provenance.receipt.status, "clean")
    passed("Home Repo review infers maximal chained upstream, retains other bound input, and moves through fix/re-review", { runID: moved.view.runID, sessionID: moveB.sessionID, bindings })
    const movedContext = (await api("GET", `/api/session/${moveB.sessionID}/context`)).data
    const sourceContext = (await api("GET", `/api/session/${moveA.sessionID}/context`)).data
    const receiptRows = sql(`SELECT * FROM session_receipts WHERE session_id IN ('${moveA.sessionID}', '${moveB.sessionID}') ORDER BY id`)
    const expectedPaths = [repoA, repoB, project, repoB, project]
    assert.equal(handoffs.length, 5)
    assert.equal(new Set(handoffs.map((turn) => turn.execution.identity.token)).size, 5)
    for (const [index, turn] of handoffs.entries()) {
      const { execution, runtime, session } = turn
      assert.equal(session.location.directory, expectedPaths[index])
      assert.deepEqual(session.permissions, [{ action: "question", resource: "*", effect: "deny" }])
      assert.equal(session.metadata.iolaus_execution_token, execution.identity.token)
      assert.equal(session.metadata.iolaus_dag_node, execution.nodeID)
      assert.equal(execution.turnMessageID, `msg_${execution.identity.token}`)
      const context = index === 0 ? sourceContext : movedContext
      const start = context.findIndex((message) => message.id === execution.turnMessageID)
      assert.ok(start >= 0)
      const next = context.findIndex((message, position) => position > start && message.type === "user")
      const messages = context.slice(start, next < 0 ? undefined : next)
      const shells = messages.flatMap((message) => message.content ?? []).filter((part) => part.type === "tool" && part.name === "shell")
      assert.equal(shells.length, 2)
      assert.equal(shells[0].state.input.command, "pwd")
      assert.equal(shells[0].state.content.map((part) => part.text ?? "").join("").trim(), expectedPaths[index])
      assert.equal(shells[1].state.metadata.exit, 0)
      const receipt = receiptRows.find((row) => row.session_id === execution.sessionID && row.id > runtime.receiptWatermark)
      assert.ok(receipt, "real test receipt after this turn's watermark")
      assert.equal(receipt.ok, 1)
      assert.equal(receipt.category, "test")
      if (index > 1) {
        const previous = handoffs[index - 1]
        const priorReceipt = receiptRows.find((row) => row.session_id === execution.sessionID && row.id > previous.runtime.receiptWatermark)
        assert.equal(runtime.receiptWatermark, priorReceipt.id, "new turn excludes the prior turn's receipt")
      }
    }
    save("directory-moves-context.json", movedContext)
    save("directory-moves-handoffs.json", { homeRepo: project, repoA, repoB, handoffs, receipts: receiptRows })
    passed("each handoff has exact permissions, distinct turn token, fresh receipt boundary and real cwd/test output", { runID: moved.view.runID, turns: handoffs.length, receipts: receiptRows.length })

   const planning = await run("planning-isolation", { definition: { name: "planning role boundary", nodes: [
     worker("work", "planning", { prompt: "QA_EFF_CHILD:planning\n<iolaus-planning>\nRead only.\n</iolaus-planning>" }),
     worker("review", "worker-review", { review: true, dependsOn: ["work"] }),
   ] } })
   assert.notEqual(planning.view.nodes[0].sessionID, planning.view.nodes[1].sessionID)
   assert.equal(planning.view.nodes[1].sessionReuseFallback, "session_unavailable")
   passed("sticky planning role falls back fresh for a non-planning reviewer", { runID: planning.view.runID })

  const repeated = await run("repeat", { definition: loop(true) }, "failed")
  assert.deepEqual(repeated.view.nodes.map((node) => node.id), ["work", "review", "work1", "review1"])
  assert.equal(repeated.events.find((event) => event.type === "loop.exhausted").payload.stopReason, "same_failure_signature")
  assert.equal(repeated.events.filter((event) => event.type === "loop.grown").length, 1)
  passed("identical substantive blockers stop before third round or continuation judge", { runID: repeated.view.runID, stopReason: "same_failure_signature" })

  const receiptRun = await run("receipt", { definition: { name: "receipt", nodes: [worker("work", "receipt")] } })
  const receiptNode = receiptRun.view.nodes[0]
  const receipts = sql(`SELECT * FROM session_receipts WHERE session_id = '${receiptNode.sessionID}' ORDER BY id`)
  const mutation = receipts.find((receipt) => receipt.kind === "mutation"), test = receipts.find((receipt) => receipt.kind === "command" && receipt.category === "test")
  assert.ok(mutation && test && test.id > mutation.id)
  assert.equal(mutation.ok, 1); assert.equal(test.ok, 1)
  const nudges = receiptRun.events.filter((event) => event.type === "node.claim_nudged")
  assert.equal(nudges.length, 1)
  const context = (await api("GET", `/api/session/${receiptNode.sessionID}/context`)).data
  assert.equal(context.filter((message) => message.text?.includes("<iolaus-claim-receipt>")).length, 1)
  const nudgeIndex = context.findIndex((message) => message.text?.includes("<iolaus-claim-receipt>"))
  const priorMessages = context.slice(0, nudgeIndex)
  assert.ok(priorMessages.some((message) => message.content?.some((part) => part.type === "text" && part.text === "All tests pass.")))
  assert.ok(!priorMessages.some((message) => message.content?.some((part) => part.type === "tool" && part.name === "shell")))
  assert.ok(requests.some((request) => request.marker === "receipt" && request.nudge && request.tools.includes("shell")))
  assert.equal(receiptNode.receipt.status, "verified")
  assert.deepEqual(receiptNode.receipt.checksPassed, ["test"])
  assert.equal(receiptNode.receipt.nudges, 1)
  assert.equal(JSON.parse(receiptRun.nodes[0].result_json).provenance.receipt.status, "verified")
  assert.equal(readFileSync(join(project, "value.ts"), "utf8"), "export const value = 2\n")
  save("session-receipts.json", receipts)
  save("receipt-context.json", context)
  passed("unsupported test claim triggers one same-session nudge and real passing post-edit test receipt", { runID: receiptRun.view.runID, sessionID: receiptNode.sessionID, mutationID: mutation.id, testID: test.id, receipt: receiptNode.receipt })
  isolation("end")
  assert.deepEqual(errors, [])
} catch (error) { failure = String(error.stack ?? error) }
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
  save("assertions.json", checks)
  writeFileSync(join(evidence, "server.log"), log.replace(/server password \S+/g, "server password <REDACTED>"))
  if (sandbox) rmSync(sandbox, { recursive: true, force: true })
  cleanup.sandboxRemoved = !sandbox || !existsSync(sandbox)
}
const after = await hostState()
cleanup.hostConfigUnchanged = Object.keys(before).filter((path) => !path.includes(".db")).every((path) => before[path] === after[path])
save("host-state.json", { before, after, changed: Object.keys(before).filter((path) => before[path] !== after[path]),
  isolation: "Real host databases are hashed read-only. Concurrent owner sessions may change them; start/end lsof assertions require every QA host/plugin database to be sandbox-local." })
if (!Object.values(cleanup).every(Boolean)) failure ??= "sandbox cleanup or host config isolation failed"
const receipt = { verdict: failure ? "FAIL" : "PASS", failure, version, command: `node script/qa-flow-efficiency.mjs ${evidence}`, checks, requests: requests.length, errors, cleanup,
  pluginSha256: await digest(join(root, "dist/index.js")), limitations: ["Local mock OpenAI SSE provider; no external model or cross-provider conversion.", "Real API sessions and RPC metadata verified; no interactive TUI rendering in this script."] }
save("receipt.json", receipt)
console.log(JSON.stringify(receipt, null, 2))
process.exitCode = failure ? 1 : 0
