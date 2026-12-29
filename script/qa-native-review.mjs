import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import http from "node:http"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"

const formal = "Review the current diff for duplicate charge and status stuck. QA_FORMAL"
const advice = "Explain the difference between a set and a list. QA_ADVICE"
const delta = "Delta recheck the changed file and dependent tests. QA_DELTA"
const recheck = "复审上轮问题，检查新回归。QA_RECHECK"
const verdict = "Checked the current change.\nVERDICT: PASS"
const sentinel = "QA_PRIVATE_BUN_OUTPUT"
const systemText = (body) => [body.instructions, ...body.input.filter(i => ["system", "developer"].includes(i.role))
  .map(i => typeof i.content === "string" ? i.content : i.content.map(p => p.text).join("\n"))].join("\n")

function checkFormal(body) {
  const system = systemText(body)
  const contract = system.match(/<iolaus-native-review>([\s\S]*?)<\/iolaus-native-review>/)?.[1]
  assert.ok(contract, "missing formal system contract")
  assert.match(contract, /(?:receipt|checks?|categories|passed)[^\n]{0,300}\btest\b/i)
  assert.match(system, /(?:Recovery|State|Concurrency):/)
  assert.ok(!JSON.stringify(body.input).includes(sentinel) && !system.includes(sentinel), "raw output leaked")
}

function reply(res, id, { call, text = "QA_DONE" }) {
  res.writeHead(200, { "content-type": "text/event-stream" })
  const send = event => res.write(`data: ${JSON.stringify(event)}\n\n`)
  send({ type: "response.created", response: { id, created_at: Math.floor(Date.now() / 1000), model: "gpt-5.5" } })
  const item = call ? { type: "function_call", id, call_id: id, name: call.name, arguments: "" } : { type: "message", id }
  send({ type: "response.output_item.added", output_index: 0, item })
  const delta = call ? JSON.stringify(call.args) : text
  send({ type: call ? "response.function_call_arguments.delta" : "response.output_text.delta", item_id: id, output_index: 0, delta })
  send({ type: "response.output_item.done", output_index: 0, item: call ? { ...item, arguments: delta, status: "completed" } : item })
  send({ type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } })
  res.end("data: [DONE]\n\n")
}

