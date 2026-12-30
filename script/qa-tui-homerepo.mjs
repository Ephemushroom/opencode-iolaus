import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import http from "node:http"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { cellStyle, contrast } from "./qa-tui-controls.mjs"

const root = resolve(fileURLToPath(new URL("..", import.meta.url)))
const evidence = resolve(process.argv[2] ?? join(root, ".iolaus/evidence/tui-homerepo/live"))
assert.ok(evidence.startsWith(join(root, ".iolaus/evidence/")))
assert.ok(!existsSync(evidence), "Use a fresh evidence directory")
mkdirSync(evidence, { recursive: true })
const themeMode = process.env.IOLAUS_QA_THEME ?? "dark"
assert.ok(themeMode === "light" || themeMode === "dark")

const sandbox = realpathSync(mkdtempSync(join(evidence, "sandbox-")))
const project = join(sandbox, "home-repo"), single = join(sandbox, "single-repo")
const repoA = join(sandbox, "repo-a"), repoB = join(sandbox, "repo-b")
const home = join(sandbox, "home"), config = join(sandbox, "config"), iolaus = join(home, ".iolaus")
const binary = process.env.QA_OPENCODE_BIN ?? "/opt/homebrew/bin/opencode"
const trace = join(evidence, "trace.ndjson")
const socket = `.qa-hr-${process.pid}.sock`
const results = [], mockErrors = [], processes = [], tuiProcesses = new Set()
let tuiEnv, server, closed, log = ""

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
const delay = (ms) => new Promise((done) => setTimeout(done, ms))
const until = async (read, label, ms = 60000) => {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) { const value = await read(); if (value) return value; await delay(100) }
  throw new Error(`Timed out: ${label}`)
}
const traces = () => existsSync(trace) ? readFileSync(trace, "utf8").split("\n").filter(Boolean).map(JSON.parse) : []
const tmux = (...args) => execFileSync("tmux", ["-S", socket, ...args], { cwd: root, env: tuiEnv, encoding: "utf8" })
const processTable = () => execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number))
const trackTui = () => {
  for (const pid of tuiProcesses) for (const [child, parent] of processTable()) if (parent === pid) tuiProcesses.add(child)
}
const hash = (path) => existsSync(path) ? createHash("sha256").update(readFileSync(path)).digest("hex") : "absent"
const hostState = () => Object.fromEntries([".iolaus/iolaus.json", ".config/opencode/opencode.json", ".config/opencode/opencode.jsonc", ".config/opencode/cli.json"].map((p) => [p, hash(join(homedir(), p))]))
const before = hostState()

const mock = http.createServer(async (request, response) => {
  if (request.method !== "POST" || request.url !== "/v1/responses") return response.writeHead(404).end()
  try {
    const chunks = []; for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const userMsg = JSON.stringify((body.input ?? []).find((item) => item.type === "message" && item.role === "user") ?? "")
    const outputs = (body.input ?? []).filter((item) => ["function_call_output", "custom_tool_call_output"].includes(item?.type))
    let call
    if (userMsg.includes("QA_PINNED_FLOW") && !outputs.length && body.tools?.length) {
      call = {
        name: "execute",
        args: {
          code: `return await tools.flow.start({ name: "Pinned base QA", reference: "repo-b", baseRef: "origin/main", nodes: [{ id: "work", title: "Pinned worker", agent: "quick", worktree: true, prompt: "QA_CHILD_DONE" }] });`,
        },
      }
    }
    const id = `qa_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`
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
      send({ type: "response.output_text.delta", item_id: id, output_index: 0, delta: "QA_DONE" })
      send({ type: "response.output_item.done", output_index: 0, item })
    }
    send({ type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } })
    response.end("data: [DONE]\n\n")
  } catch (error) { mockErrors.push(String(error)); response.writeHead(500).end(String(error)) }
})

