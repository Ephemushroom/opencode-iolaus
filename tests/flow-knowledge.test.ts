import { afterEach, expect, test } from "bun:test"
import { Effect } from "effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import { linkSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createDagController, type DagController } from "../src/dag/controller"
import { createOpenCodeDagNotifier, noticeFor } from "../src/dag/notices"
import { runnerFromPromise } from "../src/dag/runner"
import type { DagEvent, DagNotice, DagRunRecord } from "../src/dag/types"
import { flowKnowledgeHint, knowledgeReportHint } from "../src/host/flow-knowledge"

const cleanup: (() => void)[] = []
afterEach(() => { while (cleanup.length) cleanup.pop()!() })
const work = { id: "work", agent: "quick", model: "test/model", dependsOn: [], prompt: "PRIVATE_TASK" }
const answer = "决定：按项目隔离缓存\n依据：跨项目读取测试\nUnknowns: API key private\nPRIVATE_LOG"
const event: DagEvent = { type: "run.completed", runID: "r", generation: 2, sequence: 1, eventID: "completed", createdAt: 1 }

function completed(text = answer): DagRunRecord {
  return { runID: "r", ownerSessionID: "owner", name: "delivery", fingerprint: "fp", generation: 2, status: "completed", createdAt: 0, updatedAt: 1,
    definition: { name: "delivery", nodes: [work] }, nodes: [{ definition: work, status: "completed", fingerprint: "fp", attempt: 1,
      result: { runID: "r", nodeID: "work", attempt: 1, status: "completed", generation: 2, createdAt: 1, payload: { text },
        provenance: { agent: "quick", model: "test/model", parentNodeIDs: [], receipt: { status: "verified", checksPassed: ["test"], mutatedFiles: ["PRIVATE_PATH"] } } } }] }
}

type Sent = { sessionID: string; id: string; text: string; resume: boolean; metadata: { iolaus_flow_notice: string } }
function host() {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-knowledge-flow-")))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const location = { directory, workspaceID: "w" }
  const owner = { id: "owner", agent: "build", location, time: {}, permissions: [{ action: "iolaus_flow", resource: "*", effect: "allow" }] }
  const received: Sent[] = []
  const gate = Promise.withResolvers<void>(), delivery = Promise.withResolvers<void>()
  const ctx = { location, agent: { get: () => Effect.succeed({ data: {} }) }, session: {
    get: () => Effect.succeed(owner),
    synthetic: (message: Sent) => Effect.sync(() => {
      received.push(message)
      if (message.text.includes("Accept?")) gate.resolve()
      if (message.text.includes("The run completed")) delivery.resolve()
      return { id: message.id }
    }), context: () => Effect.succeed(received.map(message => ({ ...message, type: "synthetic" }))),
  } } as unknown as Context
  const enable = () => {
    writeFileSync(join(directory, "Workspace.md"), "PRIVATE_GUIDE")
    mkdirSync(join(directory, "wiki"))
    writeFileSync(join(directory, "wiki/Index.md"), "PRIVATE_INDEX")
  }
  const send = async (run = completed(), notice: DagNotice = noticeFor(event, completed())!, preview = true, scheduled = false) => {
    const controller = { viewRun: () => Effect.succeed(run), sessionAssignment: () => scheduled ? "retired" as const : undefined }
    const notifier = createOpenCodeDagNotifier(ctx.session, completion => flowKnowledgeHint(ctx, controller, completion, preview))
    await Effect.runPromise(notifier.send(notice))
    return received.at(-1)!.text
  }
  return { directory, owner, ctx, received, gate, delivery, enable, send }
}

