import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Deferred, Effect, Fiber, Queue, Stream } from "effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import { Agent } from "@opencode/plugin"
import type { AgentEditor } from "@opencode/plugin/effect/agent"
import type { SessionIdleBackground } from "@opencode/plugin/effect/session"
import { Session } from "@opencode/schema/session"
import { loadPlan, resolvePlan, PLANNING_MARKER, ticketMarker } from "../src/roles/plan"
import { compilePlan } from "../src/roles/startwork"
import { COMBINED_REVIEW, SPEC_REVIEW, STANDARDS_REVIEW } from "../src/prompts/agents/specialists/momus-intent"
import { getMomusPromptSelection } from "../src/prompts/agents/specialists/momus"
import { denial, inheritPlanning, resolvePolicy } from "../src/roles/guard"
import { parseCommand, COMMAND_OWNERS } from "../src/roles/command"
import { clearGoal, createGoalRuntime, extendGoal, readGoal, resumeGoal, saveGoal, setGoal, updateGoal, GOAL_MAX_CONTINUATIONS, GOAL_STAGNATION_LIMIT, GOAL_TOOL_NAMES, type Goal } from "../src/roles/goal"
import { isGoalSessionInfo, registerRoles } from "../src/roles/register"
import { tierSource, type TierSession } from "../src/roles/tier"
import { DagValidationError } from "../src/dag/errors"
import { validateDefinition } from "../src/dag/graph"
import { applyDefaultModels } from "../src/dag/controller"
import { evaluateCondition } from "../src/dag/condition"
import { classifyReview } from "../src/dag/loop"
import { REVIEW_VERDICT_FAIL, REVIEW_VERDICT_PASS, reviewVerdictCondition, strictReviewText } from "../src/dag/verdict"
import { agentMarker, registerAgents } from "../src/host/registration"
import { FLOW_START_TOOL, FLOW_TEMPLATE_TOOL, FLOW_INSPECT_TOOL } from "../src/dag/tool"
import { SESSION_INTERRUPT_TOOL } from "../src/host/session-tools"
import { parseOptions } from "../src/config/options"
import { evaluate } from "../src/ast-grep/permissions"
import { renderAgent } from "../src/prompts/render"
import { buildDynamicHephaestusPrompt } from "../src/prompts/agents/hephaestus/route"
import { SessionStateStore } from "../src/state/database"
import { readRole, saveRole } from "../src/roles/register"
import { ALL_LANES } from "./lanes"
import { HOMEREPO_MUTATION_TOOLS } from "../src/homerepo/schema"

let directory: string | undefined

test("implementation review keeps no-change evidence on the requirements axis and preserves human acceptance", () => {
  const plan = { slug: "example", spec: "example/spec.md", tickets: ["01", "02"].map((id) => ({ id, title: id, path: `example/${id}.md`, blockedBy: [] })) }
  for (const light of [false, true]) {
    const { nodes } = compilePlan(plan, "base-revision", undefined, undefined, { light })
    for (const review of nodes.filter((n) => n.agent === "momus")) {
      expect(review.prompt.includes(STANDARDS_REVIEW)).toBe(review.id !== "review-spec")
      expect(review.prompt.includes(SPEC_REVIEW)).toBe(review.id !== "review-standards")
      expect(review.prompt.includes(COMBINED_REVIEW)).toBe(light)
      expect(review.prompt).toContain("base-revision")
      expect(review.prompt).not.toMatch(/immediately return VERDICT: PASS|git diff|git status/)
    }
    expect(nodes.find((n) => n.id === "accept")?.kind).toBe("gate")
    const fix = nodes.find((n) => n.id === "fix")!
    for (const [report, needsFix] of [
      ["No changes; export still missing.\nVERDICT: FAIL", true],
      ["Export exists but no proof of required round trip.\nVERDICT: FAIL", true],
      ["No changes; existing export round trip preserves both required fields in fixture A.\nVERDICT: PASS", false],
    ] as const) {
      const verdict = strictReviewText(report)!
      const results = new Map(light ? [["review", verdict]] : [["review-standards", "No changed files.\nVERDICT: PASS"], ["review-spec", verdict]])
      expect(evaluateCondition(fix.when!, results)).toBe(needsFix)
    }
  }
  expect(strictReviewText("Missing export.\nFAIL", REVIEW_VERDICT_PASS)).toBeUndefined()
  expect(strictReviewText("Missing export.\nFAIL", REVIEW_VERDICT_FAIL)).toContain(REVIEW_VERDICT_FAIL)
  expect(strictReviewText("Missing export.\nPASS\nFAIL")).toBeUndefined()
})

test.each(["gpt-6.3-astra", "gpt-5.4", "claude-fable-5-2", "unknown"])("Momus %s preserves evidence thresholds without approval defaults", (model) => {
  const { prompt } = getMomusPromptSelection(model)
  expect(prompt).toContain(SPEC_REVIEW)
  expect(prompt).toContain(STANDARDS_REVIEW)
  expect(prompt).not.toMatch(/80%|default (?:to )?pass|approve by default|approval bias|when in doubt, approve|git diff/i)
})
afterEach(() => { if (directory) rmSync(directory, { recursive: true, force: true }); directory = undefined })

function project(tickets: Record<string, string>, spec = "# Spec\nProblem and solution.\n"): string {
  directory = mkdtempSync(join(tmpdir(), "iolaus-roles-"))
  const root = join(directory, ".iolaus/plans/cache/tickets")
  mkdirSync(root, { recursive: true })
  if (spec) writeFileSync(join(directory, ".iolaus/plans/cache/spec.md"), spec)
  for (const [file, text] of Object.entries(tickets)) writeFileSync(join(root, file), text)
  return directory
}

const ticket = (n: string, blocked: string) => `# ${n}: Slice ${n}\n\n**Blocked by:** ${blocked}\n\n- [ ] works\n`

