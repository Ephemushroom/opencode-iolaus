import { describe, expect, test } from "bun:test"
import { graphLayout, inspectorLayout, nodeDuration } from "../gui/graph-layout"
import type { DagViewNode, DagViewRun, HomeRepoView } from "../gui/types"
import {
  breakableDisplayPath,
  changeLabel,
  describeNodeReview,
  driftDisplay,
  homeRepoCounts,
  homeRepoSections,
  nodeCardLocation,
  nodeModelChain,
  nodeReceiptItems,
  nodeResult,
  resolveInspectorKeyAction,
  runModelFamilies,
  runReviewSummary,
  runSharedWorktree,
  runSharedWorktreeSet,
  settledCount,
  statusTone,
  waves,
} from "../gui/view-model"

function makeNode(overrides: Partial<DagViewNode> & { id: string }): DagViewNode {
  return {
    status: "completed",
    kind: "agent",
    agent: "deep-low",
    model: "anthropic/claude-sonnet-4-5",
    attempt: 1,
    dependsOn: [],
    ...overrides,
  }
}

function makeRun(overrides: Partial<DagViewRun> & { nodes: DagViewNode[] }): DagViewRun {
  return {
    runID: "run-1",
    name: "Cross-repo tracing",
    generation: 1,
    status: "running",
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  }
}

