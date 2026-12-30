import assert from "node:assert/strict"
import { flowCommand } from "./qa-flow-command.mjs"
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import http from "node:http"
import { once } from "node:events"
import { assertFilterPills, assertNeutralHover, cellStyle, contrast, luminance, tuiBuildHashes } from "./qa-tui-controls.mjs"
import { assertC2, assertH2 } from "./qa-tui-header.mjs"

const root = resolve(new URL("..", import.meta.url).pathname)
const packageRoot = resolve(process.env.IOLAUS_QA_PACKAGE_ROOT ?? root)
const buildSha256 = tuiBuildHashes(packageRoot)
const mode = process.env.IOLAUS_QA_THEME ?? "light"
assert.ok(mode === "light" || mode === "dark")
const evidence = resolve(process.argv[2] ?? join(root, ".iolaus/evidence/20260924-iolaus-dag-tui"))
assert.ok(evidence.startsWith(`${join(root, ".iolaus/evidence")}/`) || evidence.startsWith(join(realpathSync(tmpdir()), "opencode", "qa-m4-")))
mkdirSync(evidence, { recursive: false })

const binary = process.env.QA_OPENCODE_BIN ?? "/opt/homebrew/bin/opencode"
const sandbox = realpathSync(mkdtempSync(join(evidence, "sandbox-")))
const project = join(sandbox, "project")
const localPackage = join(sandbox, "iolaus-package")
const home = join(sandbox, "home")
const config = join(sandbox, "config")
const formFixture = join(sandbox, "qa-form-entry.ts")
const formPlugin = join(sandbox, "qa-form-plugin")
const formResult = join(sandbox, "qa-form-result.json")
const iconPlugin = join(sandbox, "qa-icon-plugin")
const iconResult = join(evidence, "model-icons-host.json")
const tracePath = join(evidence, "trace.ndjson")
const tmuxLog = join(evidence, "tmux.log")
mkdirSync(project, { recursive: true })
execFileSync("git", ["init", "-q", "-b", "main"], { cwd: project })
mkdirSync(localPackage, { recursive: true })
mkdirSync(join(config, "opencode"), { recursive: true })
mkdirSync(home, { recursive: true })
mkdirSync(join(project, "node_modules"), { recursive: true })
mkdirSync(join(config, "opencode/plugins/iolaus"), { recursive: true })
symlinkSync(root, join(project, "node_modules/opencode-iolaus"), "dir")
symlinkSync(join(packageRoot, "dist"), join(localPackage, "dist"), "dir")
writeFileSync(join(localPackage, "package.json"), JSON.stringify({ name: "opencode-iolaus", type: "module", main: "./dist/index.js", exports: { ".": "./dist/index.js", "./tui": "./dist/tui.js" } }))
mkdirSync(formPlugin)
writeFileSync(join(formPlugin, "package.json"), JSON.stringify({ name: "iolaus-qa-form", type: "module", exports: { "./tui": "./tui.js" } }))
writeFileSync(formFixture, `
import { writeFileSync } from "node:fs"
import { Plugin } from "@opencode/plugin/tui"
import { collectFormOutcome } from ${JSON.stringify(join(packageRoot, "src/tui/dialog-actions.ts"))}
export default Plugin.define({ id: "iolaus.qa.form", setup(context) {
  context.keymap.layer(() => ({ commands: [{ bind: "f7", run: async () => {
    const result = await collectFormOutcome(context, { id: "frm_qa", sessionID: "ses_qa", title: "QA optional numeric fields", fields: [
      { key: "amount", type: "number", title: "Optional amount", required: false },
      { key: "count", type: "integer", title: "Optional count" },
      { key: "name", type: "string", title: "Required name", required: true },
    ] })
    writeFileSync(${JSON.stringify(formResult)}, JSON.stringify(result))
  } }] }))
} })
`)
execFileSync("bun", ["build", formFixture, "--target=node", "--packages=external", `--outfile=${join(formPlugin, "tui.js")}`], { cwd: packageRoot })
mkdirSync(iconPlugin)
writeFileSync(join(iconPlugin, "package.json"), JSON.stringify({ name: "iolaus-qa-icons", type: "module", exports: { "./tui": "./model-icon-host.js" } }))
execFileSync("bun", ["-e", `import solidPlugin from "@opentui/solid/bun-plugin"; const result = await Bun.build({ entrypoints: ["tests/fixtures/model-icon-host.tsx"], outdir: ${JSON.stringify(iconPlugin)}, target: "node", plugins: [solidPlugin], external: ["@opencode/plugin/*", "@opentui/core", "@opentui/core/*", "@opentui/solid", "solid-js", "solid-js/*"] }); if (!result.success) throw new AggregateError(result.logs)`], { cwd: packageRoot })

const realHome = homedir()
const realConfig = join(realHome, ".config/opencode/opencode.json")
const realDatabase = join(realHome, ".local/share/opencode/opencode.db")
const digest = async (path) => {
  if (!existsSync(path)) return "absent"
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest("hex")
}
const realBefore = { config: await digest(realConfig), database: await digest(realDatabase) }
const hostDatabaseUsers = () => {
  const result = spawnSync("lsof", ["-t", realDatabase], { encoding: "utf8" })
  assert.ok(result.status === 0 || result.status === 1, result.stderr)
  return result.stdout.trim().split("\n").filter(Boolean).map(Number)
}
const hostUsersBefore = hostDatabaseUsers()
// Other host sessions keep writing the real database, so its digest can change for unrelated reasons. Isolation is
// proven directly: no process of the sandbox TUI opens a database outside the sandbox, at the start or at the end.
const sandboxDatabases = (panePID) => {
  const processes = spawnSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" })
  assert.equal(processes.status, 0, processes.stderr)
  const children = processes.stdout.trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number))
  const processPIDs = [panePID]
  for (const pid of processPIDs) for (const [child, parent] of children) if (parent === pid) processPIDs.push(child)
  // A child that exits between ps and lsof makes lsof exit 1; the files of the others are still listed.
  const openFiles = spawnSync("lsof", ["-Fn", "-p", processPIDs.join(",")], { encoding: "utf8" })
  return [...new Set(openFiles.stdout.split("\n").filter((line) => /^n.*\.db(?:-(?:wal|shm))?$/.test(line)).map((line) => line.slice(1)))].sort()
}

// Local mock model: the main session creates a plan-review DAG and waits; children answer by role. The reviewer (a
// judge) fails once so the graph shows a revise branch, then passes so the accept gate waits on screen.
const requests = []
const historyRuns = Array.from({ length: 4 }, (_, index) => `TUI history ${index + 1}`)
const firstReview = Promise.withResolvers()
const firstReviewReply = 'Step 2 has no verification; do not use "VERDICT: PASS".\n\nVERDICT: FAIL'
function events(text, call) {
  const id = `resp_${requests.length}`, item = `item_${requests.length}`
  const result = [{ type: "response.created", response: { id, created_at: Math.floor(Date.now() / 1000), model: "gpt-5.5" } }]
  if (call) {
    const args = JSON.stringify(call.args)
    result.push({ type: "response.output_item.added", output_index: 0, item: { type: "function_call", id: item, call_id: item, name: call.name, arguments: "" } },
      { type: "response.function_call_arguments.delta", item_id: item, output_index: 0, delta: args },
      { type: "response.output_item.done", output_index: 0, item: { type: "function_call", id: item, call_id: item, name: call.name, arguments: args, status: "completed" } })
  } else {
    result.push({ type: "response.output_item.added", output_index: 0, item: { type: "message", id: item } },
      { type: "response.output_text.delta", item_id: item, output_index: 0, delta: text },
      { type: "response.output_item.done", output_index: 0, item: { type: "message", id: item } })
  }
  result.push({ type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } })
  return result
}
const mock = http.createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/v1/responses") return res.writeHead(404).end()
  const chunks = []; for await (const chunk of req) chunks.push(chunk)
  const body = JSON.parse(Buffer.concat(chunks).toString())
  const tools = (body.tools ?? []).map((t) => t.name ?? t.function?.name)
  const input = body.input ?? []
  const messageText = input.filter((item) => item?.type === "message").map((item) => JSON.stringify(item)).join("\n")
  const lastUser = input.findLastIndex((item) => item.role === "user")
  const latestUser = JSON.stringify(input[lastUser] ?? "")
  const firstUser = JSON.stringify(input.find((item) => item.role === "user") ?? "")
  const turnHasResult = input.slice(lastUser).some((item) => /^(function|custom_tool)_call_output$/.test(item.type ?? ""))
  const historyName = historyRuns[Number(/IOLAUS_TUI_HISTORY_(\d+)/.exec(latestUser)?.[1]) - 1]
  requests.push({ tools, hasInstructions: Boolean(body.instructions), text: messageText.slice(0, 200) })
  let text = "IOLAUS_TUI_QA_DONE", call
  if (messageText.includes("IOLAUS_TUI_QUESTION_CHILD")) {
    if (messageText.includes("IOLAUS_TUI_REPLY_GREEN")) text = "IOLAUS_TUI_QUESTION_ANSWERED"
    else if (tools.includes("iolaus_ask")) call = { name: "iolaus_ask", args: { question: "Which **color** should `live-tui` use?" } }
  } else if (latestUser.includes("IOLAUS_TUI_QUESTION_OWNER") && tools.includes("flow_inspect")) {
    if (!turnHasResult) call = flowCommand({ action: "create", definition: {
      name: "TUI question", nodes: [{ id: "ask", title: "Pick a color", agent: "sisyphus", prompt: "IOLAUS_TUI_QUESTION_CHILD" }],
    } })
  } else if (firstUser.includes("IOLAUS_TUI_HISTORY_WORK")) text = "IOLAUS_TUI_HISTORY_DONE"
  else if (firstUser.includes("IOLAUS_TUI_CALL_CHILD")) text = "IOLAUS_TUI_CALL_DONE"
  else if (latestUser.includes("IOLAUS_TUI_CALL_OWNER") && tools.includes("subagent")) {
    if (!turnHasResult) call = { name: "subagent", args: { agent: "quick", description: "Check TUI call history", prompt: "IOLAUS_TUI_CALL_CHILD" } }
  } else if (historyName && tools.includes("flow_inspect")) {
    if (!turnHasResult) call = flowCommand({ action: "create", definition: {
      name: historyName, nodes: [{
        id: "check", agent: "quick", title: "Check history", prompt: "IOLAUS_TUI_HISTORY_WORK",
      }],
    } })
  } else if (messageText.includes("<iolaus-review-verdict>")) {
    const revised = messageText.includes("Round 2:")
    if (!revised) await firstReview.promise
    text = revised ? "Looks right.\nVERDICT: PASS" : firstReviewReply
  } else if (messageText.includes("Write the work plan")) { await new Promise((done) => setTimeout(done, 4500)); text = "IOLAUS_TUI_PLAN_V1" }
  else if (/the reviewer rejected the plan/i.test(messageText)) { await new Promise((done) => setTimeout(done, 2500)); text = "IOLAUS_TUI_PLAN_V2" }
  else if (messageText.includes("Execute the approved plan")) text = "IOLAUS_TUI_EXECUTED"
  else if (latestUser.includes("Run a plan-review DAG for IOLAUS_TUI_TASK") && tools.includes("flow_inspect")) {
    const prior = (body.input ?? []).filter((item) => /^(function|custom_tool)_call_output$/.test(item?.type ?? "")).at(-1)?.output
    let result
    if (prior) {
      result = JSON.parse(prior)
      if (result?.run && result?.events) result = result.run
    }
    if (!result) call = flowCommand({ action: "create", template: { template: "plan-review", task: "IOLAUS_TUI_TASK", executor: "sisyphus" } })
    else if (result.status === "running" || result.status === "paused") { await new Promise((done) => setTimeout(done, 3000)); call = flowCommand({ action: "snapshot", run_id: result.runID }) }
  }
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
  for (const event of events(text, call)) res.write(`data: ${JSON.stringify(event)}\n\n`)
  res.end("data: [DONE]\n\n")
})
mock.listen(0, "127.0.0.1"); await once(mock, "listening")
const mockURL = `http://127.0.0.1:${mock.address().port}/v1`
mkdirSync(join(home, ".iolaus"), { recursive: true })
writeFileSync(join(home, ".iolaus", "iolaus.json"), JSON.stringify({ enabled: true, mcps: [], gh: false, verify: false, models: { agents: { prometheus: "openai/gpt-5.5", momus: "openai/gpt-5.5", sisyphus: "openai/gpt-5.5", atlas: "openai/gpt-5.5" }, categories: { quick: ["openai/gpt-5.5", "openai/gpt-5.5-fallback"] } } }))

writeFileSync(join(config, "opencode/opencode.json"), JSON.stringify({
  plugins: [{ package: join(packageRoot, "dist") }],
  model: "openai/gpt-5.5",
  permissions: [{ action: "*", resource: "*", effect: "allow" }],
  provider: { openai: { options: { apiKey: "fake-key", baseURL: mockURL }, models: {
    "gpt-5.5": { tool_call: true, limit: { context: 200000, output: 8192 } },
  } } },
}))
writeFileSync(join(config, "opencode/cli.json"), JSON.stringify({ plugins: [localPackage], theme: { name: "opencode", mode }, session: { verbosity: "medium" } }))
writeFileSync(join(config, "opencode/plugins/iolaus/package.json"), JSON.stringify({ type: "module", exports: { "./tui": "./tui.ts" } }))
writeFileSync(join(config, "opencode/plugins/iolaus/tui.ts"), `export { default } from ${JSON.stringify(join(packageRoot, "dist/tui.js"))}\n`)

