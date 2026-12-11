import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url)), evidence = resolve(process.argv[2] ?? join(root, ".iolaus/evidence/homerepo-sets-health"))
assert.ok(evidence.startsWith(join(root, ".iolaus/evidence/"))); mkdirSync(evidence, { recursive: true })
const hash = path => existsSync(path) ? createHash("sha256").update(readFileSync(path)).digest("hex") : null
const hostConfig = () => [".iolaus/iolaus.json", ".config/opencode/opencode.json", ".config/opencode/opencode.jsonc", ".config/opencode/cli.json"].map(p => hash(join(homedir(), p)))
const before = hostConfig(), sandbox = realpathSync(mkdtempSync(join(evidence, "sandbox-"))), project = join(sandbox, "project"), home = join(sandbox, "home"), iolaus = join(home, ".iolaus"), db = join(iolaus, "iolaus.db")
const names = ["shared", "api", "web"], repo = name => join(sandbox, name), checkout = (name, task) => join(sandbox, `${name}-wt`, task)
const binary = process.env.QA_OPENCODE_BIN ?? "/opt/homebrew/bin/opencode", wt = join(sandbox, "wt")
const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: sandbox, OPENCODE_TEST_HOME: home, IOLAUS_HOME: iolaus, IOLAUS_WT_BIN: wt,
  XDG_CONFIG_HOME: join(sandbox, "config"), XDG_STATE_HOME: join(sandbox, "state"), XDG_CACHE_HOME: join(sandbox, "cache"), XDG_DATA_HOME: join(sandbox, "data"),
  GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1" }
const command = (cmd, args) => execFileSync(cmd, args, { cwd: sandbox, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 15000 }).trim()
const git = (dir, ...args) => command("git", ["-C", dir, ...args]), sql = statement => command("sqlite3", ["-readonly", db, statement])
const json = (p, value) => writeFileSync(p, JSON.stringify(value, null, 2) + "\n")
const delay = ms => new Promise(done => setTimeout(done, ms))
async function until(fn, label, ms = 60000) {
  const end = Date.now() + ms
  while (Date.now() < end) { const result = await fn(); if (result) return result; await delay(100) }
  throw new Error(`Timeout: ${label}`)
}

