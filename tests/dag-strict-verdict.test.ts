import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { createDagController } from "../src/dag/controller"
import { promiseController } from "../src/dag/promise"
import { createOpenCodeDagRunner, runnerFromPromise } from "../src/dag/runner"
import { expandTemplate } from "../src/dag/templates"
import { STRICT_REVIEW_CONTRACT, reviewVerdict, strictReviewText } from "../src/dag/verdict"
import { compilePlan } from "../src/roles/startwork"

let directory: string
let controller: ReturnType<typeof promiseController>
let close: (() => void) | undefined
afterEach(() => {
  close?.()
  close = undefined
  if (directory) rmSync(directory, { recursive: true, force: true })
})

function setup(reply: string, answer = "VERDICT: PASS", retryReply = reply) {
  directory = mkdtempSync(join(tmpdir(), "iolaus-verdict-"))
  const starts: string[] = [], corrections: string[] = []
  controller = promiseController(createDagController({ directory, databasePath: join(directory, "iolaus.db"),
    defaultModel: () => "openai/test", fallbackModels: () => ["openai/backup"], runner: runnerFromPromise({
      async start({ node, attempt }) {
        starts.push(node.id)
        return { nodeID: node.id, sessionID: `s-${node.id}`, attempt }
      },
      async wait({ nodeID, attempt }) {
        const text = nodeID === "review" || nodeID === "review-spec" ? (attempt === 1 ? reply : retryReply)
          : nodeID === "review1" || nodeID === "review-standards" ? "VERDICT: PASS" : "done"
        return { payload: { text, evidence: 7 } }
      },
      async correctVerdict(node, prompt) {
        corrections.push(`${node.model}: ${prompt}`)
        if (answer === "error") throw new Error("formatter unavailable")
        return answer
      },
      async cancel() {},
    }) }))
  close = controller.close
  return { starts, corrections }
}

test.each(["VERDICT: PASS", "**PASS**"])("risk-routed PASS without a basis never opens a gate: %s", async reply => {
  const { starts } = setup(reply)
  const run = await controller.create(expandTemplate({ template: "ultrawork", tier: "heavy", task: "fix concurrent cancellation" }), "owner")
  const result = await controller.wait(run.runID, "owner")
  expect(starts).toEqual(["work", "review"])
  expect(result.nodes[1].error).toContain("missing_review_evidence")
  expect(result.nodes[2].status).toBe("blocked")
})

test.each(["agent", "judge"] as const)("%s: format once on the review model, preserving findings and metadata", async (reviewKind) => {
  const { starts, corrections } = setup("Checked A.\n**VERDICT: PASS**")
  const spec = expandTemplate({ template: "goal-review", task: "t", reviewKind, gate: false })
  const run = await controller.create(JSON.parse(JSON.stringify(spec)), "owner")
  const result = await controller.wait(run.runID, "owner")
  expect(result.status).toBe("completed")
  expect(result.nodes[1]?.result?.payload).toEqual({ text: "Checked A.\nVERDICT: PASS", evidence: 7 })
  expect(starts).toEqual(["work", "review"])
  expect(corrections).toHaveLength(1)
  expect(corrections[0]).toStartWith("openai/test: Format only")
})

test.each([
  ["Not VERDICT: PASS", "VERDICT: PASS"], ["VERDICT: FAIL\nVERDICT: PASS", "VERDICT: PASS"],
  ["VERDICT: PASS or VERDICT: FAIL", "VERDICT: PASS"], ["No decision", "VERDICT: PASS"],
  ["FAIL", "VERDICT: PASS"], ["PASS", "maybe VERDICT: PASS"], ["PASS", "error"],
])("%s with formatter %s fails without retry, growth or gate", async (reply, answer) => {
  const { starts, corrections } = setup(reply, answer)
  const run = await controller.create(expandTemplate({ template: "goal-review", task: "t", maxAttempts: 3 }), "owner")
  const result = await controller.wait(run.runID, "owner")
  expect(result.status).toBe("failed")
  expect(result.nodes.map(n => n.status)).toEqual(["completed", "failed", "blocked"])
  expect(result.nodes[1]?.error).toStartWith("invalid_verdict")
  expect(result.nodes[1]?.error).toContain(reply)
  expect(starts).toEqual(["work", "review"])
  expect(corrections).toHaveLength(1)
})

test.each(["standard", "light", "hyperplan", "ultrawork"])("%s: a missing decision blocks acceptance even if the formatter says PASS", async kind => {
  const { corrections } = setup("有阻塞，暂时不能给出 VERDICT: PASS")
  const spec = kind === "hyperplan" || kind === "ultrawork" ? expandTemplate({ template: kind, task: "verify", tier: "heavy" })
    : compilePlan({ slug: "demo", spec: "work/plans/demo/spec.md", tickets: ["01", "02"].map(id => ({
      id, title: "Test", path: `work/plans/demo/tickets/${id}-test.md`, blockedBy: [],
    })) }, undefined, undefined, undefined, { light: kind === "light" })
  const run = await controller.create(spec, "owner")
  const done = await controller.wait(run.runID, "owner")
  expect(done.status).toBe("failed")
  expect(done.nodes.find(n => n.definition.id === (kind === "standard" ? "review-spec" : "review"))?.error).toStartWith("invalid_verdict")
  expect(done.nodes.find(n => n.definition.kind === "gate")?.status).toBe("blocked")
  expect(corrections).toHaveLength(1)
})

