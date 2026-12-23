import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const args = process.argv.slice(2)
const localPolicy = args.includes("--local-policy")
const evidence = resolve(args.find(arg => arg !== "--local-policy") ?? join(root, ".iolaus/evidence", localPolicy ? "baseline-sync-local" : "baseline-sync"))
assert.ok(evidence.startsWith(join(root, ".iolaus/evidence/")))
mkdirSync(evidence, { recursive: true })
const receipt = join(evidence, "receipt.json")
assert.ok(!existsSync(receipt), "Use a fresh evidence directory")
const binary = process.env.QA_OPENCODE_BIN ?? "/opt/homebrew/bin/opencode"
const pluginSha256 = createHash("sha256").update(readFileSync(join(root, "dist/index.js"))).digest("hex")
const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-baseline-")))
const project = join(sandbox, "project"), repo = join(sandbox, "repo"), seed = join(sandbox, "seed"), remote = join(sandbox, "origin.git")
const home = join(sandbox, "home"), config = join(sandbox, "config"), iolaus = join(home, ".iolaus")
const idle = join(sandbox, "idle")
const env = {
  PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: sandbox, OPENCODE_TEST_HOME: home, IOLAUS_HOME: iolaus,
  XDG_CONFIG_HOME: config, XDG_DATA_HOME: join(sandbox, "data"), XDG_CACHE_HOME: join(sandbox, "cache"), XDG_STATE_HOME: join(sandbox, "state"),
  OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1", GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "file", GIT_TERMINAL_PROMPT: "0",
}
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=QA", "-c", "user.email=qa@example.test", ...args],
  { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
const oid = (ref) => git(repo, "rev-parse", ref)
const publish = (label) => {
  writeFileSync(join(seed, "version"), label)
  git(seed, "add", "version")
  git(seed, "commit", "-qm", label)
  git(seed, "push", "origin", "main")
  return git(seed, "rev-parse", "HEAD")
}
const delay = (ms) => new Promise((done) => setTimeout(done, ms))
const until = async (read, label, ms = 60000) => {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const value = await read()
    if (value) return value
    await delay(50)
  }
  throw new Error(`Timed out: ${label}`)
}
const code = {
  status: `search({namespace:"homerepo"});
    const result = await tools.homerepo.status({tag:"local",includeHealth:true});
    const repos = result.items?.filter(item => item.type === "repository");
    if (!result.ok || repos?.length !== 1 || !repos[0].tags?.includes("local")) throw new Error(JSON.stringify(result));
    return "QA_LOCAL_TAG";`,
  refresh: `search({namespace:"homerepo"});
    const result = await tools.homerepo.refresh({repo:{reference:"repo"}});
    if (!result.ok || result.freshness !== "fresh") throw new Error(JSON.stringify(result));
    return "QA_REFRESHED";`,
  set: `search({namespace:"homerepo"});
    const result = await tools.homerepo.create_set({repos:[{repo:{reference:"repo"}}],task:"group", branch:"task/group"});
    if (!result.ok) throw new Error(JSON.stringify(result));
    return "QA_GROUP";`,
  create: `search({namespace:"homerepo"});
    const result = await tools.homerepo.create({repo:{reference:"repo"},branch:"task/live",slug:"live"});
    if (!result.ok) throw new Error(JSON.stringify(result));
    return "QA_CREATED";`,
  flow: `return await tools.flow.start({name:"Automatic production pin",reference:"repo",nodes:[{id:"work",agent:"quick",prompt:"QA:worker",worktree:true}]});`,
  deleted: `search({namespace:"homerepo"});
    const result = await tools.homerepo.create({repo:{reference:"repo"},branch:"task/deleted",slug:"deleted"});
    if (result.ok !== false || !/remote|origin|fetch|production|main|baseline/i.test(JSON.stringify(result.error))) throw new Error(JSON.stringify(result));
    return {verdict:"QA_REJECTED",error:result.error};`,
}
const checks = [], requests = [], errors = []
const mock = http.createServer(async (request, response) => {
  try {
    if (request.method !== "POST" || request.url !== "/v1/responses") return response.writeHead(404).end()
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const input = body.input ?? []
    const marker = JSON.stringify(input.find((item) => item.type === "message" && item.role === "user") ?? "").match(/QA:(\w+)/)?.[1]
    const outputs = input.filter((item) => ["function_call_output", "custom_tool_call_output"].includes(item.type)).map((item) => JSON.stringify(item.output))
    const call = marker && code[marker] && !outputs.length && body.tools?.length
    requests.push({ marker, outputs })
    assert.ok(requests.length < 50)
    const id = `qa_${requests.length}`
    const send = (event) => response.write(`data: ${JSON.stringify(event)}\n\n`)
    response.writeHead(200, { "content-type": "text/event-stream" })
    send({ type: "response.created", response: { id, created_at: Math.floor(Date.now() / 1000), model: body.model } })
    const item = call ? { type: "function_call", id, call_id: id, name: "execute", arguments: "" } : { type: "message", id }
    send({ type: "response.output_item.added", output_index: 0, item })
    if (call) {
      const args = JSON.stringify({ code: code[marker] })
      send({ type: "response.function_call_arguments.delta", item_id: id, output_index: 0, delta: args })
      send({ type: "response.output_item.done", output_index: 0, item: { ...item, arguments: args, status: "completed" } })
    } else {
      send({ type: "response.output_text.delta", item_id: id, output_index: 0, delta: `QA_DONE ${marker ?? "title"}` })
      send({ type: "response.output_item.done", output_index: 0, item })
    }
    send({ type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } })
    response.end("data: [DONE]\n\n")
  } catch (error) { errors.push(String(error)); response.writeHead(500).end() }
})

