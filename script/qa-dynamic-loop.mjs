import assert from "node:assert/strict"
import { flowCommand } from "./qa-flow-command.mjs"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import http from "node:http"
import { homedir, tmpdir } from "node:os"
import { join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const evidence = resolve(process.argv[2] ?? join(root, ".iolaus/evidence/dynamic-review-loop/live"))
assert.ok(relative(root, evidence).startsWith(".iolaus/evidence/") || evidence.startsWith(join(realpathSync(tmpdir()), "opencode", "qa-m5-")))
mkdirSync(evidence, { recursive: true })
const binary = process.env.QA_OPENCODE_BIN ?? "/opt/homebrew/bin/opencode"
const model = "openai/gpt-5.5"
const checks = [], requests = [], errors = [], runs = [], notices = [], events = [], holds = new Map()
const fixture = "QA_LOOP_REVIEW_FILE_OK"
const guidance = "QA_LOOP_JUDGE_FOCUS: correct the repeated specification mismatch"
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const until = async (read, label, timeout = 30000) => {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) { const value = await read(); if (value) return value; await sleep(40) }
  throw new Error(`timed out: ${label}`)
}
const passed = (name, detail = {}) => checks.push({ name, verdict: "PASS", ...detail })
const hostState = () => [".iolaus/iolaus.json", ".config/opencode/opencode.json", ".config/opencode/opencode.jsonc", ".config/opencode/cli.json"].map((path) => {
  const file = join(homedir(), path)
  return existsSync(file) ? createHash("sha256").update(readFileSync(file)).digest("hex") : "absent"
})
const before = hostState()
let active, qaEnv, qaProject, tuiSession, inputsSample

function stream(response, id, text, call) {
  const send = (event) => response.write(`data: ${JSON.stringify(event)}\n\n`)
  response.writeHead(200, { "content-type": "text/event-stream" })
  send({ type: "response.created", response: { id, created_at: Math.floor(Date.now() / 1000), model: "gpt-5.5" } })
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
  response.end("data: [DONE]\n\n")
}

