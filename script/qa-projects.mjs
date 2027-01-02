// node script/qa-projects.mjs [fresh .iolaus/evidence/... directory]
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { once } from "node:events"
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join, relative, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"

const root = realpathSync(fileURLToPath(new URL("..", import.meta.url)))
const dist = join(root, "dist"), cli = join(dist, "workspace.js")
const binary = process.env.QA_OPENCODE_BIN ?? "/opt/homebrew/bin/opencode"
const evidence = resolve(process.argv[2] ?? join(root, ".iolaus/evidence/projects", `live-${Date.now()}`))
assert.ok(relative(root, evidence).startsWith(".iolaus/evidence/"))
for (let p = dirname(evidence); p !== root; p = dirname(p)) {
  const stat = lstatSync(p, { throwIfNoEntry: false })
  assert.ok(!stat || stat.isDirectory(), "Linked evidence parent")
}
mkdirSync(dirname(evidence), { recursive: true })
mkdirSync(evidence)
const digest = file => createHash("sha256").update(readFileSync(file)).digest("hex")
const receipt = { command: "node script/qa-projects.mjs", hashes: { plugin: digest(join(dist, "index.js")), workspace: digest(cli) },
  isolation: "temporary HOME/XDG/IOLAUS_HOME, loopback Responses mock", checks: [], prompts: [], cleanup: {} }
const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-projects-")))
const directory = join(sandbox, "vault"), home = join(sandbox, "home")
const scratch = join(sandbox, "studio-scratch")
let moveSent = false
let backgroundStep = 0, backgroundVerified = false, stopSeen = false, backgroundResult = ""
function backgroundCall(body) {
  if (!body.tools?.length || !JSON.stringify(body.input).includes("QA_PROJECT_BACKGROUND")) return
  if (patchProbe) {
    if (!body.tools.some(t => t.name === "patch")) return
    const turn = body.input.findLastIndex(item => item.role === "user" && JSON.stringify(item).includes(patchProbe.token))
    if (turn < 0) return
    // Both denials have identical text: only inspect the current turn's tool result.
    const result = body.input.slice(turn + 1).find(item => item.type?.endsWith("_call_output"))
    if (!result) return { name: "patch", args: { patchText: patchProbe.patchText } }
    patchProbe.output = JSON.stringify(result.output)
    return
  }
  const outputs = body.input.filter(part => ["custom_tool_call_output", "function_call_output"].includes(part.type))
  if (backgroundStep === 2) {
    backgroundResult = JSON.stringify(outputs.at(-1) ?? {}).slice(-500)
    backgroundVerified ||= outputs.some(part => JSON.stringify(part).includes("QA_CLAIM_VERIFIED"))
    stopSeen ||= /DIRECT_USER_TURN_REQUIRED|A direct user turn is required/i.test(JSON.stringify(body))
    return
  }
  const child = JSON.stringify(body.input).includes("QA_PROJECT_BACKGROUND_CHILD")
  const compact = JSON.stringify(body.input).includes("QA_PROJECT_BACKGROUND_COMPACT")
  if (backgroundStep === 0) {
    backgroundStep++
    if (compact) return { name: "execute", args: { code: "return 'QA_COMPACT_TRIGGER'" }, compact: true }
    if (child) return { name: "subagent", args: { agent: "general", description: "project QA", prompt: "QA_LEAF" } }
    return { name: "shell", args: { command: "printf QA_SHELL_DONE", background: true } }
  }
  const delivered = compact ? JSON.stringify(body.input).includes("QA_AFTER_AUTO_SUMMARY")
    : body.input.some(part => part.role === "user" && JSON.stringify(part).includes(child ? "QA_LEAF_DONE" : "QA_SHELL_DONE"))
  if (backgroundStep === 1 && delivered) {
    backgroundStep++
    return { name: "execute", args: { code: `
      search({namespace:'projects'});
      const id='studio', reference='cf';
      const check=(action,v)=>{
        if(v.error || !v.writable || v.writeBlock || v.joined!==id || !v.items.some(p=>p.id===id && !p.closed))
          throw new Error(action+': '+(v.error ?? v.writeBlock ?? 'unexpected project state'));
        return v;
      };
      const manage=async args=>check(args.action,await tools.projects.manage(args));
      const s=check('status',await tools.projects.inspect({action:'status',id}));
      if(s.focus!==id) return 'missing original focus';
      await manage({action:'claim',id,reference});
      const held=check('delivery',await tools.projects.inspect({action:'delivery',id}));
      if(!held.items.find(p=>p.id===id).blockers.includes('Writer claim still active')) return 'missing writer blocker';
      const closed=await tools.projects.manage({action:'close',id});
      if(closed.code!=='TARGET_BUSY' || !closed.nextAction || closed.retryable!==false)
        return {unexpectedClose:closed.error,code:closed.code,retryable:closed.retryable};
      if((await tools.projects.manage({id,action:'close'})).code!=='TARGET_BUSY') return 'missing second refusal';
      try {
        await tools.projects.manage({action:'close',id});
        return 'unchanged blocked write did not escalate';
      } catch (error) {
        if(!String(error).includes('TARGET_BUSY')) throw error;
      }
      await manage({action:'release',id,reference});
      const cleared=await manage({action:'unfocus'});
      const restored=await manage({action:'focus',id:s.focus});
      return cleared.focus===undefined && restored.focus===id ? 'QA_CLAIM_'+'VERIFIED' : 'unexpected focus transition';` } }
  }
  // Keep the owner active while the host enqueues the background result.
  if (backgroundStep === 1 && !compact && outputs.length >= 1 && outputs.length <= 5) return { name: "shell", args: { command: "sleep 1" } }
}
const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, OPENCODE_TEST_HOME: home, TMPDIR: sandbox,
  XDG_CONFIG_HOME: join(sandbox, "config"), XDG_CACHE_HOME: join(sandbox, "cache"), XDG_DATA_HOME: join(sandbox, "data"),
  XDG_STATE_HOME: join(sandbox, "state"), IOLAUS_HOME: join(home, ".iolaus"), OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1" }