let server, exited, version, failure, log = ""
const cleanup = { processGone: false, mockClosed: false, sandboxRemoved: false }
try {
  for (const path of [project, seed, join(config, "opencode"), iolaus]) mkdirSync(path, { recursive: true })
  git(sandbox, "init", "--bare", "-b", "main", remote)
  git(seed, "init", "-b", "main")
  git(seed, "remote", "add", "origin", pathToFileURL(remote).href)
  const initial = publish("initial")
  git(sandbox, "clone", pathToFileURL(remote).href, repo)
  git(sandbox, "clone", pathToFileURL(remote).href, idle)
  const linked = join(sandbox, "old")
  git(repo, "worktree", "add", "-b", "topic/old", linked)
  const metadata = git(linked, "rev-parse", "--absolute-git-dir")
  writeFileSync(join(metadata, "AUTO_MERGE"), `${oid("HEAD^{tree}")}\n`)
  writeFileSync(join(metadata, "REBASE_HEAD"), `${initial}\n`)
  writeFileSync(join(project, "opencode.json"), JSON.stringify({ references: { repo: { path: repo }, idle: { path: idle } } }))
  const baseline = { syncLocal: { production: "ff-only" } }
  const policyPath = join(project, "iolaus.json")
  const policy = JSON.stringify({ homeRepo: { baseline, repositories: { repo: { prodBranch: "main", tags: ["local"] }, idle: { prodBranch: "main" } } } })
  if (localPolicy) writeFileSync(policyPath, policy)
  mock.listen(0, "127.0.0.1")
  await once(mock, "listening")
  writeFileSync(join(iolaus, "iolaus.json"), JSON.stringify({ mcps: [], gh: false, astGrep: false, verify: false, claimReceipt: false, referenceMcp: false,
    homeRepo: { worktrunk: false, homes: [{ root: project, baseline, ...(localPolicy ? {} : { repositories: [repo, idle].map(path => ({ path, prodBranch: "main" })) }) }] },
    models: { categories: { quick: "openai/gpt-5.5" }, agents: { atlas: "openai/gpt-5.5" } } }))
  writeFileSync(join(config, "opencode/opencode.json"), JSON.stringify({ plugins: [{ package: join(root, "dist") }], model: "openai/gpt-5.5", default_agent: "build",
    permissions: [{ action: "*", resource: "*", effect: "allow" }],
    policies: [{ action: "provider.use", resource: "*", effect: "deny" }, { action: "provider.use", resource: "openai", effect: "allow" }],
    providers: { openai: { package: "@opencode/ai/providers/openai/responses", settings: { apiKey: "mock", baseURL: `http://127.0.0.1:${mock.address().port}/v1` },
      models: { "gpt-5.5": { tool_call: true, limit: { context: 200000, output: 8192 } } } } } }))
  version = execFileSync(binary, ["--version"], { cwd: project, env, encoding: "utf8" }).trim()
  server = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", "0"], { cwd: project, env, detached: true, stdio: ["ignore", "pipe", "pipe"] })
  exited = once(server, "exit")
  for (const stream of [server.stdout, server.stderr]) stream.on("data", (chunk) => { log += chunk })
  const base = await until(() => log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0], "server")
  const password = await until(() => log.match(/server password (\S+)/)?.[1], "password")
  const api = async (path, body) => {
    const url = new URL(path, base)
    url.searchParams.set("location[directory]", project)
    const response = await fetch(url, { method: "POST", signal: AbortSignal.timeout(60000), body: JSON.stringify(body),
      headers: { "content-type": "application/json", authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` } })
    const text = await response.text()
    assert.ok(response.ok, `${path}: ${response.status} ${text}`)
    return text ? JSON.parse(text) : undefined
  }
  const exercise = async (name, checkFeature = true) => {
    const session = (await api("/api/session", { agent: "build", location: { directory: project } })).data.id
    await api(`/api/session/${session}/prompt`, { text: `QA:${name}`, delivery: "queue" })
    await api(`/api/experimental/session/${session}/wait`)
    const output = requests.filter((entry) => entry.marker === name).flatMap((entry) => entry.outputs).join("\n")
    assert.ok(output, `No tool output: ${name}`)
    if (checkFeature) {
      assert.equal(oid("HEAD"), feature)
      assert.equal(git(repo, "branch", "--show-current"), "feature/current")
      assert.equal(readFileSync(join(repo, "version"), "utf8"), "unfinished")
    }
    return { session, output }
  }

  const beforeRefresh = publish("on-demand")
  code.demand = code.create.replace("task/live", "task/demand").replace('slug:"live"', 'slug:"demand"')
  assert.match((await exercise("demand", false)).output, /QA_CREATED/)
  assert.equal(oid("HEAD"), beforeRefresh)
  assert.equal(readFileSync(join(repo, "version"), "utf8"), "on-demand")
  assert.equal(git(join(sandbox, "repo-wt/demand"), "rev-parse", "HEAD"), beforeRefresh)
  assert.equal(git(linked, "rev-parse", "HEAD"), initial)
  assert.equal(git(idle, "rev-parse", "origin/main"), initial)
  checks.push({ name: "create updates the selected main checkout despite stale linked conflict refs, leaving the second repository offline", verdict: "PASS", beforeRefresh })
  git(repo, "switch", "-c", "feature/current")
  git(repo, "commit", "--allow-empty", "-qm", "feature only")
  const feature = oid("HEAD")
  writeFileSync(join(repo, "version"), "unfinished")
  const refreshed = publish("refresh")
  if (localPolicy) {
    const status = await exercise("status")
    assert.match(status.output, /QA_LOCAL_TAG/)
    const view = (await api("/api/rpc/iolaus-dag/homeRepo", { input: { sessionID: status.session } })).output
    assert.equal(view.syncStatus, "ok")
    assert.deepEqual(view.repositories.find(item => item.alias === "repo")?.tags, ["local"])
    checks.push({ name: "status and Worktrees RPC expose local tag without global repositories", verdict: "PASS", session: status.session })
    const before = git(repo, "worktree", "list", "--porcelain")
    for (const [name, invalid] of [
      ["malformed", "{"],
      ["unknownAlias", JSON.stringify({ homeRepo: { repositories: { missing: { prodBranch: "main" } } } })],
      ["ungranted", JSON.stringify({ homeRepo: { baseline: { syncLocal: { integration: "ff-only" } }, repositories: { repo: {} } } })],
    ]) {
      writeFileSync(policyPath, invalid)
      code[name] = `search({namespace:"homerepo"});
        const result = await tools.homerepo.create({repo:{reference:"repo"},branch:"task/blocked",slug:"blocked"});
        if (result.ok !== false || !/iolaus\\.json|policy|alias|missing|configuration/i.test(JSON.stringify(result.error))) throw new Error(JSON.stringify(result));
        return {verdict:"QA_POLICY_REJECTED",error:result.error};`
      const rejected = await exercise(name)
      assert.match(rejected.output, /QA_POLICY_REJECTED/)
      assert.equal(git(repo, "worktree", "list", "--porcelain"), before)
      assert.equal(git(repo, "branch", "--list", "task/blocked"), "")
      assert.equal(existsSync(join(sandbox, "repo-wt/blocked")), false)
      assert.equal(oid("origin/main"), beforeRefresh)
      assert.equal(oid("main"), beforeRefresh)
      checks.push({ name: `${name} local policy blocks create before fetch or checkout`, verdict: "PASS", session: rejected.session, output: rejected.output.slice(0, 700) })
    }
    code.blockedFlow = code.flow
    const blocked = await exercise("blockedFlow")
    assert.match(blocked.output, /exceeds the global grant/)
    assert.equal((await api("/api/rpc/iolaus-dag/snapshot", { input: { sessionID: blocked.session } })).output.runs.length, 0)
    assert.equal(git(repo, "worktree", "list", "--porcelain"), before)
    checks.push({ name: "unauthorized integration sync rejects Flow admission without creating a run", verdict: "PASS", session: blocked.session })
    writeFileSync(policyPath, policy)
  }
  assert.equal(oid("origin/main"), beforeRefresh)
  assert.match((await exercise("refresh")).output, /QA_REFRESHED/)
  assert.equal(oid("origin/main"), refreshed)
  assert.equal(oid("main"), beforeRefresh)
  checks.push({ name: "refresh verifies production without moving the local branch", verdict: "PASS", refreshed })
  const first = publish("create")
  const created = await exercise("create")
  assert.match(created.output, /QA_CREATED/)
  assert.equal(oid("origin/main"), first)
  assert.equal(oid("main"), first)
  assert.equal(git(join(sandbox, "repo-wt/live"), "rev-parse", "HEAD"), first)
  checks.push({ name: "create without fetch flag refreshes tracking and fast-forwards main", verdict: "PASS", initial, first, session: created.session })

  const second = publish("flow")
  assert.equal(oid("origin/main"), first)
  const flow = await exercise("flow")
  const run = (await api("/api/rpc/iolaus-dag/snapshot", { input: { sessionID: flow.session } })).output.runs[0]
  assert.equal(run?.status, "completed", JSON.stringify(run ?? flow.output))
  const worker = run.nodes[0]
  assert.match(worker.createdFromRef, /^(refs\/remotes\/)?origin\/main$/)
  assert.equal(worker.createdFromOid, second)
  assert.equal(git(worker.directory, "rev-parse", "HEAD"), second)
  assert.equal(oid("origin/main"), second)
  assert.equal(oid("main"), second)
  assert.notEqual(feature, second)
  checks.push({ name: "Flow without baseRef pins refreshed production and preserves dirty feature", verdict: "PASS", runID: run.runID, ref: worker.createdFromRef, second, feature })

  const third = publish("set")
  assert.match((await exercise("set")).output, /QA_GROUP/)
  assert.equal(git(join(sandbox, "repo-wt/group"), "rev-parse", "HEAD"), third)
  checks.push({ name: "create_set without fetch uses the new production commit", verdict: "PASS", third })

  const plan = join(project, ".iolaus/plans/baseline")
  mkdirSync(join(plan, "tickets"), { recursive: true })
  writeFileSync(join(plan, "spec.md"), "# Check production\nCheck the worktree base.\n")
  writeFileSync(join(plan, "tickets/01-check.md"), "# Check\n**Blocked by:** None\n**Repo:** repo\n- [ ] Verify production\n")
  const last = publish("start-work")
  const owner = (await api("/api/session", { agent: "build", location: { directory: project } })).data.id
  await api(`/api/session/${owner}/prompt`, { text: "/start-work baseline --worktree --no-review", delivery: "queue" })
  const delivery = await until(async () => {
    const run = (await api("/api/rpc/iolaus-dag/snapshot", { input: { sessionID: owner } })).output.runs[0]
    return run && ["paused", "failed"].includes(run.status) ? run : undefined
  }, "start-work accept gate", 20000)
  assert.equal(delivery.status, "paused")
  assert.equal(delivery.nodes.find(node => node.id === "t01")?.planTarget?.reviewBaseOid, last)
  assert.equal(git(join(sandbox, "repo-wt/iolaus-baseline"), "rev-parse", "HEAD"), last)
  assert.equal(oid("main"), last)
  checks.push({ name: "start-work pins verified production, stops at accept", verdict: "PASS", last, runID: delivery.runID })
  assert.equal(git(idle, "rev-parse", "origin/main"), initial)
  assert.equal(git(idle, "rev-parse", "main"), initial)
  git(remote, "update-ref", "-d", "refs/heads/main", last)
  assert.equal(git(remote, "branch", "--list", "main"), "")
  assert.equal(oid("origin/main"), last)
  const before = git(repo, "worktree", "list", "--porcelain")
  const deleted = await exercise("deleted")
  assert.match(deleted.output, /QA_REJECTED/)
  assert.equal(git(repo, "branch", "--list", "task/deleted"), "")
  assert.equal(git(repo, "worktree", "list", "--porcelain"), before)
  assert.equal(oid("main"), last)
  checks.push({ name: "deleted remote rejected despite cached tracking; no branch or checkout", verdict: "PASS", session: deleted.session, output: deleted.output.slice(0, 700) })
  const files = execFileSync("lsof", ["-Fn", "-p", String(server.pid)], { encoding: "utf8", env })
  const databases = files.split("\n").filter((line) => /^n.*\.db(?:-(?:wal|shm))?$/.test(line)).map((line) => line.slice(1))
  assert.ok(databases.includes(join(iolaus, "iolaus.db")))
  assert.ok(databases.every((path) => path.startsWith(`${sandbox}/`)))
  checks.push({ name: "sandbox databases only", verdict: "PASS", databases: [...new Set(databases.map((path) => path.slice(sandbox.length)))] })
  assert.deepEqual(errors, [])
} catch (error) { failure = String(error.stack ?? error).slice(0, 3000) }
finally {
  if (server?.pid) {
    try { process.kill(-server.pid, "SIGTERM") } catch {}
    await Promise.race([exited, delay(5000)])
    try { process.kill(-server.pid, "SIGKILL") } catch {}
    try {
      await until(() => { try { process.kill(-server.pid, 0); return false } catch { return true } }, "cleanup", 5000)
      cleanup.processGone = true
    } catch (error) { failure ??= String(error) }
  } else cleanup.processGone = true
  mock.closeAllConnections()
  if (mock.listening) await new Promise((done) => mock.close(done))
  cleanup.mockClosed = !mock.listening
  rmSync(sandbox, { recursive: true, force: true })
  cleanup.sandboxRemoved = !existsSync(sandbox)
}
if (!Object.values(cleanup).every(Boolean)) failure ??= "Cleanup failed"
const result = { verdict: failure ? "FAIL" : "PASS", version, binary, pluginSha256, command: `node script/qa-baseline-sync.mjs ${evidence}${localPolicy ? " --local-policy" : ""}`,
  provider: "loopback mock", gitProtocol: "file", checks, cleanup, errors, failure, lastTool: failure ? requests.filter((r) => r.outputs.length).at(-1)?.outputs.join(" ").slice(0, 1200) : undefined }
writeFileSync(receipt, JSON.stringify(result, null, 2), { flag: "wx" })
console.log(JSON.stringify(result))
process.exitCode = failure ? 1 : 0
