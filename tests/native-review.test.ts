import { afterEach, expect, test } from "bun:test"
import { DateTime, Effect } from "effect"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseOptions } from "../src/config/options"
import { ReceiptStore } from "../src/dag/receipts"
import { composeContext } from "../src/host/context"
import { agentMarker } from "../src/host/registration"
import { canSnapshot, nativeReviews, reviewCapture } from "../src/host/reviews"
import { decision, reviewIntent, taskSignals } from "../src/review/contract"
import { ReviewStore } from "../src/state/review-store"

const cleanup: (() => void)[] = []
afterEach(() => { while (cleanup.length) cleanup.pop()!() })

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "native-review-"))
  const db = join(directory, "state.db")
  const store = new ReviewStore(db), receipts = new ReceiptStore(db)
  cleanup.push(() => { receipts.close(); store.close(); rmSync(directory, { recursive: true, force: true }) })
  const parent = { id: "parent", agent: "sisyphus", location: { directory } }
  const child = { ...parent, id: "child", agent: "momus", parentID: "parent", outcome: "succeeded" }
  const reviewText = "Review this diff for correctness. PRIVATE_TASK"
  const time = { created: DateTime.makeUnsafe(100) }
  const user = (id: string, text: string) => ({ type: "user", id, time, text })
  const answer = (id: string, text: string) => ({ type: "assistant", id, content: [{ type: "text", text }] })
  const parentLog: unknown[] = [user("old", "old"), answer("prior", "old"), user("request", "request"),
    { type: "assistant", id: "new", content: [{ type: "tool", name: "patch", state: { status: "completed", input: { patchText: "+compareAndSwap(SECRET)" } } },
      { type: "tool", name: "shell", id: "other-cwd", state: { status: "completed", input: { workdir: "../other" } } }] },
    { type: "assistant", id: "delegate", time, content: [{ type: "tool", name: "subagent", state: { status: "completed", input: { agent: "momus", prompt: reviewText }, output: { sessionID: "child" } } }] },
    user("later", "new request"), answer("newer", "irrelevant")]
  const childLog: unknown[] = [user("t1", reviewText)]
  const host = { session: {
    get: ({ sessionID }: { sessionID: string }) => Effect.succeed(sessionID === "child" ? child : parent),
    context: ({ sessionID }: { sessionID: string }) => Effect.succeed(sessionID === "child" ? childLog : parentLog),
  } }
  const files = { "src/private.ts": "v1" }
  const baseline = { head: "a".repeat(40), complete: true }
  let captures = 0
  const reviews = nativeReviews(host as never, store, receipts, () => Effect.sync(() => {
    captures++
    return { root: directory, files: { ...files }, ...baseline }
  }))
  const rules = [{ action: "*", resource: "*", effect: "allow" as const }]
  const render = async (text: string, opts: { agent?: string; planning?: boolean; denied?: boolean; foreign?: boolean; wake?: boolean } = {}) => {
    const agent = opts.agent ?? "momus"
    const event = { sessionID: "child", agent, model: { id: "mock", providerID: "local" }, messages: [{ role: "user", content: text },
      ...(opts.wake ? [{ role: "user", content: "Nothing found", metadata: { source: "subagent", childID: "grandchild", state: "completed" } }] : [])],
      system: [{ type: "text", text: opts.foreign ? "custom" : agentMarker(agent as never) }], tools: { execute: {}, read: {}, grep: {}, shell: {} } }
    const agentRules = [...rules, ...(opts.denied ? [{ action: "iolaus_model_check", resource: "*", effect: "deny" }] : [])]
    await Effect.runPromise(composeContext(event as never, { ...host, reviews, snapshot: { ...child, agent },
      agent: { get: () => Effect.succeed({ data: { permissions: agentRules } }) }, role: opts.planning ? { role: "planning" } : undefined,
    } as never, parseOptions({})))
    expect(Object.keys(event.tools)).toEqual(["execute", "read", "grep", "shell"])
    return event.system.map(s => s.text).join("\n")
  }
  const report = async (meta: object, owner = parent) => {
    const event = { messages: [{ role: "user", content: "report", metadata: meta }], system: [] as { text: string }[] }
    await Effect.runPromise(reviews.updates(owner as never, event as never))
    return { instructions: event.system.map(s => s.text).join("\n"), messages: JSON.stringify(event.messages) }
  }
  return { parent, child, store, files, baseline, parentLog, childLog, reviewText, receipts, render, report, user, answer, captures: () => captures }
}

