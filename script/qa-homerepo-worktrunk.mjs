import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const evidence = resolve(process.argv[2] ?? join(root, ".iolaus/evidence/homerepo-worktrunk"))
assert.ok(evidence.startsWith(join(root, ".iolaus/evidence/")))
if (!process.argv[2] && existsSync(join(evidence, "receipt.json"))) {
  mkdirSync(join(evidence, "history"), { recursive: true })
  const previous = mkdtempSync(join(evidence, "history/previous-"))
  const files = ["receipt.json", "requests.json", ...["absent", "stub", "timeout"].flatMap((mode) => [`${mode}-calls.json`, `${mode}-trace.ndjson`, `${mode}-snapshot.json`, `${mode}-server.log`])]
  for (const file of files) if (existsSync(join(evidence, file))) renameSync(join(evidence, file), join(previous, file))
}
assert.ok(!existsSync(join(evidence, "receipt.json")), "Use a fresh evidence directory")
mkdirSync(evidence, { recursive: true })
const binary = process.env.QA_OPENCODE_BIN ?? "/opt/homebrew/bin/opencode"
const hash = (path) => existsSync(path) ? createHash("sha256").update(readFileSync(path)).digest("hex") : "absent"
const hostState = () => Object.fromEntries([".iolaus/iolaus.json", ".config/opencode/opencode.json", ".config/opencode/opencode.jsonc", ".config/opencode/cli.json"].map((path) => [path, hash(join(homedir(), path))]))
const before = hostState(), checks = [], cleanups = [], requests = [], errors = []
const delay = (ms) => new Promise((done) => setTimeout(done, ms))
const until = async (read, label, ms = 60000) => {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) { const value = await read(); if (value) return value; await delay(50) }
  throw new Error(`Timed out: ${label}`)
}
const code = {
  create: `search({namespace:"homerepo"});
    const created = await tools.homerepo.create({repo:{reference:"repo"},branch:"task/live",slug:"live"});
    if (!created.ok) throw new Error(JSON.stringify(created));
    const skipped = await tools.homerepo.create({repo:{reference:"repo"},branch:"task/skipped",slug:"skipped",hydrate:false});
    if (!skipped.ok || skipped.hydration !== undefined) throw new Error(JSON.stringify(skipped));
    return {verdict:"QA_PASS_create",created,skipped};`,
  flow: `return await tools.flow.start({name:"Worktrunk provenance",reference:"repo",baseRef:"origin/main",nodes:[{id:"work",agent:"quick",worktree:true,prompt:"QA:worker"}]});`,
}
const mock = http.createServer(async (request, response) => {
  try {
    if (request.method !== "POST" || request.url !== "/v1/responses") return response.writeHead(404).end()
    const chunks = []; for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const marker = JSON.stringify((body.input ?? []).find((item) => item.type === "message" && item.role === "user") ?? "").match(/QA:(\w+)/)?.[1]
    const outputs = (body.input ?? []).filter((item) => ["function_call_output", "custom_tool_call_output"].includes(item.type)).map((item) => typeof item.output === "string" ? item.output : JSON.stringify(item.output))
    const call = marker && code[marker] && !outputs.length && body.tools?.length ? { name: "execute", args: { code: code[marker] } } : undefined
    requests.push({ marker, outputs, call: call?.name }); assert.ok(requests.length < 50)
    const id = `qa_${requests.length}`, send = (event) => response.write(`data: ${JSON.stringify(event)}\n\n`)
    response.writeHead(200, { "content-type": "text/event-stream" })
    send({ type: "response.created", response: { id, created_at: Math.floor(Date.now() / 1000), model: body.model } })
    const item = call ? { type: "function_call", id, call_id: id, name: call.name, arguments: "" } : { type: "message", id }
    send({ type: "response.output_item.added", output_index: 0, item })
    if (call) {
      const args = JSON.stringify(call.args)
      send({ type: "response.function_call_arguments.delta", item_id: id, output_index: 0, delta: args })
      send({ type: "response.output_item.done", output_index: 0, item: { ...item, arguments: args, status: "completed" } })
    } else {
      send({ type: "response.output_text.delta", item_id: id, output_index: 0, delta: `QA_DONE ${marker ?? "title"}` })
      send({ type: "response.output_item.done", output_index: 0, item })
    }
    send({ type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } })
    response.end("data: [DONE]\n\n")
  } catch (error) { errors.push(String(error)); response.writeHead(500).end(String(error)) }
})