const mock = http.createServer(async (request, response) => {
  if (request.method !== "POST" || request.url !== "/v1/responses") return response.writeHead(404).end()
  try {
    const chunks = []; for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString()), input = body.input ?? []
    const users = input.filter((entry) => entry.role === "user").map((entry) => typeof entry.content === "string" ? entry.content : entry.content.map((part) => part.text).join("\n"))
    const outputs = input.filter((entry) => /^(function|custom_tool)_call_output$/.test(entry.type ?? "")).map((entry) => entry.output)
    const tools = (body.tools ?? []).map((tool) => tool.name ?? tool.function?.name)
    const first = users[0] ?? ""
    const task = users.findLast((text) => /QA_LOOP_CHILD:|You are the reviewer node|Inspect the work and review history across rounds/.test(text)) ?? first
    // A session child's inputs arrive as the iolaus.dag.inputs instruction entry in the system context, not in its task.
    const system = input.filter((entry) => entry.role === "developer" || entry.role === "system").map((entry) => typeof entry.content === "string" ? entry.content : entry.content.map((part) => part.text).join("\n")).join("\n")
    const inputsContext = [...system.matchAll(/<context key="iolaus\.dag\.inputs">\n<iolaus-dag-inputs>\[[\s\S]*?<\/iolaus-dag-inputs>\n<\/context>/g)].at(-1)?.[0]
    if (inputsContext && !inputsSample) inputsSample = inputsContext
    const owner = first.includes("QA_LOOP_OWNER") && !first.includes("Here is the first message")
    const marker = task.match(/QA_LOOP_CHILD:([a-z-]+)/)?.[1]
    const reviewer = marker?.startsWith("review-") || task.includes("You are the reviewer node")
    const notice = owner && users.findLast((text) => /^Iolaus Flow notice /.test(text))
    const continuation = task.includes("Inspect the work and review history across rounds")
    const record = { scenario: active?.name, owner, marker, reviewer, continuation, tools, outputs, notice,
      inputsInTask: task.includes("<iolaus-dag-inputs>"), inputsInContext: Boolean(inputsContext),
      guidanceReceived: Boolean(inputsContext?.includes(guidance)), guidanceInTask: task.includes(guidance) }
    requests.push(record)
    assert.ok(requests.length < 150, "unexpected provider loop")
    const reply = (text, call) => stream(response, `loop_${requests.length}`, text, call)
    if (owner) {
      if (!active.sent) { active.sent = true; return reply("", flowCommand({ action: "create", ...active.args })) }
      if (active.control && !active.control.sent) { active.control.sent = true; return reply("", flowCommand(active.control.args)) }
      if (active.control?.sent && outputs.length) active.control.output = outputs.at(-1)
      if (!active.output && outputs.length) active.output = outputs.at(-1)
      if (notice) active.woke = notice
      return reply(notice ? "QA_LOOP_OWNER_RETHINK_RECEIVED" : "QA_LOOP_OWNER_AVAILABLE")
    }
    if (first.includes("Here is the first message")) return reply("QA_LOOP_TITLE")
    if (continuation) {
      assert.equal(tools.length, 0, "continuation judge is a text-only call")
      assert.ok(first.includes("QA_LOOP_WORK_DONE") && first.includes("QA_LOOP_FIX_DONE") && first.includes("VERDICT: FAIL"), "judge receives both rounds' work and review history")
      return reply(`${guidance}\nDECISION: ${active.name === "judge-stop" ? "STOP" : "CONTINUE"}`)
    }
    if (reviewer) {
      assert.ok(tools.includes("read"), "agent review must have file tools")
      if (!outputs.some((output) => output.includes(fixture))) return reply("", { name: "read", args: { path: "fixture.txt" } })
      const fail = ["exhausted", "judge-stop", "judge-continue"].includes(active.name) || marker === "review-first"
      const blocker = ["missing validation", "missing integration", "missing regression coverage"][active.reviews ?? 0]
      active.reviews = (active.reviews ?? 0) + 1
      return reply(`Inspected fixture.txt.\n${fail ? `Blocker: ${blocker}\n` : ""}VERDICT: ${fail ? "FAIL" : "PASS"}`)
    }
    if (marker === "work" || first.includes("Achieve this goal end to end")) {
      await new Promise((done) => holds.set(active.name, done))
      return reply("QA_LOOP_WORK_DONE")
    }
    if (marker === "fix") {
      if (active.name === "raw-loop-gate") await new Promise((done) => holds.set(active.name, done))
      return reply("QA_LOOP_FIX_DONE")
    }
    return reply("QA_LOOP_TITLE")
  } catch (error) { errors.push(String(error.stack ?? error)); response.writeHead(500).end() }
})