test("plans load with blocking edges and reject missing lines, unknown blockers and cycles", () => {
  const dir = project({ "01-schema.md": ticket("01", "None"), "02-api.md": ticket("02", "01"), "03-ui.md": ticket("03", "01, 02") })
  const result = loadPlan(dir, "cache")
  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.plan.tickets.map((t) => [t.id, t.blockedBy])).toEqual([["01", []], ["02", ["01"]], ["03", ["01", "02"]]])
  expect(resolvePlan(dir, "").ok).toBe(true)
  rmSync(dir, { recursive: true, force: true })

  const bad = project({ "01-a.md": "# 01: a\nno line\n", "02-b.md": ticket("02", "07"), "03-c.md": ticket("03", "04"), "04-d.md": ticket("04", "03") }, "")
  const failed = loadPlan(bad, "cache")
  expect(failed.ok).toBe(false)
  if (failed.ok) return
  expect(failed.errors.join("\n")).toMatch(/spec\.md is missing/)
  expect(failed.errors.join("\n")).toMatch(/01-a\.md: missing the "\*\*Blocked by:\*\*" line/)
  expect(failed.errors.join("\n")).toMatch(/blocked by unknown ticket 07/)
  expect(failed.errors.join("\n")).toMatch(/form a cycle/)
  expect(loadPlan(bad, "../etc").ok).toBe(false)
  expect(resolvePlan(bad, "").ok).toBe(false)
})

test("start-work compiles tickets to fresh Atlas nodes, two review axes, a conditional fix and an accept gate", () => {
  const dir = project({ "01-schema.md": ticket("01", "None"), "02-api.md": ticket("02", "01") })
  const result = loadPlan(dir, "cache")
  if (!result.ok) throw new Error(result.errors.join())
  const def = compilePlan(result.plan, "abc123")
  validateDefinition(applyDefaultModels(def, () => "openai/gpt-5.5"))
  expect(def.maxParallel).toBe(1)
  expect(def.nodes.map((n) => n.id)).toEqual(["t01", "t02", "review-standards", "review-spec", "fix", "accept"])
  expect(def.nodes.find((n) => n.id === "t02")?.dependsOn).toEqual(["t01"])
  expect(def.nodes.filter((n) => n.id.startsWith("t")).every((n) => n.agent === "atlas" && n.prompt.startsWith(ticketMarker("cache", n.id.slice(1))))).toBe(true)
  expect(def.nodes.find((n) => n.id === "review-spec")?.dependsOn).toEqual(["t01", "t02"])
  const fix = def.nodes.find((n) => n.id === "fix")?.when
  expect(fix).toEqual({ any: [reviewVerdictCondition("review-standards", "fail"), reviewVerdictCondition("review-spec", "fail")] })
  if (!fix) throw new Error("No review fix condition")
  const matches = (standards: string, spec: string) => evaluateCondition(fix, new Map([
    ["review-standards", { text: standards }], ["review-spec", { text: spec }],
  ]))
  const pass = `The draft said ${REVIEW_VERDICT_FAIL}.\n**${REVIEW_VERDICT_PASS}**\n\n`
  const fail = `The draft said ${REVIEW_VERDICT_PASS}.\n**${REVIEW_VERDICT_FAIL}**\r\n \r\n`
  expect(matches(fail, pass)).toBe(true)
  expect(matches(pass, fail)).toBe(true)
  expect(matches(pass, pass)).toBe(false)
  expect(matches(`${REVIEW_VERDICT_FAIL}\nNo verdict`, `${REVIEW_VERDICT_FAIL} and ${REVIEW_VERDICT_PASS}`)).toBe(false)
  expect(def.nodes.filter((definition) => classifyReview({ definition, fingerprint: definition.id, status: "pending", attempt: 0 }, def))
    .map((node) => [node.id, node.kind])).toEqual([["review-standards", undefined], ["review-spec", undefined]])
  expect(def.nodes.find((n) => n.id === "accept")?.kind).toBe("gate")
})