describe("GUI view-model semantics", () => {
  test("progress counts completed/reused/skipped over all nodes including gate and judge", () => {
    const run = makeRun({
      nodes: [
        makeNode({ id: "explore", status: "completed" }),
        makeNode({ id: "plugin", status: "reused", dependsOn: ["explore"] }),
        makeNode({ id: "skip", status: "skipped", dependsOn: ["explore"] }),
        makeNode({ id: "review", kind: "judge", status: "running", dependsOn: ["plugin"], review: { round: 1 } }),
        makeNode({ id: "accept", kind: "gate", agent: "", model: "", status: "pending", dependsOn: ["review"] }),
      ],
    })
    expect(settledCount(run)).toBe(3)
    expect(run.nodes.length).toBe(5)
    expect(statusTone("waiting_approval")).toBe("warning")
    expect(statusTone("paused")).toBe("warning")
    expect(breakableDisplayPath("/private/var/folders/cy/long_dir/workspace")).toBe(
      "/\u200Bprivate/\u200Bvar/\u200Bfolders/\u200Bcy/\u200Blong_dir/\u200Bworkspace",
    )
  })

  test("review summary rejects parallel partial pass and omits review on Calls", () => {
    const partialParallel = makeRun({
      reviewRounds: 3,
      nodes: [
        makeNode({ id: "work", status: "completed" }),
        makeNode({ id: "rev-a", kind: "judge", status: "completed", dependsOn: ["work"], review: { verdict: "pass", round: 1 } }),
        makeNode({ id: "rev-b", kind: "judge", status: "completed", dependsOn: ["work"], review: { verdict: "fail", round: 1 } }),
      ],
    })
    const summary = runReviewSummary(partialParallel)
    expect(summary?.state).toBe("failed")
    expect(summary?.round).toBe(1)
    expect(summary?.totalRounds).toBe(3)

    // Grown round 2 supersedes round 1 because it sits deeper in the graph
    const multiRound = makeRun({
      reviewRounds: 3,
      nodes: [
        makeNode({ id: "work", status: "completed" }),
        makeNode({ id: "rev1", kind: "judge", status: "completed", dependsOn: ["work"], review: { verdict: "fail", round: 1 } }),
        makeNode({ id: "work2", status: "completed", dependsOn: ["rev1"] }),
        makeNode({ id: "rev2", kind: "judge", status: "completed", dependsOn: ["work2"], review: { verdict: "pass", round: 2 } }),
      ],
    })
    expect(runReviewSummary(multiRound)).toMatchObject({ state: "passed", round: 2, totalRounds: 3 })

    // Calls never receive review summaries
    const observed = makeRun({
      observed: true,
      nodes: [makeNode({ id: "1-check", status: "completed", review: { verdict: "pass", round: 1 } })],
    })
    expect(runReviewSummary(observed)).toBeUndefined()

    // No-verdict review is warning, not passed
    const noVerdict = describeNodeReview(makeNode({ id: "r", kind: "judge", status: "completed", review: { round: 2 } }))
    expect(noVerdict).toMatchObject({ state: "no_verdict", tone: "warning", round: 2 })
  })

  test("model family deduplication excludes gates and unknown models; fallback chain distinguishes failed/active/rescued", () => {
    const run = makeRun({
      nodes: [
        makeNode({ id: "a", model: "google/gemini-2.5-flash" }),
        makeNode({ id: "b", model: "google/gemini-2.5-pro" }),
        makeNode({ id: "c", model: "anthropic/claude-sonnet-4-5" }),
        makeNode({ id: "d", model: "custom/unknown-llm" }),
        makeNode({ id: "g", kind: "gate", agent: "", model: "" }),
      ],
    })
    expect(runModelFamilies(run)).toEqual(["google/gemini-2.5-flash", "anthropic/claude-sonnet-4-5"])

    const normal = makeNode({ id: "n1", attempt: 1, model: "openai/gpt-5.2" })
    expect(nodeModelChain(normal)).toEqual([])

    const fallbackNode = makeNode({
      id: "n2",
      attempt: 2,
      status: "completed",
      model: "anthropic/claude-opus-4-5",
      failedModels: ["openai/gpt-5.2"],
      fallbackModels: ["google/gemini-2.5-pro"],
      rescued: true,
    })
    expect(nodeModelChain(fallbackNode)).toEqual([
      { model: "openai/gpt-5.2", state: "failed" },
      { model: "anthropic/claude-opus-4-5", state: "completed", rescued: true },
      { model: "google/gemini-2.5-pro", state: "pending" },
    ])
  })

  test("shared worktree hoists only when 2+ agent nodes share repo and branch; mixed repos stay on cards", () => {
    const sharedRun = makeRun({
      nodes: [
        makeNode({ id: "n1", reference: "hermes", worktree: true, branch: "feat/trace" }),
        makeNode({ id: "n2", reference: "hermes", worktree: true, branch: "feat/trace" }),
        makeNode({ id: "g", kind: "gate", agent: "", model: "" }),
      ],
    })
    expect(runSharedWorktree(sharedRun)).toEqual({ reference: "@hermes", branch: "feat/trace" })

    const mixedRun = makeRun({
      nodes: [
        makeNode({ id: "n1", reference: "opencode-hermes", worktree: true, branch: "feat/trace", worktreeSet: "trace-id" }),
        makeNode({ id: "n2", reference: "hermes", worktree: true, branch: "feat/trace", worktreeSet: "trace-id" }),
      ],
    })
    expect(runSharedWorktree(mixedRun)).toBeUndefined()
    expect(runSharedWorktreeSet(mixedRun)).toEqual({ set: "trace-id", count: 2, branch: "feat/trace" })
    expect(nodeCardLocation(mixedRun.nodes[0], "/home", { omitSharedWorktree: false })).toEqual({
      reference: "@opencode-hermes",
      worktree: "feat/trace",
    })
  })

  test("receipts and result parsing separate verified, unverified, markdown, and structured json", () => {
    const items = nodeReceiptItems(
      makeNode({
        id: "impl",
        receipt: {
          status: "unverified",
          checksPassed: ["typecheck"],
          unverifiedClaims: ["test"],
          unresolvedVerifyDetails: [{ checker: "tsc", kind: "issues", count: 2 }],
          nudges: 1,
        },
      }),
    )
    expect(items.map((i) => i.kind)).toEqual(["passed", "missing_claims", "checker_issues"])

    expect(nodeResult(JSON.stringify({ text: "# Done\nAll passed" }))).toEqual({
      text: "# Done\nAll passed",
      markdown: true,
    })
    expect(nodeResult(JSON.stringify({ count: 3 }))).toEqual({
      text: '{\n  "count": 3\n}',
      markdown: false,
    })
    expect(nodeResult('{"truncated":')).toEqual({
      text: '{"truncated":',
      markdown: false,
    })
  })

  test("Worktrees projection never shows unknown as zero and preserves warnings/bounds/HEAD-included", () => {
    const view: HomeRepoView = {
      homeRoot: "/Users/test/home",
      isHomeRepo: true,
      syncStatus: "ok",
      observedAt: 1000,
      repositories: [
        {
          alias: "hermes",
          commonDir: "/repos/hermes/.git",
          mainRoot: "/repos/hermes",
          containerDir: "/repos/hermes-wt",
          prodBranch: "main",
          mainBranch: "dev",
          mainOffProd: true,
          worktrees: [
            {
              path: "/repos/hermes",
              role: "main",
              branch: "dev",
              bindings: [],
              claims: [],
            },
            {
              path: "/repos/hermes-wt/trace",
              role: "linked",
              branch: "feat/trace",
              dirtyCount: 3,
              ahead: 2,
              mergedInProd: false,
              worktreeSet: "trace-id",
              bindings: [],
              claims: [{ plan: "trace-plan", status: "active", homeRoot: "/Users/test/home" }],
            },
            {
              path: "/repos/hermes-wt/merged",
              role: "linked",
              branch: "feat/old",
              dirtyCount: 0,
              mergedInProd: true,
              bindings: [],
              claims: [],
            },
          ],
          staleBindings: [],
        },
      ],
    }

    // Unknown ahead/behind on root (no mergedInProd and no ahead/behind) MUST be "?" not "0"
    expect(driftDisplay(view.repositories[0].worktrees[0], "ahead")).toBe("?")
    expect(driftDisplay(view.repositories[0].worktrees[0], "behind")).toBe("?")
    // Known comparison with mergedInProd=true and omitted ahead/behind is "0"
    expect(driftDisplay(view.repositories[0].worktrees[2], "ahead")).toBe("0")
    expect(driftDisplay(view.repositories[0].worktrees[2], "behind")).toBe("0")

    expect(homeRepoCounts(view)).toEqual({ all: 3, warnings: 2, bound: 1 })
    expect(homeRepoSections(view, "warnings")[0].rows.length).toBe(2)
    expect(homeRepoSections(view, "bound")[0].rows.length).toBe(1)
    expect(changeLabel("??")).toBe("Untracked")
    expect(changeLabel(" M")).toBe("Modified")
    expect(changeLabel("AM")).toBe("Staged added + modified")
  })

  test("DAG waves and GPU canvas connectors build fan-out and fan-in wires cleanly", () => {
    const run = makeRun({
      nodes: [
        makeNode({ id: "explore" }),
        makeNode({ id: "plugin", dependsOn: ["explore"] }),
        makeNode({ id: "gateway", dependsOn: ["explore"] }),
        makeNode({ id: "review", kind: "judge", dependsOn: ["plugin", "gateway"] }),
        makeNode({ id: "accept", kind: "gate", status: "waiting_approval", dependsOn: ["review"] }),
      ],
    })
    const layers = waves(run)
    expect(layers.map((w) => w.map((n) => n.id))).toEqual([
      ["explore"],
      ["plugin", "gateway"],
      ["review"],
      ["accept"],
    ])
    const layout = graphLayout(run, 530, 0, "plugin")
    expect(layout.wires).toHaveLength(5)
    expect(layout.wires.filter(w => w.active)).toHaveLength(2)
    expect(layout.wires.filter(w => w.d.includes(" Q"))).toHaveLength(4)
    expect(layout.wires.find(w => w.to === "accept")?.waiting).toBe(true)
    expect(layout.spacing).toBeGreaterThanOrEqual(48)
  })

  test("five parallel tasks wrap without false dependencies, and three parents never become a list", () => {
    const nodes = Array.from({length: 5}, (_, i) => makeNode({ id: String(i) }))
    const parallel = graphLayout(makeRun({ nodes }), 764, 0)
    expect(parallel.rows.map(row => row.nodes.length)).toEqual([3, 2])
    expect(parallel.card).toBeGreaterThanOrEqual(200)
    expect(parallel.wires).toEqual([])
    const run = makeRun({nodes: [...nodes.slice(0,3), makeNode({ id: "audit", dependsOn: ["0", "1", "2"] })]})
    for (const width of [290, 380, 560, 800, 1600]) {
      const layout = graphLayout(run, width, 0)
      expect(layout.rows.map(row => row.nodes.length)).toEqual([3, 1])
      expect(layout.wires.map(w => w.from)).toEqual(["0", "1", "2"])
      expect(layout.width).toBeGreaterThanOrEqual(Math.max(width, layout.card * 3 + layout.gap * 2))
    }
    expect(graphLayout(run, 580, 1.3).card).toBeGreaterThan(graphLayout(run, 580, .8).card)
    expect(inspectorLayout(1920, .4).size).toBe(755)
    expect(inspectorLayout(980, .9).size).toBe(528)
  })

  test("a skip edge uses a gutter, and elapsed times are never invented", () => {
    const run = makeRun({ nodes: [makeNode({ id: "a" }), makeNode({ id: "b", dependsOn: ["a"] }), makeNode({ id: "c", dependsOn: ["a", "b"] })] })
    const layout = graphLayout(run, 500, 0)
    expect(layout.wires.map(w => `${w.from}:${w.to}`)).toEqual(["a:b", "a:c", "b:c"])
    expect(layout.wires[1].d).toContain(" Q")
    expect(nodeDuration(run.nodes[0], 20000)).toBeUndefined()
    const node = makeNode({ id: "a", status: "completed", timeline: [{ type: "node.started", createdAt: 1000 }, { type: "node.completed", createdAt: 19000 }] })
    expect(nodeDuration(node, 30000)).toBe("18s")
    expect(nodeDuration({ ...node, kind: "gate" }, 30000)).toBeUndefined()
    expect(nodeDuration({ ...node, timeline: node.timeline?.slice(1) }, 30000)).toBeUndefined()
  })

  test("Inspector keyboard state machine respects focus, session availability, native gate blocking, and confirmation", () => {
    expect(
      resolveInspectorKeyAction("j", {
        narrow: false,
        mapOnly: false,
        confirming: false,
        canApproveReject: false,
        hasSession: false,
        activeTab: "result",
      }),
    ).toEqual({ type: "step", delta: 1 })

    // Enter/O refused when no session exists
    expect(
      resolveInspectorKeyAction("o", {
        narrow: false,
        mapOnly: false,
        confirming: false,
        canApproveReject: false,
        hasSession: false,
        activeTab: "result",
      }),
    ).toEqual({ type: "none" })

    // A/R refused when canApproveReject is false (e.g. nativeGatePending or non-gate)
    expect(
      resolveInspectorKeyAction("a", {
        narrow: false,
        mapOnly: false,
        confirming: false,
        canApproveReject: false,
        hasSession: false,
        activeTab: "result",
      }),
    ).toEqual({ type: "none" })

    // A/R allowed when canApproveReject is true
    expect(
      resolveInspectorKeyAction("a", {
        narrow: false,
        mapOnly: false,
        confirming: false,
        canApproveReject: true,
        hasSession: false,
        activeTab: "result",
      }),
    ).toEqual({ type: "approve" })

    // During confirmation, only Escape acts (cancels confirmation)
    expect(
      resolveInspectorKeyAction("j", {
        narrow: false,
        mapOnly: false,
        confirming: true,
        canApproveReject: true,
        hasSession: true,
        activeTab: "result",
      }),
    ).toEqual({ type: "none" })
    expect(
      resolveInspectorKeyAction("Escape", {
        narrow: false,
        mapOnly: false,
        confirming: true,
        canApproveReject: true,
        hasSession: true,
        activeTab: "result",
      }),
    ).toEqual({ type: "back" })
  })
})