const tasks = new Map(), results = new Map(), checks = []
// The model emits a deterministic Code Mode call. The plugin, host RPC, filesystem, Git and SQLite are real.
const provider = http.createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/v1/responses") return res.writeHead(404).end()
  try {
    const chunks = []; for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString()), input = body.input ?? []
    const marker = JSON.stringify(input.find(i => i.type === "message" && i.role === "user") ?? "").match(/QA:(\w+)/)?.[1]
    const out = input.filter(i => ["function_call_output", "custom_tool_call_output"].includes(i.type))
    if (out.length) results.set(marker, JSON.stringify(out.map(i => i.output)))
    const code = marker && !out.length && body.tools?.length && tasks.get(marker), id = `qa_${crypto.randomUUID()}`
    const send = event => res.write(`data: ${JSON.stringify(event)}\n\n`)
    res.writeHead(200, { "content-type": "text/event-stream" }); send({ type: "response.created", response: { id, model: body.model, created_at: Math.floor(Date.now() / 1000) } })
    const item = code ? { type: "function_call", id, call_id: id, name: "execute", arguments: "" } : { type: "message", id }
    send({ type: "response.output_item.added", output_index: 0, item })
    if (code) {
      const args = JSON.stringify({ code }); send({ type: "response.function_call_arguments.delta", item_id: id, output_index: 0, delta: args }); Object.assign(item, { arguments: args, status: "completed" })
    } else send({ type: "response.output_text.delta", item_id: id, output_index: 0, delta: "QA done" })
    send({ type: "response.output_item.done", output_index: 0, item }); send({ type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } }); res.end("data: [DONE]\n\n")
  } catch (err) { res.writeHead(500).end(String(err)) }
})
let server, exited, version, failure, log = ""
const cleanup = { processGone: false, mockClosed: false, sandboxRemoved: false, hostConfigUnchanged: false }
try {
  const config = join(env.XDG_CONFIG_HOME, "opencode")
  for (const dir of [iolaus, config, project, ...names.map(repo)]) mkdirSync(dir, { recursive: true })
  git(project, "init", "-b", "main")
  for (const name of names) {
    const dir = repo(name); git(dir, "init", "-b", "main"); writeFileSync(join(dir, ".gitignore"), "cache.txt\n"); writeFileSync(join(dir, ".worktreeinclude"), "cache.txt\n")
    git(dir, "add", "."); git(dir, "-c", "user.name=QA", "-c", "user.email=qa@example.test", "commit", "-qm", "baseline"); git(dir, "update-ref", "refs/remotes/origin/main", git(dir, "rev-parse", "HEAD"))
    writeFileSync(join(dir, "cache.txt"), name)
  }
  writeFileSync(wt, `#!/bin/sh\ncase "$*" in\n--version) echo 'wt 1.0.0';;\n'step copy-ignored --help') echo '--require-include --format';;\n'step copy-ignored --require-include --format=json') test -f .worktreeinclude && cp "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/cache.txt" cache.txt || exit 1; echo '{"outcome":"copied","files":1,"bytes":3,"reflinked":0,"written":1}';;\n*) exit 1;;\nesac\n`); chmodSync(wt, 0o755)
  provider.listen(0, "127.0.0.1"); await once(provider, "listening")
  json(join(project, "opencode.json"), { references: Object.fromEntries(names.map(n => [n, { path: repo(n) }])) })
  json(join(iolaus, "iolaus.json"), { mcps: [], gh: false, astGrep: false, verify: false, claimReceipt: false, referenceMcp: false, models: { categories: { quick: "openai/gpt-5.5" } },
    homeRepo: { homes: [{ root: project, repositories: names.map((n, i) => ({ path: repo(n), tags: i ? ["stack"] : ["stack", "seed"], dependsOn: i ? [names[i-1]] : [], prodBranch: "main" })) }] } })
  json(join(config, "opencode.json"), { plugins: [{ package: join(root, "dist") }], model: "openai/gpt-5.5", default_agent: "build", permissions: [{ action: "*", resource: "*", effect: "allow" }],
    providers: { openai: { package: "@opencode/ai/providers/openai/responses", settings: { apiKey: "mock", baseURL: `http://127.0.0.1:${provider.address().port}/v1` }, models: { "gpt-5.5": { tool_call: true, limit: { context: 200000, output: 8192 } } } } } })
  version = command(binary, ["--version"]); server = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", "0"], { cwd: project, env, detached: true, stdio: ["ignore", "pipe", "pipe"] }); exited = once(server, "exit")
  for (const s of [server.stdout, server.stderr]) s.on("data", chunk => { log += chunk })
  const base = await until(() => log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0], "server"), password = await until(() => log.match(/server password (\S+)/)?.[1], "password")
  const api = async (path, body) => {
    const url = new URL(path, base); url.searchParams.set("location[directory]", project)
    const r = await fetch(url, { method: "POST", signal: AbortSignal.timeout(90000), headers: { authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`, "content-type": "application/json" }, body: body && JSON.stringify(body) })
    const text = await r.text(); assert.ok(r.ok, `${path}: ${r.status} ${text}`); return text && JSON.parse(text)
  }
  const run = async (name, code) => {
    tasks.set(name, `search({namespace:'homerepo'}); const check=(ok,x)=>{if(!ok)throw new Error(JSON.stringify(x))}; ${code}; return 'PASS_${name}'`)
    const session = (await api("/api/session", { agent: "build", location: { directory: project } })).data.id
    await api(`/api/session/${session}/prompt`, { text: `QA:${name}`, delivery: "queue" }); await api(`/api/experimental/session/${session}/wait`)
    assert.ok(results.get(name)?.includes(`PASS_${name}`), `${name}: ${results.get(name)}`); checks.push({ name, session, verdict: "PASS" }); return session
  }
  // A Git ref namespace conflict fails the second real worktree add, after reservation, without creating that branch.
  git(repo("api"), "branch", "blocked")
  await run("rollback", `const r=await tools.homerepo.create_set({task:'broken',branch:'blocked/member',tag:'seed',includeDependents:true});check(r.error?.code==='SET_CREATE_FAILED'&&r.error.details.rolledBack.length===1&&!r.error.details.unresolved.length,r)`)
  assert.equal(sql("SELECT status FROM worktree_sets WHERE task_key='broken'"), "rolled_back"); assert.equal(sql("SELECT count(*) FROM worktree_creations WHERE phase='retired'"), "3")
  for (const n of names) { assert.ok(!existsSync(checkout(n, "broken"))); assert.equal(git(repo(n), "branch", "--list", "blocked/member"), ""); assert.ok(!git(repo(n), "worktree", "list").includes("broken")) }
  const owner = await run("createAndRoute", `const r=await tools.homerepo.create_set({task:'release',branch:'task/release',tag:'seed',includeDependents:true});check(r.ok&&r.items.length===3&&r.items.every(m=>m.hydration?.copyIgnored?.files===1),r);
    check(r.flowTargets.length===3,r); const flow=await tools.flow.start({name:'Worktree set QA',nodes:r.flowTargets.map(t=>({...t,id:t.reference,agent:'quick',prompt:'QA:worker'}))});check(flow.ok,flow)`)
  for (const n of names) { assert.equal(readFileSync(join(checkout(n, "release"), "cache.txt"), "utf8"), n); assert.equal(git(checkout(n, "release"), "branch", "--show-current"), "task/release") }
  assert.equal(sql("SELECT count(*) FROM worktree_set_members JOIN worktree_sets USING(set_id) WHERE task_key='release' AND status='active'"), "3"); assert.equal(sql("SELECT count(*) FROM home_worktree_bindings WHERE scope_kind='task' AND scope_key='release'"), "3")
  const snapshot = () => api("/api/rpc/iolaus-dag/snapshot", { input: { sessionID: owner } }).then(v => v.output.runs[0])
  const flow = await until(async () => { const r = await snapshot(); return r?.status === "completed" && r }, "completed set Flow")
  assert.deepEqual(flow.nodes.map(n => n.reference).sort(), [...names].sort()); assert.ok(flow.nodes.every(n => n.worktreeSet === "release" && n.worktree && n.directory === checkout(n.reference, "release")))
  checks.push({ name: "snapshot", runID: flow.runID, members: flow.nodes.map(n => ({ reference: n.reference, directory: n.directory.slice(sandbox.length+1), worktreeSet: n.worktreeSet, branch: n.branch })), verdict: "PASS" })
  await run("health", `const r=await tools.homerepo.status({tag:'stack',includeHealth:true});const repos=r.items.filter(i=>i.type==='repository'),w=r.items.filter(i=>i.type==='worktree');check(repos.length===3&&repos.every(i=>i.tags.includes('stack')&&Array.isArray(i.dependsOn)&&i.baseline.onProdBranch&&i.baseline.dirtyCount===0&&i.worktrunk.available&&i.worktrunk.version==='1.0.0'&&i.worktrunk.hasWorktreeInclude)&&w.length===6&&w.every(i=>i.mergedInProd===true&&i.ahead===0&&i.behind===0)&&r.items.some(i=>i.type==='worktree_set'&&i.members.length===3),r)`)
  await run("preview", `const r=await tools.homerepo.remove({task:'release',dryRun:true});check(r.ok&&r.dryRun&&!r.removed&&r.items.length===3&&r.items.every(i=>!i.removed),r)`)
  assert.ok(names.every(n => existsSync(checkout(n, "release")))); assert.equal(sql("SELECT status FROM worktree_sets WHERE task_key='release'"), "active")
  await run("remove", `const r=await tools.homerepo.remove({task:'release',dryRun:false});check(r.ok&&r.removed&&r.items.length===3&&r.items.every(i=>i.removedBindings===1&&i.retiredCreationID&&i.branchAction==='deleted_merged'),r)`)
  assert.equal(sql("SELECT status FROM worktree_sets WHERE task_key='release'"), "removed"); assert.equal(sql("SELECT count(*) FROM worktree_creations WHERE phase!='retired'"), "0"); assert.equal(sql("SELECT count(*) FROM home_worktree_bindings"), "0")
  for (const n of names) { assert.ok(!existsSync(checkout(n, "release"))); assert.equal(git(repo(n), "branch", "--list", "task/release"), "") }
  assert.ok((await snapshot()).nodes.every(n => !("worktreeSet" in n)))
  const databases = command("lsof", ["-Fn", "-p", String(server.pid)]).split("\n").filter(l => /^n.*\.db(?:-(?:wal|shm))?$/.test(l)).map(l => l.slice(1))
  assert.ok(databases.includes(db) && databases.every(p => p.startsWith(`${sandbox}/`))); checks.push({ name: "isolated databases", files: [...new Set(databases.map(p => p.slice(sandbox.length+1)))], verdict: "PASS" })
} catch (err) { failure = String(err.stack ?? err) }
finally {
  if (server?.pid) {
    try { process.kill(-server.pid, "SIGTERM") } catch {} await Promise.race([exited, delay(5000)])
    try { process.kill(-server.pid, "SIGKILL") } catch {}
    try { cleanup.processGone = await until(() => { try { process.kill(-server.pid, 0); return false } catch { return true } }, "process group exit", 5000) } catch (err) { failure ??= String(err) }
  }
  provider.closeAllConnections(); if (provider.listening) await new Promise(done => provider.close(done)); cleanup.mockClosed = !provider.listening
  rmSync(sandbox, { recursive: true, force: true }); cleanup.sandboxRemoved = !existsSync(sandbox); cleanup.hostConfigUnchanged = JSON.stringify(before) === JSON.stringify(hostConfig())
}
if (!Object.values(cleanup).every(Boolean)) failure ??= "Isolation or cleanup failed"
const receipt = { verdict: failure ? "FAIL" : "PASS", failure, version, command: "node script/qa-homerepo-sets.mjs", checks, cleanup,
  buildSha256: Object.fromEntries(["index.js", "tui.js", "prompts.js"].map(n => [n, hash(join(root, "dist", n))])), simulated: ["model responses", "wt executable"] }
json(join(evidence, "receipt.json"), receipt); console.log(JSON.stringify(receipt, null, 2)); process.exitCode = failure ? 1 : 0
