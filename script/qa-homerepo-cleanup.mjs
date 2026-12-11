import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url)), evidence = resolve(process.argv[2] ?? join(root, ".iolaus/evidence/homerepo-cleanup"))
assert.ok(evidence.startsWith(join(root, ".iolaus/evidence/")))
mkdirSync(evidence, { recursive: true })
const sandbox = realpathSync(mkdtempSync(join(evidence, "sandbox-"))), project = join(sandbox, "project"), repo = join(sandbox, "repo"), home = join(sandbox, "home")
const iolaus = join(home, ".iolaus"), config = join(sandbox, "config"), db = join(iolaus, "iolaus.db"), origin = join(sandbox, "origin.git")
const binary = process.env.QA_OPENCODE_BIN ?? "/opt/homebrew/bin/opencode", env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: sandbox,
  IOLAUS_HOME: iolaus, OPENCODE_TEST_HOME: home, XDG_CONFIG_HOME: config, XDG_STATE_HOME: join(sandbox, "state"), XDG_CACHE_HOME: join(sandbox, "cache"), XDG_DATA_HOME: join(sandbox, "data"),
  GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1" }
const json = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + "\n")
const command = (program, args) => execFileSync(program, args, { cwd: sandbox, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 15000, env }).trim()
const git = (cwd, ...args) => command("git", ["-C", cwd, ...args]), sql = (statement, read = true) => command("sqlite3", [...(read ? ["-readonly"] : []), db, statement])
const delay = (ms) => new Promise((done) => setTimeout(done, ms))
async function until(fn, what, ms = 60_000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) { const result = await fn(); if (result) return result; await delay(50) }
  throw new Error(`Timed out waiting for ${what}`)
}

// Only the provider is simulated. Tool discovery, permission hooks, Git, SQLite and the DAG RPC run in the host.
const tasks = new Map(), output = new Map(), checks = []
const mock = http.createServer(async (req, res) => {
  try {
    if (req.method !== "POST" || req.url !== "/v1/responses") return res.writeHead(404).end()
    const chunks = []; for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString()), input = body.input ?? []
    const marker = JSON.stringify(input.find((item) => item.type === "message" && item.role === "user") ?? "").match(/QA:(\w+)/)?.[1]
    const results = input.filter((item) => item.type === "function_call_output" || item.type === "custom_tool_call_output").map((item) => JSON.stringify(item.output))
    if (results.length) output.set(marker, results.join("\n"))
    const code = marker && !results.length && body.tools?.length && tasks.get(marker)
    const id = `qa_${crypto.randomUUID()}`, send = (event) => res.write(`data: ${JSON.stringify(event)}\n\n`)
    res.writeHead(200, { "content-type": "text/event-stream" })
    send({ type: "response.created", response: { id, created_at: Math.floor(Date.now() / 1000), model: body.model } })
    const item = code ? { type: "function_call", id, call_id: id, name: "execute", arguments: "" } : { type: "message", id }
    send({ type: "response.output_item.added", output_index: 0, item })
    if (code) {
      const args = JSON.stringify({ code })
      send({ type: "response.function_call_arguments.delta", item_id: id, output_index: 0, delta: args })
      send({ type: "response.output_item.done", output_index: 0, item: { ...item, arguments: args, status: "completed" } })
    } else {
      send({ type: "response.output_text.delta", item_id: id, output_index: 0, delta: `QA_DONE ${marker ?? "title"}` })
      send({ type: "response.output_item.done", output_index: 0, item })
    }
    send({ type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } })
    res.end("data: [DONE]\n\n")
  } catch (error) { res.writeHead(500).end(String(error)) }
})

