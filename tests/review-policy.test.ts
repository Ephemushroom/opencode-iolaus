import { expect, test } from "bun:test"
import { Effect } from "effect"
import { agentMarker, readOnlyMomus } from "../src/host/registration"
import { createFlowTools } from "../src/dag/tool"
import type { DagDefinition } from "../src/dag/types"
import { compileFlowInput } from "../src/dag/compile"
import { resolveDefaultSessionReuse } from "../src/dag/graph"
import { resolveInputs } from "../src/dag/inputs"
import { failureSignature } from "../src/dag/loop"
import { needsReviewBasis } from "../src/dag/review-policy"
import { expandTemplate } from "../src/dag/templates"
import type { DagRunRecord } from "../src/dag/types"
import { compilePlan } from "../src/roles/startwork"

const task = "Fix concurrent cancellation and recovery"
const graph = (options: object) => expandTemplate({ task, template: "ultrawork", ...options })

test("host promotion needs the built-in reviewer and an effective blanket edit deny", async () => {
  const deny = { action: "edit", resource: "*", effect: "deny" } as const
  const builtin = { system: agentMarker("momus"), mode: "subagent", permissions: [deny] }
  expect(readOnlyMomus(builtin)).toBe(true)
  for (const info of [undefined, { ...builtin, system: "user" }, { ...builtin, permissions: [] },
    ...["edit", "*", "ed*"].map(action => ({ ...builtin, permissions: [deny, { action, resource: "src/*", effect: "allow" as const }] }))]) {
    expect(readOnlyMomus(info)).toBe(false)
  }
  for (const allow of [true, false]) {
    let probes = 0
    const tools = createFlowTools({} as never, { canInspect: () => { probes++; return Effect.succeed(allow) } })
    const template = tools.find(tool => tool.name === "template")!
    const preview = async (options: object) => {
      const r = await Effect.runPromise(template.execute({ template: "ultrawork", task, dryRun: true, ...options } as never, { sessionID: "owner" } as never))
      return (r.output as { definition: DagDefinition }).definition.nodes.find(n => n.id === "review")
    }
    expect(await preview({})).toBeUndefined()
    expect(await preview({ tier: "heavy", review: false })).toBeUndefined()
    expect((await preview({ review: "judge" }))?.kind).toBe("judge")
    expect(probes).toBe(0)
    expect((await preview({ tier: "heavy" }))?.kind ?? "agent").toBe(allow ? "agent" : "judge")
    expect(probes).toBe(1)
  }
})

test("risk only changes already-enabled review; explicit kind and session win", () => {
  for (const options of [{}, { tier: "light" }, { tier: "heavy", review: false }]) {
    const d = graph(options)
    expect(d.nodes.map(n => n.id)).toEqual(["work", "accept"])
    expect(d.loop).toBeUndefined()
  }
  const d = graph({ tier: "heavy" })
  expect(d.nodes[1]).toMatchObject({ review: true, sessionFrom: false })
  expect(needsReviewBasis(d.nodes[1].prompt)).toBe(true)
  expect(d.loop?.reviewerPrompt).toContain("Concurrency:")
  expect(graph({ review: "agent", reviewSessionMode: "same-session" }).nodes[1].sessionFrom).toBe("work")
  const judge = graph({ review: "judge" }).nodes[1]
  expect(judge.kind).toBe("judge")
  expect(judge.prompt).not.toContain("verify.model")
  expect(graph({ tier: "heavy", reviewer: "quick" }).nodes[1].kind).toBe("judge")
  expect(graph({ review: "agent", reviewer: "quick" }).nodes[1].review).toBe(true)
  expect(graph({ tier: "heavy", task: "Review documentation" }).nodes[1].kind).toBe("judge")
})

test("shorthand and high-risk planning preserve counterevidence without extra agents", () => {
  const custom = (review: object | boolean) => resolveDefaultSessionReuse(compileFlowInput({ name: "work", nodes: [{ id: "x", agent: "quick", prompt: task }], review }))
  expect(custom(true).nodes[1].sessionFrom).toBe(false)
  expect(custom({ session: "same-session" }).nodes[1].sessionFrom).toBe("x")
  expect(custom({ mode: "judge" }).nodes[1].kind).toBe("judge")
  const plan = graph({ template: "hyperplan" })
  expect(plan.nodes).toHaveLength(16)
  const metis = plan.nodes.find(n => n.id === "distill")!
  expect(metis.inputs?.map(i => i.node)).toEqual(["*", ...plan.nodes.filter(n => n.id.startsWith("attack-")).map(n => n.id)])
  expect(plan.nodes.find(n => n.id === "review")?.sessionFrom).toBe(false)
  const ticket = (id: string) => ({ id, title: task, path: `tickets/${id}.md`, blockedBy: [] })
  const spec = { slug: "demo", spec: "spec.md", tickets: [ticket("01"), ticket("02")] }
  const full = compilePlan(spec, "ref")
  expect(full.nodes.find(n => n.id === "review-spec")?.prompt).toContain("Concurrency:")
  expect(full.nodes.find(n => n.id === "review-standards")?.prompt).not.toContain("Concurrency:")
})

test("only review consumers get small receipt metadata and never raw paths or checker diagnostics", () => {
  const definition = graph({ review: "agent" })
  const [work, review] = definition.nodes
  const receipt = { status: "unverified", checksPassed: ["lint"], mutatedFiles: ["private-path"], unverifiedClaims: ["test"], unresolvedVerifyIssues: 2,
    unresolvedVerifyDetails: [{ checker: "private-checker", count: 2, kind: "issues" }] }
  const run = { definition, nodes: [{ definition: work, result: { payload: "ok", provenance: { receipt } } }] } as unknown as DagRunRecord
  const input = resolveInputs({ definition: review } as never, run)[0]
  expect(input.provenance?.receipt).toEqual({ status: "unverified", checksPassed: ["lint"], mutations: 1, unverifiedClaims: ["test"], unresolvedVerifyIssues: 2 })
  expect(JSON.stringify(input)).not.toContain("private-")
  expect(resolveInputs({ definition: { ...review, id: "consumer", review: undefined } } as never, run)[0].provenance?.receipt).toBeUndefined()
})

test("stable, distinct finding IDs tolerate rewording but mixed legacy reviews cannot hide new blockers", () => {
  const a = "Finding [TEAM-S04]: no stop guard\nFinding [TEAM-S05]: stale owner\nVERDICT: FAIL"
  const b = "Finding [TEAM-S05]: owner is stale\nFinding [TEAM-S04]: still no guard\nVERDICT: FAIL"
  expect(failureSignature(a)).toEqual(failureSignature(b))
  expect(failureSignature(`Another blocker\n${a}`)).not.toEqual(failureSignature(b))
  expect(failureSignature(a.replace("S04", "S06"))).not.toEqual(failureSignature(b))
})
