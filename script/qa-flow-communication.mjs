import assert from "node:assert/strict"
import { flowCommand } from "./qa-flow-command.mjs"
import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import http from "node:http"
import { homedir, tmpdir } from "node:os"
import { join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const evidence = resolve(process.argv[2] ?? join(root, ".iolaus/evidence/opencode-2.4/flow-communication"))
assert.ok(relative(root, evidence).startsWith(".iolaus/evidence/") || evidence.startsWith(join(realpathSync(tmpdir()), "opencode", "qa-m5-")))
mkdirSync(evidence, { recursive: true })
const binary = process.env.QA_OPENCODE_BIN ?? "/opt/homebrew/bin/opencode"
const model = "openai/gpt-5.5"
const ownerAnswer = "QA_OWNER_BLUE"
const userAnswer = "QA_USER_GREEN"
const questionText = "Which QA color should I use?"
const gateText = "QA_GATE: user decision required"
const fixture = "QA_WORKTREE_READ_OK"
const readFixture = { name: "read", args: { path: "fixture.txt" } }
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const checks = [], requests = [], errors = [], holds = new Map(), seenNotices = new Set()
let activePlan, compactPhase
const hostState = () => [".iolaus/iolaus.json", ".config/opencode/opencode.json", ".config/opencode/opencode.jsonc", ".config/opencode/cli.json"].map((path) => {
  const file = join(homedir(), path)
  return existsSync(file) ? createHash("sha256").update(readFileSync(file)).digest("hex") : "absent"
})
const before = hostState()
const until = async (read, label, timeout = 30000) => {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) { const value = await read(); if (value) return value; await sleep(40) }
  throw new Error(`timed out: ${label}`)
}
const passed = (name, detail = {}) => checks.push({ name, verdict: "PASS", ...detail })
const flowCall = (action, args) => (flowCommand({ action, ...args }))
const node = (id, marker, dependencies = []) => ({ id, title: id, agent: "visual-engineering", model, prompt: `QA_CHILD:${marker}`, dependsOn: dependencies })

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
    const tools = (body.tools ?? []).map((tool) => tool.name ?? tool.function?.name)
    const users = input.filter((entry) => entry.role === "user").map((entry) => entry.content.map((part) => part.text).join("\n"))
    const system = [body.instructions ?? "", ...input.filter((entry) => ["system", "developer"].includes(entry.role)).map((entry) =>
      typeof entry.content === "string" ? entry.content : entry.content.map((part) => part.text).join("\n"))].join("\n")
    const outputs = input.filter((entry) => /^(function|custom_tool)_call_output$/.test(entry.type ?? "")).map((entry) => entry.output)
    const marker = users[0]?.match(/QA_CHILD:([a-z-]+)/)?.[1]
    const owner = users[0]?.includes("QA_COMM_OWNER") && !users[0].includes("Here is the first message")
    const notice = owner && [...users].reverse().find((text) => /^Iolaus Flow notice /.test(text))
    const noticeID = notice && /^Iolaus Flow notice (\S+):/.exec(notice)?.[1]
    const record = { owner, marker, tools, system, outputs, users, noticeID }
    requests.push(record)
    assert.ok(requests.length < 150, "unexpected provider loop")
    const reply = (text, call) => stream(response, `qa_${requests.indexOf(record)}`, text, call)
    if (owner) {
      const plan = activePlan
      const command = users.at(-1)?.match(/QA_COMM_COMMAND:([a-z-]+)/)?.[1]
      if (plan && command === plan.name && !plan.sent) { plan.sent = true; return reply("", plan.call) }
      if (plan && command === plan.name && !plan.output && outputs.length) plan.output = outputs.at(-1)
      if (noticeID && !seenNotices.has(noticeID)) {
        seenNotices.add(noticeID)
        const runID = /\(([\da-f-]+)\)\./.exec(notice)?.[1]
        if (notice.includes("The run completed") || notice.includes("The run failed")) {
          record.followup = "snapshot"
          return reply("", flowCall("snapshot", { run_id: runID }))
        }
        if (notice.includes(gateText)) return reply("QA_GATE_PRESENTED_TO_USER")
        if (notice.includes(questionText) && notice.includes('"owner question"')) {
          const questionID = /asks question ([\da-f-]+):/.exec(notice)?.[1]
          record.followup = "reply"
          await new Promise((done) => holds.set("owner-answer", done))
          return reply("", flowCall("reply", { run_id: runID, node_id: "work", question_id: questionID, answer: ownerAnswer }))
        }
      }
      return reply("QA_OWNER_IDLE")
    }
    if (users[0]?.includes("Here is the first message")) return reply("QA_TITLE")
    const wire = JSON.stringify(input)
    record.compaction = `${system}\n${wire}`.includes("You MUST use this format for your response")
    record.compactSummary = wire.match(/QA_COMPACT_SUMMARY_(?:INITIAL|REPLY)/)?.[0]
    if (marker === "compact" || wire.includes("QA_COMPACT_SUMMARY")) {
      const answered = users.some((text) => text.includes(userAnswer))
      const afterReply = wire.includes("QA_COMPACT_SUMMARY_REPLY")
      if (record.compaction) {
        return reply(`## Objective\n- ${answered ? "QA_COMPACT_SUMMARY_REPLY" : "QA_COMPACT_SUMMARY_INITIAL"}`)
      }
      if (afterReply) {
        assert.ok(tools.includes("read") && tools.includes("iolaus_ask") && !tools.includes("question"), "delivered reply lost its tools after compaction")
        return outputs.some((output) => output.includes(fixture)) ? reply("QA_POST_COMPACTION_RESULT") : reply("", readFixture)
      }
      if (answered) {
        assert.equal(compactPhase, "initial-parked", "expected the exact reply marker to be compacted before the next model step")
        compactPhase = "reply-started"
        await new Promise((done) => holds.set("compact-reply", done))
        return reply("", readFixture)
      }
      if (wire.includes("QA_COMPACT_SUMMARY_INITIAL")) {
        compactPhase = "initial-parked"
        return tools.length ? reply("", { name: "iolaus_ask", args: { question: questionText } }) : reply("QA_COMPACT_PARKED")
      }
      if (compactPhase) return reply("QA_UNEXPECTED_COMPACTION_REPLAY")
      compactPhase = "initial-started"
      await new Promise((done) => holds.set("compact-initial", done))
      return reply("", readFixture)
    }
    if (!marker) return reply("QA_TITLE")
    if (marker === "restart") {
      if (users.some(text => text.includes("QA_RESTART_STEER"))) return reply("QA_RESUMED_WITH_STEER")
      if (!requests.slice(0, -1).some(item => item.marker === marker)) {
        await new Promise(done => holds.set(marker, done))
      }
      return reply("QA_BEFORE_STEER")
    }
    if (marker === "worktree") {
      const answered = users.some((text) => text.includes(userAnswer))
      if (answered) return reply("QA_WORKTREE_RESUMED")
      if (outputs.some((output) => output.includes('"status":"recorded"'))) return reply("QA_WORKTREE_PARKED")
      if (outputs.length) {
        assert.ok(outputs.some((output) => output.includes(fixture)), JSON.stringify(outputs))
        assert.ok(tools.includes("iolaus_ask") && !tools.includes("question"))
        return reply("", { name: "iolaus_ask", args: { question: questionText } })
      }
      await new Promise((done) => holds.set(marker, done))
      return reply("", readFixture)
    }
    if (["complete", "failure", "cancel", "gate"].includes(marker)) {
      await new Promise((done) => holds.set(marker, done))
      if (marker === "failure") return response.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "QA intentional provider failure", code: "invalid_api_key" } }))
      return reply("QA_WORK_DONE")
    }
    if (marker === "permission") return outputs.length ? reply(`QA_PERMISSION_DONE ${outputs.at(-1)}`) : reply("", { name: "shell", args: { command: "printf QA_PERMISSION_EFFECT", description: "QA permission test" } })
    if (marker === "downstream") {
      const inputs = system.match(/<context key="iolaus\.dag\.inputs">\n<iolaus-dag-inputs>\[[\s\S]*?<\/iolaus-dag-inputs>\n<\/context>/)?.[0]
      assert.ok(!users[0].includes("<iolaus-dag-inputs>"), "upstream inputs must not be part of the task")
      return reply(inputs?.includes("QA_ANSWERED") ? "QA_DOWNSTREAM_DONE" : "QA_DOWNSTREAM_MISSING_INPUT")
    }
    if (marker === "ask-owner" || marker === "ask-user") {
      const answer = users.find((text) => text.includes("<iolaus-input-reply")) ?? users.find((text) => text.includes(ownerAnswer) || text.includes(userAnswer))
      if (answer) return reply(`QA_ANSWERED ${answer.includes(ownerAnswer) ? ownerAnswer : userAnswer} HISTORY=${outputs.some((output) => output.includes('"status":"recorded"'))}`)
      if (!outputs.length && tools.includes("iolaus_ask")) {
        if (marker === "ask-owner") await new Promise((done) => holds.set(marker, done))
        return reply("", { name: "iolaus_ask", args: { question: questionText } })
      }
      return reply("QA_DRAINED_FOR_QUESTION")
    }
    throw new Error(`unhandled marker ${marker}`)
  } catch (error) { errors.push(String(error.stack ?? error)); response.writeHead(500).end() }
})

