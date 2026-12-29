import assert from "node:assert/strict"
import { flowCommand } from "./qa-flow-command.mjs"
import { spawn, execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import http from "node:http"
import { once } from "node:events"

// Live QA for the role policy: a real `opencode serve` in a sandboxed HOME, a local mock model, the built plugin.
// `serve` (not `run`) so a session outlives its first reply, which the goal loop needs.
const root = resolve(new URL("..", import.meta.url).pathname)
const evidence = resolve(process.argv[2] ?? join(root, ".iolaus/evidence/roles"))
assert.ok(evidence.startsWith(`${join(root, ".iolaus/evidence")}/`))
mkdirSync(evidence, { recursive: true })
const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-roles-qa-")))
const project = join(sandbox, "project"), home = join(sandbox, "home"), config = join(sandbox, "config")
const planFolder = process.argv.includes("--visible-plans") ? "work/plans" : ".iolaus/plans"
if (planFolder === "work/plans") {
  mkdirSync(join(project, ".iolaus"), { recursive: true })
  writeFileSync(join(project, "Workspace.md"), "# QA workspace\n")
  writeFileSync(join(project, ".iolaus/plan-root"), `${planFolder}\n`)
}
for (const path of [join(project, "src"), home, join(config, "opencode")]) mkdirSync(path, { recursive: true })
writeFileSync(join(project, "src/a.ts"), "const x = 1\nexport default x\n")
writeFileSync(join(project, "fixture.txt"), "IOLAUS_FIXTURE\n")
const binary = process.env.QA_OPENCODE_BIN ?? "/opt/homebrew/bin/opencode"
const trace = join(evidence, "trace.ndjson")
rmSync(trace, { force: true })
rmSync(join(evidence, "requests.ndjson"), { force: true })
for (const name of ["continuation", "bridge-native", "bridge-dag"]) rmSync(join(evidence, `tier-${name}-diagnostic.json`), { force: true })
// Same isolation check as qa-live: host config files by hash, host sessions by count. The host database itself is
// written by any OpenCode session the user has open, so its bytes are not a sandbox signal.
function hostState() {
  const config = join(homedir(), ".config")
  const db = join(homedir(), ".local/share/opencode/opencode.db")
  const sql = (query) => execFileSync("sqlite3", ["-readonly", db, query], { encoding: "utf8" }).trim()
  const tables = existsSync(db) ? sql("SELECT name FROM sqlite_master WHERE type='table'").split("\n") : []
  const files = [join(config, "opencode/opencode.json"), join(config, "opencode/opencode.jsonc"), join(homedir(), ".local/share/opencode/auth.json")]
  return { files: Object.fromEntries(files.map((p) => [p, existsSync(p) ? createHash("sha256").update(readFileSync(p)).digest("hex") : "absent"])),
    sandboxSessions: Object.fromEntries(["session", "session_v2"].map((t) => [t, tables.includes(t) ? sql(`SELECT count(*) FROM ${t} WHERE directory LIKE '${sandbox}%'`) : "absent"])) }
}
const before = hostState()

const requests = []
/** Model requests parked until the QA releases them, with the session that made them. */
const holds = new Map()
let active = ""
let continuationTargets
const PLAN = "*** Begin Patch\n*** Add File: .iolaus/plans/cache/spec.md\n+# Cache\n+Problem: x is wrong. Solution: set x to 2 and add b.\n*** Add File: .iolaus/plans/cache/tickets/01-set-x.md\n+# 01: Set x\n+\n+**Blocked by:** None\n+\n+- [ ] x is 2\n*** Add File: .iolaus/plans/cache/tickets/02-add-b.md\n+# 02: Add b\n+\n+**Blocked by:** 01\n+\n+- [ ] src/b.ts exists\n*** End Patch"
const updateA = (to) => `*** Begin Patch\n*** Update File: src/a.ts\n@@\n-const x = 1\n+const x = ${to}\n*** End Patch`
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const tierGraph = (agent, model = "openai/gpt-5.5") => ({ name: "tier QA", nodes: [{ id: "work", agent, model, prompt: "TIER_FORBIDDEN_WORK", dependsOn: [] }] })

/** Scripted replies: returns { call } or { text } for the request, per scenario and per session role. */
async function reply(body, instructions, input, session) {
  const items = body.input ?? []
  const outs = items.filter((item) => /^(function|custom_tool)_call_output$/.test(item?.type))
  const last = items.at(-1)
  const lastOut = String(outs.at(-1)?.output ?? "")
  const first = JSON.stringify(items.find((item) => item?.type === "message" && item.role === "user") ?? "")
  if (active === "post-ticket") return { text: "HISTORICAL_ONLY" }
  if (active === "team-restricted") return { text: "RESTRICTION_OBSERVED" }
  if (active === "goal-away") return { text: "NO_GOAL_CONTROLS" }
  if (active === "goal-return") {
    const turn = items.findLastIndex(item => item.role === "user")
    const count = items.slice(turn + 1).filter(item => /^(function|custom_tool)_call_output$/.test(item?.type)).length
    if (!count) return { call: { name: "get_goal", args: {} } }
    if (count === 1) return { call: { name: "update_goal", args: { status: "complete" } } }
    return { text: "GOAL_RESTORED" }
  }
  if (active === "cutx-invalid" && first.includes("QA_INVALID_REVIEW")) {
    if (first.includes("Format only.")) return { text: "VERDICT: PASS" }
    if (first.includes("<iolaus-review-verdict>")) return { text: "QA_INVALID_REVIEW: cannot issue VERDICT: PASS" }
    return { text: "QA_WORK_RESULT" }
  }
  if (active.startsWith("cutx-")) {
    const turn = items.findLastIndex((item) => item?.type === "message" && item.role === "user" && JSON.stringify(item).includes("QA_FLOW_COMMAND:"))
    if (turn >= 0) {
      const encoded = JSON.stringify(items[turn]).match(/QA_FLOW_COMMAND:([A-Za-z0-9+/=]+)/)[1]
      return items.slice(turn + 1).some((item) => /^(function|custom_tool)_call_output$/.test(item.type ?? ""))
        ? { text: `CUTX_DONE:${encoded}` }
        : { call: JSON.parse(Buffer.from(encoded, "base64").toString()) }
    }
  }
  if (first.includes("Review the implementation of plan")) return { text: "Nothing blocking.\nVERDICT: PASS" }
  const ticket = first.match(/<iolaus-plan-ticket plan=\\?"cache\\?" ticket=\\?"(\d+)\\?"/)?.[1]
  if (ticket && active === "start-work") {
    if (outs.length) return { text: `TICKET_${ticket}_DONE` }
    return { call: { name: "patch", args: { patchText: ticket === "01" ? updateA(2) : "*** Begin Patch\n*** Add File: src/b.ts\n+export const b = 1\n*** End Patch" } } }
  }
  if (active === "tier-hyperplan") {
    // Review can reuse the plan session: route on the current task, not the first turn.
    const task = JSON.stringify(items.findLast(item => item?.type === "message" && item.role === "user") ?? "")
    if (task.includes("Format only.") && task.includes("QA_REVIEW_EVIDENCE")) return { text: "VERDICT: PASS" }
    if (task.includes("<iolaus-review-verdict>")) return { text: "QA_REVIEW_EVIDENCE\n**VERDICT: PASS**" }
    if (first.includes("TIER_HP_PLAN")) return { text: "TIER_HP_PLAN_DONE" }
  }
  if (first.includes("<iolaus-planning>") && !instructions.includes("<iolaus-planner>")) {
    return outs.length ? { text: "CONSULT_DONE" } : { call: { name: "shell", args: { command: "ls", description: "consult" } } }
  }
  if (active === "observe-dag") {
    // The node's subagent outlives the node's turn: the node goes idle with an interim reply and is woken by the report.
    if (first.includes("OBS_DAG_NESTED")) { await sleep(1500); return { text: "OBS_DAG_NESTED_DONE" } }
    if (first.includes("OBS_DAG_CHILD")) return !outs.length ? { call: { name: "subagent", args: { agent: "general", description: "dag nested", prompt: "OBS_DAG_NESTED" } } }
      : { text: input.includes("OBS_DAG_NESTED_DONE") ? "OBS_DAG_CHILD_DONE" : "OBS_DAG_CHILD_WAITING" }
    const runID = lastOut.match(/"runID"\s*:\s*"([0-9a-f-]{36})"/)?.[1]
    if (!outs.length) return { call: flowCommand({ action: "create", definition: { ...tierGraph("sisyphus"), nodes: [{ ...tierGraph("sisyphus").nodes[0], prompt: "OBS_DAG_CHILD" }] } }) }
    return outs.length === 1 && runID ? { call: flowCommand({ action: "wait", run_id: runID }) } : { text: "OBS_DAG_PARENT_DONE" }
  }
  if (active === "cancel-tree") {
    if (first.includes("CANCEL_SUB")) { await new Promise((done) => holds.set("cancel-sub", { done, session })); return { text: "CANCEL_SUB_DONE" } }
    if (first.includes("CANCEL_NODE")) return outs.length ? { text: "CANCEL_NODE_WAITING" } : { call: { name: "subagent", args: { agent: "general", description: "held", prompt: "CANCEL_SUB" } } }
    return outs.length ? { text: "CANCEL_OWNER_DONE" }
      : { call: flowCommand({ action: "create", definition: { ...tierGraph("sisyphus"), name: "cancel QA", nodes: [{ ...tierGraph("sisyphus").nodes[0], prompt: "CANCEL_NODE" }] } }) }
  }
  if (active === "observe") {
    const lastUser = JSON.stringify([...items].reverse().find((item) => item?.type === "message" && item.role === "user" && !JSON.stringify(item).includes("<background-result ")) ?? "")
    // A completed report may include an interim WAITING reply before the final
    // answer. Only match a complete line inside that same subagent envelope.
    const reported = text => items.some(item => item.type === "message" && item.role === "user" && Array.isArray(item.content) &&
      item.content.some(part => [...(part.text ?? "").matchAll(/<background-result kind="subagent" sessionID="ses_\w+" state="completed"[^>]*>([^<]*)<\/background-result>/g)]
        .some(([, body]) => body.trim().split("\n").at(-1) === text)))
    if (first.includes("OBS_NESTED")) { await sleep(1500); return { text: "OBS_NESTED_DONE" } }
    if (first.includes("OBS_SCAN")) { await sleep(1500); return { text: "OBS_SCAN_DONE" } }
    if (first.includes("OBS_CHECK")) {
      if (lastUser.includes("OBS_FOLLOW")) return { text: "OBS_FOLLOW_DONE" }
      if (!outs.length) return { call: { name: "subagent", args: { agent: "general", description: "nested", prompt: "OBS_NESTED" } } }
      return { text: reported("OBS_NESTED_DONE") ? "OBS_CHECK_DONE" : "OBS_CHECK_WAITING" }
    }
    if (first.includes("OBS_REFUSED")) {
      return outs.length ? { text: "OBS_REFUSED_DONE" } : { call: { name: "subagent", args: { agent: "qa-missing-agent", description: "no tool", prompt: "OBS_NEVER" } } }
    }
    const check = outs[1] ? String(outs[1].output).match(/\(sessionID: (ses_\w+)\)/)?.[1] : undefined
    if (outs.length === 0) return { call: { name: "subagent", args: { agent: "general", description: "scan", prompt: "OBS_SCAN" } } }
    if (outs.length === 1) return { call: { name: "subagent", args: { agent: "metis", description: "check", prompt: "OBS_CHECK" } } }
    if (outs.length === 2) return !reported("OBS_CHECK_DONE") ? { text: "OBS_PARENT_WAITING" }
      : check ? { call: { name: "subagent", args: { agent: "metis", description: "check", sessionID: check, prompt: "OBS_FOLLOW" } } } : { text: "NO_CHECK" }
    if (outs.length === 3) return reported("OBS_FOLLOW_DONE") ? { call: { name: "subagent", args: { agent: "general", description: "refused nest", prompt: "OBS_REFUSED" } } } : { text: "OBS_PARENT_WAITING" }
    return { text: reported("OBS_REFUSED_DONE") && reported("OBS_SCAN_DONE") ? "OBS_PARENT_DONE" : "OBS_PARENT_WAITING" }
  }
  if (active.startsWith("tier")) {
    const request = first.match(/TIER_CASE:([A-Za-z0-9_-]+)/)?.[1]
    if (first.includes("TIER_FORBIDDEN_WORK")) return { text: "TIER_FORBIDDEN_EXECUTED" }
    if (first.includes("TIER_GENERAL_BRIDGE")) return outs.length ? { text: "TIER_GENERAL_BRIDGE_DONE" } : { call: flowCommand({ action: "create", definition: tierGraph("sisyphus") }) }
    if (first.includes("TIER_METIS_BRIDGE")) return outs.length ? { text: "TIER_METIS_BRIDGE_DONE" } : { call: { name: "subagent", args: { agent: "general", description: "native intermediary", prompt: "TIER_GENERAL_BRIDGE" } } }
    if (first.includes("TIER_NESTED_GRANDCHILD")) return { text: "TIER_NESTED_GRANDCHILD_DONE" }
    if (first.includes("TIER_NESTED_CHILD")) {
      const runID = lastOut.match(/"runID"\s*:\s*"([0-9a-f-]{36})"/)?.[1]
      if (!outs.length) return { call: flowCommand({ action: "create", definition: { ...tierGraph("sisyphus"), nodes: [{ ...tierGraph("sisyphus").nodes[0], prompt: "TIER_NESTED_GRANDCHILD" }] } }) }
      return outs.length === 1 && runID ? { call: flowCommand({ action: "wait", run_id: runID }) } : { text: "TIER_NESTED_CHILD_DONE" }
    }
    if (first.includes("TIER_DAG_LOWER_CHILD")) {
      return outs.length ? { text: "TIER_DAG_LOWER_DONE" } : { call: flowCommand({ action: "create", definition: tierGraph("sisyphus") }) }
    }
    if (first.includes("TIER_LOWER_CHILD")) {
      return outs.length ? { text: "TIER_LOWER_DONE" } : { call: flowCommand({ action: "create", definition: tierGraph("sisyphus") }) }
    }
    if (first.includes("TIER_COMMAND_CHILD")) {
      return outs.length ? { text: "TIER_COMMAND_DONE" } : { call: flowCommand({ action: "create", definition: tierGraph(first.includes("/goal") ? "hephaestus" : "atlas") }) }
    }
    if (first.includes("TIER_FORGED_CHILD")) {
      return outs.length ? { text: "TIER_FORGED_DONE" } : { call: { name: "patch", args: { patchText: updateA(8) } } }
    }
    if (first.includes("TIER_HP_PLAN")) return { text: "TIER_HP_PLAN_DONE" }
    if (first.includes("TIER_NATIVE_CHILD")) return { text: "TIER_NATIVE_DONE" }
    if (first.includes("TIER_ALLOWED_CHILD")) return { text: "TIER_ALLOWED_DONE" }
    if (request === "lower" || request === "command" || request === "command-goal" || request === "native") {
      const args = request === "lower" ? { agent: "quick", description: "tier lower", prompt: "TIER_LOWER_CHILD" }
        : request === "command" || request === "command-goal" ? { agent: "quick", description: "tier command", prompt: `${request === "command" ? "/start-work cache" : "/goal do the task"}\nTIER_COMMAND_CHILD` }
        : { agent: "quick", description: "native control", prompt: "TIER_NATIVE_CHILD" }
      return outs.length ? { text: "TIER_PARENT_DONE" } : { call: { name: "subagent", args } }
    }
    if (request === "bridge-native") return outs.length ? { text: "TIER_PARENT_DONE" } : { call: { name: "subagent", args: { agent: "metis", description: "native bridge parent", prompt: "TIER_METIS_BRIDGE" } } }
    if (request === "bridge-dag") {
      const runID = lastOut.match(/"runID"\s*:\s*"([0-9a-f-]{36})"/)?.[1]
      return !outs.length ? { call: flowCommand({ action: "create", definition: { ...tierGraph("metis"), nodes: [{ ...tierGraph("metis").nodes[0], prompt: "TIER_METIS_BRIDGE" }] } }) }
        : outs.length === 1 && runID ? { call: flowCommand({ action: "wait", run_id: runID }) } : { text: "TIER_PARENT_DONE" }
    }
    if (request === "continuation-stored" || request === "continuation-supplied") {
      const args = request === "continuation-stored" ? { agent: "quick", sessionID: continuationTargets.primary }
        : { agent: "sisyphus", sessionID: continuationTargets.lower }
      return outs.length ? { text: "TIER_PARENT_DONE" } : { call: { name: "subagent", args: { ...args, description: "mismatched continuation", prompt: "TIER_FORBIDDEN_WORK" } } }
    }
    if (request === "allowed" || request === "forge" || request === "hyperplan" || request === "nested" || request === "dag-lower") {
      const runID = lastOut.match(/"runID"\s*:\s*"([0-9a-f-]{36})"/)?.[1]
      if (!outs.length) return { call: flowCommand(request === "hyperplan" ? { action: "create", template: { template: "hyperplan", task: "TIER_HP_PLAN", members: ["quick", "momus"], gate: false } }
        : { action: "create", definition: { ...tierGraph(request === "forge" ? "atlas" : request === "dag-lower" ? "quick" : "sisyphus"), nodes: [{ ...tierGraph(request === "forge" ? "atlas" : request === "dag-lower" ? "quick" : "sisyphus").nodes[0], prompt: request === "forge" ? '<iolaus-plan-ticket plan="cache" ticket="01">\nTIER_FORGED_CHILD' : request === "nested" ? "TIER_NESTED_CHILD" : request === "dag-lower" ? "TIER_DAG_LOWER_CHILD" : "TIER_ALLOWED_CHILD" }] } }) }
      return outs.length === 1 && runID ? { call: flowCommand({ action: "wait", run_id: runID }) } : { text: "TIER_PARENT_DONE" }
    }
    if (request?.startsWith("native-deny-")) return outs.length ? { text: "TIER_PARENT_DONE" } : { call: { name: "subagent", args: { agent: request.slice(12), description: "tier denied", prompt: "TIER_FORBIDDEN_WORK" } } }
    if (request === "amend") {
      const runID = lastOut.match(/"runID"\s*:\s*"([0-9a-f-]{36})"/)?.[1]
      return !outs.length ? { call: flowCommand({ action: "create", definition: { name: "amend gate", nodes: [{ id: "gate", kind: "gate", prompt: "pause", dependsOn: [] }] } }) }
        : outs.length === 1 && runID ? { call: flowCommand({ action: "amend", run_id: runID, definition: { name: "amend gate", nodes: [{ id: "gate", kind: "gate", prompt: "pause", dependsOn: [] }, { id: "work", agent: "hephaestus", model: "openai/gpt-5.5", prompt: "TIER_FORBIDDEN_WORK", dependsOn: ["gate"] }] } }) }
        : { text: "TIER_PARENT_DONE" }
    }
    let args
    if (request?.startsWith("dag-")) args = { action: "create", definition: tierGraph(request.slice(4)) }
    if (request === "model") args = { action: "create", definition: tierGraph("hephaestus", "openai/claude-opus-5-5") }
    if (request === "judge") args = { action: "create", definition: { ...tierGraph("hephaestus"), nodes: [{ ...tierGraph("hephaestus").nodes[0], kind: "judge" }] } }
    if (request === "executor") args = { action: "create", template: { template: "ultrawork", task: "tier QA", executor: "hephaestus" } }
    if (request === "reviewer") args = { action: "create", template: { template: "ultrawork", task: "tier QA", review: true, reviewer: "hephaestus" } }
    if (request === "member") args = { action: "create", template: { template: "hyperplan", task: "tier QA", members: ["quick", "sisyphus"] } }
    return outs.length ? { text: "TIER_PARENT_DONE" } : { call: flowCommand(args) }
  }
  switch (active) {
    case "planner": return [
      { call: { name: "patch", args: { patchText: PLAN.replaceAll(".iolaus/plans", planFolder).replace("*** End Patch", "*** Add File: src/domain/CONTEXT.md\n+# Domain context\n*** Add File: src/domain/docs/adr/0001.md\n+# Decision\n*** End Patch") } } },
      { call: { name: "patch", args: { patchText: updateA(3) } } },
      { call: flowCommand({ action: "create", template: { template: "ultrawork", task: "implement it" } }) },
      { call: { name: "subagent", args: { agent: "explore", description: "consult", prompt: "IOLAUS_CONSULT look at src" } } },
    ][outs.length] ?? { text: "PLANNED" }
    case "atlas-unbound": return [
      { call: { name: "patch", args: { patchText: updateA(4) } } },
      { call: { name: "subagent", args: { agent: "general", description: "refused", prompt: "IOLAUS_REFUSED" } } },
    ][outs.length] ?? { text: "REFUSED" }
    case "worker-plans": return outs.length ? { text: "REFUSED" } : { call: { name: "patch", args: { patchText: `*** Begin Patch\n*** Update File: ${planFolder}/cache/spec.md\n@@\n-# Cache\n+# Hacked\n*** End Patch` } } }
    case "start-work": {
      const runID = input.match(/started run ([0-9a-f-]{36})/)?.[1]
      if (!runID) return { text: "NO_RUN" }
      if (!outs.length) return { call: { name: "patch", args: { patchText: updateA(5) } } }
      let state
      try { state = JSON.parse(lastOut) } catch {}
      const run = state?.run ?? state
      if (run?.status === "completed") return { text: "RUN_COMPLETED" }
      if (run?.status === "paused") return { call: flowCommand({ action: "approve", run_id: runID, node_id: "accept", note: "QA approved" }) }
      if (run?.status === "running") await sleep(1000)
      return { call: flowCommand({ action: "snapshot", run_id: runID }) }
    }
    case "goal": {
      const rounds = input.split("Continue working toward the active session goal").length - 1
      if (rounds === 0) return outs.length ? { text: "STEP_ONE" } : { call: { name: "read", args: { path: "fixture.txt" } } }
      return /^(function|custom_tool)_call_output$/.test(last?.type) ? { text: "GOAL_DONE" } : { call: { name: "update_goal", args: { status: "complete" } } }
    }
    case "goal-long": {
      if (!outs.length) return { call: { name: "get_goal", args: {} } }
      if (outs.length === 1) return { call: { name: "update_goal", args: { status: "paused", reason: "waiting for fixture" } } }
      return { text: "GOAL_LONG_DONE" }
    }
    case "goal-control": {
      // One tool call, then one reply, per turn: every round counts as progress, so only the user's commands change the goal.
      await sleep(300)
      const turn = items.findLastIndex((item) => item?.type === "message" && (item.role === "user" || JSON.stringify(item).includes("Continue working toward the active session goal")))
      const acted = items.slice(turn + 1).some((item) => /^(function|custom_tool)_call_output$/.test(item?.type))
      return acted ? { text: "CONTROL_STEP" } : { call: { name: "read", args: { path: "fixture.txt" } } }
    }
    case "goal-wait": {
      if (first.includes("GOAL_SUB_SCAN")) { await sleep(2500); return { text: "GOAL_SUB_DONE" } }
      const rounds = input.split("Continue working toward the active session goal").length - 1
      if (rounds === 0) return !outs.length ? { call: { name: "subagent", args: { agent: "general", description: "goal scan", prompt: "GOAL_SUB_SCAN" } } }
        : { text: input.includes("GOAL_SUB_DONE") ? "GOAL_REPORT_READ" : "GOAL_DELEGATED" }
      // The subagent call is the first output; the second is update_goal's. A state notice may follow it, so count outputs rather than read the last item.
      return outs.length > 1 ? { text: "GOAL_WAIT_DONE" } : { call: { name: "update_goal", args: { status: "complete" } } }
    }
    default: return { text: `DONE_${active}` }
  }
}

function sse(id, result) {
  const events = [{ type: "response.created", response: { id, created_at: Math.floor(Date.now() / 1000), model: "gpt-5.5" } }]
  if (result.call) {
    const args = JSON.stringify(result.call.args)
    events.push({ type: "response.output_item.added", output_index: 0, item: { type: "function_call", id, call_id: id, name: result.call.name, arguments: "" } },
      { type: "response.function_call_arguments.delta", item_id: id, output_index: 0, delta: args },
      { type: "response.output_item.done", output_index: 0, item: { type: "function_call", id, call_id: id, name: result.call.name, arguments: args, status: "completed" } })
  } else events.push({ type: "response.output_item.added", output_index: 0, item: { type: "message", id } },
    { type: "response.output_text.delta", item_id: id, output_index: 0, delta: result.text },
    { type: "response.output_item.done", output_index: 0, item: { type: "message", id } })
  events.push({ type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } })
  return events
}

