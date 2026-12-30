import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import http from "node:http"
import { tmpdir } from "node:os"
import { join, relative, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
assert.ok(process.argv[2], "usage: node script/qa-team.mjs .iolaus/evidence/team/<fresh-case>")
const evidence = resolve(process.argv[2])
assert.ok(relative(root, evidence).startsWith(".iolaus/evidence/"))
mkdirSync(evidence)
const binary = process.env.QA_OPENCODE_BIN ?? "/opt/homebrew/bin/opencode"
const model = "openai/gpt-5.5"
const ids = ["alpha", "beta"]
const goal = "QA_TEAM_EXCHANGE"
const isolatedTrees = process.argv.includes("--worktrees")
const cancelCase = process.argv.includes("--cancel")
const projectCase = process.argv.includes("--project")
const tasks = ids.map((assignee, i) => ({ id: ["first", "second"][i], title: `Check ${assignee}`, assignee }))
const checks = [], calls = [], sent = new Set()
let failure, server, sandbox, version, hash, teamID, runID, nextRun, wakeRun, completed, releaseMembers = false
const cleanup = { processGone: false, mockClosed: false, sandboxRemoved: false }

async function until(read, label, timeout = 30000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (failure) throw failure
    const value = await read()
    if (value) return value
    await sleep(60)
  }
  throw new Error(`Timeout: ${label}`)
}

let sequence = 0
function respond(res, text, name, args) {
  const id = `qa_${++sequence}`
  const send = event => res.write(`data: ${JSON.stringify(event)}\n\n`)
  res.writeHead(200, { "content-type": "text/event-stream" })
  send({ type: "response.created", response: { id, created_at: Math.floor(Date.now() / 1000), model: "gpt-5.5" } })
  const item = name ? { type: "function_call", id, call_id: id, name, arguments: "" } : { type: "message", id }
  send({ type: "response.output_item.added", output_index: 0, item })
  if (name) {
    calls.push({ id, name, ...args })
    item.arguments = JSON.stringify(args)
    item.status = "completed"
    send({ type: "response.function_call_arguments.delta", item_id: id, output_index: 0, delta: item.arguments })
  } else send({ type: "response.output_text.delta", item_id: id, output_index: 0, delta: text })
  send({ type: "response.output_item.done", output_index: 0, item })
  send({ type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } })
  res.end("data: [DONE]\n\n")
}

const received = (team, from, to) => team.messages.some(m => m.from === from && m.to === to && m.text === `hello from ${from}`)
function verifyBoard(team) {
  assert.equal(team.id, teamID)
  assert.equal(team.goal, goal)
  assert.equal(team.runs.find(r => r.runID === runID)?.status, "completed")
  for (const { id, assignee } of tasks) {
    const task = team.tasks.find(t => t.id === id)
    assert.equal(task.status, "done")
    assert.equal(task.report, `checked by ${assignee}`)
    assert.ok(received(team, assignee, ids.find(other => other !== assignee)))
  }
}

