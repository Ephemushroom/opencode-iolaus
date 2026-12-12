import assert from "node:assert/strict"
import { spawn, execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import { homedir, tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { flowCommand } from "./qa-flow-command.mjs"

const root = fileURLToPath(new URL("../", import.meta.url))
const probe = process.argv.includes("--probe")
const evidence = resolve(process.argv.slice(2).find((arg) => !arg.startsWith("--")) ?? `.iolaus/evidence/homerepo-skills/${probe ? "probe" : "live"}`)
assert.ok(evidence.startsWith(join(root, ".iolaus/evidence/")))
const plugin = join(root, probe ? "script/qa-homerepo-skills-probe.mjs" : "dist/index.js")
const hash = (path) => existsSync(path) ? createHash("sha256").update(readFileSync(path)).digest("hex") : "absent"
const state = () => [".iolaus/iolaus.json", ".config/opencode/opencode.json", ".config/opencode/opencode.jsonc"].map((p) => hash(join(homedir(), p)))
const before = state()
const receipt = { command: process.argv.slice(1).join(" ").replace(root, ""), plugin: hash(plugin), driver: hash(fileURLToPath(import.meta.url)), checks: [] }
assert.notEqual(receipt.plugin, "absent", "Run bun run build first")
const box = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-skills-")))
const [home, a, b, repo, linked, config, iolaus] = ["home", "a", "b", "repo", "linked", "config", "iolaus"].map((p) => join(box, p))
const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: box, PWD: repo, OPENCODE_TEST_HOME: home,
  XDG_CONFIG_HOME: config, XDG_DATA_HOME: join(box, "data"), XDG_CACHE_HOME: join(box, "cache"), XDG_STATE_HOME: join(box, "state"),
  OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1", IOLAUS_HOME: iolaus, IOLAUS_TRACE: join(box, "trace"),
  QA_SOURCE: a, QA_EVENTS: join(box, "events"), QA_IDS: join(box, "ids") }
const write = (path, data) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, typeof data === "string" ? data : JSON.stringify(data)) }
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=QA", "-c", "user.email=qa@example.invalid", ...args], { cwd, env, stdio: "pipe" })
const skill = (dir, id, label, manual = false) => write(join(dir, ".agents/skills", id, "SKILL.md"),
  `---\nname: ${id}\ndescription: CATALOG_${label}\n${manual ? "disable-model-invocation: true\n" : ""}---\nBODY_${label}\n`)