test("formal review is distinct from advice, planning consult and third-party agents", async () => {
  const { render, captures, reviewText } = fixture()
  for (const text of ["Explain a set", "解释审查流程", "Review advice only", "只咨询，不做正式评审"]) {
    expect(await render(text)).not.toMatch(/iolaus-native-review|VERDICT:/)
  }
  expect(await render(reviewText, { foreign: true })).toBe("custom")
  expect(await render(reviewText, { planning: true })).not.toContain("iolaus-native-review")
  for (const agent of ["metis", "oracle"]) expect(await render(reviewText, { agent })).not.toContain("iolaus-native-review")
  expect(captures()).toBe(0)
  expect(reviewIntent("审查计划和依赖")).toBe("plan")
  expect(reviewIntent("You are a subagent spawned by another session.\nExplain the review process")).toBe("consult")
  expect(reviewIntent("Review the diff against spec.md")).toBe("implementation")
  expect(taskSignals("检查 src/charge.ts 和 claim() 路径")).toEqual({ files: ["charge.ts"], symbols: ["claim"] })
})

test("current caller evidence only, symbol signals, no copied payloads and no re-snapshot on tool steps", async () => {
  const { receipts, render, reviewText, captures, files } = fixture()
  receipts.record({ sessionID: "parent", messageID: "new", category: "build", kind: "command", callID: "other-cwd", ok: true, summary: "build" })
  for (const [sessionID, messageID, category] of [["foreign", "new", "build"], ["parent", "prior", "lint"], ["parent", "newer", "typecheck"], ["parent", "new", "test"]]) {
    receipts.record({ sessionID, messageID, category, kind: "command", callID: category, ok: true, summary: "PRIVATE_OUTPUT" })
  }
  const system = await render(reviewText)
  expect(system).toContain('"checksPassed":["test"]')
  expect(system).toContain("Concurrency:")
  expect(system).toContain("verify.model")
  expect(system).not.toMatch(/PRIVATE_TASK|PRIVATE_OUTPUT|SECRET|private\.ts/)
  files["src/private.ts"] = "v2"
  expect(await render(reviewText, { denied: true })).not.toContain("verify.model")
  expect(await render(reviewText, { wake: true })).toContain("<iolaus-native-review>")
  expect(captures()).toBe(1)
})

test("a truncated mutation ending inside a bracketed filename is not full review coverage", async () => {
  const { receipts, render, reviewText } = fixture()
  receipts.record({ sessionID: "parent", messageID: "new", category: "patch", kind: "mutation", callID: "cut", ok: true,
    summary: JSON.stringify(["x".repeat(197) + "]file.ts"]) })
  const system = await render(reviewText)
  expect(system).toContain('"receipt":"unavailable"')
  expect(system).not.toContain("Concurrency:")
})

test("a repeated prompt with an unsettled dispatch cannot borrow the earlier build", async () => {
  const { receipts, render, reviewText, parentLog, childLog, user } = fixture()
  receipts.record({ sessionID: "parent", messageID: "new", category: "build", kind: "command", callID: "old-build", ok: true, summary: "build" })
  expect(await render(reviewText)).toContain('"checksPassed":["build"]')
  childLog.push(user("t2", reviewText))
  parentLog.push({ type: "assistant", id: "delegating", content: [{ type: "tool", name: "subagent", state: { status: "running", input: { sessionID: "child", agent: "momus", prompt: reviewText } } }] })
  expect(await render(reviewText)).toContain('"receipt":"unavailable"')
})

test.each(["head_changed", "incomplete_snapshot"])("delta without a reliable path list: %s", async reason => {
  const { render, reviewText, childLog, user, baseline } = fixture()
  await render(reviewText)
  if (reason === "head_changed") baseline.head = "b".repeat(40)
  else baseline.complete = false
  childLog.push(user("t2", "Delta recheck"))
  const system = await render("Delta recheck")
  expect(system).toContain(reason)
  expect(system).toContain('"priorHead":"' + "a".repeat(40))
  expect(system).toContain("full assigned scope")
})

