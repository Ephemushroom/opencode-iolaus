import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { DagStore } from "../src/dag/store"
import { fingerprintNodes, graphFingerprint } from "../src/dag/fingerprint"
import type { DagDefinition, DagNodeDefinition, DagNodeRecord, DagRunRecord } from "../src/dag/types"

const scenes = ["flow-graph-details", "all-flows", "workspace-sidebar", "workspace-composer", "review-gate"] as const
type Scene = typeof scenes[number]
type Theme = "dark" | "light"
const args = process.argv.slice(2)
if (args.includes("--help")) {
  console.log(`Capture native Ghostty screenshots on macOS (Screen Recording permission required).
Usage: bun run script/capture-readme-demos.ts [--theme dark|light] [--scene ${scenes.join("|")}]
Requires: built dist/, OpenCode 2, Ghostty, Python 3, Swift, Maple Mono NF CN.
Viewports: 160x45; composer 150x34; six-wave review 160x56 at 12pt.
Ghostty padding can expose one additional column. Other scenes use 14pt.
Uses mock model replies and synthetic demo history, never a real provider or user database.
Writes docs/assets/*.png and .iolaus/evidence/readme-demos/receipts.json.
Optional: QA_OPENCODE_BIN overrides /opt/homebrew/bin/opencode.`)
  process.exit(0)
}
let themes: Theme[] = ["dark", "light"]
let selectedScenes: readonly Scene[] = scenes
for (let index = 0; index < args.length; index += 2) {
  const flag = args[index], value = args[index + 1]
  if (flag === "--theme" && (value === "dark" || value === "light")) themes = [value]
  else if (flag === "--scene" && scenes.some((scene) => scene === value)) selectedScenes = scenes.filter((scene) => scene === value)
  else throw new Error(`Invalid argument: ${flag} ${value ?? ""}. Use --help.`)
}
assert.equal(process.platform, "darwin", "Native capture requires macOS")
const root = resolve(import.meta.dir, "..")
const assets = join(root, "docs/assets")
const evidence = join(root, ".iolaus/evidence/readme-demos")
const binary = process.env.QA_OPENCODE_BIN ?? "/opt/homebrew/bin/opencode"
const ghostty = "/Applications/Ghostty.app"
for (const path of [binary, ghostty, join(root, "dist/index.js"), join(root, "dist/tui.js")]) assert.ok(existsSync(path), `Missing ${path}`)
const temporary = join(realpathSync(tmpdir()), "opencode")
mkdirSync(temporary, { recursive: true })
mkdirSync(assets, { recursive: true })
mkdirSync(evidence, { recursive: true })
const sandbox = realpathSync(mkdtempSync(join(temporary, "iolaus-readme-demo-")))
const home = join(sandbox, "home")
const project = join(home, "workspace/core-api")
const worktree = join(home, "workspace/settings-validation")
const config = join(sandbox, "config/opencode")
const localPackage = join(sandbox, "iolaus-package")
const trace = join(sandbox, "trace.ndjson")
const env: Record<string, string> = {
  PATH: process.env.PATH!, HOME: home, USERPROFILE: home, TMPDIR: sandbox, PWD: project,
  XDG_CONFIG_HOME: join(sandbox, "config"), XDG_DATA_HOME: join(sandbox, "data"),
  XDG_CACHE_HOME: join(sandbox, "cache"), XDG_STATE_HOME: join(sandbox, "state"),
  OPENCODE_TEST_HOME: home, OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1",
  IOLAUS_HOME: join(home, ".iolaus"), IOLAUS_TRACE: trace,
}
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
const json = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value, null, 2))
const command = (executable: string, argv: string[], cwd = sandbox) => execFileSync(executable, argv, { cwd, encoding: "utf8" })
async function waitFor(check: () => boolean, label: string, timeout = 30000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) { if (check()) return; await sleep(100) }
  throw new Error(`Timed out: ${label}`)
}
const owner = `ses_demo_${Date.now()}`
const child = `${owner}_implementation`
const heroID = "demo-settings-validation"
const planID = "demo-rate-limiter"
const conversation = `## Settings validation is ready for review

The **settings validation & auth guard** Flow has finished its implementation and independent review.

- Two specialists audited the schema and mapped the existing test fixtures in parallel.
- Validation rules and edge-case tests were implemented in the isolated \`iolaus/settings-validation\` worktree.
- The reviewer confirmed **42 tests passing** and a clean typecheck. The Flow is now waiting for your approval.

Open **Iolaus Flow** to inspect the dependency graph, model fallback history, and verification receipts before accepting the changes.

No changes have been merged. Inspect the verified result, then approve or request changes.`
const implementation = `## Validation and auth guards

Added boundary validation without changing the public settings contract.

- Reject unknown keys and invalid timeout values.
- Require an authenticated actor before applying mutations.
- Preserve defaults for omitted optional settings.

### Verification

**42 tests passed**, including malformed input, expired sessions, and permission boundaries.
Typecheck completed with no diagnostics.

\`\`\`ts
const settings = parseSettings(request.body)
await requirePermission(actor, "settings:write")
return updateSettings(settings)
\`\`\`

Ready for independent review. Changes stay isolated until approval.`
const mock = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  if (!new URL(request.url).pathname.endsWith("/responses")) return new Response("Not found", { status: 404 })
  const body = await request.text()
  const text = body.includes("Summarize the implementation") ? implementation : conversation
  const responseID = `resp_${Date.now()}`, itemID = `item_${Date.now()}`
  const events = [
    { type: "response.created", response: { id: responseID, created_at: Math.floor(Date.now() / 1000), model: "gpt-5.5" } },
    { type: "response.output_item.added", output_index: 0, item: { type: "message", id: itemID } },
    { type: "response.output_text.delta", item_id: itemID, output_index: 0, delta: text },
    { type: "response.output_item.done", output_index: 0, item: { type: "message", id: itemID } },
    { type: "response.completed", response: { usage: { input_tokens: 1840, output_tokens: 265, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } },
  ]
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
} })