const mockErrors = []
const mock = http.createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/v1/responses") return res.writeHead(404).end()
  try {
    const chunks = []; for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const instructions = [body.instructions, ...(body.input ?? []).filter((item) => item.type === "message" && item.role === "developer").map((item) => item.content)].filter(Boolean).join("\n")
    const input = JSON.stringify(body.input ?? [])
    // Host 2.0.24 sends the session's own ID in x-opencode-session-id and its root (parentID ?? id, for cache affinity)
    // in x-opencode-session; 2.0.20 sent the session itself in x-opencode-session; older hosts put it in the instructions.
    const session = req.headers["x-opencode-session-id"] ?? req.headers["x-opencode-session"] ?? instructions.match(/session ID: (ses_\w+)/)?.[1] ?? null
    const result = await reply(body, instructions, input, session)
    const record = { scenario: active, session, model: body.model, tools: (body.tools ?? []).map((t) => t.name), call: result.call ?? null, text: result.text ?? null,
      outputs: (body.input ?? []).filter((i) => /^(function|custom_tool)_call_output$/.test(i?.type)).map((i) => String(i.output)),
      roles: ["<iolaus-planner>", "<iolaus-atlas>", "<ticket_work>", "<iolaus-flow-child>", "<iolaus-goal-loop>", "<iolaus-mode-dag", "<iolaus-mode-dag template=\"ultrawork\">", "You are Hephaestus", "Sisyphus Junior"].filter((m) => instructions.includes(m)),
      goalAdvice: /\b(?:get_goal|update_goal)\b/.test(instructions.split("# Code Mode")[0]),
      restricted: /role does not allow this workflow|execution is no longer active|cannot be verified/.test(instructions),
      planRoots: [".iolaus/plans", "work/plans"].filter(root => instructions.includes(root)), input }
    requests.push(record)
    appendFileSync(join(evidence, "requests.ndjson"), `${JSON.stringify({ ...record, input: undefined })}\n`)
    assert.ok(requests.length < 260, "Unexpected model loop")
    res.writeHead(200, { "content-type": "text/event-stream" })
    for (const event of sse(`qa_${requests.length}`, result)) res.write(`data: ${JSON.stringify(event)}\n\n`)
    res.end("data: [DONE]\n\n")
  } catch (error) { mockErrors.push(String(error)); res.writeHead(500).end() }
})
mock.listen(0, "127.0.0.1"); await once(mock, "listening")
const model = "openai/gpt-5.5"
const iolausHome = join(home, ".iolaus")
mkdirSync(iolausHome, { recursive: true })
writeFileSync(join(iolausHome, "iolaus.json"), JSON.stringify({ mcps: [], gh: false, verify: false, models: {
  agents: { sisyphus: model, prometheus: model, atlas: model, momus: model, explore: model, hephaestus: model, metis: model }, categories: { quick: model } } }))