const env = {
  PATH: process.env.PATH,
  TMPDIR: sandbox,
  HOME: home,
  USERPROFILE: home,
  PWD: project,
  XDG_CONFIG_HOME: config,
  XDG_DATA_HOME: join(sandbox, "data"),
  XDG_CACHE_HOME: join(sandbox, "cache"),
  XDG_STATE_HOME: join(sandbox, "state"),
  OPENCODE_TEST_HOME: home,
  OPENCODE_DISABLE_AUTOUPDATE: "1",
  OPENCODE_DISABLE_MODELS_FETCH: "1",
  IOLAUS_TRACE: tracePath,
  IOLAUS_HOME: join(home, ".iolaus"),
  OPENCODE_CLI_CONFIG_CONTENT: JSON.stringify({ plugins: [localPackage, formPlugin, iconPlugin], keybinds: { "theme.switch_mode": "f6" } }),
  IOLAUS_QA_ICONS: iconResult,
}

const seedTeam = ownerSessionID => execFileSync("bun", ["-e", `
  import { DagStore } from ${JSON.stringify(join(root, "src/dag/store.ts"))}
  import { graphFingerprint, nodeFingerprint } from ${JSON.stringify(join(root, "src/dag/fingerprint.ts"))}
  import { createBoard } from ${JSON.stringify(join(root, "src/team/board.ts"))}
  import { enrollTeam } from ${JSON.stringify(join(root, "src/team/store.ts"))}
  import { teamWave } from ${JSON.stringify(join(root, "src/team/tools.ts"))}
  import { join } from "node:path"
  const [project, ownerSessionID] = process.argv.slice(1)
  const store = new DagStore(join(process.env.IOLAUS_HOME, "iolaus.db"), project)
  const members = ["spec", "domain", "runtime", "render", "verify"].map(id => ({ id, agent: id === "verify" ? "momus" : "deep-low" }))
  const tasks = ["requirements", "baseline", "catalog", "plate", "staging", "layout"].map(id => ({ id, title: "Check " + id }))
  const board = createBoard("team-qa", "Review room layout", members, tasks)
  const runID = "qa-team-wave", createdAt = Date.now()
  for (const [index, task] of board.tasks.entries()) Object.assign(task, index === 5
    ? { status: "working", owner: "domain", attempt: 1, runID }
    : { status: "done", owner: members[index].id, report: "Verified " + task.id })
  board.messages.push(
    { from: "spec", to: "lead", text: "Checked the requirements. No open questions.", at: createdAt - 170000 },
    { from: "runtime", to: "lead", text: "Catalog and placement tests passed.", at: createdAt - 110000 },
    { from: "render", to: "domain", text: "Preview is ready. Which coordinates should I use?", at: createdAt - 55000 },
    { from: "domain", to: "render", text: "Confirm placement rules before rendering. Keep the layout in room coordinates until the preview is ready. Convert once at the boundary.", at: createdAt })
  const target = { worktree: false }, definition = teamWave(board, target)
  store.createRun({ runID, ownerSessionID, name: definition.name, generation: 1, status: "running", definition,
    fingerprint: graphFingerprint(definition), createdAt, updatedAt: createdAt,
    nodes: definition.nodes.map(node => ({ definition: node, fingerprint: nodeFingerprint(node),
      status: node.id === "domain" ? "running" : "completed", attempt: 1, createdAt, updatedAt: createdAt })),
  }, [], false, undefined, enrollTeam(board, target))
  store.close()
`, project, ownerSessionID], { cwd: project, env })

const seedHistory = (ownerSessionID, count) => JSON.parse(execFileSync("bun", ["-e", `
  import { DagStore } from ${JSON.stringify(join(root, "src/dag/store.ts"))}
  import { graphFingerprint, nodeFingerprint } from ${JSON.stringify(join(root, "src/dag/fingerprint.ts"))}
  import { join } from "node:path"
  const [project, ownerSessionID, size] = process.argv.slice(1)
  const store = new DagStore(join(process.env.IOLAUS_HOME, "iolaus.db"), project)
   const node = { id: "archive", title: "Archive check", agent: "quick", model: "openai/gpt-5.5", fallbackModels: ["openai/gpt-fallback", "google/gemini-fallback"], prompt: "Check the archived run", dependsOn: [] }
  const before = store.countRuns(ownerSessionID)
  try {
    for (let index = 1; index <= Number(size); index++) {
      const suffix = String(index).padStart(3, "0")
      const runID = "qa-history-" + suffix
      const name = "Seeded history " + suffix
      const createdAt = 1700000000000 + index * 2000
      const updatedAt = createdAt + 1000
      const definition = { name, nodes: [node] }
      store.createRun({ runID, ownerSessionID, name, generation: 1, status: "completed", definition,
        fingerprint: graphFingerprint(definition), createdAt, updatedAt,
        nodes: [{ definition: node, fingerprint: nodeFingerprint(node), status: "completed", attempt: 1, createdAt, updatedAt,
          ...(index === 1 ? { recovery: { failedModels: ["anthropic/claude-old", "ds-bryan/deepseek-old"] },
            execution: { nodeID: "archive", attempt: 1, sessionID: "ses_qa_archive", reusedFrom: {
              nodeID: "work", sessionID: "ses_qa_archive", movedDirectory: { from: "/repo-a", to: "/home" },
            } } } : {}),
        }],
      })
    }
    console.log(JSON.stringify({ before, total: store.countRuns(ownerSessionID) }))
  } finally {
    store.close()
  }
`, project, ownerSessionID, String(count)], { cwd: project, env, encoding: "utf8" }))

const session = `iolaus-tui-${process.pid}`
const tmux = (...args) => spawnSync("tmux", ["-S", `.iolaus/${session}.sock`, ...args], { cwd: root, env, encoding: "utf8" })
const start = tmux("new-session", "-d", "-s", session, "-c", project, `${binary} --standalone`)
assert.equal(start.status, 0, start.stderr)
tmux("pipe-pane", "-t", `${session}:0.0`, "-o", `cat >> ${tmuxLog}`)