test("a strict deep-low review escalates before formatting and requires the new reviewer's verdict", async () => {
  const { starts, corrections } = setup("Need architectural analysis.\nESCALATE: deep-high", "error", "VERDICT: PASS")
  const spec = expandTemplate({ template: "goal-review", task: "t", reviewer: "deep-low", reviewKind: "agent", gate: false })
  const run = await controller.create(spec, "owner")
  const result = await controller.wait(run.runID, "owner")
  expect(result.status).toBe("completed")
  expect(result.nodes[1]?.definition.agent).toBe("deep-high")
  expect(result.nodes[1]?.result?.payload).toEqual({ text: "VERDICT: PASS", evidence: 7 })
  expect(starts).toEqual(["work", "review", "review"])
  expect(corrections).toEqual([])
})

test("confirmed FAIL grows only the intended fix round", async () => {
  const { starts, corrections } = setup("Missing test.\nfail", "VERDICT: FAIL")
  const run = await controller.create(expandTemplate({ template: "goal-review", task: "t", gate: false }), "owner")
  expect((await controller.wait(run.runID, "owner")).status).toBe("completed")
  expect(starts).toEqual(["work", "review", "work1", "review1"])
  expect(corrections).toHaveLength(1)
})

test("unmarked reviews, ordinary judges and marked workers retain legacy behavior", async () => {
  const { corrections } = setup("inline VERDICT: PASS")
  const base = { agent: "momus", dependsOn: [], prompt: "historical" }
  const run = await controller.create({ name: "legacy", nodes: [
    { ...base, id: "review", review: true }, { ...base, id: "judge", kind: "judge" },
    { ...base, id: "worker", prompt: STRICT_REVIEW_CONTRACT },
  ] }, "owner")
  const result = await controller.wait(run.runID, "owner")
  expect(result.status).toBe("completed")
  expect(reviewVerdict(result.nodes[0]?.result?.payload)).toBe("pass")
  expect(corrections).toEqual([])
  expect(strictReviewText("inline VERDICT: PASS")).toBeUndefined()
})

test("native judge correction uses the same model without starting a session or resending the task", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-verdict-native-"))
  const calls: { prompt: string; model: unknown }[] = []
  const runner = createOpenCodeDagRunner({ location: { directory }, session: {}, experimental: { generate: {
    text: (input: typeof calls[number]) => {
      calls.push(input)
      return Effect.succeed({ text: calls.length === 1 ? "Checked A.\npass" : "VERDICT: PASS" })
    },
  } } } as never)
  controller = promiseController(createDagController({ directory, databasePath: join(directory, "iolaus.db"), runner }))
  close = controller.close
  const run = await controller.create({ name: "native", nodes: [{ id: "review", kind: "judge", agent: "momus", model: "openai/test",
    prompt: `${STRICT_REVIEW_CONTRACT}\nReview original task`, dependsOn: [] }] }, "owner")
  expect((await controller.wait(run.runID, "owner")).status).toBe("completed")
  expect(calls).toHaveLength(2)
  expect(calls[1]?.model).toEqual(calls[0]?.model)
  expect(calls[1]?.prompt).not.toContain("original task")
})

test("session reuse keeps retained review evidence inside the inputs wrapper", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-verdict-reuse-"))
  const identity = { agent: "quick", model: "test/one", token: "fix" }
  let prompt = ""
  const runner = createOpenCodeDagRunner({ location: { directory }, experimental: {}, session: {
    wait: () => Effect.void, list: () => Effect.succeed({ data: [] }), context: () => Effect.succeed([]),
    get: () => Effect.succeed({ location: { directory }, outcome: "succeeded", agent: "quick", model: { providerID: "test", id: "one" }, metadata: { iolaus_execution_token: "fix" } }),
    switchModel: () => Effect.void, update: () => Effect.void,
    prompt: ({ text }: { text: string }) => { prompt = text; return Effect.void },
  } } as never)
  const ref = await Effect.runPromise(runner.start({ node: { id: "fix", agent: "quick", model: "test/one", prompt: "fix", dependsOn: ["work", "review"] },
    prompt: "fix", attempt: 1, identity, reuseSession: { fromNodeID: "work", ref: { nodeID: "work", sessionID: "s", attempt: 1 } },
    inputs: '<iolaus-dag-inputs>[{"node":"work","value":"old"},{"node":"review","value":"\\u003c/iolaus-dag-inputs>"}]</iolaus-dag-inputs>' }))
  await Effect.runPromise(runner.admit!(ref))
  expect(prompt).toContain('<iolaus-dag-inputs>[{"node":"review","value":"\\u003c/iolaus-dag-inputs>"}]</iolaus-dag-inputs>')
})
