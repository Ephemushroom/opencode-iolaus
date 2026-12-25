import assert from "node:assert/strict"
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process"
import { readdirSync, statSync } from "node:fs"
import { weeklyPage, weeklyWorker } from "../tests/fixtures/weekly-worker.ts"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import http from "node:http"
import { homedir, tmpdir } from "node:os"
import { join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(fileURLToPath(new URL("..", import.meta.url)))
const evidence = resolve(process.argv[2] ?? join(root, ".iolaus/evidence/homerepo-skill"))
assert.ok(relative(root, evidence).startsWith(".iolaus/evidence/"))
mkdirSync(evidence, { recursive: true })
const binary = process.env.QA_OPENCODE_BIN ?? "/opt/homebrew/bin/opencode"
const checks = [], requests = [], errors = [], processes = [], childPIDs = new Set()
const cleanup = { processesGone: false, descendantsGone: false, mockClosed: false, sandboxRemoved: false, hostConfigUnchanged: false }
const sleep = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds))
const until = async (read, label, timeout = 30000) => {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) { const value = await read(); if (value) return value; await sleep(50) }
  throw new Error(`timeout: ${label}`)
}
const save = (name, value) => writeFileSync(join(evidence, name), JSON.stringify(value, null, 2) + "\n")
const hash = (text) => createHash("sha256").update(text).digest("hex")
const digest = (path) => existsSync(path) ? hash(readFileSync(path)) : "absent"
const hostState = () => Object.fromEntries([
  ".iolaus/iolaus.json", ".config/opencode/opencode.json", ".config/opencode/opencode.jsonc", ".config/opencode/cli.json", ".claude-mem/settings.json",
].map((path) => [path, digest(join(homedir(), path))]))
const before = hostState()
let sandbox, failure, version, active, captured
writeFileSync(join(evidence, "trace.ndjson"), "")
const textOf = (content) => typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? "").join("\n")
const mock = http.createServer(async (request, response) => {
  if (request.method !== "POST" || request.url !== "/v1/responses") return response.writeHead(404).end()
  try {
    const chunks = []; for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const instructions = [body.instructions, ...(body.input ?? []).filter((item) => item.role === "developer" || item.role === "system")
      .map((item) => textOf(item.content))].filter(Boolean).join("\n")
    if (body.tools?.length) {
      captured = { name: active, instructions, all: [instructions, ...(body.input ?? []).map((item) => textOf(item.content))].join("\n") }
      requests.push({ name: active, systemSha256: hash(instructions), availableSkills: instructions.match(/<available_skills>[\s\S]*?<\/available_skills>/)?.[0] ?? null })
    }
    const id = `qa_${requests.length}_${Date.now()}`
    const send = (event) => response.write(`data: ${JSON.stringify(event)}\n\n`)
    response.writeHead(200, { "content-type": "text/event-stream" })
    send({ type: "response.created", response: { id, created_at: Math.floor(Date.now() / 1000), model: body.model } })
    send({ type: "response.output_item.added", output_index: 0, item: { type: "message", id } })
    send({ type: "response.output_text.delta", item_id: id, output_index: 0, delta: "QA_SKILL_OBSERVED" })
    send({ type: "response.output_item.done", output_index: 0, item: { type: "message", id } })
    send({ type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } })
    response.end("data: [DONE]\n\n")
  } catch (error) { errors.push(String(error.stack ?? error)); response.writeHead(500).end() }
})
const signal = (server, name) => {
  if (!server.pid) return false
  try { process.kill(-server.pid, name); return true } catch (error) { if (error.code !== "ESRCH") throw error; return false }
}
const stop = async (entry) => {
  signal(entry.server, "SIGTERM")
  await Promise.race([entry.exited, sleep(5000)])
  signal(entry.server, "SIGKILL")
  await until(() => !signal(entry.server, 0), "process cleanup", 5000)
}