test("role policy: planner writes only plan and domain docs, Atlas needs a plan, workers are unrestricted", () => {
  const dir = "/p"
  const edit = (path: string) => ({ filePath: path, oldString: "a", newString: "b" })
  expect(denial("planner", "edit", edit(".iolaus/plans/x/spec.md"), dir)).toBeUndefined()
  for (const path of ["CONTEXT.md", "CONTEXT-MAP.md", "docs/adr/0001-x.md", "src/ordering/CONTEXT.md", "src/domain/docs/adr/0001-x.md", "GLOSSARY.md", "GLOSSARY-MAP.md", "domain/GLOSSARY.md", "src/domain/GLOSSARY-MAP.md"]) {
    for (const policy of ["planner", "planning"] as const) expect(denial(policy, "write", edit(path), dir)).toBeUndefined()
  }
  for (const path of ["../GLOSSARY.md", "../other/GLOSSARY-MAP.md", "GLOSSARY.md.ts", "src/GLOSSARY-MAP.md.bak"]) expect(denial("planner", "write", edit(path), dir)).toMatch(/read-only/)
  expect(denial("planner", "edit", edit("src/a.ts"), dir)).toMatch(/read-only/)
  expect(denial("planner", "edit", edit("../outside/.iolaus/plans/x.md"), dir)).toMatch(/read-only/)
  expect(denial("planner", "patch", { patchText: "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-a\n+b\n*** End Patch" }, dir)).toMatch(/src\/a\.ts/)
  expect(denial("planner", "shell", { command: "ls" }, dir)).toMatch(/no shell/)
  expect(denial("planner", FLOW_TEMPLATE_TOOL, { template: "ultrawork", task: "x" }, dir)).toMatch(/only planning runs/)
  expect(denial("planner", FLOW_TEMPLATE_TOOL, { template: "hyperplan", task: "x" }, dir)).toBeUndefined()
  expect(denial("planner", FLOW_INSPECT_TOOL, { wait: true, run_id: "r" }, dir)).toBeUndefined()
  for (const tool of ["ast_grep_rewrite", "ast_grep_scan"]) {
    // Ordinary and planner calls reach the preview-only executor. Restricted roles may refuse earlier.
    expect(denial("planner", tool, { apply: true }, dir)).toBeUndefined()
    expect(denial("worker", tool, { apply: true }, dir)).toBeUndefined()
    expect(denial("planning", tool, { apply: true }, dir)).toMatch(/codemods/)
    for (const role of ["planning", "atlas-unbound", "atlas-orchestrator"] as const) {
      expect(denial(role, tool, { apply: true }, dir)).toBeDefined()
      expect(denial(role, tool, { apply: false }, dir)).toBeUndefined()
    }
  }
  for (const [tool, input] of [["edit", edit("src/a.ts")], ["shell", {}], ["subagent", { prompt: "x" }], [FLOW_START_TOOL, {}]] as const) {
    expect(denial("atlas-unbound", tool, input, dir)).toMatch(/\/start-work/)
    expect(denial("atlas-orchestrator", tool, input, dir)).toMatch(/orchestrates/)
  }
  expect(denial("atlas-unbound", "read", { path: "a" }, dir)).toBeUndefined()
  expect(denial("atlas-orchestrator", FLOW_INSPECT_TOOL, { wait: true, run_id: "r" }, dir)).toBeUndefined()
  expect(denial("worker", "edit", edit(".iolaus/plans/x/spec.md"), dir)).toBeUndefined()
  expect(denial("worker", "edit", edit("src/a.ts"), dir)).toBeUndefined()
  expect(denial("native", "edit", edit(".iolaus/plans/x/spec.md"), dir)).toBeUndefined()

  expect(resolvePolicy("prometheus", undefined, false)).toBe("planner")
  expect(resolvePolicy("sisyphus", { role: "planning" }, false)).toBe("planning")
  expect(resolvePolicy("atlas", undefined, false)).toBe("atlas-unbound")
  expect(resolvePolicy("atlas", { role: "ticket", plan: "p" }, false)).toBe("atlas-unbound")
  expect(resolvePolicy("atlas", { role: "ticket", plan: "p" }, true)).toBe("worker")
  expect(resolvePolicy("atlas", { role: "orchestrator", plan: "p", runID: "r" }, true)).toBe("atlas-orchestrator")
  expect(resolvePolicy("hephaestus", undefined, false)).toBe("worker")
})

test("a planner's subagents and DAG nodes inherit the planning notice; gates and judges do not", () => {
  const sub = { agent: "explore", prompt: "look" }
  expect(inheritPlanning("subagent", sub)).toBe(true)
  expect(sub.prompt).toContain(PLANNING_MARKER)
  expect(sub.prompt).toContain("read-only")
  inheritPlanning("subagent", sub)
  expect(sub.prompt.split(PLANNING_MARKER).length).toBe(2)
  const dag: Record<string, unknown> = { name: "planning", stages: [{ id: "work", agent: "quick", prompt: "Plan" }], review: true, gate: true }
  expect(inheritPlanning(FLOW_START_TOOL, dag)).toBe(true)
  expect(dag.stages).toBeUndefined()
  const nodes = dag.nodes as { id: string; kind?: string; prompt: string }[]
  expect(nodes.filter((n) => n.kind !== "gate" && n.kind !== "judge").every((n) => n.prompt.includes(PLANNING_MARKER))).toBe(true)
  expect(nodes.find((n) => n.kind === "gate")?.prompt.includes(PLANNING_MARKER)).toBe(false)
  expect(inheritPlanning(FLOW_INSPECT_TOOL, { wait: true, run_id: "r" })).toBe(false)
})

test("Home Repo mutations are blocked by planning and Atlas policies, including Flow worktree authoring", () => {
  for (const policy of ["planner", "planning", "atlas-unbound", "atlas-orchestrator"] as const) {
    for (const tool of HOMEREPO_MUTATION_TOOLS) expect(denial(policy, tool, {}, "/p")).toBeDefined()
    for (const tool of ["homerepo_status", "homerepo_resolve"]) expect(denial(policy, tool, {}, "/p")).toBeUndefined()
  }
  for (const policy of ["planner", "planning"] as const) for (const tool of ["flow_start", "flow_amend"]) {
    for (const input of [{ nodes: [{ worktree: true }] }, { stages: [[{ worktree: true }]] }]) expect(denial(policy, tool, input, "/p")).toContain("worktree: true")
    expect(denial(policy, tool, { nodes: [{ worktree: false }] }, "/p")).toBeUndefined()
  }
})

test("only an independently configured Prometheus can use its native edit grant outside plans", async () => {
  const root = project({ "01-edit.md": ticket("01", "None") })
  const state = new SessionStateStore(join(root, ".iolaus/iolaus.db"))
  const location = { directory: root }
  const owner = { id: "s", agent: "prometheus", location }
  let before!: (event: unknown) => Effect.Effect<unknown, unknown>
  let session: typeof owner & { parentID?: string; fork?: object; metadata?: Record<string, unknown> } | undefined = owner
  let info: { id: string; system?: string } | undefined = { id: "prometheus", system: "user-defined" }
  let conflict = false
  const ctx = {
    location,
    session: { get: () => session ? Effect.succeed(session) : Effect.fail("unavailable"), hook: () => Effect.void },
    agent: { get: () => info ? Effect.succeed({ data: info, location }) : Effect.fail("unavailable") },
    tool: { hook: (_: string, hook: typeof before) => Effect.sync(() => { before = hook }) },
  } as unknown as Context
  try {
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      yield* registerRoles(ctx, parseOptions({ agents: ["prometheus"] }), {
        state, trace: () => {}, directory: () => Effect.succeed(root), controller: {} as never,
        projectConflict: () => conflict, source: () => Effect.die("not used"),
      })
      const call = (tool = "edit", path = "src/a.ts") => Effect.exit(before({ sessionID: owner.id, agent: owner.agent, tool, input: { path } })).pipe(Effect.map(exit => exit._tag))
      for (const tool of ["edit", "write", "patch", "apply_patch"]) expect(yield* call(tool)).toBe("Success")
      expect(yield* call("patch", "")).toBe("Failure")
      expect(yield* call("shell")).toBe("Failure")
      conflict = true
      expect(yield* call()).toBe("Failure")
      conflict = false
      for (session of [undefined, { ...owner, id: "other" }, { ...owner, agent: "other" }, { ...owner, parentID: "parent" }, { ...owner, fork: {} },
        { ...owner, metadata: { iolaus_dag_run: "run" } }, { ...owner, location: { directory: "/other" } }]) {
        expect(yield* call()).toBe("Failure")
      }
      session = owner
      for (info of [undefined, { id: "other", system: "custom" }, { id: "prometheus" }, { id: "prometheus", system: agentMarker("prometheus") }]) {
        expect(yield* call()).toBe("Failure")
      }
      expect(yield* call("write", "docs/adr/decision.md")).toBe("Success")
      info = { id: "prometheus", system: "user-defined" }
      saveRole(state, owner.id, { role: "planning" })
      expect(yield* call()).toBe("Failure")
    })))
  } finally { state.close() }
})