async function run(directory) {
  assert.ok(directory, "usage: node script/qa-native-review.mjs <fresh-evidence-dir>")
  const root = fileURLToPath(new URL("../", import.meta.url)), evidence = resolve(directory)
  mkdirSync(evidence)
  const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "qa-native-review-")))
  const project = join(sandbox, "project"), plugin = join(sandbox, "plugin"), home = join(sandbox, "home")
  const fixture = join(project, "charge.ts"), binary = process.env.QA_OPENCODE_BIN ?? "/opt/homebrew/bin/opencode"
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, OPENCODE_TEST_HOME: home, TMPDIR: sandbox, PWD: project,
    XDG_CONFIG_HOME: join(sandbox, "config"), XDG_DATA_HOME: join(sandbox, "data"), XDG_CACHE_HOME: join(sandbox, "cache"), XDG_STATE_HOME: join(sandbox, "state"),
    IOLAUS_HOME: join(home, ".iolaus"), OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1" }
  const exec = (cmd, ...args) => execFileSync(cmd, args, { cwd: project, env, encoding: "utf8" }).trim()
  const checks = {}, result = { checks, sandbox, verdict: "FAIL" }
  let server, exited, failure, owner, log = "", count = 0
  const delegate = (prompt, description) => ({ call: { name: "subagent", args: { agent: "momus", description, prompt } } })
  function route(body) {
    if (!body.tools?.length) return {}
    const first = JSON.stringify(body.input.find(i => i.role === "user") ?? "")
    const outputs = body.input.filter(i => /^(function|custom_tool)_call_output$/.test(i.type))
    if (first.includes("QA_PARENT_FORMAL")) {
      if (!outputs.length) return { call: { name: "patch", args: { patchText: "*** Begin Patch\n*** Update File: charge.ts\n@@\n-export const charge = 1\n+export const charge = 2\n*** End Patch" } } }
      if (outputs.length === 1) {
        assert.equal(readFileSync(fixture, "utf8").trim(), "export const charge = 2")
        return { call: { name: "shell", args: { command: "bun test" } } }
      }
      if (outputs.length === 2) {
        assert.ok(JSON.stringify(outputs[1]).includes(sentinel), "missing actual test output")
        return delegate(formal, "Review current diff")
      }
      const update = [systemText(body), ...body.input.map(i => JSON.stringify(i))].join("\n").match(/<iolaus-review-update>([\s\S]*?)<\/iolaus-review-update>/)?.[1]
      if (update && checks.drift && !checks.stale) {
        assert.match(update.replaceAll("\\n", "\n"), /\bstale\b/i)
        assert.match(update, /reported verdict: pass/)
        const id = update.match(/Momus (ses_\w+):/)?.[1]
        assert.ok(id)
        const next = delegate(delta, "Review affected delta")
        next.call.args.sessionID = id
        checks.stale = true
        return next
      }
      if (update && checks.delta && !checks.failReturned) {
        assert.match(update, /current; reported verdict: fail; finding IDs: CHARGE-01/)
        const next = delegate(recheck, "Recheck prior finding")
        next.call.args.sessionID = update.match(/Momus (ses_\w+):/)[1]
        checks.failReturned = true
        return next
      }
      if (update && checks.followup) {
        assert.match(update, /current; reported verdict: pass/)
        checks.returned = true
      }
    } else if (first.includes("QA_PARENT_ADVICE")) {
      if (!outputs.length) return delegate(advice, "Explain sets and lists")
      if (JSON.stringify(body.input).includes("QA_EXPLAINED")) checks.adviceReturned = true
    } else if (first.includes(formal)) {
      const input = JSON.stringify(body.input.filter(i => i.role === "user"))
      if (input.includes("QA_RECHECK")) {
        assert.match(systemText(body), /prior finding IDs \["CHARGE-01"\]/)
        checks.followup = true
        return { text: verdict }
      }
      if (input.includes("QA_DELTA")) {
        assert.match(systemText(body), /"changedFiles":1/)
        assert.match(input, /Review delta paths[^\n]+charge\.ts/)
        checks.delta = true
        return { text: "Finding [CHARGE-01]: charge.ts changed; the prior expectation needs rechecking.\nVERDICT: FAIL" }
      }
      checkFormal(body)
      assert.match(systemText(body), /Quick[^\n]+user authorization/)
      assert.match(owner, /^ses_\w+$/)
      const rows = JSON.parse(exec("sqlite3", "-readonly", "-json", join(env.IOLAUS_HOME, "iolaus.db"),
        `SELECT id,kind,category FROM session_receipts WHERE session_id='${owner}' AND ok=1 ORDER BY id`) || "[]")
      const mutation = rows.find(r => r.kind === "mutation")
      assert.ok(mutation && rows.some(r => r.kind === "command" && r.category === "test" && r.id > mutation.id))
      checks.receipts = rows
      // Hold the first reviewer response until the already-dirty tracked file changes again.
      assert.equal(readFileSync(fixture, "utf8").trim(), "export const charge = 2")
      writeFileSync(fixture, "export const charge = 3\n")
      checks.drift = true
      return { text: verdict }
    } else if (first.includes(advice)) {
      assert.doesNotMatch(systemText(body), /<iolaus-native-review>/)
      checks.advice = true
      return { text: "QA_EXPLAINED" }
    }
    return {}
  }
  const mock = http.createServer(async (req, res) => {
    if (req.url !== "/v1/responses" || req.method !== "POST") return res.writeHead(404).end()
    try {
      const chunks = []; for await (const chunk of req) chunks.push(chunk)
      reply(res, `qa_${++count}`, route(JSON.parse(Buffer.concat(chunks).toString())))
    } catch (error) { failure ??= error; res.writeHead(400).end() }
  })
  async function until(read, label) {
    const end = Date.now() + 30000
    while (Date.now() < end) {
      if (failure) throw failure
      const value = read(); if (value) return value
      await sleep(50)
    }
    throw new Error(`timeout: ${label}; ${JSON.stringify(checks)}`)
  }
  try {
    for (const dir of [project, plugin, env.IOLAUS_HOME, join(env.XDG_CONFIG_HOME, "opencode")]) mkdirSync(dir, { recursive: true })
    exec("git", "init", "-q", "-b", "main")
    writeFileSync(fixture, "export const charge = 1\n")
    writeFileSync(join(project, "charge.test.ts"), `import { expect, test } from "bun:test"\nimport { charge } from "./charge"\ntest("charge", () => { expect(charge).toBe(2); console.log("${sentinel}") })\n`)
    exec("git", "add", "charge.ts", "charge.test.ts")
    exec("git", "-c", "user.name=QA", "-c", "user.email=qa@example.invalid", "commit", "-qm", "fixture")
    cpSync(join(root, "dist"), join(plugin, "dist"), { recursive: true })
    symlinkSync(join(root, "node_modules"), join(plugin, "node_modules"), "dir")
    result.sha256 = createHash("sha256").update(readFileSync(join(plugin, "dist/index.js"))).digest("hex")
    writeFileSync(join(plugin, "package.json"), JSON.stringify({ name: "opencode-iolaus", type: "module", main: "./dist/index.js" }))
    mock.listen(0, "127.0.0.1"); await once(mock, "listening")
    const model = "openai/gpt-5.5"
    writeFileSync(join(env.IOLAUS_HOME, "iolaus.json"), JSON.stringify({ mcps: [], gh: false, astGrep: false, verify: false, claimReceipt: "nudge", models: { agents: { sisyphus: model, momus: model } } }))
    writeFileSync(join(env.XDG_CONFIG_HOME, "opencode/opencode.json"), JSON.stringify({ plugins: [{ package: join(plugin, "dist") }], model,
      permissions: ["subagent", "shell", "iolaus_model_check"].map(action => ({ action, resource: "*", effect: "allow" })),
      provider: { openai: { options: { apiKey: "mock", baseURL: `http://127.0.0.1:${mock.address().port}/v1` }, models: { "gpt-5.5": { tool_call: true, limit: { context: 200000, output: 8192 } } } } } }))
    result.version = exec(binary, "--version")
    server = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", "0"], { cwd: project, env, detached: true, stdio: ["ignore", "pipe", "pipe"] })
    exited = new Promise(done => { server.once("exit", done); server.once("error", error => { failure = error; done() }) })
    for (const stream of [server.stdout, server.stderr]) stream.on("data", chunk => { log += chunk })
    const base = await until(() => log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0], "serve")
    const password = await until(() => log.match(/server password (\S+)/)?.[1], "auth")
    async function post(path, body) {
      const response = await fetch(base + path, { method: "POST", signal: AbortSignal.timeout(15000), body: JSON.stringify(body),
        headers: { "content-type": "application/json", authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` } })
      assert.ok(response.ok, `${path}: ${response.status}`)
      const text = await response.text(); return text && JSON.parse(text)
    }
    for (const kind of ["FORMAL", "ADVICE"]) {
      const session = await post("/api/session", { agent: "sisyphus", model: { providerID: "openai", id: "gpt-5.5" }, location: { directory: project } })
      if (kind === "FORMAL") owner = session.data.id
      await post(`/api/session/${session.data.id}/prompt`, { text: `QA_PARENT_${kind}`, delivery: "queue" })
      await until(() => kind === "FORMAL" ? checks.returned : checks.advice && checks.adviceReturned, kind)
      await post(`/api/experimental/session/${session.data.id}/wait`)
    }
    assert.ok(existsSync(join(env.XDG_DATA_HOME, "opencode/opencode.db")))
    if (failure) throw failure
    result.verdict = "PASS"
  } catch (error) { result.failure = String(error.stack ?? error); throw error }
  finally {
    if (server?.pid) {
      const signal = name => { try { process.kill(-server.pid, name) } catch (error) { if (error.code !== "ESRCH") throw error } }
      signal("SIGTERM")
      await Promise.race([exited, sleep(2000, undefined, { ref: false })])
      signal("SIGKILL"); await exited
    }
    mock.closeAllConnections(); mock.close()
    rmSync(sandbox, { recursive: true, force: true })
    result.sandboxRemoved = !existsSync(sandbox)
    writeFileSync(join(evidence, "receipt.json"), JSON.stringify(result, null, 2))
  }
  console.log(result.verdict, evidence)
}

if (process.argv[2] === "--self-test") {
  const body = { input: [{ role: "developer", content: [{ text: "<iolaus-native-review>Receipt: test\nState:</iolaus-native-review>" }] }] }
  checkFormal(body)
  assert.throws(() => checkFormal({ ...body, instructions: sentinel }), /raw output leaked/)
  assert.throws(() => checkFormal({ input: [{ role: "user", content: systemText(body) }] }), /missing formal/)
  assert.throws(() => checkFormal({ input: [], instructions: systemText(body).replace("test", "lint") }))
  console.log("native review mock checks passed")
} else await run(process.argv[2])
