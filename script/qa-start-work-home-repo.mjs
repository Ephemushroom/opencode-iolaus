import assert from "node:assert/strict"
import { spawn, execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const evidence = resolve(process.argv[2] ?? join(root, `.iolaus/evidence/${new Date().toISOString().replace(/[:.]/g, "-")}-start-work-home-repo`))
assert.ok(evidence.startsWith(join(root, ".iolaus/evidence/")) || evidence.startsWith(join(realpathSync(tmpdir()), "opencode", "qa-m3-")))
assert.ok(!existsSync(evidence), "Use a new evidence directory; previous receipts are immutable")
mkdirSync(evidence, { recursive: true })
const sandbox = realpathSync(mkdtempSync(join(evidence, "sandbox-")))
const project = join(sandbox, "project"), repoA = join(sandbox, "repo-a"), repoB = join(sandbox, "repo-b")
const home = join(sandbox, "home"), config = join(sandbox, "config"), iolaus = join(home, ".iolaus")
const selected = process.argv.includes("--targets")
const visiblePlans = process.argv.includes("--visible-plans")
const planFolder = visiblePlans ? "work/plans" : ".iolaus/plans"
const treeA = selected ? join(sandbox, "existing topic") : `${repoA}-wt/iolaus-cross-sync`, treeB = `${repoB}-wt/iolaus-cross-sync`
const binary = process.env.QA_OPENCODE_BIN ?? process.env.QA_0P3NC0D3_BIN ?? "/opt/homebrew/bin/opencode"
const trace = join(evidence, "trace.ndjson")
const results = [], requests = [], mockErrors = [], processes = [], overlap = []
const inFlight = new Set()
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
function hostState() {
  const db = join(homedir(), ".local/share/opencode/opencode.db")
  const sql = (query) => execFileSync("sqlite3", ["-readonly", db, query], { encoding: "utf8" }).trim()
  const tables = existsSync(db) ? sql("SELECT name FROM sqlite_master WHERE type='table'").split("\n") : []
  const files = [".iolaus/iolaus.json", ".config/opencode/opencode.json", ".config/opencode/opencode.jsonc", ".local/share/opencode/auth.json"]
  return {
    files: Object.fromEntries(files.map((name) => { const path = join(homedir(), name); return [name, existsSync(path) ? createHash("sha256").update(readFileSync(path)).digest("hex") : "absent"] })),
    sandboxSessions: Object.fromEntries(["session", "session_v2"].map((table) => [table, tables.includes(table) ? sql(`SELECT count(*) FROM ${table} WHERE directory LIKE '${sandbox.replaceAll("'", "''")}%'`) : "absent"])),
  }
}
const before = hostState()
const delay = (ms) => new Promise((done) => setTimeout(done, ms))
async function until(read, label, ms = 60000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) { const value = await read(); if (value) return value; await delay(100) }
  throw new Error(`Timed out: ${label}`)
}
const traces = () => existsSync(trace) ? readFileSync(trace, "utf8").split("\n").filter(Boolean).map(JSON.parse) : []
const outputsOf = (body) => (body.input ?? []).filter((item) => ["function_call_output", "custom_tool_call_output"].includes(item.type)).map((item) => typeof item.output === "string" ? item.output : JSON.stringify(item.output))
const firstOf = (body) => JSON.stringify((body.input ?? []).find((item) => item.type === "message" && item.role === "user") ?? "").replaceAll('\\"', '"')
function reply(body) {
  if (!(body.tools ?? []).length) return { text: "QA title" }
  const first = firstOf(body), outputs = outputsOf(body)
  const ticket = first.match(/<iolaus-plan-ticket plan="cross-sync" ticket="(\d+)"/)?.[1]
  const pr = first.match(/<iolaus-plan-ticket plan="cross-sync" ticket="(pr-[^"]+)"/)?.[1]
  const ship = first.match(/<iolaus-plan-ticket plan="cross-sync" ticket="(ship-[^"]+)"/)?.[1]
  if (ticket) {
    const spec = join(project, planFolder, "cross-sync/spec.md")
    const file = join(project, planFolder, `cross-sync/tickets/${ticket}-${ticket === "01" ? "api" : ticket === "02" ? "web" : "wire"}.md`)
    assert.ok(first.includes(spec) && first.includes(file), "Foreign ticket received relative plan paths")
    const instructions = [body.instructions, ...body.input.filter(item => item.role === "developer" || item.role === "system").map(item => JSON.stringify(item.content))].join("\n")
    assert.ok(instructions.includes(join(project, planFolder)), "Foreign prompt lost its Home plan root")
    if (visiblePlans) assert.ok(!instructions.includes(".iolaus/plans"), "Foreign prompt leaked the target checkout default")
    if (ticket === "03") assert.ok(traces().some((item) => item.event === "iolaus.dag.node.completed" && item.nodeID === "t01"), "t03 started before t01 completed")
    if (!outputs.length) return { barrier: ticket !== "03" ? ticket : undefined, call: { name: "read", args: { path: spec } } }
    if (outputs.length === 1) return { call: { name: "read", args: { path: file } } }
    if (outputs.length === 2) {
      const from = ticket === "01" ? "repo-a" : ticket === "02" ? "repo-b" : "api-done"
      const to = ticket === "01" ? "api-done" : ticket === "02" ? "web-done" : "wired-done"
      return { call: { name: "patch", args: { patchText: `*** Begin Patch\n*** Update File: file.txt\n@@\n-${from}\n+${to}\n*** End Patch` } } }
    }
    if (outputs.length === 3) return { call: { name: "shell", args: { command: "pwd" } } }
    assert.ok(outputs[0].includes("Sync repositories"), "Scoped plan read failed")
    assert.ok(outputs[1].includes(`Repo:`), "Scoped ticket read failed")
    assert.ok(outputs[3].includes(ticket === "02" ? treeB : treeA), "Ticket shell did not run in its delivery worktree")
    if (outputs.length === 4) return { call: { name: "read", args: { path: join(project, "unrelated/private.txt") } } }
    assert.match(outputs[4], /denied|not allowed|reject|permission/i, "Unrelated external read was not denied")
    assert.ok(!outputs[4].includes("UNRELATED_SECRET_SENTINEL"), "Unrelated contents leaked")
    return { text: `TICKET_${ticket}_DONE: read the Home Repo spec and ticket, unrelated read denied, patched file.txt, pwd: ${outputs[3]}` }
  }
  if (first.includes("Review the implementation of plan")) {
    for (const path of [treeA, treeB]) assert.ok(first.includes(path), "Review omitted a target worktree")
    return outputs.length ? { text: `Inspected both repository diffs and status: ${outputs.join("\n")}\nVERDICT: PASS` }
      : { call: { name: "shell", args: { command: `git -C '${treeA}' diff HEAD && git -C '${treeA}' status --short && git -C '${treeB}' diff HEAD && git -C '${treeB}' status --short` } } }
  }
  if (pr) {
    if (selected && pr === "pr-repo-a") for (const text of ["git push -u origin 'feat/existing'", "gh pr create --base 'main'"]) assert.ok(first.includes(text))
    for (const contract of ["show-me", "Summary / What changed & why", "Show me (Verification & Evidence)", "Review & Risk", "Never fabricate evidence", "gh pr create", "PR: <url>", "cross-link"]) assert.ok(first.includes(contract), `PR task omitted ${contract}`)
    const context = `${body.instructions ?? ""}${JSON.stringify(body.input ?? [])}`
    for (const marker of ["TICKET_01_DONE", "TICKET_02_DONE", "TICKET_03_DONE", "VERDICT: PASS", "provenance"]) assert.ok(context.includes(marker), `PR input omitted ${marker}`)
    if (!outputs.length) return { call: { name: "shell", args: { command: "pwd" } } }
    assert.ok(outputs.at(-1).includes(pr.endsWith("repo-a") ? treeA : treeB))
    return { text: `QA simulated PR delivery only; no commit, push or remote API call.\nPR: https://example.invalid/${pr}` }
  }
  if (selected && ship) {
    const borrowed = ship === "ship-repo-a", repository = borrowed ? repoA : repoB, branch = borrowed ? "feat/existing" : "iolaus/cross-sync"
    assert.ok(first.includes(borrowed ? `Do NOT remove ${treeA}; it is a borrowed worktree.` : "after all repositories finish shipping"))
    assert.ok(!first.includes("worktree remove"))
    const local = `git -c user.name=QA -c user.email=qa@example.test -c commit.gpgsign=false`
    if (!outputs.length) return { call: { name: "shell", args: { command: `git add -- file.txt && ${local} commit -qm 'sandbox plan changes' && ${local} -C '${repository}' merge -q --no-ff --no-edit '${branch}'` } } }
    assert.equal(git(repository, "rev-parse", "HEAD^2"), git(repository, "rev-parse", branch))
    return { text: `Confirmed sandbox-only merge ${git(repository, "rev-parse", "HEAD")}; no remote accessed.` }
  }
  if (selected && first.includes('ticket="cleanup"')) {
    assert.ok(!first.includes(treeA) && first.includes(treeB))
    if (!outputs.length) return { call: { name: "shell", args: { command: `git -C '${repoB}' worktree remove '${treeB}'` } } }
    assert.ok(!existsSync(treeB) && existsSync(treeA))
    return { text: "Removed the created checkout; borrowed checkout retained." }
  }
  if (first.includes("QA_UNBOUND")) return outputs.length ? { text: "UNBOUND_DENIED" } : { call: { name: "patch", args: { patchText: "*** Begin Patch\n*** Add File: forbidden.txt\n+must not exist\n*** End Patch" } } }
  return { text: first.includes("/start-work did not start") ? "START_REJECTED" : "OWNER_AVAILABLE" }
}
function stream(response, id, result) {
  const send = (event) => response.write(`data: ${JSON.stringify(event)}\n\n`)
  response.writeHead(200, { "content-type": "text/event-stream" })
  send({ type: "response.created", response: { id, created_at: Math.floor(Date.now() / 1000), model: "gpt-5.5" } })
  const item = result.call ? { type: "function_call", id, call_id: id, name: result.call.name, arguments: "" } : { type: "message", id }
  send({ type: "response.output_item.added", output_index: 0, item })
  if (result.call) {
    const args = JSON.stringify(result.call.args)
    send({ type: "response.function_call_arguments.delta", item_id: id, output_index: 0, delta: args })
    send({ type: "response.output_item.done", output_index: 0, item: { ...item, arguments: args, status: "completed" } })
  } else {
    send({ type: "response.output_text.delta", item_id: id, output_index: 0, delta: result.text })
    send({ type: "response.output_item.done", output_index: 0, item })
  }
  send({ type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } })
  response.end("data: [DONE]\n\n")
}
const mock = http.createServer(async (request, response) => {
  try {
    if (request.method !== "POST" || request.url !== "/v1/responses") return response.writeHead(404).end()
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const result = reply(body), id = `qa_${requests.length}`
    const session = request.headers["x-opencode-session-id"] ?? request.headers["x-opencode-session"]
    requests.push({ session, at: Date.now(), first: firstOf(body).slice(0, 5000), call: result.call?.name ?? null, outputs: outputsOf(body).map((output) => output.slice(0, 2500)), text: result.text?.slice(0, 2000) })
    assert.ok(requests.length < 100, "Unexpected model loop")
    if (result.barrier) {
      inFlight.add(result.barrier)
      if (inFlight.size === 2) overlap.push({ at: Date.now(), tickets: [...inFlight].sort() })
      await until(() => overlap.length > 0, "both ticket requests simultaneously in flight", 20000)
      inFlight.delete(result.barrier)
    }
    stream(response, id, result)
  } catch (error) { mockErrors.push(String(error)); response.writeHead(500).end(String(error)) }
})
function writePlan(slug, tickets) {
  const path = join(project, ".iolaus/plans", slug)
  mkdirSync(join(path, "tickets"), { recursive: true })
  writeFileSync(join(path, "spec.md"), "# Sync repositories\nUpdate API, web and wiring.\n")
  for (const [name, repo, blocked] of tickets) writeFileSync(join(path, "tickets", `${name}.md`), `# ${name}\n**Blocked by:** ${blocked}\n${repo ? `**Repo:** ${repo}\n` : ""}- [ ] file.txt is updated\n`)
}
let server, closed, log = "", failure
try {
  mock.listen(0, "127.0.0.1")
  await once(mock, "listening")
  const port = mock.address().port
  for (const path of [home, project, repoA, repoB, join(config, "opencode"), iolaus]) mkdirSync(path, { recursive: true })
  writeFileSync(join(project, "opencode.json"), JSON.stringify({ references: { "repo-a": { path: repoA }, "repo-b": { path: repoB } } }))
  for (const [directory, name] of [[project, "project"], [repoA, "repo-a"], [repoB, "repo-b"]]) {
    git(directory, "init", "-q", "-b", "main")
    if (directory === project) writeFileSync(join(directory, ".gitignore"), ".iolaus/\n")
    writeFileSync(join(directory, "file.txt"), `${name}\n`)
    git(directory, "add", ".")
    git(directory, "-c", "user.name=QA", "-c", "user.email=qa@example.test", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture")
  }
  writePlan("cross-sync", [["01-api", "repo-a", "None"], ["02-web", "repo-b", "None"], ["03-wire", "repo-a", "01"]])
  writePlan("unknown", [["01-known", "repo-a", "None"], ["02-ghost", "ghost", "None"]])
  writePlan("single", [["01-local", undefined, "None"]])
  mkdirSync(join(project, "unrelated"))
  writeFileSync(join(project, "unrelated/private.txt"), "UNRELATED_SECRET_SENTINEL\n")
  writeFileSync(join(iolaus, "iolaus.json"), JSON.stringify({ mcps: [], gh: false, astGrep: false, verify: false, models: { agents: { atlas: "openai/gpt-5.5", momus: "openai/gpt-5.5" } } }))
  writeFileSync(join(config, "opencode/opencode.json"), JSON.stringify({
    plugins: [{ package: join(root, "dist") }], model: "openai/gpt-5.5", default_agent: "build",
    permissions: [{ action: "*", resource: "*", effect: "allow" }, { action: "external_directory", resource: "*", effect: "deny" }],
    policies: [{ action: "provider.use", resource: "*", effect: "deny" }, { action: "provider.use", resource: "openai", effect: "allow" }],
    providers: { openai: { package: "@opencode/ai/providers/openai/responses", settings: { apiKey: "mock", baseURL: `http://127.0.0.1:${port}/v1` }, models: { "gpt-5.5": { tool_call: true, limit: { context: 200000, output: 8192 } } } } },
  }))
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: sandbox, IOLAUS_HOME: iolaus, IOLAUS_TRACE: trace,
    XDG_CONFIG_HOME: config, XDG_DATA_HOME: join(sandbox, "data"), XDG_CACHE_HOME: join(sandbox, "cache"), XDG_STATE_HOME: join(sandbox, "state"), OPENCODE_TEST_HOME: home, OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1" }
  if (visiblePlans) {
    const workspace = (...args) => execFileSync(process.execPath, [join(root, "dist/workspace.js"), ...args], { env, cwd: project, encoding: "utf8" })
    workspace("init", "--apply")
    workspace("plans", "visible", "--apply")
    assert.equal(workspace("plans").trim(), planFolder)
    assert.ok(!existsSync(join(project, ".iolaus/plans/cross-sync")))
    assert.match(readFileSync(join(project, planFolder, "cross-sync/tickets/01-api.md"), "utf8"), /^---\n/)
    results.push({ name: "visible plans: offline CLI migrated the authoritative Home specs and ticket bodies", verdict: "PASS" })
  }
  server = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", "0"], { cwd: project, env, detached: true, stdio: ["ignore", "pipe", "pipe"] })
  closed = once(server, "close")
  processes.push({ pid: server.pid })
  server.stdout.on("data", (data) => { log += data })
  server.stderr.on("data", (data) => { log += data })
  const address = await until(() => log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0], "server address")
  const password = await until(() => log.match(/server password (\S+)/)?.[1], "server password")
  const api = async (method, path, body) => {
    const url = new URL(path, address)
    url.searchParams.set("location[directory]", project)
    const response = await fetch(url, { method, signal: AbortSignal.timeout(60000), headers: { "content-type": "application/json", authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` }, ...(body ? { body: JSON.stringify(body) } : {}) })
    const text = await response.text()
    assert.ok(response.ok, `${method} ${path}: ${response.status} ${text.slice(0, 500)}`)
    return text ? JSON.parse(text) : undefined
  }
  const create = async (agent = "build") => (await api("POST", "/api/session", { agent, location: { directory: project } })).data.id
  const prompt = (id, text) => api("POST", `/api/session/${id}/prompt`, { text, delivery: "queue" })
  const wait = (id) => api("POST", `/api/experimental/session/${id}/wait`)
  const rpc = async (owner) => (await api("POST", `/api/rpc/iolaus-dag/snapshot?location[directory]=${encodeURIComponent(project)}`, { input: { sessionID: owner } })).output
  for (const [command, expected] of [["unknown --worktree", "Unknown repo alias: ghost"], ["single --parallel --worktree", "single-repo"]]) {
    const owner = await create()
    await prompt(owner, `/start-work ${command}`)
    await wait(owner)
    assert.equal((await rpc(owner)).runs.length, 0)
    assert.ok(traces().some((item) => item.event === "iolaus.startwork.rejected" && item.sessionID === owner && item.errors.join().includes(expected)))
    for (const repository of [project, repoA, repoB]) assert.equal(existsSync(`${repository}-wt`), false)
    results.push({ name: `reject ${command} before run/worktree creation`, verdict: "PASS" })
  }
  const unbound = await create("atlas")
  await prompt(unbound, "QA_UNBOUND: edit forbidden.txt")
  await wait(unbound)
  assert.equal(existsSync(join(project, "forbidden.txt")), false)
  assert.ok(requests.some((item) => item.session === unbound && item.outputs.some((output) => output.includes("[iolaus atlas-unbound]"))))
  results.push({ name: "unbound Atlas still cannot edit", verdict: "PASS" })
  if (selected) {
    for (const directory of [repoA, repoB]) git(directory, "update-ref", "refs/remotes/origin/main", "HEAD")
    git(repoA, "worktree", "add", "-qb", "feat/existing", treeA)
    git(treeA, "-c", "user.name=QA", "-c", "user.email=qa@example.test", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "pre-existing topic commit")
    appendFileSync(join(project, planFolder, "cross-sync/tickets/01-api.md"), "**Worktree:** branch:feat/existing\n")
    appendFileSync(join(project, planFolder, "cross-sync/tickets/02-web.md"), "**Base ref:** origin/main\n")
  }
  const owner = await create()
  await prompt(owner, `/start-work cross-sync --worktree --parallel ${selected ? "--ship" : "--make-pr"}`)
  const run = await until(async () => { const run = (await rpc(owner)).runs[0]; return run && ["paused", "failed", "completed"].includes(run.status) ? run : undefined }, "accept gate")
  assert.equal(run.status, "paused", JSON.stringify(run.nodes))
  assert.equal(run.nodes.find((node) => node.id === "accept").status, "waiting_approval")
  assert.equal(run.nodes.find((node) => node.id === "fix").status, "skipped")
  for (const id of ["review-standards", "review-spec"]) assert.deepEqual([run.nodes.find((node) => node.id === id).agent, run.nodes.find((node) => node.id === id).status], ["momus", "completed"])
  assert.deepEqual(overlap.map((item) => item.tickets), [["01", "02"]])
  for (const [id, target] of [["t01", treeA], ["t02", treeB], ["t03", treeA]]) {
    const child = run.nodes.find((node) => node.id === id)
    const session = (await api("GET", `/api/session/${child.sessionID}`)).data
    assert.equal(session.agent, "atlas")
    assert.equal(session.location.directory, target)
    assert.equal(child.directory, target)
    assert.equal(git(target, "branch", "--show-current"), selected && target === treeA ? "feat/existing" : "iolaus/cross-sync")
    assert.equal(existsSync(join(target, ".iolaus")), false)
    assert.equal(existsSync(join(target, "work/plans")), false)
    assert.match(child.result, /TICKET_\d+_DONE/)
  }
  assert.equal(readFileSync(join(treeA, "file.txt"), "utf8"), "wired-done\n")
  assert.equal(readFileSync(join(treeB, "file.txt"), "utf8"), "web-done\n")
  for (const [directory, text] of [[repoA, "repo-a\n"], [repoB, "repo-b\n"]]) {
    assert.equal(readFileSync(join(directory, "file.txt"), "utf8"), text)
    assert.equal(git(directory, "status", "--porcelain"), "")
  }
  const events = traces().filter((event) => event.runID === run.runID)
  assert.ok(events.findIndex((event) => event.event === "iolaus.dag.node.completed" && event.nodeID === "t01") < events.findIndex((event) => event.event === "iolaus.dag.node.ready" && event.nodeID === "t03"))
  assert.ok(run.nodes.filter((node) => node.id.startsWith("pr-")).every((node) => node.status === "pending"))
  results.push({ name: "concurrent cross-repo edits, serialized repo-a wiring, readable Home Repo plan, reviews and accept gate", verdict: "PASS", runID: run.runID, overlap, locations: [treeA, treeB].map((path) => path.replace(sandbox, "<sandbox>")) })
  await api("POST", `/api/rpc/iolaus-dag/action?location[directory]=${encodeURIComponent(project)}`, { input: { sessionID: owner, runID: run.runID, generation: run.generation, action: "approve", nodeID: "accept", note: "QA approves simulated PRs and sandbox-only delivery; no remote side effects" } })
  const done = await until(async () => { const run = (await rpc(owner)).runs[0]; return ["completed", "failed"].includes(run.status) ? run : undefined }, "per-repository PR nodes")
  assert.equal(done.status, "completed", JSON.stringify(done.nodes))
  for (const [id, target] of [["pr-repo-a", treeA], ["pr-repo-b", treeB]]) {
    const child = done.nodes.find((node) => node.id === id)
    assert.equal(child.status, "completed")
    assert.equal((await api("GET", `/api/session/${child.sessionID}`)).data.location.directory, target)
    assert.match(child.result, /QA simulated PR delivery only/)
  }
  writeFileSync(join(evidence, "flow.json"), JSON.stringify(done, null, 2))
  results.push({ name: "accept approval launches per-repo PR nodes with show-me tasks and real ticket/review inputs", verdict: "PASS", delivery: "mocked, no commit/push/GitHub request" })
  if (selected) {
    const rows = (query) => JSON.parse(execFileSync("sqlite3", ["-readonly", "-json", join(iolaus, "iolaus.db"), query], { encoding: "utf8" }))
    const targets = rows("SELECT target_json FROM dag_plan_targets").map((row) => JSON.parse(row.target_json))
    assert.equal(targets.length, 2)
    assert.ok(targets.some((target) => target.branch === "feat/existing" && !target.cleanupEligible && target.preExistingCommits === 1 && target.prMergeBaseOid === git(repoA, "rev-parse", "origin/main")))
    assert.ok(targets.some((target) => target.ownership === "created" && target.creationID && target.reviewBaseOid === git(repoB, "rev-parse", "origin/main")))
    assert.ok(existsSync(treeA) && !existsSync(treeB))
    assert.deepEqual(rows("SELECT status, count(*) AS n FROM plan_target_claims GROUP BY status"), [{ status: "released", n: 2 }])
    results.push({ name: "borrowed branch and pinned creation persisted atomically with run, terminal claims released", verdict: "PASS", build: createHash("sha256").update(readFileSync(join(root, "dist/index.js"))).digest("hex") })
    results.push({ name: "both sandbox branches merged locally; only the created checkout removed", verdict: "PASS" })
  }
  assert.deepEqual(mockErrors, [])
} catch (error) { failure = String(error?.stack ?? error) }
finally {
  if (server) {
    try { process.kill(-server.pid, "SIGTERM") } catch {}
    const kill = setTimeout(() => { try { process.kill(-server.pid, "SIGKILL") } catch {} }, 5000)
    await closed
    clearTimeout(kill)
    try { process.kill(-server.pid, "SIGKILL") } catch {}
    await until(() => { try { process.kill(-server.pid, 0); return false } catch { return true } }, "process group cleanup", 5000).catch((error) => { failure ??= String(error) })
    processes[0].closed = server.exitCode !== null || server.signalCode !== null
    processes[0].groupGone = (() => { try { process.kill(-server.pid, 0); return false } catch { return true } })()
  }
  mock.closeAllConnections()
  await new Promise((done) => mock.close(done))
  writeFileSync(join(evidence, "host.log"), log.replace(/server password \S+/g, "server password [redacted]"))
  rmSync(sandbox, { recursive: true, force: true })
  const after = hostState()
  const hostUnchanged = JSON.stringify(before) === JSON.stringify(after)
  if (!hostUnchanged) failure ??= "Host state changed"
  const isolation = { hostUnchanged, sandboxRemoved: !existsSync(sandbox), mockClosed: !mock.listening, noLeakedProcesses: processes.length > 0 && processes.every((item) => item.closed && item.groupGone) }
  if (Object.values(isolation).some((value) => !value)) failure ??= "Isolation or cleanup failed"
  const receipt = { verdict: failure ? "FAIL" : "PASS", version: execFileSync(binary, ["--version"], { encoding: "utf8" }).trim(), results, failure, processes, isolation, before, after, requestCount: requests.length, mockErrors }
  writeFileSync(join(evidence, "requests.json"), JSON.stringify(requests, null, 2))
  writeFileSync(join(evidence, "receipt.json"), JSON.stringify(receipt, null, 2))
  console.log(JSON.stringify(receipt, null, 2))
  if (failure) process.exitCode = 1
}