test("Home Repo execute.before denies Flow descendants and unknown ancestry even for native agents", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-home-role-hook-"))
  const state = new SessionStateStore(join(directory, "iolaus.db"))
  type Hook = (event: unknown) => Effect.Effect<unknown, unknown>
  const hooks = new Map<string, Hook>()
  const sessions = new Map<string, { agent: string; parentID?: string; metadata?: Record<string, unknown> }>()
  const ctx = {
    session: {
      get: ({ sessionID }: { sessionID: string }) => sessions.has(sessionID) ? Effect.succeed(sessions.get(sessionID)) : Effect.fail(new Error("unavailable")),
      hook: () => Effect.void,
    },
    tool: { hook: (name: string, hook: Hook) => Effect.sync(() => { hooks.set(name, hook) }) },
  } as unknown as Context
  try {
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      yield* registerRoles(ctx, parseOptions({ agents: [] }), { state, trace: () => {}, directory: () => Effect.succeed(directory!), controller: {} as never, source: () => Effect.die("not used") })
      const call = (tool: string) => hooks.get("execute.before")!({ sessionID: "owner", agent: "build", tool, input: {} })
      sessions.set("owner", { agent: "build", parentID: "parent" })
      for (const metadata of [{ iolaus_dag_node: "work" }, { iolaus_dag_run: "run" }]) {
        sessions.set("parent", { agent: "quick", metadata })
        for (const tool of HOMEREPO_MUTATION_TOOLS) expect((yield* Effect.exit(call(tool)))._tag).toBe("Failure")
      }
      sessions.delete("parent")
      expect((yield* Effect.exit(call("homerepo_create")))._tag).toBe("Failure")
      sessions.set("owner", { agent: "build" })
      expect((yield* Effect.exit(call("homerepo_create")))._tag).toBe("Success")
      sessions.set("owner", { agent: "build", metadata: { iolaus_dag_node: "work" } })
      expect((yield* Effect.exit(call("homerepo_bind")))._tag).toBe("Failure")
      expect((yield* Effect.exit(call("homerepo_status")))._tag).toBe("Success")
    })))
  } finally { state.close() }
})

test("independent session tools require native ancestry at both endpoints without changing subagent tiers", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-session-hook-"))
  const state = new SessionStateStore(join(directory, "iolaus.db"))
  const sessions: Record<string, TierSession> = {
    root: { agent: "build" }, peer: { agent: "build" }, child: { agent: "general", parentID: "root" },
    nested: { agent: "general", parentID: "child" }, missing: { agent: "general", parentID: "gone" },
    cycle: { agent: "general", parentID: "cycle" }, unknown: {}, sticky: { agent: "build" },
  }
  const get = (id: string) => sessions[id] ? Effect.succeed(sessions[id]) : Effect.fail(new DagValidationError("unavailable"))
  let before!: (event: unknown) => Effect.Effect<unknown, unknown>
  const ctx = {
    session: { get: ({ sessionID }: { sessionID: string }) => get(sessionID), hook: () => Effect.void },
    tool: { hook: (_: string, hook: typeof before) => Effect.sync(() => { before = hook }) },
  } as unknown as Context
  try {
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      yield* registerRoles(ctx, parseOptions({ agents: [] }), { state, trace: () => {}, directory: () => Effect.succeed(directory!), controller: {} as never,
        source: (id) => tierSource(id, get, () => Effect.succeed(undefined)) })
      const call = (sessionID: string, tool: string, input: unknown) => Effect.exit(before({ sessionID, agent: sessions[sessionID]?.agent, tool, input })).pipe(Effect.map((exit) => exit._tag))
      const create = "opencode_session_create", prompt = "opencode_session_prompt"
      expect(yield* call("child", create, { prompt: "start" })).toBe("Success")
      expect(yield* call("child", prompt, { sessionID: "peer", text: "hello" })).toBe("Success")
      for (const input of [{}, { agent: "build" }, { agent: "atlas" }]) expect(yield* call("peer", create, input)).toBe("Success")
      expect(yield* call("peer", prompt, {})).toBe("Failure")
      for (const id of ["missing", "cycle", "unknown", "gone"]) {
        expect(yield* call(id, create, {})).toBe("Failure")
        expect(yield* call("peer", prompt, { sessionID: id })).toBe("Failure")
      }
      for (const role of ["planning", "orchestrator", "ticket"] as const) {
        saveRole(state, "sticky", { role })
        expect(yield* call("sticky", create, {})).toBe("Failure")
        expect(yield* call("peer", prompt, { sessionID: "sticky" })).toBe("Failure")
      }
      for (const root of [{ agent: "build", metadata: { iolaus_dag_run: "run", iolaus_dag_node: "work" } },
        { agent: "general", metadata: { iolaus_dag_run: "stale" } }, { agent: "general", parentID: "sticky" },
        ...["quick", "oracle", "prometheus", "atlas", "sisyphus"].map((agent) => ({ agent }))]) {
        sessions.root = root
        for (const id of ["root", "child", "nested"]) {
          for (const tool of ["opencode_session_rename", "opencode_worktree_create", "opencode_worktree_remove"]) {
            expect(yield* call(id, tool, {})).toBe("Failure")
          }
          expect(yield* call(id, create, { agent: "build" })).toBe("Failure")
          expect(yield* call(id, prompt, { sessionID: "peer" })).toBe("Failure")
          for (const queue of [true, false]) expect(yield* call("peer", prompt, { sessionID: id, queue })).toBe("Failure")
        }
      }
      expect(yield* call("child", "subagent", { agent: "general" })).toBe("Success")
      expect(yield* call("child", "subagent", { agent: "atlas" })).toBe("Failure")
    })))
  } finally { state.close() }
})