const mock = http.createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/v1/responses") return res.writeHead(404).end()
  try {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const { input, instructions, tools = [] } = JSON.parse(Buffer.concat(chunks).toString())
    const names = tools.map(t => t.name ?? t.function?.name)
    const users = JSON.stringify(input.filter(i => i.role === "user"))
    if (users.includes("Here is the first message") || !names.length) return respond(res, "QA_TITLE")
    assert.ok(sequence < 60, "provider loop")
    const memberBoundary = names.includes("team_member") ? input.findLastIndex(i => i.role === "user" && JSON.stringify(i).includes("You are team member")) : -1
    const outputs = input.slice(memberBoundary + 1).filter(i => i.type === "function_call_output")
    const step = outputs.length
    const result = step && JSON.parse(outputs.at(-1).output)
    const call = (name, args) => respond(res, "", name, args)
    if (names.includes("team_lead")) assert.ok(!names.includes("team_member"), "lead has member tool")
    if (names.includes("team_member")) {
      assert.ok(!names.includes("team_lead"), "member has lead authority")
      const memberCall = args => call("team_member", args)
      const targeted = users.includes("Read and address pending mail")
      if (targeted) {
        const system = JSON.stringify([instructions, ...input.filter(i => ["developer", "system"].includes(i.role))])
        assert.equal(system.includes("New team mail"), step === 0)
        assert.ok(!system.includes("QA_PRIVATE_MAIL"), "mail body leaked into system prompt")
      }
      if (!step) return memberCall({ action: "status" })
      const { team, member } = result
      assert.ok(ids.includes(member))
      await until(() => teamID, "lead start result")
      assert.equal(team.id, teamID)
      if (targeted) {
        assert.equal(member, "beta")
        assert.ok(team.messages.some(m => m.from === "lead" && m.text === "QA_PRIVATE_MAIL"))
        if (step === 1) return memberCall({ action: "send", to: "lead", text: "QA_PRIVATE_REPLY" })
        return respond(res, "QA_MAIL_HANDLED")
      }
      const peer = ids.find(id => id !== member)
      const followUp = team.tasks.find(t => t.id === "follow-up")
      if (followUp) {
        assert.ok(received(team, peer, member), "second wave did not inherit mail")
        if (member !== followUp.assignee) return respond(res, "QA_IDLE")
        if (step === 1) return memberCall({ action: "claim", task: followUp.id })
        if (step === 2) return memberCall({ action: "done", task: followUp.id, report: "verified both reports" })
        assert.equal(followUp.status, "done")
        return respond(res, "QA_FOLLOW_UP_DONE")
      }
      const task = tasks.find(t => t.assignee === member).id
      const current = team.tasks.find(t => t.id === task)
      if (step === 1) return memberCall({ action: "claim", task })
      if (step === 2) {
        assert.equal(current.status, "working")
        assert.equal(current.owner, member)
        return memberCall({ action: "send", to: peer, text: `hello from ${member}` })
      }
      if (step === 3) {
        sent.add(member)
        await until(() => releaseMembers, "concurrent dashboard snapshot")
        return memberCall({ action: "status" })
      }
      if (step === 4) {
        assert.ok(received(team, peer, member), `${member} missing peer message`)
        return memberCall({ action: "done", task, report: `checked by ${member}` })
      }
      assert.equal(current.status, "done")
      return respond(res, `QA_FINISHED_${member}`)
    }
    assert.ok(users.includes(goal), "missing member tools or unexpected session")
    if (cancelCase && step) {
      if (step === 1) {
        teamID = result.team.id
        runID = result.runID
        if (users.includes("QA_CLOSE_CANCELLED")) return call("team_lead", { action: "cancel", team_id: teamID })
        return respond(res, "QA_WAIT_FOR_CANCEL")
      }
      assert.equal(result.team.status, "cancelled")
      completed = true
      return respond(res, "QA_CANCELLED")
    }
    assert.equal(names.includes("team_lead"), step < 9, "team lead tool must retire after completion")
    if (!step) {
      const system = JSON.stringify([instructions, ...input.filter(i => ["developer", "system"].includes(i.role))])
      assert.match(system, /team_lead/)
      assert.match(system, /Available member lanes[^.]*quick/)
      checks.push("/team lead prompt and native lead tool; owner lacks member tool")
      return call("team_lead", { action: "start", goal, ...(isolatedTrees ? {} : { worktree: false }), members: ids.map(id => ({ id, agent: "quick" })), tasks })
    }
    if (step === 1) {
      assert.ok(result.runID && result.team.id)
      runID = result.runID
      teamID = result.team.id
      if (users.includes(runID) && users.includes("Iolaus Flow notice")) return call("team_lead", { action: "status" })
    } else {
      verifyBoard(result.team)
      if (step === 2) return call("team_lead", { action: "add", team_id: teamID, tasks: [{ id: "follow-up", title: "Verify both reports", dependsOn: ["first", "second"], assignee: "alpha" }] })
      if (step === 3) return call("team_lead", { action: "dispatch", team_id: teamID, after_run: runID })
      if (step === 4) {
        nextRun = result.runID
        assert.ok(nextRun && nextRun !== runID)
        if (users.includes(nextRun) && users.includes("Iolaus Flow notice")) return call("team_lead", { action: "status" })
        return respond(res, "QA_WAIT_FOR_FOLLOW_UP")
      }
      if (step === 5) {
        assert.equal(result.team.tasks.at(-1).report, "verified both reports")
        return call("team_lead", { action: "send", team_id: teamID, to: "beta", text: "QA_PRIVATE_MAIL" })
      }
      if (step === 6) return call("team_lead", { action: "wake", team_id: teamID, to: "beta", after_run: nextRun })
      if (step === 7) {
        wakeRun = result.runID
        assert.ok(wakeRun && wakeRun !== nextRun)
        if (!users.includes(wakeRun)) return respond(res, "QA_WAIT_FOR_MAIL")
        const system = JSON.stringify([instructions, ...input.filter(i => ["developer", "system"].includes(i.role))])
        assert.ok(system.includes("New team mail") && !system.includes("QA_PRIVATE_REPLY"))
        return call("team_lead", { action: "status" })
      }
      if (step === 8) {
        assert.deepEqual(result.pendingMail, [])
        assert.equal(result.team.messages.at(-1).text, "QA_PRIVATE_REPLY")
        return call("team_lead", { action: "complete", team_id: teamID })
      }
      assert.equal(result.team.status, "completed")
      completed = true
    }
    respond(res, "QA_OWNER_IDLE")
  } catch (error) {
    failure ??= error
    respond(res, "QA_FAILED")
  }
})

