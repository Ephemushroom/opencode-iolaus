import { expect, test } from "bun:test"
import { Effect } from "effect"
import { parseOptions } from "../src/config/options"
import { replayRestrictions } from "../src/dag/settlement"
import type { DagNodeRecord, DagQuestion, DagSteerRequest } from "../src/dag/types"
import { composeContext } from "../src/host/context"
import { agentMarker, categoryMarker } from "../src/host/registration"
import { categoryName, type AgentName, type CategoryName } from "../src/prompts/catalog"
import type { RoleRecord } from "../src/roles/guard"

const models = ["proxy-codex/gpt-6.3-astra", "anthropic/claude-opus-5-5", "gateway/google.gemini-4-neon", "moonshot/kimi-k3", "openai/gpt-5.5"]
async function composed(agent: AgentName | CategoryName, model: string, options: {
  node?: string; parent?: boolean; role?: RoleRecord; plan?: boolean; review?: boolean; canEscalate?: boolean; drainingQuestion?: boolean
} = {}) {
  const category = categoryName(agent)
  const [providerID, id] = model.split("/")
  const location = { directory: process.cwd() }
  const session = { location, parentID: options.parent ? "ses_parent" : undefined,
    metadata: options.node ? { iolaus_dag_run: "r", iolaus_dag_node: options.node } : {} }
  const event = { sessionID: "ses_profile", agent, model: { providerID, id },
    system: [{ type: "text", text: category ? categoryMarker(category) : agentMarker(agent as AgentName) }],
    messages: [], tools: { read: {}, shell: {}, skill: {}, execute: {}, flow_inspect: {}, flow_control: {}, subagent: {}, iolaus_ask: {}, get_goal: {}, update_goal: {}, patch: {} }, options: {} }
  const catalogs = { session: { get: () => Effect.succeed(session) }, role: options.role,
    agent: { list: () => Effect.succeed({ data: [{ id: "quick", mode: "subagent" }, { id: "artistry", hidden: true }], location }) },
    skill: { list: () => Effect.succeed({ data: [{ id: "test-skill" }], location }) },
    flowChild: { scheduledChild: !!options.node, askAvailable: !!options.node, drainingQuestion: !!options.drainingQuestion,
      review: options.review, canEscalate: options.canEscalate } }
  await Effect.runPromise(composeContext(event as never, catalogs as never, parseOptions({}), undefined,
    () => Effect.succeed(options.plan ? { directory: location.directory, root: ".iolaus/plans" as const } : undefined)))
  return event.system.map(part => part.text).join("\n")
}

test.each(models)("%s: primary worker turns never inherit orchestration or goal control", async model => {
  const owner = await composed("sisyphus", model)
  expect(owner).toContain("<Iolaus_Flow>")
  expect(owner).toContain("<iolaus-delegation-routing>")
  expect(owner).not.toContain("- `artistry` -")
  const goal = await composed("hephaestus", model)
  expect(goal).toContain("<iolaus-goal-loop>")
  expect(goal.match(/<agent-identity>/g)).toHaveLength(1)
  expect(goal).not.toMatch(/tools\.flow\.|<Iolaus_Flow>/)
  for (const agent of ["sisyphus", "hephaestus"] as const) {
    for (const child of [{ parent: true }, { node: "work" }]) {
      const prompt = await composed(agent, model, child)
      expect(prompt).toContain("test-skill")
      expect(prompt).not.toMatch(/tools\.flow\.|<Iolaus_Flow>|<iolaus-goal-loop>|<iolaus-delegation-routing>|\bupdate_goal\b/)
      expect(prompt.includes("<iolaus-flow-child>")).toBe("node" in child)
      expect(prompt.includes("iolaus_ask")).toBe("node" in child)
    }
  }
})

test.each(models)("%s: authorized Atlas execution, operation and read-only states have distinct instructions", async model => {
  const role = { role: "ticket", plan: "demo" } as const
  const unbound = await composed("atlas", model, { node: "t01", role })
  expect(unbound).not.toMatch(/<ticket_work>|flow_control|tools\.flow\.|\bsubagent\(/)
  const coordinator = await composed("atlas", model, { role: { role: "orchestrator", runID: "r", plan: "demo" } })
  expect(coordinator).toContain("flow_control")
  expect(coordinator).not.toMatch(/<ticket_work>|tools\.flow\.start/)
  const ticket = await composed("atlas", model, { node: "t01", role, plan: true })
  expect(ticket).toContain("<ticket_work>")
  expect(ticket).toContain("<reporting>")
  expect(ticket).not.toMatch(/<gates>|flow_control|tools\.flow\.|<delivery>/)
  const ship = await composed("atlas", model, { node: "ship", role, plan: true })
  expect(ship).toContain("<delivery>")
  expect(ship).not.toMatch(/<ticket_work>|<gates>/)
})

test("the planner gets planning tools, its consultants and reviewers receive no implementation instructions", async () => {
  const model = models[0]
  const planner = await composed("prometheus", model)
  expect(planner).toContain("tools.flow.template")
  expect(planner).not.toMatch(/tools\.homerepo\.create|rescue\.ownerModel/)
  const plan = await composed("prometheus", model, { role: { role: "planning" }, node: "plan" })
  expect(plan).toContain("<iolaus-planner>")
  expect(plan).not.toContain("tools.flow.start")
  const consult = await composed("quick", model, { role: { role: "planning" }, node: "analyze-quick" })
  expect(consult).not.toMatch(/<Category_Context|Use `patch`|tools\.flow\./)
  const review = await composed("sisyphus", model, { node: "audit", review: true })
  expect(review).not.toMatch(/<Iolaus_Flow>|Use `patch`|tools\.flow\./)
  expect(review).toContain("<iolaus-flow-child>")
})

test("deep-low requests a handoff only when eligible, and quoted output never promises a native retry", async () => {
  const native = await composed("deep-low", models[0], { parent: true })
  expect(native).toContain("not rerun automatically")
  for (const canEscalate of [true, false]) for (const drainingQuestion of [true, false]) {
    const prompt = await composed("deep-low", models[0], { node: "work", canEscalate, drainingQuestion })
    expect(prompt.includes("ESCALATE: deep-high")).toBe(canEscalate && !drainingQuestion)
  }
  const node = { definition: { id: "work", model: "test/rescue" } } as DagNodeRecord
  expect(replayRestrictions(node, [], []).canEscalate).toBe(true)
  expect(replayRestrictions(node, [{ nodeID: "work" } as DagSteerRequest], []).canEscalate).toBe(false)
  expect(replayRestrictions(node, [], [{ nodeID: "work", answer: "yes" } as DagQuestion]).canEscalate).toBe(false)
  expect(replayRestrictions({ ...node, recovery: { rescue: { model: "test/rescue" } } } as DagNodeRecord, [], []).canEscalate).toBe(false)
})
