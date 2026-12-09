import assert from "node:assert/strict"
import { spawnSync, execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, rmSync } from "node:fs"
import { resolve, join } from "node:path"

const root = resolve(import.meta.dirname, "..")
const evidence = resolve(process.argv[2] ?? ".iolaus/evidence/native-compat-live")
const sandbox = join(evidence, "sandbox")
assert.ok(evidence.startsWith(join(root, ".iolaus/evidence/")))
const home = join(sandbox, "home"), config = join(sandbox, "config"), project = join(sandbox, "project")
for (const path of [home, project, join(config, "opencode")]) mkdirSync(path, { recursive: true })
execFileSync("git", ["init", "-q", "-b", "main"], { cwd: project })
const binary = process.env.QA_OPENCODE_BIN ?? "opencode-native"
const env = { PATH: process.env.PATH, TMPDIR: sandbox, HOME: home, USERPROFILE: home, PWD: project, TERM: "xterm-256color", LANG: "en_US.UTF-8",
  XDG_CONFIG_HOME: config, XDG_DATA_HOME: join(sandbox, "data"), XDG_CACHE_HOME: join(sandbox, "cache"), XDG_STATE_HOME: join(sandbox, "state"),
  OPENCODE_TEST_HOME: home, OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1", IOLAUS_HOME: join(home, ".iolaus"), IOLAUS_TRACE: join(evidence, "trace.ndjson"), IOLAUS_COMPAT_RECEIPT: join(evidence, "events.ndjson") }
const fixture = join(sandbox, "fixture")
mkdirSync(fixture)
writeFileSync(join(fixture, "package.json"), JSON.stringify({ name: "iolaus-qa-native-compat", type: "module", exports: { "./tui": "./native-compat-host.js" } }))
execFileSync("bun", ["-e", `import solidPlugin from "@opentui/solid/bun-plugin"; const result = await Bun.build({ entrypoints: ["tests/fixtures/native-compat-host.tsx"], outdir: ${JSON.stringify(fixture)}, target: "node", define: { "process.env.IOLAUS_COMPAT_RECEIPT": ${JSON.stringify(JSON.stringify(env.IOLAUS_COMPAT_RECEIPT))} }, plugins: [solidPlugin], external: ["@opencode/plugin/*", "@opentui/core", "@opentui/core/*", "@opentui/solid", "solid-js", "solid-js/*"] }); if (!result.success) throw new AggregateError(result.logs)`], { cwd: root })
writeFileSync(join(config, "opencode/opencode.json"), JSON.stringify({ plugins: [] }))
writeFileSync(join(config, "opencode/cli.json"), JSON.stringify({ plugins: [root, fixture] }))
const socket = `.iolaus/native-compat-${process.pid}.sock`
const tmux = (...args) => {
  const result = spawnSync("tmux", ["-S", socket, ...args], { cwd: root, env, encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout
}
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const keys = (...args) => tmux("send-keys", "-t", "qa:0.0", ...args)
const capture = (name) => {
  const text = tmux("capture-pane", "-p", "-t", "qa:0.0")
  writeFileSync(join(evidence, `${name}.txt`), text)
  return text
}
const copyLogs = (directory) => {
  if (!existsSync(directory)) return
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) copyLogs(path)
    else if (entry.name.endsWith(".log")) writeFileSync(join(evidence, `log-${entry.name}`), readFileSync(path))
  }
}
const waitFor = async (pattern, name) => {
  for (let attempt = 0; attempt < 80; attempt++) {
    const screen = tmux("capture-pane", "-p", "-t", "qa:0.0")
    if (pattern.test(screen)) return capture(name)
    await sleep(250)
  }
  capture("failure")
  throw new Error(`Missing ${name}; see failure.txt`)
}
const press = async (...input) => { for (const key of input) { keys(key); await sleep(350) } }
const click = async (label) => {
  const lines = tmux("capture-pane", "-p", "-t", "qa:0.0").split("\n")
  const row = lines.findIndex((line) => line.includes(label))
  assert.ok(row >= 0, `click target missing: ${label}`)
  const column = [...lines[row].slice(0, lines[row].indexOf(label))].length + 2
  keys("-H", ...Buffer.from(`\x1b[<0;${column};${row + 1}M\x1b[<0;${column};${row + 1}m`).toString("hex").match(/../g))
  await sleep(500)
}
let failure, panePID, tracked = [], databases = []
const processes = () => execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number))
const descendants = () => {
  const table = processes(), pids = [panePID]
  for (const parent of pids) for (const [pid, ppid] of table) if (ppid === parent) pids.push(pid)
  return pids
}
try {
  tmux("new-session", "-d", "-s", "qa", "-x", "130", "-y", "42", "-c", project, `${JSON.stringify(binary)} --standalone`)
  panePID = Number(tmux("display-message", "-p", "-t", "qa:0.0", "#{pane_pid}").trim())
  await waitFor(/Native Compatibility/, "01-composer")
  assert.match(readFileSync(env.IOLAUS_COMPAT_RECEIPT, "utf8"), /"loaded"/)
  tracked = descendants()
  const files = spawnSync("lsof", ["-Fn", "-p", tracked.join(",")], { encoding: "utf8" }).stdout
  databases = [...new Set(files.split("\n").filter((line) => /^n.*\.db(?:-(?:wal|shm))?$/.test(line)).map((line) => line.slice(1)))]
  assert.ok(databases.every((path) => path.startsWith(sandbox)))
  await press("F6")
  await waitFor(/Native card/, "02-graph")
  await press("k", "k", "k", "Enter")
  await waitFor(/RESULT_0/, "03-details")
  await press("t")
  await waitFor(/TASK_0/, "04-task")
  await press("t", "NPage")
  capture("05-page-down")
  await press("PPage", "PPage", "PPage", "PPage")
  await waitFor(/RESULT_0/, "06-page-up")
  await press("Escape", "Space", "d")
  for (let index = 0; index < 11; index++) await press("j")
  await waitFor(/Native card 11/, "07-reveal-last")
  await press("Up", "Down", "Enter")
  await waitFor(/RESULT_11/, "08-last-detail")
  await press("o")
  assert.match(readFileSync(env.IOLAUS_COMPAT_RECEIPT, "utf8"), /child-11/)
  await press("F6", "k", "k", "k", "j", "a", "r")
  assert.match(readFileSync(env.IOLAUS_COMPAT_RECEIPT, "utf8"), /"action":"approve"/)
  assert.match(readFileSync(env.IOLAUS_COMPAT_RECEIPT, "utf8"), /"action":"reject"/)
  await press("j", "i")
  await waitFor(/Reply to node-2/, "09-reply")
  await press("green", "Enter")
  await sleep(500)
  assert.match(readFileSync(env.IOLAUS_COMPAT_RECEIPT, "utf8"), /"answer":"green"/)
  await press("F6", "k", "k", "k", "j", "j", "j", "p")
  await waitFor(/Allow once/, "10-permission")
  await press("Enter")
  await sleep(500)
  assert.match(readFileSync(env.IOLAUS_COMPAT_RECEIPT, "utf8"), /permissionReply/)
  await press("F6", "c")
  await waitFor(/Cancel flow/, "11-cancel")
  await press("Escape", "h")
  await waitFor(/All \d+ +Flows \d+ +Calls \d+/, "12-list")
  await press("f")
  capture("13-filter")
  await press("m")
  await sleep(500)
  assert.match(readFileSync(env.IOLAUS_COMPAT_RECEIPT, "utf8"), /"list":true/)
  await press("j", "k", "Down", "Up", "NPage", "PPage", "Enter")
  await waitFor(/Native card/, "14-list-open")
  await press("h")
  await waitFor(/All \d+ +Flows \d+ +Calls \d+/, "15-back")
  await click("Native Compatibility")
  await waitFor(/Native card/, "15a-mouse-open")
  await click("Native card 1")
  await waitFor(/Node details/, "15b-mouse-detail")
  await press("Escape", "h")
  await waitFor(/All \d+ +Flows \d+ +Calls \d+/, "15c-mouse-return")
  await press("Escape", "F6")
  tmux("resize-window", "-t", "qa", "-x", "80", "-y", "30")
  await sleep(600)
  await press("Enter")
  await waitFor(/Node details/, "16-narrow")
  await press("BSpace")
  await waitFor(/Native card/, "17-back-graph")
  await press("Left")
  await waitFor(/All \d+ +Flows \d+ +Calls \d+/, "18-back-list")
  await press("Escape")
  await waitFor(/Native Compatibility/, "19-closed")
  await press("/plugins", "Enter")
  const plugins = await waitFor(/iolaus.tui/, "20-plugins")
  assert.doesNotMatch(plugins, /failed|inactive/)
  if (existsSync(env.IOLAUS_TRACE)) assert.doesNotMatch(readFileSync(env.IOLAUS_TRACE, "utf8"), /reveal.failed/)
} catch (error) {
  failure = String(error.stack ?? error)
  capture("failure")
} finally {
  if (panePID) tracked = [...new Set([...tracked, ...descendants()])]
  copyLogs(sandbox)
  tmux("kill-server")
  await sleep(500)
  for (const pid of tracked.reverse()) {
    try { process.kill(pid, 0); process.kill(pid, "SIGTERM") } catch (error) { if (error.code !== "ESRCH") throw error }
  }
  await sleep(500)
  const survivors = tracked.filter((pid) => { try { process.kill(pid, 0); return true } catch { return false } })
  writeFileSync(join(evidence, "receipt.json"), JSON.stringify({ verdict: failure || survivors.length ? "FAIL" : "PASS", failure, version: execFileSync(binary, ["--version"], { env, encoding: "utf8" }).trim(), tuiSha256: createHash("sha256").update(readFileSync(join(root, "dist/tui.js"))).digest("hex"), databases, survivors }, null, 2))
  if (!survivors.length) rmSync(sandbox, { recursive: true, force: true })
  assert.equal(survivors.length, 0, "QA-owned processes must stop")
}
assert.equal(failure, undefined, failure)
console.log(`NATIVE_COMPAT_LIVE_PASS: ${evidence}`)