const target = `${session}:0.0`
const keys = (...args) => tmux("send-keys", "-t", target, ...args)
const capture = (name) => {
  const out = tmux("capture-pane", "-p", "-t", target).stdout ?? ""
  const ansi = tmux("capture-pane", "-p", "-e", "-t", target).stdout ?? ""
  writeFileSync(join(evidence, `${name}.txt`), out)
  writeFileSync(join(evidence, `${name}.ansi`), ansi)
  return out
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const traceHas = (pattern) => existsSync(tracePath) && pattern.test(readFileSync(tracePath, "utf8"))
const traceCount = (pattern) => existsSync(tracePath) ? readFileSync(tracePath, "utf8").split("\n").filter((line) => pattern.test(line)).length : 0
const traceRows = () => readFileSync(tracePath, "utf8").trim().split("\n").map((line) => JSON.parse(line))
const waitFor = async (pattern, timeoutMs, label) => { const until = Date.now() + timeoutMs; while (Date.now() < until) { if (traceHas(pattern)) return; await sleep(300) } throw new Error(`timed out waiting for ${label}`) }
const waitForMore = async (pattern, above, timeoutMs, label) => { const until = Date.now() + timeoutMs; while (Date.now() < until) { if (traceCount(pattern) > above) return; await sleep(300) } throw new Error(`timed out waiting for ${label}`) }
const click = (x, y) => {
  keys("-l", `\x1b[<0;${x + 1};${y + 1}M`)
  keys("-l", `\x1b[<0;${x + 1};${y + 1}m`)
}
const SIDEBAR_HEADER = /\s{4,}▼ Iolaus\b/m
const COMPOSER_STATUS = /◈ Flow +(?:R2 pass +)?plan-review: IOLAUS_TUI_TASK .*◷ .* +[▶⏸?] \d+\/\d+/
const GATE_STATUS = /⏸ +◈ Flow +R2 pass +plan-review: IOLAUS_TUI_TASK +awaiting.*the plan +◷ waiting \d+(?:s|m(?: \d+s)?) +⏸ 4\/6/
const details = (name) => new RegExp(`‹ All flows +✕[^\n]*\n[^\n]*─{20,}[^\n]*\n[^\n]*[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⏸✓✗!?×] [\uE0B6 ]*(?:◈ Flow|↳ Calls)[\uE0B4 ]+(?:R1 reviewing +|R2 pass +)?${name}`)
const DIALOG = details("plan-review")
const LIST = /All \d+ +Flows \d+ +Calls \d+(?: +\d+\/\d+ loaded)? +✕/
const listBody = (screen) => {
  const lines = screen.split("\n")
  const footer = lines.findIndex((line) => /Enter +(?:\/ +o +)?open.*Esc +close/.test(line))
  assert.ok(footer > 0, "list has open and exit hints")
  return lines.slice(lines.findIndex((line) => LIST.test(line)), footer + 1).join("\n")
}
const entryShortcut = (total) => new RegExp(`▱ All flows +${total} +ctrl\\+x +d +›`, "i")
const SHORTCUT = entryShortcut(7)
const SIDEBAR_MOUNTED = /iolaus\.tui\.sidebar\.mounted/
const SIDEBAR_UNMOUNTED = /iolaus\.tui\.sidebar\.unmounted/
const screens = {}
const childTitles = []
function checkFlowTitle(screen, nodeID) {
  const event = traceRows().findLast((row) => row.event === "iolaus.tui.open")
  assert.equal(event?.nodeID, nodeID)
  const suffix = event.runID.slice(-3).toLowerCase()
  assert.match(suffix, /^[0-9a-f]{3}$/)
  const prefix = `↳${[...suffix].map(digit => "⁰¹²³⁴⁵⁶⁷⁸⁹ᵃᵇᶜᵈᵉᶠ"[parseInt(digit, 16)]).join("")} `
  assert.ok(screen.split("\n")[0].includes(`${prefix}plan-review:`), "child tab identifies its Flow before truncation")
  const lines = screen.split("\n").slice(1)
  const start = lines.findIndex(line => line.includes(prefix))
  assert.ok(start >= 0, "child sidebar carries the same marker as the tab")
  const column = lines[start].indexOf(prefix)
  const sidebar = lines.slice(start, start + 3).map(line => line.slice(column).trim()).join(" ")
  assert.ok(sidebar.startsWith(`${prefix}plan-review: IOLAUS_TUI_TASK · ${nodeID}`), `unexpected child sidebar title: ${sidebar}`)
  if (childTitles.length) assert.equal(event.runID, childTitles[0].runID)
  childTitles.push({ runID: event.runID, nodeID, prefix: prefix.trimEnd() })
}
const strip = (text) => text.replace(/\x1b\[[0-9;]*m/g, "")
function assertBreathingRoom(screen, label, headerPattern = /✕/, footerPattern = /Esc +close/) {
  const lines = strip(screen).replace(/\n$/, "").split("\n")
  const headerRow = lines.findIndex((line) => headerPattern.test(line))
  const footerRow = lines.findLastIndex((line) => footerPattern.test(line))
  assert.ok(headerRow >= 4, `${label}: dialog header too close to top edge (row ${headerRow} of ${lines.length})`)
  assert.ok(footerRow >= 0 && lines.length - 1 - footerRow >= 4, `${label}: dialog footer too close to bottom edge (row ${footerRow} of ${lines.length})`)
}
function capturedForeground(ansi, label) {
  let foreground, line = "", cells = []
  for (const part of ansi.split(/(\x1b\[[0-9;]*m|\n)/)) {
    if (part === "\n") {
      const match = /\bIolaus\b/.exec(line)
      if (match) return cells.slice(match.index, match.index + label.length)
      line = ""
      cells = []
    } else if (part.startsWith("\x1b[")) {
      const codes = part.slice(2, -1).split(";").map(Number)
      for (let index = 0; index < codes.length; index++) {
        const code = codes[index]
        if (code === 38 || code === 48 || code === 58) {
          const rgb = codes[index + 1] === 2
          if (code === 38) foreground = rgb ? codes.slice(index + 2, index + 5) : undefined
          index += rgb ? 4 : 2
        } else if (code === 0 || code === 39 || (code >= 30 && code <= 37) || (code >= 90 && code <= 97)) {
          foreground = undefined
        }
      }
    } else {
      line += part
      for (let index = 0; index < part.length; index++) cells.push(foreground)
    }
  }
  return []
}
const waitForScreen = async (name, pattern, timeout = 9000) => {
  const until = Date.now() + timeout
  while (Date.now() < until) {
    const screen = capture(name)
    if (pattern.test(screen)) return screen
    await sleep(300)
  }
  const screen = capture(name)
  assert.match(screen, pattern)
  return screen
}
const isolation = { standalone: true, home, config, data: env.XDG_DATA_HOME, project, databasePaths: [], databasePathsAtEnd: [] }
let failure, version, panePID, projectSlash
let trackedPIDs = [], survivors = []
let colors = [], nodeOrder = [], presence
let questionReply = false
let optionalFormReply
let pagedHistory
let sidebarEntry
const sidebarV2 = []
function assertSidebarAlignment(screen) {
  const lines = screen.split("\n")
  const context = lines.find((line) => /\bContext\b/.test(line))
  const header = lines.find((line) => line.includes("▼ Iolaus"))
  assert.ok(context && header, "host Context and Iolaus headers are visible")
  const column = context.indexOf("Context")
  assert.equal(header.indexOf("▼ Iolaus"), column, "Iolaus is exactly flush with host Context")
  const recent = lines.findIndex((line) => line.includes("RECENT"))
  if (recent >= 0) {
    assert.match(lines[recent].slice(column), /^RECENT ─+\s*$/)
    assert.equal(lines[recent].indexOf("RECENT"), column)
    assert.match(lines[recent + 1].slice(column), /^✓ /, "first Recent card immediately follows its one-line heading")
  }
  return column
}
function assertSidebarGreen(ansi, label) {
  const style = cellStyle(ansi, label)
  const [red, green, blue] = style.fg.split(",").map(Number)
  assert.ok(green > red && green > blue, `${label} retains green chromaticity: ${style.fg}`)
  assert.ok(green - Math.max(red, blue) >= 30 && green >= 90, `${label} is genuinely green rather than near-black: ${style.fg}`)
  const ratio = contrast(style.fg, style.bg)
  assert.ok(ratio >= 4.5, `${label} meets AA: ${ratio}`)
  return { label, ...style, contrast: ratio }
}
tmux("resize-window", "-t", session, "-x", "160", "-y", "45")
try {
  version = execFileSync(binary, ["--version"], { cwd: project, env, encoding: "utf8" }).trim()
  await waitFor(/iolaus\.tui\.loaded/, 20000, "tui load")
  panePID = Number(tmux("display-message", "-p", "-t", target, "#{pane_pid}").stdout.trim())
  assert.ok(Number.isSafeInteger(panePID) && panePID > 0, "missing standalone pane process")
  isolation.databasePaths = sandboxDatabases(panePID)
  assert.ok(isolation.databasePaths.some((path) => path === join(env.XDG_DATA_HOME, "opencode/opencode.db")), "standalone process did not open sandbox DB")
  assert.ok(isolation.databasePaths.every((path) => path.startsWith(`${sandbox}/`)), "standalone process opened a DB outside sandbox")
  await sleep(1500)
  screens.idle = capture("01-idle")
  if (process.env.QA_PROJECT_SLASH === "1") {
    keys("IOLAUS_TUI_HISTORY_WORK", "Enter")
    await waitForScreen("seed", /IOLAUS_TUI_HISTORY_DONE/)
    await sleep(1500) // Let the host finish titling the seed session.
    const baseline = requests.length
    assert.ok(baseline > 0)
    const send = async (args, pattern) => {
      keys(args ? `/project ${args}` : "/project")
      await sleep(400)
      const suggestions = strip(capture(`slash-${args || "bare"}-input`))
      // An argument-taking slash command first completes with a space on Enter.
      if (!args) assert.match(suggestions, /\/project +Iolaus Projects · list, join or switch +┃/)
      if (!args) { keys("Enter"); await sleep(300) }
      keys("Enter")
      await sleep(850)
      const screen = strip(capture(`slash-${args || "bare"}`))
      assert.equal(requests.length, baseline, `unexpected provider request for /project ${args}`)
      assert.match(screen, pattern)
    }
    for (const args of ["", "list", "join"]) {
      await send(args, /No projects in this view/)
      keys("Escape"); await sleep(300)
    }
    const filters = readFileSync(tracePath, "utf8").trim().split("\n").map(line => JSON.parse(line))
      .filter(event => event.event === "iolaus.tui.projects.open").map(event => event.filter)
    assert.deepEqual(filters, ["all", "all", "open"])
    await send("new studio Studio Demo", /new studio completed/)
    await send("leave", /Left project/)
    await send("join studio", /Joined studio/)
    await send("join studio extra", /\/project \[list/)
    await send("status studio", /Studio Demo/)
    keys("Escape"); await sleep(350)
    await send("new billing Billing Demo", /new billing completed/)
    await send("leave", /Left project/)
    await send("join", /Studio Demo +Join/)
    const clickProject = async (title, action, feedback) => {
      const lines = (await waitForScreen(`before-${action}`, new RegExp(`${title} +${action}`))).split("\n")
      const y = lines.findIndex(line => line.includes(title) && line.includes(` ${action} `))
      assert.ok(y >= 0 && !lines[y].includes(`▌ ${title}`), `${title} should be a nonselected row`)
      click(lines[y].indexOf(` ${action} `) + 2, y)
      await waitForScreen(`after-${action}`, feedback)
      assert.equal(requests.length, baseline, `${action} must stay local`)
    }
    await clickProject("Studio Demo", "Join", /Joined Studio Demo/)
    await clickProject("Billing Demo", "Switch", /Switched to Billing Demo/)
    keys("Escape"); await sleep(350)
    await waitForScreen("sidebar-joined", /Joined +Billing Demo/)
    keys("C-p"); await waitForScreen("palette", /Search commands/)
    keys("Projects"); await sleep(400)
    assert.doesNotMatch(strip(capture("palette-projects")), /Iolaus Projects · list, join or switch/)
    keys("Enter"); await waitForScreen("palette-dialog", /Studio Demo/)
    await sleep(1200)
    projectSlash = { filters, baseline, mouse: ["Join", "Switch"], additionalRequests: requests.length - baseline }
    assert.equal(requests.length, baseline)
  } else {
  keys("F8")
  for (let attempt = 0; attempt < 50 && !existsSync(iconResult); attempt++) await sleep(200)
  assert.equal(JSON.parse(readFileSync(iconResult, "utf8")).verdict, "PASS", "real host pixel icon probe")
  // Cycle the primary agents with Shift+Tab (the host footer shows "shift+tab agents") and record each footer, back to Build.
  const footers = []
  for (let i = 0; i < 10; i++) {
    keys("BTab"); await sleep(400)
    const footer = strip(capture(`01-agent-${i}`)).split("\n").find((line) => / · GPT-5\.5/.test(line)) ?? ""
    footers.push(footer.trim())
    if (/\bBuild · GPT-5\.5/.test(footer)) break
  }
  screens.agents = footers.join("\n")
  writeFileSync(join(evidence, "01-agent-footers.txt"), screens.agents + "\n")
  keys("Run a plan-review DAG for IOLAUS_TUI_TASK", "Enter")
  await waitFor(/iolaus\.dag\.node\.started.*"nodeID":"plan"/, 30000, "plan node start")
  await sleep(800)
  screens.running = capture("02-running")
  // Open the dialog while the plan runs: without a nodeID it starts in a spacious graph-only view with top/bottom
  // breathing room. Pressing Enter opens the right split drawer on demand, Escape closes details first, wheel scrolling
  // stops the reveal loop, and a second Escape closes the dialog.
  const wheel = (button, x, y) => keys("-l", `\x1b[<${button};${x + 1};${y + 1}M`)
  keys("C-x"); await sleep(150); keys("d"); await sleep(700)
  screens.runningDialog = capture("02-dialog-while-running")
  assert.match(screens.runningDialog, DIALOG, "the dialog must open while a node runs")
  assert.doesNotMatch(screens.runningDialog, /Node details/, "opening generically without a nodeID must start in graph-only mode")
  assertBreathingRoom(screens.runningDialog, "02-dialog-while-running")
  assert.match(assertH2(screens.runningDialog, "plan-review: IOLAUS_TUI_TASK", { singleRow: true }).header, /◷ \d+s +━+ +▶ 0\/4/)
  assert.match(screens.runningDialog, /┃ ◎ prometheus +┃/, "the selected plan card must show its crisp model glyph and agent")
  assert.match(screens.runningDialog, /Awaiting review #1/)
  keys("Enter"); await sleep(600)
  screens.runningDialogDetails = capture("02-dialog-while-running-details")
  assert.match(screens.runningDialogDetails, /Node details/, "Enter must open the right split detail drawer on demand")
  assert.match(screens.runningDialogDetails, /»/, "wide split drawer must offer a clickable collapse control")
  const runningDetailLines = strip(screens.runningDialogDetails).split("\n")
  const runningTitleRow = runningDetailLines.findIndex((line) => /→ {3}»/.test(line))
  assert.ok(runningTitleRow >= 0, "running session has adjacent open and collapse controls in its title row")
  const runningDetailColumn = runningDetailLines.find((line) => line.includes("╭─ Node details")).indexOf("╭─ Node details")
  assert.match(runningDetailLines[runningTitleRow + 1].slice(runningDetailColumn), /│ +───/, "a running task without tabs or pending actions has its separator immediately after the title row")
  assert.doesNotMatch(screens.runningDialogDetails, /↗ Open session/)
  assert.match(screens.runningDialogDetails, /Running · prometheus · ◎ openai\/gpt-5\.5/)
  assert.doesNotMatch(screens.runningDialogDetails, /· agent ·|· attempt 1/)
  assert.match(screens.runningDialogDetails, /Write the work plan for this task into \.iolaus\/plans\//)
  assert.doesNotMatch(screens.runningDialogDetails, /`\.iolaus\/plans\/`/, "task Markdown must conceal inline code backticks")
  assertBreathingRoom(screens.runningDialogDetails, "02-dialog-while-running-details")
  keys("Escape"); await sleep(400)
  screens.runningDialogClosedDetails = capture("02-dialog-details-closed")
  assert.match(screens.runningDialogClosedDetails, DIALOG, "first Escape must return to graph-only view instead of closing the dialog")
  assert.doesNotMatch(screens.runningDialogClosedDetails, /Node details/, "first Escape must close the detail drawer")
  const cardRow = (screen, id = "plan") => strip(screen).split("\n").findIndex((line) => new RegExp(`[›↑↓] ${id}\\b`).test(line))
  const beforeWheel = cardRow(screens.runningDialogClosedDetails)
  assert.ok(beforeWheel >= 0, "the running card must be visible before scrolling")
  for (let i = 0; i < 3; i++) wheel(65, 60, beforeWheel)
  await sleep(900)
  screens.runningDialogScrolled = capture("02-dialog-scrolled")
  assert.match(readFileSync(tracePath, "utf8"), /iolaus\.tui\.dialog\.reveal\.stop[^\n]*"reason":"scroll"/, "a wheel scroll must end the reveal loop instead of letting it re-pin the graph")
  await sleep(900)
  const settled = capture("02-dialog-scrolled-later")
  assert.equal(cardRow(settled), cardRow(screens.runningDialogScrolled), "the graph must keep the position the wheel asked for")
  keys("Escape"); await sleep(300)
  screens.runningAfterScroll = capture("02-after-scroll")
  assert.doesNotMatch(screens.runningAfterScroll, DIALOG, "second Escape must close the dialog after scrolling")
  await waitFor(/iolaus\.dag\.node\.ready.*"nodeID":"review"/, 15000, "first review admitted to the frontier")
  screens.reviewing = await waitForScreen("02-sidebar-reviewing", /◈ Flow +R1 reviewing/)
  keys("C-x"); await sleep(150); keys("d")
  screens.reviewingGraph = await waitForScreen("02-graph-reviewing", /┏━ [⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] Reviewing #1 ━+┓[^\n]*\n[^\n]*┃ › review\b/)
  assert.match(screens.reviewingGraph, DIALOG)
  assertH2(screens.reviewingGraph, "plan-review: IOLAUS_TUI_TASK", { singleRow: true, review: "R1 reviewing" })
  assert.ok(!traceHas(/iolaus\.dag\.node\.completed.*"nodeID":"review"/), "the judge must still be held on the reviewing screen")
  keys("Escape")
  await waitForScreen("02-after-reviewing-graph", /^(?![\s\S]*‹ All flows)[\s\S]*◈ Flow +R1 reviewing/)
  firstReview.resolve()
  await waitFor(/iolaus\.dag\.loop\.grown.*"nodeID":"review"/, 15000, "the final FAIL starts a fix round despite the quoted PASS")
  await waitFor(/iolaus\.dag\.node\.waiting.*"nodeID":"approve"/, 60000, "approve gate")
  await sleep(1200)
  screens.gate = capture("03-gate-waiting")
  assert.doesNotMatch(screens.gate, DIALOG, "a new gate must not open a popup")
  const headerLines = screens.gate.split("\n")
  const headerRow = headerLines.findIndex((line) => line.includes("▼ Iolaus"))
  click(headerLines[headerRow].indexOf("Iolaus"), headerRow)
  const folded = await waitForScreen("03-sidebar-folded", /▶ Iolaus \(1 waiting · 1\)/)
  assert.doesNotMatch(folded, /▱ All flows|R2 pass|\+2 more/)
  click(headerLines[headerRow].indexOf("Iolaus"), headerRow)
  await waitForScreen("03-sidebar-expanded", /▼ Iolaus[\s\S]*\+2 more[\s\S]*▱ All flows/)
  const expandedLines = capture("03-sidebar-expanded").split("\n")
  const moreRow = expandedLines.findIndex((line) => line.includes("+2 more"))
  click(expandedLines[moreRow].indexOf("+2 more") + 1, moreRow)
  const overflowGraph = await waitForScreen("03-sidebar-overflow-graph", DIALOG)
  assert.match(overflowGraph, /approve/, "overflow opens the full graph with the actionable gate selected")
  assert.doesNotMatch(overflowGraph, /Node details/, "overflow opens graph-only rather than an arbitrary node")
  keys("Escape"); await sleep(300)
  // The host hides the sidebar below its width threshold and unmounts sidebar.content with it. While it is gone the
  // composer carries the live status; the moment the sidebar returns the status line leaves again.
  const unmountedBeforeNarrow = traceCount(SIDEBAR_UNMOUNTED)
  tmux("resize-window", "-t", session, "-x", "100", "-y", "45")
  await waitForMore(SIDEBAR_UNMOUNTED, unmountedBeforeNarrow, 5000, "sidebar unmount on the narrow layout")
  await sleep(600)
  screens.narrowStatus = capture("03-narrow-composer-status")
  assert.doesNotMatch(strip(screens.narrowStatus), SIDEBAR_HEADER, "narrow layout must hide the sidebar")
  assert.match(strip(screens.narrowStatus), GATE_STATUS, "composer status must appear when the host hides the sidebar")
   assertC2(screens.narrowStatus, readFileSync(join(evidence, "03-narrow-composer-status.ansi"), "utf8"), "plan-review: IOLAUS_TUI_TASK")
  // Native gate forms can own the composer on 2.7. Dismiss the form (not
  // the gate) and prove the draft exists before testing dialog restoration.
  if (/Flow gate ·[\s\S]*esc dismiss/i.test(screens.narrowStatus)) {
    keys("Escape")
    await sleep(300)
  }
  keys("-l", "nrw")
  await waitForScreen("03-narrow-draft", /nrw/)
  const statusLines = capture("03-narrow-before-click").split("\n")
  const statusRow = statusLines.findIndex((line) => COMPOSER_STATUS.test(line))
  assert.ok(statusRow >= 0, "composer status row missing")
  click(statusLines[statusRow].indexOf("plan-review") + 1, statusRow)
  await sleep(400)
  screens.narrowStatusClick = capture("03-narrow-status-clicked")
  assert.match(screens.narrowStatusClick, DIALOG, "clicking the composer status must open the flow dialog")
  assert.doesNotMatch(screens.narrowStatusClick, /Node details/, "composer status click must open in graph-only mode")
  assert.match(screens.narrowStatusClick, /┏━ ⏸ Waiting approval ━+┓/, "the dialog opened from the composer status must select the waiting gate")
  assert.match(screens.narrowStatusClick, /human · gate +a +approve +r +reject/, "waiting gate card must advertise both decisions")
  keys("Enter"); await sleep(400)
  screens.narrowStatusDetails = capture("03-narrow-status-details")
  assert.match(screens.narrowStatusDetails, /Approval request/, "Enter must open the gate approval details")
  keys("Escape"); await sleep(250)
  keys("Escape"); await sleep(300)
  screens.narrowAfterClick = capture("03-narrow-after-click")
  assert.doesNotMatch(screens.narrowAfterClick, DIALOG)
  assert.match(screens.narrowAfterClick, /nrw/, "closing the dialog opened from the composer status must keep the draft")
  assert.match(strip(screens.narrowAfterClick), COMPOSER_STATUS, "composer status must survive the dialog round trip while the sidebar stays hidden")
  keys("C-e", "C-u")
  const mountedBeforeWide = traceCount(SIDEBAR_MOUNTED)
  tmux("resize-window", "-t", session, "-x", "160", "-y", "45")
  await waitForMore(SIDEBAR_MOUNTED, mountedBeforeWide, 5000, "sidebar remount on the wide layout")
  await sleep(600)
  screens.wideAgain = capture("03-wide-composer-absent")
  assert.match(strip(screens.wideAgain), SIDEBAR_HEADER, "wide layout must restore the sidebar")
  assert.doesNotMatch(strip(screens.wideAgain), COMPOSER_STATUS, "composer status must disappear as soon as the sidebar returns")
  // Plain letters belong to the composer until the user explicitly opens the dialog.
  keys("-l", "jkoar"); await sleep(300)
  screens.typing = capture("03-composer-typing")
  assert.match(screens.typing, /jkoar/, "DAG shortcuts swallowed text intended for the composer")
  assert.ok(!traceHas(/iolaus\.tui\.(action|open)/), "typing must not execute DAG commands")
  keys("Left", "Left")
  keys("C-x"); await sleep(150); keys("d"); await sleep(400)
  screens.dialogGraph = capture("03-dag-dialog-graph")
  assert.match(screens.dialogGraph, DIALOG, "the keyboard command must open a modal")
  assert.doesNotMatch(screens.dialogGraph, /Node details/, "opening without nodeID must start in graph-only view")
  assertBreathingRoom(screens.dialogGraph, "03-dag-dialog-graph")
  assert.match(screens.dialogGraph, /Awaiting approval: approve · Approve the plan/)
  assertH2(screens.dialogGraph, "plan-review: IOLAUS_TUI_TASK", { singleRow: true, review: "R2 pass", alert: /Awaiting approval: approve · Approve the plan/ })
  assert.match(screens.dialogGraph, /╭─ ✓ Review passed #2 ─+╮/, "the second review must be passed, not Done")
  assert.match(screens.dialogGraph, /┏━ ⏸ Waiting approval ━+┓/, "the selected card must use the heavy border with its status title")
  assert.match(screens.dialogGraph, /│ ↑ review1\b/, "the selected gate must mark the card it depends on")
  assert.match(screens.dialogGraph, /gen 2\b/, "the dialog must show the grown generation")
  assert.match(screens.dialogGraph, /▼/, "dialog must draw arrows between dependency waves")
  // Clicking a node card selects it and opens the wide split detail drawer.
  const approveCardRow = cardRow(screens.dialogGraph, "approve")
  assert.ok(approveCardRow >= 0, "approve card must be visible in the graph")
  const approveCardLine = strip(screens.dialogGraph).split("\n")[approveCardRow]
  click(approveCardLine.indexOf("approve") + 1, approveCardRow)
  await sleep(400)
  screens.dialog = capture("03-dag-dialog")
  assert.match(screens.dialog, DIALOG)
  assert.match(screens.dialog, /Node details/, "clicking a graph card must open the right split detail drawer")
  assert.match(screens.dialog, /»/, "split detail drawer must show a clickable collapse control")
  assert.match(screens.dialog, /Approval request/, "the waiting gate details must show the approval request")
  assert.doesNotMatch(screens.dialog, /After:|Next:/, "wide details must hide redundant linear dependencies")
  assert.match(screens.dialog, /Waiting approval · gate · human/)
  assert.match(screens.dialog, /✓ Approve/, "detail actions must expose Approve")
  assert.doesNotMatch(screens.dialog, /\((?:t|o|a|r|i|p)\)|· · ·/, "details must omit duplicate shortcuts and the old metadata separator")
  assertBreathingRoom(screens.dialog, "03-dag-dialog")
  // On narrow 80x30 screens, open details switch to a full-width page with ‹ Graph and top/bottom breathing room.
  tmux("resize-window", "-t", session, "-x", "80", "-y", "30"); await sleep(500)
  screens.narrowDialog = capture("03-dialog-narrow")
  assert.match(screens.narrowDialog, DIALOG)
  assertH2(screens.narrowDialog, "plan-review: IOLAUS_TUI_TASK", { singleRow: false, review: "R2 pass", alert: /Awaiting approval: approve · Approve the plan/ })
  assert.match(screens.narrowDialog, /‹ Graph/, "narrow 80-col detail view must switch to full-width page mode with ‹ Graph")
  assert.match(screens.narrowDialog, /Approval request/)
  assert.match(screens.narrowDialog, /After: review1 +· +Next: execute/, "narrow details must show linear dependencies without empty endpoints")
  assert.doesNotMatch(screens.narrowDialog, /┏━ ⏸ Waiting approval/, "narrow detail page must replace the graph until closed")
  assertBreathingRoom(screens.narrowDialog, "03-dialog-narrow")
  keys("BSpace"); await sleep(350)
  screens.narrowBackToGraph = capture("03-dialog-narrow-graph")
  assert.match(screens.narrowBackToGraph, DIALOG)
  assert.doesNotMatch(screens.narrowBackToGraph, /Node details/, "Backspace in narrow page mode must return to the graph")
  assert.match(screens.narrowBackToGraph, /┏━ ⏸ Waiting approval/, "graph must reappear after leaving narrow detail page")
  keys("Enter"); await sleep(350)
  tmux("resize-window", "-t", session, "-x", "160", "-y", "45"); await sleep(500)
  // Clicking the icon inside the split drawer closes details back to graph-only view.
  const splitBeforeClose = capture("03-dialog-split-before-close")
  const closeLines = strip(splitBeforeClose).split("\n")
  const closeRow = closeLines.findIndex((line) => line.includes("»"))
  const outerRow = closeLines.findIndex((line) => line.includes("✕"))
  assert.ok(closeRow >= 0 && outerRow >= 0, "separate close and collapse buttons must be visible")
  const controlStyle = (name, icon) => cellStyle(readFileSync(join(evidence, `${name}.ansi`), "utf8"), icon)
  const idleCollapse = controlStyle("03-dialog-split-before-close", "»")
  const idleOuter = controlStyle("03-dialog-split-before-close", "✕")
  keys("-l", `\x1b[<35;${closeLines[outerRow].indexOf("✕") + 1};${outerRow + 1}M`)
  await sleep(300); capture("03-outer-hover")
  const outerHover = controlStyle("03-outer-hover", "✕")
  assert.notEqual(outerHover.bg, idleOuter.bg)
  assert.notEqual(outerHover.fg, idleOuter.fg)
  assert.equal(outerHover.fg, cellStyle(readFileSync(join(evidence, "03-outer-hover.ansi"), "utf8"), "Reject").fg, "outer close uses the error tint")
  keys("-l", `\x1b[<35;${closeLines[closeRow].indexOf("»") + 1};${closeRow + 1}M`)
  await sleep(300); capture("03-collapse-hover")
  assertNeutralHover(idleCollapse, controlStyle("03-collapse-hover", "»"), outerHover)
  assert.deepEqual(controlStyle("03-collapse-hover", "✕"), idleOuter, "outer mouse-out restores idle")
  click(closeLines[closeRow].indexOf("»"), closeRow)
  await sleep(350)
  screens.closedByX = capture("03-dialog-closed-by-x")
  assert.match(screens.closedByX, DIALOG, "clicking » must keep the Flow dialog open")
  assert.doesNotMatch(screens.closedByX, /Node details/, "clicking » must collapse the detail drawer")
  const graphLines = screens.closedByX.split("\n")
  const graphCloseRow = graphLines.findIndex((line) => line.includes("✕"))
  click(graphLines[graphCloseRow].indexOf("✕"), graphCloseRow)
  await sleep(300)
  assert.doesNotMatch(capture("03-outer-click-closed"), /‹ All flows|Node details/, "outer close dismisses the entire dialog")
  keys("C-x"); await sleep(150); keys("d")
  await waitForScreen("03-reopened-after-outer-close", DIALOG)
  // Two-stage Escape: reopen details with Enter, first Esc closes details, second Esc closes dialog and restores draft+cursor.
  keys("Enter"); await sleep(350)
  assert.match(capture("03-dialog-reopened-for-esc"), /Node details/)
  keys("Escape"); await sleep(250)
  const afterFirstEsc = capture("03-dialog-first-esc")
  assert.match(afterFirstEsc, DIALOG, "first Escape must return to graph-only view")
  assert.doesNotMatch(afterFirstEsc, /Node details/, "first Escape must close details")
  keys("Escape"); await sleep(250)
  keys("-l", "X"); await sleep(300)
  screens.escaped = capture("03-escape-to-composer")
  assert.match(screens.escaped, /jkoXar/, "second Escape must close the dialog and restore the draft and original cursor position")
  assert.doesNotMatch(screens.escaped, DIALOG)
  keys("C-e", "C-u")
  // Hiding the sidebar by hand on a wide terminal (session.sidebar.toggle, <leader>b) follows the same rule.
  const unmountedBeforeToggle = traceCount(SIDEBAR_UNMOUNTED)
  keys("C-x"); await sleep(150); keys("b")
  await waitForMore(SIDEBAR_UNMOUNTED, unmountedBeforeToggle, 5000, "sidebar unmount on the manual toggle")
  await sleep(600)
  screens.manualHidden = capture("03-manual-hidden-sidebar")
  assert.doesNotMatch(strip(screens.manualHidden), SIDEBAR_HEADER, "the toggle must hide the sidebar")
  assert.match(strip(screens.manualHidden), GATE_STATUS, "composer status must appear when the user hides the sidebar on a wide terminal")
   assertC2(screens.manualHidden, readFileSync(join(evidence, "03-manual-hidden-sidebar.ansi"), "utf8"), "plan-review: IOLAUS_TUI_TASK")
  keys("-l", "hid"); await sleep(300)
  screens.manualTyping = capture("03-manual-hidden-typing")
  assert.match(screens.manualTyping, /hid/, "the composer must keep accepting input under the status line")
  assert.ok(!traceHas(/iolaus\.tui\.(action|open)/), "typing under the status line must not execute DAG commands")
  keys("C-e", "C-u")
  const mountedBeforeToggle = traceCount(SIDEBAR_MOUNTED)
  keys("C-x"); await sleep(150); keys("b")
  await waitForMore(SIDEBAR_MOUNTED, mountedBeforeToggle, 5000, "sidebar remount on the manual toggle")
  await sleep(600)
  screens.manualShown = capture("03-manual-shown-sidebar")
  assert.match(strip(screens.manualShown), SIDEBAR_HEADER, "the toggle must show the sidebar again")
  assert.doesNotMatch(strip(screens.manualShown), COMPOSER_STATUS, "composer status must disappear when the sidebar is shown again")
  const gateLines = capture("03-before-click").split("\n")
  const reviewRow = gateLines.findIndex((line) => /✗ .*Review.*r1 fail/.test(line))
  assert.ok(reviewRow >= 0)
  click(gateLines[reviewRow].indexOf("Review the plan") + 1, reviewRow)
  screens.clickedReview = await waitForScreen("03-clicked-first-review", /Review failed · round 1 of 3 · judge · momus/)
  assert.match(screens.clickedReview, /Node details/, "clicking a specific sidebar node must open straight to its details")
  assert.match(screens.clickedReview, /┃ › review\b/, "a clicked review must keep its selection even with a waiting gate")
  assert.match(screens.clickedReview, /Result +Task/, "a settled node with both result and task must show the Result/Task tab bar")
  keys("t"); await sleep(350)
  screens.clickedReviewTask = capture("03-clicked-first-review-task")
  assert.match(screens.clickedReviewTask, /Result +Task/, "t must retain the clean tab bar")
  assert.match(screens.clickedReviewTask, /Review intent: plan/, "Task tab must render the reviewer task prompt")
  keys("t"); await sleep(350)
  assert.match(capture("03-clicked-first-review-result"), /Result +Task/, "t must retain the clean tab bar")
  keys("Escape"); await sleep(200)
  keys("Escape"); await sleep(200)
  const gateRow = gateLines.findIndex((line) => /⏸ ◇ Approve the plan/.test(line))
  assert.ok(gateRow >= 0)
  click(gateLines[gateRow].indexOf("Approve the plan") + 1, gateRow)
  await sleep(350)
  screens.clicked = capture("03-clicked-node")
  assert.match(screens.clicked, DIALOG, "clicking a node must open the modal")
  assert.match(screens.clicked, /Node details/, "clicking a sidebar node must open straight to details")
  assert.match(screens.clicked, /Approval request/, "clicking a gate must select that exact node")
  assert.ok(!traceHas(/iolaus\.tui\.(action|open)/))
  keys("k"); await sleep(250)
  screens.previousNode = capture("03-previous-node")
  assert.match(screens.previousNode, /Review passed · round 2 of 3 · judge · momus/, "j/k must navigate the popup's dependency-ordered nodes")
  const reviewCardRow = cardRow(screens.previousNode, "review1")
  assert.ok(reviewCardRow >= 0)
  const reviewCardCol = strip(screens.previousNode).split("\n")[reviewCardRow].indexOf("review1")
  for (let step = 0; step < 3; step++) wheel(65, reviewCardCol, reviewCardRow)
  screens.reviewDownstream = await waitForScreen("03-review-downstream", /│ ↓ approve\b/)
  assert.match(screens.reviewDownstream, /┃ › review1\b/, "scrolling the graph must keep the review selected")
  // Owner → child → owner while the run is paused and the sidebar is visible. Presence is keyed by session: the child
  // shows neither the owner's card nor a composer status, and back on the owner the card returns with the composer
  // empty. Closing the tab is also the host path that mounts sidebar.content more than once, so hiding the sidebar
  // afterwards proves the counted presence still reaches zero and the composer status returns.
  keys("k"); await sleep(250)
  screens.reviseNode = capture("03-revise-node")
  assert.match(screens.reviseNode, /Done · prometheus/, "the revise node must be selectable for opening its child session")
  const reviseLines = strip(screens.reviseNode).split("\n")
  const openRow = reviseLines.findIndex((line) => /→ {3}»/.test(line))
  assert.ok(openRow >= 0 && reviseLines[openRow].includes("plan1"), "open and collapse share the selected node title row")
  assert.doesNotMatch(screens.reviseNode, /↗ Open session/, "the old Row 2 session action is removed")
  assert.match(screens.reviseNode, /Enter +\/ +o +session/, "details must advertise Enter and o for session navigation")
  const idleOpen = controlStyle("03-revise-node", "→")
  const openColumn = reviseLines[openRow].indexOf("→")
  keys("-l", `\x1b[<35;${openColumn + 1};${openRow + 1}M`)
  await sleep(300); capture("03-open-hover")
  assertNeutralHover(idleOpen, controlStyle("03-open-hover", "→"), outerHover)
  const opensBeforeClick = traceCount(/iolaus\.tui\.open/)
  click(openColumn, openRow)
  await waitForMore(/iolaus\.tui\.open/, opensBeforeClick, 5000, "open icon click navigates into revise child")
  assert.equal(traceRows().findLast((event) => event.event === "iolaus.tui.open")?.nodeID, "plan1")
  await sleep(1200)
  screens.clickedChild = capture("03-clicked-open-child")
  assert.doesNotMatch(screens.clickedChild, DIALOG)
  checkFlowTitle(screens.clickedChild, "plan1")
  const mountsBeforeClickReturn = traceCount(SIDEBAR_MOUNTED)
  keys("C-x"); await sleep(150); keys("w")
  await waitForMore(SIDEBAR_MOUNTED, mountsBeforeClickReturn, 5000, "owner returns after open icon click")
  await sleep(600)
  keys("-l", "\x1b[<35;1;1M")
  keys("C-x"); await sleep(150); keys("d"); await sleep(400)
  keys("k"); keys("k"); keys("Enter"); await sleep(350)
  assert.match(capture("03-revise-after-click-return"), /Done · prometheus/)
  keys("k")
  screens.failedReview = await waitForScreen("03-first-review-failed", /┏━ ✗ Review failed #1 ━+┓/)
  assert.match(screens.failedReview, /┏━ ✗ Review failed #1 ━+┓/, "failed review card must not show Done")
  assert.match(screens.failedReview, /Review failed · round 1 of 3 · judge · momus/)
  assert.match(screens.failedReview, /Step 2 has no verification; do not use "VERDICT: PASS"\./)
  assert.match(screens.failedReview, /VERDICT: FAIL/)
  keys("j"); await sleep(250)
  const opensBeforeChild = traceCount(/iolaus\.tui\.open/), mountedBeforeChild = traceCount(SIDEBAR_MOUNTED)
  keys("Space"); await sleep(200)
  assert.equal(traceCount(/iolaus\.tui\.open/), opensBeforeChild, "Space in details must not open a session")
  assert.match(capture("03-before-enter-child"), /Node details/)
  keys("Enter")
  await waitForMore(/iolaus\.tui\.open/, opensBeforeChild, 5000, "Enter in details opens the revise child session")
  assert.equal(traceRows().findLast((event) => event.event === "iolaus.tui.open")?.nodeID, "plan1")
  await waitForMore(SIDEBAR_MOUNTED, mountedBeforeChild, 5000, "sidebar mount for the child session")
  await sleep(1200)
  screens.childDuringRun = capture("03-child-during-run")
  checkFlowTitle(screens.childDuringRun, "plan1")
  assert.doesNotMatch(screens.childDuringRun, DIALOG, "opening the child must close the popup")
  assert.match(strip(screens.childDuringRun), /No active flows/, "the child session must not inherit the owner's active run")
  assert.doesNotMatch(strip(screens.childDuringRun), COMPOSER_STATUS, "the child session must not show the owner's composer status")
  const mountedBeforeReturn = traceCount(SIDEBAR_MOUNTED)
  keys("C-x"); await sleep(150); keys("w")
  await waitForMore(SIDEBAR_MOUNTED, mountedBeforeReturn, 5000, "sidebar remount for the owner session")
  await sleep(1200)
  screens.ownerDuringRun = capture("03-owner-during-run")
  assert.match(strip(screens.ownerDuringRun), /◈ Flow +R2 pass +⏸ 4\/6/, "returning to the owner restores the paused progress capsule")
  assert.match(strip(screens.ownerDuringRun), /⏸ ◇ Approve the plan +a +r +│/, "returning to the owner restores the waiting gate and both keycaps")
  assert.doesNotMatch(strip(screens.ownerDuringRun), COMPOSER_STATUS, "the composer status must stay absent while the owner's sidebar is visible")
  const unmountedBeforeOwnerHide = traceCount(SIDEBAR_UNMOUNTED)
  keys("C-x"); await sleep(150); keys("b")
  await waitForMore(SIDEBAR_UNMOUNTED, unmountedBeforeOwnerHide, 5000, "sidebar unmount after the tab round trip")
  await sleep(600)
  screens.ownerHiddenAfterChild = capture("03-owner-hidden-after-child")
  assert.doesNotMatch(strip(screens.ownerHiddenAfterChild), SIDEBAR_HEADER, "the toggle must hide the sidebar after the tab round trip")
  assert.match(strip(screens.ownerHiddenAfterChild), GATE_STATUS, "composer status must return after the tab round trip once the sidebar is hidden")
  const lifecycle = readFileSync(tracePath, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter((event) => /^iolaus\.tui\.(sidebar\.(mounted|unmounted)|open)$/.test(event.event))
  const ownerID = lifecycle.find((event) => event.event === "iolaus.tui.sidebar.mounted")?.sessionID
  const childID = lifecycle.findLast((event) => event.event === "iolaus.tui.open")?.sessionID
  assert.ok(ownerID && childID && ownerID !== childID, "owner and child session ids must be distinct")
  const live = new Map()
  for (const event of lifecycle) if (event.event !== "iolaus.tui.open") live.set(event.sessionID, (live.get(event.sessionID) ?? 0) + (event.event.endsWith(".mounted") ? 1 : -1))
  presence = { owner: { mounted: lifecycle.filter((e) => e.event.endsWith(".mounted") && e.sessionID === ownerID).length, live: live.get(ownerID) ?? 0 }, child: { mounted: lifecycle.filter((e) => e.event.endsWith(".mounted") && e.sessionID === childID).length, live: live.get(childID) ?? 0 }, sessions: live.size }
  assert.ok(presence.child.mounted >= 1, "the child session must mount its own sidebar presence")
  assert.ok([...live.values()].every((count) => count === 0), `every mounted sidebar must be released once hidden: ${JSON.stringify([...live])}`)
  const mountedBeforeOwnerShow = traceCount(SIDEBAR_MOUNTED)
  keys("C-x"); await sleep(150); keys("b")
  await waitForMore(SIDEBAR_MOUNTED, mountedBeforeOwnerShow, 5000, "sidebar remount after the tab round trip")
  await sleep(600)
  screens.ownerShownAfterChild = capture("03-owner-shown-after-child")
  assert.match(strip(screens.ownerShownAfterChild), SIDEBAR_HEADER, "the toggle must show the sidebar again after the tab round trip")
  assert.doesNotMatch(strip(screens.ownerShownAfterChild), COMPOSER_STATUS, "composer status must leave again once the sidebar is back after the tab round trip")
  keys("C-x"); await sleep(150); keys("d"); await sleep(400)
  screens.reopened = capture("03-reopened-dialog")
  assert.match(screens.reopened, /┏━ ⏸ Waiting approval ━+┓/, "reopening the dialog must select the waiting gate again")
  keys("k"); await sleep(200)
  keys("j"); await sleep(200); keys("a")
  await waitFor(/iolaus\.tui\.action.*"action":"approve"/, 10000, "approve via keybind")
  await waitFor(/iolaus\.dag\.run\.completed/, 30000, "run completion")
  await sleep(1200)
  // The successor of the gate is an agent node below the viewport; selecting it must scroll its card into view.
  keys("j"); await sleep(300)
  keys("Enter"); await sleep(350)
  screens.completed = capture("04-completed")
  assert.match(screens.completed, DIALOG, "the popup must update live without closing")
  assert.match(screens.completed, /IOLAUS_TUI_EXECUTED/, "completed execute details must show its result")
  // o opens the selected agent node and dismisses the modal.
  keys("o"); await sleep(400)
  await sleep(1200)
  screens.opened = capture("05-opened-child")
  assert.doesNotMatch(screens.opened, DIALOG, "opening an agent must close the popup")
  checkFlowTitle(screens.opened, "execute")
  keys("F6"); await sleep(1200)
  screens.switched = capture("05-theme-switched")
  // A child has no directly owned DAG. Returning to the owner must restore its view without a new DAG event.
  keys("M-Up"); await sleep(1200)
  screens.returned = capture("06-returned-owner")
  const recentMode = mode === "light" ? "dark" : "light"
  const recentAnsi = readFileSync(join(evidence, "06-returned-owner.ansi"), "utf8")
  const recentColumn = assertSidebarAlignment(screens.returned)
  const recentPanel = cellStyle(recentAnsi, "Iolaus").bg
  assert.equal(cellStyle(recentAnsi, "✓ plan-re").bg, recentPanel, "Recent idle matches the sidebar panel exactly")
  const recentGreen = ["✓ plan-re", "R2 pass"].map((label) => assertSidebarGreen(recentAnsi, label))
  const completedRow = screens.returned.split("\n").findIndex((line) => line.includes("✓ plan-re"))
  keys("-l", `\x1b[<35;${recentColumn + 3};${completedRow + 1}M`)
  await sleep(250); capture("06-recent-hover")
  const recentHoverAnsi = readFileSync(join(evidence, "06-recent-hover.ansi"), "utf8")
  const recentHoverBg = cellStyle(recentHoverAnsi, "✓ plan-re").bg
  assert.ok(contrast(recentHoverBg, recentPanel) >= 1.05)
  const hoverGreen = ["✓ plan-re", "R2 pass"].map((label) => assertSidebarGreen(recentHoverAnsi, label))
  sidebarV2.push({ mode: recentMode, state: "recent", column: recentColumn, panel: recentPanel, idle: recentPanel, hover: recentHoverBg, hoverContrast: contrast(recentHoverBg, recentPanel), green: recentGreen, hoverGreen })
  keys("-l", "\x1b[<35;1;1M")
  await sleep(2100)
  screens.returnedLater = capture("06-returned-owner-later")
  keys("-l", "jkoar"); await sleep(300)
  screens.afterClose = capture("06-typing-after-dialog")
  assert.match(screens.afterClose, /jkoar/, "closed dialog bindings must be disposed")
  tmux("resize-window", "-t", session, "-x", "100", "-y", "45"); await sleep(600)
  screens.narrowFinished = capture("06-narrow-finished-run")
  assert.doesNotMatch(strip(screens.narrowFinished), SIDEBAR_HEADER, "narrow layout must hide the sidebar")
  assert.doesNotMatch(strip(screens.narrowFinished), COMPOSER_STATUS, "a finished run must not show the composer status even while the sidebar is hidden")
  keys("C-x"); await sleep(150); keys("d"); await sleep(400)
  screens.hiddenSidebar = await waitForScreen("06-list-with-hidden-sidebar", LIST)
  assertFilterPills(readFileSync(join(evidence, "06-list-with-hidden-sidebar.ansi"), "utf8"), "All")
   assert.match(screens.hiddenSidebar, /◈ Flow +R2 pass +plan-review: IOLAUS_TUI_TASK/)
   assert.doesNotMatch(listBody(screens.hiddenSidebar), /Review passed|gpt-5\.5/)
  keys("Enter"); await waitForScreen("06-details-from-narrow-list", DIALOG)
  keys("Escape"); await sleep(200)
  tmux("resize-window", "-t", session, "-x", "160", "-y", "45"); await sleep(300)
  // Inspect the unfiltered host palette: search results alone cannot prove grouping.
  keys("C-p")
  const palette = await waitForScreen("06-unfiltered", /Search commands/)
  const header = palette.split("\n").find(line => line.includes("Search commands"))
  const left = header.indexOf("Search commands"), right = header.lastIndexOf("esc") + 3
  const group = ["Iolaus", "Flow details ctrl+x d", "All flows", "Team dashboard", "Projects", "Worktrees ctrl+x h"]
  let visible = []
  for (let i = 0; i < 45; i++) {
    screens.commands = capture("06-command-palette")
    // Exclude the underlying sidebar, which may contain identical panel names.
    const rows = screens.commands.split("\n").map(line => line.slice(left, right).trim().replace(/ +/g, " "))
    const start = rows.indexOf("Iolaus")
    if (start !== -1) visible = rows.slice(start, start + group.length)
    if (visible.at(-1) === group.at(-1)) break
    keys("Down", "Down", "Down"); await sleep(100)
  }
  assert.deepEqual(visible, group)
  keys("Escape"); await sleep(300)
  assert.match(capture("06-palette-cancel"), /jkoar/)
  const openPanel = async item => {
    keys("C-p"); await sleep(200); keys("-l", item)
    await waitForScreen(`06-search-${item.replaceAll(" ", "-")}`, new RegExp(`${item} +Iolaus`))
    keys("Enter")
  }
  await openPanel("Flow details")
  screens.palette = await waitForScreen("06-list-from-palette", LIST)
  const listLines = screens.palette.split("\n")
  const listCloseRow = listLines.findIndex((line) => line.includes("✕"))
  const listIdle = cellStyle(readFileSync(join(evidence, "06-list-from-palette.ansi"), "utf8"), "✕")
  keys("-l", `\x1b[<35;${listLines[listCloseRow].indexOf("✕") + 1};${listCloseRow + 1}M`)
  await sleep(300); capture("06-list-close-hover")
  const listHover = cellStyle(readFileSync(join(evidence, "06-list-close-hover.ansi"), "utf8"), "✕")
  assert.notEqual(listHover.bg, listIdle.bg)
  assert.notEqual(listHover.fg, listIdle.fg)
  click(listLines[listCloseRow].indexOf("✕"), listCloseRow)
  await sleep(300)
  assert.doesNotMatch(capture("06-list-close-click"), LIST, "list close dismisses the dialog")
  keys("C-x"); await sleep(150); keys("d")
  await waitForScreen("06-list-reopened", LIST)
  keys("Enter"); await waitForScreen("06-details-from-palette", DIALOG)
  keys("Escape"); await sleep(200)
  screens.afterPalette = capture("06-draft-after-palette")
  assert.match(screens.afterPalette, /jkoar/, "palette entry must also preserve the input draft")
  await openPanel("Team dashboard")
  await waitForScreen("06-team-dashboard", /No team in this session/)
  keys("Escape"); await sleep(200)
  assert.match(capture("06-team-closed"), /jkoar/, "team dashboard must restore the draft")
  keys("C-e", "C-u")
  isolation.databasePathsAtEnd = sandboxDatabases(panePID)
  assert.ok(isolation.databasePathsAtEnd.some((path) => path === join(env.XDG_DATA_HOME, "opencode/opencode.db")), "standalone process lost its sandbox DB")
  assert.ok(isolation.databasePathsAtEnd.every((path) => path.startsWith(`${sandbox}/`)), "standalone process opened a DB outside sandbox at the end of the run")
const trace = existsSync(tracePath) ? readFileSync(tracePath, "utf8") : ""
assert.match(trace, /iolaus\.tui\.loaded/)
assert.match(screens.agents, /\bSisyphus · GPT-5\.5/, `agent cycle did not show "Sisyphus": ${screens.agents}`)
// Hephaestus is a subagent and is not in the primary cycle; Prometheus and Atlas are.
assert.match(screens.agents, /\bPrometheus · GPT-5\.5/, `agent cycle did not show "Prometheus": ${screens.agents}`)
assert.match(screens.agents, /\bAtlas · GPT-5\.5/, `agent cycle did not show "Atlas": ${screens.agents}`)
assert.ok(!/iolaus-(sisyphus|hephaestus|prometheus|atlas)/.test(screens.agents), `primary agents still show the iolaus- prefix: ${screens.agents}`)
assert.match(strip(screens.running), SIDEBAR_HEADER, "sidebar header missing")
assert.doesNotMatch(strip(screens.running), /Flow · \d+ run/, "redundant sidebar footer must not be rendered")
assert.match(strip(screens.running), /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] ◎ Write the plan/, "running plan node carries a spinner, model icon and title")
assert.match(strip(screens.running), /╭─+╮/, "running card uses a calm rounded border")
assert.doesNotMatch(strip(screens.running), /╌|╎/, "dashed active frames are gone")
assert.match(strip(screens.running), /plan-review:.*\d+s +│.*\n.*◈ Flow +▶ \d+\/4/, "progress and kind sit beneath the title and clock")
const runningAnsi = readFileSync(join(evidence, "02-running.ansi"), "utf8")
const gateAnsi = readFileSync(join(evidence, "03-gate-waiting.ansi"), "utf8")
const calmBorder = cellStyle(runningAnsi, "╭─").fg
assert.notEqual(calmBorder, cellStyle(runningAnsi, "▶ 0/4").fg, "ordinary running border stays neutral instead of taking the amber status tone")
assert.notEqual(calmBorder, cellStyle(gateAnsi, "╭─").fg, "approval gives the card an attention border")
const headerSurface = cellStyle(runningAnsi, "plan-review: IOLAUS_TUI_TASK")
const bodySurface = cellStyle(runningAnsi, "Write the plan")
assert.equal(headerSurface.bg, bodySurface.bg, "active header uses the same panel backdrop as its node body")
assert.equal(headerSurface.bg, cellStyle(runningAnsi, "Iolaus").bg)
sidebarV2.push({ mode, state: "running", column: assertSidebarAlignment(screens.running), panel: headerSurface.bg, header: headerSurface.bg })
sidebarV2.push({ mode, state: "waiting", column: assertSidebarAlignment(screens.gate), green: assertSidebarGreen(gateAnsi, "R2 pass") })
assert.ok(contrast(headerSurface.fg, headerSurface.bg) >= 4.5)
assert.doesNotMatch(strip(screens.running), COMPOSER_STATUS, "redundant composer status must not be rendered")
assert.doesNotMatch(strip(screens.gate), COMPOSER_STATUS, "waiting gates must not restore the redundant composer status")
assert.match(strip(screens.running), /Write the plan/, "node summary line missing")
// While the plan runs the graph has its initial four nodes; the FAIL grows it to six before the gate.
assert.match(strip(screens.running), /▶ \d+\/4/, "progress capsule missing")
assert.match(strip(screens.gate), /⏸ ◇ Approve the plan +a +r +│/, "waiting gate carries its gate icon and action hint without duplicate ◇")
assert.match(strip(screens.gate), /✗ ◎ Review.*· r1 fail ⚖/, "first judge node retains its title, model, mark and failed round")
assert.match(strip(screens.dialog).replace(/\s+/g, " "), /Plan for "IOLAUS_TUI_TASK" passed review/, "full gate prompt not rendered in the popup")
assert.match(strip(screens.gate), /\+2 more/, "six-node flow caps the sidebar at four visible nodes")
assert.match(strip(screens.dialogGraph), /Review round 1|review1/, "grown round remains accessible in the graph")
assert.match(strip(screens.gate), /plan-review:.*\d+(?:s|m(?: \d+s)?) +│.*\n.*◈ Flow +R2 pass +⏸ 4\/6/, "waiting card keeps its compact clock and progress")
assert.doesNotMatch(strip(screens.gate), /\d+ awaiting approval/, "the sidebar must not repeat the waiting gate on a line of its own")
assert.doesNotMatch(strip(screens.gate), /gen 1\b/, "the first generation must not be shown")
assert.match(strip(screens.gate), /R2 pass/, "sidebar must summarize the latest review")
assert.match(strip(screens.gate), /✓ execute\b/, "the transcript must show Code Mode execution")
assert.match(strip(screens.gate), /flow\.template \[template=plan-review/, "the transcript must show the actual authoring method")
assert.match(strip(screens.gate), /✓ flow_inspect\b/, "the transcript must show native inspection")
assert.doesNotMatch(strip(screens.gate), /iolaus_flow(?![_a-z])/, "the removed tool must not appear in the transcript")
assert.doesNotMatch(strip(screens.gate), /iolaus_dag(?![_a-z])/, "the retired tool name must not appear in the transcript")
assert.match(strip(screens.dialog).replace(/\s+/g, " "), /Esc close details/, "detail drawer must explain how to close details")
assert.match(strip(screens.dialogGraph).replace(/\s+/g, " "), /Esc close/, "graph view must explain how to return to typing")
assert.match(strip(screens.dialog), /‹ All flows +✕/, "the dialog header must carry the outer close icon")
assert.match(strip(screens.dialogGraph), /╭─ ✓ Done ─+╮/, "dialog cards must carry their status in the border title")
assert.match(strip(screens.dialogGraph), /┏━ ⏸ Waiting approval ━+┓/, "the selected card must use the heavy border with its status title")
assert.match(strip(screens.dialogGraph), /│ ↑ review1\b/, "the selected gate must mark the card it depends on")
assert.match(strip(screens.previousNode), /┃ › review1\b/, "j/k must move the selection to the previous card")
assert.match(strip(screens.previousNode), /│ ↑ plan1\b/, "the selection must mark its upstream card")
assert.match(strip(screens.reviewDownstream), /│ ↓ approve\b/, "the selection must mark its downstream card")
// The failed first review grew the graph once, so the dialog names generation 2.
assert.match(strip(screens.dialogGraph), /gen 2\b/, "the dialog must show the grown generation")
assert.match(strip(screens.dialogGraph), /▼/, "dialog must draw arrows between dependency waves")
assert.match(strip(screens.dialogGraph), /Waiting approval/, "cards must carry a readable status label")
assert.match(strip(screens.narrowDialog), /Next: execute/, "narrow node details must name the nodes the selection unblocks")
assert.match(strip(screens.dialog), /Node details/, "dialog must show the node details panel")
assert.match(trace, /iolaus\.tui\.action.*"action":"approve".*"nodeID":"approve"/, "approve keybind did not reach the RPC")
assert.match(strip(screens.completed), /✓ execute/, "execute node not shown completed")
assert.match(strip(screens.completed), /┃ › execute/, "selecting the next node must scroll its highlighted card into view")
assert.match(trace, /iolaus\.tui\.open.*"sessionID":"ses_/, "open keybind did not target a child session")
assert.match(strip(screens.opened), /No active flows/, "child session must not inherit another session's ownership")
assert.match(strip(screens.returned), /✓ plan-re/, "switching back reloads the owner flow without an event")
const finishedClock = (screen) => strip(screen).split("\n").find((line) => /✓ plan-re/.test(line))?.match(/\d+(?:h|m|s)(?: \d+[ms])?\s*$/)?.[0].trim()
assert.ok(finishedClock(screens.returned), "completed run must show a fixed duration")
assert.equal(finishedClock(screens.returnedLater), finishedClock(screens.returned), "completed run clock kept ticking")
assert.doesNotMatch(strip(screens.returned), /╌/, "completed run must not keep the running frame")
assert.doesNotMatch(strip(screens.returned), COMPOSER_STATUS, "composer status must disappear once the run finishes")
assert.match(strip(screens.returned), /RECENT ─/, "completed run moves to panel-backed Recent cards")
assert.match(strip(screens.returned), /◈ Flow +R2 pass +◎ +6\/6/, "finished sidebar preview groups review with kind and ends with progress")
assert.doesNotMatch(strip(screens.returned), /done in|Flow ·/, "recent cards omit redundant labels")
colors = []
for (const [screen, expectedMode] of [["02-running", mode], ["05-opened-child", mode], ["05-theme-switched", mode === "light" ? "dark" : "light"]]) {
  const label = "Iolaus"
  const cells = capturedForeground(readFileSync(join(evidence, `${screen}.ansi`), "utf8"), label)
  assert.equal(cells.length, label.length, `missing ${label} in ${screen}`)
  const [color] = cells
  assert.ok(color, `${label} has no explicit RGB foreground (the original flat-theme bug)`)
  for (const cell of cells) assert.deepEqual(cell, color, `${label} foreground differs across captured cells in ${screen}`)
  const luminance = color.reduce((sum, channel, i) => {
    const value = channel / 255
    return sum + (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4) * [0.2126, 0.7152, 0.0722][i]
  }, 0)
  assert.ok(expectedMode === "light" ? luminance < 0.5 : luminance > 0.1, `${label} unreadable in ${expectedMode}: ${color}`)
  colors.push({ label, mode: expectedMode, rgb: color, luminance })
}
assert.notDeepEqual(colors[1].rgb, colors[2].rgb, "live theme switch must update the mounted sidebar")
for (const name of ["02-running", "05-theme-switched"]) {
  const style = cellStyle(readFileSync(join(evidence, `${name}.ansi`), "utf8"), "Iolaus")
  assert.ok(contrast(style.fg, style.bg) >= 4.5, "mounted header meets AA before and after a live theme switch")
}
nodeOrder = [...trace.matchAll(/iolaus\.dag\.node\.(?:completed|approved)[^\n]*"nodeID":"([a-z0-9]+)"/g)].map((m) => m[1])
assert.deepEqual(nodeOrder, ["plan", "review", "plan1", "review1", "approve", "execute"], `unexpected node order ${nodeOrder}`)
assert.ok(!/iolaus\.agent\.rendered[^\n]*"agent":"momus"/.test(trace), "judge review opened a momus child session")
assert.equal([...trace.matchAll(/"event":"iolaus\.dag\.run\.started"/g)].length, 1, "popup Enter must not submit the background draft")
keys("-l", "IOLAUS_TUI_QUESTION_OWNER"); keys("Enter")
await waitFor(/iolaus\.dag\.node\.waiting_input.*"nodeID":"ask"/, 15000, "child question")
await sleep(700)
assert.doesNotMatch(capture("07-question-no-popup"), details("TUI question"))
keys("C-x"); await sleep(150); keys("d"); await sleep(450)
screens.questionGraph = capture("07-question-graph")
assert.match(screens.questionGraph, details("TUI question"))
assert.match(screens.questionGraph, /Waiting reply/)
assert.match(screens.questionGraph, /i +reply/, "question card must surface the reply shortcut")
assert.doesNotMatch(screens.questionGraph, /Node details/)
const backLines = screens.questionGraph.split("\n")
const backRow = backLines.findIndex((line) => line.includes("‹ All flows"))
const backColumn = backLines[backRow].indexOf("All flows")
const backIdle = cellStyle(readFileSync(join(evidence, "07-question-graph.ansi"), "utf8"), "All flows")
keys("-l", `\x1b[<35;${backColumn + 1};${backRow + 1}M`)
await sleep(250); capture("07-back-hover")
const backHover = cellStyle(readFileSync(join(evidence, "07-back-hover.ansi"), "utf8"), "All flows")
assert.notEqual(backHover.bg, backIdle.bg, "ED2 capsule has hover feedback")
click(backColumn, backRow)
const grouped = await waitForScreen("07-grouped-list", /ACTIVE · 1[\s\S]*RECENT · 1/)
assert.match(grouped, /All 2 +Flows 2 +Calls 0/)
assert.match(grouped, /› [^\n]*◈ Flow +TUI question/)
assert.doesNotMatch(listBody(grouped), /gpt-5\.5|Review passed/)
keys("j")
await waitForScreen("07-grouped-recent-selected", /› ✓ +◈ Flow +R2 pass +plan-review:/)
keys("k")
await waitForScreen("07-grouped-active-selected", /› [^\n]*◈ Flow +TUI question/)
keys("Enter")
await waitForScreen("07-grouped-return-graph", details("TUI question"))
keys("Enter"); await sleep(450)
screens.question = capture("07-question-dialog")
assert.match(screens.question, details("TUI question"))
assert.match(screens.question, /Waiting reply/)
assert.match(screens.question, /Agent question/)
assert.match(screens.question, /Which color should live-tui use\?/, "agent question body must render Markdown")
assert.doesNotMatch(screens.question, /\*\*color\*\*|`live-tui`/, "agent question Markdown markers must be concealed")
keys("i"); await sleep(400)
assert.match(capture("07-reply-prompt"), /Reply to ask/)
keys("-l", "IOLAUS_TUI_REPLY_GREEN"); keys("Enter")
await waitFor(/iolaus\.tui\.action.*"action":"reply".*"nodeID":"ask"/, 10000, "reply via dialog RPC")
await waitFor(/iolaus\.dag\.node\.completed.*"nodeID":"ask"/, 15000, "same question child completion")
await sleep(600)
screens.questionCompleted = capture("07-reply-completed")
assert.match(screens.questionCompleted, details("TUI question"))
assert.match(screens.questionCompleted, /IOLAUS_TUI_QUESTION_ANSWERED/)
questionReply = true
keys("Escape"); await sleep(250)
keys("Escape"); await sleep(300)
keys("F7")
await waitForScreen("08-optional-number", /Optional amount/)
keys("-l", "abc"); keys("Enter")
await waitForScreen("08-invalid-number", /Enter a finite number/)
keys("End", "BSpace", "BSpace", "BSpace", "Enter")
await waitForScreen("08-optional-integer", /Optional count/)
keys("-l", "   "); keys("Enter")
await waitForScreen("08-required-name", /Required name/)
keys("-l", "qa-name"); keys("Enter")
await waitForScreen("08-submit-form", /1 field\(s\) ready/)
keys("Enter")
for (let attempt = 0; attempt < 30 && !existsSync(formResult); attempt++) await sleep(300)
optionalFormReply = JSON.parse(readFileSync(formResult, "utf8"))
assert.deepEqual(optionalFormReply, { action: "submit", answer: { name: "qa-name" } })
await sleep(300)
for (const [index, name] of historyRuns.entries()) {
  const completions = traceCount(/iolaus\.dag\.run\.completed/)
  keys("-l", `IOLAUS_TUI_HISTORY_${index + 1}`); keys("Enter")
  await waitForMore(/iolaus\.dag\.run\.completed/, completions, 15000, `${name} completion`)
  await sleep(600)
}
keys("-l", "IOLAUS_TUI_CALL_OWNER"); keys("Enter")
await waitFor(/iolaus\.subagent\.observed.*"agent":"quick"/, 15000, "native Calls batch recorded")
const observed = traceRows().findLast((event) => event.event === "iolaus.subagent.observed")
assert.ok(observed?.runID)
await waitFor(new RegExp(`iolaus\\.dag\\.run\\.completed[^\n]*"runID":"${observed.runID}"`), 15000, "native Calls batch completed")
const sidebarHistory = await waitForScreen("09-sidebar-history", SHORTCUT)
const sidebarLines = sidebarHistory.split("\n")
assert.equal(sidebarLines.filter((line) => /ctrl\+x +d/i.test(line)).length, 1, "sidebar must render the shortcut once")
assert.doesNotMatch(sidebarHistory, /Click for details|\+\d+ older \(details:/, "neither former sidebar hint should appear even when history overflows")
assert.equal(sidebarLines.filter((line) => /(?:◈ Flow|↳ Calls) .*\d+\/\d+ *$/.test(line)).length, 3, "only three two-line capsule cards belong in the sidebar preview")
assert.match(sidebarHistory, /Check TUI call history/)
assert.doesNotMatch(sidebarHistory, /Calls · request/)
const recentRow = sidebarLines.findIndex((line) => /✓ Check TUI call history/.test(line))
assert.match(sidebarLines[recentRow + 1], /↳ Calls +◎ +1\/1 *$/, "Calls card is exactly two rows, ending in icon then progress")
const recentIdle = cellStyle(readFileSync(join(evidence, "09-sidebar-history.ansi"), "utf8"), "Check TUI call history")
keys("-l", `\x1b[<35;${sidebarLines[recentRow].indexOf("Check TUI call history") + 1};${recentRow + 1}M`)
await sleep(250); capture("09-sidebar-recent-hover")
const recentHover = cellStyle(readFileSync(join(evidence, "09-sidebar-recent-hover.ansi"), "utf8"), "Check TUI call history")
assert.ok(contrast(recentHover.bg, recentIdle.bg) >= 1.05, "Recent hover is visibly lifted")
for (const style of [recentIdle, recentHover]) assert.ok(contrast(style.fg, style.bg) >= 4.5, "Recent title meets AA on idle and hover surfaces")
const footerRow = sidebarLines.findIndex((line) => SHORTCUT.test(line))
assert.ok(footerRow >= 0)
const footerIdle = cellStyle(readFileSync(join(evidence, "09-sidebar-history.ansi"), "utf8"), "All flows")
const sidebarPanel = cellStyle(readFileSync(join(evidence, "09-sidebar-history.ansi"), "utf8"), "Iolaus")
assert.equal(recentIdle.bg, sidebarPanel.bg, "Recent history stays transparent at idle")
assertSidebarAlignment(sidebarHistory)
assert.equal(footerIdle.bg, sidebarPanel.bg, "navigation stays transparent at idle")
assert.match(sidebarLines[footerRow - 1], /(?:◈ Flow|↳ Calls) .*\d+\/\d+ *$/, "All flows closes Recent directly")
keys("-l", `\x1b[<35;${sidebarLines[footerRow].indexOf("All flows") + 1};${footerRow + 1}M`)
await sleep(250); capture("09-sidebar-entry-hover")
const footerHover = cellStyle(readFileSync(join(evidence, "09-sidebar-entry-hover.ansi"), "utf8"), "All flows")
const sidebarMode = mode === "light" ? "dark" : "light"
assert.ok(contrast(footerHover.bg, footerIdle.bg) >= 1.05, "ES1 hover is distinct from idle")
assert.ok(sidebarMode === "dark" ? luminance(footerHover.bg) > luminance(footerIdle.bg) : luminance(footerHover.bg) < luminance(footerIdle.bg), `navigation hover lifts the ${sidebarMode} panel`)
sidebarEntry = { mode: sidebarMode, panel: sidebarPanel.bg, idle: footerIdle.bg, hover: footerHover.bg,
  idlePanelContrast: contrast(footerIdle.bg, sidebarPanel.bg), hoverIdleContrast: contrast(footerHover.bg, footerIdle.bg), text: {} }
for (const [state, name] of [["idle", "09-sidebar-history"], ["hover", "09-sidebar-entry-hover"]]) {
  const ansi = readFileSync(join(evidence, `${name}.ansi`), "utf8")
  const entryLine = ansi.split("\n").find((line) => SHORTCUT.test(strip(line)))
  assert.ok(entryLine, "ES1 entry line is present")
  sidebarEntry.text[state] = {}
  const entryText = strip(entryLine).match(SHORTCUT)[0]
  for (const label of ["▱", "All flows", "7", "ctrl+x", "d", "›"]) {
    const style = cellStyle(entryLine, entryText, entryText.indexOf(label))
    const ratio = contrast(style.fg, style.bg)
    assert.ok(ratio >= 4.5, `ES1 ${sidebarMode} ${state} ${label} meets AA: ${ratio}`)
    sidebarEntry.text[state][label] = { fg: style.fg, bg: style.bg, contrast: ratio }
  }
  const styles = sidebarEntry.text[state]
  assert.notEqual(styles["All flows"].bg, styles["ctrl+x"].bg, "launcher shortcut has a distinct keycap")
  assert.equal(styles["ctrl+x"].bg, styles.d.bg, "both steps use the same keycap surface")
  assert.equal(cellStyle(entryLine, "ctrl+x").bold, false, "text fallback avoids oversized bold chords")
}
const listsBeforeFooter = traceCount(/iolaus\.tui\.list\.open/)
click(sidebarLines[footerRow].indexOf("All flows") + 1, footerRow)
await waitForMore(/iolaus\.tui\.list\.open/, listsBeforeFooter, 5000, "sidebar footer opens flow list")
screens.footerList = await waitForScreen("09-list-from-footer", /All 7 +Flows 6 +Calls 1/)
assert.match(screens.footerList, /✓ +↳ Calls +Check TUI call history/, "list must name the observed task")
for (const name of historyRuns) assert.match(screens.footerList, new RegExp(`✓ +◈ Flow +${name} +\\d+s +1/1`))
assert.match(screens.footerList, /✓ +◈ Flow +R2 pass +plan-review: IOLAUS_TUI_TASK[^\n]*\n[^\n]*◎ prometheus +◎ momus +◎ sisyphus/)
const listAnsi = readFileSync(join(evidence, "09-list-from-footer.ansi"), "utf8")
const hintLine = listAnsi.split("\n").find(line => /Enter +\/ +o +open.*Esc +close/.test(strip(line)))
assert.ok(hintLine, "wide footer retains both open keys and Escape")
assert.notEqual(cellStyle(hintLine, "Enter").bg, cellStyle(hintLine, "open").bg, "keycaps stand apart from action labels")
assert.equal(cellStyle(hintLine, "Enter").bg, cellStyle(hintLine, "Esc").bg)
assert.equal(cellStyle(hintLine, "Esc").bold, false, "fallback footer keys use normal weight")
assert.doesNotMatch(listBody(screens.footerList), /Review passed|gpt-5\.5|loaded/)
keys("Enter")
const callsWide = await waitForScreen("09-calls-header-wide", details("Check TUI call history"))
const callsHeader = assertH2(callsWide, "Check TUI call history", { singleRow: true }).header
assert.match(callsHeader, /↳ Calls +Check TUI call history · \S{8} +◷ \d+s +1\/1/)
assert.doesNotMatch(callsHeader, /━/)
assertBreathingRoom(callsWide, "09-calls-header-wide")
tmux("resize-window", "-t", session, "-x", "80", "-y", "30"); await sleep(600)
const callsNarrow = capture("09-calls-header-narrow")
const narrowCallsHeader = assertH2(callsNarrow, "Check TUI call history").header
assert.match(narrowCallsHeader, /↳ Calls +Check TUI call history/)
assert.doesNotMatch(narrowCallsHeader, /Check TUI call history ·/)
assertBreathingRoom(callsNarrow, "09-calls-header-narrow")
tmux("resize-window", "-t", session, "-x", "160", "-y", "45"); await sleep(600)
keys("h")
await waitForScreen("09-list-after-calls-header", /All 7 +Flows 6 +Calls 1/)
keys("f")
await waitFor(/iolaus\.tui\.list\.filter[^\n]*"filter":"flows"/, 5000, "Flows filter selected")
await sleep(300)
await waitForScreen("09-list-filtered", /All 7 +Flows 6 +Calls 1/)
assertFilterPills(readFileSync(join(evidence, "09-list-filtered.ansi"), "utf8"), "Flows")
assert.match(readFileSync(tracePath, "utf8"), /iolaus\.tui\.list\.filter[^\n]*"filter":"flows"/)
keys("Escape"); await sleep(300)
keys("-l", "historydraft"); keys("Left", "Left")
const listsBeforeShortcut = traceCount(/iolaus\.tui\.list\.open/)
keys("C-x"); await sleep(150); keys("d")
await waitForMore(/iolaus\.tui\.list\.open/, listsBeforeShortcut, 5000, "idle shortcut opens flow list")
await waitForScreen("09-list-from-shortcut", /All 7 +Flows 6 +Calls 1/)
keys("f"); await sleep(300); keys("j")
await waitForScreen("09-list-second-selected", /› ✓ +◈ Flow +TUI history 3\b/)
keys("Enter")
await waitForScreen("09-graph-from-list", details("TUI history 3"))
keys("Enter")
screens.historyDetails = await waitForScreen("09-details-from-list", /Status +Done/)
assert.doesNotMatch(screens.historyDetails, /Fallback|gpt-5\.5-fallback/, "configured fallbacks stay hidden before any failure")
const detailOpened = traceRows().findLast((event) => event.event === "iolaus.tui.dialog.open")
assert.ok(detailOpened?.runID, "opening the selected history run must trace its run ID")
keys("BSpace")
screens.backToList = await waitForScreen("09-back-to-list", /All 7 +Flows 6 +Calls 1[\s\S]*› ✓ +◈ Flow +TUI history 3\b/)
const back = traceRows().findLast((event) => event.event === "iolaus.tui.dialog.back")
const restored = traceRows().findLast((event) => event.event === "iolaus.tui.list.open")
assert.equal(back?.runID, detailOpened.runID)
assert.equal(restored?.selectedRunID, detailOpened.runID)
assert.equal(restored?.filter, "flows")
tmux("resize-window", "-t", session, "-x", "100", "-y", "45"); await sleep(600)
screens.narrowList = capture("09-narrow-list")
assert.match(screens.narrowList, LIST)
assert.match(screens.narrowList, /› ✓ +◈ Flow +TUI history 3 +\d+s +1\/1/)
assert.doesNotMatch(listBody(screens.narrowList), /Review passed|gpt-5\.5/)
assert.match(screens.narrowList, /Enter +(?:\/ +o +)?open[^\n]*Esc +close/)
const listsBeforeEsc = traceCount(/iolaus\.tui\.list\.closed/)
keys("Escape")
await waitForMore(/iolaus\.tui\.list\.closed/, listsBeforeEsc, 5000, "Escape closes the list")
keys("-l", "X")
screens.historyEscape = await waitForScreen("09-escape-to-draft", /historydraXft/)
assert.doesNotMatch(screens.historyEscape, LIST)
tmux("resize-window", "-t", session, "-x", "160", "-y", "45")
const seeded = 501
const history = seedHistory(ownerID, seeded)
assert.deepEqual(history, { before: 7, total: 7 + seeded })
const pagedFooter = entryShortcut(history.total)
screens.fullCount = await waitForScreen("10-sidebar-full-total", pagedFooter, 20000)
assert.equal(screens.fullCount.split("\n").filter((line) => /ctrl\+x +d/i.test(line)).length, 1)
const fullCountLines = screens.fullCount.split("\n")
const fullCountRow = fullCountLines.findIndex((line) => pagedFooter.test(line))
click(fullCountLines[fullCountRow].indexOf("All flows") + 1, fullCountRow)
const pageCount = (loaded) => new RegExp(`All ${loaded} +Flows ${loaded - 1} +Calls 1${loaded < history.total ? ` +${loaded}/${history.total} loaded` : " +✕"}`)
screens.historyPage1 = await waitForScreen("10-history-page-1", pageCount(200))
assertBreathingRoom(screens.historyPage1, "10-history-page-1")
keys("PageDown", "PageDown")
const selection = (screen) => screen.split("\n").map((line, row) => ({ line, row }))
  .flatMap(({ line, row }) => [...line.matchAll(/› ✓ +◈ Flow +(Seeded history \d+)\b/g)].map((match) => ({ name: match[1], row }))).at(0)
const beforeKey = selection(await waitForScreen("10-history-before-key", /› ✓ +◈ Flow +Seeded history \d+/))
assert.ok(beforeKey)
keys("m")
screens.nextHistoryPage = await waitForScreen("10-history-page-2", pageCount(400))
assert.deepEqual(selection(screens.nextHistoryPage), beforeKey, "the page key must keep the selected row at the same viewport position")
keys(...Array(32).fill("PageDown"))
const endOfPage = `Seeded history ${String(history.total - 400 + 1).padStart(3, "0")}`
const pageEnd = await waitForScreen("10-history-end-of-page", new RegExp(`› ✓ +◈ Flow +${endOfPage}\\b`))
wheel(65, 60, selection(pageEnd).row)
const beforeClick = await waitForScreen("10-history-before-click", /Load older runs/)
assert.match(beforeClick, /m +older.*Esc +close/, "loading older runs has a contextual keycap in the list footer")
const olderLines = beforeClick.split("\n")
const olderRow = olderLines.findIndex((line) => line.includes("Load older runs"))
click(olderLines[olderRow].indexOf("Load older runs") + 1, olderRow)
screens.lastHistoryPage = await waitForScreen("10-history-page-3", pageCount(history.total))
assert.deepEqual(selection(screens.lastHistoryPage), selection(beforeClick), "the older row must keep the selected row at the same viewport position")
keys(...Array(12).fill("PageDown"))
const oldestName = "Seeded history 001"
const oldestRunID = "qa-history-001"
const oldestSelected = new RegExp(`› ✓ +◈ Flow +${oldestName}\\b`)
screens.oldestHistory = await waitForScreen("10-history-oldest", oldestSelected)
assert.doesNotMatch(screens.oldestHistory, /Load older runs|m +older/, "the last page must not offer another load")
keys("Enter")
await waitForScreen("10-history-oldest-graph", details(oldestName))
keys("Enter")
screens.oldestDetails = await waitForScreen("10-history-oldest-details", /Check the archived run/)
assert.match(screens.oldestDetails, /Status +Done · quick · ◎ openai\/gpt-5\.5/, "Status retains the full execution model")
assert.match(screens.oldestDetails, /Fallback +✗ ✳ claude-old +→ +✗ ◈ deepseek-old/)
assert.match(screens.oldestDetails, /✓ ◎ gpt-5\.5 +→/)
assert.match(screens.oldestDetails, /◎ gpt-fallback +→[│\s]*✦ gemini-fallback/)
assert.doesNotMatch(screens.oldestDetails, /Failed +|Fallbacks +/)
assert.match(screens.oldestDetails, /Session +reused from work · moved \/repo-a → \/home/)
const fallbackAnsi = readFileSync(join(evidence, "10-history-oldest-details.ansi"), "utf8")
assert.equal(cellStyle(fallbackAnsi, "claude-old").strikethrough, true)
assert.equal(cellStyle(fallbackAnsi, "deepseek-old").strikethrough, true)
assert.equal(cellStyle(fallbackAnsi, "✓ ◎ gpt-5.5", 4).bold, true)
assert.equal(cellStyle(fallbackAnsi, "gpt-fallback").strikethrough, false)
assert.doesNotMatch(screens.oldestDetails, /anthropic\/claude-old|ds-bryan\/deepseek-old|openai\/gpt-fallback|google\/gemini-fallback/)
assert.equal(traceRows().findLast((event) => event.event === "iolaus.tui.dialog.open")?.runID, oldestRunID)
keys("h")
screens.oldestRestored = await waitForScreen("10-history-restored", new RegExp(`${pageCount(history.total).source}[\\s\\S]*${oldestSelected.source}`))
const pages = traceRows().filter((event) => event.event === "iolaus.tui.list.page")
assert.deepEqual(pages.map(({ source, loaded, total, more, sessionID }) => ({ source, loaded, total, more, sessionID })), [
  { source: "key", loaded: 400, total: history.total, more: true, sessionID: ownerID },
  { source: "row", loaded: history.total, total: history.total, more: false, sessionID: ownerID },
])
assert.equal(traceRows().findLast((event) => event.event === "iolaus.tui.dialog.back")?.runID, oldestRunID)
assert.equal(traceRows().findLast((event) => event.event === "iolaus.tui.list.open")?.selectedRunID, oldestRunID)
pagedHistory = { seeded, total: history.total, pages: pages.map((event) => event.loaded), oldestRunID }
assert.doesNotMatch(readFileSync(tmuxLog, "utf8"), /MaxListenersExceededWarning[^\n]*capabilities/, "large history pages and refreshes must not trigger capability-listener warnings")
keys("Escape"); await sleep(300)
// Seed a real managed snapshot in the private DB, then remount to simulate opening the owner session.
keys("C-x"); await sleep(150); keys("b"); await sleep(400)
seedTeam(ownerID)
keys("C-x"); await sleep(150); keys("b")
const teamSidebar = await waitForScreen("11-team-sidebar", /◈ Team +5\/6 +›/)
assert.match(teamSidebar, /▶ 4\/5/)
const clickLabel = (screen, label) => {
  const lines = screen.split("\n"), y = lines.findIndex(line => line.includes(label))
  assert.ok(y >= 0, label)
  click(lines[y].indexOf(label) + 1, y)
}
clickLabel(teamSidebar, "◈ Team ")
tmux("resize-window", "-t", session, "-x", "145", "-y", "37"); await sleep(400)
const dashboard = await waitForScreen("11-team-dashboard", /Review room layout[\s\S]*placement rules/)
assert.match(dashboard, /Convert once at the boundary\./)
assert.match(dashboard, /WAVES/)
assert.doesNotMatch(dashboard, /Verified catalog/)
keys("m")
const focused = await waitForScreen("11-team-member", /TASKS @domain/)
assert.match(focused, /MESSAGES · @domain · 2 of 4/)
assert.doesNotMatch(focused, /Checked the requirements/)
keys("Escape"); await waitForScreen("11-team-all", /Checked the requirements/)
keys("e"); await waitForScreen("11-team-reports", /Verified catalog/)
keys("e"); await sleep(200)
keys("Enter")
const fromBoard = await waitForScreen("11-team-wave", /‹ Team +✕/)
assert.doesNotMatch(fromBoard, /Team dashboard/)
keys("BSpace"); await waitForScreen("11-team-back", /placement rules/)
keys("Escape"); await sleep(300)
await openPanel("All flows")
await waitForScreen("11-team-list", LIST)
keys("Escape"); await sleep(300)
keys("C-x"); await sleep(150); keys("d")
await waitForScreen("11-flow-team-header", /‹ All flows +◈ Team dashboard +✕/)
keys("Enter")
const withDetails = await waitForScreen("11-team-node", /◈ Team dashboard[\s\S]*Node details/)
clickLabel(withDetails, "Team dashboard")
await waitForScreen("11-team-from-details", /placement rules/)
assert.equal(traceRows().findLast(event => event.event === "iolaus.tui.team.open")?.selectedRunID, "qa-team-wave")
keys("Escape"); await sleep(300); keys("C-x"); await sleep(150); keys("d")
await waitForScreen("11-flow-team-shortcut", /◈ Team dashboard/)
keys("g"); await waitForScreen("11-team-by-key", /placement rules/)
keys("Escape", "C-c"); await sleep(500)
  }
} catch (error) {
  failure = error
  if (tmux("has-session", "-t", session).status === 0) capture("99-failure")
} finally {
  firstReview.resolve()
  const processes = execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number))
  trackedPIDs = panePID ? [panePID] : []
  for (const pid of trackedPIDs) for (const [child, parent] of processes) if (parent === pid) trackedPIDs.push(child)
  tmux("kill-server")
  rmSync(join(root, `.iolaus/${session}.sock`), { force: true })
  mock.closeAllConnections(); await new Promise((done) => mock.close(done))
  const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
  await sleep(800)
  for (const pid of trackedPIDs.filter(alive)) { try { process.kill(pid, "SIGTERM") } catch {} }
  await sleep(500)
  survivors = trackedPIDs.filter(alive)
  rmSync(sandbox, { recursive: true, force: true })
}
const realAfter = { config: await digest(realConfig), database: await digest(realDatabase) }
const hostUsersAfter = hostDatabaseUsers()
const hostUnchanged = realAfter.config === realBefore.config
const sandboxRemoved = !existsSync(sandbox)
const cleanup = { sandboxRemoved, mockClosed: !mock.listening, tmuxStopped: tmux("has-session", "-t", session).status !== 0, trackedPIDs, survivors }
if (!hostUnchanged) failure ??= new assert.AssertionError({ message: "real host config changed during isolated QA", actual: realAfter.config, expected: realBefore.config, operator: "strictEqual" })
if (!cleanup.sandboxRemoved || !cleanup.mockClosed || !cleanup.tmuxStopped || survivors.length) failure ??= new Error("QA cleanup incomplete")
if (failure) writeFileSync(join(evidence, "failure.txt"), String(failure?.stack ?? failure))
writeFileSync(join(evidence, "receipt.json"), JSON.stringify({
  verdict: failure ? "FAIL" : "PASS",
  failure: failure ? String(failure.message) : undefined,
  binary,
  version,
  mode,
  colors,
  tracePath,
  tmuxLog,
  nativeTuiLoaded: traceHas(/iolaus\.tui\.loaded/),
  buildSha256,
  childTitles,
  screens: Object.keys(screens),
  nodeOrder,
  sidebarPresence: presence,
  questionReply,
  optionalFormReply,
  pagedHistory,
  sidebarEntry,
  sidebarV2,
  requestCount: requests.length,
  projectSlash,
  realBefore,
  realAfter,
  hostUnchanged,
  realDatabaseDigestChanged: realAfter.database !== realBefore.database,
  hostDatabaseUsers: { before: hostUsersBefore, after: hostUsersAfter },
  isolation,
  cleanup,
  sandboxRemoved,
  omitted: "No provider credentials, auth files, prompts, or inherited secret-bearing environment values were recorded.",
}, null, 2) + "\n")
if (failure) throw failure
console.log(JSON.stringify({ evidence, verdict: "PASS", nativeTuiLoaded: true, sandboxRemoved }, null, 2))
