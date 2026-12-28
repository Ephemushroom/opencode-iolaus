import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const statusAsync = process.argv[3] === "--status-async"
const evidence = resolve(process.argv[2] ?? join(root, ".iolaus/evidence/homerepo-tools"))
assert.ok(evidence.startsWith(join(root, ".iolaus/evidence/")))
assert.ok(!existsSync(evidence), "Use a fresh evidence directory")
mkdirSync(evidence, { recursive: true })
const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-homerepo-tools-qa-")))
const project = join(sandbox, "project"), repo = join(sandbox, "repo"), home = join(sandbox, "home"), config = join(sandbox, "config"), iolaus = join(home, ".iolaus")
const binary = process.env.QA_OPENCODE_BIN ?? "/opt/homebrew/bin/opencode"
const requests = [], checks = [], errors = []
const hash = (path) => existsSync(path) ? createHash("sha256").update(readFileSync(path)).digest("hex") : "absent"
const hostState = () => Object.fromEntries([".iolaus/iolaus.json", ".config/opencode/opencode.json", ".config/opencode/opencode.jsonc"].map((path) => [path, hash(join(homedir(), path))]))
const before = hostState()
const delay = (ms) => new Promise((done) => setTimeout(done, ms))
const until = async (read, label, ms = 60000) => {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) { const value = await read(); if (value) return value; await delay(50) }
  throw new Error(`Timed out: ${label}`)
}
const code = {
  scope: `search({namespace:"homerepo"}); return await tools.homerepo.memory_scope({select:true})`,
  lifecycle: `search({namespace:"homerepo"});
    const repo = {reference:"repo"};
    const created = await tools.homerepo.create({repo,branch:"task/live",slug:"live"});
    if (!created.ok) throw new Error(JSON.stringify(created));
    const bound = await tools.homerepo.bind({repo,scope:{task:"live"},selector:{path:created.directory}});
    const resolved = await tools.homerepo.resolve({repo,selector:{binding:{task:"live"}}});
    const status = await tools.homerepo.status({repo,limit:1});
    const mismatch = await tools.homerepo.unbind({repo,scope:{task:"live"},expectedPath:created.directory,expectedBranch:"task/wrong"});
    const unbound = await tools.homerepo.unbind({repo,scope:{task:"live"},expectedPath:created.directory,expectedBranch:"task/live"});
    if (!bound.ok || !resolved.ok || resolved.directory !== created.directory || !status.ok || status.items.length !== 1 || !status.nextCursor || mismatch.error?.code !== "BINDING_MISMATCH" || !unbound.ok) throw new Error(JSON.stringify({bound,resolved,status,mismatch,unbound}));
    return {verdict:"QA_PASS_lifecycle",created,resolved,status,mismatch,unbound};`,
  denied: `search({namespace:"homerepo"}); const result = await tools.homerepo.status({repo:{reference:"repo"}}); if (result.error?.code !== "PERMISSION_DENIED") throw new Error(JSON.stringify(result)); return "QA_PASS_denied";`,
  planner: `let result; try { result = await tools.flow.start({name:"Forbidden planning worktree",nodes:[{id:"work",agent:"quick",prompt:"Plan only",worktree:true}]}); } catch(error) { result = {ok:false,error:String(error)}; } if(result.ok || !result.error.includes("worktree: true")) throw new Error(JSON.stringify(result)); return "QA_PASS_planner";`,
  flow: `return await tools.flow.start({name:"Home Repo child denial",nodes:[{id:"work",agent:"quick",prompt:"QA:child"}]});`,
  pinned: `const invalid = await tools.flow.template({template:"ultrawork",task:"invalid",baseRef:"HEAD",dryRun:true});
    if(invalid.ok || !invalid.error.includes("worktree: true")) throw new Error(JSON.stringify(invalid));
    return await tools.flow.start({name:"Pinned Flow worktree",baseRef:"origin/main",reference:"repo",nodes:[{id:"work",agent:"quick",prompt:"QA:pinnedWorker",worktree:true}]});`,
  child: `search({namespace:"homerepo"}); let result; try { result = await tools.homerepo.create({repo:{reference:"repo"},branch:"task/forbidden"}); } catch(error) { result = {error:{message:String(error)}}; } if (result.error?.code !== "IDENTITY_DENIED" && !result.error?.message?.includes("Scheduled Flow children")) throw new Error(JSON.stringify(result)); return "QA_PASS_child";`,
}
const mock = http.createServer(async (request, response) => {
  try {
    if (request.method !== "POST" || request.url !== "/v1/responses") return response.writeHead(404).end()
    const chunks = []; for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const marker = JSON.stringify((body.input ?? []).findLast((item) => item.type === "message" && item.role === "user" && JSON.stringify(item).includes("QA:")) ?? "").match(/QA:(\w+)/)?.[1]
    const outputs = (body.input ?? []).filter((item) => ["function_call_output", "custom_tool_call_output"].includes(item.type)).map((item) => typeof item.output === "string" ? item.output : JSON.stringify(item.output))
    const first = marker === "handoff" ? !requests.some(r => r.marker === marker && r.call) : !outputs.length
    const call = marker && code[marker] && first && body.tools?.length ? { name: "execute", args: { code: code[marker] } } : undefined
    // Exclude the location's initial reference synchronization, which occurs before the model turn.
    if (statusAsync && marker === "alias" && call) {
      await until(() => readFileSync(join(evidence, "trace.ndjson"), "utf8").includes('"iolaus.home_repo.synced","count":3'), "initial reference sync", 5000)
      writeFileSync(join(sandbox, "git-cwds"), "")
    }
    requests.push({ marker, outputs, call: call?.name, ...(statusAsync ? { at: Date.now() } : {}) })
    assert.ok(requests.length < 50)
    const id = `qa_${requests.length}`
    const send = (event) => response.write(`data: ${JSON.stringify(event)}\n\n`)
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
function prepareStatus(env, references, git) {
  // Ten waves of slow local reads exceed the 45s watchdog. Leave one slot for a scoped request.
  for (let i = 1; i <= 28; i++) git("worktree", "add", "--detach", join(sandbox, `tree-${i}`), "HEAD")
  const bin = join(sandbox, "bin")
  mkdirSync(bin)
  env.QA_GIT = execFileSync("/bin/sh", ["-c", "command -v git"], { env, encoding: "utf8" }).trim()
  assert.ok(env.QA_GIT.startsWith("/"))
  writeFileSync(join(bin, "git"), `#!/bin/sh
echo "$PWD" >> "$TMPDIR/git-cwds"
if [ "$1 $2 $3" = "--no-optional-locks status --porcelain=v1" ]; then
  echo "$PWD" >> "$TMPDIR/scans"
  case "$PWD" in "$TMPDIR/repo"|"$TMPDIR"/tree-*) sleep 5 ;; esac
fi
exec "$QA_GIT" "$@"
`, { mode: 0o755 })
  env.PATH = `${bin}:${env.PATH}`
  code.alias = `search({namespace:"homerepo"});
    const r = await tools.homerepo.status({reference:"second",includeHealth:true});
    const root = ${JSON.stringify(references.second.path)};
    if (!r.ok || r.nextCursor || r.items.length !== 2 || !r.items.every(i => i.reference === "second") ||
        !r.items.some(i => i.type === "repository" && i.mainRoot === root && i.baseline?.dirtyCount === 0) ||
        !r.items.some(i => i.type === "worktree" && i.path === root && i.dirtyCount === 0)) throw Error(JSON.stringify(r));
    return "QA_PASS_alias";`
  code.load = `search({namespace:"homerepo"});
    const results = await Promise.all([{}, {limit:50}, {}].map(page => tools.homerepo.status({includeHealth:true,...page})));
    for (const r of results) {
      if (!r.ok || r.nextCursor || !["repo","second","decoy"].every(ref => r.items.some(i => i.type === "repository" && i.reference === ref && i.baseline?.dirtyCount === 0)) ||
          r.items.filter(i => i.type === "worktree" && i.reference === "repo" && i.dirtyCount === 0).length !== 29) throw Error(JSON.stringify(r));
    }
    return "QA_PASS_load";`
  code.during = code.alias.replace('reference:"second"', 'repo:{reference:"second"}').replace("QA_PASS_alias", "QA_PASS_during")
}

async function probeStatus(api, base, password) {
  const run = async (name) => {
    const session = (await api("POST", "/api/session", { agent: "build", location: { directory: project } })).data.id
    await api("POST", `/api/session/${session}/prompt`, { text: `QA:${name}`, delivery: "queue" })
    await api("POST", `/api/experimental/session/${session}/wait`)
    const outputs = requests.filter(r => r.marker === name).flatMap(r => r.outputs)
    assert.ok(outputs.some(o => o.includes(`QA_PASS_${name}`)), JSON.stringify(outputs))
  }
  const scans = join(sandbox, "scans")
  const gitCwds = join(sandbox, "git-cwds")
  writeFileSync(scans, "")
  writeFileSync(gitCwds, "")
  await run("alias")
  assert.deepEqual(readFileSync(scans, "utf8").trim().split("\n"), [join(sandbox, "second")])
  const touched = new Set(readFileSync(gitCwds, "utf8").trim().split("\n").filter(path => path !== project))
  assert.deepEqual([...touched], [join(sandbox, "second")])
  checks.push({ name: "reference:second health scans only second", verdict: "PASS" })
  writeFileSync(scans, "")
  const controller = new AbortController(), beats = [], samples = []
  const result = { name: "three parallel health scans", verdict: "FAIL", pid: server.pid }
  checks.push(result)
  let streamError, stream, done = false
  try {
    const events = await fetch(new URL("/api/event", base), { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(70000)]),
      headers: { accept: "text/event-stream", authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` } })
    assert.ok(events.ok && events.headers.get("content-type")?.includes("text/event-stream"), `SSE: ${events.status}`)
    stream = (async () => {
      let buffer = ""
      for await (const chunk of events.body) {
        const frames = (buffer + Buffer.from(chunk).toString()).split(/\r?\n\r?\n/)
        buffer = frames.pop()
        for (const frame of frames) if (/^(?:event:\s*heartbeat|:\s*(?:heartbeat|keep-alive|ping)?\s*$)|"type"\s*:\s*"(?:server\.)?heartbeat"/im.test(frame)) beats.push(Date.now())
      }
      throw Error("SSE closed early")
    })().catch(error => { if (!controller.signal.aborted) streamError = error })
    const verifyListener = () => {
      const listener = execFileSync("lsof", ["-nP", "-a", "-p", String(server.pid), `-iTCP:${new URL(base).port}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8" })
      assert.equal(listener.trim(), String(server.pid))
    }
    verifyListener()
    const probe = async () => {
      const start = Date.now()
      const info = await api("GET", "/api/info")
      const ms = Date.now() - start
      assert.equal(server.exitCode, null)
      assert.equal(server.signalCode, null)
      const pid = info.data?.pid ?? info.pid
      if (pid !== undefined) assert.equal(pid, server.pid)
      samples.push({ start, ms })
    }
    await probe()
    const load = run("load").finally(() => { done = true })
    const monitor = (async () => { while (!done) { await probe(); await delay(250) } })()
    const scoped = (async () => {
      await until(() => readFileSync(scans, "utf8").includes(`${sandbox}/tree-`), "slow scan", 10000)
      const started = Date.now()
      await run("during")
      result.scopedMs = Date.now() - started
      assert.ok(!done && result.scopedMs < 5000, `Scoped read queued behind slow Git: ${result.scopedMs}ms`)
    })()
    const outcomes = await Promise.allSettled([load, monitor, scoped])
    for (const outcome of outcomes) if (outcome.status === "rejected") throw outcome.reason
    await probe()
    verifyListener()
    if (streamError) throw streamError
    const paths = readFileSync(scans, "utf8").trim().split("\n")
    const times = samples.map(s => s.ms).sort((a,b) => a-b)
    const start = requests.find(r => r.marker === "load" && r.call).at
    const end = requests.find(r => r.marker === "load" && r.outputs.some(o => o.includes("QA_PASS_load"))).at
    Object.assign(result, { samples: samples.filter(s => s.start >= start && s.start <= end).length, maxMs: times.at(-1), p95Ms: times[Math.floor(times.length * .95)],
      elapsedMs: end - start, heartbeats: beats.filter(t => t >= start && t <= end).length,
      repoScans: paths.filter(p => p === repo).length })
    assert.equal(result.repoScans, 1, "Identical concurrent calls should share one scan")
    assert.equal(new Set(paths).size, 31)
    assert.equal(paths.filter(path => path === join(sandbox, "second")).length, 2)
    assert.equal(paths.length, 32)
    assert.ok(result.elapsedMs >= 45000 && result.samples >= 120 && result.maxMs < 1500 && result.heartbeats >= 3, JSON.stringify(result))
    result.verdict = "PASS"
  } finally { controller.abort(); await stream }
}

let server, log = "", failure, version, exited
const cleanup = { processGone: false, mockClosed: false, sandboxRemoved: false, hostConfigUnchanged: false }
try {
  for (const path of [project, repo, home, join(config, "opencode"), iolaus]) mkdirSync(path, { recursive: true })
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    ...(statusAsync ? { env: { HOME: home, XDG_CONFIG_HOME: config, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1" } } : {}) }).trim()
  git("init", "-b", "main")
  writeFileSync(join(repo, "README.md"), "Live QA fixture\n")
  git("add", ".")
  git("-c", "user.name=QA", "-c", "user.email=qa@example.test", "-c", "commit.gpgsign=false", "commit", "-m", "fixture")
  const prod = git("rev-parse", "HEAD")
  git("update-ref", "refs/remotes/origin/main", prod)
  const references = { repo: { path: repo } }
  for (const path of [project, join(sandbox, "second"), join(sandbox, "decoy")]) {
    git("init", "-q", "-b", "main", path)
    if (path !== project) references[path.split("/").at(-1)] = { path }
  }
  writeFileSync(join(project, "opencode.json"), JSON.stringify({ references }))
  mock.listen(0, "127.0.0.1")
  await once(mock, "listening")
  writeFileSync(join(iolaus, "iolaus.json"), JSON.stringify({ mcps: [], gh: false, astGrep: false, verify: false, claimReceipt: false, referenceMcp: false,
    homeRepo: { homes: [{ root: project, repositories: [{ path: repo, prodBranch: "main" }] }] },
    models: { agents: { prometheus: "openai/gpt-5.5" }, categories: { quick: "openai/gpt-5.5" } } }))
  writeFileSync(join(config, "opencode/opencode.json"), JSON.stringify({ plugins: [{ package: join(root, "dist") }], model: "openai/gpt-5.5", default_agent: "build",
    permissions: [{ action: "*", resource: "*", effect: "allow" }],
    policies: [{ action: "provider.use", resource: "*", effect: "deny" }, { action: "provider.use", resource: "openai", effect: "allow" }],
    providers: { openai: { package: "@opencode/ai/providers/openai/responses", settings: { apiKey: "mock", baseURL: `http://127.0.0.1:${mock.address().port}/v1` },
      models: { "gpt-5.5": { tool_call: true, limit: { context: 200000, output: 8192 } } } } } }))
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: sandbox, IOLAUS_HOME: iolaus, IOLAUS_TRACE: join(evidence, "trace.ndjson"),
    XDG_CONFIG_HOME: config, XDG_DATA_HOME: join(sandbox, "data"), XDG_CACHE_HOME: join(sandbox, "cache"), XDG_STATE_HOME: join(sandbox, "state"),
    OPENCODE_TEST_HOME: home, OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1" }
  if (statusAsync) prepareStatus(env, references, git)
  version = execFileSync(binary, ["--version"], { cwd: project, env, encoding: "utf8" }).trim()
  server = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", "0"], { cwd: project, env, detached: true, stdio: ["ignore", "pipe", "pipe"] })
  exited = once(server, "exit")
  for (const stream of [server.stdout, server.stderr]) stream.on("data", (chunk) => { log += chunk })
  const base = await until(() => log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0], "server")
  const password = await until(() => log.match(/server password (\S+)/)?.[1], "password")
  const api = async (method, path, body) => {
    const url = new URL(path, base)
    url.searchParams.set("location[directory]", project)
    const response = await fetch(url, { method, signal: AbortSignal.timeout(60000), headers: { "content-type": "application/json", authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` }, ...(body ? { body: JSON.stringify(body) } : {}) })
    const text = await response.text()
    assert.ok(response.ok, `${method} ${path}: ${response.status} ${text}`)
    return text ? JSON.parse(text) : undefined
  }
  if (statusAsync) await probeStatus(api, base, password)
  else {
  for (const decision of ["select", "dismiss", "denied"]) {
    const permissions = decision === "denied" ? [{ action: "external_directory", resource: "*", effect: "deny" }] : []
    const session = (await api("POST", "/api/session", { agent: "build", location: { directory: project }, permissions })).data.id
    const start = requests.length
    await api("POST", `/api/session/${session}/prompt`, { text: "QA:scope decoy", delivery: "queue" })
    const output = () => requests.slice(start).flatMap(r => r.outputs).join("\n")
    if (decision !== "denied") {
      const forms = `/api/session/${session}/form`
      const form = await until(async () => {
        assert.ok(!output(), output())
        return (await api("GET", forms)).data[0]
      }, "memory selection", 15000)
      if (decision === "select") await api("POST", `${forms}/${form.id}/reply`, { answer: { targets: ["repo", "second"] } })
      else await api("DELETE", `${forms}/${form.id}`)
    }
    await api("POST", `/api/experimental/session/${session}/wait`)
    if (decision === "select") {
      for (const path of [project, repo, references.second.path]) assert.ok(output().includes(path), output())
      assert.ok(!output().includes("decoy"), output())
    } else assert.ok(output().includes(decision === "denied" ? "permission_denied" : "cancelled"), output())
    checks.push({ name: `Home memory scope: ${decision}`, verdict: "PASS" })
  }
  for (const [name, agent, permissions] of [["lifecycle", "build"], ["denied", "build", [{ action: "external_directory", resource: "*", effect: "deny" }]], ["planner", "prometheus"], ["flow", "build"]]) {
    const session = (await api("POST", "/api/session", { agent, location: { directory: project }, ...(permissions ? { permissions } : {}) })).data.id
    await api("POST", `/api/session/${session}/prompt`, { text: `QA:${name}`, delivery: "queue" })
    await api("POST", `/api/experimental/session/${session}/wait`)
    if (name === "flow") {
      await until(() => requests.some((entry) => entry.marker === "child" && entry.outputs.some((output) => output.includes("QA_PASS_child"))), "Flow child denial")
      checks.push({ name: "Flow child in-process mutation denial", verdict: "PASS", session })
    } else {
      const outputs = requests.filter((entry) => entry.marker === name).flatMap((entry) => entry.outputs)
      assert.ok(outputs.some((output) => output.includes(`QA_PASS_${name}`)), `${name}: ${outputs.join("\n")}`)
      checks.push({ name, verdict: "PASS", session })
    }
  }
  assert.equal(git("-C", join(sandbox, "repo-wt/live"), "rev-parse", "HEAD"), prod)
  assert.equal(git("branch", "--show-current"), "main")
  assert.equal(git("status", "--porcelain"), "")
  git("switch", "-c", "feature/current")
  git("-c", "user.name=QA", "-c", "user.email=qa@example.test", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "feature-only")
  writeFileSync(join(repo, "README.md"), "unfinished work\n")
  const session = (await api("POST", "/api/session", { agent: "build", location: { directory: project } })).data.id
  await api("POST", `/api/session/${session}/prompt`, { text: "QA:pinned", delivery: "queue" })
  await api("POST", `/api/experimental/session/${session}/wait`)
  const run = (await api("POST", "/api/rpc/iolaus-dag/snapshot", { input: { sessionID: session } })).output.runs[0]
  assert.equal(run?.status, "completed", JSON.stringify(run))
  const worker = run.nodes[0]
  assert.equal(worker.createdFromRef, "origin/main")
  assert.equal(worker.createdFromOid, prod)
  assert.equal(git("-C", worker.directory, "rev-parse", "HEAD"), prod)
  assert.notEqual(git("rev-parse", "HEAD"), prod)
  assert.equal(git("branch", "--show-current"), "feature/current")
  assert.equal(readFileSync(join(repo, "README.md"), "utf8"), "unfinished work\n")
  const row = execFileSync("sqlite3", ["-readonly", join(iolaus, "iolaus.db"), `SELECT owner_key,base_oid,phase FROM worktree_creations WHERE owner_kind='flow'`], { encoding: "utf8" }).trim()
  assert.equal(row, `${run.runID}:work|${prod}|created`)
  checks.push({ name: "Flow rejects a base without worktree nodes, creates from pinned origin/main, and reports durable provenance", verdict: "PASS", runID: run.runID, prod, owner: row, dirtyCheckoutPreserved: true })
  code.handoff = `search({namespace:"flow"}); const run_id = ${JSON.stringify(run.runID)};
    const snapshot = () => tools.flow.snapshot({run_id, verbose:true}); const before = await snapshot();
    const preview = (extra={}) => tools.flow.handoff({run_id, generation:1, ...extra});
    const a = await preview(), b = await preview(), edited = await preview({edits:{decision:"Local scope"}});
    const stale = await preview({generation:2}), cancelled = await preview({cancel:true});
    if(!a.ok || JSON.stringify(a)!==JSON.stringify(b) || !edited.ok || edited.candidate.revision===a.candidate.revision || stale.ok || cancelled.reason!=="cancelled") throw Error(JSON.stringify({a,b,edited,stale,cancelled}));
    if(!before.ok || JSON.stringify(before)!==JSON.stringify(await snapshot())) throw Error("Flow changed");
    return "QA_PASS_handoff";`
  const start = requests.length
  await api("POST", `/api/session/${session}/prompt`, { text: "QA:handoff", delivery: "queue" })
  await api("POST", `/api/experimental/session/${session}/wait`)
  const turns = requests.slice(start).filter(r => r.marker === "handoff")
  assert.ok(turns.some(r => r.outputs.some(o => o.includes("QA_PASS_handoff"))), JSON.stringify(turns))
  assert.equal(turns.length, 2)
  checks.push({ name: "Flow handoff: owner preview twice, edit, stale generation, cancel, identical verbose DAG before/after; memory plugin absent", verdict: "PASS", driverTurns: turns.length, extraModelCalls: 0 })
  }
  const files = execFileSync("lsof", ["-Fn", "-p", String(server.pid)], { encoding: "utf8" })
  const databases = files.split("\n").filter((line) => /^n.*\.db(?:-(?:wal|shm))?$/.test(line)).map((line) => line.slice(1))
  assert.ok(databases.includes(join(iolaus, "iolaus.db")))
  assert.ok(databases.every((path) => path.startsWith(`${sandbox}/`)))
  checks.push({ name: statusAsync ? "isolated databases" : "production OID, untouched main checkout and isolated databases", verdict: "PASS", databases: databases.map((path) => path.replace(sandbox, "<sandbox>")) })
  assert.deepEqual(errors, [])
} catch (error) { failure = String(error.stack ?? error) }
finally {
  if (server?.pid) {
    try { process.kill(-server.pid, "SIGTERM") } catch {}
    await Promise.race([exited, delay(5000)])
    try { process.kill(-server.pid, "SIGKILL") } catch {}
    try { await until(() => { try { process.kill(-server.pid, 0); return false } catch { return true } }, "cleanup", 5000); cleanup.processGone = true } catch (error) { failure ??= String(error) }
  }
  mock.closeAllConnections()
  if (mock.listening) await new Promise((done) => mock.close(done))
  cleanup.mockClosed = !mock.listening
  rmSync(sandbox, { recursive: true, force: true })
  cleanup.sandboxRemoved = !existsSync(sandbox)
  cleanup.hostConfigUnchanged = JSON.stringify(before) === JSON.stringify(hostState())
  writeFileSync(join(evidence, "requests.json"), JSON.stringify(requests, null, 2))
  writeFileSync(join(evidence, "server.log"), log.replace(/server password \S+/g, "server password <REDACTED>"))
}
if (!Object.values(cleanup).every(Boolean)) failure ??= "Isolation or cleanup failed"
const receipt = { verdict: failure ? "FAIL" : "PASS", failure, version, binary, command: `node script/qa-homerepo-tools.mjs ${evidence}${statusAsync ? " --status-async" : ""}`, checks, errors, cleanup,
  pluginSha256: hash(join(root, "dist/index.js")), limitations: ["Local mock provider drives real OpenCode Code Mode tools; no external provider or production repositories are used."] }
writeFileSync(join(evidence, "receipt.json"), JSON.stringify(receipt, null, 2))
console.log(JSON.stringify(receipt, null, 2))
process.exitCode = failure ? 1 : 0