let version, failure
async function runMode(mode) {
  const sandbox = realpathSync(mkdtempSync(join(evidence, `sandbox-${mode}-`)))
  const project = join(sandbox, "project"), repo = join(sandbox, "repo"), home = join(sandbox, "home"), config = join(sandbox, "config"), iolaus = join(home, ".iolaus")
  const trace = join(evidence, `${mode}-trace.ndjson`), callsPath = join(sandbox, "wt-calls.ndjson")
  let server, exited, log = ""
  const cleanup = { mode, processGone: false, sandboxRemoved: false }
  try {
    for (const path of [project, repo, home, join(config, "opencode"), iolaus]) mkdirSync(path, { recursive: true })
    const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } }).trim()
    git("-C", project, "init", "-b", "main")
    assert.equal(realpathSync(git("-C", project, "rev-parse", "--show-toplevel")), project)
    git("init", "-b", "main")
    writeFileSync(join(repo, "README.md"), "Worktrunk live QA\n")
    writeFileSync(join(repo, ".gitignore"), ".cache/\n")
    writeFileSync(join(repo, ".worktreeinclude"), ".cache/\n")
    git("add", ".")
    git("-c", "user.name=QA", "-c", "user.email=qa@example.test", "-c", "commit.gpgsign=false", "commit", "-m", "fixture")
    const prod = git("rev-parse", "HEAD")
    git("update-ref", "refs/remotes/origin/main", prod)
    mkdirSync(join(repo, ".cache")); writeFileSync(join(repo, ".cache/artifact"), "cached data\n")
    const wt = join(sandbox, "wt.cjs")
    if (mode !== "absent") {
      writeFileSync(wt, `#!${process.execPath}
const fs = require('node:fs'), cp = require('node:child_process'), path = require('node:path');
const args=process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(callsPath)},JSON.stringify({args,cwd:process.cwd(),prompt:process.env.GIT_TERMINAL_PROMPT,color:process.env.NO_COLOR})+'\\n');
if(args[0]==='--version') console.log('wt 0.40.0');
else if(args.includes('--help')) console.log('--require-include --format <FORMAT>');
else if(${mode === "timeout"}) { process.on('SIGTERM',()=>{}); setTimeout(()=>process.exit(0),7000); }
else {
  if(JSON.stringify(args)!==JSON.stringify(['step','copy-ignored','--require-include','--format=json'])) throw new Error('unsafe argv');
  if(process.env.GIT_TERMINAL_PROMPT!=='0'||process.env.NO_COLOR!=='1') throw new Error('unsafe env');
  const source=${JSON.stringify(repo)};
  if(!fs.existsSync(path.join(source,'.worktreeinclude'))) console.log(JSON.stringify({outcome:'copied',files:0,bytes:0,reflinked:0,written:0,reason:'require-include-no-worktreeinclude'}));
  else {
    fs.mkdirSync('.cache',{recursive:true});
    cp.execFileSync('/bin/cp',['-c',path.join(source,'.cache/artifact'),'.cache/artifact'],{stdio:['ignore','pipe','pipe']});
    console.log(JSON.stringify({outcome:'copied',files:1,bytes:12,reflinked:1,written:0}));
  }
}
`)
      chmodSync(wt, 0o755)
    }
    writeFileSync(join(project, "opencode.json"), JSON.stringify({ references: { repo: { path: repo } } }))
    writeFileSync(join(iolaus, "iolaus.json"), JSON.stringify({ mcps: [], gh: false, astGrep: false, verify: false, claimReceipt: false, referenceMcp: false,
      homeRepo: { worktrunk: { timeoutMs: 1000 }, homes: [{ root: project, repositories: [{ path: repo, prodBranch: "main" }] }] }, models: { categories: { quick: "openai/gpt-5.5" } } }))
    writeFileSync(join(config, "opencode/opencode.json"), JSON.stringify({ plugins: [{ package: join(root, "dist") }], model: "openai/gpt-5.5", default_agent: "build",
      permissions: [{ action: "*", resource: "*", effect: "allow" }],
      policies: [{ action: "provider.use", resource: "*", effect: "deny" }, { action: "provider.use", resource: "openai", effect: "allow" }],
      providers: { openai: { package: "@opencode/ai/providers/openai/responses", settings: { apiKey: "mock", baseURL: `http://127.0.0.1:${mock.address().port}/v1` },
        models: { "gpt-5.5": { tool_call: true, limit: { context: 200000, output: 8192 } } } } } }))
    const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: sandbox, IOLAUS_HOME: iolaus, IOLAUS_TRACE: trace, IOLAUS_WT_BIN: wt,
      XDG_CONFIG_HOME: config, XDG_DATA_HOME: join(sandbox, "data"), XDG_CACHE_HOME: join(sandbox, "cache"), XDG_STATE_HOME: join(sandbox, "state"),
      OPENCODE_TEST_HOME: home, OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1" }
    version = execFileSync(binary, ["--version"], { cwd: project, env, encoding: "utf8" }).trim()
    server = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", "0"], { cwd: project, env, detached: true, stdio: ["ignore", "pipe", "pipe"] })
    exited = once(server, "exit")
    for (const stream of [server.stdout, server.stderr]) stream.on("data", (chunk) => { log += chunk })
    const base = await until(() => log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0], "server")
    const password = await until(() => log.match(/server password (\S+)/)?.[1], "password")
    const api = async (method, path, body) => {
      const url = new URL(path, base); url.searchParams.set("location[directory]", project)
      const response = await fetch(url, { method, signal: AbortSignal.timeout(60000), headers: { "content-type": "application/json", authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` }, ...(body ? { body: JSON.stringify(body) } : {}) })
      const text = await response.text(); assert.ok(response.ok, `${path}: ${response.status} ${text}`)
      return text ? JSON.parse(text) : undefined
    }
    const start = async (marker) => {
      const session = (await api("POST", "/api/session", { agent: "build", location: { directory: project } })).data.id
      await api("POST", `/api/session/${session}/prompt`, { text: `QA:${marker}`, delivery: "queue" })
      await api("POST", `/api/experimental/session/${session}/wait`)
      return session
    }
    const offset = requests.length
    await start("create")
    const outputs = requests.slice(offset).flatMap((entry) => entry.outputs)
    assert.ok(outputs.some((output) => output.includes("QA_PASS_create")), outputs.join("\n"))
    assert.equal(git("-C", join(sandbox, "repo-wt/live"), "rev-parse", "HEAD"), prod)
    assert.equal(existsSync(join(sandbox, "repo-wt/skipped/.cache/artifact")), false)
    const session = await start("flow")
    const snapshot = await until(async () => {
      const view = (await api("POST", "/api/rpc/iolaus-dag/snapshot", { input: { sessionID: session } })).output
      return view.runs[0]?.status === "completed" ? view : undefined
    }, "completed Flow")
    const run = snapshot.runs[0], worker = run.nodes[0]
    assert.equal(worker.createdFromRef, "origin/main"); assert.equal(worker.createdFromOid, prod)
    assert.equal(git("-C", worker.directory, "rev-parse", "HEAD"), prod)
    const events = readFileSync(trace, "utf8").trim().split("\n").map(JSON.parse)
    assert.ok(events.some((event) => event.event === `iolaus.worktrunk.${mode !== "absent" ? "registered" : "unavailable"}`))
    const hydrated = events.filter((event) => event.event === "iolaus.homerepo.hydrated")
    assert.equal(hydrated.length, 2, "manual plus fresh Flow, never hydrate:false")
    if (mode === "stub") {
      assert.deepEqual(worker.worktreeHydration, { provider: "worktrunk", status: "ok", files: 1, reflinked: 1 })
      assert.ok(hydrated.every((event) => event.status === "ok" && event.copyIgnored.files === 1 && event.copyIgnored.reflinked === 1))
      for (const path of [join(sandbox, "repo-wt/live"), worker.directory]) assert.equal(readFileSync(join(path, ".cache/artifact"), "utf8"), "cached data\n")
      const calls = readFileSync(callsPath, "utf8").trim().split("\n").map(JSON.parse)
      assert.equal(calls.filter((call) => !call.args.includes("--help") && call.args[0] === "step").length, 2)
      writeFileSync(join(evidence, "stub-calls.json"), JSON.stringify(calls, null, 2))
    } else if (mode === "timeout") {
      assert.equal(worker.worktreeHydration?.status, "failed")
      assert.match(worker.worktreeHydration.error, /ETIMEDOUT/)
      assert.ok(hydrated.every((event) => event.status === "failed" && event.durationMs < 4000 && /ETIMEDOUT/.test(event.copyIgnored.error)))
      assert.equal(existsSync(join(sandbox, "repo-wt/live/.cache/artifact")), false)
      writeFileSync(join(evidence, "timeout-calls.json"), JSON.stringify(readFileSync(callsPath, "utf8").trim().split("\n").map(JSON.parse), null, 2))
    } else {
      assert.equal(worker.worktreeHydration, undefined)
      assert.ok(hydrated.every((event) => event.status === "skipped" && event.reason === "not_found"))
      assert.equal(existsSync(join(sandbox, "repo-wt/live/.cache/artifact")), false)
    }
    const rows = execFileSync("sqlite3", ["-readonly", join(iolaus, "iolaus.db"), "SELECT owner_kind,phase,base_oid FROM worktree_creations ORDER BY owner_kind"], { encoding: "utf8" }).trim().split("\n")
    assert.equal(rows.length, 3); assert.ok(rows.every((row) => row.endsWith(`|created|${prod}`)))
    assert.equal(git("branch", "--show-current"), "main"); assert.equal(git("status", "--porcelain"), "")
    const files = execFileSync("lsof", ["-Fn", "-p", String(server.pid)], { encoding: "utf8" })
    const databases = files.split("\n").filter((line) => /^n.*\.db(?:-(?:wal|shm))?$/.test(line)).map((line) => line.slice(1))
    assert.ok(databases.includes(join(iolaus, "iolaus.db"))); assert.ok(databases.every((path) => path.startsWith(`${sandbox}/`)))
    writeFileSync(join(evidence, `${mode}-snapshot.json`), JSON.stringify(snapshot, null, 2))
    checks.push({ mode, verdict: "PASS", checks: ["probe trace", "native manual creation", "hydrate:false", "Flow pinned Git creation", "RPC provenance", "hydration receipt", "created database receipts", "main checkout unchanged", "isolated databases", "isolated project Git root"], rows, runID: run.runID })
  } finally {
    if (server?.pid) {
      try { process.kill(-server.pid, "SIGTERM") } catch {}
      await Promise.race([exited, delay(5000)])
      try { process.kill(-server.pid, "SIGKILL") } catch {}
      await until(() => { try { process.kill(-server.pid, 0); return false } catch { return true } }, "cleanup", 5000)
      cleanup.processGone = true
    }
    writeFileSync(join(evidence, `${mode}-server.log`), log.replace(/server password \S+/g, "server password <REDACTED>"))
    rmSync(sandbox, { recursive: true, force: true }); cleanup.sandboxRemoved = !existsSync(sandbox); cleanups.push(cleanup)
  }
}
try {
  mock.listen(0, "127.0.0.1"); await once(mock, "listening")
  for (const mode of ["absent", "stub", "timeout"]) await runMode(mode)
  assert.deepEqual(errors, [])
} catch (error) { failure = String(error.stack ?? error) }
finally {
  mock.closeAllConnections(); if (mock.listening) await new Promise((done) => mock.close(done))
}
const hostConfigUnchanged = JSON.stringify(before) === JSON.stringify(hostState())
if (!hostConfigUnchanged || cleanups.length !== 3 || !cleanups.every((item) => item.processGone && item.sandboxRemoved) || mock.listening) failure ??= "Isolation or cleanup failed"
const receipt = { verdict: failure ? "FAIL" : "PASS", ...(failure ? { failure } : {}), version, binary,
  command: `node script/qa-homerepo-worktrunk.mjs ${evidence}`, checks, errors, cleanup: { modes: cleanups, hostConfigUnchanged, mockClosed: !mock.listening },
  buildSha256: Object.fromEntries(["index.js", "tui.js", "prompts.js"].map((file) => [file, hash(join(root, "dist", file))])),
  limitations: ["Mock provider drives real isolated OpenCode sessions against dist; stub wt invokes macOS cp -c (clone requested, not forced or independently verified), not an installed upstream wt. Reflink counts are stub-reported."] }
writeFileSync(join(evidence, "requests.json"), JSON.stringify(requests, null, 2))
writeFileSync(join(evidence, "receipt.json"), JSON.stringify(receipt, null, 2))
console.log(JSON.stringify(receipt, null, 2)); process.exitCode = failure ? 1 : 0
