import { expect, test } from "bun:test"
import { handoff } from "../src/dag/handoff"
import { growLoop } from "../src/dag/loop"
import { Effect } from "effect"
import type { Tool } from "@opencode/schema/tool"
import { registerHandoff } from "../src/host/flow-handoff"
import type { DagNodeRecord, DagRunRecord } from "../src/dag/types"

function node(id: string, text = "Decision: Use project scope", dependsOn: string[] = []): DagNodeRecord {
  return { definition: { id, prompt: "private prompt", dependsOn, agent: "quick" }, fingerprint: id, status: "completed", attempt: 2,
    result: { runID: "r", generation: 2, nodeID: id, attempt: 2, status: "completed", createdAt: 100, payload: { text },
      provenance: { parentNodeIDs: dependsOn, agent: "quick", model: "mock", receipt: { status: "verified", mutatedFiles: ["private"], checksPassed: ["test", "private"] } } } }
}
function run(...nodes: DagNodeRecord[]): DagRunRecord {
  return { runID: "r", ownerSessionID: "s", name: "private", fingerprint: "fp", generation: 2, status: "completed", nodes,
    definition: { name: "private", nodes: nodes.map(n => n.definition) }, createdAt: 1, updatedAt: 100 }
}

test("a grown loop keeps only the latest fix and its review, never the reused session's previous decision", () => {
  const first = run(node("work", "Decision: obsolete\nBasis: obsolete"), node("review", "VERDICT: FAIL", ["work"]))
  const loop = { review: "review", fix: "work", maxRounds: 3, executorPrompt: "fix", reviewerPrompt: "review", passIncludes: "VERDICT: PASS", failIncludes: "VERDICT: FAIL" }
  const definition = growLoop({ ...first, definition: { ...first.definition, loop } }, "review")!
  const nodes = [...first.nodes, ...definition.nodes.slice(2).map(def => {
    const current = node(def.id, def.review ? "VERDICT: PASS" : "决定：修订")
    return { ...current, definition: def, result: { ...current.result!, generation: 3 } }
  })]
  const draft = handoff({ ...first, generation: 3, definition, nodes }, "s", 3)
  expect(draft?.findings).toEqual({ decision: "修订" })
  expect(draft?.sources.map(s => s.nodeID)).toEqual(["work1"])
  expect(draft?.reviews).toEqual([{ nodeID: "review1", attempt: 2 }])
})

test("only labeled findings and check categories from the final attempt become evidence", () => {
  const work = node("work", "Problem: Wrong hits\nDecision: Scope by project\nBasis: Keys differ\nRejected: Global recall\nUnknowns: Branch history\nprivate logs")
  const draft = handoff(run(work), "s", 2)
  expect(draft).toMatchObject({ runID: "r", generation: 2, suggestedProject: "Home", review: "unverified", merge: "unverified", deployment: "unverified",
    findings: { problem: "Wrong hits", decision: "Scope by project", basis: "Keys differ", rejected: "Global recall", unknowns: "Branch history" },
    sources: [{ nodeID: "work", attempt: 2, generation: 2, project: "Home", branch: "unverified", checksPassed: ["test"] }] })
  expect(JSON.stringify(draft)).not.toContain("private")
})

test("a reused work session replaces the entire previous finding, not just matching fields", () => {
  const old = node("old", "Decision: obsolete\nBasis: superseded")
  const fix = node("fix", "Decision: corrected", ["old"])
  const provenance = { ...fix.result!.provenance, sessionReusedFrom: { nodeID: "old", sessionID: "same" } }
  const draft = handoff(run(old, { ...fix, result: { ...fix.result!, provenance } }), "s", 2)
  expect(draft?.findings).toEqual({ decision: "corrected" })
  expect(draft?.sources.map(s => s.nodeID)).toEqual(["fix"])
})

test("parallel disagreements are not consensus and logs cannot supply a labeled decision", () => {
  const a = node("a", "Decision: A\nBasis: test results")
  const b = node("b", "Decision: B\nBasis: test results")
  const logs = node("logs", "```text\nProblem: echoed log\n```\n<tool>\nUnknowns: output\n</tool>")
  expect(handoff(run(a, b, logs), "s", 2)?.findings).toEqual({ basis: "test results" })
})

test("cross-repository consensus recommends Home; redaction precedes revision binding", () => {
  const a = node("a", "Problem: private prompt\nDecision: sk-12345678901234567890\nBasis: tool output: private\nRejected: password=hunter2\nUnknowns: Bearer sensitive")
  const b = node("b", "unstructured private")
  const record = run({ ...a, definition: { ...a.definition, reference: "A" } }, { ...b, definition: { ...b.definition, reference: "B" } })
  const draft = handoff(record, "s", 2)!
  expect(draft.findings).toEqual({})
  expect(draft.suggestedProject).toBe("Home")
  expect(draft.sources.map(s => s.project)).toEqual(["A", "B"])
  const edit = handoff(record, "s", 2, { decision: "Use local scope" })!
  expect(edit.decisionID).toBe(draft.decisionID)
  expect(edit.revision).not.toBe(draft.revision)
  expect(edit.findings.decision).toBe("Use local scope")
  expect(handoff(record, "s", 2, { decision: "token: private" })).toBeUndefined()
})