const proxy = String.raw`#!/usr/bin/env python3
import fcntl, json, os, pty, select, signal, socket, struct, sys, termios, tty
base = os.path.dirname(os.path.abspath(__file__))
os.chdir(base)
settings = json.load(open("launch.json"))
server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
server.bind("control")
server.listen(4)
original = termios.tcgetattr(0)
tty.setraw(0)
child, master = pty.fork()
if child == 0:
    environment = settings["env"]
    for key in ["TERM", "TERM_PROGRAM", "TERM_PROGRAM_VERSION", "COLORTERM", "GHOSTTY_RESOURCES_DIR", "GHOSTTY_BIN_DIR"]:
        if key in os.environ: environment[key] = os.environ[key]
    os.chdir(settings["cwd"])
    os.execve(settings["argv"][0], settings["argv"], environment)
json.dump({"proxy": os.getpid(), "child": child}, open("pids.json", "w"))
def resize(*args):
    dimensions = fcntl.ioctl(0, termios.TIOCGWINSZ, bytes(8))
    fcntl.ioctl(master, termios.TIOCSWINSZ, dimensions)
    with open("dimensions.json.tmp", "w") as dimensions_file:
        json.dump(list(struct.unpack("HHHH", dimensions)), dimensions_file)
    os.replace("dimensions.json.tmp", "dimensions.json")
def stop(*args):
    os.kill(child, signal.SIGTERM)
signal.signal(signal.SIGTERM, stop)
signal.signal(signal.SIGWINCH, resize)
resize()
def write_all(descriptor, data):
    while data:
        count = os.write(descriptor, data)
        data = data[count:]
try:
    with open("terminal.bin", "wb") as output, open("terminal-input.bin", "wb") as responses:
        while True:
            ready, _, _ = select.select([0, master, server], [], [], 0.2)
            if server in ready:
                connection, _ = server.accept()
                with connection:
                    while True:
                        data = connection.recv(4096)
                        if not data: break
                        write_all(master, data)
            if 0 in ready:
                data = os.read(0, 65536)
                if not data: break
                responses.write(data); responses.flush()
                write_all(master, data)
            if master in ready:
                try: data = os.read(master, 1048576)
                except OSError: break
                if not data: break
                output.write(data); output.flush()
                write_all(1, data)
finally:
    termios.tcsetattr(0, termios.TCSADRAIN, original)
    server.close()
    os.unlink("control")
    os.waitpid(child, 0)
`
const swift = `import CoreGraphics
import Foundation
let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
if CommandLine.arguments[1] == "--check-unlocked" {
    let locked = windows.contains { ($0[kCGWindowOwnerName as String] as? String) == "loginwindow" && ($0[kCGWindowLayer as String] as? Int ?? 0) >= 2000 }
    if locked { fputs("Unlock the macOS desktop before native screenshot capture.\\n", stderr); exit(1) }
    exit(0)
}
let found = windows.filter { ($0[kCGWindowOwnerName as String] as? String) == "Ghostty" && ($0[kCGWindowName as String] as? String) == CommandLine.arguments[1] && ($0[kCGWindowLayer as String] as? Int) == 0 }
print(String(data: try JSONSerialization.data(withJSONObject: found), encoding: .utf8)!)
`
type Fixture = { definition: DagNodeDefinition; status?: DagNodeRecord["status"]; text?: string; extra?: Partial<DagNodeRecord>; provenance?: Partial<NonNullable<DagNodeRecord["result"]>["provenance"]> }
const agent = (id: string, title: string, lane: string, model: string, dependsOn: string[] = []): Fixture => ({ definition: { id, title, agent: lane, model, dependsOn, prompt: `${title}. Preserve existing behavior and verify the result.` } })
function seed(scene: Scene) {
  const path = join(env.IOLAUS_HOME, "iolaus.db")
  for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true })
  const store = new DagStore(path, project)
  const now = Date.now() - 5000
  function save(runID: string, name: string, fixtures: Fixture[], status: DagRunRecord["status"], offset: number, extra: Partial<DagDefinition> = {}, generation = 1) {
    const definition: DagDefinition = { name, nodes: fixtures.map((fixture) => fixture.definition), ...extra }
    const fingerprints = fingerprintNodes(definition)
    const updatedAt = now - offset
    const createdAt = updatedAt - (runID === heroID ? 102000 : 168000 + offset / 20)
    const nodes: DagNodeRecord[] = fixtures.map((fixture) => {
      const node = fixture.definition, status = fixture.status ?? "completed", attempt = fixture.extra?.attempt ?? 1
      return { definition: node, fingerprint: fingerprints.get(node.id)!, status, attempt, createdAt, updatedAt,
        ...(status === "completed" ? { result: { runID, nodeID: node.id, generation, attempt, status: "completed" as const,
          payload: { text: fixture.text ?? `${node.title} completed and verified.` }, createdAt: updatedAt,
          provenance: { parentNodeIDs: node.dependsOn, agent: node.agent ?? "", model: node.model ?? "", ...fixture.provenance } } } : {}), ...fixture.extra }
    })
    store.createRun({ runID, ownerSessionID: owner, name, definition, fingerprint: graphFingerprint(definition), generation, status, nodes, createdAt, updatedAt })
  }
  const hero = [
    agent("audit-schema", "Audit settings schema", "explore", "google/gemini-4-pro"),
    agent("map-tests", "Map test fixtures", "explore", "deepseek/deepseek-v3.2"),
    agent("implement", "Implement validation", "deep-low", "anthropic/claude-sonnet-4-5", ["audit-schema", "map-tests"]),
    agent("add-tests", "Add unit tests", "quick", "openai/gpt-6-luna-fast", ["audit-schema", "map-tests"]),
    agent("review", "Review implementation", "momus", "openai/gpt-5.6-sol", ["implement", "add-tests"]),
  ].map((fixture): Fixture => ({ ...fixture, definition: { ...fixture.definition, worktree: true, reference: "core-api", directory: worktree } }))
  hero[2] = { ...hero[2], definition: { ...hero[2].definition, fallbackModels: ["anthropic/claude-sonnet-4-5", "google/gemini-4-pro"] }, text: implementation,
    extra: { attempt: 2, recovery: { failedModels: ["openai/gpt-5.6-sol"] }, execution: { nodeID: "implement", attempt: 2, sessionID: child, directory: worktree } },
    provenance: { receipt: { status: "verified", mutatedFiles: ["src/settings.ts", "tests/settings.test.ts"], checksPassed: ["typecheck", "test"] } } }
  hero[4] = { ...hero[4], definition: { ...hero[4].definition, kind: "agent", review: true, sessionFrom: "implement" }, text: "Validation and auth boundaries are correct. All edge cases are covered.\n\nVERDICT: PASS",
    provenance: { sessionReusedFrom: { nodeID: "implement", sessionID: child, switchedAgent: { from: "deep-low", to: "momus" }, switchedModel: { from: "anthropic/claude-sonnet-4-5", to: "openai/gpt-5.6-sol" } } } }
  hero.push({ definition: { id: "accept", title: "Accept changes", kind: "gate", dependsOn: ["review"], prompt: "All validation rules and edge-case tests passed review. Approve to merge into `main`?" }, status: "waiting_approval" })
  const loop = { review: "review", fix: "implement", executorPrompt: "Address review blockers.", reviewerPrompt: "Review changed code.", failIncludes: "VERDICT: FAIL", passIncludes: "VERDICT: PASS", maxRounds: 3, tail: ["accept"], reuseSession: true, deltaReview: true, stopOnRepeat: true }
  save(heroID, "settings validation & auth guard", hero, "paused", scene === "review-gate" ? 1000 : 0, { loop })
  if (scene !== "workspace-composer" && scene !== "workspace-sidebar") {
    const plan = agent("plan", "Draft migration plan", "prometheus", "anthropic/claude-opus-5-5")
    const review = agent("review", "Review round 1", "momus", "openai/gpt-5.6-sol", ["plan"])
    const revise = agent("plan1", "Revise migration plan", "prometheus", "anthropic/claude-opus-5-5", ["plan", "review"])
    const reReview = agent("review1", "Delta re-review", "momus", "openai/gpt-5.6-sol", ["plan1"])
    save(planID, "hyperplan: rate-limiter migration", [plan,
      { ...review, definition: { ...review.definition, kind: "judge" }, text: "Rollback must preserve existing token buckets.\n\nVERDICT: FAIL" },
      { ...revise, definition: { ...revise.definition, sessionFrom: "plan" }, provenance: { sessionReusedFrom: { nodeID: "plan", sessionID: child } } },
      { ...reReview, definition: { ...reReview.definition, kind: "judge" }, text: "Rollback and shadow-read verification now cover the migration.\n\nVERDICT: PASS" },
      { definition: { id: "approve", title: "Approve migration plan", kind: "gate", dependsOn: ["review1"], prompt: `## Migration plan ready\n\nRound 1 identified a missing rollback guarantee. **Round 2 resolved it** with dual writes and a tested recovery path.\n\n### Verification checklist\n\n- Preserve existing token buckets during cutover.\n- Compare shadow reads before switching traffic.\n- Roll back without losing per-tenant limits.\n- Run the load test against both backends.\n\n### Your decision\n\nApprove to begin implementation in an isolated worktree.\nReject to request another planning pass.\n\n**Nothing is deployed or merged automatically.**` }, status: "waiting_approval" },
      { ...agent("execute", "Execute approved plan", "sisyphus", "anthropic/claude-opus-5-5", ["approve"]), status: "pending" },
    ], "paused", scene === "review-gate" ? 0 : 1000, { loop: { ...loop, fix: "plan", tail: ["approve"] } }, 2)
  }
  if (scene === "workspace-composer") {
    store.close()
    return
  }
  const history: Array<[string, Fixture[], DagRunRecord["status"], Partial<DagDefinition>?]> = [
    ["refactor session-state sync", [agent("trace", "Trace session updates", "deep-low", "anthropic/claude-sonnet-4-5"), agent("refactor", "Refactor sync", "deep-low", "anthropic/claude-sonnet-4-5", ["trace"]), agent("tests", "Verify state transitions", "deep-low", "anthropic/claude-sonnet-4-5", ["refactor"]), agent("review", "Review synchronization", "momus", "openai/gpt-5.6-sol", ["tests"])], "completed"],
    ["Subagent calls", [agent("oauth", "Audit OAuth token refresh paths", "explore", "google/gemini-4-pro"), agent("docs", "Check provider refresh semantics", "librarian", "deepseek/deepseek-v3.2"), agent("risk", "Assess race conditions", "oracle", "openai/gpt-5.6-sol")], "completed", { observed: true, observedBatch: { kind: "request", id: "req_auth_4f92a1c8" } }],
    ["add PostgreSQL read-replica healthcheck", [agent("health", "Implement healthcheck", "deep-low", "anthropic/claude-sonnet-4-5"), agent("tests", "Test failover", "quick", "moonshot/kimi-k2.5", ["health"]), agent("verify", "Verify routing", "quick", "moonshot/kimi-k2.5", ["tests"])], "completed"],
    ["migrate legacy webhook parser", [agent("audit", "Audit parser", "deep-low", "qwen/qwen3-coder"), agent("migrate", "Migrate payload validation", "deep-low", "qwen/qwen3-coder", ["audit"]), { ...agent("review", "Review compatibility", "momus", "openai/gpt-5.6-sol", ["migrate"]), status: "failed", extra: { error: "Legacy signature fixture did not match." } }], "failed"],
  ]
  history.slice(0, scene === "workspace-sidebar" ? 3 : 4).forEach(([name, nodes, status, extra], index) => save(`demo-history-${index}`, name, nodes, status, 600000 * (index + 1), extra))
  store.close()
}