test("session interrupt follows planning and Atlas role restrictions", () => {
  for (const policy of ["planner", "planning", "atlas-unbound", "atlas-orchestrator"] as const) {
    expect(denial(policy, SESSION_INTERRUPT_TOOL, { sessionID: "ses_child" }, "/p")).toBeDefined()
  }
  for (const policy of ["worker", "native"] as const) {
    expect(denial(policy, SESSION_INTERRUPT_TOOL, { sessionID: "ses_child" }, "/p")).toBeUndefined()
  }
})

test("commands parse from markers and slash text, and each role command has an owner", () => {
  expect(parseCommand("/start-work cache")).toEqual({ name: "start-work", args: "cache" })
  expect(parseCommand('"/goal make tests green"')).toEqual({ name: "goal", args: "make tests green" })
  expect(parseCommand("<iolaus-command:goal>\nship it")).toEqual({ name: "goal", args: "ship it" })
  expect(parseCommand("<iolaus-mode:hyperplan>\nplan x")).toEqual({ name: "hyperplan", args: "plan x" })
  expect(parseCommand("/goals now")).toBeUndefined()
  expect(parseCommand("please /goal x")).toBeUndefined()
  expect(parseCommand("<iolaus-command:nope>\nx")).toBeUndefined()
  // OMO-style aliases resolve to the canonical names, so one dispatch path serves both spellings.
  expect(parseCommand("/ulw fix the build")).toEqual({ name: "ultrawork", args: "fix the build" })
  expect(parseCommand("/ulw-plan design the migration")).toEqual({ name: "hyperplan", args: "design the migration" })
  expect(parseCommand("/ulw-execute cache")).toEqual({ name: "start-work", args: "cache" })
  expect(parseCommand("/ulwish")).toBeUndefined()
  expect(COMMAND_OWNERS).toEqual({ ultrawork: "sisyphus", "mass-ulw": "sisyphus", hyperplan: "prometheus", goal: "hephaestus", "start-work": "atlas" })
})

test("goal loop continues an idle active goal, stops on completion, stagnation and the continuation cap", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-goal-"))
  const dir = new SessionStateStore(join(directory, "iolaus.db"))
  const dispatched: string[] = []
  const runtime = createGoalRuntime({
    read: (s) => readGoal(dir, s), save: (g) => saveGoal(dir, g),
    isGoalSession: (s) => Effect.succeed(s !== "child"), dispatch: (s) => Effect.sync(() => { dispatched.push(s) }),
  })
  const turn = async (sessionID: string, toolCalls: number) => {
    for (let i = 0; i < toolCalls; i++) await Effect.runPromise(runtime.toolCalled(sessionID))
    await Effect.runPromise(runtime.idle(sessionID))
  }
  const owner = Session.ID.make("ses_owner")
  setGoal(dir, owner, "make tests green")
  await turn(owner, 2)
  expect(dispatched).toEqual([owner])
  expect(readGoal(dir, owner)?.continuations).toBe(1)
  expect(readGoal(dir, owner)?.stagnant).toBe(0)
  // A subagent still running in the session wakes it with a report; the loop decides on that turn instead.
  await Effect.runPromise(runtime.idle(owner, [{ kind: "subagent", sessionID: owner, childSessionID: Session.ID.make("ses_child"), agent: "explore", description: "scan" }]))
  expect(dispatched).toEqual([owner])
  expect(readGoal(dir, owner)?.continuations).toBe(1)
  saveGoal(dir, { ...readGoal(dir, owner)!, status: "complete" })
  await turn(owner, 1)
  expect(dispatched).toEqual([owner])

  setGoal(dir, "idle", "x")
  for (let i = 0; i < GOAL_STAGNATION_LIMIT + 1; i++) await turn("idle", 0)
  expect(readGoal(dir, "idle")?.status).toBe("paused")
  expect(readGoal(dir, "idle")?.reason).toBe("stagnated")
  expect(dispatched.filter((s) => s === "idle").length).toBe(GOAL_STAGNATION_LIMIT - 1)

  saveGoal(dir, { ...setGoal(dir, "cap", "x"), continuations: GOAL_MAX_CONTINUATIONS } as Goal)
  await turn("cap", 1)
  expect(readGoal(dir, "cap")?.reason).toBe("continuation limit")

  setGoal(dir, "child", "x")
  await turn("child", 1)
  expect(dispatched.includes("child")).toBe(false)

  expect(extendGoal(dir, "idle", "also docs").objective).toContain("Update from the user: also docs")
  expect(readGoal(dir, "idle")?.status).toBe("active")
  expect(extendGoal(dir, "s", "new task").objective).toBe("new task")
  dir.close()
})