test("a committed, approved delivery uses the existing wake once; the hint contains no work content and never becomes a persisted draft", async () => {
  const { directory, ctx, received, gate, delivery, enable } = host()
  enable()
  const prompts: string[] = []
  const notifier = createOpenCodeDagNotifier(ctx.session, completion => flowKnowledgeHint(ctx, controller, completion, true))
  const controller: DagController = createDagController({ directory, databasePath: join(directory, "qa.db"), notifier,
    workReportHint: node => knowledgeReportHint(directory, node),
    runner: runnerFromPromise({
      async start(input) { prompts.push(input.prompt); return { sessionID: `ses_${input.node.id}`, nodeID: input.node.id, attempt: input.attempt } },
      async wait(ref) { return { payload: { text: ref.nodeID === "review" ? "VERDICT: PASS" : answer } } },
      async cancel() {},
    }),
  })
  cleanup.push(() => Effect.runSync(controller.close))
  const run = await Effect.runPromise(controller.create({ name: "delivery", nodes: [work,
    { ...work, id: "review", review: true, sessionFrom: false, prompt: "Check", dependsOn: ["work"] },
    { id: "accept", kind: "gate", prompt: "Accept?", dependsOn: ["review"] },
  ] }, "owner"))
  await gate.promise
  expect(received).toHaveLength(1)
  expect(received[0].text).not.toContain("wiki candidate")
  await Effect.runPromise(controller.approve(run.runID, "owner", "accept", "PRIVATE_APPROVAL"))
  await delivery.promise
  expect(prompts).toEqual([expect.stringContaining("Decision:"), "Check"])
  expect(received).toHaveLength(2)
  const message = received[1]
  expect(message).toMatchObject({ sessionID: "owner", resume: true })
  expect(message.text).toContain("wiki candidate TITLE [--repo ALIAS] [--domain ID] [--source SOURCE] [--no-change]")
  expect(message.text).toContain("@i-wiki")
  expect(message.text).toContain("tools.flow.handoff({run_id, generation: 1})")
  expect(message.text).not.toMatch(/PRIVATE|隔离缓存|读取测试|API key|handoff_save/)
  const snapshot = await Effect.runPromise(controller.snapshot(run.runID, "owner"))
  expect(snapshot.run.definition.nodes[0].prompt).toBe(work.prompt)
  expect(snapshot.events.filter(e => e.type === "run.completed")).toHaveLength(1)
  const notice = snapshot.notices!.find(n => n.eventID === message.metadata.iolaus_flow_notice)!
  expect(notice).toMatchObject({ messageID: message.id, completionGeneration: 1 })
  expect(notice.text).not.toContain("wiki candidate")
  expect(await Effect.runPromise(notifier.reconcile(notice))).toEqual({ messageID: message.id })
  expect(received).toHaveLength(2)
  expect(await Effect.runPromise(controller.countRuns("owner"))).toBe(1)
  expect(readdirSync(join(directory, "wiki"))).toEqual(["Index.md"])
})

test("only a live, unlinked knowledge workspace at the owner root opts in, never a target checkout or a tasks-only workspace", async () => {
  const { directory, send } = host()
  const target = host()
  target.enable()
  const row = completed()
  const run = { ...row, definition: { ...row.definition, directory: target.directory } }
  const missing = async () => {
    expect(knowledgeReportHint(directory, work)).toBeUndefined()
    expect(await send(run)).not.toContain("wiki candidate")
  }
  await missing()
  writeFileSync(join(directory, "Workspace.md"), "tasks")
  await missing()
  const wiki = join(directory, "wiki")
  symlinkSync(join(target.directory, "wiki"), wiki)
  await missing()
  rmSync(wiki)
  mkdirSync(wiki)
  const index = join(wiki, "Index.md")
  linkSync(join(target.directory, "wiki/Index.md"), index)
  await missing()
  rmSync(index)
  writeFileSync(index, "local")
  expect(await send(run)).toContain("wiki candidate")
  expect(knowledgeReportHint(directory, { ...work, agent: "prometheus" })).toBeUndefined()
  expect(knowledgeReportHint(directory, { ...work, prompt: "<iolaus-planning>" })).toBeUndefined()
  rmSync(join(directory, "Workspace.md"))
  symlinkSync(join(target.directory, "Workspace.md"), join(directory, "Workspace.md"))
  await missing()
})