try {
  sandbox = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-team-qa-")))
  const home = join(sandbox, "home"), project = join(sandbox, "project"), plugin = join(sandbox, "plugin")
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: sandbox, IOLAUS_HOME: join(home, ".iolaus"),
    XDG_CONFIG_HOME: join(sandbox, "config"), XDG_DATA_HOME: join(sandbox, "data"), XDG_CACHE_HOME: join(sandbox, "cache"), XDG_STATE_HOME: join(sandbox, "state"),
    OPENCODE_TEST_HOME: home, OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1", IOLAUS_TRACE: join(evidence, "trace.ndjson") }
  const config = join(env.XDG_CONFIG_HOME, "opencode")
  for (const path of [project, plugin, env.IOLAUS_HOME, config]) mkdirSync(path, { recursive: true })
  if (isolatedTrees) execFileSync("git", ["clone", "--quiet", "--no-hardlinks", "--single-branch", root, project], { env })
  cpSync(join(root, "dist"), join(plugin, "dist"), { recursive: true })
  hash = createHash("sha256").update(readFileSync(join(plugin, "dist/index.js"))).digest("hex")
  symlinkSync(join(root, "node_modules"), join(plugin, "node_modules"), "dir")
  writeFileSync(join(plugin, "package.json"), JSON.stringify({ name: "opencode-iolaus", type: "module", main: "./dist/index.js" }))
  mock.listen(0, "127.0.0.1")
  await once(mock, "listening")
  writeFileSync(join(env.IOLAUS_HOME, "iolaus.json"), JSON.stringify({ mcps: [], gh: false, astGrep: false, verify: false,
    models: { agents: { sisyphus: model }, categories: { quick: model } } }))
  writeFileSync(join(config, "opencode.json"), JSON.stringify({ plugins: [{ package: join(plugin, "dist") }], model, default_agent: "sisyphus",
    permissions: [{ action: "*", resource: "*", effect: "allow" }],
    provider: { openai: { options: { apiKey: "mock", baseURL: `http://127.0.0.1:${mock.address().port}/v1` }, models: { "gpt-5.5": { tool_call: true, limit: { context: 200000, output: 8192 } } } } } }))
  version = execFileSync(binary, ["--version"], { env, cwd: project, encoding: "utf8" }).trim()
  server = spawn(binary, ["serve", "--service", "--hostname", "127.0.0.1", "--port", "0"], { cwd: project, env, detached: true, stdio: "ignore" })
  server.once("error", error => { failure ??= error })
  const { url, password } = await until(() => {
    assert.equal(server.exitCode, null)
    try {
      const registration = JSON.parse(readFileSync(join(env.XDG_STATE_HOME, "opencode/service.json"), "utf8"))
      if (registration.pid === server.pid) return registration
    } catch (error) { if (error.code !== "ENOENT") throw error }
  }, "private service registration")
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/)
  assert.ok(password)
  const api = async (path, body) => {
    const response = await fetch(url + path, { method: body ? "POST" : "GET", body: JSON.stringify(body), signal: AbortSignal.timeout(35000),
      headers: { "content-type": "application/json", authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` } })
    const text = await response.text()
    assert.ok(response.ok, `${path}: ${response.status} ${text}`)
    return text && JSON.parse(text)
  }
  const location = `?location[directory]=${encodeURIComponent(project)}`
  await until(async () => {
    try { return (await api(`/api/plugin${location}`)).data.some(p => p.id === "iolaus" && p.state.status === "active") }
    catch (error) { if (!String(error).includes("service_starting")) throw error }
  }, "active plugin")
  const sessionID = (await api("/api/session", { agent: "sisyphus", model: { providerID: "openai", id: "gpt-5.5" }, location: { directory: project } })).data.id
  const prompt = text => api(`/api/session/${sessionID}/prompt`, { text, delivery: "queue" })
  const snapshot = async () => (await api(`/api/rpc/iolaus-dag/snapshot${location}`, { input: { sessionID } })).output.runs.find(r => r.runID === runID)
  const dashboard = async owner => (await api(`/api/rpc/iolaus-dag/team${location}`, { input: { sessionID: owner } })).output.team
  const workspace = async action => (await api(`/api/rpc/iolaus-dag/projects${location}`, { input: { sessionID, action, id: "team-project" } })).output
  if (projectCase) assert.equal((await workspace("new")).joined, "team-project")
  if (isolatedTrees) await api(`/api/session/${sessionID}/command`, { name: "team", text: goal })
  else await prompt(`/team ${goal}`)
  await until(() => sent.size === 2, "both members claimed and sent")
  const live = await snapshot()
  assert.equal(live.managed, true)
  assert.deepEqual(live.nodes.map(n => n.id).sort(), ids)
  assert.ok(live.nodes.every(n => n.status === "running" && n.sessionID && n.sessionID !== sessionID))
  assert.equal(new Set(live.nodes.map(n => n.sessionID)).size, 2)
  if (isolatedTrees) {
    const dirs = await Promise.all(live.nodes.map(async n => (await api(`/api/session/${n.sessionID}`)).data.location.directory))
    assert.equal(new Set(dirs).size, 2)
    assert.ok(dirs.every(dir => dir.startsWith(`${project}-wt/`)))
    checks.push("default isolation: distinct member worktrees in a private Git clone")
  }
  const board = await dashboard(sessionID)
  assert.equal(board.id, teamID)
  assert.ok(board.tasks.every(t => t.status === "working"))
  assert.equal(board.messages.length, 2)
  assert.equal(await dashboard(live.nodes[0].sessionID), undefined)
  checks.push("team dashboard: concurrent claims, peer messages, child cannot read owner dashboard as its own")
  checks.push("snapshot RPC: two distinct concurrent member sessions, no gates")
  if (cancelCase) {
    await api(`/api/rpc/iolaus-dag/action${location}`, { input: { action: "cancel", sessionID, runID, generation: live.generation } })
    releaseMembers = true
    const stopped = await dashboard(sessionID)
    assert.equal(stopped.runs[0].status, "cancelled")
    assert.equal(stopped.status, "active")
    assert.ok(stopped.tasks.every(t => t.status === "blocked" && t.interrupted === true))
    await prompt("QA_CLOSE_CANCELLED")
    await until(() => completed, "owner closes team after stop receipt")
    assert.equal((await dashboard(sessionID)).status, "cancelled")
    checks.push("cancel while both members are active, confirm stops, interrupt claims and close team")
  } else {
    releaseMembers = true
    const done = await until(async () => {
      const run = await snapshot()
      return run.status !== "running" && run
    }, "run settlement")
    assert.equal(done.status, "completed")
    for (const node of done.nodes) assert.ok(node.result.includes(`QA_FINISHED_${node.id}`))
    checks.push("native claim, bidirectional send and receive, done, child results")
    await until(async () => nextRun && (await dashboard(sessionID)).runs.find(run => run.runID === nextRun)?.status === "completed", "second wave")
    const followUp = await dashboard(sessionID)
    assert.equal(followUp.tasks.at(-1).runID, nextRun)
    assert.equal(followUp.runs[1].runID, nextRun)
    checks.push("owner wakes from Flow notice, adds dependent task and dispatches second wave with retained identities and mail")
    await until(() => completed, "owner status and completion")
    const closed = await dashboard(sessionID)
    verifyBoard(closed)
    assert.equal(closed.status, "completed")
    assert.equal(closed.runs.length, 3)
    if (projectCase) {
      const view = await workspace("status")
      assert.equal(view.items.find(item => item.id === "team-project")?.flows, closed.runs.length, "all Team waves belong to the joined project")
      checks.push("Project tracks all Team rounds, including dispatch and targeted wake")
    }
    assert.deepEqual(closed.runs.at(-1).members, [{ id: "beta", status: "completed" }])
    checks.push("mail hints without private text; only beta wakes, consumes mail and replies to lead")
    const history = (await api(`/api/rpc/iolaus-dag/snapshot${location}`, { input: { sessionID } })).output.runs
    const previous = new Map(live.nodes.map(n => [n.id, n.sessionID]))
    for (const wave of [nextRun, wakeRun]) for (const node of history.find(r => r.runID === wave).nodes) {
      assert.equal(node.sessionID === previous.get(node.id), !isolatedTrees, `${node.id} reuse must match isolation policy: ${node.sessionReuseFallback ?? "no fallback"}`)
      assert.equal(node.sessionReusedFrom?.nodeID, isolatedTrees ? undefined : `${node.id}@${wave === nextRun ? runID : nextRun}`)
      previous.set(node.id, node.sessionID)
    }
    checks.push(isolatedTrees ? "fresh worktree sessions across waves" : "same member sessions reused across waves and targeted wake")
    checks.push("latest owner status, reports and completed team")
  }
  await api(`/api/experimental/session/${sessionID}/wait`, {})
} catch (error) { failure ??= error }
finally {
  const signal = name => {
    if (!server?.pid) return false
    try { process.kill(-server.pid, name); return true }
    catch (error) { if (error.code !== "ESRCH") throw error; return false }
  }
  signal("SIGTERM")
  for (let i = 0; i < 60 && signal(0); i++) {
    if (i === 40) signal("SIGKILL")
    await sleep(100)
  }
  cleanup.processGone = !signal(0)
  if (mock.listening) {
    const closed = once(mock, "close")
    mock.close()
    mock.closeAllConnections()
    await closed
  }
  cleanup.mockClosed = !mock.listening
  if (sandbox && cleanup.processGone) {
    rmSync(sandbox, { recursive: true, force: true })
    cleanup.sandboxRemoved = true
  }
  if (!cleanup.processGone) failure ??= new Error(`QA process group survived; preserved ${sandbox}`)
  const receipt = { command: process.argv.slice(1), version, indexSha256: hash, isolatedHomeAndXdg: true, provider: "loopback", teamID, runID,
    nextRun, wakeRun, checks, calls, cleanup, verdict: failure ? "FAIL" : "PASS", error: failure?.stack }
  writeFileSync(join(evidence, "summary.json"), JSON.stringify(receipt, null, 2) + "\n")
  console.log(receipt.verdict, evidence)
}
if (failure) throw failure