test("/goal accepts the host's pause, resume and clear, and a resume starts a fresh budget", () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-goal-control-"))
  const dir = new SessionStateStore(join(directory, "iolaus.db"))
  setGoal(dir, "s", "ship it")
  saveGoal(dir, { ...readGoal(dir, "s")!, continuations: GOAL_MAX_CONTINUATIONS, stagnant: 2 })
  expect(updateGoal(dir, "s", "paused", "Paused by the user")?.status).toBe("paused")
  const resumed = resumeGoal(dir, "s")
  expect(resumed).toMatchObject({ status: "active", continuations: 0, stagnant: 0 })
  expect(readGoal(dir, "s")?.objective).toBe("ship it")
  expect(resumeGoal(dir, "s")).toBeNull()
  expect(clearGoal(dir, "s")?.objective).toBe("ship it")
  expect(readGoal(dir, "s")).toBeNull()
  expect(resumeGoal(dir, "s")).toBeNull()
  setGoal(dir, "done", "done")
  updateGoal(dir, "done", "complete")
  expect(resumeGoal(dir, "done")).toBeNull()
  expect(resumeGoal(dir, "none")).toBeNull()
  expect(clearGoal(dir, "none")).toBeNull()
  dir.close()
})

test("goal dispatch is lazy, charges only success, and preserves racing user controls", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-goal-dispatch-"))
  const state = new SessionStateStore(join(directory, "iolaus.db"))
  let dispatch = () => Effect.void as Effect.Effect<void, unknown>
  const runtime = createGoalRuntime({
    read: (s) => readGoal(state, s), save: (g) => saveGoal(state, g),
    isGoalSession: () => Effect.succeed(true), dispatch: () => dispatch(),
  })
  try {
    setGoal(state, "s", "ship")
    runtime.idle("s")
    await Effect.runPromise(runtime.idle("s"))
    expect(readGoal(state, "s")?.continuations).toBe(1)
    dispatch = () => Effect.fail(new Error("admission unavailable"))
    await Effect.runPromise(runtime.idle("s"))
    expect(readGoal(state, "s")).toMatchObject({ status: "paused", continuations: 1 })
    expect(readGoal(state, "s")?.reason).toMatch(/admission unavailable.*\/goal resume/)
    for (const [control, fails] of [["pause", false], ["clear", false], ["pause", true], ["clear", true]] as const) {
      setGoal(state, "s", "ship")
      const entered = Deferred.makeUnsafe<void>()
      const release = Deferred.makeUnsafe<void>()
      dispatch = () => Effect.gen(function* () {
        yield* Deferred.succeed(entered, undefined)
        yield* Deferred.await(release)
        if (fails) yield* Effect.fail(new Error("admission unavailable"))
      })
      const fiber = Effect.runFork(runtime.idle("s"))
      await Effect.runPromise(Deferred.await(entered))
      expect(readGoal(state, "s")?.continuations).toBe(0)
      if (control === "clear") clearGoal(state, "s")
      else updateGoal(state, "s", "paused", "Paused by the user")
      await Effect.runPromise(Deferred.succeed(release, undefined))
      await Effect.runPromise(Fiber.join(fiber))
      expect(readGoal(state, "s")?.status ?? null).toBe(control === "clear" ? null : "paused")
    }
    setGoal(state, "s", "ship")
    dispatch = () => Effect.never
    const fiber = Effect.runFork(runtime.idle("s"))
    await Effect.runPromise(Effect.yieldNow)
    await Effect.runPromise(Fiber.interrupt(fiber))
    expect(readGoal(state, "s")?.continuations).toBe(0)
    dispatch = () => Effect.void
    await Effect.runPromise(runtime.idle("s"))
    expect(readGoal(state, "s")?.continuations).toBe(1)
    expect(readGoal(state, "s")?.stagnant).toBe(1)
  } finally { state.close() }
})

test("goal accounting belongs only to the current eligible goal and successful round", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-goal-round-"))
  const state = new SessionStateStore(join(directory, "iolaus.db"))
  let eligibility = Effect.succeed(false) as Effect.Effect<boolean>
  const runtime = createGoalRuntime({
    read: (s) => readGoal(state, s), save: (g) => saveGoal(state, g),
    isGoalSession: () => eligibility, dispatch: () => Effect.void,
  })
  try {
    setGoal(state, "s", "ship")
    await Effect.runPromise(runtime.toolCalled("s"))
    eligibility = Effect.succeed(true)
    await Effect.runPromise(runtime.idle("s"))
    expect(readGoal(state, "s")?.stagnant).toBe(1)
    await Effect.runPromise(runtime.toolCalled("s"))
    setGoal(state, "s", "replacement")
    await Effect.runPromise(runtime.idle("s"))
    expect(readGoal(state, "s")?.stagnant).toBe(1)
    await Effect.runPromise(runtime.toolCalled("s"))
    updateGoal(state, "s", "paused")
    await Effect.runPromise(runtime.toolCalled("s"))
    resumeGoal(state, "s")
    await Effect.runPromise(runtime.idle("s"))
    expect(readGoal(state, "s")?.stagnant).toBe(1)
    await Effect.runPromise(runtime.toolCalled("s"))
    const entered = Deferred.makeUnsafe<void>()
    eligibility = Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never))
    const fiber = Effect.runFork(runtime.idle("s"))
    await Effect.runPromise(Deferred.await(entered))
    await Effect.runPromise(Fiber.interrupt(fiber))
    eligibility = Effect.succeed(true)
    await Effect.runPromise(runtime.idle("s"))
    expect(readGoal(state, "s")?.stagnant).toBe(2)
  } finally { state.close() }
})