test("same-status drift invalidates delivered PASS, with changed paths solely in data and evidence on follow-up", async () => {
  const { render, reviewText, report, files, childLog, answer, user, parent } = fixture()
  await render(reviewText)
  const meta = { source: "subagent", state: "completed", childID: "child" }
  childLog.push(answer("result", "Verified test output.\nVERDICT: PASS"))
  expect((await report(meta)).instructions).toContain("current")
  expect((await report(meta, { ...parent, id: "other" })).instructions).toBe("")
  expect((await report({ ...meta, source: "untrusted" })).instructions).toBe("")
  files["src/private.ts"] = "v2"
  const changed = await report(meta)
  expect(changed.instructions).toMatch(/stale[\s\S]*Do not rely on a PASS/)
  expect(changed.instructions).not.toContain("private.ts")
  expect(changed.messages).toContain("src/private.ts")
  childLog.push(user("t2", "Delta recheck"))
  expect(await render("Delta recheck")).toMatch(/changedFiles":1[\s\S]*Delta recheck/)
  childLog.push(answer("second", "Finding [TEAM-S04]: late result\nVERDICT: FAIL"), user("t3", "复审"))
  expect(await render("复审")).toContain('["TEAM-S04"]')
})

test("a delta cannot clear lost delivery coverage; a new full review can", async () => {
  const { render, reviewText, report, childLog, user, answer, baseline } = fixture()
  const meta = { source: "subagent", state: "completed", childID: "child" }
  const pass = answer("answer", "Checked.\nVERDICT: PASS")
  await render(reviewText)
  baseline.complete = false
  childLog.push(pass)
  expect((await report(meta)).instructions).toContain("unknown")
  baseline.complete = true
  childLog.push(user("second", "Delta recheck"))
  expect(await render("Delta recheck")).toContain("prior_coverage_gap")
  childLog.push(pass)
  expect((await report(meta)).instructions).toContain("full review")
  childLog.push(user("third", reviewText))
  expect(await render(reviewText)).not.toContain("prior_coverage_gap")
  childLog.push(pass)
  expect((await report(meta)).instructions).toContain("current")
})

test("advice and ambiguous native text cannot manufacture a supported verdict", () => {
  for (const text of ["VERDICT: PASS", "pass", "No problem", "VERDICT: FAIL", "Finding [ABC]: open\nVERDICT: PASS", "VERDICT: PASS\nVERDICT: FAIL"]) {
    expect(decision(text).verdict).toBe("unverified")
  }
  expect(decision("Finding [API-2]: stale result\nVERDICT: FAIL")).toEqual({ verdict: "fail", findings: ["API-2"] })
  expect(canSnapshot("/src", "/src/file", [])).toBe(false)
  expect(canSnapshot("/src", "/elsewhere/file", [{ action: "read", resource: "*", effect: "allow" }])).toBe(false)
  expect(canSnapshot("/src", "/src/file", [{ action: "read", resource: "*", effect: "allow" }, { action: "read", resource: "/src/file", effect: "ask" }])).toBe(false)
})

test("snapshot checks the real reviewer's location and session rules, not the target's Momus", async () => {
  const { parent, child } = fixture()
  const locations: string[] = []
  const rules = [{ action: "*", resource: "*", effect: "allow" }]
  const reviewer = { ...child, permissions: [{ action: "external_directory", resource: "*", effect: "deny" }] }
  const capture = reviewCapture({ session: { get: ({ sessionID }: {sessionID: string}) => Effect.succeed(sessionID === child.id ? reviewer : parent) },
    agent: { get: ({ location }: {location: {directory: string}}) => {
      locations.push(location.directory)
      return Effect.succeed({ data: { system: agentMarker("momus"), permissions: rules } })
    } },
  } as never)
  const result = await Effect.runPromise(capture(parent.id, child.id, process.cwd(), []))
  expect(locations).toEqual([parent.location.directory, child.location.directory])
  expect(result.complete).toBeFalse()
  expect(result.files).toEqual({})
})