let server, stopped, startupError, sequence = 0, probe, patchProbe, flowSent = false, childContext = false, flowMarker, toolsSeen = false
const mock = createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/v1/responses") return res.writeHead(404).end()
  try {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const id = `qa_${++sequence}`
    const input = JSON.stringify(body.input)
    if (body.input?.some(part => ["custom_tool_call_output", "function_call_output"].includes(part.type) && JSON.stringify(part).includes("PROJECT_TOOLS_VERIFIED"))) toolsSeen = true
    if (flowMarker && input.includes("QA_WORKER_PROBE") && !input.includes("QA_DISPATCH_PROJECT") && input.includes(flowMarker)) childContext = true
    const moved = input.includes("QA_DISPATCH_PROJECT_MOVED")
    const sameTurn = input.includes("QA_DISPATCH_PROJECT_SAME_TURN")
    const move = sameTurn && !moveSent
    const launch = !flowSent && body.tools?.some(t => t.name === "execute") && input.includes("QA_DISPATCH_PROJECT")
    if (launch && move) moveSent = true
    else if (launch) flowSent = true
    const summary = JSON.stringify(body).includes("You MUST use this format for your response")
    const background = !summary && backgroundCall(body)
    const item = launch || background ? { type: "function_call", id, call_id: id, name: background?.name ?? "execute", arguments: "" } : { type: "message", id }
    if (probe && body.tools?.length && JSON.stringify(body.input).includes(probe.token)) {
      probe.seen ??= JSON.stringify(body).includes(probe.marker)
    }
    const send = event => res.write(`data: ${JSON.stringify(event)}\n\n`)
    res.writeHead(200, { "content-type": "text/event-stream" })
    send({ type: "response.created", response: { id, created_at: Math.floor(Date.now() / 1000), model: body.model } })
    send({ type: "response.output_item.added", output_index: 0, item })
    if (launch || background) {
      const args = JSON.stringify(background?.args ?? { code: move ? `return await tools.opencode.session.move({directory:${JSON.stringify(scratch)}})`
        : sameTurn ? `return await tools.flow.start({name:'Same turn QA',stages:[{id:'work',agent:'quick',prompt:'QA_WORKER_PROBE'}]})`
        : moved ? `
        search({ namespace: 'projects' });
        const list = await tools.projects.inspect({action:'list'});
        const status = await tools.projects.inspect({action:'status'});
        if (![list,status].every(v => v.joined === 'studio' && v.items.some(i => i.id === 'studio'))) return 'missing moved selection';
        return {check:'PROJECT_TOOLS_VERIFIED', flow: await tools.flow.start({name:'Moved QA',stages:[{id:'work',agent:'quick',prompt:'QA_WORKER_PROBE'}]})}
      ` : `
        search({ namespace: 'projects' });
        const status = await tools.projects.inspect({action:'status'});
        const joined = await tools.projects.manage({action:'join',id:'studio'});
        if (status.joined !== 'studio' || joined.joined !== 'studio') return {error: 'missing selection',status:status.error,joined:joined.error};
        return {check:'PROJECT_TOOLS_VERIFIED', flow: await tools.flow.start({name:'Workspace QA',stages:[{id:'work',agent:'quick',prompt:'QA_WORKER_PROBE'}]})}
      ` })
      send({ type: "response.function_call_arguments.delta", item_id: id, output_index: 0, delta: args })
      send({ type: "response.output_item.done", output_index: 0, item: { ...item, arguments: args, status: "completed" } })
    } else {
      send({ type: "response.output_text.delta", output_index: 0, item_id: id, delta: summary ? "## Objective\n- QA_PROJECT_BACKGROUND_COMPACT QA_AFTER_AUTO_SUMMARY" : input.includes("QA_LEAF") ? "QA_LEAF_DONE" : "QA_OK" })
      send({ type: "response.output_item.done", output_index: 0, item })
    }
    send({ type: "response.completed", response: { usage: { input_tokens: background?.compact ? 198000 : 10, output_tokens: 5,
      input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } })
    res.end("data: [DONE]\n\n")
  } catch { res.destroy() }
})