test("the goal waits for its own Code Mode and video jobs, not descendant jobs or shells", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-goal-jobs-"))
  const state = new SessionStateStore(join(directory, "iolaus.db"))
  const owner = Session.ID.make("ses_owner")
  const child = Session.ID.make("ses_child")
  const jobs = [
    { kind: "codemode", sessionID: owner, jobID: "script" },
    { kind: "video", sessionID: owner, path: "video.mp4" },
  ] satisfies SessionIdleBackground[]
  const dispatched: string[] = []
  const runtime = createGoalRuntime({
    read: (sessionID) => readGoal(state, sessionID), save: (goal) => saveGoal(state, goal),
    isGoalSession: () => Effect.succeed(true), dispatch: (sessionID) => Effect.sync(() => { dispatched.push(sessionID) }),
  })
  try {
    for (const job of jobs) {
      dispatched.length = 0
      setGoal(state, owner, "ship")
      await Effect.runPromise(runtime.toolCalled(owner))
      await Effect.runPromise(runtime.idle(owner, [job]))
      expect(dispatched).toEqual([])
      expect(readGoal(state, owner)).toMatchObject({ continuations: 0, stagnant: 0 })
      await Effect.runPromise(runtime.idle(owner, [
        { ...job, sessionID: child }, { kind: "shell", sessionID: owner, shellID: "shell", command: "sleep 1" },
      ]))
      expect(dispatched).toEqual([owner])
      expect(readGoal(state, owner)).toMatchObject({ continuations: 1, stagnant: 0 })
    }
  } finally { state.close() }
})

test("command admission marks failed owner switches without changing the request or starting work", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-switch-failure-"))
  const state = new SessionStateStore(join(directory, "iolaus.db"))
  type Hook = (event: unknown) => Effect.Effect<unknown, unknown>
  const hooks = new Map<string, Hook>()
  const ctx = {
    session: {
      get: () => Effect.succeed({ agent: "build" }),
      switchAgent: () => Effect.fail(new Error("no registered owner")),
      hook: (name: string, hook: Hook) => Effect.sync(() => { hooks.set(name, hook) }),
    },
    tool: { hook: () => Effect.void },
  } as unknown as Context
  try {
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      yield* registerRoles(ctx, parseOptions({ agents: ["sisyphus", "atlas"] }), {
        state, trace: () => {}, directory: () => Effect.die("no plan lookup"), controller: {} as never, source: () => Effect.die("no work"),
      })
      for (const [text, owner] of [["/ulw update the fixture", "sisyphus"], ["/start-work cache", "atlas"], ["/hyperplan plan the fixture", "prometheus"]]) {
        const forwarded = { sessionID: "s", prompt: { text }, metadata: { sessionOrigin: { sessionID: "ses_source" } } }
        const original = structuredClone(forwarded)
        yield* hooks.get("prompt")!(forwarded)
        expect(forwarded).toEqual(original)
        const event = { sessionID: "s", prompt: { text }, metadata: { keep: true } as Record<string, unknown> }
        yield* hooks.get("prompt")!(event)
        expect(event.metadata).toEqual({ keep: true, iolaus_switch_failed: owner })
        expect(event.prompt.text).toBe(text)
        expect(readRole(state, "s")).toBeUndefined()
        expect(readGoal(state, "s")).toBeNull()
      }
    })))
  } finally { state.close() }
})

test("goal hooks remove cleared goals and discard failed or interrupted round accounting", async () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-goal-hooks-"))
  const state = new SessionStateStore(join(directory, "iolaus.db"))
  type Hook = (event: unknown) => Effect.Effect<unknown, unknown>
  const hooks = new Map<string, Hook>()
  const events = Effect.runSync(Queue.unbounded<{ type: string; data: { sessionID: string } }>())
  const ctx = {
    session: {
      get: () => Effect.succeed({ agent: "hephaestus" }),
      hook: (name: string, hook: Hook) => Effect.sync(() => { hooks.set(name, hook) }),
      synthetic: () => Effect.void,
    },
    tool: {
      hook: (name: string, hook: Hook) => Effect.sync(() => { hooks.set(name, hook) }),
      transform: () => Effect.void,
    },
    event: { subscribe: () => Stream.fromQueue(events) },
  } as unknown as Context
  try {
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      yield* registerRoles(ctx, parseOptions({ agents: ["hephaestus"] }), {
        state, trace: () => {}, directory: () => Effect.succeed(directory!), controller: {} as never, source: () => Effect.die("not used"),
      })
      for (const type of ["session.execution.failed", "session.execution.interrupted"]) {
        setGoal(state, "s", "ship")
        yield* hooks.get("execute.before")!({ id: "call", messageID: "assistant", sessionID: "s", agent: "hephaestus", tool: "read", codemode: false, input: {} })
        yield* Queue.offer(events, { type, data: { sessionID: "s" } })
        yield* Effect.yieldNow
        yield* hooks.get("experimental.idle")!({ sessionID: "s", background: [] })
        expect(readGoal(state, "s")?.stagnant).toBe(1)
      }
      for (const text of ["/goal clear", "/goal resume", "/goal", "<iolaus-command:goal>\nresume", "<iolaus-command:goal>\n"]) {
        setGoal(state, "s", "original")
        const prior = readGoal(state, "s")
        yield* hooks.get("prompt")!({ sessionID: "s", prompt: { text }, metadata: { sessionOrigin: { sessionID: "ses_source" } } })
        expect(readGoal(state, "s")).toEqual(prior)
        clearGoal(state, "s")
        yield* hooks.get("prompt")!({ sessionID: "s", prompt: { text } })
        expect(readGoal(state, "s")).toBeNull()
      }
      setGoal(state, "s", "ship")
      const update = "这段讨论先记下来，先 /wiki 保存一下，不要提交"
      yield* hooks.get("prompt")!({ sessionID: "s", prompt: { text: update } })
      expect(readGoal(state, "s")?.updates).toEqual([update])
      saveGoal(state, { ...readGoal(state, "s")!, continuations: 7 })
      yield* hooks.get("prompt")!({ sessionID: "s", prompt: { text: "/goal resume" } })
      expect(readGoal(state, "s")?.continuations).toBe(7)
      updateGoal(state, "s", "complete")
      yield* hooks.get("prompt")!({ sessionID: "s", prompt: { text: "/goal resume" } })
      expect(readGoal(state, "s")?.status).toBe("complete")
    })))
  } finally { state.close() }
})