let sandbox, server, exited, version, failure
const cleanup = { sandboxRemoved: false, processGone: false, mockClosed: false }
try {
  sandbox = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-communication-qa-")))
  const home = join(sandbox, "home"), project = join(sandbox, "project"), config = join(sandbox, "config"), iolaus = join(home, ".iolaus"), plugin = join(sandbox, "plugin")
  const worktree = join(sandbox, "worktree"), tracePath = join(sandbox, "trace.ndjson")
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: sandbox, IOLAUS_HOME: iolaus,
    XDG_CONFIG_HOME: config, XDG_DATA_HOME: join(sandbox, "data"), XDG_CACHE_HOME: join(sandbox, "cache"), XDG_STATE_HOME: join(sandbox, "state"),
    OPENCODE_TEST_HOME: home, OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1", IOLAUS_TRACE: tracePath }
  for (const path of [home, project, join(config, "opencode"), iolaus, plugin]) mkdirSync(path, { recursive: true })
  const git = (...args) => execFileSync("git", args, { cwd: project, env, stdio: "ignore" })
  git("init", "-q")
  writeFileSync(join(project, "fixture.txt"), `${fixture}\n`)
  git("add", "fixture.txt")
  git("-c", "user.name=QA", "-c", "user.email=qa@example.invalid", "commit", "-qm", "Sandbox fixture")
  git("worktree", "add", "--detach", worktree)
  cpSync(join(root, "dist"), join(plugin, "dist"), { recursive: true })
  symlinkSync(join(root, "node_modules"), join(plugin, "node_modules"), "dir")
  writeFileSync(join(plugin, "package.json"), JSON.stringify({ name: "opencode-iolaus", type: "module", main: "./dist/index.js" }))
  mock.listen(0, "127.0.0.1"); await once(mock, "listening")
  writeFileSync(join(iolaus, "iolaus.json"), JSON.stringify({ mcps: [], gh: false, astGrep: false, verify: false,
    models: { agents: { sisyphus: model }, categories: { "visual-engineering": model } } }))
  writeFileSync(join(config, "opencode/opencode.json"), JSON.stringify({ plugins: [{ package: join(plugin, "dist") }], model, default_agent: "build",
    permissions: [{ action: "*", resource: "*", effect: "allow" }, { action: "shell", resource: "*", effect: "ask" }],
    provider: { openai: { options: { apiKey: "mock", baseURL: `http://127.0.0.1:${mock.address().port}/v1` }, models: { "gpt-5.5": { tool_call: true, limit: { context: 200000, output: 8192 } } } } } }))
  version = execFileSync(binary, ["--version"], { env, cwd: project, encoding: "utf8" }).trim()
  const sdk = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).devDependencies["@opencode/plugin"]
  const hostVersion = version.match(/(\d+)\.(\d+)\.(\d+)/)?.[0]
  assert.ok(hostVersion, `no version in: ${version}`)
  const [host, pin] = [hostVersion, sdk].map((value) => value.split(".").map(Number))
  assert.equal(host[0], pin[0])
  assert.ok(host[1] > pin[1] || (host[1] === pin[1] && host[2] >= pin[2]), `host ${hostVersion} is older than ${sdk}`)
  async function startServer() {
    // Only a managed service resumes suspended sessions. Use the private XDG
    // registration, and refuse to contact any other process (including stale PIDs).
    const file = join(env.XDG_STATE_HOME, "opencode/service.json")
    let startupError
    server = spawn(binary, ["serve", "--service", "--hostname", "127.0.0.1", "--port", "0"], { cwd: project, env, detached: true, stdio: "ignore" })
    exited = new Promise((done) => { server.once("exit", done); server.once("error", (error) => { startupError = error; done() }) })
    return until(() => {
      if (startupError) throw startupError
      assert.equal(server.exitCode, null, "QA service exited before registration")
      if (!existsSync(file)) return
      const { pid, url, password } = JSON.parse(readFileSync(file, "utf8"))
      if (pid !== server.pid) return
      assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/)
      assert.ok(password)
      return { base: url, password }
    }, "isolated service registration")
  }
  let endpoint = await startServer()
  const api = async (method, path, body, timeout = 35000) => {
    const { base, password } = endpoint
    const response = await fetch(`${base}${path}`, { method, signal: AbortSignal.timeout(timeout), headers: { "content-type": "application/json", authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` }, ...(body ? { body: JSON.stringify(body) } : {}) })
      .catch((error) => { throw new Error(`${method} ${path}: ${error.message}`, { cause: error }) })
    const text = await response.text()
    assert.ok(response.ok, `${method} ${path} ${response.status}: ${text}`)
    return text ? JSON.parse(text) : undefined
  }
  // The registration is published before the managed restart sweep finishes.
  const ready = () => until(async () => {
    try {
      const plugins = (await api("GET", `/api/plugin?location[directory]=${encodeURIComponent(project)}`)).data
      return plugins.some(p => p.id === "iolaus" && p.state.status === "active")
    } catch (error) {
      if (String(error).includes("service_starting")) return false
      throw error
    }
  }, "active Iolaus after service startup")
  await ready()
  const owner = (await api("POST", "/api/session", { agent: "sisyphus", model: { providerID: "openai", id: "gpt-5.5" }, location: { directory: project } })).data.id
  const wait = (id = owner) => api("POST", `/api/experimental/session/${id}/wait`)
  const context = async (id = owner) => (await api("GET", `/api/session/${id}/context`)).data
  const inbox = async () => (await api("GET", `/api/session/${owner}/inbox`)).data
  const userPrompt = (text) => api("POST", `/api/session/${owner}/prompt`, { text, delivery: "queue" })
  const rpc = (method, input) => api("POST", `/api/rpc/iolaus-dag/${method}?location[directory]=${encodeURIComponent(project)}`, { input: { sessionID: owner, ...input } })
  const view = async (runID) => (await rpc("snapshot")).output.runs.find((run) => run.runID === runID)
  const status = (runID, expected) => until(async () => { const run = await view(runID); return run?.status === expected && run }, `${runID} ${expected}`)
  const action = (run, name, input = {}) => rpc("action", { action: name, runID: run.runID, generation: run.generation, ...input })
  const reload = async () => {
    await api("POST", `/api/location/reload?location[directory]=${encodeURIComponent(project)}`)
    await ready()
  }
  const restart = async () => {
    // Crash only this detached QA process group, retaining its HOME and both databases.
    const group = -server.pid
    process.kill(group, "SIGKILL")
    await exited
    await until(() => {
      try { process.kill(group, 0); return false } catch (error) { if (error.code === "ESRCH") return true; throw error }
    }, "previous QA process group gone", 5000)
    endpoint = await startServer()
    await ready()
  }
  const create = async (key, name, nodes, ultrawork = false, directory) => {
    const workers = ultrawork ? nodes.map((item) => ({ ...item, prompt: `<iolaus-mode:ultrawork>\n<iolaus-dag-child>\n${item.prompt}` })) : nodes
    const plan = { name: key, call: flowCall("create", { definition: { name, nodes: workers, directory } }) }
    activePlan = plan
    await userPrompt(`${ultrawork ? "/ultrawork " : ""}QA_COMM_COMMAND:${key}`)
    const result = JSON.parse(await until(() => plan.output, `${name} create receipt`))
    // The owner is not awaited here: while the flow runs its session is held working, so it does not go idle.
    assert.ok(result.runID, JSON.stringify(result))
    return result.runID
  }
  const traced = (event) => (existsSync(tracePath) ? readFileSync(tracePath, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [])
    .filter((entry) => entry.event === event && entry.sessionID === owner)
  const working = async () => { const { time } = (await api("GET", `/api/session/${owner}`)).data; return (time.busy ?? 0) > (time.idle ?? 0) }
  const ownerCount = () => requests.filter((entry) => entry.owner).length
  const noticeMessages = async (runID, pattern) => (await context()).filter((entry) => entry.type === "synthetic" && entry.metadata?.iolaus_dag_run === runID && pattern.test(entry.text))
  const woke = async (runID, pattern, awaitIdle = true) => {
    const notice = await until(async () => (await noticeMessages(runID, pattern))[0], `notice ${pattern}`)
    const record = await until(() => requests.find((entry) => entry.noticeID === notice.metadata.iolaus_flow_notice), `provider received ${pattern}`)
    if (awaitIdle) await wait()
    return { notice, record }
  }
  const release = async (key) => { (await until(() => holds.get(key), `held provider request ${key}`))(); holds.delete(key) }
  const assertQuiet = async (count) => { await sleep(350); assert.equal(ownerCount(), count, "owner unexpectedly woke") }

  await userPrompt("QA_COMM_OWNER"); await wait()
  const catalog = requests.find((entry) => entry.owner)?.tools ?? []
  assert.ok(catalog.includes("question") && !catalog.includes("iolaus_ask"), JSON.stringify(catalog))
  passed("owner catalog keeps native question and hides iolaus_ask")

  const complete = await create("complete", "completion", [node("work", "complete")])
  await until(() => traced("iolaus.flow.hold").length === 1, "owner held while its flow runs")
  assert.ok(await working(), "the owner must report working while its flow runs")
  await assert.rejects(api("POST", `/api/experimental/session/${owner}/wait`, undefined, 1500), /timeout|aborted/i, "a held owner must not go idle")
  const heldCount = ownerCount()
  await api("POST", `/api/session/${owner}/prompt`, { text: "QA_USER_PING" })
  await until(() => ownerCount() > heldCount, "the user's message is answered while the flow runs")
  await until(() => traced("iolaus.flow.hold").length === 2, "the hold resumes after the user is answered")
  assert.deepEqual(traced("iolaus.flow.released").map((entry) => entry.reason), ["input"])
  assert.ok(await working(), "the owner must be working again after answering the user")
  assert.equal((await view(complete)).status, "running", "answering the user must not disturb the flow")
  passed("owner stays working while its flow runs; a user message is answered at once and the hold resumes")
  const completeCount = ownerCount()
  await release("complete"); await status(complete, "completed")
  const completion = await woke(complete, /The run completed/)
  assert.equal(completion.record.followup, "snapshot")
  const completionOutput = requests.filter((entry) => entry.noticeID === completion.record.noticeID).at(-1).outputs.at(-1)
  assert.match(completionOutput, /QA_WORK_DONE/)
  assert.ok(JSON.parse(completionOutput).notices.some((notice) => notice.messageID === completion.notice.id && notice.resume))
  assert.ok(ownerCount() > completeCount)
  assert.equal(traced("iolaus.flow.released").at(-1).reason, "settled")
  assert.ok(!(await working()), "the owner must go idle once its flow has settled and been reported")
  const afterComplete = ownerCount(); await reload(); await assertQuiet(afterComplete)
  assert.deepEqual((await noticeMessages(complete, /The run completed/)).map((notice) => notice.id), [completion.notice.id])
  passed("idle owner inspects committed completion; reload neither redelivers nor wakes again")

  const failed = await create("failure", "failure", [node("work", "failure")])
  const failureCount = ownerCount()
  await release("failure"); await status(failed, "failed")
  assert.equal((await woke(failed, /The run failed/)).record.followup, "snapshot")
  assert.ok(ownerCount() > failureCount)
  passed("provider failure wakes the idle owner to inspect failure")

  const holdsBeforeCancel = traced("iolaus.flow.hold").length
  const cancelled = await create("cancel", "silent cancellation", [node("work", "cancel")])
  await until(() => holds.has("cancel"), "running cancellation child")
  await until(() => traced("iolaus.flow.hold").length > holdsBeforeCancel, "owner held before silent cancellation")
  const cancelCount = ownerCount()
  await action(await view(cancelled), "cancel"); await release("cancel"); await status(cancelled, "cancelled")
  const silent = await until(async () => (await inbox()).find((item) => item.payload?.metadata?.iolaus_dag_run === cancelled), "queued cancellation")
  assert.equal(silent.delivery, "queue")
  await assertQuiet(cancelCount); await reload(); await assertQuiet(cancelCount)
  await restart(); await assertQuiet(cancelCount)
  assert.equal((await inbox()).filter((item) => item.id === silent.id).length, 1)
  passed("cancellation remains queued once without waking the owner across reload and process restart")

  const gate = await create("gate", "approval", [node("work", "gate"), { id: "approve", kind: "gate", title: "approve", prompt: gateText, dependsOn: ["work"] }, node("tail", "downstream", ["approve"])])
  await release("gate")
  const approval = await status(gate, "paused")
  const gateWake = await woke(gate, /waiting for the user's decision/)
  assert.match(gateWake.notice.text, /native approval form.*concise summary.*Do not ask a duplicate question/)
  assert.ok((await context()).some((entry) => entry.content?.some?.((part) => part.text === "QA_GATE_PRESENTED_TO_USER")))
  assert.equal((await view(gate)).nodes.find((entry) => entry.id === "approve").status, "waiting_approval")
  assert.equal((await view(gate)).nodes.find((entry) => entry.id === "tail").status, "pending")
  const forms = async () => (await api("GET", `/api/session/${owner}/form`)).data
  const gateForms = async (runID) => (await forms()).filter((form) => form.metadata?.iolaus_gate_form === true && form.metadata.iolaus_dag_run === runID)
  const pendingForm = async (runID) => until(async () => (await gateForms(runID))[0], "native gate form")
  const nativeForm = await pendingForm(gate)
  assert.match(nativeForm.id, /^frm_iolaus_gate_[a-f0-9]{32}$/)
  assert.deepEqual(nativeForm.metadata, { iolaus_gate_form: true, iolaus_dag_run: gate, iolaus_dag_node: "approve", iolaus_dag_generation: approval.generation, iolaus_dag_attempt: 1 })
  assert.deepEqual(nativeForm.fields, [
    { key: "decision", type: "string", required: true, title: "Decision", description: gateText, custom: false,
      options: [{ value: "approve", label: "Approve", description: "Approve this gate and continue the Flow" }, { value: "reject", label: "Reject", description: "Reject this gate and stop downstream nodes" }] },
    { key: "note", type: "string", required: false, title: "Note (optional)", description: "Optional approval or rejection reason passed to the Flow", placeholder: "Optional note...", maxLength: 4000 },
  ])
  assert.ok((await view(gate)).nodes.every((entry) => !entry.hostPrompts?.some((prompt) => prompt.id === nativeForm.id)))
  await assert.rejects(api("POST", `/api/session/${owner}/form/${nativeForm.id}/reply`, { answer: { decision: "invalid" } }), /400/)
  await reload()
  assert.deepEqual((await gateForms(gate)).map((form) => form.id), [nativeForm.id])
  const beforeRestart = requests.length
  await restart()
  const rebound = (await rpc("detail", { runID: gate })).output.runs[0]
  assert.equal(rebound.status, "paused")
  assert.equal(rebound.nodes.find(n => n.id === "approve").nativeGatePending, true)
  assert.deepEqual((await gateForms(gate)).map(form => form.id), [nativeForm.id])
  assert.deepEqual((await noticeMessages(gate, /waiting for the user's decision/)).map(n => n.id), [gateWake.notice.id])
  assert.equal(requests.length, beforeRestart, "restart replayed the owner or a settled child")
  passed("process restart restores the paused Flow with one gate, no extra wake and no child replay")
  await api("POST", `/api/session/${owner}/form/${nativeForm.id}/reply`, { answer: { decision: "approve", note: "QA_FORM_APPROVED" } })
  const approved = await status(gate, "completed")
  assert.equal(approved.nodes.find((entry) => entry.id === "tail").status, "completed")
  assert.match(approved.nodes.find((entry) => entry.id === "approve").result, /QA_FORM_APPROVED/)
  await woke(gate, /The run completed/)
  assert.equal((await gateForms(gate)).length, 0)
  passed("native gate Form.Info and deterministic ID accepted; invalid answer rejected; reload preserves exactly one form; native approval resumes downstream without an owner tool call", { formID: nativeForm.id })

  const live = await create("restart", "queued steering across restart", [node("work", "restart")])
  await until(() => holds.has("restart"), "in-flight child request")
  const childID = (await view(live)).nodes[0].sessionID
  const steering = { name: "steer", call: flowCall("steer", {
    run_id: live, node_id: "work", request_id: "restart-once", text: "QA_RESTART_STEER",
  }) }
  activePlan = steering
  await userPrompt("QA_COMM_COMMAND:steer")
  const admission = JSON.parse(await until(() => steering.output, "steering receipt"))
  assert.equal(admission.state, "admitted")
  assert.ok((await api("GET", `/api/session/${childID}/inbox`)).data.some(item => item.id === admission.messageID))
  await restart()
  await release("restart")
  const resumed = await until(async () => {
    const run = await view(live)
    return ["failed", "completed"].includes(run.status) && run
  }, "steered child settlement after crash")
  assert.equal(resumed.status, "completed", resumed.nodes[0].error)
  assert.equal(resumed.nodes[0].sessionID, childID)
  assert.equal(resumed.nodes[0].attempt, 1)
  assert.match(resumed.nodes[0].result, /QA_RESUMED_WITH_STEER/)
  const history = await context(childID)
  assert.equal(history.filter(item => item.id === admission.messageID).length, 1)
  assert.equal(history.filter(item => item.type === "user").length, 1)
  await woke(live, /The run completed/)
  assert.equal(await working(), false)
  passed("a queued steer survives a process crash exactly once in the original child and the owner returns to idle")

  const rejectedGate = await create("gate-reject", "RPC rejected gate", [{ id: "approve", kind: "gate", prompt: gateText }, node("tail", "downstream", ["approve"])])
  const rejectedForm = await pendingForm(rejectedGate)
  await woke(rejectedGate, /waiting for the user's decision/)
  await action(await view(rejectedGate), "reject", { nodeID: "approve", note: "QA explicit user rejection" })
  assert.equal((await status(rejectedGate, "failed")).nodes.find((entry) => entry.id === "tail").status, "blocked")
  await until(async () => (await gateForms(rejectedGate)).length === 0, "RPC rejection clears native form")
  assert.equal((await api("GET", `/api/session/${owner}/form/${rejectedForm.id}`)).data.state.status, "cancelled")
  await woke(rejectedGate, /The run failed/)
  passed("RPC rejection blocks downstream and cancels its pending native form")

  const dismissedGate = await create("gate-dismiss", "dismissed gate", [{ id: "approve", kind: "gate", prompt: gateText }])
  const dismissedForm = await pendingForm(dismissedGate)
  await woke(dismissedGate, /waiting for the user's decision/)
  await api("DELETE", `/api/session/${owner}/form/${dismissedForm.id}`)
  await until(() => readFileSync(tracePath, "utf8").includes(`"formID":"${dismissedForm.id}"`), "form cancellation observed")
  assert.equal((await view(dismissedGate)).nodes[0].status, "waiting_approval")
  assert.equal((await gateForms(dismissedGate)).length, 0)
  await action(await view(dismissedGate), "approve", { nodeID: "approve" })
  await status(dismissedGate, "completed"); await woke(dismissedGate, /The run completed/)
  passed("native dismissal leaves gate waiting; later explicit RPC approval succeeds")

  const nativeReject = await create("gate-native-reject", "native rejected gate", [{ id: "approve", kind: "gate", prompt: gateText }, node("tail", "downstream", ["approve"])])
  const rejectForm = await pendingForm(nativeReject)
  await woke(nativeReject, /waiting for the user's decision/)
  await api("POST", `/api/session/${owner}/form/${rejectForm.id}/reply`, { answer: { decision: "reject", note: "QA_FORM_REJECTED" } })
  assert.equal((await status(nativeReject, "failed")).nodes.find((entry) => entry.id === "tail").status, "blocked")
  await woke(nativeReject, /The run failed/)
  passed("native rejection blocks downstream without an owner tool call")

  const downstream = { ...node("after", "downstream", ["work"]), inputs: [{ node: "work" }] }
  const userRun = await create("user", "user question", [node("work", "ask-user"), downstream], true)
  const pendingQuestion = async (id) => until(async () => {
    const run = await view(id), work = run?.nodes.find((entry) => entry.id === "work")
    assert.ok(run?.status !== "completed" && run?.status !== "failed", `expected question, got ${JSON.stringify(work)}`)
    return work?.status === "waiting_input" && work.question?.phase === "awaiting_answer" && { run, work }
  }, "waiting_input question")
  const pending = await pendingQuestion(userRun)
  assert.equal(pending.work.question.text, questionText)
  assert.equal(pending.run.nodes.find((entry) => entry.id === "after").status, "pending")
  const childCatalog = requests.find((entry) => entry.marker === "ask-user" && entry.tools.includes("iolaus_ask"))
  assert.ok(childCatalog && !childCatalog.tools.includes("question"))
  assert.match(childCatalog.system, /<iolaus-flow-child>/)
  assert.doesNotMatch(childCatalog.system, /<iolaus-mode-dag|<ultrawork-mode>/i)
  assert.ok(requests.some((entry) => entry.owner && entry.system.includes('<iolaus-mode-dag template="ultrawork">')))
  passed("scheduled ultrawork child has iolaus_ask but no native question or parent mode")
  await woke(userRun, /Which QA color/)
  assert.match((await noticeMessages(userRun, /Which QA color/))[0].text, /prefer the native question tool \(when available\) over plain-text prose/)
  const questionWakeCount = ownerCount(); await reload(); await assertQuiet(questionWakeCount)
  const recovered = await pendingQuestion(userRun)
  assert.equal(recovered.work.sessionID, pending.work.sessionID)
  assert.equal(recovered.work.question.id, pending.work.question.id)
  const target = { nodeID: "work", questionID: pending.work.question.id }
  await action(recovered.run, "reply", { ...target, answer: userAnswer })
  await assert.rejects(action(recovered.run, "reply", { ...target, answer: "QA_LATE_CONFLICT" }), /question_already_answered/)
  await action(recovered.run, "reply", { ...target, answer: userAnswer })
  const verifyAnswer = async (id, answer, sessionID) => {
    const run = await status(id, "completed"), work = run.nodes.find((entry) => entry.id === "work")
    assert.equal(work.sessionID, sessionID)
    assert.ok(work.result.includes(`QA_ANSWERED ${answer} HISTORY=true`), work.result)
    assert.ok(run.nodes.find((entry) => entry.id === "after").result.includes("QA_DOWNSTREAM_DONE"))
    const messages = await context(sessionID)
    assert.equal(messages.filter((entry) => entry.type === "synthetic" && entry.text?.includes(answer)).length, 1)
    assert.equal(messages.filter((entry) => entry.text?.includes("QA_LATE_CONFLICT")).length, 0)
    await woke(id, /The run completed/)
  }
  await verifyAnswer(userRun, userAnswer, pending.work.sessionID)
  passed("RPC replies after waiting_input reload; same answer is idempotent, conflict loses, same child context and downstream succeed")

  const agentRun = await create("agent", "owner question", [node("work", "ask-owner"), downstream])
  await release("ask-owner")
  const ask = await woke(agentRun, /Which QA color/, false)
  assert.equal(ask.record.followup, "reply")
  const parked = await pendingQuestion(agentRun)
  assert.equal(parked.run.nodes.find((entry) => entry.id === "after").status, "pending")
  await release("owner-answer")
  await verifyAnswer(agentRun, ownerAnswer, parked.work.sessionID)
  assert.ok(requests.some((entry) => entry.noticeID === ask.record.noticeID && entry.outputs.some((output) => output.includes('"status":"accepted"'))))
  passed("question text wakes owner; its flow_control reply resumes child with prior tool history and unblocks successor")

  const compacted = await create("compact", "compacted turns", [node("work", "compact")])
  const compactChild = (await until(async () => (await view(compacted)).nodes[0].sessionID, "compaction child session"))
  const compactDuring = async (phase) => {
    await until(() => holds.has(phase), `provider before ${phase}`)
    const marker = (await context(compactChild)).find((item) => phase === "compact-initial" ? item.type === "user" : item.metadata?.iolaus_input_question)
    assert.ok(marker?.id)
    await api("POST", `/api/session/${compactChild}/compact`, {})
    await release(phase)
    return marker.id
  }
  const initialMarker = await compactDuring("compact-initial")
  const compactQuestion = await pendingQuestion(compacted).catch(async (error) => {
    console.error((await context(compactChild)).map(({ type, status, reason, summary, error }) => ({ type, status, reason, summary, error })))
    throw error
  })
  const initialWindow = await context(compactChild)
  assert.ok(initialWindow.some((item) => item.type === "compaction" && item.status === "completed"))
  assert.ok(!initialWindow.some((item) => item.id === initialMarker))
  await woke(compacted, /Which QA color/)
  passed("initial turn compaction evicts the marker; post-compaction ask is verified and parked")
  await action(compactQuestion.run, "reply", { nodeID: "work", questionID: compactQuestion.work.question.id, answer: userAnswer })
  const replyMarker = await compactDuring("compact-reply")
  const compactDone = await status(compacted, "completed")
  const replyWindow = await context(compactChild)
  assert.equal(compactDone.nodes[0].sessionID, compactChild)
  assert.match(compactDone.nodes[0].result, /QA_POST_COMPACTION_RESULT/)
  assert.ok(replyWindow.some((item) => item.type === "compaction" && item.status === "completed" && item.summary.includes("QA_COMPACT_SUMMARY_REPLY")))
  assert.ok(!replyWindow.some((item) => item.id === replyMarker))
  await woke(compacted, /The run completed/)
  passed("reply compaction evicts the exact reply marker; resumed read and result succeed in the same session")

  const foreign = await create("worktree", "child-first worktree", [node("work", "worktree")], false, worktree)
  await until(() => holds.has("worktree"), "worktree child running")
  const foreignChild = (await view(foreign)).nodes[0].sessionID
  assert.equal((await api("GET", `/api/session/${foreignChild}`)).data.location.directory, worktree)
  const locations = () => api("GET", "/api/debug/location")
  await api("DELETE", `/api/debug/location?location[directory]=${encodeURIComponent(project)}`)
  const loaded = await locations()
  assert.ok(loaded.some((entry) => entry.directory === worktree) && !loaded.some((entry) => entry.directory === project), JSON.stringify(loaded))
  await release("worktree")
  await until(() => readFileSync(tracePath, "utf8").split("\n").filter(Boolean).map(JSON.parse).find((entry) =>
    entry.event === "iolaus.dag.node.waiting_input" && entry.runID === foreign && entry.foreignChild), "SQLite question from child-first controller")
  const worktreeWake = await woke(foreign, /Which QA color/)
  const worktreeQuestion = await pendingQuestion(foreign)
  assert.equal(worktreeQuestion.work.sessionID, foreignChild)
  assert.deepEqual((await noticeMessages(foreign, /Which QA color/)).map((notice) => notice.id), [worktreeWake.notice.id])
  assert.equal((await context(foreignChild)).filter((item) => item.type === "user" && item.text.includes("QA_CHILD:worktree")).length, 1)
  await action(worktreeQuestion.run, "reply", { nodeID: "work", questionID: worktreeQuestion.work.question.id, answer: userAnswer })
  const worktreeDone = await status(foreign, "completed")
  assert.equal(worktreeDone.nodes[0].sessionID, foreignChild)
  assert.match(worktreeDone.nodes[0].result, /QA_WORKTREE_RESUMED/)
  await woke(foreign, /The run completed/)
  passed("owner location eviction leaves child first: real read, question, single owner wake, park and same-session reply all succeed")

  const permission = await create("permission", "native permission", [node("work", "permission")])
  const permissionCount = ownerCount()
  const prompt = await until(async () => (await view(permission)).nodes[0].hostPrompts?.find((entry) => entry.kind === "permission"), "native permission in DagView")
  const permissionView = await view(permission)
  assert.equal(prompt.sessionID, permissionView.nodes[0].sessionID)
  await assertQuiet(permissionCount)
  await action(permissionView, "permissionReply", { nodeID: "work", promptSessionID: prompt.sessionID, requestID: prompt.id, decision: "once" })
  const permissionDone = await status(permission, "completed")
  assert.ok(permissionDone.nodes[0].result.includes("QA_PERMISSION_EFFECT"))
  assert.equal(permissionDone.nodes[0].hostPrompts, undefined)
  await woke(permission, /The run completed/)
  assert.equal((await context()).filter((entry) => entry.metadata?.iolaus_dag_run === permission).length, 1)
  passed("native shell permission appears in DagView, stays silent, and Allow once resolves it")

  // A session moved to another worktree still owns the flow it started: the hold follows it there.
  // Counted before the flow exists: the owner can be held before `create` returns its receipt here.
  const holdsBeforeMove = traced("iolaus.flow.hold").length
  const movedRun = await create("moved", "moved owner", [node("work", "complete")])
  await until(() => traced("iolaus.flow.hold").length > holdsBeforeMove, "owner held before the move")
  await api("POST", `/api/session/${owner}/move`, { directory: worktree })
  await until(async () => (await api("GET", `/api/session/${owner}`)).data.location.directory === worktree, "owner moved to the worktree")
  const movedCount = ownerCount(), holdsAfterMove = traced("iolaus.flow.hold").length
  await api("POST", `/api/session/${owner}/prompt`, { text: "QA_USER_PING_AFTER_MOVE" })
  await until(() => ownerCount() > movedCount, "the moved owner answers the user")
  await until(() => traced("iolaus.flow.hold").length > holdsAfterMove, "the moved owner is held again after answering")
  assert.ok(await working(), "the moved owner must report working while its flow runs in the original location")
  assert.equal((await view(movedRun)).status, "running")
  await release("complete"); await status(movedRun, "completed")
  await until(() => traced("iolaus.flow.released").at(-1)?.reason === "settled", "the moved owner is released when its flow settles")
  await until(async () => !(await working()), "the moved owner goes idle after its flow settled")
  passed("an owner moved to another worktree keeps the working hold and is released when its flow settles")

  const processTable = execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number))
  const pids = [server.pid]
  for (const parent of pids) for (const [pid, ppid] of processTable) if (ppid === parent) pids.push(pid)
  const files = execFileSync("lsof", ["-Fn", "-p", pids.join(",")], { encoding: "utf8" })
  const databasePaths = files.split("\n").filter((line) => /^n.*\.db(?:-(?:wal|shm))?$/.test(line)).map((line) => line.slice(1))
  assert.ok(databasePaths.includes(join(env.XDG_DATA_HOME, "opencode/opencode.db")))
  assert.ok(databasePaths.includes(join(iolaus, "iolaus.db")))
  assert.ok(databasePaths.every((path) => path.startsWith(`${sandbox}/`)))
  assert.deepEqual(hostState(), before)
  assert.deepEqual(errors, [])
  passed("sandbox host opened only sandbox databases; real config unchanged", { databases: [...new Set(databasePaths.map((path) => relative(sandbox, path)))].sort() })
} catch (error) {
  failure = String(error.stack ?? error)
  console.error(requests.slice(-10).map(({ owner, marker, tools, compaction, compactSummary, outputs }) => ({ owner, marker, tools: tools.length, compaction, compactSummary, outputs: outputs.length })))
}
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
  mock.closeAllConnections()
  if (mock.listening) await new Promise((done) => mock.close(done))
  cleanup.mockClosed = !mock.listening
  // The plugin trace is the record of holds, wakes and recoveries; keep it with the receipt.
  if (sandbox && existsSync(join(sandbox, "trace.ndjson"))) cpSync(join(sandbox, "trace.ndjson"), join(evidence, "trace.ndjson"))
  if (sandbox) rmSync(sandbox, { recursive: true, force: true })
  cleanup.sandboxRemoved = !sandbox || !existsSync(sandbox)
}
if (!Object.values(cleanup).every(Boolean)) failure ??= "sandbox cleanup failed"
const buildHashes = Object.fromEntries(["index.js", "prompts.js", "tui.js"].map((file) => [file, createHash("sha256").update(readFileSync(join(root, "dist", file))).digest("hex")]))
const receipt = { verdict: failure ? "FAIL" : "PASS", version, command: `node script/qa-flow-communication.mjs ${relative(root, evidence)}`, buildHashes, checks, requestCount: requests.length, cleanup, failure, errors }
writeFileSync(join(evidence, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n")
console.log(JSON.stringify({ ...receipt, checks: checks.length }, null, 2))
process.exitCode = failure ? 1 : 0