try {
  const config = join(env.XDG_CONFIG_HOME, "opencode")
  for (const path of [config, env.IOLAUS_HOME, directory]) mkdirSync(path, { recursive: true })
  const opts = { cwd: directory, env, encoding: "utf8", timeout: 30000 }
  const git = (cwd, ...args) => execFileSync("git", args, { ...opts, cwd, env: { ...env, GIT_CONFIG_NOSYSTEM: "1" } })
  const references = {}
  for (const alias of ["studio", "cf", "model-gateway"]) {
    const path = join(sandbox, alias)
    references[alias] = { path }
    mkdirSync(path)
    git(path, "init", "-q", "-b", "main")
    git(path, "-c", "user.name=QA", "-c", "user.email=qa@example.test", "commit", "-qm", "initial", "--allow-empty")
    git(path, "worktree", "add", "-q", "-b", "feat/studio", `${path}-wt`)
  }
  writeFileSync(join(directory, "opencode.json"), JSON.stringify({ references }))
  execFileSync(process.execPath, [cli, "init", "knowledge", "--apply"], opts)
  mock.listen(0, "127.0.0.1")
  await once(mock, "listening")
  writeFileSync(join(env.IOLAUS_HOME, "iolaus.json"), JSON.stringify({ mcps: [], gh: false, astGrep: false,
    referenceMcp: false, verify: false, models: { categories: { quick: "openai/gpt-5.5" } } }))
  writeFileSync(join(config, "opencode.json"), JSON.stringify({ plugins: [{ package: dist }], model: "openai/gpt-5.5",
    default_agent: "build", update: "disable", permissions: [{ action: "shell", resource: "*", effect: "allow" },
      { action: "subagent", resource: "*", effect: "allow" }, { action: "external_directory", resource: `${sandbox}/*`, effect: "allow" }], policies: [{ action: "provider.use", resource: "*", effect: "deny" },
      { action: "provider.use", resource: "openai", effect: "allow" }],
    providers: { openai: { package: "@opencode/ai/providers/openai/responses",
      settings: { apiKey: "mock", baseURL: `http://127.0.0.1:${mock.address().port}/v1` },
      models: { "gpt-5.5": { tool_call: true, limit: { context: 200000, output: 8192 } } } } } }))
  receipt.host = execFileSync(binary, ["--version"], opts).trim()
  server = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", "0"], {
    cwd: directory, env, detached: true, stdio: ["ignore", "pipe", "pipe"] })
  stopped = new Promise(done => {
    server.once("exit", done)
    server.once("error", error => { startupError = error; done() })
  })
  let log = ""
  for (const stream of [server.stdout, server.stderr]) stream.on("data", chunk => { log = (log + chunk).slice(-32000) })
  const deadline = Date.now() + 30000
  while (!/http:\/\/127\.0\.0\.1:\d+/.test(log) || !/server password \S+/.test(log)) {
    if (startupError) throw startupError
    assert.ok(Date.now() < deadline && server.exitCode === null, "Isolated server failed to start")
    await sleep(50)
  }
  const base = log.match(/http:\/\/127\.0\.0\.1:\d+/)[0], password = log.match(/server password (\S+)/)[1]
  async function post(path, body, location = directory, method = "POST") {
    const url = new URL(path, base)
    url.searchParams.set("location[directory]", location)
    const response = await fetch(url, { method, signal: AbortSignal.timeout(45000), redirect: "error",
      headers: { authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`, "content-type": "application/json" },
      body: JSON.stringify(body) })
    const text = await response.text()
    assert.ok(response.ok, `${path}: ${response.status} ${text.slice(0, 300)}`)
    return text && JSON.parse(text)
  }
  const session = async (location = directory) => (await post("/api/session", { agent: "build", location: { directory: location } }, location)).data.id
  async function prompt(owner, text, location = directory) {
    receipt.prompts.push(text.startsWith("/") ? text : "context probe")
    await post(`/api/session/${owner}/prompt`, { text, delivery: "queue" }, location)
    await post(`/api/experimental/session/${owner}/wait`, undefined, location)
  }
  async function rpc(sessionID, action = "list", extra = {}, location = directory) {
    const { output } = await post("/api/rpc/iolaus-dag/projects", { input: { sessionID, action, ...extra } }, location)
    assert.ok(output && !output.error, output?.error ?? `No projects output: ${action}`)
    return output
  }
  const id = "studio", note = join(directory, "work/projects/studio.md")
  function studio(view) {
    const item = view.items.find(item => item.id === id)
    assert.ok(item, "Missing studio")
    return item
  }
  function edit() {
    const marker = `QA_NOTE_${randomUUID()}`
    appendFileSync(note, `\n${marker}\n`)
    return marker
  }
  async function checkBody(owner, marker, expected, label, location = directory) {
    probe = { token: `QA_PROBE_${randomUUID()}`, marker }
    await prompt(owner, probe.token, location)
    assert.equal(probe.seen, expected, label)
    receipt.checks.push(label)
    probe = undefined
  }
  const a = await session()
  await prompt(a, "/project new studio Studio 模型接入")
  const created = await rpc(a)
  assert.equal(created.joined, id)
  assert.equal(created.focus, undefined)
  assert.equal(studio(created).title, "Studio 模型接入")
  assert.equal(studio(created).branch, "feat/studio")
  assert.ok(existsSync(note))
  receipt.checks.push("new creates note and joins without focus; Unicode title and feat/studio")
  await prompt(a, "/project focus studio")
  const b = await session(), focused = await rpc(b)
  assert.equal(focused.focus, id)
  assert.equal(focused.joined, undefined)
  receipt.checks.push("new session sees focus without membership")
  await checkBody(b, edit(), false, "focus alone omits notes")
  await prompt(b, "/project join studio")
  const joined = await rpc(b)
  assert.equal(joined.joined, id)
  assert.equal(studio(joined).sessions, 2)
  appendFileSync(note, `\n## 背景\n${"Long project note.\n".repeat(1000)}\n## 约束\nKeep the appendix last.\n## 附录\n`)
  const marker = edit()
  await checkBody(a, marker, true, "creator sees new appendix beyond 16,000 characters on next turn")
  await checkBody(b, marker, true, "joiner sees new appendix beyond 16,000 characters on next turn")
  for (const reference of Object.keys(references)) await rpc(a, "adopt", { id, reference })
  await rpc(b, "adopt", { id, reference: "studio" })
  const delivery = async () => studio(await rpc(a, "delivery", { id }))
  const report = await delivery()
  assert.equal(report.targets.length, 3)
  assert.ok(report.targets.every(t => t.branch === "feat/studio" && t.head && t.dirty === 0 && !t.stale))
  assert.deepEqual(report.blockers, [])
  receipt.checks.push("three live repositories, one delivery branch each, repeated adoption reuses target")
  const checkout = join(sandbox, "cf-wt")
  const linked = (await post("/api/session", { agent: "build", location: { directory: checkout } }, checkout)).data.id
  const linkedView = async action => (await post("/api/rpc/iolaus-dag/projects", { input: { sessionID: linked, action } }, checkout)).output
  probe = { token: `QA_PROBE_${randomUUID()}`, marker }
  await post(`/api/session/${linked}/prompt`, { text: probe.token, delivery: "queue" }, checkout)
  await post(`/api/experimental/session/${linked}/wait`, undefined, checkout)
  assert.equal((await linkedView("list")).inferred, id, "exact checkout selected the owning Home project")
  assert.equal(probe.seen, true)
  probe = undefined
  assert.equal((await linkedView("leave")).inferred, undefined)
  assert.equal((await linkedView("list")).inferred, undefined)
  receipt.checks.push("standalone linked worktree inferred project and context, leave suppressed inference")
  const reference = "cf"
  await rpc(a, "claim", { id, reference })
  const refused = await post("/api/rpc/iolaus-dag/projects", { input: { sessionID: b, action: "claim", id, reference } })
  assert.ok(refused.output?.error, "second writer should be refused")
  assert.ok((await delivery()).blockers.length > 0)
  await rpc(a, "release", { id, reference })
  await rpc(b, "claim", { id, reference })
  await rpc(b, "release", { id, reference })
  receipt.checks.push("concurrent claim refused and second session can reserve after release")
  for (const kind of ["SHELL", "CHILD", "COMPACT"]) {
    backgroundStep = 0
    backgroundVerified = stopSeen = false
    backgroundResult = ""
    const coordinator = await session()
    await rpc(coordinator, "join", { id })
    await prompt(coordinator, `QA_PROJECT_BACKGROUND_${kind}`)
    if (kind === "COMPACT") {
      const history = await post(`/api/session/${coordinator}/context`, undefined, directory, "GET")
      assert.ok(history.data.some(m => m.type === "compaction" && m.reason === "auto" && m.status === "completed"), "automatic compaction completed")
    }
    assert.equal(backgroundStep, 2, `host delivered background ${kind} report`)
    assert.equal(stopSeen, false, `${kind}: unexpected direct-turn refusal`)
    assert.ok(backgroundVerified, `${kind}: Projects tool checks failed: ${backgroundResult}`)
    assert.ok(!(await delivery()).blockers.includes("Writer claim still active"), `${kind}: writer released through Code Mode`)
    assert.equal((await rpc(a)).focus, id, `${kind}: original focus restored across sessions`)
    await rpc(coordinator, "leave")
    receipt.checks.push(`real ${kind} result: status and claim succeed; repeated close escalates TARGET_BUSY without preventing release and unfocus/focus`)
  }
  await rpc(a, "verify", { id, revision: report.revision, evidence: "QA manual evidence" })
  assert.equal((await delivery()).verification, "recorded")
  const gateway = join(sandbox, "model-gateway-wt")
  git(gateway, "-c", "user.name=QA", "-c", "user.email=qa@example.test", "commit", "-qm", "advance", "--allow-empty")
  assert.equal((await delivery()).verification, "outdated")
  writeFileSync(join(gateway, "uncommitted"), "changes")
  assert.ok((await delivery()).blockers.some(b => b.includes("model-gateway")))
  receipt.checks.push("new HEAD invalidates evidence and dirty target blocks delivery")
  const source = join(sandbox, "studio-wt", "move.txt"), destination = join(checkout, "moved.txt")
  const untouched = [join(references.studio.path, "move.txt"), join(references.cf.path, "moved.txt"), join(checkout, "draft.txt")]
  untouched.forEach((file, i) => writeFileSync(file, `preserve ${i}\r\n`))
  writeFileSync(source, "before\n")
  const baseline = untouched.map(digest), original = digest(source)
  const patchText = `*** Begin Patch\n*** Update File: ${source}\n*** Move to: ${destination}\n@@\n-before\n+after\n*** End Patch`
  for (const [side, reference] of [["source", "studio"], ["destination", "cf"], ["released", null]]) {
    if (reference) await rpc(a, "claim", { id, reference })
    patchProbe = { token: `QA_PROJECT_BACKGROUND_PATCH_${randomUUID()}`, patchText }
    await prompt(b, patchProbe.token)
    assert.ok(patchProbe.output, `${side}: no native patch result`)
    assert.deepEqual(untouched.map(digest), baseline, `${side}: main checkouts or unrelated draft changed`)
    if (reference) {
      assert.equal(digest(source), original)
      assert.ok(!existsSync(destination))
      assert.match(patchProbe.output ?? "", /\[iolaus project\] Another session has claimed this worktree/)
      receipt.checks.push(`native patch move: ${side} claim refused by [iolaus project]; files unchanged`)
      await rpc(a, "release", { id, reference })
    } else {
      assert.ok(!existsSync(source), JSON.stringify(patchProbe.output))
      assert.deepEqual(readFileSync(destination), Buffer.from("after\n"))
      receipt.checks.push("identical native patch move succeeded after release; main checkouts and draft unchanged")
    }
    patchProbe = undefined
  }
  await prompt(b, "/project leave")
  const left = await rpc(b)
  assert.equal(left.joined, undefined)
  assert.equal(left.focus, id)
  assert.equal(studio(left).sessions, 1)
  // Prior notes may survive in conversation history. Only a new marker proves fresh injection.
  const latest = edit()
  await checkBody(b, latest, false, "leave stops note updates despite focus")
  await checkBody(a, latest, true, "leave preserves other membership")
  flowMarker = latest
  await prompt(a, "QA_DISPATCH_PROJECT")
  assert.ok(flowSent, "mock dispatched Flow")
  assert.ok(toolsSeen, "Code Mode project inspect and manage returned selection")
  receipt.checks.push("Code Mode inspect and join immediately followed by Flow in one call")
  assert.equal(studio(await rpc(a)).flows, 1, "linked owner Flow")
  assert.ok(childContext, "worker received permitted context")
  receipt.checks.push("real Flow linked to project and its scheduled worker saw the shared context")
  git(references.studio.path, "worktree", "add", "-q", "-b", "qa/scratch", scratch)
  const before = await delivery()
  const mover = await session()
  await prompt(mover, "/project join studio")
  assert.equal((await rpc(mover)).joined, id)
  await post(`/api/session/${mover}/move`, { directory: scratch })
  assert.equal((await post(`/api/session/${mover}`, undefined, scratch, "GET")).data.location.directory, scratch)
  receipt.checks.push("joined session moved to unregistered studio worktree")
  await prompt(mover, "QA_ACTIVATE_MOVED_LOCATION", scratch)
  for (const action of ["list", "status"]) {
    const view = await rpc(mover, action, {}, scratch)
    assert.equal(view.joined, id, `moved ${action} retains membership`)
    assert.equal(studio(view).title, studio(created).title)
    receipt.checks.push(`moved ${action} sees Home project`)
  }
  const guest = await session(scratch)
  const suggestion = await rpc(guest, "list", {}, scratch)
  assert.equal(suggestion.remoteHome, directory)
  assert.equal(studio(suggestion).title, studio(created).title)
  assert.equal(suggestion.focus, id)
  assert.equal(suggestion.joined, undefined)
  assert.equal(suggestion.inferred, undefined)
  const fresh = edit()
  await checkBody(guest, fresh, false, "unregistered worktree guest sees Focus only, no body", scratch)
  const requests = sequence
  const guestRequest = async fields => (await post("/api/rpc/iolaus-dag/projects", { input: { sessionID: guest, ...fields } }, scratch)).output
  assert.match((await guestRequest({ action: "join", id, expectedHome: scratch })).error, /Home changed/)
  assert.match((await guestRequest({ action: "unfocus" })).error, /owning Home/)
  assert.equal((await rpc(guest, "join", { id, expectedHome: directory }, scratch)).joined, id)
  assert.equal((await rpc(guest, "leave", { expectedHome: directory }, scratch)).joined, undefined)
  assert.equal(sequence, requests, "manual selection must not prompt a model")
  receipt.checks.push("sibling RPC join and leave without model requests; stale Home and Home-only mutations refused")
  await checkBody(mover, fresh, true, "moved member sees fresh Home note", scratch)
  flowSent = toolsSeen = childContext = false
  flowMarker = edit()
  await prompt(mover, "QA_DISPATCH_PROJECT_MOVED", scratch)
  assert.ok(flowSent && toolsSeen, "moved Code Mode list/status before Flow without rejoining")
  assert.ok(childContext, "moved Flow worker received fresh Home note")
  const after = await delivery()
  assert.equal(after.flows, before.flows + 1)
  assert.deepEqual(after.targets, before.targets)
  receipt.checks.push("moved Flow inherited Home project and worker context without replacing delivery targets")
  const continuous = await session()
  assert.equal((await rpc(continuous, "join", { id })).joined, id)
  flowSent = childContext = false
  flowMarker = edit()
  await prompt(continuous, "QA_DISPATCH_PROJECT_SAME_TURN")
  assert.equal((await post(`/api/session/${continuous}`, undefined, scratch, "GET")).data.location.directory, scratch)
  assert.ok(moveSent && flowSent && childContext, "move and dispatch inherit context within one user turn")
  assert.equal((await delivery()).flows, after.flows + 1)
  receipt.checks.push("Code Mode session.move then Flow in the same turn inherits Project without a new user message")
  const refreshed = studio(await rpc(a, "status", { id }))
  assert.notEqual(refreshed.revision, studio(left).revision)
  assert.equal(refreshed.closed, false)
  await rpc(a, "close", { id, revision: refreshed.revision })
  assert.equal(studio(await rpc(b, "status", { id })).closed, true)
  receipt.checks.push("status refresh detects edit; close visible cross-session")
} catch (error) {
  receipt.failure = error.message.slice(0, 500)
  throw error
} finally {
  if (server?.pid && server.exitCode === null && !server.signalCode) {
    const signal = name => { try { process.kill(-server.pid, name) } catch (e) { if (e.code !== "ESRCH") throw e } }
    signal("SIGTERM")
    await Promise.race([stopped, sleep(3000, undefined, { ref: false })])
    if (server.exitCode === null && !server.signalCode) { signal("SIGKILL"); await stopped }
  }
  receipt.cleanup.serverStopped = !server?.pid || server.exitCode !== null || !!server.signalCode
  if (mock.listening) {
    const closed = once(mock, "close")
    mock.close()
    mock.closeAllConnections()
    await closed
  }
  receipt.cleanup.mockClosed = !mock.listening
  rmSync(sandbox, { recursive: true, force: true, maxRetries: 3 })
  receipt.cleanup.sandboxRemoved = !existsSync(sandbox)
  receipt.requests = sequence
  receipt.ok = !receipt.failure && Object.values(receipt.cleanup).every(Boolean)
  writeFileSync(join(evidence, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n")
  console.log(evidence)
  if (!receipt.ok) process.exitCode = 1
}