test("live primary owner only: duplicates are inert, edit, cancellation, permission and generation changes fence the bridge", async () => {
  const location = { directory: process.cwd() }
  const call = { sessionID: "s", agent: "build", messageID: "m" }
  const session = { id: "s", location, agent: "build", time: { busy: 1 }, parentID: "parent", permissions: [{ action: "*", resource: "*", effect: "allow" }] }
  let tool!: Tool.Info
  const messages = [{ id: "u", type: "user" }, { id: "m", type: "assistant" }]
  const ctx = { location, session: { get: () => Effect.succeed(session), context: () => Effect.succeed(messages) },
    agent: { get: () => Effect.succeed({ data: {} }) }, tool: { transform: (f: Function) => Effect.sync(() => f({ add: (t: Tool.Info) => { tool = t } })) } }
  const record = run(node("work"))
  const before = JSON.stringify(record)
  let delay = async () => {}
  const snapshot = (id: string, owner: string) => id === "r" && owner === "s" ? Effect.promise(async () => { await delay(); return { run: record } }) : Effect.fail("not owned")
  const preview = async (extra = {}) => (await Effect.runPromise(tool.execute({ run_id: "r", generation: 2, ...extra } as never, call as never))).output as { ok: boolean; candidate: NonNullable<ReturnType<typeof handoff>> }
  await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    yield* registerHandoff(ctx as never, { snapshot, sessionAssignment: () => undefined } as never)
    yield* Effect.promise(async () => {
      expect(tool.options?.permission).toBe("iolaus_flow")
      expect((await preview()).ok).toBe(false)
      session.parentID = ""
      expect((await preview({ run_id: "other" })).ok).toBe(false)
      const first = await preview()
      expect(first.ok).toBe(true)
      expect(await preview()).toEqual(first)
      const resolve = [...Reflect.get(globalThis, Symbol.for("opencode.flow-handoff.v1"))].at(-1)
      const read = (revision = first.candidate.revision) => resolve({ ...call, ...location, runID: "r", generation: 2, decisionID: "final", revision })
      expect(await read()).toEqual(first)
      const edit = await preview({ edits: { decision: "Edited" } })
      expect((await read()).ok).toBe(false)
      expect(await read(edit.candidate.revision)).toEqual(edit)
      await preview({ cancel: true })
      expect((await read(edit.candidate.revision)).ok).toBe(false)
      messages.splice(1, 0, ...[1, 2].map(i => ({ type: "synthetic", id: `notice${i}` })))
      expect((await preview()).ok).toBe(false)
      messages.splice(1, 2)
      delay = async () => { await preview({ cancel: true }) }
      expect((await preview()).ok).toBe(false)
      delay = async () => {}
      expect(await preview()).toEqual(first)
      session.permissions[0].effect = "deny"
      expect((await read()).ok).toBe(false)
      session.permissions[0].effect = "allow"
      expect(await preview()).toEqual(first)
      expect(JSON.stringify(record)).toEqual(before)
      Object.assign(record, { generation: 3 })
      expect((await read()).ok).toBe(false)
    })
  })))
})

test("owner, generation, successful attempts, final review and explicit gate approval are mandatory", () => {
  const work = node("work")
  const review = node("review", "VERDICT: PASS", ["work"])
  const reviewed: DagNodeRecord = { ...review, definition: { ...review.definition, review: true } }
  const gate = node("accept", "", ["review"])
  const approved = { ...gate, definition: { ...gate.definition, kind: "gate" as const }, result: { ...gate.result!, payload: { decision: "approved", note: "private" }, provenance: { ...gate.result!.provenance, agent: "human", model: "gate" } } }
  const good = run(work, reviewed, approved)
  expect(handoff(good, "s", 2)?.review).toBe("pass")
  expect(handoff(good, "other", 2)).toBeUndefined()
  expect(handoff(good, "s", 1)).toBeUndefined()
  for (const status of ["running", "paused", "failed", "cancelled", "interrupted"] as const) expect(handoff({ ...good, status }, "s", 2)).toBeUndefined()
  for (const bad of [run({ ...work, attempt: 3 }), run({ ...work, status: "reused" }), run({ ...work, result: { ...work.result!, generation: 1 } }),
    run(work, reviewed, { ...approved, status: "skipped" }), run(work, reviewed, { ...approved, result: gate.result }),
    ...["VERDICT: FAIL", "unclear", "VERDICT: PASS VERDICT: FAIL"].map(text => run(work, { ...reviewed, result: { ...review.result!, payload: { text } } }))]) {
    expect(handoff(bad, "s", 2)).toBeUndefined()
  }
})