let failure, version
try {
  for (const dir of [project, single, repoA, repoB, home, join(config, "opencode"), iolaus]) mkdirSync(dir, { recursive: true })
  const initRepo = (dir, name) => {
    git(dir, "init", "-q", "-b", "main")
    writeFileSync(join(dir, "README.md"), `${name}\n`)
    git(dir, "add", ".")
    git(dir, "-c", "user.name=QA", "-c", "user.email=qa@example.test", "-c", "commit.gpgsign=false", "commit", "-qm", "init")
    const oid = git(dir, "rev-parse", "HEAD")
    git(dir, "update-ref", "refs/remotes/origin/main", oid)
    return oid
  }
  initRepo(project, "home")
  initRepo(single, "single")
  const oidA = initRepo(repoA, "repo-a")
  const oidB = initRepo(repoB, "repo-b")
  const localOrigin = join(sandbox, "origin.git")
  git(sandbox, "clone", "--bare", repoB, localOrigin)
  git(repoB, "remote", "add", "origin", localOrigin)
  // Make repo-a main off-prod and dirty, plus add a linked worktree and a stale binding
  git(repoA, "switch", "-c", "feat/wip-main")
  git(repoA, "-c", "user.name=QA", "-c", "user.email=qa@example.test", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "ahead")
  writeFileSync(join(repoA, "README.md"), "dirty main\n")
  const wtLive = join(sandbox, "repo-a-wt/live")
  git(repoA, "worktree", "add", "-b", "task/live", wtLive, oidA)
  const wtLiveGitDir = realpathSync(git(wtLive, "rev-parse", "--absolute-git-dir"))
  // Make repo-b main ahead of origin/main so pinned baseRef origin/main differs from HEAD
  git(repoB, "switch", "-c", "feat/local-head")
  writeFileSync(join(repoB, "extra.txt"), "ahead\n")
  git(repoB, "add", ".")
  git(repoB, "-c", "user.name=QA", "-c", "user.email=qa@example.test", "-c", "commit.gpgsign=false", "commit", "-qm", "ahead")
  mkdirSync(join(repoA, ".jj"))
  writeFileSync(join(repoA, ".worktreeinclude"), "node_modules\n")
  writeFileSync(join(repoA, ".git/info/exclude"), ".jj/\n.worktreeinclude\n")

  writeFileSync(join(project, "opencode.json"), JSON.stringify({ references: { "repo-a": { path: repoA }, "repo-b": { path: repoB } } }))

  mock.listen(0, "127.0.0.1")
  await once(mock, "listening")
  const port = mock.address().port

  const localPackage = join(sandbox, "tui-package")
  mkdirSync(localPackage)
  symlinkSync(join(root, "dist"), join(localPackage, "dist"))
  writeFileSync(join(localPackage, "package.json"), JSON.stringify({ name: "opencode-iolaus", type: "module", exports: { ".": "./dist/index.js", "./tui": "./dist/tui.js" } }))
  writeFileSync(join(iolaus, "iolaus.json"), JSON.stringify({
    mcps: [], gh: false, astGrep: false, verify: false, claimReceipt: false, referenceMcp: false,
    homeRepo: { homes: [{ root: project, repositories: [{ path: repoA, prodBranch: "main", tags: ["api"] }, { path: repoB, prodBranch: "main", baseline: true }] }] },
    models: { agents: { sisyphus: "openai/gpt-5.5" }, categories: { quick: "openai/gpt-5.5" } },
  }))
  writeFileSync(join(config, "opencode/opencode.json"), JSON.stringify({
    plugins: [{ package: join(root, "dist") }], model: "openai/gpt-5.5", default_agent: "build",
    permissions: [{ action: "*", resource: "*", effect: "allow" }],
    policies: [{ action: "provider.use", resource: "*", effect: "deny" }, { action: "provider.use", resource: "openai", effect: "allow" }],
    providers: { openai: { package: "@opencode/ai/providers/openai/responses", settings: { apiKey: "mock", baseURL: `http://127.0.0.1:${port}/v1` },
      models: { "gpt-5.5": { tool_call: true, limit: { context: 200000, output: 8192 } } } } },
  }))
  writeFileSync(join(config, "opencode/cli.json"), JSON.stringify({ plugins: [localPackage], theme: { name: "opencode", mode: themeMode } }))

  const env = {
    PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: sandbox, IOLAUS_HOME: iolaus, IOLAUS_TRACE: trace,
    XDG_CONFIG_HOME: config, XDG_DATA_HOME: join(sandbox, "data"), XDG_CACHE_HOME: join(sandbox, "cache"), XDG_STATE_HOME: join(sandbox, "state"),
    OPENCODE_TEST_HOME: home, OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1",
  }
  version = execFileSync(binary, ["--version"], { env, cwd: project, encoding: "utf8" }).trim()
  server = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", "0"], { cwd: project, env, detached: true, stdio: ["ignore", "pipe", "pipe"] })
  closed = once(server, "close")
  processes.push({ pid: server.pid })
  server.stdout.on("data", (d) => { log += d })
  server.stderr.on("data", (d) => { log += d })
  const address = await until(() => log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0], "server address")
  const password = await until(() => log.match(/server password (\S+)/)?.[1], "server password")
  const api = async (method, path, body, directory = project) => {
    const url = new URL(path, address)
    url.searchParams.set("location[directory]", directory)
    const res = await fetch(url, { method, signal: AbortSignal.timeout(60000), headers: { "content-type": "application/json", authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` }, ...(body ? { body: JSON.stringify(body) } : {}) })
    const text = await res.text()
    assert.ok(res.ok, `${method} ${path}: ${res.status} ${text.slice(0, 400)}`)
    return text ? JSON.parse(text) : undefined
  }

  // Create session & run pinned Flow on repo-b (also ensures HomeRepoStore synced repo-a & repo-b)
  const owner = (await api("POST", "/api/session", { agent: "sisyphus", location: { directory: project } })).data.id
  await api("POST", `/api/session/${owner}/prompt`, { text: "QA_PINNED_FLOW", delivery: "queue" })
  const run = await until(async () => {
    const snap = await api("POST", "/api/rpc/iolaus-dag/snapshot", { input: { sessionID: owner } })
    const first = snap.output.runs[0]
    return first && ["completed", "failed"].includes(first.status) ? first : undefined
  }, "pinned flow completed")
  assert.equal(run.status, "completed")
  const workNode = run.nodes.find((n) => n.id === "work")
  assert.equal(workNode.createdFromRef, "origin/main")
  assert.equal(workNode.createdFromOid, oidB)
  git(repoB, "update-ref", "refs/remotes/origin/main", git(repoB, "rev-parse", "HEAD"))
  git(repoB, "worktree", "add", join(sandbox, "repo-b-wt/production"), "main")

  // A set with a same-name binding, an independent task, and a stale plan.
  const dbPath = join(iolaus, "iolaus.db")
  const commonA = realpathSync(join(repoA, ".git"))
  const sql = `
    INSERT OR REPLACE INTO home_worktree_bindings VALUES ('${project}', '${commonA}', 'task', 'live', '${wtLive}', 'task/live', '${wtLiveGitDir}', '${owner}', 1000);
    INSERT OR REPLACE INTO home_worktree_bindings VALUES ('${project}', '${commonA}', 'task', 'audit', '${wtLive}', 'task/live', '${wtLiveGitDir}', '${owner}', 1000);
    INSERT OR REPLACE INTO home_worktree_bindings VALUES ('${project}', '${commonA}', 'plan', 'old-plan', '${join(sandbox, "repo-a-wt/gone")}', 'iolaus/old-plan', '${join(commonA, "worktrees/gone")}', '${owner}', 1001);
    INSERT INTO worktree_sets VALUES ('qa-set', '${project}', 'live', 'task/live', '${owner}', 'active', 1000, 1000);
    INSERT INTO worktree_creations VALUES ('qa-creation', '${commonA}', '${wtLive}', 'task/live', 'manual', 'live', 'origin/main', '${oidA}', 'created', '${wtLiveGitDir}', 1000, 1000);
    INSERT INTO worktree_set_members VALUES ('qa-set', 'qa-creation', '${commonA}');
  `
  execFileSync("sqlite3", [dbPath, sql])
  const homeView = (await api("POST", "/api/rpc/iolaus-dag/homeRepo", { input: { sessionID: owner } })).output
  assert.deepEqual(homeView.repositories.find(repo => repo.alias === "repo-a").tags, ["api"])
  assert.equal(homeView.repositories.find(repo => repo.alias === "repo-a").worktrunkReady, true, "real Worktrunk binary is available")
  const baselineRepo = homeView.repositories.find(repo => repo.alias === "repo-b")
  assert.equal(baselineRepo.baseline.freshness, "stale")
  assert.equal(baselineRepo.baseline.remoteOid, oidB)
  assert.equal(baselineRepo.worktrees.find(tree => tree.createdFrom)?.createdFrom.oid, oidB)
  const rootView = homeView.repositories.find(repo => repo.alias === "repo-a").worktrees.find(tree => tree.role === "main")
  assert.equal(rootView.commitSubject, "ahead")
  assert.ok(rootView.commitTime > 0)
  assert.deepEqual(rootView.changes, [{ status: " M", path: "README.md" }])
  writeFileSync(join(evidence, "home-repo-rpc.json"), JSON.stringify(homeView, null, 2))

  // Also create a single-repo session to verify zero Worktrees clutter in non-Home-Repo workspaces
  const singleOwner = (await api("POST", "/api/session", { agent: "sisyphus", location: { directory: single } })).data.id
  const freshOwner = (await api("POST", "/api/session", { agent: "sisyphus", location: { directory: project } })).data.id
  const projectCall = async (action, id) => {
    const {output} = await api("POST", "/api/rpc/iolaus-dag/projects", {input: {sessionID: freshOwner, action, id}})
    assert.ok(!output.error, output.error)
  }
  await projectCall("new", "studio-models")
  await projectCall("focus", "studio-models")
  await projectCall("leave")
  const projectList = (await api("POST", "/api/rpc/iolaus-dag/projects", {input: {sessionID:freshOwner, action:"list"}})).output
  assert.equal(projectList.focus, "studio-models")
  assert.equal(projectList.items[0].title, "studio-models")
  const note = join(project, "work/projects/studio-models.md")
  writeFileSync(note, readFileSync(note, "utf8").replace(/\n# studio-models[\s\S]*$/, `
# studio-models

**集成进展**：核对 [[work/tasks/T-005|双仓差异]]，随后验证 \`/generate\`。

## 目标与范围

- 图片与视频单模型接入
- 保留分支与工作目录
`))

  // Stop background serve before standalone TUI takes over
  try { process.kill(-server.pid, "SIGTERM") } catch {}
  await Promise.race([closed, delay(5000)])
  try { process.kill(-server.pid, "SIGKILL") } catch {}

  // Hold a single checkout's status until the preview can actually be navigated.
  const bin = join(sandbox, "bin"), gate = join(sandbox, "hold-status")
  mkdirSync(bin)
  writeFileSync(join(bin, "git"), `#!/bin/sh
case " $* " in
  *" status "*)
    if [ "$PWD" = "$QA_CHECKOUT" ] && [ -f "$QA_GATE" ]; then
      echo status >> "$QA_GATE.started"
      n=0
      while [ -f "$QA_GATE" ] && [ "$n" -lt 120 ]; do sleep 0.05; n=$((n+1)); done
      if [ -f "$QA_GATE" ]; then : > "$QA_GATE.timeout"; fi
    fi ;;
esac
exec "$QA_GIT" "$@"
`, { mode: 0o755 })
  tuiEnv = { ...env, TERM: "xterm-256color", LANG: "en_US.UTF-8", QA_CHECKOUT: repoA, QA_GATE: gate,
    QA_GIT: execFileSync("which", ["git"], { encoding: "utf8" }).trim(), QA_BIN: bin }
  tmux("new-session", "-d", "-s", "hr", "-x", "160", "-y", "40", "-c", project, `PATH="$QA_BIN:$PATH" ${JSON.stringify(binary)} --standalone --session ${owner}`)
  tuiProcesses.add(Number(tmux("display-message", "-p", "-t", "hr:0.0", "#{pane_pid}").trim()))
  let tuiTarget = "hr:0.0"
  const pane = () => tmux("capture-pane", "-p", "-t", tuiTarget)
  const ansiPane = () => tmux("capture-pane", "-p", "-e", "-t", tuiTarget)
  const keys = (...values) => tmux("send-keys", "-t", tuiTarget, ...values)

  // 1. Sidebar displays conditional Worktrees entry in Home Repo (symmetric with All flows, zero truncation)
  const entry = /⎇ Worktrees +2 +ctrl\+x +h +›/
  await until(() => pane().includes("Pinned base QA") && entry.test(pane()) && /Focus +studio-models/.test(pane()), "Home Repo sidebar entry")
  trackTui()
  writeFileSync(join(evidence, "01-sidebar.txt"), pane())
  const sidebar = pane().split("\n")
  assert.equal(sidebar.find(line => line.includes("All flows")).indexOf("▱ All flows"), sidebar.find(line => entry.test(line)).indexOf("⎇ Worktrees"))
  assert.match(pane(), /▼ Iolaus/)
  const lineOf = (label) => sidebar.findIndex(line => line.includes(label))
  assert.equal(lineOf("RECENT"), lineOf("▼ Iolaus") + 1)
  assert.match(sidebar[lineOf("▼ Iolaus")], /▼ Iolaus\s*$/)
  assert.equal(lineOf("◫ Projects"), lineOf("All flows") + 2)
  assert.equal(lineOf("◆ Focus"), lineOf("◫ Projects") + 1)
  assert.equal(sidebar[lineOf("◫ Projects")].indexOf("◫ Projects"), sidebar[lineOf("⎇ Worktrees")].indexOf("⎇ Worktrees"))
  assert.match(sidebar[lineOf("◫ Projects")], /◫ Projects +1 +›/)
  assert.equal(sidebar.findIndex(line => entry.test(line)), lineOf("Focus") + 1)
  assert.match(sidebar[lineOf("All flows") + 1], /─{20,}/, "one divider separates flows and workspace")
  results.push({ name: "Worktrees follows Projects and its summary at the bottom of sidebar navigation", verdict: "PASS" })

  // 2. Open HomeRepoDialog via <leader>h (C-x h)
  keys("C-x")
  await delay(150)
  writeFileSync(gate, "")
  const started = Date.now()
  keys("h")
  const preview = await until(() => {
    const text = pane()
    return text.includes("checking…") && text.includes("task/live") && text.includes("feat/local-head") && text
  }, "branches visible before status", 10000)
  const previewMs = Date.now() - started
  assert.doesNotMatch(preview, /dirty 1|u +unbind|Warnings 0|Bound 0|▦ live|✓ audit/)
  assert.match(preview, /▌ .*feat\/wip-main +@root/)
  assert.doesNotMatch(preview, /No local changes|HEAD included|Same commit|Uncommitted files/)
  writeFileSync(join(evidence, "02-preview.txt"), preview)
  await until(() => existsSync(`${gate}.started`), "slow checkout reached status", 10000)
  keys("j")
  await until(() => /▌ .*task\/live/.test(pane()), "keyboard navigation during preview", 5000)
  rmSync(gate)
  await until(() => /All \d+ +Warnings \d+ +Bound \d+/.test(pane()) && pane().includes("@repo-a") && pane().includes("@repo-b") && pane().includes("iolaus/old-plan"), "HomeRepoDialog opened")
  const dialogText = pane(), dialogAnsi = ansiPane()
  assert.ok(!existsSync(`${gate}.timeout`), "navigation completed before the Git status gate timed out")
  assert.match(dialogText, /▌ .*task\/live/)
  assert.match(dialogText, /2\/6 │ +↑ +↓ .*Esc +close/, "wide position sits before navigation, separate from the exit action")
  assert.equal(readFileSync(`${gate}.started`, "utf8"), "status\n", "one cold status scan of repo-a")
  results.push({ name: "Branches navigable while status is blocked, selection retained on completion", verdict: "PASS", previewMs })
  writeFileSync(join(evidence, "02-homerepo-dialog.txt"), dialogText)
  writeFileSync(join(evidence, "02-homerepo-dialog.ansi"), dialogAnsi)
  assert.doesNotMatch(dialogText, /◆ ROOT|\bdirty \d|\bmerged\b|outside container/i)
  assert.match(dialogText, /@repo-a +3 .*✓.*jj.*main/)
  assert.match(dialogText, /\? +Legend +» Hide details/)
  assert.match(dialogText, /▣  @repo-a/)
  assert.match(dialogText, /▌  ├  task\/live/)
  assert.match(dialogText, /feat\/wip-main +@root .*± *1 .*↑ *1/)
  assert.match(dialogText, /feat\/local-head +@root/)
  assert.match(dialogText, /Worktree set +.*live/)
  assert.match(dialogText, /Task binding +.*audit/)
  assert.match(dialogText, /Worktrunk +.*Ready/)
  assert.match(dialogText, /Compare with +origin\/main/)
  assert.match(dialogText, /HEAD +[a-f0-9]{7}/)
  assert.match(dialogText, /Same commit/)
  const branch = dialogText.match(/├ +main +.*↓ *1/)?.[0]
  assert.ok(branch, "linked production checkout shows branch and drift")
  const primary = cellStyle(dialogAnsi, "@root")
  const prod = cellStyle(dialogAnsi, branch, branch.indexOf("main"))
  assert.ok(contrast(primary.fg, primary.bg) >= 4.5)
  assert.ok(prod.bold && contrast(prod.fg, prod.bg) >= 4.5)
  const surface = cellStyle(dialogAnsi, "feat/wip-main").bg
  assert.equal(primary.bg, surface, "@root is text, not a second capsule")
  const selected = cellStyle(dialogAnsi, "▌  ├  task/live", 6)
  const [red, , blue] = selected.bg.split(",").map(Number)
  assert.ok(blue > red && contrast(selected.fg, selected.bg) >= 4.5, "blue selection keeps its contrast")
  const change = cellStyle(dialogAnsi, "± 1")
  assert.notEqual(change.bg, surface)
  assert.ok(contrast(change.fg, change.bg) >= 4.5)
  assert.equal(cellStyle(dialogAnsi, "↑").bg, surface, "drift uses the row surface")
  assert.match(dialogText, /task\/live +.*∞ *2.*▦/)
  assert.match(dialogText, /stale/)
  const activeTabStyle = cellStyle(dialogAnsi, "All ")
  assert.ok(contrast(activeTabStyle.fg, activeTabStyle.bg) >= 4.5, "Active filter tab meets AA contrast")
  results.push({ name: "Compact list and full inspector distinguish root, production, assignments, status and history", verdict: "PASS", themeMode })

  keys("d")
  const collapsed = await until(() => {
    const screen = pane()
    if (screen.includes("Compare with")) return false
    const lines = screen.split("\n")
    const row = lines.findIndex(line => /▌ .*task\/live/.test(line))
    const divider = lines.find(line => /─{40,}/.test(line))?.match(/─{40,}/)
    if (row < 0 || !divider) return false
    const column = lines[row].indexOf("task/live")
    const right = divider.index + divider[0].length
    // Long evidence paths wrap; exclude the host sidebar outside the dialog.
    let path = ""
    for (const line of lines.slice(row + 1)) {
      const part = line.slice(column, right).trimEnd()
      if (!part || !wtLive.startsWith(path + part)) break
      path += part
      if (path === wtLive) return lines
    }
    return false
  }, "collapse keeps the full selected path aligned with the branch", 5000)
  assert.match(collapsed.find(line => line.includes("Legend")), /« Show details/)
  const taskRow = collapsed.findIndex(line => line.includes("task/live"))
  assert.equal(collapsed[taskRow].indexOf("task/live"), collapsed[taskRow + 1].indexOf(wtLive.slice(0, 8)), "path aligns with the branch")
  assert.ok(collapsed[taskRow].indexOf("∞") > 110, "wide layout anchors status to the right")
  assert.equal(collapsed[taskRow].indexOf("∞"), collapsed.find(line => line.includes("old-plan")).indexOf("∞"))
  assert.equal(collapsed.find(line => line.includes("↑ 1")).indexOf("↑") + 7, collapsed.find(line => line.includes("↓ 1")).indexOf("↓"))
  writeFileSync(join(evidence, "02-collapsed.txt"), pane())
  keys("d")
  await until(() => pane().includes("Compare with"), "reopen inspector", 5000)
  keys("?")
  await until(() => pane().includes("Worktrees legend"), "keyboard legend", 5000)
  assert.match(pane(), /Local changes/)
  writeFileSync(join(evidence, "02-legend.txt"), pane())
  keys("Escape")
  await until(() => /▌ .*task\/live/.test(pane()) && pane().includes("Compare with"), "legend returns to selection", 5000)
  tmux("resize-window", "-t", "hr:0", "-x", "82", "-y", "40")
  await until(() => /▌ .*task\/live/.test(pane()) && pane().includes("Compare with") && !entry.test(pane()), "narrow inspector", 5000)
  writeFileSync(join(evidence, "02-narrow.txt"), pane())
  tmux("resize-window", "-t", "hr:0", "-x", "160", "-y", "40")
  await until(() => pane().includes("Task binding") && pane().includes("Worktrunk"), "wide inspector restored", 5000)
  results.push({ name: "Detail toggle, legend, Esc, and narrow/wide resize retain selected checkout", verdict: "PASS" })

  writeFileSync(join(repoA, "new.txt"), "untracked\n")
  writeFileSync(gate, "")
  keys("r")
  await until(() => pane().includes("refreshing…") && readFileSync(`${gate}.started`, "utf8") === "status\nstatus\n", "explicit refresh started", 10000)
  assert.match(pane(), /▌ .*task\/live/)
  assert.match(pane(), /± *1/)
  rmSync(gate)
  await until(() => !pane().includes("refreshing…") && /± *2/.test(pane()), "live refresh updates the local change count", 5000)
  assert.ok(!existsSync(`${gate}.timeout`))
  assert.match(pane(), /▌ .*task\/live/)
  keys("k")
  await until(() => pane().includes("Uncommitted files") && pane().includes("new.txt"), "full local changes after refresh", 5000)
  assert.match(pane(), /Modified +README.md/)
  assert.match(pane(), /Untracked +new.txt/)
  assert.match(pane(), /HEAD not included/)
  writeFileSync(join(evidence, "02-changes.txt"), pane())
  keys("j")
  results.push({ name: "Explicit refresh retains current rows and updates Git status in place", verdict: "PASS" })

  // 3. Navigate to stale binding and unbind with 'u' (without touching Git)
  keys("j")
  await until(() => /▌ .*iolaus\/old-plan/.test(pane()) && /u +unbind/.test(pane()) && pane().includes("Stale binding"), "u unbind hint appears on stale row", 5000)
  keys("u")
  await until(() => !pane().includes("iolaus/old-plan") && pane().includes("Bound 1"), "stale binding removed live")
  writeFileSync(join(evidence, "03-after-unbind.txt"), pane())
  assert.equal(existsSync(wtLive), true, "worktree directory untouched on disk")
  results.push({ name: "HomeRepoDialog unbinds stale binding in iolaus.db without touching Git", verdict: "PASS" })

  // 4. Filter cycle (f -> Warnings -> Bound -> All) & Esc close
  keys("f")
  await until(() => pane().includes("feat/wip-main") && !pane().includes("task/live"), "Warnings filter")
  assert.match(pane(), /feat\/local-head +@root/, "clean root on a non-production branch remains a warning")
  writeFileSync(join(evidence, "04-warnings-filter.txt"), pane())
  keys("f")
  await until(() => pane().includes("task/live") && !pane().includes("feat/local-head") && !pane().includes("off-prod"), "Bound filter")
  assert.match(pane(), /@root on feat\/wip-main.*changes 2/, "filtered-out root warnings move to the header")
  writeFileSync(join(evidence, "04-bound-filter.txt"), pane())
  keys("f")
  await until(() => pane().includes("feat/local-head") && pane().includes("task/live"), "All filter restored")
  git(repoA, "switch", "main")
  keys("r")
  await until(() => {
    const screen = pane()
    return !screen.includes("refreshing…") && / main +@root .*± *2/.test(screen)
  }, "root on production after refresh", 10000)
  assert.ok(cellStyle(ansiPane(), " main @root", 1).bold, "production emphasis follows the branch")
  assert.doesNotMatch(pane(), /feat\/wip-main|off-prod|≠/)
  writeFileSync(join(evidence, "04-root-production.txt"), pane())
  results.push({ name: "@root and the bold branch sit together after switching back to production", verdict: "PASS" })
  keys("j")
  await until(() => /Baseline +stale/.test(pane()) && pane().includes(oidB.slice(0, 10)), "last verification differs from moved tracking ref")
  writeFileSync(join(evidence, "04-baseline.txt"), pane())
  results.push({ name: "Worktrees distinguishes a stale verified baseline from the local comparison", verdict: "PASS" })
  keys("Escape")
  await until(() => !pane().includes("Warnings") && entry.test(pane()), "HomeRepoDialog closed via Esc")
  results.push({ name: "Filter cycling and Escape close restore session cleanly", verdict: "PASS" })

  // 5. Open Flow list via <leader>d -> Enter into Flow details -> Enter into NodeDetails Base provenance row
  keys("C-x")
  await delay(150)
  keys("d")
  await until(() => pane().includes("Pinned base QA") && pane().includes("Flows 1"), "All flows list opened")
  keys("Enter")
  await until(() => pane().includes("Pinned base QA") && pane().includes("Pinned worker"), "Flow dialog opened")
  keys("Enter")
  await until(() => pane().includes("Node details") && pane().includes(`origin/main @ ${oidB.slice(0, 7)}`), "NodeDetails Base provenance row")
  writeFileSync(join(evidence, "05-node-details-base.txt"), pane())
  writeFileSync(join(evidence, "05-node-details-base.ansi"), ansiPane())
  assert.match(pane(), new RegExp(`Base +origin/main @ ${oidB.slice(0, 7)}`))
  assert.equal((pane().match(/\bBase\b/g) ?? []).length, 1)
  keys("Escape")
  await delay(100)
  keys("Escape")
  results.push({ name: "NodeDetails displays Base provenance (origin/main + short OID)", verdict: "PASS" })

  // 6. Verify single-repo workspace hides Worktrees sidebar entry and renders calm empty dialog on <leader>h
  tmux("new-window", "-t", "hr", "-n", "single", "-c", single, `${JSON.stringify(binary)} --standalone --session ${singleOwner}`)
  tuiTarget = "hr:1.0"
  tuiProcesses.add(Number(tmux("display-message", "-p", "-t", tuiTarget, "#{pane_pid}").trim()))
  await until(() => pane().includes("No active flows"), "single-repo sidebar loaded")
  trackTui()
  assert.doesNotMatch(pane(), /Worktrees/, "single-repo sidebar omits Worktrees entry")
  keys("C-x")
  await delay(150)
  keys("h")
  await until(() => pane().includes("No local references configured in this workspace."), "single-repo calm empty dialog")
  writeFileSync(join(evidence, "06-single-repo-empty.txt"), pane())
  keys("Escape")
  results.push({ name: "Single-repo workspace hides sidebar entry and shows calm empty dialog", verdict: "PASS" })

  tmux("new-window", "-t", "hr", "-n", "fresh", "-c", project, `${JSON.stringify(binary)} --standalone --session ${freshOwner}`)
  tuiTarget = "hr:2.0"
  tuiProcesses.add(Number(tmux("display-message", "-p", "-t", tuiTarget, "#{pane_pid}").trim()))
  await until(() => /Focus +studio-models/.test(pane()) && entry.test(pane()), "fresh Home Repo entry without flows")
  trackTui()
  assert.doesNotMatch(pane(), /All flows|No active flows/)
  writeFileSync(join(evidence, "07-fresh-sidebar.txt"), pane())
  results.push({ name: "Fresh Home Repo shows Worktrees before any Flow exists", verdict: "PASS" })

  const projectScreen = async (check, label) => {
    try { await until(() => check(pane()), label, 10000) }
    catch (error) { writeFileSync(join(evidence, "project-failure.txt"), pane()); throw error }
  }
  await projectScreen(text => text.includes("◫ Projects") && /Focus +studio-models/.test(text), "project focus without membership")
  const fresh = pane().split("\n")
  assert.equal(fresh.findIndex(line => entry.test(line)), fresh.findIndex(line => /Focus +studio-models/.test(line)) + 1)
  const openPanel = async title => {
    keys("C-p"); await delay(300); keys(title)
    await projectScreen(text => text.split("\n").some(line => line.includes(title) && line.includes("Iolaus")), `Native Iolaus command: ${title}`)
    keys("Enter")
  }
  await openPanel("Worktrees")
  await projectScreen(text => /All \d+ +Warnings \d+ +Bound \d+/.test(text), "Worktrees from Iolaus")
  keys("Escape"); await projectScreen(text => entry.test(text) && text.includes("◫ Projects"), "Close Worktrees")
  await openPanel("Projects")
  await projectScreen(text => text.includes("feat/studio-models") && text.includes("No delivery target") && text.includes("双仓差异"), "Project detail")
  assert.doesNotMatch(pane(), /\[\[work|\*\*集成进展|## 目标与范围|`\/generate`/)
  assert.match(pane(), /select +Enter +join +u +unfocus +n +new +a +adopt +x +close project +f +filter +r +refresh +PgUp +PgDn +scroll +Esc +close/)
  results.push({ name: "Projects places management, navigation and Escape on the same terminal row", verdict: "PASS" })
  writeFileSync(join(evidence, "08-projects.txt"), pane())
  keys("Enter")
  await projectScreen(text => text.includes("Joined") && /1 session\b/.test(text), "Join from keyboard")
  keys("Escape")
  await projectScreen(text => /● ◆ +studio-models/.test(text) && entry.test(text), "Joined and Focus merged by project ID")
  const merged = pane()
  writeFileSync(join(evidence, "08-merged-sidebar.txt"), merged)
  // A successful join also names the project in a transient toast outside the sidebar.
  const mergedLines = merged.split("\n")
  const projectsRow = mergedLines.findIndex(line => line.includes("◫ Projects"))
  assert.ok(projectsRow >= 0)
  assert.match(mergedLines[projectsRow + 1], /● ◆ +studio-models\s*$/)
  assert.match(mergedLines[projectsRow + 2], entry)
  await openPanel("Projects")
  await projectScreen(text => text.includes("Joined") && text.includes("No delivery target"), "Project detail retains membership")
  results.push({ name: "Workspace sidebar merges Joined + Focus without duplicating the title", verdict: "PASS" })
  // The earlier Worktrees fixture simulated a colocated checkout; Projects correctly refuses it.
  renameSync(join(repoA, ".jj"), join(sandbox, "worktrees-jj-fixture"))
  for (const [dir, alias, changes] of [[repoA, "repo-a", 1], [repoB, "repo-b", 12]]) {
    const checkout = join(sandbox, `${alias}-wt/studio-models`)
    git(dir, "worktree", "add", "-b", "feat/studio-models", checkout, "HEAD")
    for (let i = 0; i < changes; i++) writeFileSync(join(checkout, `change-${i}.txt`), "pending\n")
    keys("a")
    await projectScreen(text => text.includes("Adopt target"), "Adopt prompt")
    keys(alias)
    await delay(150)
    keys("Enter")
    await projectScreen(text => text.includes(`@${alias}`) && text.includes(`${changes} local change`), `Adopt ${alias}`)
  }
  const deliveries = pane().split("\n").filter(line => /@repo-[ab].+local changes?/.test(line))
  assert.equal(deliveries.length, 2)
  assert.equal(deliveries[0].indexOf("@repo-a"), deliveries[1].indexOf("@repo-b"))
  assert.equal(deliveries[0].indexOf("local change") + 12, deliveries[1].indexOf("local changes") + 13)
  assert.equal(pane().match(/local changes?/g)?.length, 2)
  writeFileSync(join(evidence, "08-project-targets.txt"), pane())
  results.push({ name: "Markdown, vault labels, two aligned targets and no repeated local changes", verdict: "PASS" })
  keys("u")
  await projectScreen(text => text.includes("Joined") && !text.includes("Focus"), "Clear focus without leaving")
  keys("l")
  await projectScreen(text => text.includes("0 sessions") && !text.includes("Joined"), "Leave project")
  keys("n")
  await projectScreen(text => text.includes("New project"), "Project creation input")
  keys("test-two Test Two")
  await delay(150)
  keys("Enter")
  await projectScreen(text => text.includes("Test Two") && text.includes("feat/test-two") && text.includes("Joined"), "Project creation")
  keys("x")
  await projectScreen(text => text.includes("Close project?"), "Close requires confirmation")
  keys("Escape")
  await projectScreen(text => text.includes("feat/test-two") && text.includes("Joined") && !text.includes("Close project?"), "Cancel preserves membership")
  keys("x")
  await projectScreen(text => text.includes("Close project?"), "Close confirmation")
  keys("Enter")
  await projectScreen(text => /x +reopen/.test(text) && text.includes("Closed"), "Confirm closes the selected project")
  results.push({ name: "Create project, cancel and confirm close without losing selection", verdict: "PASS" })
  keys("k")
  await projectScreen(text => text.includes("feat/studio-models"), "Return to the open project")
  tmux("resize-window", "-t", "hr:2", "-x", "76", "-y", "26")
  await projectScreen(text => /d +details/.test(text), "narrow project list")
  assert.match(pane(), /Enter +join +d +details[^\n]*Esc +close/)
  keys("d")
  await projectScreen(text => text.includes("feat/studio-models") && text.includes("unverified"), "narrow project detail")
  assert.match(pane(), /Enter +join +d +list[^\n]*Esc +back/)
  writeFileSync(join(evidence, "09-project-narrow.txt"), pane())
  keys("Escape")
  await projectScreen(text => /d +details/.test(text), "back to narrow list")
  keys("Escape")
  results.push({ name: "Projects sidebar, palette, join, unfocus, leave and narrow details", verdict: "PASS" })

  assert.deepEqual(mockErrors, [])
} catch (error) {
  try { writeFileSync(join(evidence, "failure-pane.txt"), tmux("capture-pane", "-p", "-t", "hr:0.0")) } catch {}
  failure = String(error?.stack ?? error)
} finally {
  try { tmux("kill-server") } catch {}
  for (const pid of tuiProcesses) {
    try { process.kill(pid, "SIGTERM") } catch {}
  }
  await delay(400)
  for (const pid of tuiProcesses) {
    try { process.kill(pid, "SIGKILL") } catch {}
  }
  if (server?.pid) {
    try { process.kill(-server.pid, "SIGKILL") } catch {}
  }
  mock.closeAllConnections()
  if (mock.listening) await new Promise((done) => mock.close(done))
  rmSync(join(root, socket), { force: true })
  rmSync(sandbox, { recursive: true, force: true })
}

const after = hostState()
const cleanup = {
  sandboxRemoved: !existsSync(sandbox),
  mockClosed: !mock.listening,
  hostConfigUnchanged: Object.keys(before).every((k) => before[k] === after[k]),
  processesStopped: [...tuiProcesses, ...processes.map(p => p.pid)].every(pid => { try { process.kill(pid, 0); return false } catch { return true } }),
}
if (!Object.values(cleanup).every(Boolean)) failure ??= "cleanup or isolation check failed"
const receipt = {
  verdict: failure ? "FAIL" : "PASS",
  failure,
  version,
  themeMode,
  pluginSha256: hash(join(root, "dist/index.js")),
  tuiSha256: hash(join(root, "dist/tui.js")),
  buildSha256: Object.fromEntries(["index.js", "tui.js", "prompts.js"].map(file => [file, hash(join(root, "dist", file))])),
  results,
  changedHostFiles: Object.keys(before).filter(k => before[k] !== after[k]),
  cleanup,
  mockErrors,
}
writeFileSync(join(evidence, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n")
console.log(JSON.stringify(receipt, null, 2))
process.exitCode = failure ? 1 : 0