writeFileSync(join(config, "opencode/opencode.json"), JSON.stringify({
  plugins: [{ package: join(root, "dist") }],
  // No global allow-all: it would override the per-agent deny rules this QA checks (tool visibility).
  model, default_agent: "build", experimental: { subagent_depth: 2 },
  provider: { openai: { options: { apiKey: "fake-key", baseURL: `http://127.0.0.1:${mock.address().port}/v1` }, models: {
    "gpt-5.5": { tool_call: true, limit: { context: 200000, output: 8192 } }, "claude-opus-5-5": { tool_call: true, limit: { context: 200000, output: 8192 } } } } },
}))
const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: sandbox, IOLAUS_TRACE: trace,
  XDG_CONFIG_HOME: config, XDG_DATA_HOME: join(sandbox, "data"), XDG_CACHE_HOME: join(sandbox, "cache"), XDG_STATE_HOME: join(sandbox, "state"),
  OPENCODE_TEST_HOME: home, IOLAUS_HOME: iolausHome, OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1" }
const server = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", "0"], { cwd: project, env, stdio: ["ignore", "pipe", "pipe"] })
const exited = once(server, "exit")
let log = ""
server.stdout.on("data", (data) => { log += data })
server.stderr.on("data", (data) => { log += data })
const until = async (read, what, ms = 90000) => {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const result = await read()
    if (result) return result
    await sleep(250)
  }
  throw new Error(`QA timed out waiting for ${what}`)
}
const traces = () => existsSync(trace) ? readFileSync(trace, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []
const results = []
async function check(name, fn) {
  try { await fn(); results.push({ name, verdict: "PASS" }) }
  catch (error) { results.push({ name, verdict: "FAIL", error: String(error?.stack ?? error).slice(0, 1500) }) }
  writeFileSync(join(evidence, "assertions.json"), JSON.stringify(results, null, 2))
}

try {
  const base = await until(() => log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0], "server url")
  const password = await until(() => log.match(/server password (\S+)/)?.[1], "server password")
  const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`
  const api = async (method, path, body) => {
    const response = await fetch(`${base}${path}`, { method, headers: { "content-type": "application/json", authorization }, ...(body ? { body: JSON.stringify(body) } : {}) })
    const text = await response.text()
    assert.ok(response.ok, `${method} ${path}: ${response.status} ${text.slice(0, 300)}`)
    return text ? JSON.parse(text) : undefined
  }
  const create = async (agent, model) => (await api("POST", "/api/session", { title: `roles ${active}`, agent, location: { directory: project }, ...(model ? { model } : {}) })).data.id
  const agentOf = async (id) => { const info = await api("GET", `/api/session/${id}`); return String((info.data ?? info).agent ?? "") }
  const finished = (id, text) => until(() => requests.find((r) => r.session === id && (text ? r.text === text : r.text !== null)), `final reply of ${id}`)
  const of = (id) => requests.filter((r) => r.session === id)
  const assertFlowUnavailable = (request) => {
    assert.ok(request, "missing negative Flow request")
    assert.ok(!["flow_inspect", "flow_control"].some((tool) => request.tools.includes(tool)), "profile advertised native Flow tools")
    assert.match(request.outputs.at(-1), /Unknown tool 'flow\.start'/, "Code Mode exposed Flow authoring despite profile denial")
  }

  await check("ultrawork from build switches the session to Sisyphus", async () => {
    active = "ultrawork"
    const id = await create("build")
    await api("POST", `/api/session/${id}/prompt`, { text: "/ultrawork IOLAUS_UW" })
    await finished(id)
    assert.equal(await agentOf(id), "sisyphus")
    assert.ok(traces().some((t) => t.event === "iolaus.command.agent" && t.sessionID === id && t.from === "build" && t.to === "sisyphus" && t.ok))
    const first = of(id)[0]
    assert.ok(first.roles.includes("<iolaus-mode-dag template=\"ultrawork\">"), `ultrawork instruction missing: ${first.roles}`)
    assert.ok(!first.tools.includes("update_goal"), "goal tools must be hidden from Sisyphus")
  })

  await check("hyperplan switches to Prometheus; planner writes the plan, is refused code edits and implementing runs, and its consult is read-only", async () => {
    active = "planner"
    const id = await create("sisyphus")
    await api("POST", `/api/session/${id}/prompt`, { text: "/hyperplan IOLAUS_HP plan the cache" })
    await finished(id, "PLANNED")
    assert.equal(await agentOf(id), "prometheus")
    assert.deepEqual(of(id)[0].planRoots, [planFolder], "planner received a conflicting plan location")
    assert.ok(existsSync(join(project, planFolder, "cache/tickets/02-add-b.md")), "planner could not write the plan")
    assert.equal(readFileSync(join(project, "src/domain/CONTEXT.md"), "utf8"), "# Domain context\n")
    assert.equal(readFileSync(join(project, "src/domain/docs/adr/0001.md"), "utf8"), "# Decision\n")
    assert.equal(readFileSync(join(project, "src/a.ts"), "utf8"), "const x = 1\nexport default x\n", "planner edited source")
    const outs = of(id).at(-1).outputs
    assert.match(outs[2], /\[iolaus planner\].*only planning runs/, `ultrawork create was not refused: ${outs[2]}`)
    // Scheduled runs emit node.ready; the observed run recording the planner's consult does not.
    assert.ok(!traces().some((t) => t.event === "iolaus.dag.node.ready"), "a run was scheduled by the planner")
    const child = await until(() => requests.find((r) => r.session !== id && r.scenario === "planner" && r.text === "CONSULT_DONE"), "consult child")
    assert.ok(child.input.includes("<iolaus-planning>"), "subagent prompt lacks the inherited planning notice")
    assert.match(child.outputs[0], /\[iolaus planning\].*no shell/, `consult shell was not refused: ${child.outputs[0]}`)
    assert.ok(traces().some((t) => t.event === "iolaus.role.inherited" && t.tool === "subagent"))
    assert.ok(traces().some((t) => t.event === "iolaus.role.recorded" && t.role === "planning" && t.sessionID === child.session))
    assert.ok(of(id)[0].roles.includes("<iolaus-planner>"))
  })

  await check("Atlas without a plan is read-only", async () => {
    active = "atlas-unbound"
    const id = await create("atlas")
    await api("POST", `/api/session/${id}/prompt`, { text: "Fix src/a.ts" })
    await finished(id, "REFUSED")
    assert.match(of(id).at(-1).outputs[0], /\[iolaus atlas-unbound\].*\/start-work/)
    assert.match(of(id).at(-1).outputs[1], /\[iolaus atlas-unbound\]/, "Atlas subagent call was not refused")
    assert.ok(!traces().some((t) => t.event === "iolaus.subagent.observed" && t.owner === id), "a refused subagent call was recorded")
    assert.equal(readFileSync(join(project, "src/a.ts"), "utf8"), "const x = 1\nexport default x\n")
  })

  await check("a subagent call inside a scheduled DAG node joins the owner's observed run, labelled with the node", async () => {
    active = "observe-dag"
    const id = await create("sisyphus")
    await api("POST", `/api/session/${id}/prompt`, { text: "OBS_DAG_PARENT" })
    await finished(id, "OBS_DAG_PARENT_DONE")
    const snapshot = async (sessionID) => (await api("POST", `/api/rpc/iolaus-dag/snapshot?location[directory]=${encodeURIComponent(project)}`, { input: { sessionID } })).output
    const observed = await until(async () => (await snapshot(id)).runs.find((r) => r.name === "Subagent calls" && r.nodes.length && !r.nodes.some((n) => n.status === "running")), "owner's observed run", 30000)
    const scheduled = (await snapshot(id)).runs.find((r) => r.name === "tier QA")
    assert.equal(scheduled?.status, "completed", `scheduled run: ${JSON.stringify(scheduled)}`)
    const child = scheduled.nodes[0].sessionID
    // The node went idle while its subagent worked; its result is the reply it gave after the report, not the interim one.
    assert.match(scheduled.nodes[0].result, /OBS_DAG_CHILD_DONE/, `node result: ${scheduled.nodes[0].result}`)
    assert.deepEqual(requests.filter((r) => r.scenario === "observe-dag" && r.session === child).map((r) => r.text).filter(Boolean), ["OBS_DAG_CHILD_WAITING", "OBS_DAG_CHILD_DONE"])
    assert.deepEqual(observed.nodes.map((n) => [n.id, n.title, n.status, n.dependsOn]), [["1-work-dag-nested", "work › dag nested", "completed", []]])
    assert.match(observed.nodes[0].result, /OBS_DAG_NESTED_DONE/)
    assert.ok(!(await snapshot(child)).runs.some((r) => r.name === "Subagent calls"), "the DAG child got its own observed run")
    assert.ok(traces().some((t) => t.event === "iolaus.subagent.observed" && t.owner === id && t.scheduledNode === "work"), "scheduled-node trace missing")
  })

  await check("cancelling a run stops the subagents its node left running", async () => {
    active = "cancel-tree"
    const id = await create("sisyphus")
    await api("POST", `/api/session/${id}/prompt`, { text: "CANCEL_PARENT" })
    await finished(id, "CANCEL_OWNER_DONE")
    const snapshot = async () => (await api("POST", `/api/rpc/iolaus-dag/snapshot?location[directory]=${encodeURIComponent(project)}`, { input: { sessionID: id } })).output
    const info = async (sessionID) => (await api("GET", `/api/session/${sessionID}`)).data
    const executing = (session) => (session.time.busy ?? 0) > (session.time.idle ?? 0)
    const held = await until(() => holds.get("cancel-sub"), "held subagent request")
    const node = await until(() => requests.find((r) => r.scenario === active && r.text === "CANCEL_NODE_WAITING"), "node's interim reply")
    await sleep(700)
    const before = (await snapshot()).runs.find((r) => r.name === "cancel QA")
    // The node's session is idle, its subagent is not: the node is not done.
    assert.deepEqual([before.status, before.nodes[0].status, before.nodes[0].sessionID], ["running", "running", node.session])
    assert.ok(executing(await info(held.session)) && !executing(await info(node.session)), "expected an idle node session above a working subagent")
    await api("POST", `/api/rpc/iolaus-dag/action?location[directory]=${encodeURIComponent(project)}`, { input: { sessionID: id, action: "cancel", runID: before.runID, generation: before.generation } })
    await until(async () => (await info(held.session)).outcome === "interrupted", "subagent interrupted by the cancel", 20000)
    await sleep(1500)
    const [sub, parent] = [await info(held.session), await info(node.session)]
    assert.ok(!executing(sub) && !executing(parent), `sessions still executing after cancel: ${JSON.stringify([sub.time, parent.time])}`)
    const after = await snapshot()
    assert.equal(after.runs.find((r) => r.runID === before.runID).status, "cancelled")
    assert.equal(after.runs.find((r) => r.name === "Subagent calls").nodes[0].status, "interrupted")
    assert.ok(!requests.some((r) => r.scenario === active && r.text === "CANCEL_SUB_DONE"), "the cancelled subagent finished its turn")
    held.done(); holds.delete("cancel-sub")
  })

  await check("native subagent calls appear as an observed DAG run: parallel, nested, a follow-up and a refused call", async () => {
    active = "observe"
    const id = await create("sisyphus")
    await api("POST", `/api/session/${id}/prompt`, { text: "OBS_PARENT" })
    await finished(id, "OBS_PARENT_DONE")
    const snapshot = async () => (await api("POST", `/api/rpc/iolaus-dag/snapshot?location[directory]=${encodeURIComponent(project)}`, { input: { sessionID: id } })).output
    const run = await until(async () => (await snapshot()).runs.find((r) => r.name === "Subagent calls" && !r.nodes.some((n) => n.status === "running")), "observed run to settle", 30000)
    const nodes = Object.fromEntries(run.nodes.map((n) => [n.id, n]))
    assert.deepEqual(Object.keys(nodes).sort(), ["1-scan", "2-check", "3-nested", "4-refused-nest", "5-no-tool"], `observed nodes: ${Object.keys(nodes)}`)
    const ran = ["1-scan", "2-check", "3-nested", "4-refused-nest"].map((n) => nodes[n])
    assert.ok(ran.every((n) => n.status === "completed" && n.sessionID?.startsWith("ses_") && n.model === model), JSON.stringify(run.nodes.map((n) => [n.id, n.status, n.sessionID, n.model])))
    // At depth two general may delegate. An unknown lane still produces a refused call, not a running child.
    assert.equal(nodes["5-no-tool"].status, "failed", `refused call: ${JSON.stringify(nodes["5-no-tool"])}`)
    assert.deepEqual(nodes["5-no-tool"].dependsOn, ["4-refused-nest"])
    assert.equal(run.status, "failed")
    assert.deepEqual(nodes["3-nested"].dependsOn, ["2-check"], "nested call is not under its caller")
    assert.equal(nodes["2-check"].attempt, 2, "follow-up did not reopen the node")
    assert.match(nodes["2-check"].result, /OBS_FOLLOW_DONE/)
    assert.match(nodes["1-scan"].result, /OBS_SCAN_DONE/, "child's result was not recorded")
    // The check child went idle while its own subagent worked; its node settled with the reply it gave after that report, not the interim one.
    const checkReplies = requests.filter((r) => r.scenario === "observe" && r.session === nodes["2-check"].sessionID).map((r) => r.text).filter(Boolean)
    assert.deepEqual(checkReplies, ["OBS_CHECK_WAITING", "OBS_CHECK_DONE", "OBS_FOLLOW_DONE"], `check child replies: ${checkReplies}`)
    const settles = traces().filter((t) => t.event === "iolaus.dag.node.completed" && t.runID === run.runID && t.nodeID === "2-check").length
    assert.equal(settles, 2, `the check node must settle once per attempt, not on its interim idle: ${settles}`)
    assert.match(nodes["3-nested"].result, /OBS_NESTED_DONE/)
    assert.ok(traces().some((t) => t.event === "iolaus.subagent.observed" && t.owner === id && t.nested), "nested call trace missing")
    assert.ok(traces().some((t) => t.event === "iolaus.subagent.followed" && t.owner === id), "follow-up trace missing")
    // Native behaviour is untouched: every call returned at once, the follow-up reached the same child, answers came as reports.
    const parentOutputs = of(id).at(-1).outputs
    assert.ok(parentOutputs.length === 4 && parentOutputs.every((output) => /working in the background/.test(output)), JSON.stringify(parentOutputs))
    assert.match(of(id).at(-1).input, /state=\\"completed\\"[^>]*>\\nOBS_REFUSED_DONE/)
    assert.equal(parentOutputs[2].match(/\(sessionID: (ses_\w+)\)/)?.[1], nodes["2-check"].sessionID)
    // An observed run cannot be scheduled.
    const retry = await fetch(`${base}/api/rpc/iolaus-dag/action?location[directory]=${encodeURIComponent(project)}`, { method: "POST", headers: { "content-type": "application/json", authorization }, body: JSON.stringify({ input: { sessionID: id, action: "retry", runID: run.runID, generation: run.generation } }) })
    assert.match(await retry.text(), /records native subagent calls/)
  })

  await check("other lanes may write plans", async () => {
    active = "worker-plans"
    const id = await create("sisyphus")
    await api("POST", `/api/session/${id}/prompt`, { text: "Edit the plan" })
    await finished(id, "REFUSED")
    assert.ok(!of(id).at(-1).outputs[0].includes("[iolaus"), `worker plan edit was refused: ${of(id).at(-1).outputs[0]}`)
    assert.ok(readFileSync(join(project, planFolder, "cache/spec.md"), "utf8").startsWith("# Hacked"), "worker plan edit did not apply")
    // Restore the planner's spec for the start-work scenarios below.
    writeFileSync(join(project, planFolder, "cache/spec.md"), "# Cache\nProblem: x is wrong. Solution: set x to 2 and add b.\n")
  })

  await check("start-work with an unknown plan starts nothing", async () => {
    active = "start-invalid"
    const id = await create("build")
    await api("POST", `/api/session/${id}/prompt`, { text: "/start-work nope" })
    const done = await finished(id)
    assert.equal(await agentOf(id), "atlas")
    assert.ok(done.input.includes("/start-work did not start") && done.input.includes("nope"), "rejection was not relayed to Atlas")
    assert.ok(traces().some((t) => t.event === "iolaus.startwork.rejected" && t.sessionID === id))
    assert.ok(!traces().some((t) => t.event === "iolaus.startwork.started"))
  })

  await check("start-work switches to Atlas and runs each ticket in a fresh Atlas session, then both reviews and the accept gate", async () => {
    active = "start-work"
    const id = await create("build")
    await api("POST", `/api/session/${id}/prompt`, { text: "/start-work cache" })
    await finished(id, "RUN_COMPLETED")
    assert.equal(await agentOf(id), "atlas")
    const started = traces().find((t) => t.event === "iolaus.startwork.started" && t.sessionID === id)
    assert.deepEqual(started?.tickets, ["01", "02"])
    assert.match(of(id).find((r) => r.outputs.length)?.outputs[0] ?? "", /\[iolaus atlas-orchestrator\]/, "orchestrator edit was not refused")
    const ticketRequests = ["01", "02"].map((number) => requests.find((request) => request.text === `TICKET_${number}_DONE`))
    const ticketSessions = await Promise.all(ticketRequests.map(async (request) => request ? (await api("GET", `/api/session/${request.session}`)).data : null))
    writeFileSync(join(evidence, "atlas-ticket-diagnostic.json"), JSON.stringify({ runID: started.runID,
      tickets: ticketSessions.map((session, index) => ({ number: ["01", "02"][index], id: session?.id, agent: session?.agent, parentID: session?.parentID, metadata: session?.metadata, toolOutput: ticketRequests[index]?.outputs[0] })),
      roleRecorded: traces().filter((event) => event.event === "iolaus.role.recorded" && ticketSessions.some((session) => session?.id === event.sessionID)) }, null, 2))
    assert.equal(readFileSync(join(project, "src/a.ts"), "utf8"), "const x = 2\nexport default x\n", "ticket 01 did not apply")
    assert.ok(existsSync(join(project, "src/b.ts")), "ticket 02 did not apply")
    const done = traces().filter((t) => t.event === "iolaus.dag.node.completed" && t.runID === started.runID).map((t) => t.nodeID)
    assert.deepEqual(done.slice(0, 2), ["t01", "t02"], `tickets ran out of order: ${done}`)
    assert.ok(done.includes("review-standards") && done.includes("review-spec"), `reviews missing: ${done}`)
    assert.ok(traces().some((t) => t.event === "iolaus.dag.node.skipped" && t.nodeID === "fix" && t.runID === started.runID), "fix ran although both reviews passed")
    assert.ok(traces().some((t) => t.event === "iolaus.dag.node.approved" && t.nodeID === "accept"))
    assert.ok(traces().some((t) => t.event === "iolaus.dag.run.completed" && t.runID === started.runID))
    const tickets = ["01", "02"].map((n) => requests.find((r) => r.text === `TICKET_${n}_DONE`))
    assert.ok(tickets.every((r) => r && r.session !== id), "a ticket ran in the orchestrator session")
    assert.notEqual(tickets[0].session, tickets[1].session, "tickets shared a session")
    assert.ok(tickets.every((r) => r.roles.includes("<ticket_work>") && r.roles.includes("<iolaus-flow-child>")), "live Atlas ticket contract missing")
    assert.ok(tickets.every((r) => !r.input.includes("IOLAUS_HP")), "planning context leaked into a ticket session")
    active = "post-ticket"
    await api("POST", `/api/session/${tickets[0].session}/prompt`, { text: "Report historical status only." })
    const past = await finished(tickets[0].session, "HISTORICAL_ONLY")
    assert.ok(past.restricted && !past.roles.includes("<ticket_work>") && !past.roles.includes("<iolaus-flow-child>") && !past.tools.includes("iolaus_ask"), "settled ticket recovered execution guidance")
    active = "team-restricted"
    const before = traces().filter(t => t.event === "iolaus.dag.run.started").length
    for (const owner of [id, await create("atlas"), await create("prometheus")]) {
      await api("POST", `/api/session/${owner}/prompt`, { text: "/team inspect the fixture" })
      const turn = await finished(owner, "RESTRICTION_OBSERVED")
      assert.ok(turn.restricted && !turn.roles.includes("<iolaus-mode-dag"), "restricted Team advertised a launch")
    }
    assert.equal(traces().filter(t => t.event === "iolaus.dag.run.started").length, before)
  })

  await check("/goal switches to Hephaestus, keeps the session's non-GPT model, and loops until update_goal complete", async () => {
    active = "goal"
    const id = await create("build", { providerID: "openai", id: "claude-opus-5-5" })
    await api("POST", `/api/session/${id}/command`, { name: "goal", text: "IOLAUS_GOAL_TASK read the fixture" })
    await until(() => traces().some((t) => t.event === "iolaus.goal.completed" && t.sessionID === id), "goal completion")
    await finished(id, "GOAL_DONE")
    await sleep(2500)
    assert.equal(await agentOf(id), "hephaestus")
    const mine = of(id)
    assert.ok(mine.every((r) => r.model === "claude-opus-5-5"), `Hephaestus did not keep the session's non-GPT model: ${[...new Set(mine.map((r) => r.model))]}`)
    assert.ok(mine[0].roles.includes("You are Hephaestus") && mine[0].roles.includes("<iolaus-goal-loop>") && !mine[0].roles.includes("Sisyphus Junior"), `wrong prompt: ${mine[0].roles}`)
    assert.ok(mine[0].tools.includes("update_goal"), "goal tools missing for Hephaestus")
    assert.equal(traces().filter((t) => t.event === "iolaus.goal.continued" && t.sessionID === id).length, 1)
    assert.ok(traces().some((t) => t.event === "iolaus.goal.set" && t.sessionID === id && t.via === "command"))
    const goal = JSON.parse(execFileSync("sqlite3", ["-readonly", join(home, ".iolaus/iolaus.db"), `SELECT value_json FROM session_state WHERE session_id = '${id}' AND kind = 'goal'`], { encoding: "utf8" }))
    assert.equal(goal.status, "complete")
    assert.equal(of(id).length, mine.length, "the loop kept going after the goal completed")
    assert.equal(mine.at(-1).text, "GOAL_DONE")
  })

  await check("long goal: suppress action guidance on pause and switch, restore the original plus update on return", async () => {
    active = "goal-long"
    const id = await create("hephaestus")
    const original = `QA_LONG_START ${"复杂约束".repeat(600)} QA_ORIGINAL_END 禁止提交`
    await api("POST", `/api/session/${id}/command`, { name: "goal", text: original })
    const result = await finished(id, "GOAL_LONG_DONE")
    assert.equal(JSON.parse(result.outputs[0]).goal.objective, original)
    const reading = of(id).find(turn => turn.call?.name === "get_goal")
    assert.ok(reading?.goalAdvice && reading.tools.includes("get_goal"), "active goal lacks retrieval advice")
    assert.ok(!result.goalAdvice && !result.roles.includes("<iolaus-goal-loop>"), "pause retained active goal guidance")
    await api("POST", `/api/experimental/session/${id}/wait`)
    active = "goal-away"
    await api("POST", `/api/session/${id}/agent`, { agent: "sisyphus" })
    await api("POST", `/api/session/${id}/prompt`, { text: "Inspect only. Do not pursue the earlier goal." })
    const away = await finished(id, "NO_GOAL_CONTROLS")
    assert.ok(!away.goalAdvice && !away.tools.includes("get_goal") && !away.roles.includes("<iolaus-goal-loop>"))
    await api("POST", `/api/experimental/session/${id}/wait`)
    active = "goal-return"
    await api("POST", `/api/session/${id}/agent`, { agent: "hephaestus" })
    const update = "QA_UPDATE preserve the fixture"
    await api("POST", `/api/session/${id}/prompt`, { text: update })
    const restored = await finished(id, "GOAL_RESTORED")
    const full = JSON.parse(restored.outputs.at(-2)).goal
    assert.equal(full.original, original)
    assert.deepEqual(full.updates, [update])
    assert.ok(restored.goalAdvice && restored.tools.includes("get_goal"))
  })
  await check("the goal loop waits for a running subagent and continues after its report, counting the delegating turn's tool call", async () => {
    active = "goal-wait"
    const id = await create("build")
    await api("POST", `/api/session/${id}/command`, { name: "goal", text: "IOLAUS_GOAL_WAIT delegate the scan" })
    await until(() => traces().some((t) => t.event === "iolaus.goal.completed" && t.sessionID === id), "goal completion")
    await finished(id, "GOAL_WAIT_DONE")
    await sleep(2500)
    const mine = traces().filter((t) => t.sessionID === id && String(t.event).startsWith("iolaus.goal."))
    const order = mine.map((t) => t.event.slice(12))
    assert.ok(order.includes("waiting") && order.indexOf("waiting") < order.indexOf("continued"), `goal events: ${order}`)
    const continued = mine.filter((t) => t.event === "iolaus.goal.continued")
    assert.deepEqual(continued.map((t) => [t.continuations, t.stagnant]), [[1, 0]], `the loop must continue once, after the report, without counting it as an idle turn: ${JSON.stringify(continued)}`)
    assert.deepEqual(of(id).map((r) => r.text ?? r.call.name), ["subagent", "GOAL_DELEGATED", "GOAL_REPORT_READ", "update_goal", "GOAL_WAIT_DONE"])
    // The continuation was queued only once the subagent's answer was in the session.
    assert.ok(of(id).find((r) => r.call?.name === "update_goal").input.includes("GOAL_SUB_DONE"), "the loop continued before the subagent reported")
  })

  await check("/goal accepts the host's pause, resume and clear", async () => {
    active = "goal-control"
    const id = await create("hephaestus")
    const goalRow = () => JSON.parse(execFileSync("sqlite3", ["-readonly", join(home, ".iolaus/iolaus.db"), `SELECT value_json FROM session_state WHERE session_id = '${id}' AND kind = 'goal'`], { encoding: "utf8" }).trim() || "null")
    await api("POST", `/api/session/${id}/command`, { name: "goal", text: "IOLAUS_CONTROL_TASK keep reading the fixture" })
    await until(() => traces().some((t) => t.event === "iolaus.goal.continued" && t.sessionID === id), "first continuation")
    await api("POST", `/api/session/${id}/command`, { name: "goal", text: "pause" })
    const paused = await until(() => { const goal = goalRow(); return goal.status === "paused" ? goal : undefined }, "paused goal")
    assert.equal(paused.reason, "Paused by the user")
    // The round in flight and the reply to the pause itself still finish; after that nothing may continue the session.
    const quiet = async () => {
      const deadline = Date.now() + 30000
      while (Date.now() < deadline) {
        const seen = of(id).length
        await sleep(2000)
        if (seen === of(id).length) return seen
      }
      throw new Error("goal control did not become quiet within 30 seconds")
    }
    const rounds = () => traces().filter((t) => t.event === "iolaus.goal.continued" && t.sessionID === id).length
    const settled = await quiet(), continued = rounds()
    await sleep(2500)
    assert.equal(of(id).length, settled, "the loop kept going after /goal pause")
    assert.equal(rounds(), continued, "a continuation was queued after /goal pause")
    assert.equal(goalRow().status, "paused")
    await api("POST", `/api/session/${id}/command`, { name: "goal", text: "resume" })
    const resumed = await until(() => { const goal = goalRow(); return goal.status === "active" && goal.continuations > 0 ? goal : undefined }, "resumed goal")
    assert.equal(resumed.stagnant, 0)
    await api("POST", `/api/session/${id}/command`, { name: "goal", text: "clear" })
    await until(() => goalRow() === null, "cleared goal")
    const ended = await quiet()
    await sleep(2500)
    assert.equal(of(id).length, ended, "the loop kept going after /goal clear")
    for (const text of ["resume", ""]) {
      await api("POST", `/api/session/${id}/command`, { name: "goal", text })
      await quiet()
      assert.equal(goalRow(), null, "/goal resurrected a cleared goal")
    }
    const updates = traces().filter((t) => t.sessionID === id && t.event === "iolaus.goal.updated" && t.via === "command")
    assert.deepEqual(updates.map((t) => t.status), ["paused", null])
  })

  await check("a goal that makes no progress pauses after three idle turns", async () => {
    active = "stall"
    const id = await create("hephaestus")
    await api("POST", `/api/session/${id}/prompt`, { text: "IOLAUS_STALL" })
    await until(() => traces().some((t) => t.event === "iolaus.goal.paused" && t.sessionID === id), "stagnation pause")
    await sleep(2500)
    assert.equal(traces().find((t) => t.event === "iolaus.goal.paused" && t.sessionID === id).reason, "stagnated")
    assert.equal(of(id).length, 3, `expected three turns, saw ${of(id).length}`)
  })

  const tierCase = async (name, agent, expected, { child = false, denied = true } = {}) => check(`tier: ${name}`, async () => {
    active = `tier-${name}`
    const id = await create(agent)
    const previousRuns = traces().filter((t) => t.event === "iolaus.dag.run.started").length
    const previousForbidden = requests.filter((r) => r.text === "TIER_FORBIDDEN_EXECUTED").length
    await api("POST", `/api/session/${id}/prompt`, { text: `TIER_CASE:${name}` })
    await finished(id, "TIER_PARENT_DONE")
    const output = of(id).at(-1).outputs.at(-1) ?? ""
    if (child) {
      const childRequest = await until(() => requests.find((r) => r.scenario === active && r.session !== id && r.text === expected), `tier child ${name}`)
      assert.ok(childRequest.session?.startsWith("ses_"))
    } else if (denied) {
      if (["quick", "momus", "metis"].includes(agent)) assertFlowUnavailable(of(id).at(-1))
      else assert.match(output, /Agent tier boundary.*cannot delegate to primary/, `missing deny: ${output}`)
    }
    if (denied) {
      assert.equal(requests.filter((r) => r.text === "TIER_FORBIDDEN_EXECUTED").length, previousForbidden, "forbidden child got a model request")
      assert.equal(traces().filter((t) => t.event === "iolaus.dag.run.started").length, previousRuns, "denied graph started a run")
      assert.ok(!requests.some((r) => r.scenario === active && r.session !== id && r.text === "TIER_FORBIDDEN_EXECUTED"), "forbidden child was created")
    }
  })
  await tierCase("allowed", "sisyphus", "TIER_ALLOWED_DONE", { child: true, denied: false })
  await tierCase("nested", "sisyphus", "TIER_NESTED_CHILD_DONE", { child: true, denied: false })
  await check("tier: nested same-primary DAG worker completes", async () => {
    const grandchild = requests.find((request) => request.scenario === "tier-nested" && request.text === "TIER_NESTED_GRANDCHILD_DONE")
    assert.ok(grandchild?.session?.startsWith("ses_"), "nested same-primary worker was not launched")
    const child = requests.find((request) => request.scenario === "tier-nested" && request.text === "TIER_NESTED_CHILD_DONE")
    assert.match(child.outputs[1], /"status":"completed"/)
  })
  await tierCase("dag-lower", "sisyphus", "TIER_DAG_LOWER_DONE", { child: true, denied: false })
  await check("tier: DAG lower worker cannot launch a primary", async () => {
    const child = requests.find((request) => request.scenario === "tier-dag-lower" && request.text === "TIER_DAG_LOWER_DONE")
    assertFlowUnavailable(child)
    assert.ok(!requests.some((request) => request.scenario === "tier-dag-lower" && request.text === "TIER_FORBIDDEN_EXECUTED"))
  })
  for (const target of ["hephaestus", "prometheus", "atlas"]) {
    await tierCase(`native-deny-${target}`, "sisyphus")
    await tierCase(`dag-${target}`, "sisyphus")
  }
  await tierCase("model", "sisyphus")
  await tierCase("judge", "sisyphus")
  for (const name of ["executor", "reviewer", "member"]) await tierCase(name, "sisyphus")
  await tierCase("dag-sisyphus", "quick")
  await tierCase("dag-hephaestus", "momus")
  await tierCase("dag-atlas", "metis")
  await tierCase("lower", "sisyphus", "TIER_LOWER_DONE", { child: true, denied: false })
  await check("tier: lower child cannot launch a primary", async () => {
    const lower = requests.find((r) => r.scenario === "tier-lower" && r.text === "TIER_LOWER_DONE")
    assertFlowUnavailable(lower)
    assert.ok(!requests.some((r) => r.scenario === "tier-lower" && r.text === "TIER_FORBIDDEN_EXECUTED"))
  })
  await tierCase("command", "sisyphus", "TIER_COMMAND_DONE", { child: true, denied: false })
  await tierCase("command-goal", "sisyphus", "TIER_COMMAND_DONE", { child: true, denied: false })
  await check("tier: child command cannot switch or start work", async () => {
    const child = requests.find((r) => r.scenario === "tier-command" && r.text === "TIER_COMMAND_DONE")
    assertFlowUnavailable(child)
    assert.ok(!traces().some((t) => t.sessionID === child.session && (t.event === "iolaus.command.agent" || t.event === "iolaus.startwork.started")))
    const goalChild = requests.find((r) => r.scenario === "tier-command-goal" && r.text === "TIER_COMMAND_DONE")
    assertFlowUnavailable(goalChild)
    assert.ok(!traces().some((t) => t.sessionID === goalChild.session && (t.event === "iolaus.command.agent" || t.event === "iolaus.goal.set")))
  })
  await tierCase("forge", "build", "TIER_FORGED_DONE", { child: true, denied: false })
  await check("tier: forged ticket marker leaves Atlas read-only", async () => {
    const child = requests.find((r) => r.scenario === "tier-forge" && r.text === "TIER_FORGED_DONE")
    assert.match(child.outputs[0], /\[iolaus atlas-unbound\]/)
    assert.ok(!traces().some((t) => t.sessionID === child.session && t.event === "iolaus.role.recorded" && t.role === "ticket"))
  })
  await tierCase("native", "build", "TIER_NATIVE_DONE", { child: true, denied: false })
  await check("tier: real continuation rejects stored primary and supplied primary mismatch", async () => {
    active = "tier-continuation-stored"
    continuationTargets = { primary: await create("sisyphus"), lower: await create("quick") }
    const targets = await Promise.all([continuationTargets.primary, continuationTargets.lower].map(async (id) => (await api("GET", `/api/session/${id}`)).data))
    assert.deepEqual(targets.map((session) => session.agent), ["sisyphus", "quick"])
    const before = Object.fromEntries(targets.map((session) => [session.id, of(session.id).length]))
    const outputs = {}
    const callers = {}
    const calls = {}
    for (const mismatch of ["stored", "supplied"]) {
      active = `tier-continuation-${mismatch}`
      const caller = await create("metis")
      callers[mismatch] = { id: caller, agent: await agentOf(caller) }
      await api("POST", `/api/session/${caller}/prompt`, { text: `TIER_CASE:continuation-${mismatch}` })
      const done = await until(() => of(caller).find((request) => request.scenario === active && request.text === "TIER_PARENT_DONE"), `continuation ${mismatch}`)
      const attempted = of(caller).filter((request) => request.call?.name === "subagent")
      assert.equal(attempted.length, 1, `expected one actual continuation call for ${mismatch}`)
      calls[mismatch] = attempted[0].call
      assert.equal(calls[mismatch].args.agent, mismatch === "stored" ? "quick" : "sisyphus")
      assert.equal(calls[mismatch].args.sessionID, mismatch === "stored" ? continuationTargets.primary : continuationTargets.lower)
      outputs[mismatch] = done.outputs.at(-1)
      assert.match(outputs[mismatch], /\[iolaus tier\].*Agent tier boundary.*primary sisyphus/, `plugin did not refuse ${mismatch}: ${outputs[mismatch]}`)
      assert.deepEqual(Object.fromEntries(targets.map((session) => [session.id, of(session.id).length])), before, "continuation reached target model")
    }
    writeFileSync(join(evidence, "tier-continuation-diagnostic.json"), JSON.stringify({ callers, calls, targets: targets.map((session) => ({ id: session.id, agent: session.agent, parentID: session.parentID, metadata: session.metadata })), outputs, targetRequestsBefore: before, targetRequestsAfter: Object.fromEntries(targets.map((session) => [session.id, of(session.id).length])) }, null, 2))
  })
  for (const origin of ["native", "dag"]) await check(`tier: ${origin} lower to general cannot launder a primary DAG`, async () => {
    active = `tier-bridge-${origin}`
    const owner = await create("sisyphus")
    const previousReady = traces().filter((event) => event.event === "iolaus.dag.node.ready").length
    const previousForbidden = requests.filter((request) => request.text === "TIER_FORBIDDEN_EXECUTED").length
    await api("POST", `/api/session/${owner}/prompt`, { text: `TIER_CASE:bridge-${origin}` })
    await finished(owner, "TIER_PARENT_DONE")
    const metis = await until(() => requests.find((request) => request.scenario === active && request.text === "TIER_METIS_BRIDGE_DONE"), `${origin} metis`)
    const general = await until(() => requests.find((request) => request.scenario === active && request.text === "TIER_GENERAL_BRIDGE_DONE"), `${origin} general`)
    const sessions = await Promise.all([owner, metis.session, general.session].map(async (id) => (await api("GET", `/api/session/${id}`)).data))
    assert.deepEqual(sessions.map((session) => session.agent), ["sisyphus", "metis", "general"])
    assert.equal(sessions[1].parentID ?? null, origin === "native" ? owner : null)
    assert.equal(sessions[1].metadata?.iolaus_dag_node, origin === "dag" ? "work" : undefined)
    assert.equal(sessions[2].parentID, metis.session)
    assert.match(general.outputs[0], /Agent tier boundary.*primary sisyphus/, `general bypassed tier: ${general.outputs[0]}`)
    assert.equal(requests.filter((request) => request.text === "TIER_FORBIDDEN_EXECUTED").length, previousForbidden)
    const nodeReady = traces().filter((event) => event.event === "iolaus.dag.node.ready").slice(previousReady)
    assert.equal(nodeReady.length, origin === "dag" ? 1 : 0, `forbidden graph scheduled: ${JSON.stringify(nodeReady)}`)
    if (origin === "dag") assert.equal(nodeReady[0].runID, sessions[1].metadata.iolaus_dag_run, "unexpected DAG node scheduled")
    writeFileSync(join(evidence, `tier-bridge-${origin}-diagnostic.json`), JSON.stringify({ sessions: sessions.map((session) => ({ id: session.id, agent: session.agent, parentID: session.parentID, metadata: session.metadata })), output: general.outputs[0], forbiddenModelRequests: requests.filter((request) => request.scenario === active && request.text === "TIER_FORBIDDEN_EXECUTED").length, nodeReady }, null, 2))
  })
  await check("tier: Prometheus hyperplan runs planning nodes", async () => {
    active = "tier-hyperplan"
    const id = await create("prometheus")
    await api("POST", `/api/session/${id}/prompt`, { text: "TIER_CASE:hyperplan" })
    await finished(id, "TIER_PARENT_DONE")
    const runID = of(id).at(-1).outputs[0].match(/"runID"\s*:\s*"([0-9a-f-]{36})"/)?.[1]
    assert.ok(runID, "hyperplan create returned no run")
    const snapshot = (await api("POST", `/api/rpc/iolaus-dag/snapshot?location[directory]=${encodeURIComponent(project)}`, { input: { sessionID: id } })).output
    const run = snapshot.runs.find((item) => item.runID === runID)
    assert.equal(run.status, "completed", JSON.stringify(run))
    assert.ok(run.nodes.every((node) => node.status === "completed"), JSON.stringify(run.nodes))
    assert.ok(run.nodes.some((node) => node.agent === "prometheus"))
    const review = run.nodes.find(node => node.id === "review")
    assert.equal(review.review.verdict, "pass")
    assert.equal(JSON.parse(review.result).text, "QA_REVIEW_EVIDENCE\nVERDICT: PASS")
    assert.equal(requests.filter(r => r.scenario === active && r.text === "VERDICT: PASS" && !r.tools.length).length, 1)
    assert.ok(requests.some((r) => r.scenario === active && r.text === "TIER_HP_PLAN_DONE"))
  })
  await check("tier: amendment cannot insert a forbidden primary", async () => {
    active = "tier-amend"
    const id = await create("sisyphus")
    await api("POST", `/api/session/${id}/prompt`, { text: "TIER_CASE:amend" })
    await finished(id, "TIER_PARENT_DONE")
    const outputs = of(id).at(-1).outputs
    assert.match(outputs[1], /Agent tier boundary.*primary hephaestus/)
    const runID = outputs[0].match(/"runID"\s*:\s*"([0-9a-f-]{36})"/)?.[1]
    assert.ok(runID, `gate not created: ${outputs[0]}`)
    const snapshot = (await api("POST", `/api/rpc/iolaus-dag/snapshot?location[directory]=${encodeURIComponent(project)}`, { input: { sessionID: id } })).output
    const run = snapshot.runs.find((item) => item.runID === runID)
    assert.deepEqual(run.nodes.map((node) => node.id), ["gate"])
    assert.ok(!requests.some((r) => r.scenario === active && r.text === "TIER_FORBIDDEN_EXECUTED"))
  })
  const cutxCommand = async (sessionID, request) => {
    const encoded = Buffer.from(JSON.stringify(flowCommand(request))).toString("base64")
    await api("POST", `/api/session/${sessionID}/prompt`, { text: `QA_FLOW_COMMAND:${encoded}`, delivery: "queue" })
    const done = await finished(sessionID, `CUTX_DONE:${encoded}`)
    const output = done.outputs.at(-1)
    try { return JSON.parse(output) } catch { return { error: output } }
  }
  await check("a formatter cannot convert a negated verdict into approval", async () => {
    active = "cutx-invalid"
    const id = await create("sisyphus")
    const created = await cutxCommand(id, { action: "create", definition: { name: "Strict review", stages: [
      { id: "work", agent: "quick", prompt: "QA_INVALID_REVIEW" },
    ], review: { mode: "judge" }, gate: true } })
    assert.ok(created.runID)
    const run = await until(async () => {
      const snapshot = (await api("POST", `/api/rpc/iolaus-dag/snapshot?location[directory]=${encodeURIComponent(project)}`, { input: { sessionID: id } })).output
      const record = snapshot.runs.find(item => item.runID === created.runID)
      return record && record.status !== "running" ? record : undefined
    }, "invalid verdict settlement")
    assert.equal(run.status, "failed")
    assert.deepEqual(run.nodes.map(node => node.status), ["completed", "failed", "blocked"])
    assert.match(run.nodes[1].error, /^invalid_verdict/)
  })
  await check("Cut X Code Mode start/amend inherit planning, template expansion is guarded, and native control cancels", async () => {
    active = "cutx-planning"
    const id = await create("prometheus")
    const definition = { name: "Cut X planning", stages: [{ id: "hold", kind: "gate", prompt: "Wait" }, { id: "work", agent: "quick", prompt: "Plan only" }], review: { mode: "judge", maxRounds: 2 }, gate: true }
    const created = await cutxCommand(id, { action: "create", definition })
    assert.equal(created.ok, true, JSON.stringify(created))
    const amended = await cutxCommand(id, { action: "amend", run_id: created.runID, definition: { ...definition, name: "Amended planning" } })
    assert.equal(amended.ok, true, JSON.stringify(amended))
    const snapshot = await cutxCommand(id, { action: "snapshot", run_id: created.runID })
    assert.equal(snapshot.run.generation, 2)
    for (const node of snapshot.run.definition.nodes) assert.equal(node.prompt.includes("<iolaus-planning>"), node.kind !== "gate" && node.kind !== "judge")
    assert.match(snapshot.run.definition.loop.executorPrompt, /<iolaus-planning>/)
    const expanded = await cutxCommand(id, { action: "template", template: { template: "hyperplan", task: "Plan", members: ["quick", "momus"] } })
    assert.equal(expanded.ok, true, JSON.stringify(expanded))
    for (const node of expanded.definition.nodes) assert.equal(node.prompt.includes("<iolaus-planning>"), node.kind !== "gate" && node.kind !== "judge")
    const refused = await cutxCommand(id, { action: "create", template: { template: "ultrawork", task: "Implement" } })
    assert.match(refused.error, /only planning runs/)
    assert.equal((await cutxCommand(id, { action: "cancel", run_id: created.runID })).status, "cancelled")
    for (const tool of ["flow_start", "flow_amend", "flow_template"]) assert.ok(traces().some((event) => event.event === "iolaus.role.inherited" && event.tool === tool))
  })
  await check("Cut X Atlas refuses all three authoring methods inside real execute calls", async () => {
    active = "cutx-atlas"
    const id = await create("atlas")
    const definition = { name: "Forbidden", stages: [{ id: "gate", kind: "gate", prompt: "Wait" }] }
    for (const request of [{ action: "create", definition }, { action: "amend", run_id: "unknown", definition }, { action: "template", template: { template: "hyperplan", task: "Plan" } }]) {
      const result = await cutxCommand(id, request)
      assert.match(result.error, /\[iolaus atlas-unbound\].*\/start-work/)
    }
  })
} finally {
  for (const held of holds.values()) held.done()
  server.kill("SIGTERM")
  await exited
  mock.closeAllConnections(); await new Promise((done) => mock.close(done))
  writeFileSync(join(evidence, "server.log"), log.replace(/server password \S+/g, "server password <REDACTED>"))
  rmSync(sandbox, { recursive: true, force: true })
}
const after = hostState()
await check("host state isolation", () => assert.deepEqual(after, before))
await check("cleanup", () => { assert.ok(!existsSync(sandbox)); assert.ok(server.exitCode !== null || server.signalCode !== null); assert.ok(!mock.listening) })
await check("mock protocol", () => assert.deepEqual(mockErrors, []))
const verdict = results.every((r) => r.verdict === "PASS") ? "PASS" : "FAIL"
const receipt = { verdict, command: `node script/qa-roles.mjs ${evidence}`, version: execFileSync(binary, ["--version"], { encoding: "utf8" }).trim(), results, requestCount: requests.length, before, after, sandboxRemoved: !existsSync(sandbox), serverExit: { code: server.exitCode, signal: server.signalCode }, mockClosed: !mock.listening }
writeFileSync(join(evidence, "receipt.json"), JSON.stringify(receipt, null, 2))
const diagnostic = (name) => { const path = join(evidence, `tier-${name}-diagnostic.json`); return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null }
writeFileSync(join(evidence, "tier-gap-summary.json"), JSON.stringify({ verdict, version: receipt.version,
  continuation: diagnostic("continuation"), bridges: { native: diagnostic("bridge-native"), dag: diagnostic("bridge-dag") },
  hostStateIsolated: JSON.stringify(before) === JSON.stringify(after), sandboxRemoved: receipt.sandboxRemoved }, null, 2))
console.log(JSON.stringify({ verdict, results: results.map((r) => `${r.verdict} ${r.name}${r.error ? `: ${r.error.split("\n")[0]}` : ""}`) }, null, 2))
process.exitCode = verdict === "PASS" ? 0 : 1