let server, exited, version, log = "", failure
const cleanup = { processGone: false, mockClosed: false, sandboxRemoved: false }
try {
  for (const dir of [project, repo, home, join(config, "opencode"), iolaus]) mkdirSync(dir, { recursive: true })
  git(project, "init", "-b", "main"); git(repo, "init", "-b", "main"); git(repo, "config", "user.name", "QA"); git(repo, "config", "user.email", "qa@example.test")
  git(repo, "commit", "--allow-empty", "-qm", "production"); git(sandbox, "init", "--bare", origin); git(repo, "remote", "add", "origin", origin); git(repo, "push", "origin", "main")
  mock.listen(0, "127.0.0.1"); await once(mock, "listening")
  json(join(project, "opencode.json"), { references: { repo: { path: repo } } })
  json(join(iolaus, "iolaus.json"), { mcps: [], gh: false, astGrep: false, verify: false, claimReceipt: false, referenceMcp: false,
    homeRepo: { worktrunk: false, homes: [{ root: project, repositories: [{ path: repo, prodBranch: "main" }] }] }, models: { categories: { quick: "openai/gpt-5.5" } } })
  json(join(config, "opencode/opencode.json"), { plugins: [{ package: join(root, "dist") }], model: "openai/gpt-5.5", default_agent: "build", permissions: [{ action: "*", resource: "*", effect: "allow" }],
    providers: { openai: { package: "@opencode/ai/providers/openai/responses", settings: { apiKey: "mock", baseURL: `http://127.0.0.1:${mock.address().port}/v1` }, models: { "gpt-5.5": { tool_call: true, limit: { context: 200000, output: 8192 } } } } } })
  version = command(binary, ["--version"])
  server = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", "0"], { cwd: project, env, detached: true, stdio: ["ignore", "pipe", "pipe"] }); exited = once(server, "exit")
  for (const stream of [server.stdout, server.stderr]) stream.on("data", (chunk) => { log += chunk })
  const base = await until(() => log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0], "server"), password = await until(() => log.match(/server password (\S+)/)?.[1], "password")
  const api = async (path, body) => {
    const url = new URL(path, base); url.searchParams.set("location[directory]", project)
    const response = await fetch(url, { method: "POST", signal: AbortSignal.timeout(90000), headers: { "content-type": "application/json", authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` }, body: body && JSON.stringify(body) })
    const text = await response.text(); assert.ok(response.ok, `${path}: ${response.status} ${text}`); return text && JSON.parse(text)
  }
  const run = async (name, code) => {
    tasks.set(name, `search({namespace:"homerepo"}); const repo={reference:"repo"}; const check=(condition,result)=>{if(!condition) throw new Error(JSON.stringify(result))}; ${code}; return "QA_PASS_${name}"`)
    const session = (await api("/api/session", { agent: "build", location: { directory: project } })).data.id
    await api(`/api/session/${session}/prompt`, { text: `QA:${name}`, delivery: "queue" }); await api(`/api/experimental/session/${session}/wait`)
    assert.ok(output.get(name)?.includes(`QA_PASS_${name}`), `${name}: ${output.get(name)}`)
    checks.push({ name, session, verdict: "PASS" }); return session
  }
  const path = (slug) => join(sandbox, "repo-wt", slug)
  await run("create", `for(const slug of ["unpushed","pushed","merged","orphan","claimed"]){const r=await tools.homerepo.create({repo,slug,branch:"task/"+slug}); check(r.ok,r)}
    for(const slug of ["pushed","merged","orphan"]){const r=await tools.homerepo.bind({repo,scope:{task:slug},selector:{branch:"task/"+slug}});check(r.ok,r)}`)
  for (const slug of ["unpushed", "pushed"]) git(path(slug), "commit", "--allow-empty", "-qm", slug)
  git(path("pushed"), "push", "origin", "HEAD:refs/heads/published")
  await run("previewUnpushed", `const r=await tools.homerepo.remove({repo,selector:{branch:"task/unpushed"},dryRun:true});check(r.ok&&!r.removed&&r.branchAction==="kept_unpushed",r)`)
  assert.ok(existsSync(path("unpushed")))
  await run("remove", `for(const [slug,action,count] of [["unpushed","kept_unpushed",0],["pushed","deleted_pushed",1]]){const r=await tools.homerepo.remove({repo,selector:{branch:"task/"+slug}});check(r.ok&&r.removed&&r.branchAction===action&&r.retiredCreationID&&r.removedBindings===count,r)}`)
  assert.ok(!existsSync(path("unpushed")) && !existsSync(path("pushed")))
  assert.ok(git(repo, "rev-parse", "--verify", "refs/heads/task/unpushed")); assert.throws(() => git(repo, "rev-parse", "--verify", "refs/heads/task/pushed"))
  assert.equal(sql("SELECT count(*) FROM worktree_creations WHERE phase='retired'"), "2"); assert.equal(sql("SELECT count(*) FROM home_worktree_bindings WHERE scope_key='pushed'"), "0")
  git(repo, "worktree", "add", "-b", "task/unmanaged", path("unmanaged")); rmSync(path("orphan"), { recursive: true })
  sql("INSERT INTO plan_target_claims SELECT 'qa',home_root,common_dir,'" + path("claimed").replaceAll("'", "''") + "',NULL,'qa','active',1,1 FROM home_repositories LIMIT 1", false)
  await run("guards", `for(const [branch,code] of [["main","MAIN_WORKTREE_FORBIDDEN"],["task/unmanaged","UNMANAGED_WORKTREE"],["task/claimed","ACTIVE_PLAN_CLAIM"]]){const r=await tools.homerepo.remove({repo,selector:{branch},force:true});check(r.error?.code===code,r)}`)
  const prune = (name, args, check) => run(name, `const r=await tools.homerepo.prune({repo,includeMerged:true,${args}});const a=r.repositories?.[0];check(r.ok&&a&&(${check}),r)`)
  await prune("ageProtection", "minAgeHours:24", "r.dryRun&&!a.merged.length&&a.orphans.length===1")
  await prune("previewMerged", "dryRun:true,minAgeHours:0", "a.merged.length===1&&!a.merged[0].removed&&!a.orphans[0].retired&&a.staleBindings.length===1")
  assert.ok(existsSync(path("merged"))); assert.equal(sql("SELECT count(*) FROM worktree_creations WHERE branch='task/orphan' AND phase='created'"), "1")
  await prune("applyMerged", "dryRun:false,minAgeHours:0", "a.merged.length===1&&a.merged[0].branchAction==='deleted_merged'&&a.merged[0].removedBindings===1&&a.orphans[0].retired&&a.staleBindings[0].removed&&a.metadata==='pruned'")
  assert.ok(!existsSync(path("merged")) && existsSync(path("claimed")) && existsSync(path("unmanaged")))
  assert.throws(() => git(repo, "rev-parse", "--verify", "refs/heads/task/merged")); assert.equal(sql("SELECT count(*) FROM home_worktree_bindings"), "0")
  mkdirSync(join(repo, ".jj"))
  await run("jj", `const c=await tools.homerepo.create({repo,branch:"task/refused"}),d=await tools.homerepo.remove({repo,selector:{branch:"task/claimed"},force:true}),p=await tools.homerepo.prune({dryRun:false});check(c.error?.code==="JJ_COLOCATED_UNSUPPORTED"&&d.error?.code===c.error.code&&p.skipped?.[0]?.reason==="jj_colocated",{c,d,p})`)
  rmSync(join(repo, ".jj"), { recursive: true })
  const owner = await run("flow", `const r=await tools.flow.start({name:"Removed checkout",reference:"repo",baseRef:"origin/main",nodes:[{id:"work",agent:"quick",worktree:true,prompt:"QA:worker"}]});check(r.ok,r)`)
  const snapshot = async () => (await api("/api/rpc/iolaus-dag/snapshot", { input: { sessionID: owner } })).output.runs[0]
  const flow = await until(async () => { const r=await snapshot(); return r?.status === "completed" && r }, "completed Flow")
  const worker = flow.nodes[0]; assert.ok(worker.worktree && !worker.worktreeState && existsSync(worker.directory))
  mkdirSync(join(worker.directory, ".jj")); assert.equal((await snapshot()).nodes[0].worktreeState, "jj-colocated"); rmSync(join(worker.directory, ".jj"), { recursive: true })
  await run("removeFlow", `const r=await tools.homerepo.remove({repo,selector:{path:${JSON.stringify(worker.directory)}}});check(r.ok&&r.removed,r)`)
  assert.equal((await snapshot()).nodes[0].worktreeState, "removed"); checks.push({ name: "iolaus-dag.snapshot", runID: flow.runID, observedStates: ["git (field omitted)", "jj-colocated", "removed"], verdict: "PASS" })
  const databases = command("lsof", ["-Fn", "-p", String(server.pid)]).split("\n").filter((line) => /^n.*\.db(?:-(?:wal|shm))?$/.test(line)).map((line) => line.slice(1))
  assert.ok(databases.includes(db) && databases.every((file) => file.startsWith(`${sandbox}/`)))
  checks.push({ name: "database isolation", databases: [...new Set(databases.map((p) => p.replace(sandbox, "<sandbox>")))], verdict: "PASS" })
} catch (error) { failure = String(error.stack ?? error) }
finally {
  if (server?.pid) {
    try { process.kill(-server.pid, "SIGTERM") } catch {}
    await Promise.race([exited, delay(5000)]); try { process.kill(-server.pid, "SIGKILL") } catch {}
    try { await until(() => { try { process.kill(-server.pid, 0); return false } catch { return true } }, "cleanup", 5000); cleanup.processGone = true } catch (error) { failure ??= String(error) }
  }
  mock.closeAllConnections(); if (mock.listening) await new Promise((done) => mock.close(done)); cleanup.mockClosed = !mock.listening
  rmSync(sandbox, { recursive: true, force: true }); cleanup.sandboxRemoved = !existsSync(sandbox)
}
if (!Object.values(cleanup).every(Boolean)) failure ??= "Cleanup failed"
const receipt = { verdict: failure ? "FAIL" : "PASS", failure, version, command: "node script/qa-homerepo-cleanup.mjs", checks, cleanup,
  buildSha256: Object.fromEntries(["index.js", "tui.js", "prompts.js"].map((name) => [name, createHash("sha256").update(readFileSync(join(root, "dist", name))).digest("hex")])) }
json(join(evidence, "receipt.json"), receipt); console.log(JSON.stringify(receipt, null, 2)); process.exitCode = failure ? 1 : 0