const definition = (name, maxRounds = 3) => ({ name, maxParallel: 1, nodes: [
  { id: "work", agent: "visual-engineering", prompt: "QA_LOOP_CHILD:work", dependsOn: [] },
  { id: "review", agent: "visual-engineering", review: true, prompt: "QA_LOOP_CHILD:review-first", dependsOn: ["work"], inputs: [{ node: "work" }] },
], loop: { review: "review", fix: "work", executorPrompt: "QA_LOOP_CHILD:fix", reviewerPrompt: "QA_LOOP_CHILD:review-next", failIncludes: "VERDICT: FAIL", passIncludes: "VERDICT: PASS", maxRounds } })
let sandbox, server, exited, startupError, version, failure, log = ""
const cleanup = { processGone: false, mockClosed: false, sandboxRemoved: false }
try {
  sandbox = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-dynamic-loop-qa-")))
  const home = join(sandbox, "home"), project = join(sandbox, "project"), config = join(sandbox, "config"), iolaus = join(home, ".iolaus"), plugin = join(sandbox, "plugin")
  const tracePath = join(sandbox, "trace.ndjson")
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: sandbox, IOLAUS_HOME: iolaus,
    XDG_CONFIG_HOME: config, XDG_DATA_HOME: join(sandbox, "data"), XDG_CACHE_HOME: join(sandbox, "cache"), XDG_STATE_HOME: join(sandbox, "state"),
    OPENCODE_TEST_HOME: home, OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1", IOLAUS_TRACE: tracePath }
  qaEnv = env; qaProject = project
  for (const path of [home, project, join(config, "opencode"), iolaus, plugin]) mkdirSync(path, { recursive: true })
  writeFileSync(join(project, "fixture.txt"), `${fixture}\n`)
  cpSync(join(root, "dist"), join(plugin, "dist"), { recursive: true })
  symlinkSync(join(root, "node_modules"), join(plugin, "node_modules"), "dir")
  writeFileSync(join(plugin, "package.json"), JSON.stringify({ name: "opencode-iolaus", type: "module", main: "./dist/index.js" }))
  mock.listen(0, "127.0.0.1"); await once(mock, "listening")
  writeFileSync(join(iolaus, "iolaus.json"), JSON.stringify({ mcps: [], gh: false, astGrep: false, verify: false,
    models: { agents: { sisyphus: model }, categories: { "visual-engineering": model } } }))
  writeFileSync(join(config, "opencode/opencode.json"), JSON.stringify({ plugins: [{ package: join(plugin, "dist") }], model, default_agent: "build",
    permissions: [{ action: "*", resource: "*", effect: "allow" }],
    provider: { openai: { options: { apiKey: "mock", baseURL: `http://127.0.0.1:${mock.address().port}/v1` }, models: { "gpt-5.5": { tool_call: true, limit: { context: 200000, output: 8192 } } } } } }))
  version = execFileSync(binary, ["--version"], { env, cwd: project, encoding: "utf8" }).trim()
  const sdk = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).devDependencies["@opencode/plugin"]
  const hostVersion = version.match(/(\d+)\.(\d+)\.(\d+)/)?.[0]
  assert.ok(hostVersion, `no version in: ${version}`)
  const [host, pin] = [hostVersion, sdk].map((value) => value.split(".").map(Number))
  assert.equal(host[0], pin[0])
  assert.ok(host[1] > pin[1] || (host[1] === pin[1] && host[2] >= pin[2]), `host ${hostVersion} is older than ${sdk}`)
  server = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", "0"], { cwd: project, env, detached: true, stdio: ["ignore", "pipe", "pipe"] })
  exited = new Promise((done) => { server.once("exit", done); server.once("error", (error) => { startupError = error; done() }) })
  server.stdout.on("data", (data) => { log += data }); server.stderr.on("data", (data) => { log += data })
  const base = await until(() => { if (startupError) throw startupError; return log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0] }, "server")
  const password = await until(() => log.match(/server password (\S+)/)?.[1], "server password")
  const api = async (method, path, body) => {
    const response = await fetch(`${base}${path}`, { method, signal: AbortSignal.timeout(35000), headers: { "content-type": "application/json", authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` }, ...(body ? { body: JSON.stringify(body) } : {}) })
    const text = await response.text()
    assert.ok(response.ok, `${method} ${path} ${response.status}: ${text}`)
    return text ? JSON.parse(text) : undefined
  }
  const traces = (runID) => (existsSync(tracePath) ? readFileSync(tracePath, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []).filter((entry) => entry.runID === runID)
  const begin = async (name, args) => {
    active = { name, args }
    const owner = (await api("POST", "/api/session", { agent: "sisyphus", model: { providerID: "openai", id: "gpt-5.5" }, location: { directory: project } })).data.id
    active.owner = owner
    await api("POST", `/api/session/${owner}/prompt`, { text: `QA_LOOP_OWNER:${name}`, delivery: "queue" })
    const output = await until(() => active.output, `${name} create receipt`)
    return { owner, output }
  }
  const snapshot = async (owner) => (await api("POST", `/api/rpc/iolaus-dag/snapshot?location[directory]=${encodeURIComponent(project)}`, { input: { sessionID: owner } })).output
  const finish = async (owner, runID, status) => {
    const run = await until(async () => { const run = (await snapshot(owner)).runs.find((item) => item.runID === runID); return run?.status === status && run }, `${active.name} ${status}`)
    await until(() => active.woke, `${active.name} owner wake`)
    await api("POST", `/api/experimental/session/${owner}/wait`)
    runs.push(run)
    const context = (await api("GET", `/api/session/${owner}/context`)).data
    const delivered = context.filter((entry) => entry.type === "synthetic" && entry.metadata?.iolaus_dag_run === runID)
    notices.push(...delivered.map((entry) => ({ runID, text: entry.text, metadata: entry.metadata })))
    assert.equal(delivered.length, 1, "exactly one terminal notice wakes the owner")
    return run
  }
  const release = async () => { (await until(() => holds.get(active.name), "held first worker"))(); holds.delete(active.name) }

  const positive = await begin("dynamic", { definition: definition("dynamic") })
  const initial = JSON.parse(positive.output)
  assert.equal(initial.nodes.length, 2)
  assert.equal((await snapshot(positive.owner)).runs[0].nodes.length, 2)
  await release()
  const done = await finish(positive.owner, initial.runID, "completed")
  assert.deepEqual(done.nodes.map((node) => node.id), ["work", "review", "work1", "review1"])
  assert.equal(done.nodes.find((node) => node.id === "review").review.verdict, "fail")
  assert.equal(done.nodes.find((node) => node.id === "review1").review.verdict, "pass")
  assert.equal(traces(initial.runID).filter((entry) => entry.event === "iolaus.dag.loop.grown").length, 1)
  assert.ok(traces(initial.runID).some((entry) => entry.event === "iolaus.dag.run.completed"))
  assert.ok(done.nodes.filter((node) => node.review).every((node) => node.sessionID.startsWith("ses_")))
  passed("hand-authored two-node loop grows only after FAIL, agent reviewers read files, round two passes", { runID: initial.runID, nodeCount: done.nodes.length })
  const children = requests.filter((request) => request.scenario === "dynamic" && ["review-first", "fix", "review-next"].includes(request.marker))
  assert.ok(children.length >= 3 && children.every((request) => !request.inputsInTask), JSON.stringify(children))
  assert.ok(children.filter((request) => request.marker !== "review-first").every((request) => request.inputsInContext), JSON.stringify(children))
  assert.equal(done.nodes.find((node) => node.id === "review").sessionID, done.nodes.find((node) => node.id === "work").sessionID)
  const fixSession = done.nodes.find((node) => node.id === "work1").sessionID
  const fixContext = (await api("GET", `/api/session/${fixSession}/context`)).data
  assert.equal(fixSession, done.nodes.find((node) => node.id === "work").sessionID)
  assert.ok(fixContext.some((entry) => entry.type === "assistant" && entry.content?.some((part) => part.text === "QA_LOOP_WORK_DONE")), "reuse retains the earlier work reply")
  assert.ok(fixContext.some((entry) => entry.type === "user" && entry.text.includes("QA_LOOP_CHILD:fix")), JSON.stringify(fixContext).slice(0, 2000))
  writeFileSync(join(evidence, "fix-context.json"), JSON.stringify(fixContext, null, 2))
  assert.ok(fixContext.filter((entry) => entry.type === "user").every((entry) => !entry.text.includes("<iolaus-dag-inputs>")), "no stored child user message carries the inputs")
  tuiSession = fixSession
  passed("agent children get upstream results as the iolaus.dag.inputs context entry; their stored user message is only the task", { childRequests: children.length, fixSession, messageTypes: fixContext.map((entry) => entry.type) })

  const gated = await begin("raw-loop-gate", { definition: { ...definition("raw-loop-gate"), gate: true } })
  const gateInitial = JSON.parse(gated.output)
  await release()
  await until(() => holds.has(active.name), "held repair worker")
  const control = async (args) => {
    active.control = { args }
    await api("POST", `/api/session/${gated.owner}/prompt`, { text: `QA_LOOP_CONTROL:${JSON.stringify(args)}`, delivery: "queue" })
    const output = await until(() => active.control.output, `${args.action} receipt`)
    active.control = undefined
    return JSON.parse(output)
  }
  const heldGate = await control({ action: "node", run_id: gateInitial.runID, node_id: "accept" })
  assert.equal(heldGate.status, "pending")
  assert.deepEqual(heldGate.definition.dependsOn, ["review1"])
  for (const action of ["approve", "reject"]) {
    const refusal = await control({ action, run_id: gateInitial.runID, node_id: "accept" })
    assert.ok(refusal.error, JSON.stringify(refusal))
  }
  passed("raw loop shorthand gate stays pending through repair and native control refuses premature approve/reject", { runID: gateInitial.runID, gate: heldGate })
  await release()
  const gatePaused = await until(async () => {
    const run = (await snapshot(gated.owner)).runs.find((item) => item.runID === gateInitial.runID)
    return run?.status === "paused" && run
  }, "gate after passing repair review")
  assert.equal(gatePaused.nodes.find((node) => node.id === "review1").review.verdict, "pass")
  const readyGate = await control({ action: "node", run_id: gateInitial.runID, node_id: "accept" })
  assert.equal(readyGate.status, "waiting_approval")
  assert.deepEqual(readyGate.definition.dependsOn, ["review1"])
  assert.ok(!(await control({ action: "approve", run_id: gateInitial.runID, node_id: "accept", note: "QA user approves the passing repair" })).error)
  const gateDone = await control({ action: "wait", run_id: gateInitial.runID })
  assert.equal(gateDone.status, "completed")
  runs.push(gatePaused, gateDone)
  passed("raw loop shorthand gate opens only on the passing latest review and native approval completes the run", { runID: gateInitial.runID, gate: readyGate })

  const template = await begin("template", { template: { template: "goal-review", task: "QA_LOOP_TEMPLATE", reviewKind: "agent", reviewer: "visual-engineering", executor: "visual-engineering", gate: false } })
  const templateInitial = JSON.parse(template.output)
  await release()
  const templateRun = await finish(template.owner, templateInitial.runID, "completed")
  const review = templateRun.nodes.find((node) => node.id === "review")
  assert.equal(review.kind, "agent")
  assert.ok(review.sessionID.startsWith("ses_"), JSON.stringify(review))
  const child = (await api("GET", `/api/session/${review.sessionID}`)).data
  assert.equal(child.metadata.iolaus_dag_node, "review")
  assert.equal(child.metadata.iolaus_dag_run, templateInitial.runID)
  passed("goal-review reviewKind agent opens a real reviewer child session, not judge execution", { sessionID: review.sessionID })

  for (const [name, args] of [
    ["invalid-loop", { definition: definition("invalid", 4) }],
    ["invalid-template", { template: { template: "goal-review", task: "invalid", iterations: 4 } }],
  ]) {
    const refused = await begin(name, args)
    await api("POST", `/api/experimental/session/${refused.owner}/wait`)
    assert.match(refused.output, /1 to 3|<=\s*3|maximum[^\n]*3|less than or equal to 3/i)
    assert.equal((await snapshot(refused.owner)).runs.length, 0)
    passed(`${name} with four rounds is refused before storing a run`, { output: refused.output })
  }

  const exhausted = await begin("exhausted", { definition: definition("exhausted", 2) })
  const exhaustedInitial = JSON.parse(exhausted.output)
  await release()
  const failed = await finish(exhausted.owner, exhaustedInitial.runID, "failed")
  assert.ok(failed.nodes.every((node) => node.status === "completed"))
  assert.deepEqual(traces(failed.runID).filter((entry) => ["iolaus.dag.loop.exhausted", "iolaus.dag.run.failed", "iolaus.dag.run.completed"].includes(entry.event)).map((entry) => entry.event), ["iolaus.dag.loop.exhausted", "iolaus.dag.run.failed"])
  assert.match(active.woke, /2-round limit without passing \(review node review1\)/)
  assert.match(active.woke, /Stop patching and do NOT launch another fix loop/)
  assert.match(active.woke, /root cause and alternative paths/)
  passed("two failed review rounds fail the run, emit exhaustion then failure, and wake owner to rethink once", { runID: failed.runID, notice: active.woke })

  for (const name of ["judge-stop", "judge-continue"]) {
    const started = await begin(name, { definition: definition(name) })
    const initial = JSON.parse(started.output)
    await release()
    const stopped = await finish(started.owner, initial.runID, "failed")
    const continued = name === "judge-continue"
    assert.deepEqual(stopped.nodes.map((node) => node.id), ["work", "review", "work1", "review1", "review-judge", ...(continued ? ["work2", "review2"] : [])])
    const judge = stopped.nodes.find((node) => node.id === "review-judge")
    assert.equal(judge.kind, "judge")
    assert.equal(judge.review, undefined)
    assert.ok(judge.sessionID.startsWith("judge:"), JSON.stringify(judge))
    const terminal = traces(stopped.runID).filter((entry) => ["iolaus.dag.loop.exhausted", "iolaus.dag.run.failed", "iolaus.dag.run.completed"].includes(entry.event))
    assert.deepEqual(terminal.map((entry) => entry.event), ["iolaus.dag.loop.exhausted", "iolaus.dag.run.failed"])
    const storedEvents = JSON.parse(execFileSync("sqlite3", ["-readonly", "-json", join(iolaus, "iolaus.db"), `SELECT event_type, node_id, payload_json FROM dag_events WHERE run_id = '${stopped.runID.replaceAll("'", "''")}' ORDER BY sequence`], { encoding: "utf8" })).map((event) => ({ type: event.event_type, nodeID: event.node_id, payload: event.payload_json ? JSON.parse(event.payload_json) : null }))
    events.push({ runID: stopped.runID, events: storedEvents })
    const exhausted = storedEvents.find((event) => event.type === "loop.exhausted")
    assert.equal(exhausted.payload.stopReason, continued ? "max_rounds" : "judge_stopped")
    assert.equal(exhausted.payload.rounds, continued ? 3 : 2)
    assert.equal(exhausted.payload.maxRounds, 3)
    assert.match(active.woke, continued ? /3-round limit without passing \(review node review2\)/ : /continuation judge review-judge decided NOT to enter round 3 of 3/)
    assert.match(active.woke, /Stop patching and do NOT launch another fix loop/)
    if (continued) {
      assert.deepEqual(stopped.nodes.find((node) => node.id === "work2").dependsOn, ["review-judge"])
      assert.ok(requests.some((request) => request.scenario === name && request.marker === "fix" && request.guidanceReceived && !request.guidanceInTask), "round three fix receives judge guidance through its inputs entry")
    }
    passed(continued ? "CONTINUE enters final round with guidance; FAIL hard stops at 3/3 and wakes once" : "STOP terminates at 2/3 with no final round and one judge-stopped rethink wake", { runID: stopped.runID, judgeExecution: judge.sessionID, notice: active.woke })
  }

  const processTable = execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number))
  const pids = [server.pid]
  for (const parent of pids) for (const [pid, ppid] of processTable) if (ppid === parent) pids.push(pid)
  const files = execFileSync("lsof", ["-Fn", "-p", pids.join(",")], { encoding: "utf8" })
  const databases = files.split("\n").filter((line) => /^n.*\.db(?:-(?:wal|shm))?$/.test(line)).map((line) => line.slice(1))
  assert.ok(databases.includes(join(env.XDG_DATA_HOME, "opencode/opencode.db")))
  assert.ok(databases.includes(join(iolaus, "iolaus.db")))
  assert.ok(databases.every((path) => path.startsWith(`${sandbox}/`)))
  assert.deepEqual(hostState(), before)
  assert.deepEqual(errors, [])
  passed("all opened host/plugin databases are sandbox-local and real host configuration is unchanged", { databases: [...new Set(databases.map((path) => relative(sandbox, path)))].sort(), pids })
} catch (error) { failure = String(error.stack ?? error) }
finally {
  for (const release of holds.values()) release()
  const signal = (name) => {
    if (!server?.pid) return false
    try { process.kill(-server.pid, name); return true } catch (error) { if (error.code !== "ESRCH") throw error; return false }
  }
  try {
    signal("SIGTERM")
    if (server?.pid) {
      const watchdog = setTimeout(() => signal("SIGKILL"), 5000)
      let deadline
      try { await Promise.race([exited, new Promise((_, reject) => {
        deadline = setTimeout(() => reject(new Error("server cleanup timed out")), 10000)
      })]) } finally { clearTimeout(watchdog); clearTimeout(deadline) }
    }
    signal("SIGKILL")
    cleanup.processGone = await until(() => !signal(0), "process group cleanup", 5000)
  } catch (error) { failure ??= String(error.stack ?? error) }
  // The fix child's transcript, rendered by the real TUI against the stopped server's sandbox database.
  if (!failure && tuiSession) {
    const tmux = (...args) => spawnSync("tmux", ["-S", join(sandbox, "tmux.sock"), ...args], { env: qaEnv, encoding: "utf8" })
    const screen = () => tmux("capture-pane", "-p", "-t", "qa:0.0").stdout ?? ""
    let tree = []
    try {
      tmux("new-session", "-d", "-s", "qa", "-x", "160", "-y", "45", "-c", qaProject, `${binary} --standalone --session ${tuiSession}`)
      const pane = Number(tmux("display-message", "-p", "-t", "qa:0.0", "#{pane_pid}").stdout.trim())
      await until(() => screen().includes("QA_LOOP_FIX_DONE"), "fix child transcript in the TUI", 30000)
      await sleep(1000)
      const rendered = screen()
      writeFileSync(join(evidence, "tui-fix-child.txt"), rendered)
      tree = [pane]
      const table = execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number))
      for (const parent of tree) for (const [pid, ppid] of table) if (ppid === parent) tree.push(pid)
      assert.ok(rendered.includes("QA_LOOP_CHILD:fix"), "the task is shown")
      assert.ok(!rendered.includes("iolaus-dag-inputs"), "the TUI must not expose the bound inputs block")
      tmux("send-keys", "-t", "qa:0.0", "Home")
      await sleep(500)
      tmux("send-keys", "-t", "qa:0.0", "PageUp", "PageUp", "PageUp")
      await until(() => screen().includes("QA_LOOP_WORK_DONE"), "earlier work reply in reused session scrollback", 5000)
      writeFileSync(join(evidence, "tui-earlier-work.txt"), screen())
      passed("the real TUI preserves earlier work and shows the new fix task/reply without exposing bound review inputs", { sessionID: tuiSession })
    } catch (error) { failure = String(error.stack ?? error) }
    tmux("kill-server")
    const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
    try { cleanup.tuiGone = await until(() => tree.every((pid) => !alive(pid)), "TUI process cleanup", 5000) }
    catch { for (const pid of tree) if (alive(pid)) process.kill(pid, "SIGKILL"); cleanup.tuiGone = tree.every((pid) => !alive(pid)) }
  }
  if (inputsSample) writeFileSync(join(evidence, "child-inputs-context.txt"), `${inputsSample}\n`)
  mock.closeAllConnections()
  if (mock.listening) await new Promise((done) => mock.close(done))
  cleanup.mockClosed = !mock.listening
  if (sandbox && existsSync(join(sandbox, "trace.ndjson"))) cpSync(join(sandbox, "trace.ndjson"), join(evidence, "trace.ndjson"))
  if (sandbox) rmSync(sandbox, { recursive: true, force: true })
  cleanup.sandboxRemoved = !sandbox || !existsSync(sandbox)
}
if (!Object.values(cleanup).every(Boolean)) failure ??= "sandbox cleanup failed"
const receipt = { verdict: failure ? "FAIL" : "PASS", version, checks, requestCount: requests.length, cleanup, failure, errors }
writeFileSync(join(evidence, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n")
writeFileSync(join(evidence, "runs.json"), JSON.stringify(runs, null, 2) + "\n")
writeFileSync(join(evidence, "notices.json"), JSON.stringify(notices, null, 2) + "\n")
writeFileSync(join(evidence, "events.json"), JSON.stringify(events, null, 2) + "\n")
writeFileSync(join(evidence, "requests.json"), JSON.stringify(requests, null, 2) + "\n")
console.log(JSON.stringify({ ...receipt, checks: checks.length }, null, 2))
process.exitCode = failure ? 1 : 0