const pause = (ms) => new Promise((done) => setTimeout(done, ms))
const until = async (read, label) => {
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) { const value = read(); if (value) return value; await pause(50) }
  throw new Error(`Timeout: ${label}; ${JSON.stringify(observed.at(-1)?.outputs ?? []).slice(-600)}`)
}
const observed = [], flows = new Map(), errors = []
let count = 0, server, log = "", api
function respond(body) {
  if (!body.tools?.length) return
  const input = body.input ?? []
  const user = input.findLastIndex((item) => item.role === "user" && /QA_(OWNER|LOAD):|<iolaus-plan-ticket plan="skill-check" ticket="01"/.test(JSON.stringify(item.content).replaceAll('\\"', '"')))
  if (user < 0) return
  const [, kind, name, id] = JSON.stringify(input[user]).match(/QA_(OWNER|LOAD):(\w+):([\w-]+)/) ?? [null, "LOAD", "ticket", "shared"]
  const outputs = input.slice(user + 1).filter((item) => item.type === "function_call_output").map((item) => typeof item.output === "string" ? item.output : JSON.stringify(item.output))
  const system = JSON.stringify([body.instructions, ...input.filter((item) => ["system", "developer"].includes(item.role))])
  observed.push({ name, kind, outputs, system, input: JSON.stringify(input) })
  if (outputs.length) return
  if (kind === "OWNER") {
    if (observed.some((row) => row.kind === "OWNER" && row.name === name && row !== observed.at(-1))) return
    return flowCommand({ action: "create", definition: flows.get(name) })
  }
  if (id === "nested") return { name: "subagent", args: { description: "nested", agent: "quick", prompt: "QA_LOAD:descendant:shared" } }
  if (name === "deleted") rmSync(join(a, ".agents/skills/volatile/SKILL.md"), { force: true })
  return { name: "skill", args: { id } }
}
const mock = http.createServer(async (req, res) => {
  try {
    if (req.method !== "POST" || req.url !== "/v1/responses") return res.writeHead(404).end()
    const chunks = []; for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const call = respond(body), id = `qa_${++count}`
    if (!probe && call?.name === "skill") {
      const name = observed.at(-1).name
      if (["reference", "second"].includes(name)) {
        await until(() => ["reference", "second"].every((n) => observed.some((r) => r.kind === "LOAD" && r.name === n)), "overlapping Home sessions")
        receipt.concurrent = true
      }
      if (name === "revoked") {
        const offset = readFileSync(env.IOLAUS_TRACE, "utf8").length
        write(join(a, "opencode.json"), { references: {} })
        await until(() => /iolaus.home_repo.synced.*"count":0/.test(readFileSync(env.IOLAUS_TRACE, "utf8").slice(offset)), "reference removal")
      }
    }
    const send = (event) => res.write(`data: ${JSON.stringify(event)}\n\n`)
    res.writeHead(200, { "content-type": "text/event-stream" })
    send({ type: "response.created", response: { id, created_at: Math.floor(Date.now() / 1000), model: body.model } })
    const item = call ? { type: "function_call", id, call_id: id, name: call.name, arguments: "" } : { type: "message", id }
    send({ type: "response.output_item.added", output_index: 0, item })
    if (call) {
      const args = JSON.stringify(call.args)
      send({ type: "response.function_call_arguments.delta", item_id: id, output_index: 0, delta: args })
      send({ type: "response.output_item.done", output_index: 0, item: { ...item, arguments: args, status: "completed" } })
    } else {
      send({ type: "response.output_text.delta", item_id: id, output_index: 0, delta: "QA_DONE" })
      send({ type: "response.output_item.done", output_index: 0, item })
    }
    send({ type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } })
    res.end("data: [DONE]\n\n")
  } catch (error) { errors.push(String(error)); res.writeHead(500).end() }
})
const binary = process.env.QA_OPENCODE_BIN ?? "/opt/homebrew/bin/opencode"
const model = "openai/gpt-5.5"
async function start(enabled = true) {
  write(join(iolaus, "iolaus.json"), { mcps: [], astGrep: false, gh: false, verify: false, claimReceipt: false,
    homeRepo: { worktrunk: false, ...(!enabled && { inheritSkills: false }) }, models: { agents: { sisyphus: model, atlas: model, momus: model }, categories: { quick: model, "deep-low": model } } })
  log = ""
  server = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", "0"], { env, cwd: repo, detached: true, stdio: ["ignore", "pipe", "pipe"] })
  for (const stream of [server.stdout, server.stderr]) stream.on("data", (chunk) => { log += chunk })
  const base = await until(() => log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0], "server")
  const password = await until(() => log.match(/server password (\S+)/)?.[1], "password")
  api = async (directory, path, data) => {
    const url = new URL(path, base); url.searchParams.set("location[directory]", directory)
    const res = await fetch(url, { method: path === "/api/skill" || path.startsWith("/api/session/ses_") && !path.endsWith("/prompt") ? "GET" : "POST", signal: AbortSignal.timeout(60000), headers: { "content-type": "application/json", authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` }, body: JSON.stringify(data) })
    const text = await res.text(); assert.ok(res.ok, `${path}: ${text}`)
    return text && JSON.parse(text)
  }
}
async function stop() {
  if (!server) return
  const signal = (sig) => {
    try { process.kill(-server.pid, sig); return true } catch (error) {
      if (error.code === "ESRCH") return false
      if (error.code === "EPERM" && sig === 0) return true // macOS may still be reaping the group.
      throw error
    }
  }
  if (signal("SIGTERM")) {
    for (let i = 0; i < 100 && signal(0); i++) await pause(50)
    if (signal(0)) signal("SIGKILL")
    await until(() => !signal(0), "cleanup")
  }
  server = undefined
}
async function prompt(directory, text, allowed = false) {
  const session = (await api(directory, "/api/session", { location: { directory }, agent: probe ? "build" : "sisyphus", model: { providerID: "openai", id: "gpt-5.5" } })).data.id
  if (probe) write(env.QA_IDS, allowed ? session : "")
  await api(directory, `/api/session/${session}/prompt`, { text, delivery: "queue" })
  if (!text.startsWith("/start-work")) await api(directory, `/api/experimental/session/${session}/wait`)
  return session
}
async function check(name, expected, source) {
  const match = (row) => row.kind === "LOAD" && row.name === name
  const result = await until(() => observed.find((row) => match(row) && row.outputs.length), name)
  const first = observed.find(match)
  const output = result.outputs.join(" ")
  if (name === "descendant") {
    const trace = readFileSync(env.IOLAUS_TRACE, "utf8").trim().split("\n").map(JSON.parse)
    const ids = new Set(trace.filter((e) => e.event === "iolaus.agent.rendered" && e.agent === "quick").map((e) => e.sessionID))
    receipt.nested = []
    for (const id of [...ids].slice(-2)) {
      const { data } = await api(repo, `/api/session/${id}`)
      receipt.nested.push({ agent: data.agent, parent: ids.has(data.parentID), metadata: Object.keys(data.metadata ?? {}), target: data.location.directory === repo })
    }
    receipt.descendantAdvertised = first.system.includes("CATALOG_A_AUTO")
  }
  assert.ok(first && !first.outputs.length && !first.input.includes("BODY_") && !first.system.includes("BODY_"), `${name}: body before invocation`)
  assert.deepEqual(output.match(/BODY_\w+/g) ?? [], expected ? [`BODY_${expected}`] : [], `${name}: ${output.slice(0, 500)}`)
  if (!expected) assert.match(output, /unable to load|denied|not found|unknown|not available|permission|does not exist|no longer available/i)
  if (!probe) {
    for (const label of ["A", "B"]) assert.equal(first.system.includes(`CATALOG_${label}_AUTO`), label === source, `${name}: catalog ${label}`)
    if (name !== "home") assert.doesNotMatch(first.system, /CATALOG_(MANUAL|SHADOW|DENIED)/)
    if (name === "worker") assert.match(first.system, /CATALOG_WORKTREE/)
    if (name === "deleted") assert.match(first.system, /CATALOG_VOLATILE/)
    if (source && expected && expected !== "TARGET") assert.ok(output.includes(join(source === "A" ? a : b, ".agents/skills")), `${name}: base directory`)
  }
  receipt.checks.push({ name, expected: expected ?? "blocked", source })
}
async function flow(name, directory = a, id = "shared", target = { reference: "repo" }, expected = "A", source = "A") {
  flows.set(name, { name, nodes: [{ id: name, agent: "quick", prompt: `QA_LOAD:${name}:${id}`, ...target }] })
  await prompt(directory, `QA_OWNER:${name}:go`)
  await check(id === "nested" ? "descendant" : name, expected, source)
}
try {
  for (const dir of [home, a, b, repo]) mkdirSync(dir)
  for (const dir of [a, b, repo]) git(dir, "init", "-b", "main")
  skill(repo, "collision", "TARGET")
  git(repo, "add", "."); git(repo, "commit", "-qm", "fixture"); git(repo, "worktree", "add", "-b", "linked", linked)
  for (const [dir, label] of [[a, "A"], [b, "B"]]) {
    write(join(dir, "opencode.json"), { references: { repo: { path: repo } } })
    skill(dir, "shared", label); skill(dir, "automatic", `${label}_AUTO`)
    skill(dir, "collision", "SHADOW"); skill(dir, "manual", "MANUAL", true); skill(dir, "blocked", "DENIED")
    git(dir, "add", "."); git(dir, "commit", "-qm", `fixture ${label}`)
  }
  skill(a, "volatile", "VOLATILE")
  skill(a, "project-worktree", "WORKTREE")
  mock.listen(0, "127.0.0.1"); await once(mock, "listening")
  if (probe) {
    write(join(box, "probe/package.json"), { name: "qa-home-skills", type: "module", main: "./index.js" })
    write(join(box, "probe/index.js"), readFileSync(plugin, "utf8"))
  }
  write(join(config, "opencode/opencode.json"), { plugins: [{ package: probe ? join(box, "probe") : dirname(plugin) }], model, update: "disable",
    permissions: [{ action: "*", resource: "*", effect: "allow" }, { action: "skill", resource: "blocked", effect: "deny" }],
    policies: [{ action: "provider.use", resource: "*", effect: "deny" }, { action: "provider.use", resource: "openai", effect: "allow" }],
    providers: { openai: { package: "@opencode/ai/providers/openai/responses", settings: { apiKey: "mock", baseURL: `http://127.0.0.1:${mock.address().port}/v1` },
      models: { "gpt-5.5": { tool_call: true, limit: { context: 200000, output: 8192 } } } } } })
  receipt.version = execFileSync(binary, ["--version"], { cwd: repo, env, encoding: "utf8" }).trim()
  await start()
  if (probe) {
    await api(a, "/api/skill")
    await prompt(a, "Activate source location")
    const baseline = await api(a, "/api/skill")
    assert.ok(baseline.data.some((skill) => skill.id === "shared"), JSON.stringify([baseline.location, baseline.data.map((s) => s.id)]))
    for (const [name, id, expected, steps] of [["allow", "shared", "A", ["location-ignored", "owner-listed", "allowed"]], ["deny", "blocked", null, ["location-ignored", "owner-listed"]], ["native", "collision", "TARGET", ["native"]], ["isolated", "shared", null, ["native"]]]) {
      const session = await prompt(repo, `QA_LOAD:${name}:${id}`, name !== "isolated")
      await check(name, expected)
      const events = readFileSync(env.QA_EVENTS, "utf8").trim().split("\n").map(JSON.parse).filter((e) => e.sessionID === session)
      assert.deepEqual(events.map((e) => e.step), ["wrapped", ...steps])
      receipt.checks.at(-1).steps = events.map((e) => e.step)
    }
  } else {
    await prompt(a, "QA_LOAD:home:shared"); await check("home", "A", "A")
    await Promise.all([flow("reference"), flow("second", b, "shared", undefined, "B", "B")])
    await prompt(repo, "QA_LOAD:direct:shared"); await check("direct", null)
    await flow("collision", a, "collision", undefined, "TARGET")
    await flow("manual", a, "manual", undefined, "MANUAL")
    await flow("deny", a, "blocked", undefined, null)
    await flow("linked", a, "shared", { directory: linked })
    await flow("worker", a, "project-worktree", { directory: linked, agent: "deep-low" }, "WORKTREE")
    assert.ok(!(await api(linked, "/api/skill")).data.some(({ id }) => id === "project-worktree"))
    await prompt(linked, "QA_LOAD:standalone:project-worktree"); await check("standalone", null)
    await flow("created", a, "shared", { reference: "repo", worktree: true })
    flows.set("reuse", { name: "reuse", nodes: [
      { id: "seed", agent: "quick", directory: linked, prompt: "Reply QA_DONE" },
      { id: "reuse", agent: "quick", reference: "repo", sessionFrom: "seed", dependsOn: ["seed"], prompt: "QA_LOAD:reuse:shared" },
    ] })
    await prompt(a, "QA_OWNER:reuse:go"); await check("reuse", "A", "A")
    assert.match(readFileSync(env.IOLAUS_TRACE, "utf8"), /iolaus.dag.node.session_reused/)
    await flow("deleted", a, "volatile", undefined, null)
    write(join(a, ".iolaus/plans/skill-check/spec.md"), "# Verify skill loading\n")
    write(join(a, ".iolaus/plans/skill-check/tickets/01-check.md"), "# Check\n**Blocked by:** None\n**Repo:** repo\n- [ ] Load shared skill\n")
    await prompt(a, "/start-work skill-check --no-review"); await check("ticket", "A", "A")
    await stop(); await start(false); await flow("disabled", a, "shared", undefined, null, null)
    await stop(); await start(); await flow("reload")
    await flow("parent", a, "nested")
    await flow("revoked", a, "shared", undefined, null)
  }
  assert.deepEqual(errors, [])
  receipt.pass = true
} catch (error) {
  receipt.pass = false; receipt.error = String(error); console.error(error, errors, observed.slice(-6).map(({ name, kind, outputs }) => [name, kind, outputs.length])); throw error
} finally {
  await stop()
  mock.closeAllConnections(); if (mock.listening) await new Promise((done) => mock.close(done))
  rmSync(box, { recursive: true, force: true })
  receipt.cleanup = { serverGone: !server, mockClosed: !mock.listening, sandboxRemoved: !existsSync(box), hostConfigUnchanged: JSON.stringify(before) === JSON.stringify(state()) }
  write(join(evidence, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n")
  assert.ok(Object.values(receipt.cleanup).every(Boolean)); console.log(receipt)
}