test("only a redacted, durable decision qualifies; checks alone, placeholders, secrets and unsuccessful handoffs are silent", async () => {
  const { enable, send } = host()
  enable()
  const current = completed()
  const notice = noticeFor(event, current)!
  for (const text of ["done", "Basis: tests passed", "Decision: No durable knowledge change", "决定：无长期增量", "Decision: --no-change", "Decision: No durable delta", "决定：已完成",
    "Decision: PRIVATE_TASK", "Decision: rotate API keys", "Decision: A\nDecision: B", "```\nDecision: Echo\n```", "Decision: \n"]) {
    expect(await send(completed(text))).toBe(notice.text)
  }
  const workNode = current.nodes[0]
  const unsupported = completed("Decision: No more global cache")
  const claim = unsupported.nodes[0]
  const unverified = { ...claim, result: { ...claim.result!, provenance: { ...claim.result!.provenance, receipt: undefined } } }
  expect(await send({ ...unsupported, nodes: [unverified] })).toBe(notice.text)
  const flagged = { ...workNode, result: { ...workNode.result!, provenance: { ...workNode.result!.provenance,
    receipt: { status: "unverified" as const, mutatedFiles: ["PRIVATE_PATH"], checksPassed: ["test"], unresolvedVerifyIssues: 1 } } } }
  expect(await send({ ...current, nodes: [flagged] })).toBe(notice.text)
  expect(await send({ ...current, nodes: [{ ...workNode, definition: { ...work, prompt: "<iolaus-planning>" } }] })).toBe(notice.text)
  const review = { ...workNode, definition: { ...work, id: "review", review: true as const }, result: { ...workNode.result!, nodeID: "review", payload: "VERDICT: FAIL" } }
  for (const row of [{ ...current, ownerSessionID: "stranger" }, { ...current, runID: "other" }, { ...current, generation: 3 },
    { ...current, status: "failed" as const }, { ...current, definition: { ...current.definition, observed: true as const } },
    { ...current, nodes: [{ ...workNode, attempt: 2 }] }, { ...current, nodes: [workNode, review] }]) expect(await send(row)).toBe(notice.text)
  for (const earlier of [{ ...notice, completionGeneration: undefined }, { ...notice, completionGeneration: 1 },
    noticeFor({ ...event, type: "run.failed" }, current)!, noticeFor({ ...event, type: "run.cancelled" }, current)!]) {
    expect(await send(current, earlier)).toBe(earlier.text)
  }
  const independent = await send(completed("Decision: Scope the cache by tenant"), notice, false)
  expect(independent).toContain("wiki candidate")
  expect(independent).not.toMatch(/handoff|tenant/)
})

test("identity drift, denied permissions, scheduled owners and unavailable host services do not block or enrich ordinary completion", async () => {
  const { ctx, owner, enable, send } = host()
  enable()
  const notice = noticeFor(event, completed())!
  expect(await send(completed(), notice, true, true)).toBe(notice.text)
  owner.permissions.push({ action: "execute", resource: "*", effect: "deny" })
  const cliOnly = await send()
  expect(cliOnly).toContain("wiki candidate")
  expect(cliOnly).not.toContain("tools.flow.handoff")
  for (const drift of [{ id: "other" }, { parentID: "native" }, { fork: {} }, { metadata: { iolaus_dag_run: "r" } },
    { time: { archived: 1 } }, { agent: "prometheus" }, { location: { ...owner.location, workspaceID: "elsewhere" } },
    { location: { ...owner.location, directory: "/other" } }, { permissions: [{ action: "*", resource: "*", effect: "deny" }] }]) {
    Object.assign(ctx.session, { get: () => Effect.succeed({ ...owner, ...drift }) })
    expect(await send()).toBe(notice.text)
  }
  Object.assign(ctx.session, { get: () => Effect.fail("unavailable") })
  expect(await send()).toBe(notice.text)
})