async function stopTerminal() {
  if (existsSync(join(sandbox, "pids.json"))) {
    const pids = JSON.parse(readFileSync(join(sandbox, "pids.json"), "utf8")) as { proxy: number; child: number }
    if (existsSync(join(sandbox, "control"))) {
      process.kill(pids.proxy, "SIGTERM")
      await waitFor(() => !existsSync(join(sandbox, "control")), "PTY child exit", 15000)
    }
    rmSync(join(sandbox, "pids.json"), { force: true })
  }
  const ownedGhostty = command("ps", ["-axo", "pid=,command="]).split("\n").filter((line) =>
    line.includes(`${ghostty}/Contents/MacOS/ghostty `) && line.includes(`--command=direct:/usr/bin/python3 ${join(sandbox, "proxy.py")}`))
  for (const line of ownedGhostty) {
    const pid = Number(line.trim().split(/\s+/, 1)[0])
    try { process.kill(pid, "SIGTERM") }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error }
  }
}
function isolatedDatabases() {
  const { child } = JSON.parse(readFileSync(join(sandbox, "pids.json"), "utf8")) as { child: number }
  const processes = command("ps", ["-axo", "pid=,ppid="]).trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number))
  const descendants = [child]
  for (const parent of descendants) for (const [pid, parentID] of processes) if (parentID === parent) descendants.push(pid)
  const files = spawnSync("lsof", ["-Fn", "-p", descendants.join(",")], { encoding: "utf8" })
  assert.ok(files.status === 0 || files.status === 1, files.stderr)
  const databases = [...new Set(files.stdout.split("\n").filter((line) => /^n.*\.db(?:-(?:wal|shm))?$/.test(line)).map((line) => line.slice(1)))]
  assert.ok(databases.length > 0, "No sandbox database handles found")
  assert.ok(databases.every((path) => path.startsWith(sandbox + "/")), `Database isolation failed: ${databases.join(", ")}`)
  return databases.map((path) => path.slice(sandbox.length + 1))
}
const receipts: unknown[] = []
let seeding: { kill: () => void; exited: Promise<number> } | undefined
let cleanupPromise: Promise<void> | undefined
function cleanup() {
  return cleanupPromise ??= (async () => {
    try {
      if (seeding) { seeding.kill(); await seeding.exited }
      await stopTerminal()
    } finally {
      mock.stop(true)
      json(join(evidence, "receipts.json"), { command: "bun run script/capture-readme-demos.ts " + args.join(" "), host: command(binary, ["--version"]).trim(), ghostty: command(join(ghostty, "Contents/MacOS/ghostty"), ["--version"]).split("\n")[0],
        builds: Object.fromEntries(["index.js", "tui.js"].map((name) => [name, createHash("sha256").update(readFileSync(join(root, "dist", name))).digest("hex")])), sandbox, captures: receipts, cleanup: "Owned processes stopped; sandbox removed" })
      rmSync(sandbox, { recursive: true, force: true })
    }
  })()
}
process.once("SIGINT", () => { void cleanup().finally(() => process.exit(130)) })
process.once("SIGTERM", () => { void cleanup().finally(() => process.exit(143)) })
try {
  for (const directory of [home, project, config, localPackage, env.IOLAUS_HOME]) mkdirSync(directory, { recursive: true })
  command("git", ["init", "-q", "-b", "main"], project)
  command("git", ["-c", "user.name=Demo", "-c", "user.email=demo@example.invalid", "commit", "--allow-empty", "-qm", "Demo fixture"], project)
  command("git", ["worktree", "add", "-q", "-b", "iolaus/settings-validation", worktree], project)
  symlinkSync(join(root, "dist"), join(localPackage, "dist"), "dir")
  json(join(localPackage, "package.json"), { name: "iolaus-readme-demo", type: "module", exports: { ".": "./dist/index.js", "./tui": "./dist/tui.js" } })
  json(join(env.IOLAUS_HOME, "iolaus.json"), { enabled: true, mcps: [], gh: false, verify: false, models: { agents: { sisyphus: "openai/gpt-5.5" } } })
  json(join(config, "opencode.json"), { plugins: [{ package: join(root, "dist") }], model: "openai/gpt-5.5", permissions: [{ action: "*", resource: "*", effect: "allow" }],
    provider: { openai: { options: { apiKey: "demo-local-only", baseURL: `http://127.0.0.1:${mock.port}/v1` }, models: { "gpt-5.5": { tool_call: true, limit: { context: 200000, output: 8192 } } } } } })
  writeFileSync(join(sandbox, "proxy.py"), proxy)
  writeFileSync(join(sandbox, "window.swift"), swift)
  command("swiftc", [join(sandbox, "window.swift"), "-o", join(sandbox, "window")])
  command(join(sandbox, "window"), ["--check-unlocked"])
  for (const [sessionID, title, prompt] of [[owner, "Settings validation and auth guards", "Run /ultrawork heavy to add settings validation and auth guards. Keep changes isolated and wait for my approval."], [child, "Implement validation rules", "Summarize the implementation of settings validation and auth guards."]]) {
    const process = Bun.spawn([binary, "run", "--standalone", "--agent", "sisyphus", "--session", sessionID, "--title", title, "--format", "json", prompt], { cwd: sessionID === child ? worktree : project, env, stdout: "pipe", stderr: "pipe" })
    seeding = process
    const [stdout, stderr, status] = await Promise.all([new Response(process.stdout).text(), new Response(process.stderr).text(), process.exited])
    seeding = undefined
    writeFileSync(join(sandbox, `${sessionID}.log`), stdout + stderr)
    assert.equal(status, 0, stdout + stderr)
  }
  for (const theme of themes) for (const scene of selectedScenes) {
    console.log(`Capturing ${scene} (${theme})`)
    seed(scene)
    rmSync(trace, { force: true })
    json(join(config, "cli.json"), { plugins: [localPackage], theme: { name: "opencode", mode: theme }, animations: false, highlights: false, terminal: { title: false }, attention: { notifications: false, sound: false }, session: { sidebar: scene === "workspace-composer" ? "hide" : "auto", tps: false }, tabs: { mode: "off" } })
    json(join(sandbox, "launch.json"), { env, cwd: project, argv: [binary, "--standalone", "--session", owner] })
    const title = `IOLAUS_DEMO_${process.pid}_${scene}_${theme}`
    const rows = scene === "workspace-composer" ? 34 : scene === "review-gate" ? 56 : 45
    const columns = scene === "workspace-composer" ? 150 : 160
    command(join(sandbox, "window"), ["--check-unlocked"])
    command("open", ["-na", ghostty, "--args", "--config-default-files=false", "--font-family=Maple Mono NF CN", "--font-style=Medium", `--font-size=${scene === "review-gate" ? 12 : 14}`,
      `--window-width=${columns}`, `--window-height=${rows}`,
      "--window-padding-x=6", "--window-padding-y=4", "--macos-titlebar-style=hidden", `--title=${title}`, `--window-theme=${theme}`,
      `--background=${theme === "dark" ? "#080808" : "#ffffff"}`, "--confirm-close-surface=false", "--quit-after-last-window-closed=true", "--shell-integration=none",
      `--command=direct:/usr/bin/python3 ${join(sandbox, "proxy.py")}`])
    await waitFor(() => existsSync(trace) && readFileSync(trace, "utf8").includes("iolaus.tui.loaded") && existsSync(join(sandbox, "control")), "Iolaus TUI load")
    if (scene !== "workspace-composer") await waitFor(() => readFileSync(trace, "utf8").includes("iolaus.tui.sidebar.mounted"), "sidebar mount")
    await sleep(2500)
    const keys = async (text: string) => {
      command("python3", ["-c", "import socket,sys; connection=socket.socket(socket.AF_UNIX); connection.connect('control'); connection.sendall(bytes.fromhex(sys.argv[1])); connection.close()", Buffer.from(text).toString("hex")])
      await sleep(1600)
    }
    if (scene === "flow-graph-details" || scene === "all-flows" || scene === "review-gate") {
      await keys("\x18d")
      if (scene === "all-flows") await keys("\x7f")
      else {
        if (scene === "flow-graph-details") { await keys("k"); await keys("k"); await keys("k") }
        await keys("d")
      }
    }
    const windows = JSON.parse(command(join(sandbox, "window"), [title])) as Array<{ kCGWindowNumber: number; kCGWindowOwnerPID: number }>
    assert.equal(windows.length, 1, `Expected exactly one owned window: ${JSON.stringify(windows)}`)
    const file = join(assets, `${scene}-${theme}.png`)
    command("screencapture", ["-l", String(windows[0].kCGWindowNumber), "-o", "-x", file])
    const png = readFileSync(file)
    const output = readFileSync(join(sandbox, "terminal.bin")), input = readFileSync(join(sandbox, "terminal-input.bin"))
    assert.ok(output.includes(Buffer.from("\x1b_G")), "No native Kitty graphics were emitted")
    const dimensions = JSON.parse(readFileSync(join(sandbox, "dimensions.json"), "utf8")) as number[]
    assert.equal(dimensions[0], rows, "Display is too short for the requested terminal size")
    assert.ok(dimensions[1] >= columns && dimensions[1] <= columns + 1, "Display cannot fit the requested terminal width")
    const receipt = { scene, theme, file: file.slice(root.length + 1), width: png.readUInt32BE(16), height: png.readUInt32BE(20), bytes: statSync(file).size,
      sha256: createHash("sha256").update(png).digest("hex"), kittyGraphics: true, pixelSizeReply: /\x1b\[4;\d+;\d+t/.exec(input.toString())?.[0], dimensions, databases: isolatedDatabases(), windowID: windows[0].kCGWindowNumber }
    receipts.push(receipt)
    console.log(JSON.stringify(receipt))
    writeFileSync(join(evidence, `${scene}-${theme}.trace.ndjson`), readFileSync(trace))
    await stopTerminal()
  }
} catch (error) {
  for (const name of ["trace.ndjson", "terminal.bin", "dimensions.json"]) {
    if (existsSync(join(sandbox, name))) writeFileSync(join(evidence, `failure-${name}`), readFileSync(join(sandbox, name)))
  }
  throw error
} finally {
  await cleanup()
}
