import assert from "node:assert/strict"
import { flowCommand } from "./qa-flow-command.mjs"
import { spawn, execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, appendFileSync, symlinkSync } from "node:fs"
import http from "node:http"
import { homedir, tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const evidence = resolve(process.argv[2] ?? join(root, `.iolaus/evidence/${new Date().toISOString().replace(/[:.]/g, "-")}-live`))
assert.ok(evidence.startsWith(`${join(root, ".iolaus/evidence")}/`) || evidence.startsWith(join(realpathSync(tmpdir()), "opencode", "qa-m3-")))
mkdirSync(evidence, { recursive: false })
const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-qa-")))
const binary = process.env.QA_OPENCODE_BIN ?? "/opt/homebrew/bin/opencode"
const results = [], processes = [], requests = [], errors = []
let active, hostVersion
// The host version gate follows the plugin SDK peer pin, so bumping the SDK moves it with no edit here.
const SDK_PIN = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).peerDependencies["@opencode/plugin"].match(/\d+\.\d+\.\d+/)[0]
const digest = (value) => createHash("sha256").update(value).digest("hex")
const pretty = (text) => { try { return JSON.stringify(JSON.parse(text), null, 2) } catch { return text } }
const messageText = (record) => {
  const history = JSON.parse(record.input).filter((item) => item?.type === "message").flatMap((item) => item.content ?? []).map((part) => part?.text ?? "").join("\n")
  const inputs = [...record.instructions.matchAll(/<context key="iolaus.dag.inputs">([\s\S]*?)<\/context>/g)].at(-1)?.[1] ?? ""
  return `${history}\n${inputs}`
}
function hostState() {
  const home = homedir()
  const config = process.env.XDG_CONFIG_HOME ?? join(home, ".config")
  const db = join(process.env.XDG_DATA_HOME ?? join(home, ".local/share"), "opencode/opencode.db")
  const sql = (query) => execFileSync("sqlite3", ["-readonly", db, query], { encoding: "utf8" }).trim()
  const tables = existsSync(db) ? sql("SELECT name FROM sqlite_master WHERE type='table'").split("\n") : []
  const files = [join(config, "opencode/opencode.json"), join(config, "opencode/opencode.jsonc"), join(home, ".local/share/opencode/auth.json"), join(home, ".omo/opencode2.json"), join(home, ".omo/omo.jsonc")]
  return { files: Object.fromEntries(files.map((p) => [p, existsSync(p) ? digest(readFileSync(p)) : "absent"])),
    sandboxSessions: Object.fromEntries(["session", "session_v2"].map((t) => [t, tables.includes(t) ? sql(`SELECT count(*) FROM ${t} WHERE directory LIKE '${sandbox}%'`) : "absent"])) }
}
const before = hostState()
async function check(name, fn) {
  try { await fn(); results.push({ name, verdict: "PASS" }) }
  catch (error) { results.push({ name, verdict: "FAIL", error: String(error) }) }
  writeFileSync(join(evidence, "assertions.json"), JSON.stringify(results, null, 2))
}
function signal(pid, sig) {
  try { process.kill(-pid, sig) } catch (error) { if (error.code !== "ESRCH") throw error }
}
async function run(name, args, fixture) {
  const child = spawn(binary, args, { cwd: fixture.project, env: fixture.env, detached: true, stdio: ["ignore", "pipe", "pipe"] })
  const record = { name, args, pid: child.pid }; processes.push(record)
  let output = ""
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => { output += data; appendFileSync(join(evidence, `${name}.log`), data) })
  const deadline = setTimeout(() => signal(child.pid, "SIGKILL"), 90000)
  try {
    const [code, sig] = await once(child, "close")
    Object.assign(record, { code, signal: sig, closed: true })
    return { code, output }
  } finally { clearTimeout(deadline); if (child.pid) signal(child.pid, "SIGKILL") }
}
function events(text, call) {
  const id = `resp_${requests.length}`, item = `item_${requests.length}`
  const result = [{ type: "response.created", response: { id, created_at: Math.floor(Date.now()/1000), model: "gpt-5.5" } }]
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
const server = http.createServer(async (req, res) => {
  try {
    if (req.method !== "POST" || req.url !== "/v1/responses") return res.writeHead(404).end()
    const chunks = []; for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const tools = (body.tools ?? []).map((t) => t.name ?? t.function?.name)
    const input = JSON.stringify(body.input)
    const instructions = [body.instructions ?? "", ...(body.input ?? []).filter((item) => ["system", "developer"].includes(item.role)).map((item) =>
      typeof item.content === "string" ? item.content : item.content.map((part) => part.text).join("\n"))].join("\n")
    const record = { scenario: active.name, model: body.model, reasoning: body.reasoning ?? null, service_tier: body.service_tier ?? null, tools, input, instructions }
    requests.push(record)
    appendFileSync(join(evidence, "requests.ndjson"), JSON.stringify(record) + "\n")
    assert.ok(requests.length < 200, "Unexpected model loop")
     let call
     const messageText = JSON.stringify((body.input ?? []).filter((item) => item?.type === "message" && item.role === "user").at(-1) ?? "")
     const childNode = active.dag ? (messageText.match(/IOLAUS_DAG_NODE(?:_([A-Z]+))?/) ?? undefined) : undefined
     let text = "IOLAUS_QA_DONE"
     if (active.cross && tools.length) {
       const first = JSON.stringify(body.input.find(item => item.role === "user"))
       const outputs = body.input.filter(item => /^(function|custom_tool)_call_output$/.test(item.type))
       const child = first.includes("QA_GENERAL_CHILD")
       if (first.includes("QA_GENERAL_LEAF")) text = "QA_LEAF_OK"
       else if (!outputs.length) call = { name: "execute", args: { code: sessionProbe(active.agent === "build") } }
       else if (active.agent === "sisyphus" && outputs.length === 1 && tools.includes("subagent")) {
         call = { name: "subagent", args: { agent: "general", description: "Nested general check", prompt: child ? "QA_GENERAL_LEAF" : "QA_GENERAL_CHILD" } }
       }
     } else if (active.template === "ultrawork" && messageText.includes("Inspect the work and review history across rounds")) {
       text = "Focus the final fix on scenario 3 evidence.\nDECISION: CONTINUE"
     } else if (active.template === "ultrawork" && messageText.includes("<iolaus-review-verdict>")) {
       // Scripted loop: rounds 1 and 2 fail, round 3 passes.
       call = undefined
        text = messageText.includes("Round 3:") ? "All scenarios verified.\nVERDICT: PASS" : messageText.includes("Round 2:") ? "Scenario 3 lacks evidence.\nVERDICT: FAIL" : "Scenario 2 lacks evidence.\nVERDICT: FAIL"
     } else if (active.template === "ultrawork" && (messageText.includes("Achieve this goal end to end") || messageText.includes("the reviewer rejected the work"))) {
       call = undefined; text = messageText.includes("Round 3:") ? "IOLAUS_ULTRAWORK_FIX2" : messageText.includes("Round 2:") ? "IOLAUS_ULTRAWORK_FIX1" : "IOLAUS_ULTRAWORK_WORK"
     } else if (active.template && messageText.includes("<iolaus-review-verdict>")) {
       // Scripted reviewer: first review fails, the re-review passes.
       call = undefined
       text = messageText.includes("Round 2:") ? "Looks right.\nVERDICT: PASS" : "Step 2 has no verification.\nVERDICT: FAIL"
     } else if (active.template && (messageText.includes("Write the work plan") || /the reviewer rejected the plan/i.test(messageText))) {
       call = undefined; text = /the reviewer rejected the plan/i.test(messageText) ? "IOLAUS_PLAN_V2" : "IOLAUS_PLAN_V1"
     } else if (active.template && messageText.includes("Execute the approved plan")) {
       call = undefined; text = "IOLAUS_EXECUTED"
     } else if (childNode) {
       call = undefined
       if (childNode[1] === "REVIEW") text = "IOLAUS_ROUTE_VERDICT_PASS"
       else if (childNode[1] === "QUICK" || childNode[1] === "ORACLE") text = `IOLAUS_LANE_RESULT_${childNode[1]}`
       else if (childNode[1] === "MOMUS") text = "No blockers found in the diff.\nVERDICT: PASS"
       else if (childNode[1]) text = `IOLAUS_FANIN_RESULT_${childNode[1]}`
      } else if (active.dag && tools.includes("flow_inspect")) {
       const priorOutput = (body.input ?? []).filter((item) => /^(function|custom_tool)_call_output$/.test(item?.type)).at(-1)?.output
       let runID
       let priorDagResult
       if (typeof priorOutput === "string") {
         try {
           priorDagResult = JSON.parse(priorOutput)
           if (priorDagResult?.run && priorDagResult?.events) priorDagResult = priorDagResult.run
           runID = priorDagResult?.runID
         } catch {}
       }
       // wait() blocks until a terminal state, so a run that pauses at a gate after work is observed through snapshot.
        if (runID && priorDagResult?.status === "running") await new Promise((done) => setTimeout(done, 1500))
        const waitingNode = priorDagResult?.nodes?.find?.((n) => n.status === "waiting_approval")
        const waitingGate = waitingNode?.definition?.id ?? waitingNode?.id ?? "gate"
       call = priorDagResult?.status === "completed" || priorDagResult?.status === "failed" || priorDagResult?.error
         ? undefined
         : runID && priorDagResult?.status === "paused"
           ? flowCommand({ action: "approve", run_id: runID, node_id: waitingGate, note: "QA approved" })
         : runID
            ? flowCommand({ action: priorDagResult?.status === "running" ? "snapshot" : "wait", run_id: runID })
           : active.template === "ultrawork"
              ? flowCommand({ action: "create", template: { template: "ultrawork", task: "IOLAUS_ULTRAWORK_TASK", review: true, iterations: 3, executor: "sisyphus", ...(active.gateless ? { gate: false } : {}) } })
           : active.template === "unavailable"
             ? flowCommand({ action: "create", template: { template: "plan-review", task: "IOLAUS_TEMPLATE_TASK", reviewer: "iolaus-no-such-lane" } })
           : active.template
             ? flowCommand({ action: "create", template: { template: "plan-review", task: "IOLAUS_TEMPLATE_TASK", executor: "sisyphus" } })
           : active.lanes
             ? flowCommand({ action: "create", definition: { name: "QA lanes", maxParallel: 2, nodes: [
                 { id: "quick", agent: "quick", prompt: "IOLAUS_DAG_NODE_QUICK", dependsOn: [] },
                 { id: "oracle", agent: "oracle", prompt: "IOLAUS_DAG_NODE_ORACLE", dependsOn: [] } ] } })
           : active.route
             ? flowCommand({ action: "create", definition: { name: "QA routing", maxParallel: 2, nodes: [
                 { id: "gate", kind: "gate", prompt: "IOLAUS_GATE_APPROVE_QA", dependsOn: [] },
                 { id: "review", agent: "sisyphus", model: "openai/gpt-5.5", prompt: "IOLAUS_DAG_NODE_REVIEW", dependsOn: ["gate"], inputs: [{ node: "gate" }] },
                 { id: "ship", agent: "sisyphus", model: "openai/gpt-5.5", prompt: "IOLAUS_DAG_NODE_SHIP", dependsOn: ["review"], when: { node: "review", field: "text", includes: "VERDICT_PASS" } },
                 { id: "fix", agent: "hephaestus", model: "openai/gpt-5.5", prompt: "IOLAUS_DAG_NODE_FIX", dependsOn: ["review"], when: { node: "review", field: "text", includes: "VERDICT_FAIL" } },
                 { id: "report", agent: "sisyphus", model: "openai/gpt-5.5", prompt: "IOLAUS_DAG_NODE_REPORT", dependsOn: ["ship", "fix"], inputs: [{ node: "*" }] } ] } })
           : active.fanin
             ? flowCommand({ action: "create", definition: { name: "QA fan-in", maxParallel: 2, nodes: [
                 { id: "a", agent: "sisyphus", model: "openai/gpt-5.5", prompt: "IOLAUS_DAG_NODE_A", dependsOn: [] },
                 { id: "b", agent: "hephaestus", model: "openai/gpt-5.5", prompt: "IOLAUS_DAG_NODE_B", dependsOn: [] },
                 { id: "merge", agent: "sisyphus", model: "openai/gpt-5.5", prompt: "IOLAUS_DAG_NODE_MERGE", dependsOn: ["a", "b"], inputs: [{ node: "*" }] } ] } })
           : active.momus
             // No plan path anywhere in the prompt: Momus must review the "diff" directly (general review mode)
             // instead of rejecting for missing input, and its rendered system prompt must carry the Iolaus plan path.
             ? flowCommand({ action: "create", definition: { name: "QA momus", maxParallel: 1, nodes: [
                 { id: "node", agent: "momus", model: "openai/gpt-5.5", prompt: "IOLAUS_DAG_NODE_MOMUS Review this diff for correctness; there is no plan involved:\ndiff --git a/src/a.ts b/src/a.ts\n+const x = 1\n+export default x", dependsOn: [] } ] } })
              : flowCommand({ action: "create", definition: { name: "QA DAG", maxParallel: 1, stages: [{ id: "node", agent: "sisyphus", model: "openai/gpt-5.5", prompt: "IOLAUS_DAG_NODE" }], gate: "Accept DSL result?" } })
       if (call?.name === "execute") {
         call.args.code = `const paths = search({ namespace: "flow" }).items.map(item => item.path);
           for (const method of ["start", "template", "amend", "snapshot", "node"]) {
             if (!paths.includes("tools.flow." + method)) throw new Error("Missing Flow method: " + method);
           }
           ${call.args.code}`
       }
     } else if ((active.astGrep || active.code) && tools.includes("execute")) {
       const outputs = (body.input ?? []).filter((item) => /^(function|custom_tool)_call_output$/.test(item?.type))
       // Remote MCP servers connect asynchronously after startup; retry until their tools are in the catalog.
       const pending = active.mcps && outputs.length && outputs.length < 8 && String(outputs.at(-1).output).includes("Unknown tool")
       if (pending) await new Promise((done) => setTimeout(done, 2000))
       if (active.astGrep) {
         const method = active.astMethod ?? "rewrite"
         const discover = `const items = search({ namespace: "ast_grep" }).items
           return { paths: items.map(i => i.path).sort(), signature: items.find(i => i.path === "tools.ast_grep.${method}")?.signature }`
         if (outputs.length < 2) call = { name: "execute", args: { code: outputs.length ? active.astGrep : discover } }
         else if (active.handoff && outputs.length === 2) {
           const preview = JSON.parse(outputs[1].output)
           if (preview.ok && preview.applied === false && preview.matches?.length === 2 && !preview.truncation?.truncated) {
             assert.equal(readFileSync(active.target, "utf8"), nestedSource)
             if (active.drift) writeFileSync(active.target, updatedSource)
             call = { name: "read", args: { path: "src/a.ts" } }
           }
         } else if (active.handoff && outputs.length === 3) {
           const lines = JSON.stringify(outputs[2].output).match(/console\.log\(add\(\d+, \d+\)\)/g)
           if (lines?.length === 2) call = patch(`*** Update File: src/a.ts\n@@\n${lines.map(line => `-${line}`).join("\n")}\n${lines.map(line => `+${line.replace("console.log", "logger.info")}`).join("\n")}`)
         }
       } else if (!outputs.length || pending) call = { name: "execute", args: { code: active.code } }
     } else if (active.nativeEdits && tools.length) {
       const turn = body.input.filter(item => /^(function|custom_tool)_call_output$/.test(item.type)).length
       call = active.nativeEdits[turn]
     } else if (active.verify && (tools.includes("patch") || tools.includes("edit"))) {
       // GPT model IDs get apply_patch (`patch`) instead of edit/write; drive whichever the host offers.
       const done = (body.input ?? []).some((item) => /^(function|custom_tool)_call_output$/.test(item?.type))
       const replacement = ['const x: number = "one"', "changed as requested by the user"].join(" // ")
       call = done ? undefined : tools.includes("patch")
         ? { name: "patch", args: { patchText: `*** Begin Patch\n*** Update File: src/a.ts\n@@\n-const x = 1\n+${replacement}\n*** End Patch` } }
          : { name: "edit", args: { path: "src/a.ts", oldString: "const x = 1", newString: replacement } }
     } else if (active.shell && tools.includes("shell")) {
       const done = (body.input ?? []).some((item) => /^(function|custom_tool)_call_output$/.test(item?.type))
       call = done ? undefined : { name: "shell", args: { command: "ls && git --version", description: "QA read-only shell" } }
     } else if (active.nativeRead && tools.includes("read") && !input.includes("IOLAUS_QA_NATIVE_READ_RESULT")) call = { name: "read", args: { path: "fixture.txt" } }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
    for (const event of events(text, call)) res.write(`data: ${JSON.stringify(event)}\n\n`)
    res.end("data: [DONE]\n\n")
  } catch (error) { errors.push(String(error)); res.writeHead(500).end("mock error") }
})
const TSC_BIN = join(root, "node_modules", ".bin", "tsc")
// IOLAUS_QA_ONLY=native,cross-session,fanin. No create prompt; prompt attempts only name a nonexistent session.
const sessionProbe = (native) => `
  const paths = search({ namespace: "opencode", limit: 100 }).items.map(i => i.path)
  const result = { paths, keys: [] }
  // 2.7 removes an entirely denied namespace from the proxy. Optional
  // chaining still invokes its getter. Keep probing both calls below.
  if (paths.some(path => path.startsWith("tools.opencode.session."))) result.keys = Object.keys(tools.opencode.session)
  try { result.created = (await tools.opencode.session.create({ title: "Empty QA control" })).sessionID }
  catch (e) { result.createError = String(e) }
  ${native ? "" : `try { result.delivered = await tools.opencode.session.prompt({ sessionID: "ses_nonexistentqa", text: "QA" }) }
  catch (e) { result.promptError = String(e) }`}
  return result`
const IOLAUS_AGENT_IDS = new Set(["sisyphus", "hephaestus", "prometheus", "atlas", "sisyphus-junior", "oracle", "librarian", "explore", "metis", "momus", "multimodal-looker"])
let GH_TOKEN
const AST_GREP_FIXTURE = "console.log(add(1, 2))\nconsole.log(\"hello\")\nconst x = 1\n"
const nestedSource = `console.log(add(1, 2))
console.log(add(3, 4))
declare function add(a: number, b: number): number
declare const logger: { info(value: string): void }
`
const updatedSource = nestedSource.replace("3, 4", "3, 40")
const rewriteArgs = '{ pattern: "console.log($A)", rewrite: "logger.info($A)", language: "typescript", paths: ["src"] }'
const legacyRewrite = `return await tools.ast_grep.rewrite({ ...${rewriteArgs}, apply: true })`
const fixYaml = "id: qa-log\nlanguage: TypeScript\nrule:\n  pattern: console.log($A)\nfix: logger.info($A)\n"
const patch = changes => ({ name: "patch", args: { patchText: `*** Begin Patch\n${changes}\n*** End Patch` } })
const replace = path => patch(`*** Update File: ${path}\n@@\n-const x = 1\n+const x = 2`)
const nativeScenario = (name, nativeEdits, options = {}) => ({ name, nativeEdits, enabled: true, agent: "sisyphus", ...options })
const planner = { agent: "prometheus", agentPermissions: true }
const adr = "docs/adr/change.md"
function receipts(home) {
  return JSON.parse(execFileSync("sqlite3", ["-readonly", "-json", join(home, "iolaus.db"),
    "SELECT kind,category,ok,summary,issue_count FROM session_receipts ORDER BY id"], { encoding: "utf8" }) || "[]")
}
let after
try {
  server.listen(0, "127.0.0.1"); await once(server, "listening")
  const mockURL = `http://127.0.0.1:${server.address().port}/v1`
  const only = process.env.IOLAUS_QA_ONLY ? new Set(process.env.IOLAUS_QA_ONLY.split(",")) : undefined
  // Iolaus is config-first: a scenario without its own models gets every lane on the mock model.
  const DEFAULT_MODELS = { agents: Object.fromEntries(["sisyphus", "hephaestus", "prometheus", "atlas", "sisyphus-junior", "oracle", "librarian", "explore", "metis", "momus", "multimodal-looker"].map((name) => [name, "openai/gpt-5.5"])),
    categories: Object.fromEntries(["visual-engineering", "ultrabrain", "deep-low", "deep-high", "artistry", "quick", "unspecified-low", "unspecified-high", "writing"].map((name) => [name, "openai/gpt-5.5"])) }
  for (const scenario of [
    ...["build", "sisyphus", "prometheus", "atlas", "explore", "quick", "momus"].map(agent => ({
      name: `cross-${agent}`, enabled: true, agent, agentPermissions: true, cross: true, ghOption: false,
    })),
    { name: "native", enabled: true, agent: "build", nativeRead: true },
    { name: "agent", enabled: true, agent: "sisyphus", nativeRead: true },
    { name: "disabled", enabled: false, agent: "build", nativeRead: true },
     { name: "mode", enabled: true, agent: "build", mode: "ultrawork" },
     { name: "dag", enabled: true, agent: "build", dag: true },
     { name: "fanin", enabled: true, agent: "build", dag: true, fanin: true },
     // background_task.defaultConcurrency 1 caps the run below its own maxParallel 2.
     { name: "fanin-serial", enabled: true, agent: "build", dag: true, fanin: true, concurrency: 1 },
     { name: "route", enabled: true, agent: "build", dag: true, route: true },
     // plan-review template through the real tool: Prometheus plans, Momus fails once, Prometheus revises, Momus passes, gate, Sisyphus executes.
     { name: "template", enabled: true, agent: "build", dag: true, template: true, models: { agents: { prometheus: "openai/gpt-5.5", momus: "openai/gpt-5.5", sisyphus: "openai/gpt-5.5" } } },
     { name: "template-unavailable", enabled: true, agent: "build", dag: true, template: "unavailable", models: { agents: { prometheus: "openai/gpt-5.5", sisyphus: "openai/gpt-5.5" } } },
     // /ultrawork is a DAG mode: the command text tells the primary to create the ultrawork template; the loop runs three rounds.
     { name: "ultrawork-dag", enabled: true, agent: "build", dag: true, mode: "ultrawork", template: "ultrawork", models: { agents: { momus: "openai/gpt-5.5", sisyphus: "openai/gpt-5.5" } } },
     // The same loop with `gate: false`: its review ends the graph, so the run must stay open across each growth.
     { name: "ultrawork-gateless", enabled: true, agent: "build", dag: true, mode: "ultrawork", template: "ultrawork", gateless: true, models: { agents: { momus: "openai/gpt-5.5", sisyphus: "openai/gpt-5.5" } } },
     { name: "lanes", enabled: true, agent: "build", dag: true, lanes: true, models: { agents: { oracle: "openai/gpt-5.6-sol#xhigh" }, categories: { quick: "openai/gpt-6-luna-fast#low" } } },
     // A momus DAG node reviewing a diff with no plan path anywhere in the prompt: Momus must review it directly
     // (general review mode) instead of rejecting for missing input, and must carry the Iolaus `.iolaus/plans` layout.
     { name: "momus", enabled: true, agent: "build", dag: true, momus: true },
     { name: "astgrep-explore", enabled: true, agent: "explore", agentPermissions: true, astMethod: "search",
       astGrep: 'const r = await tools.ast_grep.search({ pattern: "console.log($A)", language: "typescript", paths: ["src"] }); return { tools: Object.keys(tools.ast_grep).sort(), ok: r.ok, count: r.matches.length, lines: r.matches.map((m) => m.path + ":" + m.range.start.line), first: r.matches[0].metavariables.single.A }' },
     { name: "astgrep-rewrite", enabled: true, agent: "build", astGrep: legacyRewrite },
     { name: "astgrep-deny", enabled: true, ...planner, astGrep: legacyRewrite },
     { name: "user-prometheus", enabled: true, ...planner, userOwned: true, astGrep: legacyRewrite },
     ...[false, true].map(drift => ({ name: drift ? "astgrep-native-drift" : "astgrep-native", enabled: true, agent: "sisyphus", handoff: true, drift,
       astGrep: `return await tools.ast_grep.rewrite(${rewriteArgs})` })),
     ...[false, true].map(ruleFile => ({ name: ruleFile ? "astgrep-scan-file" : "astgrep-scan", enabled: true, agent: "build", astMethod: "scan", ruleFile,
       astGrep: `const args = ${JSON.stringify({ paths: ["src"], ...(ruleFile ? { ruleFile: "fix.yml" } : { inlineRules: fixYaml }) })};
         const preview = await tools.ast_grep.scan({...args, apply: false}); return { preview, denied: await tools.ast_grep.scan({...args, apply: true}) }` })),
     { name: "planner-adr", enabled: true, agent: "prometheus", agentPermissions: true,
       astGrep: 'const rewrite = tools.ast_grep.rewrite, args = {pattern: "console.log($A)", rewrite: "logger.info($A)", language: "typescript", paths: ["src/docs/adr/example.ts"]}; const preview = await rewrite({...args, reference: "outside"}); const external = await rewrite({...args, reference: "outside", apply: true}); const local = await rewrite({...args, apply: true}); return {preview, external, local}' },
     // Omit mcps entirely: [] would mask the default registration policy.
     { name: "mcps-default", enabled: true, agent: "librarian", agentPermissions: true, defaultMcps: true,
       code: 'return Object.keys(tools)' },
     // Explicit opt-in: both built-in remote MCP servers answer real read-only queries.
     { name: "mcps-librarian", enabled: true, agent: "librarian", agentPermissions: true, mcps: ["context7", "grep_app"],
       code: 'const found = search({ query: "context7 grep_app", limit: 20 }).items.map((i) => i.path).filter((p) => p.includes("context7") || p.includes("grep_app")).sort(); const lib = await tools.context7["resolve-library-id"]({ libraryName: "react", query: "useEffect cleanup" }); const code = await tools.grep_app.searchGitHub({ query: "useEffect(() => {", language: ["TypeScript", "TSX"] }); const text = JSON.stringify(code); return { found, lib: JSON.stringify(lib).slice(0, 300), grepHit: text.includes("useEffect(() => {"), code: text.slice(0, 300) }' },
     { name: "mcps-off", enabled: true, agent: "librarian", agentPermissions: true, code: 'return Object.keys(tools)' },
     // Read-only gh is shared by research profiles; gh: false removes it.
     { name: "gh-librarian", enabled: true, agent: "librarian", agentPermissions: true, gh: true,
       code: 'const repo = await tools.gh.repo({ repo: "cli/cli" }); const c = await tools.gh.clone({ repo: "cli/cli", depth: 2 }); const log = await tools.gh.log({ clone: c.path, count: 1 }); const read = await tools.ast_grep.search({ pattern: "package $NAME", language: "go", paths: [c.path], maxMatches: 1 }); return { name: repo.data && repo.data.name, cloned: c.ok, path: c.path, cloneRead: read.ok, cloneMatches: read.matches && read.matches.length, sha: log.commits && log.commits[0] && log.commits[0].sha, tools: Object.keys(tools.gh).sort() }' },
     { name: "gh-explore", enabled: true, agent: "explore", agentPermissions: true, gh: true, code: 'let denied = null; try { const r = await tools.gh.repo({ repo: "cli/cli" }); denied = { ok: r.ok, name: r.data && r.data.name } } catch (e) { denied = { thrown: String(e).slice(0, 200) } }; return { has: Object.keys(tools).includes("gh"), call: denied }' },
     { name: "gh-off", enabled: true, agent: "librarian", agentPermissions: true, gh: false, ghOption: false, code: 'return { has: Object.keys(tools).includes("gh") }' },
     // Specialist deny lists (OMO): explore runs shell but loses edit and delegation; multimodal-looker keeps only read.
     { name: "explore-shell", enabled: true, agent: "explore", agentPermissions: true, shell: true },
     { name: "looker-read-only", enabled: true, agent: "multimodal-looker", agentPermissions: true, nativeRead: true, gh: true },
     // Post-edit verification: the edit introduces a type error and a request-explaining comment; tsc runs on the fixture project.
     { name: "verify-edit", enabled: true, agent: "sisyphus", verify: "tsc" },
     { name: "verify-off", enabled: true, agent: "sisyphus", verify: "off", verifyOption: false },
     { name: "verify-non-gpt", enabled: true, agent: "sisyphus", verify: "tsc", model: "claude-opus-4-8" },
     { name: "verify-without-receipts", enabled: true, agent: "sisyphus", verify: "tsc", claimReceipt: false },
     nativeScenario("native-user-prometheus", [replace("src/a.ts")], { ...planner, userOwned: true }),
     nativeScenario("native-user-denied", [replace("src/a.ts")], { ...planner, userOwned: true }),
     nativeScenario("native-indented", [patch("  *** Update File: src/a.ts\n@@\n-const x = 1\n+const x = 2")]),
     nativeScenario("native-context", [patch("*** Update File: src/a.ts\n@@\n-const x = 1\n+const x = 2\n  *** Add File: example.ts\n  *** Move to: example.ts")]),
     { name: "native-no-editor", enabled: true, agent: "sisyphus", nativeRead: true },
     nativeScenario("native-planner", [replace("src/a.ts"), replace(adr)], planner),
     nativeScenario("native-edit-write", [
       { name: "edit", args: { path: "src/a.ts", oldString: "const x = 1", newString: "const x = 2" } },
       { name: "write", args: { path: "src/new.ts", content: "export const y = 2\n" } },
     ], { model: "claude-opus-4-8" }),
     nativeScenario("native-multi", [patch("*** Update File: src/a.ts\n*** Move to: src/moved.ts\n@@\n-const x = 1\n+const x = 2\n*** Add File: src/new.ts\n+export const y = 2\n*** Delete File: old.txt")]),
     nativeScenario("native-delete", [patch("*** Delete File: src/a.ts")]),
     nativeScenario("native-edit-error", [patch("*** Update File: src/a.ts\n@@\n-nonexistent\n+bad")]),
     nativeScenario("native-move-denied", [patch("*** Update File: src/a.ts\n*** Move to: ../outside.ts\n@@\n-const x = 1\n+const x = 2")]),
     ...["disabled", "missing", "no-execute"].map(astControl => ({
       name: `astgrep-${astControl}`, enabled: true, agent: "sisyphus", astControl, verify: "tsc",
     })),
  ]) {
    if (only && !only.has(scenario.name) && !(scenario.cross && only.has("cross-session"))) continue
    active = scenario
    const home = join(sandbox, scenario.name, "home"), project = join(home, "project")
    mkdirSync(project, { recursive: true })
    const config = join(sandbox, scenario.name, "config")
    mkdirSync(join(config, "opencode"), { recursive: true })
    const trace = join(evidence, `${scenario.name}-trace.ndjson`)
    if (scenario.gh && !GH_TOKEN) {
      try { GH_TOKEN = execFileSync("gh", ["auth", "token"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || undefined } catch {}
    }
    const env = { PATH: process.env.PATH, TMPDIR: sandbox, HOME: home, USERPROFILE: home, PWD: project,
      XDG_CONFIG_HOME: config, XDG_DATA_HOME: join(home,"data"), XDG_CACHE_HOME: join(home,"cache"), XDG_STATE_HOME: join(home,"state"),
      OPENCODE_TEST_HOME: home, OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1", IOLAUS_TRACE: trace, OPENAI_API_KEY: "fake-key",
      // gh scenarios only: the sandbox HOME has no gh login, so pass the user's token through the environment (never written to disk).
      ...(scenario.gh && GH_TOKEN ? { GH_TOKEN } : {}) }
    if (scenario.name === "gh-librarian") {
      const canonicalTemp = join(home, "clone-temp"), rawTemp = join(home, "clone-temp-link")
      mkdirSync(canonicalTemp)
      symlinkSync(canonicalTemp, rawTemp)
      env.TMPDIR = rawTemp
    }
    const iolausHome = join(home, ".iolaus")
    mkdirSync(iolausHome, { recursive: true })
    env.IOLAUS_HOME = iolausHome
    if (scenario.astControl === "missing") env.IOLAUS_AST_GREP_BIN = join(home, "absent-ast-grep")
    writeFileSync(join(iolausHome, "iolaus.json"), JSON.stringify({ enabled: scenario.enabled, claimReceipt: scenario.claimReceipt, astGrep: scenario.astControl !== "disabled", mcps: scenario.defaultMcps ? undefined : scenario.mcps ?? [], ...(scenario.ghOption === undefined ? {} : { gh: scenario.ghOption }), ...(scenario.verifyOption === undefined ? {} : { verify: scenario.verifyOption }), models: scenario.models ?? DEFAULT_MODELS, ...(scenario.concurrency ? { background_task: { defaultConcurrency: scenario.concurrency } } : {}) }))
    const model = scenario.model ?? "gpt-5.5"
    const settings = { plugins: [{ package: join(root,"dist") }],
      ...(scenario.cross ? { experimental: { subagent_depth: 2 } } : {}),
      model: `openai/${model}`, default_agent: "build", ...(scenario.agentPermissions ? {} : { permissions: [{ action: "*", resource: "*", effect: "allow" }] }),
      provider: { openai: { options: { apiKey: "fake-key", baseURL: mockURL }, models: { [model]: { tool_call: true, limit: { context: 200000, output: 8192 } } } } } }
    if (scenario.name === "native-move-denied") settings.permissions.push({ action: "external_directory", resource: "*", effect: "deny" })
    if (scenario.astControl === "no-execute") settings.permissions.push({ action: "execute", resource: "*", effect: "deny" })
    if (scenario.name === "native-no-editor") settings.permissions.push({ action: "edit", resource: "*", effect: "deny" })
    if (scenario.userOwned) settings.agents = { prometheus: {
      system: "QA_USER_OWNED_PROMETHEUS", mode: "primary",
      permissions: [{ action: "edit", resource: "src/a.ts", effect: scenario.name === "native-user-denied" ? "deny" : "allow" }],
    } }
    if (scenario.name === "planner-adr") {
      const outside = join(home, "external-project")
      settings.references = { outside: { path: outside } }
      for (const base of [project, outside]) {
        mkdirSync(join(base, "src/docs/adr"), { recursive: true })
        writeFileSync(join(base, "src/docs/adr/example.ts"), "console.log(1)\n")
      }
    }
    writeFileSync(join(config,"opencode/opencode.json"), JSON.stringify(settings))
    writeFileSync(join(project,"fixture.txt"), "IOLAUS_QA_NATIVE_READ_RESULT\n")
    if (scenario.astGrep) { mkdirSync(join(project, "src"), { recursive: true }); writeFileSync(join(project, "src", "a.ts"), AST_GREP_FIXTURE) }
    if (scenario.ruleFile) writeFileSync(join(project, "fix.yml"), fixYaml)
    if (scenario.verify || scenario.nativeEdits || scenario.handoff) {
      mkdirSync(join(project, "src"), { recursive: true })
      scenario.target = join(project, "src/a.ts")
      writeFileSync(scenario.target, scenario.handoff ? nestedSource : "const x = 1\nexport default x\n")
      writeFileSync(join(project, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, noEmit: true, types: [] }, include: ["src"] }))
      mkdirSync(join(project, "node_modules", ".bin"), { recursive: true })
      symlinkSync(TSC_BIN, join(project, "node_modules", ".bin", "tsc"))
      if (scenario.nativeEdits) {
        if (scenario.name === "native-context") writeFileSync(join(project, "src/a.ts"), "/*\nconst x = 1\n *** Add File: example.ts\n *** Move to: example.ts\n*/\n")
        mkdirSync(dirname(join(project, adr)), { recursive: true })
        writeFileSync(join(project, adr), "const x = 1\n")
        writeFileSync(join(project, "old.txt"), "original\n")
      }
    }
    const fixture = { project, env }
    writeFileSync(join(evidence, `${scenario.name}-isolation.json`), JSON.stringify({ project, env: Object.fromEntries(Object.entries(env).filter(([k]) => k !== "PATH" && k !== "OPENAI_API_KEY" && k !== "GH_TOKEN")), ghTokenPassed: Boolean(env.GH_TOKEN) },null,2))
    if ((scenario.name === "native" || scenario.cross) && !hostVersion) {
       // The host updates often: accept any release on the plugin SDK's major line that is not older than the SDK pin.
       await check("host version", async () => {
         const r = await run("version", ["--version"], fixture); assert.equal(r.code,0)
         hostVersion = r.output.match(/(\d+)\.(\d+)\.(\d+)/)?.[0]
         assert.ok(hostVersion, `no version in: ${r.output}`)
         const [host, pin] = [hostVersion, SDK_PIN].map((v) => v.split(".").map(Number))
         assert.equal(host[0], pin[0], `host ${hostVersion} is off the plugin SDK major line ${SDK_PIN}`)
         assert.ok(host[1] > pin[1] || (host[1] === pin[1] && host[2] >= pin[2]), `host ${hostVersion} is older than the plugin SDK pin ${SDK_PIN}`)
       })
      await check("run help", async () => { const r = await run("help", ["run","--help"], fixture); assert.equal(r.code,0) })
    }
    await check(`${scenario.name}: live session`, async () => {
      const args = ["run", "--standalone", "--auto", "--print-logs", "--agent", scenario.agent, "--model", settings.model]
       args.push(scenario.template === "ultrawork" ? `/ultrawork IOLAUS_ULTRAWORK_TASK`
         : scenario.mode ? `/${scenario.mode} Read fixture.txt and report the result.`
         : scenario.dag ? "Run an Iolaus DAG and report the completed node result."
         : scenario.nativeRead ? "Read fixture.txt and report the result." : "Return IOLAUS_QA_DONE.")
       const result = await run(scenario.name,args,fixture)
        const nativeGate = scenario.name === "dag" || scenario.route || scenario.template === true || (scenario.template === "ultrawork" && !scenario.gateless)
       assert.equal(result.code, nativeGate ? 1 : 0)
       if (nativeGate) assert.match(result.output, /Cancelled a request for input this run cannot answer: Flow gate/)
      const traces = existsSync(trace) ? readFileSync(trace,"utf8").trim().split("\n").filter(Boolean).map(JSON.parse) : []
      assert.ok(traces.some((t) => t.event === "iolaus.loaded" && t.enabled === scenario.enabled), "Plugin did not load")
       // /ultrawork and /hyperplan switch the session to their owning agent (Sisyphus, Prometheus), which then renders.
       const owned = scenario.mode === "ultrawork" || scenario.mode === "hyperplan"
       assert.equal(traces.some((t) => t.event === "iolaus.agent.rendered"), (!scenario.userOwned && (IOLAUS_AGENT_IDS.has(scenario.agent) || scenario.agent === "quick")) || owned || (Boolean(scenario.dag) && scenario.template !== "unavailable"))
       if (owned && scenario.enabled) assert.ok(traces.some((t) => t.event === "iolaus.command.agent" && t.to === (scenario.mode === "ultrawork" ? "sisyphus" : "prometheus") && t.ok), "mode command did not switch to its owning agent")
       if (scenario.enabled) {
         // Display names drop the namespace; ids keep it; the host's own Explore keeps ours distinguishable.
         const named = Object.fromEntries(traces.filter((t) => t.event === "iolaus.agent.model").map((t) => [t.agent, t.name]))
         // Config-first: only configured lanes register, so names are checked on the default all-lanes config.
         if (!scenario.models) {
           assert.equal(named["sisyphus"], "Sisyphus", `sisyphus display name: ${named["sisyphus"]}`)
           assert.equal(named["deep-high"], "Deep High", `deep-high display name: ${named["deep-high"]}`)
           assert.equal(named["explore"], "Explore", `explore display name: ${named["explore"]}`)
           assert.ok(traces.some((t) => t.event === "iolaus.agent.replaced" && t.agent === "explore"), "Iolaus did not take over the host's explore agent")
         }
         // agent-home: the user layer is provisioned under the sandbox HOME only, and every rendered prompt carries the home contract.
         const ready = traces.find((t) => t.event === "iolaus.home.ready")
         assert.ok(ready, "iolaus.home.ready trace missing")
         assert.equal(ready.user, join(home, ".iolaus"), `user layer escaped the sandbox: ${ready.user}`)
         assert.ok(ready.project.startsWith(project), `project layer outside the project: ${ready.project}`)
         assert.ok(existsSync(join(home, ".iolaus", "README.md")), "user layer README missing")
         assert.ok(!existsSync(join(home, ".iolaus", "agent")), "Iolaus must not provision an agent/ directory (skills and memory are the host's)")
         assert.ok(!existsSync(join(project, ".iolaus", "plans")), "project plans dir was pre-created")
         const rendered = requests.filter((r) => r.scenario === scenario.name && r.instructions.includes("<iolaus-native-contract>"))
         if (rendered.length) assert.ok(rendered.every((r) => r.instructions.includes(`<iolaus-home>Iolaus config: ${join(home, ".iolaus", "iolaus.json")}`)), "rendered prompt lacks the home contract")
       }
       assert.equal(traces.some((t) => t.event === "iolaus.mode.rendered"), Boolean(scenario.mode))
       if (scenario.dag && scenario.template !== "unavailable") {
         assert.ok(traces.some((t) => t.event === "iolaus.dag.run.started"), "DAG run did not start")
         assert.ok(traces.some((t) => t.event === "iolaus.dag.node.completed"), "DAG node did not complete")
       }
      const captured = requests.filter((r) => r.scenario === scenario.name)
      assert.ok(captured.length)
      if (scenario.cross) {
        const owner = captured.find(r => r.tools.includes("execute"))
        assert.ok(owner, "missing Code Mode control")
        const outputs = captured.flatMap(r => JSON.parse(r.input).filter(item => /^(function|custom_tool)_call_output$/.test(item.type)).map(item => String(item.output)))
        const probe = JSON.parse(outputs[0])
        const native = scenario.agent === "build"
        for (const method of ["create", "prompt"]) {
          assert.equal(probe.paths.includes(`tools.opencode.session.${method}`), native)
          assert.equal(probe.keys.includes(method), native)
          assert.ok(captured.every(r => !r.tools.includes(`opencode_session_${method}`)))
          if (!native) {
            assert.ok(!owner.instructions.includes(`tools.opencode.session.${method}(`))
            assert.match(probe[`${method}Error`], /not a function|undefined|Unknown tool/i)
          }
        }
        if (native) assert.match(probe.created, /^ses_/)
        if (scenario.agent === "sisyphus") {
          const child = outputs.find(output => output.includes("[iolaus session]"))
          const denied = JSON.parse(child)
          for (const method of ["create", "prompt"]) assert.match(denied[`${method}Error`], /verified native caller ancestry/)
          assert.ok(traces.some(t => t.event === "iolaus.subagent.observed" && t.agent === "general" && t.nested))
          assert.ok(captured.some(r => r.input.includes("QA_LEAF_OK")), "nested general did not return")
        }
      }
       assert.ok(captured.every((r) => !r.tools.some((t) => ["task","workflow","hashline_edit","background_output","todowrite","iolaus_dag"].includes(t) || t?.startsWith("team_"))))
        assert.ok(captured.every((record) => !record.tools.includes("iolaus_flow")), "legacy Flow tool was exposed")
        if (scenario.dag) {
          const owner = captured.find((record) => record.tools.includes("flow_inspect") && record.tools.includes("flow_control"))
          assert.ok(owner, "native Flow tools were not exposed")
          const catalog = owner.instructions.slice(owner.instructions.indexOf("# Code Mode"))
          assert.match(catalog, /^- flow\b/m)
          for (const method of ["start", "template", "amend"]) assert.ok(catalog.includes(`tools.flow.${method}(`), `missing pinned ${method}`)
          for (const method of ["snapshot", "node"]) assert.ok(!catalog.includes(`tools.flow.${method}(`), `unexpected pinned ${method}`)
        }
       // Sisyphus lists the specialists with OMO's prompt metadata, so their delegation triggers reach its prompt; the native agent's prompt has none.
       if (scenario.name === "agent") {
         const sisyphus = captured.find((r) => r.instructions.includes("<iolaus-native-contract>"))
         assert.ok(sisyphus, "Sisyphus prompt was not captured")
         for (const id of ["oracle", "explore", "librarian", "metis", "momus"]) assert.ok(sisyphus.instructions.includes(`→ \`${id}\` - `), `delegation trigger for ${id} missing from the Sisyphus prompt`)
       }
       if (scenario.name === "native") assert.ok(captured.every((r) => !r.instructions.includes("→ `oracle` - ")), "native agent prompt carries Iolaus delegation triggers")
        if (scenario.fanin) {
          const merge = captured.map(messageText).find((text) => text.includes("IOLAUS_DAG_NODE_MERGE"))
         assert.ok(merge, "Fan-in merge child was not prompted")
         const inputs = JSON.parse(merge.match(/<iolaus-dag-inputs>(.*?)<\/iolaus-dag-inputs>/s)[1])
         assert.deepEqual(inputs.map((i) => i.node), ["a", "b"], "Fan-in did not expand to every dependency")
         assert.ok(inputs[0].value.text.includes("IOLAUS_FANIN_RESULT_A") && inputs[1].value.text.includes("IOLAUS_FANIN_RESULT_B"), "Fan-in payloads missing")
         assert.deepEqual(inputs.map((i) => i.provenance.agent), ["sisyphus", "hephaestus"], "Fan-in provenance agent missing")
         assert.ok(inputs.every((i) => typeof i.provenance.sessionID === "string" && i.provenance.sessionID.startsWith("ses_")), "Fan-in provenance sessionID missing")
         assert.equal(traces.filter((t) => t.event === "iolaus.dag.node.completed").length, 3, "Expected three completed fan-in nodes")
        // maxParallel 2 admits both independent roots before either completes; defaultConcurrency 1 admits one.
        const firstCompleted = Math.min(...traces.filter((t) => t.event === "iolaus.dag.node.completed").map((t) => t.sequence))
        const rootsReady = traces.filter((t) => t.event === "iolaus.dag.node.ready" && ["a", "b"].includes(t.nodeID) && t.sequence < firstCompleted).length
        assert.equal(rootsReady, scenario.concurrency ?? 2, "Independent roots ignored the concurrency limit")
       }
       if (scenario.astGrep || scenario.verify) {
         for (const request of captured.filter(r => r.tools.length)) {
           assert.doesNotMatch(request.instructions, /^  - tools\.ast_grep\.(search|rewrite|scan)\(|Use tools\.ast_grep\.search|Prefer ast_grep\.search/m, "AST schema or preference present")
           if (scenario.astControl) {
             assert.equal(request.tools.includes("execute"), scenario.astControl !== "no-execute")
             assert.ok(["read", "grep", "patch"].every(tool => request.tools.includes(tool)))
             assert.doesNotMatch(request.instructions, /\bast_grep\b/)
           }
         }
         if (scenario.astControl && scenario.astControl !== "no-execute") {
           assert.ok(traces.some(t => t.event === "iolaus.ast_grep.unavailable" && t.enabled === (scenario.astControl === "missing")))
         }
         if (scenario.verify) assert.ok(!traces.some(t => t.event === "iolaus.ast_grep.call"))
       }
       if (scenario.astGrep) {
         assert.ok(traces.some((t) => t.event === "iolaus.ast_grep.registered" && t.binary), "ast_grep tools were not registered")
         const withTools = captured.filter((r) => r.tools.includes("execute"))
         assert.ok(withTools.length, "execute was not offered to the agent")
         const catalog = withTools[0].instructions.slice(withTools[0].instructions.indexOf("# Code Mode"))
         assert.match(catalog, /^- ast_grep\b/m)
         const outputs = JSON.parse(withTools.at(-1).input).filter(item => /^(function|custom_tool)_call_output$/.test(item?.type)).map(item => item.output)
         assert.equal(outputs.length, scenario.handoff ? 4 : 2, JSON.stringify(outputs).slice(-600))
         const discovery = JSON.parse(outputs[0])
         const names = scenario.agent === "explore" ? ["scan", "search"] : ["rewrite", "scan", "search"]
         assert.deepEqual(discovery.paths, names.map(name => `tools.ast_grep.${name}`))
         const method = scenario.astMethod ?? "rewrite"
         assert.ok(discovery.signature?.startsWith(`tools.ast_grep.${method}(`))
         if (method !== "search") {
           assert.match(discovery.signature, /Preview only.*true is rejected/)
           assert.doesNotMatch(discovery.signature, /--update-all|write .* to disk/i)
         }
         const out = pretty(outputs[1])
         const calls = traces.filter((t) => t.event === "iolaus.ast_grep.call")
         const source = readFileSync(join(fixture.project, "src", "a.ts"), "utf8")
         if (scenario.name === "astgrep-explore") {
           assert.deepEqual(JSON.parse(out).tools, ["scan", "search"])
           assert.match(out, /"count": 2/, `structured search result missing: ${out}`)
           assert.ok(out.includes("src/a.ts:1") && out.includes("src/a.ts:2"), `match locations missing: ${out}`)
           assert.match(out, /"first": "add\(1, 2\)"/, `metavariable capture missing: ${out}`)
           assert.ok(calls.some((t) => t.tool === "search" && t.ok && t.agent === "explore" && t.matches === 2), "search call trace missing")
           assert.equal(source, AST_GREP_FIXTURE)
         }
         if (scenario.userOwned) assert.ok(withTools[0].instructions.includes("QA_USER_OWNED_PROMETHEUS"))
         const payload = JSON.parse(out)
         const rows = receipts(iolausHome)
         const ran = traces.filter(t => t.event === "iolaus.verify.ran")
         assert.ok(calls.every(t => t.tool === method && !t.applied), JSON.stringify(calls))
         if (!scenario.handoff) {
           assert.equal(source, AST_GREP_FIXTURE)
           assert.deepEqual(rows, [])
           assert.deepEqual(ran, [])
         }
         if (scenario.handoff || method === "scan" || scenario.name === "planner-adr") {
           const preview = scenario.handoff ? payload : payload.preview
           const expected = scenario.name === "planner-adr" ? ["console.log(1)"] : (scenario.handoff ? nestedSource : AST_GREP_FIXTURE).split("\n").slice(0, 2)
           assert.equal(preview.ok, true, out)
           assert.equal(preview.applied, false)
           assert.equal(preview.truncation.truncated, false)
           assert.equal(preview.counts.plannedMatches, expected.length)
           assert.deepEqual(preview.matches.map(m => [m.range.start.line, m.text, m.replacement]), expected.map((line, i) => [i + 1, line, line.replace("console.log", "logger.info")]))
           assert.ok(calls[0].ok && calls[0].matches === expected.length)
         }
         if (scenario.handoff) {
           assert.equal(calls.length, 1)
           const current = scenario.drift ? updatedSource : nestedSource
           const readback = JSON.stringify(outputs[2])
           for (const line of current.trim().split("\n")) assert.ok(readback.includes(line), readback)
           assert.equal(source, current.replaceAll("console.log", "logger.info"))
           const diagnostics = JSON.stringify(outputs[3])
           assert.ok(diagnostics.includes("[iolaus verify] 2 issues"), diagnostics)
           for (const line of [1, 2]) assert.match(diagnostics, new RegExp(`tsc: src/a.ts:${line}.*TS2345`))
           assert.equal(ran.length, 1)
           assert.deepEqual(rows.filter(r => r.kind === "mutation").map(r => [r.category, r.ok, r.summary]), [["patch", 1, JSON.stringify([scenario.target])]])
           assert.deepEqual(rows.filter(r => r.kind === "verify").map(r => [r.category, r.ok, r.issue_count]), [["tsc", 0, 2]])
         } else if (method !== "search") {
           const adrCase = scenario.name === "planner-adr"
           if (adrCase) for (const base of [project, join(home, "external-project")]) {
             assert.equal(readFileSync(join(base, "src/docs/adr/example.ts"), "utf8"), "console.log(1)\n")
           }
           const denied = adrCase ? [payload.external, payload.local] : [method === "scan" ? payload.denied : payload]
           assert.deepEqual(calls.filter(t => !t.ok).map(t => t.code), denied.map(r => r.error?.code))
           for (const r of denied) {
             assert.equal(r.ok, false, out)
             assert.notEqual(r.applied, true)
              assert.equal(r.error.code, "PREVIEW_ONLY", out)
              assert.equal(r.error.phase, "preflight")
              assert.equal(r.error.retryable, false)
             assert.match(r.error.message, /native editor/i)
           }
         }
       }
       if (scenario.code) {
         const withTools = captured.filter((r) => r.tools.includes("execute"))
         assert.ok(withTools.length, "execute was not offered to the agent")
         const catalog = withTools.at(-1).instructions.slice(withTools.at(-1).instructions.indexOf("# Code Mode"))
         const outputs = captured.flatMap((r) => JSON.parse(r.input).filter((item) => /^(function|custom_tool)_call_output$/.test(item?.type)).map((item) => typeof item.output === "string" ? item.output : JSON.stringify(item.output)))
         assert.ok(outputs.length, "execute returned no output to the model")
         const out = pretty(outputs.at(-1))
         const registered = traces.find((t) => t.event === "iolaus.mcp.registered")
         if (scenario.defaultMcps) {
           assert.deepEqual(registered?.registered, ["grep_app"])
           assert.ok(!JSON.parse(out).includes("context7"), "unexpected Context7 Code Mode namespace")
           for (const { tools, instructions } of withTools) {
             assert.ok(tools.includes("shell"), "Librarian lacks the native shell")
             assert.match(instructions, /ctx7 search/)
             assert.doesNotMatch(instructions, /<server name="context7">|context7:context7-mcp|tools\.context7|ctx7 setup/)
           }
         }
         if (scenario.name === "mcps-librarian") {
           for (const { instructions } of withTools) assert.doesNotMatch(instructions, /CTX7_TELEMETRY_DISABLED=1 ctx7 search/)
           assert.deepEqual(registered?.registered, ["context7", "grep_app"], "built-in MCP servers were not registered")
           // The system-prompt catalog is rendered once per session, before remote servers finish connecting,
           // so the runtime catalog (Code Mode `search`) is the authority for MCP namespaces.
           assert.match(out, /tools\.context7\[\\?"query-docs\\?"\]/, `context7 query-docs missing from runtime catalog: ${out}`)
           assert.match(out, /tools\.context7\[\\?"resolve-library-id\\?"\]/, `context7 resolve-library-id missing from runtime catalog: ${out}`)
           assert.match(out, /tools\.grep_app\.searchGitHub/, `grep_app.searchGitHub missing from runtime catalog: ${out}`)
           assert.match(out, /\/reactjs\/react\.dev|\/facebook\/react|\/websites\/react_dev/i, `context7 did not resolve react: ${out}`)
           assert.match(out, /"grepHit": true/, `grep_app returned no useEffect match: ${out}`)
           assert.ok(!out.includes("No results found"), `grep_app returned no results: ${out}`)
           assert.ok(!out.includes("PERMISSION_DENIED") && !out.includes("permission"), `MCP call was denied for librarian: ${out}`)
         }
         if (scenario.name === "gh-librarian") {
           assert.ok(traces.some((t) => t.event === "iolaus.gh.registered" && t.authenticated), "gh tools were not registered")
           assert.match(catalog, /^- gh\b/m, `gh namespace missing from librarian catalog: ${catalog.slice(0, 400)}`)
           assert.match(out, /"name": "cli"/, `gh.repo did not return cli/cli: ${out}`)
           assert.match(out, /"cloned": true/, `gh.clone failed: ${out}`)
           assert.match(out, /"cloneRead": true/, `realpath clone search was denied: ${out}`)
           assert.match(out, /"cloneMatches": 1/, `clone search found no Go package: ${out}`)
           assert.match(out, /"sha": "[0-9a-f]{40}"/, `gh.log returned no commit: ${out}`)
           const clonePath = out.match(/"path": "([^"]+)"/)?.[1]
           assert.ok(clonePath && clonePath.includes("/iolaus-gh-"), `clone path not under the gh temp root: ${clonePath}`)
           assert.notEqual(env.TMPDIR, realpathSync(env.TMPDIR), "clone fixture must exercise a symlinked temp root")
           assert.ok(clonePath.startsWith(`${realpathSync(env.TMPDIR)}/iolaus-gh-`), "clone did not use the realpath temp root")
           assert.ok(existsSync(join(clonePath, "README.md")), "clone directory missing on disk")
           rmSync(join(clonePath, ".."), { recursive: true, force: true })
           assert.ok(traces.filter((t) => t.event === "iolaus.gh.call" && t.ok).map((t) => t.tool).includes("clone"), "gh.call trace missing")
         }
         if (scenario.name === "gh-explore") {
           assert.match(catalog, /^- gh\b/m, "read-only explore lacks the gh namespace")
           assert.match(out, /"name": "cli"/, `explore could not call gh.repo: ${out}`)
           assert.ok(traces.some((t) => t.event === "iolaus.gh.call" && t.agent === "explore" && t.tool === "repo" && t.ok), "gh.repo did not run for explore")
         }
         if (scenario.name === "gh-off") {
           assert.ok(traces.some((t) => t.event === "iolaus.gh.unavailable" && t.enabled === false), "gh: false did not disable registration")
           assert.match(out, /"has": false/, `gh: false still exposed tools: ${out}`)
         }
         if (scenario.name === "mcps-off") {
           assert.equal(registered, undefined, "mcps: [] must not register servers")
           assert.ok(!catalog.includes("context7") && !catalog.includes("grep_app"), "disabled MCP namespaces leaked into the catalog")
           assert.ok(!out.includes("context7") && !out.includes("grep_app"), `disabled MCP namespaces leaked into tools: ${out}`)
         }
       }
       if (scenario.lanes) {
         const pinned = Object.fromEntries(traces.filter((t) => t.event === "iolaus.agent.model").map((t) => [t.agent, `${t.model}${t.variant ? `#${t.variant}` : ""}|${t.source}`]))
         assert.equal(pinned["oracle"], "openai/gpt-5.6-sol#xhigh|config", "oracle lane did not follow models config")
         assert.equal(pinned["quick"], "openai/gpt-6-luna-fast#low|config", "quick lane did not follow models config")
         // Config-first: lanes the config does not name have no built-in default and are not registered.
         assert.equal(pinned["sisyphus"], undefined, "an unconfigured agent lane must not be pinned")
         assert.equal(pinned["deep-high"], undefined, "an unconfigured category lane must not be pinned")
         assert.ok(traces.some((t) => t.event === "iolaus.agent.hidden" && t.agent === "sisyphus"), "unconfigured sisyphus lane was not hidden")
         assert.ok(traces.some((t) => t.event === "iolaus.category.hidden" && t.category === "deep-high"), "unconfigured deep-high lane was not hidden")
         const messageText = (r) => JSON.parse(r.input).filter((item) => item?.type === "message").flatMap((item) => item.content ?? []).map((part) => part?.text ?? "").join("\n")
         const quick = captured.find((r) => messageText(r).includes("IOLAUS_DAG_NODE_QUICK"))
         const oracle = captured.find((r) => messageText(r).includes("IOLAUS_DAG_NODE_ORACLE"))
         assert.ok(quick && oracle, "lane children were not prompted")
         assert.equal(quick.model, "gpt-6-luna", `quick child hit ${quick.model}`)
         assert.equal(quick.reasoning?.effort, "low", `quick child effort ${JSON.stringify(quick.reasoning)}`)
         assert.equal(oracle.model, "gpt-5.6-sol", `oracle child hit ${oracle.model}`)
         assert.equal(oracle.reasoning?.effort, "xhigh", `oracle child effort ${JSON.stringify(oracle.reasoning)}`)
         assert.ok(traces.some((t) => t.event === "iolaus.agent.rendered" && t.agent === "quick" && t.kind === "category"), "quick lane did not render the category prompt")
         const finalWait = captured.map((r) => r.input).find((input) => input.includes("IOLAUS_LANE_RESULT_QUICK") && input.includes("openai/gpt-6-luna-fast#low"))
         assert.ok(finalWait, "DAG result did not record the lane model in provenance")
         assert.equal(traces.filter((t) => t.event === "iolaus.dag.node.completed").length, 2)
       }
       if (scenario.momus) {
         assert.ok(traces.some((t) => t.event === "iolaus.agent.rendered" && t.agent === "momus"), "momus was not rendered as a DAG child")
         const momusRequest = captured.find((r) => r.input.includes("IOLAUS_DAG_NODE_MOMUS") && r.instructions.includes("Correctness:"))
         assert.ok(momusRequest?.instructions.includes(".iolaus/plans"), "missing current plan root in the reviewer session")
         assert.ok(momusRequest.instructions.includes("Correctness:") && momusRequest.instructions.includes("Spec:") && !/80%|default to PASS/i.test(momusRequest.instructions), "incorrect review contract")
         assert.ok(!momusRequest.instructions.includes(".omo/plans"), "momus system prompt still references the OMO plan path")
         const messageText = (r) => JSON.parse(r.input).filter((item) => item?.type === "message").flatMap((item) => item.content ?? []).map((part) => part?.text ?? "").join("\n")
         const reviewed = captured.find((r) => messageText(r).includes("IOLAUS_DAG_NODE_MOMUS"))
         assert.ok(reviewed, "momus was not prompted with the plan-free diff to review")
         assert.ok(traces.some((t) => t.event === "iolaus.dag.node.completed" && t.nodeID === "node"), "momus DAG node did not complete")
       }
        if (scenario.template === true) {
          const texts = captured.map(messageText)
         const order = traces.filter((t) => t.event === "iolaus.dag.node.completed").map((t) => t.nodeID)
         // One review up front; the FAIL grows plan1/review1 at run time.
         assert.deepEqual(order.slice(0, 4), ["plan", "review", "plan1", "review1"], `template nodes ran out of order: ${order}`)
         assert.deepEqual(traces.filter((t) => t.event === "iolaus.dag.loop.grown").map((t) => t.nodeID), ["review"], "plan-review did not grow exactly one round")
         assert.ok(traces.some((t) => t.event === "iolaus.dag.node.waiting" && t.nodeID === "approve"), "gate did not wait after the passing re-review")
         assert.ok(traces.some((t) => t.event === "iolaus.dag.node.approved" && t.nodeID === "approve"), "gate was not approved")
         assert.ok(order.includes("execute"), "executor did not run after approval")
         assert.ok(traces.some((t) => t.event === "iolaus.dag.run.completed"), "template run did not complete")
         const revise = texts.find((text) => /the reviewer rejected the plan/i.test(text))
         assert.ok(revise && revise.includes("IOLAUS_PLAN_V1") && revise.includes("Step 2 has no verification"), "revise prompt lacks plan and review inputs")
         const execute = texts.find((text) => text.includes("Execute the approved plan"))
         assert.ok(execute && execute.includes("IOLAUS_PLAN_V2"), "execute prompt lacks the revised plan")
         const outputs = captured.flatMap((r) => JSON.parse(r.input).filter((item) => /^(function|custom_tool)_call_output$/.test(item?.type)).map((item) => String(item.output)))
          const created = outputs.map((o) => { try { return JSON.parse(o) } catch { return null } }).find((o) => o?.ok && o?.runID)
         assert.ok(created, "create with template returned no run")
          assert.equal(created.nodes.find((n) => n.id === "plan").agent, "prometheus")
          assert.equal(created.nodes.find((n) => n.id === "plan").model, "openai/gpt-5.5", "plan node did not get the configured Prometheus model")
          assert.deepEqual(created.nodes.map((n) => n.id), ["plan", "review", "approve", "execute"], "plan-review must start with a single review")
       }
       if (scenario.template === "ultrawork") {
         // `opencode run "/ultrawork ..."` resolves the command client-side, so the plugin command's execute (and its
         // dispatched trace) is not involved; the context hook is what makes the mode a DAG, and its trace carries `dag`.
         const commanding = captured.find((r) => r.instructions.includes('<iolaus-mode-dag template="ultrawork">'))
         assert.ok(commanding, "commanding session's system prompt lacks the mode DAG instruction")
         const children = captured.filter((r) => JSON.parse(r.input).some((item) => item?.type === "message" && JSON.stringify(item).includes("<iolaus-dag-child>")))
         assert.ok(children.length >= 3, `DAG worker children were not prompted with the child marker (${children.length})`)
         assert.ok(children.every((r) => !/<iolaus-mode-dag|<Iolaus_Flow>|tools\.flow\.start\(/.test(r.instructions.split("# Code Mode")[0])), "a DAG worker child was told to create another run")
          assert.ok(children.every((r) => !r.instructions.includes("<ultrawork-mode>") && r.instructions.includes("<iolaus-flow-child>")), "DAG worker children inherited the owner mode or lacked the child contract")
         const order = traces.filter((t) => t.event === "iolaus.dag.node.completed").map((t) => t.nodeID)
          assert.deepEqual(order, ["work", "review", "work1", "review1", "review-judge", "work2", "review2"], `loop rounds ran out of order: ${order}`)
         // Dynamic loop: the graph started as work/review/accept and grew one pair per FAIL; reviews are judge nodes (no child session).
          assert.deepEqual(traces.filter((t) => t.event === "iolaus.dag.loop.grown").map((t) => t.nodeID), ["review", "review1", "review-judge"], "loop did not judge continuation before round 3")
         const childSessions = traces.filter((t) => t.event === "iolaus.agent.rendered" && t.agent === "momus")
         assert.equal(childSessions.length, 0, "judge reviews must not open a momus child session")
         if (!scenario.gateless) {
           assert.ok(traces.some((t) => t.event === "iolaus.dag.node.waiting" && t.nodeID === "accept"), "loop did not reach the accept gate after the passing round")
           assert.ok(traces.some((t) => t.event === "iolaus.dag.node.approved" && t.nodeID === "accept"), "accept gate was not approved")
         }
         assert.ok(traces.some((t) => t.event === "iolaus.dag.run.completed"), "ultrawork run did not complete")
          const texts = captured.map(messageText)
          const work = texts.find((t) => t.includes("Achieve this goal end to end"))
         assert.ok((work ?? "").includes("<iolaus-mode:ultrawork>"), "work child prompt lacks the ultrawork marker")
         assert.ok(traces.some((t) => t.event === "iolaus.mode.rendered" && t.dag === "ultrawork"), "commanding session did not render the DAG instruction")
         const fix2 = texts.find((t) => t.includes("Round 3: the reviewer rejected"))
          assert.ok(fix2 && fix2.includes("IOLAUS_ULTRAWORK_FIX1") && fix2.includes("Scenario 3 lacks evidence"), "work2 prompt lacks the previous fix and review inputs")
          assert.ok(fix2.includes("Focus the final fix on scenario 3 evidence"), "work2 lacks continuation judge guidance")
         if (scenario.gateless) {
           // The review ends the graph, so the run has no pending node when it settles FAIL: it must stay open to
           // grow the round, and complete exactly once after the last growth.
            assert.deepEqual(order, ["work", "review", "work1", "review1", "review-judge", "work2", "review2"], `gateless loop rounds ran out of order: ${order}`)
            assert.deepEqual(traces.filter((t) => t.event === "iolaus.dag.loop.grown").map((t) => t.nodeID), ["review", "review1", "review-judge"], "gateless loop did not judge continuation before round 3")
           assert.ok(!traces.some((t) => t.event === "iolaus.dag.node.waiting"), "a gate:false loop must not wait at a gate")
           const completed = traces.filter((t) => t.event === "iolaus.dag.run.completed")
           assert.equal(completed.length, 1, `the gateless run completed ${completed.length} times`)
            assert.equal(completed[0].generation, 4, "the gateless run completed before its last grown round ran")
         }
       }
       if (scenario.template === "unavailable") {
         const outputs = captured.flatMap((r) => JSON.parse(r.input).filter((item) => /^(function|custom_tool)_call_output$/.test(item?.type)).map((item) => String(item.output)))
         assert.ok(outputs.length, "create returned nothing")
         assert.match(outputs[0], /model_unavailable.*review \(iolaus-no-such-lane\)/, `fail-closed error missing: ${outputs[0]}`)
         assert.ok(!traces.some((t) => t.event === "iolaus.dag.run.started"), "run was started despite an unroutable lane")
       }
        if (scenario.route) {
          const texts = captured.map(messageText)
         for (const name of ["iolaus.dag.node.waiting", "iolaus.dag.run.paused", "iolaus.dag.node.approved", "iolaus.dag.node.skipped", "iolaus.dag.run.completed"]) {
           assert.ok(traces.some((t) => t.event === name), `Missing trace ${name}`)
         }
         assert.ok(traces.some((t) => t.event === "iolaus.dag.node.skipped" && t.nodeID === "fix"), "fix branch was not skipped")
         assert.ok(!texts.some((text) => text.includes("IOLAUS_DAG_NODE_FIX")), "Skipped fix branch was prompted")
         assert.ok(texts.some((text) => text.includes("IOLAUS_DAG_NODE_SHIP")), "ship branch was not prompted")
         const review = texts.find((text) => text.includes("IOLAUS_DAG_NODE_REVIEW"))
         assert.ok(review, "review child was not prompted")
         const gateInput = JSON.parse(review.match(/<iolaus-dag-inputs>(.*?)<\/iolaus-dag-inputs>/s)[1])[0]
         assert.deepEqual(gateInput.value, { decision: "approved", note: "QA approved" }, "Gate approval payload missing from review input")
         assert.equal(gateInput.provenance.agent, "human", "Gate provenance should be human")
         const report = texts.find((text) => text.includes("IOLAUS_DAG_NODE_REPORT"))
         assert.ok(report, "report child was not prompted")
         const inputs = JSON.parse(report.match(/<iolaus-dag-inputs>(.*?)<\/iolaus-dag-inputs>/s)[1])
         assert.deepEqual(inputs.map((i) => [i.node, i.provenance.status]), [["ship", "completed"], ["fix", "skipped"]], "Report inputs did not reflect routing")
         assert.equal(inputs[1].value, null, "Skipped branch should bind null")
       }
      if (scenario.shell) {
        const offered = captured.find((r) => r.tools.length)?.tools ?? []
        assert.ok(offered.includes("shell") && offered.includes("read"), `explore lacks shell/read: ${offered}`)
         for (const denied of ["edit", "write", "patch", "subagent", "flow_inspect", "flow_control", "iolaus_flow"]) assert.ok(!offered.includes(denied), `explore was offered ${denied}: ${offered}`)
         for (const record of captured) assert.doesNotMatch(record.instructions.slice(record.instructions.indexOf("# Code Mode")), /^- flow\b/m)
        const outputs = captured.flatMap((r) => JSON.parse(r.input).filter((item) => /^(function|custom_tool)_call_output$/.test(item?.type)).map((item) => typeof item.output === "string" ? item.output : JSON.stringify(item.output)))
        assert.ok(outputs.some((o) => o.includes("fixture.txt") && o.includes("git version")), `shell output missing: ${outputs}`)
      }
      if (scenario.name === "looker-read-only") {
        const offered = captured.find((r) => r.tools.length)?.tools ?? []
        assert.ok(offered.includes("read"), `looker lacks read: ${offered}`)
        for (const denied of ["shell", "edit", "write", "patch", "grep", "subagent", "execute"]) assert.ok(!offered.includes(denied), `looker was offered ${denied}: ${offered}`)
        assert.ok(traces.some((t) => t.event === "iolaus.gh.registered" && t.authenticated), "negative gh test requires registered gh tools")
        for (const record of captured) assert.doesNotMatch(record.instructions.slice(record.instructions.indexOf("# Code Mode")), /^- gh\b|tools\.gh\./m)
        assert.ok(!traces.some((t) => t.event === "iolaus.gh.call"), "media reader executed gh")
      }
      if (scenario.nativeRead) assert.ok(captured.some((r) => r.input.includes("IOLAUS_QA_NATIVE_READ_RESULT")), "Native read result missing")
      if (scenario.name === "native-no-editor") {
        const request = captured.find(r => r.tools.includes("read"))
        assert.ok(!request.tools.some(t => ["edit", "write", "patch"].includes(t)))
        assert.match(request.instructions, /No direct file editor/)
        assert.deepEqual(receipts(iolausHome), [])
      }
      if (scenario.nativeEdits || scenario.verify) {
        const turns = captured.filter(r => r.tools.length)
        const first = turns[0]
        assert.equal(first.model, model)
        const editors = first.tools.filter(t => ["patch", "edit", "write"].includes(t)).sort()
        assert.deepEqual(editors, scenario.model ? ["edit", "write"] : ["patch"])
        const rows = receipts(iolausHome)
        const changes = rows.filter(r => r.kind === "mutation")
        const checks = rows.filter(r => r.kind === "verify")
        const output = JSON.parse(turns.at(-1).input).filter(item => /^(function|custom_tool)_call_output$/.test(item.type)).map(item => item.output)
        const file = name => readFileSync(join(project, name), "utf8")
        const denied = ["native-edit-error", "native-move-denied", "native-user-denied"].includes(scenario.name)
        const expected = denied || scenario.claimReceipt === false ? [] : editors.includes("patch") ? ["patch"] : scenario.nativeEdits ? ["edit", "write"] : ["edit"]
        assert.deepEqual(changes.map(r => r.category), expected, JSON.stringify(output).slice(-700))
        assert.ok(changes.every(r => r.ok === 1))
        if (scenario.verify) {
          assert.deepEqual(checks.map(r => [r.category,r.ok,r.issue_count]), scenario.verify === "off" || scenario.claimReceipt === false ? [] : [["tsc",0,1]])
        } else if (denied) {
          if (scenario.name === "native-move-denied") assert.match(output[0], /Permission denied: external_directory/)
          else if (scenario.name === "native-user-denied") assert.match(output[0], /Permission denied: edit/)
          else assert.match(output[0], /failed to find expected lines/i)
          assert.equal(file("src/a.ts"), "const x = 1\nexport default x\n")
          assert.ok(!existsSync(join(home, "outside.ts")))
          assert.deepEqual(checks, [])
        } else if (scenario.name === "native-planner") {
          assert.match(output[0], /\[iolaus planner\].*Blocked: src\/a\.ts/)
          assert.equal(file("src/a.ts"), "const x = 1\nexport default x\n")
          assert.equal(file(adr), "const x = 2\n")
          assert.deepEqual(JSON.parse(changes[0].summary), [join(project, adr)])
        } else if (scenario.name === "native-delete") {
          assert.ok(!existsSync(join(project, "src/a.ts")))
          assert.deepEqual(checks, [])
        } else {
          const moved = scenario.name === "native-multi"
          if (moved) assert.ok(!existsSync(join(project, "src/a.ts")) && !existsSync(join(project,"old.txt")))
          if (scenario.name === "native-context") {
            assert.equal(file("src/a.ts"), "/*\nconst x = 2\n *** Add File: example.ts\n *** Move to: example.ts\n*/\n")
            assert.ok(!existsSync(join(project, "example.ts")))
          } else assert.equal(file(moved ? "src/moved.ts" : "src/a.ts"), "const x = 2\nexport default x\n")
          if (moved || editors.includes("write")) assert.equal(file("src/new.ts"), "export const y = 2\n")
          const summaries = paths => JSON.stringify(paths.map(path => join(project, path))).slice(0, 200)
          const edited = moved ? [["src/a.ts", "src/moved.ts", "src/new.ts", "old.txt"]]
            : editors.includes("write") ? [["src/a.ts"], ["src/new.ts"]] : [["src/a.ts"]]
          const verified = moved ? [["src/moved.ts", "src/new.ts"]] : edited
          assert.deepEqual(changes.map(r => r.summary), edited.map(summaries))
          assert.deepEqual(checks.map(r => [r.category, r.ok, r.summary]), verified.map(paths => ["tsc", 1, summaries(paths)]))
        }
      }
      if (scenario.verify) {
        const outputs = captured.flatMap((r) => JSON.parse(r.input).filter((item) => /^(function|custom_tool)_call_output$/.test(item?.type)).map((item) => typeof item.output === "string" ? item.output : JSON.stringify(item.output)))
        assert.ok(outputs.length, `mutation returned no output to the model (tools: ${captured.at(-1)?.tools})`)
        const out = outputs.at(-1)
        const source = readFileSync(join(fixture.project, "src", "a.ts"), "utf8")
        assert.ok(source.includes('const x: number = "one"'), "edit was not applied")
        assert.equal(traces.some((t) => t.event === "iolaus.verify.registered" && t.enabled), scenario.verify === "tsc")
        if (scenario.verify === "tsc") {
          const ran = traces.find((t) => t.event === "iolaus.verify.ran")
          assert.ok(ran, `verify hook did not run: ${JSON.stringify(traces.filter((t) => String(t.event).startsWith("iolaus.verify")))}`)
          assert.deepEqual(ran.paths, ["src/a.ts"])
          assert.ok(ran.checkers.some((c) => c.name === "tsc" && !c.ok && c.diagnostics === 1), `tsc did not report the changed file: ${JSON.stringify(ran.checkers)}`)
          assert.equal(ran.comments, 1)
          assert.ok(out.includes("[iolaus verify] 2 issues"), `verification report missing from tool result: ${out}`)
          assert.ok(out.includes("tsc: src/a.ts:1") && out.includes("TS2322"), `tsc diagnostic missing: ${out}`)
          assert.ok(out.includes("comment-check: src/a.ts:1"), `comment diagnostic missing: ${out}`)
        } else {
          assert.ok(!traces.some((t) => String(t.event).startsWith("iolaus.verify.ran")), "verify ran while disabled")
          assert.ok(!out.includes("[iolaus verify]"), `disabled verify still appended a report: ${out}`)
        }
      }
    })
  }
} finally {
  for (const proc of processes) if (proc.pid) signal(proc.pid,"SIGKILL")
  server.closeAllConnections()
  if (server.listening) await new Promise((done) => server.close(done))
  rmSync(sandbox,{recursive:true,force:true})
  after = hostState()
  await check("host state isolation", () => assert.deepEqual(after,before))
  await check("cleanup", () => { assert.ok(processes.every((p) => p.closed)); assert.ok(!server.listening); assert.ok(!existsSync(sandbox)) })
  await check("mock protocol", () => assert.deepEqual(errors,[]))
  writeFileSync(join(evidence,"receipt.json"),JSON.stringify({binary,hostVersion,sdkPin:SDK_PIN,results,before,after,processes,sandboxRemoved:!existsSync(sandbox),mockClosed:!server.listening,requestCount:requests.length,omitted:"No user credentials or inherited environment dumps. Local mock only."},null,2))
}
console.log(JSON.stringify({evidence,results},null,2))
process.exitCode = results.some((r) => r.verdict === "FAIL") ? 1 : 0
