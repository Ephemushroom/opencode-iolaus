import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const evidence = dirname(fileURLToPath(import.meta.url))
const root = resolve(evidence, "../../..")
const load = (path) => JSON.parse(readFileSync(join(evidence, path), "utf8"))
const flow = load("flow-efficiency/receipt.json")
const homeRepo = load("home-repo/receipt.json")
const prompts = load("prompt-lanes/receipt.json")
const hostState = load("flow-efficiency/host-state.json")
const buildHash = createHash("sha256").update(readFileSync(join(root, "dist/index.js"))).digest("hex")
assert.equal(flow.verdict, "PASS")
assert.equal(homeRepo.verdict, "PASS")
assert.equal(prompts.failed, 0)
assert.equal(buildHash, flow.pluginSha256)
assert.equal(buildHash, prompts.buildSHA256)
assert.ok(Object.values(flow.cleanup).every(Boolean))
assert.ok(Object.values(homeRepo.isolation).every(Boolean))
assert.ok(prompts.hostStateUnchanged && prompts.sandboxRemoved && prompts.mockClosed)

const processes = execFileSync("ps", ["eww", "-axo", "pid=,command="], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 })
const sandboxProcesses = processes.split("\n").filter((line) => line.includes(`TMPDIR=${evidence}/`) && line.includes("OPENCODE_TEST_HOME="))
assert.deepEqual(sandboxProcesses, [])
const files = spawnSync("lsof", ["-Fn", "+D", evidence], { encoding: "utf8" })
assert.ok(files.status === 0 || files.status === 1)
const openFiles = files.stdout.split("\n").filter((line) => line.startsWith("n") && line.slice(1).startsWith(`${evidence}/`))
assert.deepEqual(openFiles, [])
const sandboxDirectories = ["flow-efficiency", "home-repo", "tmp"].flatMap((directory) =>
  readdirSync(join(evidence, directory), { withFileTypes: true }).filter((entry) => entry.isDirectory() && /^(sandbox-|iolaus-prompt-qa-)/.test(entry.name)).map((entry) => join(directory, entry.name)))
assert.deepEqual(sandboxDirectories, [])

const hostDatabase = join(homedir(), ".local/share/opencode/opencode.db")
const query = (sql) => execFileSync("sqlite3", ["-readonly", hostDatabase, sql], { encoding: "utf8" }).trim()
const tables = existsSync(hostDatabase) ? query("SELECT name FROM sqlite_master WHERE type='table'").split("\n") : []
const sandboxSessionCounts = Object.fromEntries(["session", "session_v2"].map((table) => [table,
  tables.includes(table) ? Number(query(`SELECT count(*) FROM ${table} WHERE directory LIKE '${evidence.replaceAll("'", "''")}/%'`)) : "absent"]))
assert.ok(Object.values(sandboxSessionCounts).every((count) => count === 0 || count === "absent"))
const receipt = { verdict: "PASS", buildHash, checks: { flow: flow.checks.length, homeRepo: homeRepo.results.length, promptLanes: prompts.passed },
  hostConfigUnchanged: flow.cleanup.hostConfigUnchanged, hostHashChanges: hostState.changed, sandboxSessionCounts,
  qaSandboxProcesses: sandboxProcesses.length, openEvidenceFiles: openFiles.length, remainingSandboxDirectories: sandboxDirectories.length,
  limitation: "Active user sessions can change host WAL bytes; database routing and absence of QA sessions, not bytewise WAL immutability, establish QA isolation." }
writeFileSync(join(evidence, "live-qa-audit.json"), JSON.stringify(receipt, null, 2) + "\n")
console.log(JSON.stringify(receipt, null, 2))