test("roles and goals round-trip in one database without project JSON files", () => {
  directory = mkdtempSync(join(tmpdir(), "iolaus-state-"))
  const path = join(directory, "iolaus.db")
  const first = new SessionStateStore(path)
  saveRole(first, "ses_role", { role: "orchestrator", plan: "p", runID: "r" })
  setGoal(first, "ses_goal", "finish")
  first.close()
  const second = new SessionStateStore(path)
  expect(readRole(second, "ses_role")).toEqual({ role: "orchestrator", plan: "p", runID: "r" })
  expect(readGoal(second, "ses_goal")?.objective).toBe("finish")
  second.save("role", "invalid", { role: "unknown" })
  second.save("goal", "invalid", { status: "unknown", objective: "x" })
  expect(readRole(second, "invalid")).toBeUndefined()
  expect(readGoal(second, "invalid")).toBeNull()
  second.save("role", "empty", null)
  second.save("goal", "empty", null)
  expect(readRole(second, "empty")).toBeUndefined()
  expect(readGoal(second, "empty")).toBeNull()
  second.close()
})

test("only top-level Hephaestus sessions loop", () => {
  expect(isGoalSessionInfo({ agent: "hephaestus" })).toBe(true)
  expect(isGoalSessionInfo({ agent: "hephaestus", parentID: "ses_p" })).toBe(false)
  expect(isGoalSessionInfo({ agent: "hephaestus", metadata: { iolaus_dag_node: "work" } })).toBe(false)
  expect(isGoalSessionInfo({ agent: "sisyphus" })).toBe(false)
})

test("goal tools are hidden from every Iolaus lane but Hephaestus; Prometheus may edit plan and domain docs", async () => {
  const agents = new Map<string, ReturnType<AgentEditor["list"]>[number]>()
  const editor: AgentEditor = {
    list: () => [...agents.values()], get: (id) => agents.get(id), default: () => {}, remove: (id) => { agents.delete(id) },
    update: (id, update) => { const value = agents.get(id) ?? Agent.Info.default(Agent.ID.make(id)); update(value); agents.set(id, value) },
  }
  const ctx = { agent: { transform: (run: (editor: AgentEditor) => void) => Effect.sync(() => { run(editor); return { dispose: Effect.void } }) } }
  await Effect.runPromise(Effect.scoped(registerAgents(ctx, parseOptions({}), ALL_LANES)))
  const allow = (id: string, action: string, resource = "*") => evaluate(action, resource, agents.get(id)!.permissions)
  for (const tool of GOAL_TOOL_NAMES) {
    expect(allow("hephaestus", tool)).toBe("allow")
    for (const id of ["sisyphus", "atlas", "prometheus", "oracle", "quick"]) expect(allow(id, tool)).toBe("deny")
  }
  expect(allow("prometheus", "edit", "docs/adr/0001-x.md")).toBe("allow")
  expect(allow("prometheus", "edit", "CONTEXT.md")).toBe("allow")
  for (const path of ["GLOSSARY.md", "GLOSSARY-MAP.md", "domain/GLOSSARY.md", "src/domain/GLOSSARY-MAP.md"]) expect(allow("prometheus", "edit", path)).toBe("allow")
  for (const path of ["GLOSSARY.md.ts", "src/GLOSSARY-MAP.md.bak"]) expect(allow("prometheus", "edit", path)).toBe("deny")
  expect(allow("prometheus", "edit", "src/a.ts")).toBe("deny")
})

test("Hephaestus routes by model class without giving non-GPT models GPT rules", () => {
  expect(renderAgent("hephaestus", { model: "openai/gpt-5.5" })).toBe(buildDynamicHephaestusPrompt({ model: "openai/gpt-5.5", availableAgents: [], availableSkills: [], availableTools: [], availableCategories: [] }))
  // Claude's large models are long-worker carriers: they must not receive the
  // generic GPT body, which carries apply_patch and preamble rules Anthropic's
  // guidance says to drop.
  const opus = renderAgent("hephaestus", { model: "anthropic/claude-opus-5-5" })
  const fable = renderAgent("hephaestus", { model: "anthropic/claude-fable-5" })
  const gpt = renderAgent("hephaestus", { model: "openai/gpt-6-astra" })
  expect(opus).not.toBe(renderAgent("hephaestus", { model: "zai/glm-5.2" }))
  expect(opus).toContain("Claude Opus 5.5")
  expect(fable).toContain("Claude Fable")
  expect(opus).not.toBe(gpt)
  // A model that is neither Anthropic nor OpenAI borrows the Anthropic idiom: the
  // GLM and Kimi carriers read the Claude body, labeled with their own name.
  expect(renderAgent("hephaestus", { model: "zai/glm-5.2" })).toContain("on glm-5-2")
  expect(renderAgent("hephaestus", { model: "moonshot/kimi-k3" })).toContain("on kimi-k3")
  for (const [model, label] of [
    ["anthropic/claude-sonnet-5-2", "Claude Sonnet"],
    ["anthropic/claude-haiku-4-5", "Claude Haiku"],
    ["xai/grok-4-6", "grok-4-6"],
    ["custom/unknown-model", "unknown-model"],
    ["openai/unknown-model", "unknown-model"],
    ["bryan/gemini-4-neon", "You are Hephaestus"],
  ]) {
    const prompt = renderAgent("hephaestus", { model })
    expect(prompt).toContain(label)
    expect(prompt).not.toMatch(/GPT|apply_patch|Use `patch` for file edits|Claude Opus/)
    expect(prompt).toContain("Do not create a flow of your own")
  }
  expect(renderAgent("hephaestus", { model: "anthropic/claude-opus-5-5" })).not.toBe(renderAgent("sisyphus-junior", { model: "anthropic/claude-opus-5-5" }))
})