try {
  sandbox = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-skill-qa-")))
  const home = join(sandbox, "home"), project = join(sandbox, "project"), config = join(sandbox, "config"), plugin = join(sandbox, "plugin"), iolaus = join(home, ".iolaus")
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, PWD: project, TMPDIR: sandbox, IOLAUS_HOME: iolaus,
    IOLAUS_TRACE: join(evidence, "trace.ndjson"), XDG_CONFIG_HOME: config, XDG_DATA_HOME: join(sandbox, "data"), XDG_CACHE_HOME: join(sandbox, "cache"), XDG_STATE_HOME: join(sandbox, "state"),
    OPENCODE_TEST_HOME: home, OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1" }
  for (const path of [home, project, join(config, "opencode"), plugin, iolaus]) mkdirSync(path, { recursive: true })
  execFileSync("git", ["init", "-b", "main"], { cwd: project, env, stdio: "ignore" })
  cpSync(join(root, "dist"), join(plugin, "dist"), { recursive: true })
  symlinkSync(join(root, "node_modules"), join(plugin, "node_modules"), "dir")
  writeFileSync(join(plugin, "package.json"), JSON.stringify({ name: "opencode-iolaus", type: "module", main: "./dist/index.js" }))
  const userSkill = (base, id, flags, content) => {
    const directory = join(base, ".agents/skills", id)
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, "SKILL.md"), `---\nname: ${id}\ndescription: ${id} QA description\n${flags}\n---\n${content}\n`)
  }
  userSkill(home, "demo-auto", "metadata:\n  opencode/autoinvoke: true", "AUTO_BODY")
  userSkill(home, "demo-manual", "disable-model-invocation: true", "MANUAL_BODY")
  mock.listen(0, "127.0.0.1"); await once(mock, "listening")
  writeFileSync(join(iolaus, "iolaus.json"), JSON.stringify({ mcps: [], gh: false, astGrep: false, verify: false, claimReceipt: false,
    models: { agents: { sisyphus: "openai/gpt-5.5", hephaestus: "openai/gpt-5.5", prometheus: "openai/gpt-5.5", momus: "openai/gpt-5.5" } } }))
  writeFileSync(join(config, "opencode/opencode.json"), JSON.stringify({ plugins: [{ package: join(plugin, "dist") }], model: "openai/gpt-5.5", default_agent: "build",
    update: "disable", permissions: [{ action: "*", resource: "*", effect: "allow" }],
    policies: [{ action: "provider.use", resource: "*", effect: "deny" }, { action: "provider.use", resource: "openai", effect: "allow" }],
    providers: { openai: { package: "@opencode/ai/providers/openai/responses", settings: { apiKey: "mock", baseURL: `http://127.0.0.1:${mock.address().port}/v1` },
      models: { "gpt-5.5": { tool_call: true, limit: { context: 200000, output: 8192 } } } } } }))
  version = execFileSync(binary, ["--version"], { env, cwd: project, encoding: "utf8" }).trim()
  const start = async () => {
    const server = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", "0"], { cwd: project, env, detached: true, stdio: ["ignore", "pipe", "pipe"] })
    const entry = { server, log: "", error: undefined, exited: undefined }
    entry.exited = new Promise((done) => { server.once("exit", done); server.once("error", (error) => { entry.error = error; done() }) })
    processes.push(entry)
    for (const output of [server.stdout, server.stderr]) output.on("data", (data) => { entry.log += data })
    const base = await until(() => { if (entry.error) throw entry.error; return entry.log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0] }, "server")
    const password = await until(() => entry.log.match(/server password (\S+)/)?.[1], "password")
    const api = async (method, path, body) => {
      const url = new URL(path, base)
      url.searchParams.set("location[directory]", project)
      const response = await fetch(url, { method, signal: AbortSignal.timeout(30000), headers: { "content-type": "application/json", authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` }, ...(body ? { body: JSON.stringify(body) } : {}) })
      const text = await response.text(); assert.ok(response.ok, `${method} ${path}: ${response.status} ${text}`)
      return text ? JSON.parse(text) : undefined
    }
    return { entry, api }
  }
  const prompt = async (api, name, agent, skills, text = "Inspect the current task without tools.") => {
    active = name; captured = undefined
    const session = (await api("POST", "/api/session", { agent, model: { providerID: "openai", id: "gpt-5.5" }, location: { directory: project } })).data.id
    await api("POST", `/api/session/${session}/prompt`, { text, delivery: "queue", ...(skills ? { skills } : {}) })
    await api("POST", `/api/experimental/session/${session}/wait`)
    const request = await until(() => captured?.name === name && captured, name)
    const traces = readFileSync(join(evidence, "trace.ndjson"), "utf8").trim().split("\n").map((line) => JSON.parse(line))
    assert.ok(traces.some((entry) => entry.event === "iolaus.agent.rendered" && entry.sessionID === session && entry.agent === agent))
    return { ...request, session }
  }
  const isolate = (server, phase) => {
    const table = execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number))
    const pids = [server.pid]
    for (const parent of pids) for (const [pid, ppid] of table) if (parent === ppid) pids.push(pid)
    for (const pid of pids) childPIDs.add(pid)
    const files = spawnSync("lsof", ["-Fn", "-p", pids.join(",")], { encoding: "utf8" })
    const databases = [...new Set(files.stdout.split("\n").filter((line) => /^n.*\.db(?:-(?:wal|shm))?$/.test(line)).map((line) => line.slice(1)))]
    assert.ok(databases.includes(join(iolaus, "iolaus.db")))
    assert.ok(databases.includes(join(env.XDG_DATA_HOME, "opencode/opencode.db")))
    assert.ok(databases.every((path) => path.startsWith(`${sandbox}/`)))
    checks.push({ name: `${phase} database isolation`, verdict: "PASS", databases: databases.map((path) => relative(sandbox, path)) })
  }
  const builtin = await start()
  function checkBundledBody(skill) {
    const source = readFileSync(join(root, `src/skills/${skill.id}.md`), "utf8").trim()
    const placeholders = /<(?:plan-location|spec-fields|ticket-fields|bundled-cli|wiki-update|fidelity)>/g
    assert.doesNotMatch(skill.content, placeholders)
    let offset = 0
    for (const part of source.split(placeholders)) {
      const index = skill.content.indexOf(part, offset)
      assert.ok(index >= offset, `missing bundled ${skill.id} content`)
      offset = index + part.length
    }
  }
  const normal = await prompt(builtin.api, "ambient-sisyphus", "sisyphus")
  const skills = (await builtin.api("GET", "/api/skill")).data
  const legacy = ["to-spec", "to-tickets", "to-wiki", "ispec", "iticket", "iwiki"]
  const lifecycle = ["i-spec", "i-ticket", "i-wiki"].map((id) => {
    const skill = skills.find((item) => item.id === id)
    assert.equal(skill?.path, `skill://${id}/SKILL.md`)
    assert.equal(skill.autoinvoke, false)
    assert.ok(skill.description.trim() && skill.content.trim())
    checkBundledBody(skill)
    return skill
  })
  const specCase = readFileSync(join(root, "tests/fixtures/i-spec-video.md"), "utf8").trim()
  for (const { id, path, content } of lifecycle) {
    const use = await prompt(builtin.api, `explicit-${id}`, "sisyphus", [{ id }], id === "i-spec" ? specCase : undefined)
    assert.ok(use.all.includes(content), `${id} body missing before workspace init`)
    if (id === "i-spec") assert.ok(use.all.includes(specCase), "incomplete spec input before workspace init")
    checks.push({ name: `builtin ${id} before init`, verdict: "PASS", path, contentSha256: hash(content), session: use.session })
  }
  const homerepo = skills.find((skill) => skill.id === "homerepo")
  const wiki = skills.find((skill) => skill.id === "wiki")
  assert.equal(wiki?.autoinvoke, false)
  checkBundledBody(wiki)
  const fidelity = readFileSync(join(root, "src/skills/fidelity.md"), "utf8").trim()
  const wikiUpdate = readFileSync(join(root, "src/skills/wiki-update.md"), "utf8").trim().replace("<fidelity>", () => fidelity)
  assert.ok(lifecycle.find(skill => skill.id === "i-spec").content.includes(fidelity))
  assert.ok(wikiUpdate && wiki.content.includes(wikiUpdate))
  assert.ok(lifecycle.find(skill => skill.id === "i-wiki").content.includes(wikiUpdate))
  const helper = join(plugin, "dist/workspace.js")
  assert.ok(wiki.content.includes(helper), `Missing sibling CLI: ${wiki.content.slice(0, 250)}`)
  assert.ok(!normal.instructions.includes(wiki.description))
  const attached = await prompt(builtin.api, "explicit-wiki", "sisyphus", [{ id: "wiki" }], "init QA_PREVIEW")
  assert.ok(attached.all.includes(wiki.content))
  const wikiCase = readFileSync(join(root, "tests/fixtures/wiki-fidelity.md"), "utf8").trim()
  const wikiCommand = async (api, name, text, expected) => {
    active = name; captured = undefined
    const session = (await api("POST", "/api/session", { agent: "sisyphus", model: { providerID: "openai", id: "gpt-5.5" }, location: { directory: project } })).data.id
    await api("POST", `/api/session/${session}/command`, { name: "wiki", text })
    await api("POST", `/api/experimental/session/${session}/wait`)
    const request = await until(() => captured?.name === name && captured, name)
    assert.ok(request.all.includes(text), `${name} lost arguments`)
    assert.equal(request.all.split(expected).length - 1, 1, `${name} skill attachment`)
    if (expected !== wiki.content) assert.ok(!request.all.includes(wiki.content))
    checks.push({ name, verdict: "PASS", session })
  }
  await wikiCommand(builtin.api, "wiki command preview", `预览记录的差异，先不写入\n${wikiCase}`, wiki.content)
  for (const [label, text, expected] of [["inline", "当然这一轮我们的讨论很有建设性，先 /wiki 保存一下", 1], ["quoted", "如何使用 `/wiki` 保存？", 0], ["raw", "/wiki ask 缓存策略", 1]]) {
    const request = await prompt(builtin.api, `wiki-${label}`, "sisyphus", undefined, text)
    assert.equal(request.all.split(wiki.content).length - 1, expected, `wiki prompt: ${text}`)
    assert.ok(request.all.includes(text))
  }
  checks.push({ name: "raw slash and inline wiki requests, quoted example excluded", verdict: "PASS" })
  checks.push({ name: "wiki opt-in, shared update instructions and sibling CLI", verdict: "PASS", session: attached.session,
    contentSha256: hash(wiki.content), wikiUpdateSha256: hash(wikiUpdate) })
  assert.equal(homerepo?.autoinvoke, false)
  assert.equal(homerepo.path, "skill://homerepo/SKILL.md")
  assert.ok(homerepo.description.trim())
  checkBundledBody(homerepo)
  assert.equal(skills.find((skill) => skill.id === "demo-auto")?.autoinvoke, true)
  assert.equal(skills.find((skill) => skill.id === "demo-manual")?.autoinvoke, false)
  checks.push({ name: "registry and bundled content", verdict: "PASS", id: homerepo.id, path: homerepo.path, autoinvoke: homerepo.autoinvoke, contentSha256: hash(homerepo.content) })
  for (const agent of ["sisyphus", "hephaestus"]) {
    const request = agent === "sisyphus" ? normal : await prompt(builtin.api, `ambient-${agent}`, agent)
    const available = request.instructions.match(/<available_skills>[\s\S]*?<\/available_skills>/)?.[0]
    assert.ok(available?.includes("demo-auto"))
    for (const id of ["homerepo", "demo-manual"]) assert.ok(!available?.includes(id), `${id} leaked into ${agent} <available_skills>`)
    const rendered = request.instructions.replace(/<available_skills>[\s\S]*?<\/available_skills>/g, "")
      .replace(/^- homerepo (?:\(\d+ tools,[^)]*\)|\/\/ Inspect, create, bind, and clean up task worktrees).*$/gm, "")
      .replaceAll(/tools\.homerepo(?:\.\w+)?/g, "")
    assert.ok(rendered.includes("demo-auto"))
    for (const { id, description, content } of lifecycle) {
      // Match the ID, not incidental prose such as "multi-ticket".
      const token = new RegExp(`\\b${id}\\b`)
      assert.doesNotMatch(available, token, `${id} listed in ${agent} skill catalog`)
      assert.doesNotMatch(rendered, token, `${id} listed in ${agent} prompt`)
      assert.ok(!request.all.includes(description) && !request.all.includes(content), `${id} loaded for ${agent}`)
    }
    for (const id of ["homerepo", "demo-manual"]) assert.ok(!rendered.includes(id), `${id} leaked into ${agent}`)
    assert.ok(!request.instructions.includes(homerepo.description))
    assert.ok(!request.instructions.includes(homerepo.content))
    checks.push({ name: `${agent} ambient filtering`, verdict: "PASS", session: request.session, automaticInHostAndAgent: true, manualAbsent: true })
  }
  for (const intent of ["init", "audit", "upgrade"]) {
    const text = `${intent} QA_${intent}_REQUEST`
    const explicit = await prompt(builtin.api, `explicit-homerepo-${intent}`, "sisyphus", [{ id: "homerepo" }], text)
    assert.ok(explicit.all.includes(text))
    assert.ok(explicit.all.includes(homerepo.content))
    checks.push({ name: "explicit skill attachment", intent, verdict: "PASS", session: explicit.session, completeBodyDelivered: true })
  }
  const workspace = (...args) => execFileSync(process.execPath, [helper, ...args], { env, cwd: project, encoding: "utf8" })
  workspace("init")
  assert.ok(!existsSync(join(project, "Workspace.md")))
  workspace("init", "--apply")
  for (const id of ["wiki", "i-wiki"]) {
    const use = await prompt(builtin.api, `fidelity-${id}`, "sisyphus", [{ id }], wikiCase)
    assert.ok(use.all.includes(wikiCase) && use.all.includes(wikiUpdate))
    checks.push({ name: `${id} structured source and shared rules delivered`, verdict: "PASS", inputSha256: hash(wikiCase), session: use.session })
  }
  assert.equal(digest(join(project, "Workspace.md")), digest(join(root, "src/workspace/guide.md")))
  for (const [intent, text] of [["record", "记录一下这里的缓存方式"], ["preview", "更新缓存说明，先给我看差异"], ["lookup", "这里怎么缓存的？"]]) {
    const use = await prompt(builtin.api, `wiki-${intent}`, "sisyphus", [{ id: "wiki" }], text)
    assert.ok(use.all.includes(wiki.content) && use.all.includes(text))
    checks.push({ name: `wiki ${intent} request and skill delivered`, verdict: "PASS", session: use.session })
  }
  for (const id of [...legacy, ...lifecycle.map((skill) => skill.id)]) {
    assert.ok(!existsSync(join(project, ".agents/skills", id, "SKILL.md")), `${id} was scaffolded`)
  }
  checks.push({ name: "no lifecycle skill scaffolding", verdict: "PASS" })
  workspace("todo", "add", "Review refunds")
  workspace("todo", "done", "T-001", "review confirmed")
  assert.match(workspace("weekly", "report"), /review confirmed/)
  assert.match(workspace("wiki", "lint"), /^OK/)
  checks.push({ name: "CLI preview, setup, task, weekly ledger and lint", verdict: "PASS", sha256: digest(helper) })
  const assertRoot = (instructions, expected, inactive) => {
    assert.ok(instructions.includes(join(project, expected)), `no active ${expected} in host prompt`)
    assert.ok(!instructions.includes(inactive), `inactive ${inactive} in host prompt`)
  }
  assertRoot(normal.instructions, ".iolaus/plans", "work/plans")
  workspace("plans", "visible", "--apply")
  assert.equal(workspace("plans").trim(), "work/plans")
  for (const agent of ["prometheus", "momus", "sisyphus"]) {
    const use = agent === "sisyphus"
      ? await prompt(builtin.api, `visible-${agent}`, agent, [{ id: "i-spec" }], specCase)
      : await prompt(builtin.api, `visible-${agent}`, agent)
    assertRoot(use.instructions, "work/plans", ".iolaus/plans")
    if (agent === "sisyphus") {
      const spec = lifecycle.find(skill => skill.id === "i-spec")
      assert.ok(use.all.includes(spec.content) && use.all.includes(specCase))
      checks.push({ name: "complete video case and spec skill delivered on both roots", verdict: "PASS", inputSha256: hash(specCase), session: use.session })
    }
    if (agent === "prometheus") assert.ok(use.instructions.includes("work/plans/<plan>/spec.md"))
    checks.push({ name: `visible plan root in ${agent} context`, verdict: "PASS" })
  }
  active = "reused-after-switch"; captured = undefined
  await builtin.api("POST", `/api/session/${normal.session}/prompt`, { text: "Locate my plan.", delivery: "queue" })
  await builtin.api("POST", `/api/experimental/session/${normal.session}/wait`)
  const reused = await until(() => captured?.name === active && captured, active)
  assertRoot(reused.instructions, "work/plans", ".iolaus/plans")
  checks.push({ name: "existing session receives the selected root after CLI switch", verdict: "PASS" })
  isolate(builtin.entry.server, "builtin")
  await stop(builtin.entry)
  userSkill(project, "homerepo", "disable-model-invocation: true", "USER_HOMEREPO_OVERRIDE")
  userSkill(project, "i-spec", "disable-model-invocation: true", "USER_I_SPEC_OVERRIDE")
  userSkill(project, "wiki", "disable-model-invocation: true", "USER_WIKI_OVERRIDE")
  userSkill(project, "to-spec", "disable-model-invocation: true", "USER_LEGACY_SPEC")
  const override = await start()
  await wikiCommand(override.api, "wiki command respects project skill", "ask QA_OVERRIDE", "USER_WIKI_OVERRIDE")
  const invoked = await prompt(override.api, "explicit-user-override", "sisyphus", [{ id: "homerepo" }])
  const registry = (await override.api("GET", "/api/skill")).data
  for (const { id, path, content } of lifecycle) {
    const selected = registry.find((skill) => skill.id === id)
    const expected = id === "i-spec" ? "USER_I_SPEC_OVERRIDE" : content
    assert.equal(selected?.path, id === "i-spec" ? join(project, ".agents/skills/i-spec/SKILL.md") : path)
    assert.equal(selected.autoinvoke, false)
    assert.equal(selected.content.trim(), expected)
    const use = await prompt(override.api, `override-${id}`, "sisyphus", [{ id }])
    assert.ok(use.all.includes(expected))
    if (id === "i-spec") assert.ok(!use.all.includes(content))
    checks.push({ name: `${id} attachment with project override`, verdict: "PASS", session: use.session })
  }
  assert.equal(registry.find((skill) => skill.id === "to-spec")?.content.trim(), "USER_LEGACY_SPEC")
  for (const skill of [...skills, ...registry]) {
    if (legacy.includes(skill.id)) assert.notEqual(skill.path, `skill://${skill.id}/SKILL.md`)
  }
  checks.push({ name: "no legacy lifecycle builtins", verdict: "PASS", ids: legacy })
  for (const name of ["todo", "daily", "weekly", "retro"]) {
    active = name; captured = undefined
    const session = (await override.api("POST", "/api/session", { agent: "sisyphus", model: { providerID: "openai", id: "gpt-5.5" }, location: { directory: project } })).data.id
    await override.api("POST", `/api/session/${session}/command`, { name, text: "QA_WORKSPACE_ARGUMENT" })
    await override.api("POST", `/api/experimental/session/${session}/wait`)
    const request = await until(() => captured?.name === name && captured, name)
    assert.ok(request.all.includes(`Request for /${name}: QA_WORKSPACE_ARGUMENT`))
    checks.push({ name: `project /${name} argument expansion`, verdict: "PASS", session })
    if (name !== "weekly") continue
    const fingerprint = () => hash(JSON.stringify([...readdirSync(project, { recursive: true, encoding: "utf8" })
      .filter(path => !path.startsWith(".git/")).sort().map(path => [path, statSync(join(project, path)).isFile() ? digest(join(project, path)) : "dir"]),
      digest(join(config, "opencode/opencode.json")), digest(join(iolaus, "iolaus.json"))]))
    const baseline = fingerprint()
    const worker = await weeklyWorker(url => weeklyPage(url, [{ id: 88, project: "fixture", created_at: "2025-01-02T12:00Z",
      completed: "org/shop#88 refactor; PR checks passed; dev CI failed", title: "org/shop#88 paired evaluation" }]))
    try {
      for (const [step, text] of [["unconfirmed", "evidence"], ["confirmed", "evidence --project fixture"], ["withdrawn", "evidence without memory"], ["new-session", "progress"]]) {
        active = `weekly-${step}`; captured = undefined
        const target = step === "new-session" ? (await override.api("POST", "/api/session", { agent: "sisyphus", location: { directory: project } })).data.id : session
        await override.api("POST", `/api/session/${target}/command`, { name, text })
        await override.api("POST", `/api/experimental/session/${target}/wait`)
        const expanded = await until(() => captured?.name === active && captured, active)
        assert.ok(expanded.all.includes(`Request for /weekly: ${text}`))
        const count = worker.requests.length
        // The mock has no reasoning or tools. Exercise the corresponding explicit argv separately.
        const args = step === "confirmed" ? ["--project", "fixture"] : []
        const output = await new Promise((done, fail) => execFile(process.execPath, [helper, "weekly", "evidence", "2025-W01", ...args],
          { cwd: project, env: { ...env, IOLAUS_WEEKLY_WORKER: worker.origin } }, (error, stdout) => error ? fail(error) : done(stdout)))
        assert.equal(worker.requests.length - count, args.length ? 2 : 0)
        assert.ok(worker.requests.every(url => url.searchParams.get("project") === "fixture"))
        assert.match(output, args.length ? /dev CI failed/ : /disabled/)
        if (args.length) { assert.match(output, /PR checks passed/); assert.equal(output.match(/org\/shop#88 →/g)?.length, 1) }
        assert.equal(fingerprint(), baseline)
        checks.push({ name: active, verdict: "PASS", session: target, requests: worker.requests.length - count, workspaceAndConfig: baseline })
      }
    } finally { await worker.close() }
  }
  const selected = registry.find((skill) => skill.id === "homerepo")
  assert.equal(selected.content.trim(), "USER_HOMEREPO_OVERRIDE")
  assert.equal(selected.path, join(project, ".agents/skills/homerepo/SKILL.md"))
  assert.ok(invoked.all.includes("USER_HOMEREPO_OVERRIDE"))
  assert.ok(!invoked.all.includes(homerepo.content))
  checks.push({ name: "user override precedence and invocation", verdict: "PASS", session: invoked.session })
  const traces = readFileSync(join(evidence, "trace.ndjson"), "utf8").trim().split("\n").map((line) => JSON.parse(line))
  const registrations = traces.filter((entry) => entry.event === "iolaus.skills.registered")
  assert.ok(registrations.some((entry) => entry.registered.includes("homerepo")))
  assert.ok(registrations.every((entry) => Array.isArray(entry.registered) && Array.isArray(entry.skipped)))
  for (const id of legacy) assert.ok(registrations.every((entry) => !entry.registered.includes(id) && !entry.skipped.includes(id)), `plugin claimed ${id}`)
  checks.push({ name: "legacy IDs remain user-owned", verdict: "PASS" })
  checks.push({ name: "registration traces", verdict: "PASS", registrations,
    observation: "This host applies the project skill source after the plugin transform; the later user definition wins. Pre-existing ID skipping is covered by unit tests." })
  isolate(override.entry.server, "override")
  assert.deepEqual(errors, [])
} catch (error) { failure = String(error.stack ?? error) }
finally {
  try {
    for (const entry of processes) await stop(entry)
    cleanup.processesGone = processes.every((entry) => !signal(entry.server, 0))
    cleanup.descendantsGone = await until(() => [...childPIDs].every((pid) => {
      try { process.kill(pid, 0); return false } catch (error) { if (error.code !== "ESRCH") throw error; return true }
    }), "descendant cleanup", 5000)
  } catch (error) { failure ??= String(error.stack ?? error) }
  mock.closeAllConnections()
  if (mock.listening) await new Promise((done) => mock.close(done))
  cleanup.mockClosed = !mock.listening
  save("requests.json", requests)
  writeFileSync(join(evidence, "server.log"), processes.map((entry) => entry.log).join("\n").replace(/server password \S+/g, "server password <REDACTED>"))
  if (sandbox) rmSync(sandbox, { recursive: true, force: true })
  cleanup.sandboxRemoved = !sandbox || !existsSync(sandbox)
}
const after = hostState()
cleanup.hostConfigUnchanged = Object.keys(before).every((path) => before[path] === after[path])
save("host-state.json", { before, after })
if (!Object.values(cleanup).every(Boolean)) failure ??= "sandbox cleanup or host config isolation failed"
const receipt = { verdict: failure ? "FAIL" : "PASS", failure, version, binary,
  command: `node script/qa-homerepo-skill.mjs ${relative(root, evidence)}`,
  checks, errors, cleanup, pluginSha256: digest(join(root, "dist/index.js")),
  limitations: ["Local mock provider verifies host-delivered skill content and visibility, not external model compliance with the interactive workflow."] }
save("receipt.json", receipt)
console.log(JSON.stringify(receipt, null, 2))
process.exitCode = failure ? 1 : 0
