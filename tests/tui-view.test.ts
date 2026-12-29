import { expect, test } from "bun:test"
import { RGBA } from "@opentui/core"
import { createTerminalCapabilities } from "@opentui/core/testing"
import { homedir } from "node:os"
import { join } from "node:path"
import { inlineMarkdownPlainText, inlinePartsText, parseInlineMarkdown } from "../src/tui/inline-markdown.ts"
import { nodeWorktreeBaseLabel, nodeWorktreeHydrationSummary } from "../src/tui/view"
import { rasterizeCapsule } from "../src/tui/capsule-raster"
import { measureCapsuleInk } from "./fixtures/capsule-measure"
import {
  activityLine,
  borderTitle,
  calibrateColor,
  calibratedTheme,
  cardBorderColor,
  capsuleColors,
  reviewSuccessColors,
  connector,
  contrastRatio,
  defaultDetailTab,
  detailChipColors,
  detailMetaBackdrop,
  depths,
  describeNodeReview,
  dialogLayers,
  dialogNodes,
  displayNodeName,
  nodeDisplayParts,
  nodeRelationsParts,
  runDisplayTitleParts,
  runActivityParts,
  runDoingSummaryParts,
  formatDisplayPath,
  elapsed,
  filterRuns,
  hasActionableRun,
  isFormFieldVisible,
  kindMark,
  labelColor,
  launcherTarget,
  liveGlyph,
  mergeNodeHostPrompts,
  mergeRunPages,
  nextRunListFilter,
  nodeActionHint,
  nodeCardModelLine,
  nodeCardLocation, nodeVcsLabel,
  nodeDetailLocation,
  nodeDetailStatusLabel,
  nodeDetailMetadata,
  nodeLocationLabel,
  nodeRelations,
  nodeLabelColor,
  nodeLiveGlyph,
  nodeModelChain,
  nodeReceiptDisplay,
  nodeReceiptSummary,
  nodeResult,
  nodeSessionReuseLabel,
  nodeStatusColor,
  nodeStatusFallbacks,
  nodeStatusLabel,
  orderNodes,
  orderRunsForList,
  parseQuestionOptions,
  partitionRuns,
  progressBar,
  questionPhaseLabel,
  relativeLuminance,
  resolveDetailTab,
  resultLabel,
  rowStart,
  runActivity,
  runClock,
  runComposerClock,
  runComposerLayout,
  runComposerWorktree,
  runDialogAlertColor,
  runDialogClock,
  runDialogHeaderLayout,
  runDialogReviewSummary,
  runHeaderTitle,
  runObservedSuffix,
  runLabel,
  runDoingSummary,
  runHeadline,
  runLabelColor,
  runListHeading,
  observedRunTitle,
  runDisplayTitle,
  runListAgents,
  runListCounts,
  runListGroups,
  runListClock,
  runProgressDisplay,
  runListSelection,
  runModelPairs,
  runModelSummary,
  runReviewSummary,
  runSharedWorktree,
  runSharedWorktreeSet,
  runWorktreeGroup,
  nodeWorktreeGroup,
  runStatusColor,
  runStatusGlyph,
  settledCount,
  shortModelId,
  showRunDoingSummary,
  sidebarFooterLabel,
  sidebarActiveClock,
  sidebarActiveIndicator,
  sidebarCardBorderColor,
  sidebarCollapsedSummary,
  sidebarRecentLayout,
  sidebarRecentModelFamilies,
  sidebarRunStatus,
  sidebarSurfaceTheme,
  sidebarVisibleNodes,
  statusColor,
  statusGlyph,
  statusLabel,
  summarize,
  supportsRoundedCapsules,
  topologyNodes,
  validateFormFieldValue,
  waves,
  type DagTheme,
  type DagViewRun,
} from "../src/tui/view"

const theme = { text: {
  base: RGBA.fromHex("#202020"), muted: RGBA.fromHex("#666666"),
  action: { primary: { base: RGBA.fromHex("#0055aa") } },
  feedback: { success: { base: RGBA.fromHex("#008800") }, warning: { base: RGBA.fromHex("#886600") }, error: { base: RGBA.fromHex("#cc0000") } },
} }
const node = (id: string, status: string, dependsOn: string[] = [], extra: Partial<DagViewRun["nodes"][number]> = {}) =>
  ({ id, status, kind: "agent", agent: "sisyphus", model: "openai/gpt-5.5", attempt: 1, dependsOn, ...extra })

test("worktree Base and Hydrate metadata remain absent for unrelated and no-op nodes", () => {
  const plain = node("work", "completed")
  const oid = "a1b2c3d" + "0".repeat(33)
  expect(nodeWorktreeBaseLabel(plain)).toBeUndefined()
  expect(nodeWorktreeBaseLabel({ ...plain, createdFromRef: "main" })).toBeUndefined()
  expect(nodeWorktreeBaseLabel({ ...plain, worktree: true, createdFromRef: "origin/main", createdFromOid: oid })).toBe("origin/main @ a1b2c3d")
  for (const ref of [undefined, oid, "a1b2c3d"]) expect(nodeWorktreeBaseLabel({ ...plain, worktree: true, createdFromRef: ref, createdFromOid: oid })).toBe("a1b2c3d")
  expect(nodeWorktreeBaseLabel({ ...plain, worktree: true, createdFromRef: "main" })).toBe("main")
  const summary = (extra: NonNullable<typeof plain.worktreeHydration>) => nodeWorktreeHydrationSummary({ ...plain, worktreeHydration: extra })
  expect(nodeWorktreeHydrationSummary(plain)).toBeUndefined()
  expect(summary({ provider: "worktrunk", status: "ok", files: 0 })).toBeUndefined()
  expect(summary({ provider: "worktrunk", status: "ok", files: 42, reflinked: 42 })).toEqual({ text: "worktrunk · 42 files (42 reflinked)", tone: "success" })
  expect(summary({ provider: "worktrunk", status: "ok", files: 42 })).toEqual({ text: "worktrunk · 42 files", tone: "success" })
  expect(summary({ provider: "worktrunk", status: "ok", hooks: "ok" })).toEqual({ text: "worktrunk · hooks ok", tone: "success" })
  for (const status of ["partial", "failed"] as const) expect(summary({ provider: "worktrunk", status, error: "approval needed" })).toEqual({ text: `worktrunk · ${status} (approval needed)`, tone: "warning" })
})

test("sidebar summaries prioritize intervention and retain the full history count", () => {
  const live: DagViewRun = { runID: "live", name: "Live", generation: 1, createdAt: 1000, updatedAt: 11000, status: "running", nodes: [node("work", "running")] }
  const waiting = { ...live, runID: "waiting", status: "paused", nodes: [node("approve", "waiting_approval", [], { kind: "gate" })] }
  expect(sidebarCollapsedSummary([], 0)).toBe("idle")
  expect(sidebarCollapsedSummary([], 4)).toBe("4")
  expect(sidebarCollapsedSummary([live], 5)).toBe("1 running · 5")
  expect(sidebarCollapsedSummary([waiting, live], 6)).toBe("1 waiting · 6")
  expect(sidebarActiveIndicator([])).toBeUndefined()
  expect(sidebarActiveIndicator([live, waiting])).toEqual({ text: "2", icon: "⏸", tone: "info" })
  const question = { ...live, nodes: [node("ask", "waiting_input")] }
  expect(sidebarActiveIndicator([waiting, question])).toEqual({ text: "2", icon: "?", tone: "info" })
  expect(sidebarActiveClock(live, 135000)).toBe("2m 14s")
  expect(sidebarActiveClock(waiting, 79000)).toBe("1m 8s")
  expect(sidebarActiveClock({ ...live, status: "completed", updatedAt: 246000 }, 999999)).toBe("4m 5s")
})

test("sidebar borders remain neutral except for explicit intervention and failures", () => {
  const live: DagViewRun = { runID: "live", name: "Live", generation: 1, createdAt: 1, updatedAt: 1, status: "running", nodes: [] }
  const palette = { ...theme, background: { base: RGBA.fromHex("#ffffff") }, border: { base: RGBA.fromHex("#aaaaaa") } }
  expect(sidebarCardBorderColor(live, palette, "light")).toBe(palette.border.base)
  for (const status of ["waiting_input", "waiting_approval", "failed", "rejected"]) {
    const next = { ...live, status: status === "failed" || status === "rejected" ? status : "paused", nodes: [node("work", status)] }
    expect(sidebarCardBorderColor(next, palette, "light").toInts()).toEqual(statusColor(status, palette, "light").toInts())
  }
  const prompted = { ...live, nodes: [node("work", "running", [], { hostPrompts: [{ kind: "form", id: "form", sessionID: "session", directory: "/qa", title: "Choose" }] })] }
  expect(sidebarRunStatus(prompted)).toBe("host_prompt")
  expect(sidebarCardBorderColor(prompted, palette, "light").toInts()).toEqual(calibratedTheme(palette, "light").text.feedback.warning.base.toInts())
  expect(sidebarActiveIndicator([prompted])?.icon).toBe("⏸")
})

test("sidebar node cap preserves priority and model families are bounded and deduplicated", () => {
  const many: DagViewRun = { runID: "many", name: "Many", status: "running", generation: 1, createdAt: 1, updatedAt: 1, nodes: [
    ...Array.from({ length: 5 }, (_, index) => node(`work-${index}`, "completed")),
    node("gate", "waiting_approval", [], { kind: "gate" }),
    node("claude", "running", [], { model: "anthropic/claude-fable" }),
    node("gemini", "pending", [], { model: "google/gemini-3" }),
    node("unknown", "pending", [], { model: "unknown/model" }),
  ] }
  expect(sidebarVisibleNodes(many).nodes.map((entry) => entry.id)).toEqual(["gate", "claude", "work-0", "work-1"])
  expect(sidebarVisibleNodes(many).hidden).toBe(5)
  expect(sidebarVisibleNodes({ ...many, nodes: [] })).toEqual({ nodes: [], hidden: 0 })
  expect(sidebarRecentModelFamilies(many)).toEqual(["openai/gpt-5.5", "anthropic/claude-fable", "google/gemini-3"])
  expect(sidebarVisibleNodes({ ...many, observed: true }).nodes[0].id).toBe("work-0")
})

test("passed review ink stays green and readable on normal and raised capsule surfaces", () => {
  for (const mode of ["light", "dark"] as const) {
    for (const hex of mode === "light" ? ["#ffffff", "#eeeeee", "#dddddd"] : ["#121212", "#282828", "#444444"]) {
      const base = RGBA.fromHex(hex)
      const { bg, fg } = reviewSuccessColors({ ...theme, background: { base } }, mode)
      const [r, g, b] = fg.toInts()
      expect(g).toBeGreaterThanOrEqual(90)
      expect(g - Math.max(r, b)).toBeGreaterThanOrEqual(30)
      expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(bg, base)).toBeGreaterThanOrEqual(1.08)
    }
  }
})

test("sidebar width budgets include title indent, pixel/plain pill gaps and text separation", () => {
  for (const width of [0, 16, 30, 34, 38, 44]) for (const kind of [6, 8, 9]) for (const progress of [4, 5, 7, 11]) for (const review of [0, 4, 9, 18]) for (const pixel of [true, false]) {
    const layout = sidebarRecentLayout(width - 2, kind, progress, 9, review, pixel)
    expect(layout.icons).toBeGreaterThanOrEqual(0)
    expect(layout.icons).toBeLessThanOrEqual(3)
    expect(layout.reviewWidth).toBeGreaterThanOrEqual(0)
    if (layout.icons || layout.reviewWidth) expect(2 + kind + (pixel ? 0 : 1) + progress + Math.min(review, layout.reviewWidth) + layout.icons * 2 + (layout.icons ? 1 : 0)).toBeLessThanOrEqual(width)
  }
  expect(sidebarRecentLayout(32, 6, 4, 2, 18, true)).toEqual({ icons: 1, reviewWidth: 22 })
  expect(sidebarRecentLayout(32, 9, 5, 2, 16)).toEqual({ icons: 0, reviewWidth: 17 })
  expect(sidebarRecentLayout(32, 9, 5, 2, 9)).toEqual({ icons: 2, reviewWidth: 17 })
  for (const mode of ["light", "dark"] as const) {
    const surface = sidebarSurfaceTheme(theme, mode, RGBA.fromHex(mode === "light" ? "#dddddd" : "#444444"))
    for (const foreground of [surface.text.base, surface.text.muted, surface.text.faint!]) expect(contrastRatio(foreground, surface.background!.base)).toBeGreaterThanOrEqual(4.5)
  }
})
const run: DagViewRun = { runID: "r1", name: "plan-review: task", generation: 2, status: "paused", createdAt: 0, updatedAt: 0, nodes: [
  node("plan", "completed"), node("review", "completed", ["plan"], { kind: "judge" }), node("revise", "skipped", ["review"]),
  node("approve", "waiting_approval", ["review", "rereview"], { kind: "gate", prompt: "Approve?" }), node("execute", "pending", ["approve"]),
] }

test("inline titles parse formatting, nesting, escapes, code runs and links without block syntax", () => {
  expect(parseInlineMarkdown("plain **bold** *italic* ***both*** ~~old~~")).toEqual([
    { text: "plain " }, { text: "bold", bold: true }, { text: " " }, { text: "italic", italic: true },
    { text: " " }, { text: "both", bold: true, italic: true }, { text: " " }, { text: "old", strike: true },
  ])
  expect(parseInlineMarkdown("__bold__ _italic_ ___both___")).toEqual(parseInlineMarkdown("**bold** *italic* ***both***"))
  expect(parseInlineMarkdown("**bold *italic* `code`**")).toEqual([
    { text: "bold ", bold: true }, { text: "italic", bold: true, italic: true }, { text: " ", bold: true }, { text: "code", bold: true, code: true },
  ])
  expect(parseInlineMarkdown("*a **b***")).toEqual([{ text: "a ", italic: true }, { text: "b", italic: true, bold: true }])
  expect(parseInlineMarkdown("~~**gone**~~")).toEqual([{ text: "gone", strike: true, bold: true }])
  expect(parseInlineMarkdown("`` `x` **literal** ``")).toEqual([{ text: "`x` **literal**", code: true }])
  expect(parseInlineMarkdown("`   `")).toEqual([{ text: "   ", code: true }])
  expect(parseInlineMarkdown("` a  `")).toEqual([{ text: "a ", code: true }])
  expect(inlineMarkdownPlainText("`a``b` ``c`d``")).toBe("a``b c`d")
  expect(inlineMarkdownPlainText("before\r\nafter\nend")).toBe("before after end")
  for (const punctuation of "\\`*_~[]()#-+.!{}<>:;=/?@|^&%$\"'") expect(inlineMarkdownPlainText(`\\${punctuation}`)).toBe(punctuation)
  expect(parseInlineMarkdown('[**label** `code`](https://example.test/a(b) "title")')).toEqual([
    { text: "label", bold: true, link: "https://example.test/a(b)" }, { text: " ", link: "https://example.test/a(b)" }, { text: "code", code: true, link: "https://example.test/a(b)" },
  ])
  expect(inlineMarkdownPlainText('[a [b]](<https://example.test/a(b)> "title")')).toBe("a [b]")
  expect(parseInlineMarkdown("[outer [inner](url)](target)")).toEqual([{ text: "outer [inner](url)", link: "target" }])
  for (const text of ["# Heading", "1. item", "- item", "> quote", "---", "2 * 3 * 4", "**unclosed", "`unclosed", "``unclosed`", "[label]", "[label]()", "[label](url", "[label](url no-title)", "~~ spaced ~~"]) {
    expect(parseInlineMarkdown(text)).toEqual([{ text }])
  }
})

test("inline underscores preserve ASCII and Unicode identifiers at every delimiter width", () => {
  for (const text of ["model_api_selection", "zoombo_home", "api_v1_test", "a__b__c", "a___b___c", "中文_测试_标题", "é_foo_bar", "𝔘_foo_bar", "_foo_bar", "a_b_", "__foo__bar", "___foo___bar"]) {
    expect(inlineMarkdownPlainText(text)).toBe(text)
  }
  expect(inlineMarkdownPlainText("(_name_) [_value_] ___ok___")).toBe("(name) [value] ok")
  expect(inlineMarkdownPlainText("a **b** c")).toBe("a b c")
})

test("title parts retain literal IDs and structural prefixes without changing legacy helper shapes", () => {
  const titled = node("step_*_1", "waiting_approval", [], { title: "**Approve** `model_api_selection`" })
  const current = { ...run, name: "**Release** `v1`", nodes: [titled] }
  const parts = nodeDisplayParts(titled)
  expect(parts.primary).toEqual([{ text: "step_*_1" }])
  expect(inlinePartsText(parts.heading, true)).toBe("step_*_1 · Approve model_api_selection")
  expect(inlinePartsText(parts.heading)).toBe(displayNodeName(titled).heading)
  expect(inlinePartsText(runDisplayTitleParts(current), true)).toBe("Release v1")
  expect(inlinePartsText(runActivityParts(current), true)).toBe("awaiting approval: Approve model_api_selection")
  expect(inlinePartsText(runDoingSummaryParts(current), true)).toBe("Awaiting approval: step_*_1 · Approve model_api_selection")
  for (const status of ["paused", "running", "failed", "completed", "cancelled"]) {
    const value = { ...current, status }
    expect(inlinePartsText(runDoingSummaryParts(value))).toBe(runDoingSummary(value))
    expect(inlinePartsText(runActivityParts(value))).toBe(runActivity(value))
  }
  const parent = node("1-parent", "completed", [], { title: "**Parent**" })
  const child = node("2-child", "running", [parent.id], { title: "`Child`" })
  const calls = { ...current, observed: true, nodes: [parent, child] }
  expect(inlinePartsText(nodeDisplayParts(parent, true).heading, true)).toBe("#1 Parent")
  expect(inlinePartsText(nodeRelationsParts(child, calls, { narrow: true })!, true)).toBe("Parent: #1 Parent")
  expect(inlinePartsText(nodeRelationsParts(child, calls, { narrow: true })!)).toBe(nodeRelations(child, calls, { narrow: true })!)
  expect(inlinePartsText(runDisplayTitleParts(calls), true)).toBe("Parent (+1)")
  expect(inlinePartsText(runActivityParts({ ...current, nodes: [{ ...titled, title: undefined }] }), true)).toBe("awaiting approval: step_*_1")
})

test("Calls deduplicate only IDs derived from their title, including truncated and non-ASCII slugs", () => {
  for (const [id, title] of [["1-explore-foo", "Explore foo"], ["2-subagent", "检查目录"], ["3-abcdefghijklmnopqrstuvwxyz012345", "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"]]) {
    expect(displayNodeName({ id, title }, true)).toEqual({ primary: `#${id[0]} ${title}`, heading: `#${id[0]} ${title}` })
    expect(displayNodeName({ id, title }).heading).toBe(`${id} · ${title}`)
  }
  expect(displayNodeName({ id: "plan", title: "Write the plan" }, true)).toEqual({ primary: "plan", secondary: "Write the plan", heading: "plan · Write the plan" })
  expect(displayNodeName({ id: "2-custom", title: "Grandchild" }, true).primary).toBe("2-custom")
  expect(displayNodeName({ id: "plain", title: "plain" }).heading).toBe("plain")
  expect(displayNodeName(node("child", "pending", ["parent"])).secondary).toBe("← parent")
  expect(displayNodeName({ id: "root" }).secondary).toBe("Start node")
  expect(runDoingSummary({ ...run, observed: true, status: "running", nodes: [node("1-explore-foo", "running", [], { title: "Explore foo" })] })).toBe("Running: #1 Explore foo")
})

test("node names omit blank titles and case-insensitive copies of their IDs", () => {
  expect(displayNodeName({ id: "review", title: "Review", dependsOn: ["frontend-impl"] })).toEqual({
    primary: "review", secondary: "← frontend-impl", heading: "review",
  })
  for (const title of ["plain", "PLAIN", "  Plain  "]) {
    expect(displayNodeName({ id: "plain", title })).toEqual({ primary: "plain", secondary: "Start node", heading: "plain" })
  }
  expect(displayNodeName({ id: "x", title: "  " })).toEqual({ primary: "x", secondary: "Start node", heading: "x" })
  expect(displayNodeName({ id: "x", title: "  ", dependsOn: ["a", "b"] })).toEqual({ primary: "x", secondary: "← a, b", heading: "x" })
  expect(displayNodeName({ id: "work", title: "  Build X  " })).toEqual({ primary: "work", secondary: "Build X", heading: "work · Build X" })
  expect(displayNodeName({ id: "1-explore-foo", title: "  Explore foo  " }, true)).toEqual({ primary: "#1 Explore foo", heading: "#1 Explore foo" })
})

test("list titles prefer meaningful Calls tasks and retain stable legacy labels", () => {
  const calls = { ...run, observed: true, observedBatch: { kind: "request", id: "message-12345678" } as const,
    nodes: [node("1-explore-foo", "running", [], { title: " Explore   foo " })] }
  expect(observedRunTitle(calls)).toBe("Explore foo")
  expect(runDisplayTitle(calls)).toBe("Explore foo")
  expect(runDisplayTitle(run)).toBe(run.name)
  expect(runLabel(calls)).toBe("Calls · request 12345678")
  expect(observedRunTitle({ ...calls, nodes: [...calls.nodes, node("next", "pending")] })).toBe("Explore foo (+1)")
  expect(observedRunTitle({ ...calls, nodes: [node("unknown", "running", [], { title: "  " })] })).toBe("request 12345678")
  expect(observedRunTitle({ ...calls, observedBatch: undefined, nodes: [] })).toBe("historical aggregate")
  expect(observedRunTitle({ ...calls, nodes: [node("1", "running", [], { title: "#1 数据库迁移" })] })).toBe("数据库迁移")
})

test("S1 agents deduplicate by trimmed name and model family, not model variant", () => {
  const nodes = [
    node("a", "running", [], { agent: " quick ", model: "openai/gpt-6#high" }),
    node("b", "running", [], { agent: "quick", model: "proxy-codex/gpt-5#low" }),
    node("c", "running", [], { agent: "quick", model: "anthropic/claude-fable" }),
    node("d", "running", [], { agent: "momus", model: "openai/gpt-6" }),
    node("g", "waiting_approval", [], { kind: "gate" }),
    node("u", "pending", [], { agent: "", model: "local/custom" }),
    node("u2", "pending", [], { agent: "", model: "local/other" }),
  ]
  expect(runListAgents({ ...run, nodes })).toEqual([
    { agent: "quick", model: "openai/gpt-6#high" }, { agent: "quick", model: "anthropic/claude-fable" },
    { agent: "momus", model: "openai/gpt-6" }, { agent: "unassigned", model: "local/custom" },
  ])
  expect(runListAgents({ ...run, nodes: [nodes[4]] })).toEqual([])
  expect(runListAgents({ ...run, nodes: [] })).toEqual([])
})

test("F2 counts loaded kinds and grouped headers appear only across the active/history boundary", () => {
  const active = { ...run, runID: "active" }, recent = { ...run, runID: "recent", status: "completed", observed: true }
  expect(runListCounts([active, recent])).toEqual({ all: 2, flows: 1, calls: 1 })
  expect(runListCounts([])).toEqual({ all: 0, flows: 0, calls: 0 })
  expect(runListGroups([recent, active])).toEqual([{ label: "ACTIVE · 1", runs: [active] }, { label: "RECENT · 1", runs: [recent] }])
  for (const runs of [[], [active], [recent]]) expect(runListGroups(runs)).toEqual([{ label: "", runs }])
})

test("P1 progress is semantic and terminal runs ignore stale pending prompts", () => {
  const live = { ...run, status: "running", createdAt: 1000, updatedAt: 11000, nodes: [node("work", "running")] }
  expect(runProgressDisplay(live)).toEqual({ tone: "warning", icon: "▶", text: "0/1" })
  expect(runProgressDisplay(run)).toEqual({ tone: "info", icon: "⏸", text: "3/5" })
  expect(runProgressDisplay({ ...live, nodes: [node("ask", "waiting_input")] }).icon).toBe("?")
  expect(runProgressDisplay({ ...live, nodes: [node("ask", "running", [], { hostPrompts: [{ kind: "form", id: "f", title: "Pick", sessionID: "s", directory: "/p" }] })] })).toEqual({ tone: "warning", icon: "⏸", text: "0/1" })
  for (const status of ["failed", "rejected", "cancelled"]) expect(runProgressDisplay({ ...run, status }).tone).toBe("error")
  expect(runProgressDisplay({ ...run, status: "completed" })).toEqual({ tone: "neutral", text: "3/5" })
  expect(runProgressDisplay({ ...live, status: "completed", nodes: [node("review", "completed", [], { review: { verdict: "fail" } })] }).tone).toBe("error")
  expect(runListClock(live, 31000)).toBe("30s")
  expect(runListClock({ ...live, status: "completed" }, 999000)).toBe("done 10s")
  expect(runListClock({ ...live, status: "completed" }, 999000, true)).toBe("10s")
})

test("capsules keep directional fill polarity and AA text on panel and hover surfaces", () => {
  for (const mode of ["light", "dark"] as const) for (const surface of mode === "light" ? ["#ffffff", "#f2f2f2", "#efeff0", "#dededf", "#e8ecea"] : ["#121212", "#232329", "#282436", "#444444"]) {
    const palette = { ...theme, background: { base: RGBA.fromHex(surface) } }
    for (const tone of ["flow", "calls", "warning", "error", "info", "worktree", "reference", "neutral"] as const) {
      const colors = capsuleColors(palette, mode, tone)
      expect(contrastRatio(colors.bg, palette.background.base)).toBeGreaterThanOrEqual(tone === "neutral" ? 1.10 : 1.08)
      expect(mode === "light" ? relativeLuminance(colors.bg) < relativeLuminance(palette.background.base) : relativeLuminance(colors.bg) > relativeLuminance(palette.background.base)).toBe(true)
      expect(contrastRatio(colors.fg, colors.bg)).toBeGreaterThanOrEqual(4.5)
      if (colors.iconFg) expect(contrastRatio(colors.iconFg, colors.bg)).toBeGreaterThanOrEqual(4.5)
    }
  }
})

test("pixel capsule alignment preserves ink centering and breathing margins", () => {
  for (const height of [24, 44, 48]) for (const width of [120, 240]) {
    const bounds = (align: "left" | "center" | "right") => measureCapsuleInk(rasterizeCapsule("Flow", "◈", width, height, [0, 0, 0], [64, 64, 64], [255, 255, 255], [255, 255, 255], align), width, height)
    const left = bounds("left"), center = bounds("center"), right = bounds("right")
    expect(left.pillMinX).toBe(Math.max(1, Math.round(height * 0.04)))
    expect(width - left.pillMaxX - 1).toBeGreaterThanOrEqual(Math.round(height * 0.14))
    expect(center.pillMinX + center.pillMaxX).toBe(width - 1)
    expect(Math.abs(width - right.pillMaxX - 1 - Math.max(1, height * 0.06))).toBeLessThanOrEqual(1)
    expect(left.pillMinX).toBeLessThan(center.pillMinX)
    expect(right.pillMaxX).toBeGreaterThan(center.pillMaxX)
    for (const measured of [left, center, right]) expect(Math.abs(measured.leftPad - measured.rightPad)).toBeLessThanOrEqual(2)
  }
})

test("sidebar success stays green without jumping to the host's darkest palette step", () => {
  const source = { ...theme, text: { ...theme.text, feedback: { ...theme.text.feedback, success: { base: RGBA.fromHex("#4ba94b") } } },
    decrease: () => RGBA.fromHex("#1b2e1b"), increase: () => RGBA.fromHex("#ffffff") }
  for (const background of ["#f2f2f2", "#dfdfdf"]) {
    const palette = sidebarSurfaceTheme(source, "light", RGBA.fromHex(background))
    const success = palette.text.feedback.success.base
    const [red, green, blue] = success.toInts()
    expect(green - Math.max(red, blue)).toBeGreaterThan(40)
    expect(green).toBeGreaterThan(90)
    expect(contrastRatio(success, palette.background!.base)).toBeGreaterThanOrEqual(4.5)
  }
})

test("C2 budgets both capsule edges, gaps, activity, worktree and clock without overflow", () => {
  for (const width of [180, 150, 94, 88, 70, 62, 40]) for (const title of [8, 30, 120]) for (const activity of [0, 20, 100]) for (const kind of [8, 9]) {
    const progress = 9, clock = 11
    const layout = runComposerLayout(width, title, progress, activity, clock, 35, kind)
    const total = 2 + kind + 1 + layout.titleWidth + 1 + progress + (layout.activityWidth ? 1 + layout.activityWidth : 0) + 2 + clock + (layout.capsuleWidth ? layout.capsuleWidth + 3 : 0)
    expect(total).toBeLessThanOrEqual(width)
    expect(layout.titleWidth).toBeGreaterThan(0)
    if (width < 60) expect(layout.activityWidth).toBe(0)
    if (width < 88) expect(layout.capsuleWidth).toBe(0)
  }
})

test("dialog secondary row appears only for intervention, failure or abnormal completion", () => {
  const single = { ...run, status: "running", nodes: [node("work", "running")] }
  expect(showRunDoingSummary(single)).toBe(false)
  expect(showRunDoingSummary({ ...single, observed: true })).toBe(false)
  expect(showRunDoingSummary({ ...single, nodes: [...single.nodes, node("next", "pending")] })).toBe(false)
  for (const status of ["completed", "cancelled"]) expect(showRunDoingSummary({ ...single, status })).toBe(false)
  for (const status of ["failed", "paused"]) expect(showRunDoingSummary({ ...single, status })).toBe(true)
  for (const status of ["waiting_input", "waiting_approval"]) expect(showRunDoingSummary({ ...single, nodes: [node("work", status)] })).toBe(true)
  expect(showRunDoingSummary({ ...single, nodes: [node("work", "running", [], { question: { id: "q", text: "Pick?", phase: "awaiting_answer", createdAt: 1 } })] })).toBe(true)
  expect(showRunDoingSummary({ ...single, nodes: [node("work", "running", [], { hostPrompts: [{ kind: "form", id: "f", sessionID: "s", directory: "/repo", title: "Pick" }] })] })).toBe(true)
  expect(showRunDoingSummary({ ...single, status: "cancelled", nodes: [node("work", "waiting_input")] })).toBe(false)
})

test("H2 titles share kind, meaningful task and width-aware batch suffix without changing sidebar labels", () => {
  expect(runHeaderTitle(run)).toEqual({ kind: "flow", parts: [{ text: run.name, markdown: true }], suffix: "" })
  expect(runLabel(run)).toBe(`Flow · ${run.name}`)
  const calls: DagViewRun = { ...run, observed: true, observedBatch: { kind: "request", id: "message-12345678" },
    nodes: [node("migrate", "running", [], { title: "**Migrate** PC + Mobile" })] }
  for (const width of [0, 99, 100, 150]) {
    const suffix = width >= 100 ? " · 12345678" : ""
    expect(runHeaderTitle(calls, width)).toEqual({ kind: "calls", parts: runDisplayTitleParts(calls), suffix })
    expect(inlinePartsText(runHeaderTitle(calls, width).parts, true)).toBe("Migrate PC + Mobile")
    expect(runObservedSuffix(calls, width)).toBe(suffix)
    const multiple = { ...calls, nodes: [...calls.nodes, node("next", "pending")] }
    expect(inlinePartsText(runHeaderTitle(multiple, width).parts, true)).toBe("Migrate PC + Mobile (+1)")
    expect(runHeaderTitle(multiple, width).suffix).toBe(suffix)
    const untitled = { ...calls, nodes: [node("unknown", "running")] }
    expect(runHeaderTitle(untitled, width)).toEqual({ kind: "calls", parts: [{ text: "request 12345678" }], suffix: "" })
    expect(runHeaderTitle({ ...untitled, observedBatch: undefined }, width)).toEqual({ kind: "calls", parts: [{ text: "historical aggregate" }], suffix: "" })
    expect(runObservedSuffix({ ...calls, observed: false }, width)).toBe("")
  }
  expect(runObservedSuffix({ ...calls, nodes: [node("named", "running", [], { title: "Inspect 12345678" })] }, 150)).toBe("")
  expect(runLabel(calls)).toBe("Calls · request 12345678")
  expect(runLabel({ ...calls, observedBatch: undefined })).toBe("Calls · historical aggregate")
})

test("dialog and composer clocks retain waiting/terminal wording but not redundant running", () => {
  const live = { ...run, status: "running", createdAt: 1000, updatedAt: 11000, nodes: [node("work", "running")] }
  expect(runDialogClock(live, 31000)).toBe("30s")
  expect(runComposerClock(live, 31000)).toBe("30s")
  expect(runClock(live, 31000)).toBe("running 30s")
  expect(runDialogClock({ ...live, createdAt: 0 }, 0)).toBe("0s")
  const question = node("ask", "waiting_input")
  const gate = node("gate", "waiting_approval", [], { kind: "gate" })
  const prompt = node("prompt", "running", [], { hostPrompts: [{ kind: "form", id: "f", title: "Pick", sessionID: "s", directory: "/p" }] })
  expect(runDialogClock({ ...live, nodes: [question] }, 31000)).toBe("waiting reply · 30s")
  expect(runDialogClock({ ...live, nodes: [prompt] }, 31000)).toBe("waiting prompt · 30s")
  expect(runDialogClock({ ...live, nodes: [gate] }, 31000)).toBe("waiting approval · 30s")
  for (const [nodes, label] of [[[question], "reply"], [[gate], "approval"], [[question, gate], "reply & approval"]] as const) {
    const waiting = { ...live, status: "paused", nodes: [...nodes] }
    expect(runDialogClock(waiting, 31000)).toBe(`waiting ${label} · 20s`)
    expect(runComposerClock(waiting, 31000)).toBe("waiting 20s")
  }
  for (const status of ["completed", "failed", "cancelled"]) {
    const finished = { ...live, status }
    const expected = status === "completed" ? "10s" : runClock(finished, 31000)
    expect(runDialogClock(finished, 999000)).toBe(expected)
    expect(runComposerClock(finished, 999000)).toBe(expected)
  }
})

test("H2 review and alert filters retain every non-pending review state", () => {
  for (const [status, verdict, state] of [
    ["pending", undefined, "pending"], ["ready", undefined, "pending"], ["running", undefined, "running"],
    ["completed", "pass", "passed"], ["completed", "fail", "failed"], ["completed", undefined, "no_verdict"],
    ["failed", undefined, "error"], ["cancelled", undefined, "cancelled"], ["skipped", undefined, "skipped"],
  ] as const) {
    const reviewed = { ...run, status: "completed", nodes: [node("review", status, [], { review: { verdict, round: 1 } })] }
    expect(runDialogReviewSummary(reviewed)?.state).toBe(state === "pending" ? undefined : state)
    expect(showRunDoingSummary(reviewed)).toBe(state === "failed" || state === "no_verdict")
    expect(runDialogAlertColor(reviewed, theme)).toBe(state === "failed" ? theme.text.feedback.error.base : state === "no_verdict" ? theme.text.feedback.warning.base : theme.text.muted)
  }
  expect(runDialogReviewSummary({ ...run, nodes: [] })).toBeUndefined()
  const question = node("ask", "waiting_input")
  const gate = node("gate", "waiting_approval", [], { kind: "gate" })
  const prompt = node("prompt", "running", [], { hostPrompts: [{ kind: "form", id: "f", title: "Pick", sessionID: "s", directory: "/p" }] })
  const intervention = { ...run, status: "running", nodes: [node("sibling", "running"), question, gate, prompt] }
  expect(runDoingSummary(intervention)).toBe("Awaiting reply: ask · Awaiting approval: gate · Awaiting host prompt: prompt")
  expect(runDialogAlertColor(intervention, theme)).toBe(statusColor("waiting_input", theme))
  expect(runDialogAlertColor({ ...intervention, nodes: [gate] }, theme)).toBe(theme.text.action.primary.base)
  expect(runDialogAlertColor({ ...intervention, nodes: [prompt] }, theme)).toBe(theme.text.feedback.warning.base)
  expect(runDialogAlertColor({ ...intervention, status: "failed" }, theme)).toBe(theme.text.feedback.error.base)
})

test("H2 L2 keeps natural titles inline with metadata and budgets separate worktree capsules", () => {
  expect(runDialogHeaderLayout(160, 26, 19)).toEqual({ singleRow: true, capsuleWidth: 0, titleWidth: 26, metadataWidth: 19 })
  expect(runDialogHeaderLayout(120, 100, 35)).toEqual({ singleRow: false, capsuleWidth: 0, titleWidth: 120, metadataWidth: 35 })
  expect(runDialogHeaderLayout(170, 25, 52, 32)).toEqual({ singleRow: true, capsuleWidth: 32, titleWidth: 25, metadataWidth: 52 })
  expect(runDialogHeaderLayout(120, 80, 40, 32)).toEqual({ singleRow: false, capsuleWidth: 32, titleWidth: 120, metadataWidth: 40 })
  expect(runDialogHeaderLayout(74, 25, 52, 32)).toEqual({ singleRow: false, capsuleWidth: 20, titleWidth: 74, metadataWidth: 52 })
  expect(runDialogHeaderLayout(62, 25, 52, 32)).toEqual({ singleRow: false, capsuleWidth: 0, titleWidth: 62, metadataWidth: 52 })
  expect(runDialogHeaderLayout(70, 100, 45).singleRow).toBe(false)
  expect(runDialogHeaderLayout(150, 100, 45).singleRow).toBe(true)
  expect(runDialogHeaderLayout(74, 25, 65, 32).capsuleWidth).toBe(0)
  expect(runDialogHeaderLayout(74, 25, 64, 32).capsuleWidth).toBe(8)
  for (const width of [0, 1, 20, 40, 62, 70, 71, 72, 74, 84, 108, 120, 150, 170]) for (const title of [0, 8, 25, 100]) for (const metadata of [0, 20, 52, 90]) for (const worktree of [0, 32]) {
    const layout = runDialogHeaderLayout(width, title, metadata, worktree)
    const capsule = layout.capsuleWidth ? layout.capsuleWidth + (layout.singleRow ? 3 : 2) : 0
    expect(layout.titleWidth).toBeGreaterThanOrEqual(0)
    expect(layout.metadataWidth).toBe(Math.min(width, metadata))
    expect(layout.metadataWidth + capsule).toBeLessThanOrEqual(width)
    if (layout.singleRow) {
      expect(layout.titleWidth).toBe(Math.min(title, width - metadata - 2 - capsule))
      expect(layout.titleWidth + 2 + layout.metadataWidth + capsule).toBeLessThanOrEqual(width)
    } else expect(layout.titleWidth).toBe(width)
  }
})

test("C3 prefers a single active title and never guesses between distinct worktrees", () => {
  const tree = { worktree: true, branch: "feature", reference: "repo" }
  const live = node("work", "running", [], { ...tree, title: "Migrate PC + Mobile" })
  const current = { ...run, nodes: [live] }
  expect(runActivity(current)).toBe("Migrate PC + Mobile")
  for (const title of [undefined, "", "   "]) expect(runActivity({ ...run, nodes: [{ ...live, title }] })).toBe("work")
  for (const status of ["waiting_input", "waiting_approval"]) expect(runActivity({ ...run, nodes: [{ ...live, status }] })).toContain(": Migrate PC + Mobile")
  expect(runComposerWorktree(current)).toEqual({ reference: "@repo", branch: "feature" })
  expect(runComposerWorktree({ nodes: [{ ...live, status: "pending" }] })).toEqual(runComposerWorktree(current))
  expect(runComposerWorktree({ nodes: [live, node("later", "pending")] })).toEqual(runComposerWorktree(current))
  expect(runComposerWorktree({ nodes: [live, node("other", "running", [], tree)] })).toEqual(runComposerWorktree(current))
  for (const other of [{ branch: "different" }, { reference: "different" }, { worktree: false }]) {
    expect(runComposerWorktree({ nodes: [live, { ...live, id: "other", ...other }] })).toBeUndefined()
  }
  for (const extra of [{ branch: undefined }, { worktree: false }, { kind: "judge" }, { kind: "gate" }]) {
    expect(runComposerWorktree({ nodes: [{ ...live, ...extra }] })).toBeUndefined()
  }
  expect(runComposerWorktree({ nodes: [] })).toBeUndefined()
  expect(runComposerWorktree({ nodes: [node("a", "completed", [], tree), node("b", "pending", [], tree)] })).toEqual(runComposerWorktree(current))
  expect(runComposerLayout(160, 25, 3, 30, 6, 35).capsuleWidth).toBe(35)
  expect(runComposerLayout(87, 10, 3, 10, 6, 35).capsuleWidth).toBe(0)
  expect(runComposerLayout(88, 80, 3, 80, 10, 35).capsuleWidth).toBe(0)
  expect(runComposerLayout(88, 10, 3, 10, 6, 35).capsuleWidth).toBeGreaterThanOrEqual(10)
})

test("detail metadata trims agent kind, first attempt and isolated relationships", () => {
  expect(nodeDetailMetadata(node("work", "running"))).toBe("sisyphus")
  expect(nodeDetailMetadata(node("work", "running", [], { attempt: 2 }))).toBe("sisyphus")
  expect(nodeDetailMetadata(node("gate", "waiting_approval", [], { kind: "gate", agent: "", model: "", attempt: 0 }))).toBe("gate · human")
  expect(nodeDetailMetadata(node("judge", "running", [], { kind: "judge" }))).toBe("judge · sisyphus")
  const parent = node("1-parent", "completed", [], { title: "Parent" })
  const child = node("2-child", "running", [parent.id], { title: "Child" })
  const isolated = node("3-alone", "running", [], { title: "Alone" })
  const calls = { ...run, observed: true, nodes: [parent, child, isolated] }
  expect(nodeRelations(isolated, calls)).toBeUndefined()
  expect(nodeRelations(parent, calls)).toBeUndefined()
  expect(nodeRelations(child, calls)).toBeUndefined()
  expect(nodeRelations(parent, calls, { narrow: true })).toBe("Children: #2 Child")
  expect(nodeRelations(child, calls, { narrow: true })).toBe("Parent: #1 Parent")
  expect(nodeRelations(child, { ...calls, observed: false }, { narrow: true })).toBe("After: 1-parent")
})

test("dependencies hide in wide split mode and show all nonempty edges on narrow pages", () => {
  const source = node("source", "completed")
  const left = node("left", "completed", ["source"])
  const right = node("right", "completed", ["source"])
  const join = node("join", "completed", ["left", "right"])
  const tail = node("tail", "completed", ["join"])
  const graph = { ...run, nodes: [source, left, right, join, tail] }
  for (const selected of graph.nodes) {
    expect(nodeRelations(selected, graph)).toBeUndefined()
    expect(nodeRelations(selected, { ...graph, observed: true })).toBeUndefined()
  }
  expect(nodeRelations(source, graph, { narrow: true })).toBe("Next: left, right")
  expect(nodeRelations(join, graph, { narrow: true })).toBe("After: left, right  ·  Next: tail")
  expect(nodeRelations(left, graph, { narrow: true })).toBe("After: source  ·  Next: join")
  expect(nodeRelations(tail, graph, { narrow: true })).toBe("After: join")
  expect(nodeRelations(join, { ...graph, observed: true }, { narrow: true })).toBe("Parent: left, right  ·  Children: tail")
  for (const selected of graph.nodes) for (const narrow of [true, false]) {
    expect(nodeRelations(selected, graph, { narrow }) ?? "").not.toMatch(/none|root/)
  }
})

test("detail raised surfaces and controls preserve theme tokens and meet AA in both modes", () => {
  for (const mode of ["light", "dark"] as const) {
    const fallback = mode === "light" ? "#efeff0" : "#232329"
    expect(detailMetaBackdrop(theme, mode).toInts()).toEqual(RGBA.fromHex(fallback).toInts())
    const raised = RGBA.fromHex(mode === "light" ? "#eeeeef" : "#29292f")
    const feedback = { base: RGBA.fromHex(mode === "light" ? "#ffdddd" : "#442222") }
    const palette: DagTheme = { ...theme, background: {
      base: RGBA.fromHex(mode === "light" ? "#ffffff" : "#121212"), raised: { base: raised, high: raised },
      feedback: { success: feedback, error: feedback, warning: feedback, info: feedback },
    } }
    expect(detailMetaBackdrop(palette, mode)).toBe(raised)
    for (const mock of [theme, palette]) for (const tone of ["neutral", "primary", "success", "error", "info", "warning", "tab", "close", "collapseHover"] as const) {
      const { fg, bg } = detailChipColors(mock, mode, tone)
      expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(4.5)
      expect(bg.toInts()[3]).toBe(255)
    }
    expect(detailChipColors(palette, mode, "success").bg).toBe(feedback.base)
    expect(detailChipColors(palette, mode, "neutral").bg).toBe(raised)
    expect(detailChipColors(palette, mode, "tab").bg).toBe(theme.text.action.primary.base)
    const flat = { ...palette, background: { base: raised, raised: { base: raised } } }
    expect(contrastRatio(detailMetaBackdrop(flat, mode), raised)).toBeGreaterThan(1.05)
    expect(detailMetaBackdrop(flat, mode).toInts()[3]).toBe(255)
    const flatFeedback = { ...flat, background: { ...flat.background, raised: { base: raised, high: raised }, feedback: { error: { base: raised } } } }
    expect(detailChipColors(flatFeedback, mode, "neutral").bg.toInts()).toEqual(detailMetaBackdrop(flat, mode).toInts())
    const errorChip = detailChipColors(flatFeedback, mode, "error")
    expect(errorChip.bg.toInts()).not.toEqual(raised.toInts())
    expect(contrastRatio(errorChip.fg, errorChip.bg)).toBeGreaterThanOrEqual(4.5)
    for (const mock of [theme, palette, flatFeedback]) {
      const idle = detailChipColors(mock, mode, "close")
      const hover = detailChipColors(mock, mode, "collapseHover")
      expect(contrastRatio(hover.bg, idle.bg)).toBeGreaterThanOrEqual(1.05)
      expect(contrastRatio(hover.fg, hover.bg)).toBeGreaterThanOrEqual(4.5)
      expect(hover.fg.toInts()).toEqual(calibrateColor(mock.text.base, { ...mock, background: { base: hover.bg } }, mode).toInts())
    }
  }
})

test("location labels distinguish actual worktrees, references and default directories", () => {
  const directory = join(homedir(), "repo"), tree = { directory, worktree: true, branch: "feature" }
  expect(formatDisplayPath(homedir())).toBe("~")
  expect(formatDisplayPath(`${homedir()}-other/repo`)).toBe(`${homedir()}-other/repo`)
  expect(nodeLocationLabel({ directory })).toBe("~/repo")
  expect(nodeLocationLabel({ directory }, false, directory)).toBeUndefined()
  expect(nodeLocationLabel({}, true, directory)).toBe("~/repo")
  expect(nodeLocationLabel({ branch: "main" }, true, directory)).toBe("~/repo")
  expect(nodeLocationLabel(tree)).toBe("⎇ feature")
  expect(nodeLocationLabel({ worktree: true })).toBe("⎇ worktree")
  expect(nodeLocationLabel(tree, true)).toBe("~/repo")
  expect(nodeLocationLabel({ ...tree, reference: "repo-a" })).toBe("@repo-a · ⎇ feature")
  expect(nodeLocationLabel({ ...tree, reference: "repo-a" }, true)).toBe("@repo-a: ~/repo")
  expect(nodeLocationLabel({ directory, reference: "repo-a" }, true)).toBe("@repo-a: ~/repo")
  for (const kind of ["gate", "judge"]) expect(nodeLocationLabel({ ...tree, kind }, true, directory)).toBeUndefined()
})

test("structured locations retain both badges and deduplicate wide detail metadata", () => {
  const directory = join(homedir(), "repo-wt/task")
  const tree = { directory, reference: "repo-a", worktree: true, branch: "feature/long/name" }
  expect(nodeCardLocation(tree)).toEqual({ reference: "@repo-a", worktree: "⎇ feature/long/name" })
  expect(nodeCardLocation(tree, directory, { omitSharedWorktree: true })).toBeUndefined()
  expect(nodeCardLocation({ directory })).toEqual({ path: "~/repo-wt/task" })
  expect(nodeCardLocation({ directory }, directory)).toBeUndefined()
  expect(nodeCardLocation({ branch: "main" }, directory)).toBeUndefined()
  expect(nodeCardLocation({ worktree: true })?.worktree).toBe("⎇ worktree")
  expect(nodeDetailLocation(tree)).toEqual({ directory: "@repo-a: ~/repo-wt/task", badge: undefined })
  expect(nodeDetailLocation(tree, undefined, { narrow: true })).toEqual({
    directory: "@repo-a: ~/repo-wt/task", badge: { label: "Worktree", text: "⎇ feature/long/name" },
  })
  expect(nodeDetailLocation({ branch: "main" }, directory, { narrow: true })).toEqual({
    directory: "~/repo-wt/task", badge: { label: "Branch", text: "⎇ main" },
  })
  expect(nodeDetailLocation({ worktree: true }, undefined, { narrow: true })?.badge).toEqual({ label: "Worktree", text: "⎇ worktree" })
  expect(nodeDetailLocation({ reference: "repo-a" })?.directory).toBe("@repo-a")
  expect(nodeDetailLocation({})?.directory).toBeUndefined()
  for (const kind of ["gate", "judge"]) {
    expect(nodeCardLocation({ ...tree, kind })).toBeUndefined()
    expect(nodeDetailLocation({ ...tree, kind }, directory, { narrow: true })).toBeUndefined()
  }
})

test("removed checkouts stay on their own card and jj is a detail-only VCS label", () => {
  const removed = node("gone", "completed", [], { worktree: true, directory: "/old", branch: "topic", worktreeState: "removed" })
  expect(nodeCardLocation(removed)?.worktree).toBe("⎇ topic (removed)")
  expect(nodeCardLocation({ ...removed, branch: undefined })?.worktree).toBe("⎇ removed")
  expect(nodeDetailLocation(removed, undefined, { narrow: true })).toEqual({ directory: "/old (removed)", badge: { label: "Worktree", text: "⎇ topic (removed)" } })
  expect(runSharedWorktree({ nodes: [removed, { ...removed, worktreeState: undefined }] })).toBeUndefined()
  expect(runComposerWorktree({ nodes: [removed] })).toBeUndefined()
  expect(nodeVcsLabel(removed)).toBeUndefined()
  expect(nodeVcsLabel({ worktreeState: "jj-colocated" })).toBe("jj (colocated)")
})

test("rounded capsules require known terminals and exclude multiplexers even with inherited hints", () => {
  for (const name of ["WezTerm", "kitty", "Ghostty", "iTerm2", "Alacritty", "Warp", "Rio", "Tabby", "Hyper", "vscode"]) {
    expect(supportsRoundedCapsules(createTerminalCapabilities({ terminal: { name } }), {})).toBe(true)
    expect(supportsRoundedCapsules(undefined, { TERM_PROGRAM: name })).toBe(true)
  }
  for (const key of ["WEZTERM_EXECUTABLE", "KITTY_WINDOW_ID", "GHOSTTY_RESOURCES_DIR"]) {
    expect(supportsRoundedCapsules(null, { [key]: "present" })).toBe(true)
  }
  for (const multiplexer of ["tmux", "screen"] as const) {
    expect(supportsRoundedCapsules(createTerminalCapabilities({ multiplexer, terminal: { name: "kitty" } }), { TERM_PROGRAM: "WezTerm" })).toBe(false)
  }
  for (const key of ["TMUX", "STY"]) expect(supportsRoundedCapsules(null, { [key]: "session", TERM_PROGRAM: "WezTerm" })).toBe(false)
  expect(supportsRoundedCapsules(createTerminalCapabilities({ terminal: { name: "unknown" } }), { TERM: "xterm-256color" })).toBe(false)
  expect(supportsRoundedCapsules(null, {})).toBe(false)
  expect(supportsRoundedCapsules(undefined, {})).toBe(false)
  expect(Bun.stringWidth("\uE0B6")).toBe(1)
  expect(Bun.stringWidth("\uE0B4")).toBe(1)
})

test("shared worktrees hoist only matching locations across two or more agents", () => {
  const tree = { worktree: true, branch: "feature/shared", reference: "repo-a" }
  const first = node("first", "completed", [], tree)
  const second = node("second", "pending", ["first"], tree)
  const shared = { branch: "feature/shared", reference: "@repo-a" }
  expect(runSharedWorktree({ nodes: [first, second] })).toEqual(shared)
  expect(runSharedWorktree({ nodes: [first, second, node("gate", "pending", [], { kind: "gate" }), node("judge", "pending", [], { kind: "judge" })] })).toEqual(shared)
  expect(runSharedWorktree({ nodes: [] })).toBeUndefined()
  expect(runSharedWorktree({ nodes: [first] })).toBeUndefined()
  expect(runSharedWorktree({ nodes: [first, node("gate", "pending", [], { kind: "gate" })] })).toBeUndefined()
  for (const different of [{ branch: "other" }, { reference: "repo-b" }, { reference: undefined }, { worktree: false }, { worktree: undefined }, { branch: undefined }]) {
    expect(runSharedWorktree({ nodes: [first, { ...second, ...different }] })).toBeUndefined()
  }
  expect(runSharedWorktree({ nodes: [first, second].map((item) => ({ ...item, branch: undefined, reference: undefined })) })).toEqual({ branch: "worktree", reference: undefined })
  expect(runSharedWorktree({ nodes: [{ ...first, branch: "", reference: "" }, { ...second, branch: undefined, reference: undefined }] })).toEqual({ branch: "worktree", reference: undefined })
})

test("set hoisting requires multiple live member locations and preserves single-repo hoisting", () => {
  const a = node("a", "running", [], { worktree: true, branch: "fix/x", worktreeSet: "wave", reference: "api", directory: "/api" })
  const b = { ...a, id: "b", reference: "web", directory: "/web" }
  const shared = (...nodes: typeof a[]) => runSharedWorktreeSet({ nodes })
  expect(shared(a, b, node("g", "pending", [], { kind: "gate" }), node("j", "pending", [], { kind: "judge" }))).toEqual({ set: "wave", count: 2, branch: "fix/x" })
  expect(shared(a, { ...b, branch: "fix/y" })).toEqual({ set: "wave", count: 2 })
  expect(shared(a, { ...a, directory: "/other" })).toBeUndefined()
  expect(shared(a)).toBeUndefined()
  for (const patch of [{ worktreeState: "removed" as const }, { worktree: false }, { worktreeSet: "other" }, { worktreeSet: "" }]) expect(shared(a, { ...b, ...patch })).toBeUndefined()
  expect(nodeCardLocation(b)).toMatchObject({ reference: "@web" })
  const same = [a, b, { ...b, id: "third" }].map(n => ({ ...n, directory: `${n.directory}/wave`, branch: "feat/wave" }))
  expect(runWorktreeGroup({ nodes: same })).toMatchObject({ text: "2 repos", branch: "feat/wave" })
  expect(nodeWorktreeGroup(same[0], { nodes: same })).toBeUndefined()
  expect(nodeWorktreeGroup({ ...same[0], directory: "/api/other" }, { nodes: same })).toBe("wave")
  expect(nodeWorktreeGroup(a, { nodes: [a, b] })).toBe("wave")
  expect(runWorktreeGroup({ nodes: [a, b] })?.text).toBe("wave")
  expect(runWorktreeGroup({ nodes: [a, same[1]] })).toEqual({ text: "wave", branch: undefined, summarized: false })
})

test("A1-lite capsules have neutral fills and text, slate-blue icons and AA contrast", () => {
  const chroma = (color: RGBA) => { const channels = color.toInts().slice(0, 3); return Math.max(...channels) - Math.min(...channels) }
  for (const mode of ["light", "dark"] as const) for (const surface of mode === "light" ? ["#ffffff", "#efeff0", "#735a82", "#ecece8", "#efebf5"] : ["#121212", "#232329", "#735a82", "#24242c", "#272430"]) {
    const palette = { ...theme, background: { base: RGBA.fromHex(surface) } }
    const worktree = capsuleColors(palette, mode, "worktree")
    const reference = capsuleColors(palette, mode, "reference")
    const metaBg = detailMetaBackdrop(palette, mode)
    const neutral = capsuleColors({ ...palette, background: { base: metaBg } }, mode, "neutral")
    for (const colors of [worktree, reference, neutral]) {
      expect(contrastRatio(colors.fg, colors.bg)).toBeGreaterThanOrEqual(4.5)
      expect(colors.bg.toInts()[3]).toBe(255)
    }
    expect(contrastRatio(worktree.bg, palette.background.base)).toBeGreaterThanOrEqual(1.08)
    expect(contrastRatio(reference.bg, palette.background.base)).toBeGreaterThanOrEqual(1.08)
    expect(worktree.bg.toInts()).not.toEqual(reference.bg.toInts())
    expect(chroma(worktree.bg)).toBeLessThanOrEqual(12)
    expect(chroma(worktree.fg)).toBeLessThanOrEqual(16)
    expect(contrastRatio(worktree.iconFg!, worktree.bg)).toBeGreaterThanOrEqual(4.5)
    expect(worktree.iconFg!.toInts()[2]).toBeGreaterThan(worktree.iconFg!.toInts()[0])
    expect(reference.iconFg).toBeUndefined()
    expect(neutral.iconFg).toBeUndefined()
    expect(chroma(neutral.fg)).toBe(0)
    expect(contrastRatio(neutral.bg, metaBg)).toBeGreaterThanOrEqual(1.10)
    const channels = neutral.bg.toInts().slice(0, 3)
    expect(Math.max(...channels) - Math.min(...channels)).toBe(0)
  }
})

test("glyphs and colours map every status; unknown falls back to text", () => {
  expect(statusGlyph("completed")).toBe("✓"); expect(statusGlyph("running")).toBe("▶"); expect(statusGlyph("waiting_approval")).toBe("⏸")
  expect(statusGlyph("failed")).toBe("✗"); expect(statusGlyph("skipped")).toBe("↷"); expect(statusGlyph("weird")).toBe("·")
  expect(statusColor("completed", theme)).toBe(theme.text.feedback.success.base); expect(statusColor("running", theme)).toBe(theme.text.feedback.warning.base)
  expect(statusColor("waiting_approval", theme)).toBe(theme.text.action.primary.base); expect(statusColor("failed", theme)).toBe(theme.text.feedback.error.base)
  expect(statusColor("pending", theme)).toBe(theme.text.muted); expect(statusColor("weird", theme)).toBe(theme.text.base)
})

test("progress, depth, ordering and summary are derived from the run", () => {
  expect(settledCount(run)).toBe(3)
  expect(progressBar(3, 5, 10)).toEqual({ done: "━━━━━━", rest: "━━━━", count: "3/5" })
  expect(progressBar(0, 0, 4)).toEqual({ done: "", rest: "━━━━", count: "0/0" })
  const d = depths(run)
  expect([d.get("plan"), d.get("review"), d.get("revise"), d.get("approve"), d.get("execute")]).toEqual([0, 1, 2, 2, 3])
  expect(orderNodes(run).map((n) => n.id)[0]).toBe("approve")
  expect(summarize([run]).text).toBe("Flow · 1 run · 1 waiting approval")
  expect(summarize([]).text).toBe("Flow · idle")
  expect(summarize([{ ...run, status: "running" }, { ...run, runID: "r2", status: "failed" }]).text).toBe("Flow · 2 runs · 1 running · 1 failed")
})

test("activity line and elapsed formatting", () => {
  expect(activityLine("  Checking\n scenario 3   now ", 20)).toBe("Checking scenario 3…")
  expect(activityLine("short")).toBe("short"); expect(activityLine("   ")).toBeUndefined(); expect(activityLine(undefined)).toBeUndefined()
  expect(elapsed(1000, 46_000)).toBe("45s"); expect(elapsed(0, 100_000)).toBe(""); expect(elapsed(1, 125_001)).toBe("2m 5s"); expect(elapsed(1, 3_660_001)).toBe("1h 1m")
})

test("dialog ordering keeps both fan-in parents before their descendant regardless of status", () => {
  const graph: DagViewRun = { ...run, nodes: [node("join", "running", ["left", "right"]), node("right", "failed", ["root"]), node("root", "completed"), node("left", "completed", ["root"])] }
  expect(topologyNodes(graph).map((node) => node.id)).toEqual(["root", "right", "left", "join"])
  expect(topologyNodes(graph).at(-1)?.dependsOn).toEqual(["left", "right"])
})

test("observed dialog cards and keyboard traversal retain mixed root/child/root chronology without wave links", () => {
  const mixed: DagViewRun = { ...run, observed: true, nodes: [node("1-parent", "completed"), node("2-child", "completed", ["1-parent"]), node("3-independent", "completed")] }
  expect(dialogNodes(mixed).map((node) => node.id)).toEqual(["1-parent", "2-child", "3-independent"])
  expect(dialogLayers(mixed).map((layer) => layer.map((node) => node.id))).toEqual([["1-parent", "2-child", "3-independent"]])
  expect(dialogNodes(mixed)[1].dependsOn).toEqual(["1-parent"])
  expect(dialogNodes(mixed)[2].dependsOn).toEqual([])
  const scheduled = { ...mixed, observed: false }
  expect(dialogNodes(scheduled)).toEqual(topologyNodes(scheduled))
  expect(dialogLayers(scheduled)).toEqual(waves(scheduled))
  expect(dialogLayers(scheduled).map((layer) => layer.map((node) => node.id))).toEqual([["1-parent", "3-independent"], ["2-child"]])
})

test("dialog results render a reply's text as Markdown and keep structured or truncated data as JSON", () => {
  expect(nodeResult('{"text":"line one\\nline two"}')).toEqual({ text: "line one\nline two", markdown: true })
  expect(nodeResult('{"decision":"approved"}')).toEqual({ text: '{"decision":"approved"}', markdown: false })
  expect(nodeResult('{"text":"truncated')).toEqual({ text: '{"text":"truncated', markdown: false })
  expect(nodeResult("null")).toEqual({ text: "null", markdown: false })
})

test("a reopened node labels the result it kept from an earlier attempt", () => {
  expect(resultLabel(2, 1)).toBe("Previous result · attempt 1")
  expect(resultLabel(2, 2)).toBe("Result")
  expect(resultLabel(1, undefined)).toBe("Result")
})

test("a finished run shows a fixed duration while an active run keeps a live clock", () => {
  const done = { ...run, status: "completed", createdAt: 1_000, updatedAt: 101_000 }
  expect(runClock(done, 200_000)).toBe("done in 1m 40s")
  expect(runClock(done, 900_000)).toBe("done in 1m 40s")
  expect(runClock({ ...done, status: "cancelled" }, 900_000)).toBe("cancelled in 1m 40s")
  expect(runClock({ ...done, status: "running" }, 31_000)).toBe("running 30s")
  expect(runClock({ ...done, status: "paused", updatedAt: 21_000 }, 31_000)).toBe("waiting 10s")
  expect(runHeadline({ ...done, status: "running" }, 31_000)).toBe("running · 30s")
  expect(runHeadline({ ...done, status: "paused", updatedAt: 21_000 }, 31_000)).toBe("waiting approval · 10s")
  expect(runHeadline(done, 900_000)).toBe("done in 1m 40s")
})

test("border titles shorten to the width OpenTUI still draws", () => {
  expect(borderTitle("✓", "Done", 30)).toBe(" ✓ Done ")
  expect(borderTitle("⠋", "Running", 30, 3)).toBe(" ⠋ Running · attempt 3 ")
  expect(borderTitle("⏸", "Waiting approval", 26, 2)).toBe(" ⏸ Waiting approval ")
  expect(borderTitle("·", "waiting approval · 1h 23m", 20)).toBe(" · waiting ap… ")
  expect(borderTitle("⏸", "waiting approval · 1h 23m", 35)).toBe(" ⏸ waiting approval · 1h 23m ")
  for (const width of [12, 20, 26, 30, 35]) for (const label of ["Done", "Waiting approval", "waiting approval · 1h 23m"]) {
    expect(borderTitle("⏸", label, width, 4).length).toBeLessThanOrEqual(width - 5)
  }
})

test("node rows mark judges and gates and colour only failed labels", () => {
  expect([kindMark("judge"), kindMark("gate"), kindMark("agent")]).toEqual(["⚖", "◇", ""])
  expect(labelColor("failed", theme)).toBe(theme.text.feedback.error.base)
  expect(labelColor("pending", theme)).toBe(theme.text.muted)
  expect(labelColor("completed", theme)).toBe(theme.text.base)
  expect(labelColor("running", theme)).toBe(theme.text.base)
})

test("a row of cards is centred when it fits and wraps otherwise", () => {
  expect(rowStart(1, 30, 120)).toBe(45)
  expect(rowStart(3, 30, 100)).toBe(4)
  expect(rowStart(2, 26, 53)).toBe(0)
  expect(rowStart(4, 30, 100)).toBeUndefined()
})

test("connectors fork, join and pass straight between rows of cards", () => {
  expect(connector([10], [10], 10)).toEqual(["          │", "          ▼"])
  expect(connector([6], [2, 6, 10], 6)).toEqual(["      │", "  ┌───┼───┐", "  ▼   ▼   ▼"])
  expect(connector([2, 6, 10], [6], 6)).toEqual(["  └───┼───┘", "      ▼"])
  expect(connector([2, 10], [1, 6, 11], 6)).toEqual(["  └───┬───┘", " ┌────┼────┐", " ▼    ▼    ▼"])
  expect(connector([2], [2, 8], 2)).toEqual(["  │", "  ├─────┐", "  ▼     ▼"])
  // A row that wraps has no reliable columns and meets its neighbours at the column of a lone card.
  expect(connector([10], undefined, 10)).toEqual(["          │", "          ▼"])
  expect(connector(undefined, [2, 10, 18], 10)).toEqual(["          │", "  ┌───────┼───────┐", "  ▼       ▼       ▼"])
  expect(connector([2, 10, 18], undefined, 10)).toEqual(["  └───────┼───────┘", "          ▼"])
})

test("sidebar lists active runs first and keeps only recent history; running glyphs animate", () => {
  const at = (runID: string, status: string) => ({ ...run, runID, status })
  const groups = partitionRuns([at("f1", "failed"), at("r1", "running"), at("c1", "completed"), at("p1", "paused"), at("c2", "cancelled"), at("c3", "completed")], 2)
  expect(groups.active.map((r) => r.runID)).toEqual(["r1", "p1"])
  expect(groups.finished.map((r) => r.runID)).toEqual(["f1", "c1"])
  expect(groups.hidden).toBe(2)
  expect(liveGlyph("running", 0)).not.toBe(liveGlyph("running", 1))
  expect(liveGlyph("completed", 3)).toBe(statusGlyph("completed"))
})

test("composer status names the gate, the running node, or the queue", () => {
  expect(runActivity(run)).toBe("awaiting approval: approve")
  const live = { ...run, status: "running", nodes: [node("plan", "running", [], { title: "Write the plan" }), node("review", "pending", ["plan"])] }
  expect(runActivity(live)).toBe("Write the plan")
  expect(runActivity({ ...live, nodes: [node("a", "running"), node("b", "starting")] })).toBe("a, b")
  expect(runActivity({ ...live, nodes: [node("a", "pending")] })).toBe("queued")
})

test("dialog waves group nodes by dependency depth and label statuses for people", () => {
  expect(waves(run).map((wave) => wave.map((n) => n.id))).toEqual([["plan"], ["review"], ["revise", "approve"], ["execute"]])
  expect(statusLabel("waiting_approval")).toBe("Waiting approval"); expect(statusLabel("waiting_input")).toBe("Waiting reply"); expect(statusLabel("completed")).toBe("Done"); expect(statusLabel("cancelled")).toBe("Cancelled")
})

test("light-mode contrast calibration deepens neon green and washed-out amber to WCAG AA >= 4.5 without mutating inputs", () => {
  const lightBg = RGBA.fromHex("#f5f5f5")
  const neonGreen = RGBA.fromHex("#00ff44")
  const brightAmber = RGBA.fromHex("#facc15")
  const originalGreenInts = neonGreen.toInts()
  const originalAmberInts = brightAmber.toInts()

  const lightTheme: DagTheme = {
    text: {
      base: RGBA.fromHex("#18181b"),
      muted: RGBA.fromHex("#52525b"),
      action: { primary: { base: RGBA.fromHex("#0055aa") } },
      feedback: {
        success: { base: neonGreen },
        warning: { base: brightAmber },
        error: { base: RGBA.fromHex("#dc2626") },
        info: { base: RGBA.fromHex("#0284c7") },
      },
    },
    background: { base: lightBg },
    border: { base: RGBA.fromHex("#d4d4d8") },
  }

  expect(contrastRatio(neonGreen, lightBg)).toBeLessThan(2)
  expect(contrastRatio(brightAmber, lightBg)).toBeLessThan(2)

  const calibrated = calibratedTheme(lightTheme, "light")
  const calmGreen = calibrated.text.feedback.success.base
  const calmAmber = calibrated.text.feedback.warning.base

  expect(neonGreen.toInts()).toEqual(originalGreenInts)
  expect(brightAmber.toInts()).toEqual(originalAmberInts)
  expect(contrastRatio(calmGreen, lightBg)).toBeGreaterThanOrEqual(4.5)
  expect(contrastRatio(calmAmber, lightBg)).toBeGreaterThanOrEqual(4.5)
  // Hue-preserving darkening: green stays green-dominant, amber stays warm red+green dominant.
  const [gr, gg, gb] = calmGreen.toInts()
  expect(gg).toBeGreaterThan(gr)
  expect(gg).toBeGreaterThan(gb)
  const [ar, ag, ab] = calmAmber.toInts()
  expect(ar).toBeGreaterThan(ab)
  expect(ag).toBeGreaterThan(ab)
  // Repeated calibration with the same theme/mode is memoized.
  expect(calibratedTheme(lightTheme, "light")).toBe(calibrated)
})

test("hue-scale calibration detects darker direction regardless of 100->900 or 900->100 ordering", () => {
  const lightBg = RGBA.fromHex("#ffffff")
  const greenScale = [
    RGBA.fromHex("#dcfce7"), // 100 (lightest)
    RGBA.fromHex("#bbf7d0"), // 200
    RGBA.fromHex("#86efac"), // 300
    RGBA.fromHex("#4ade80"), // 400 (base neon)
    RGBA.fromHex("#22c55e"), // 500
    RGBA.fromHex("#16a34a"), // 600
    RGBA.fromHex("#15803d"), // 700 (first >= 4.5 on white: 5.01:1)
    RGBA.fromHex("#166534"), // 800
    RGBA.fromHex("#14532d"), // 900 (darkest)
  ]
  const indexOf = (color: RGBA) => greenScale.findIndex((c) => c.equals(color))

  // Case A: increase() moves 100->900 (light-to-dark)
  const lightToDark: DagTheme = {
    text: {
      base: RGBA.fromHex("#111111"),
      muted: RGBA.fromHex("#666666"),
      action: { primary: { base: RGBA.fromHex("#0055aa") } },
      feedback: {
        success: { base: greenScale[3] },
        warning: { base: RGBA.fromHex("#92400e") },
        error: { base: RGBA.fromHex("#b91c1c") },
      },
    },
    background: { base: lightBg },
    increase: (c, d = 1) => {
      const i = indexOf(c)
      return i < 0 ? c : greenScale[Math.min(greenScale.length - 1, i + d)]
    },
    decrease: (c, d = 1) => {
      const i = indexOf(c)
      return i < 0 ? c : greenScale[Math.max(0, i - d)]
    },
  }
  const pickedA = calibrateColor(greenScale[3], lightToDark, "light")
  expect(pickedA.equals(greenScale[6])).toBe(true)
  expect(contrastRatio(pickedA, lightBg)).toBeGreaterThanOrEqual(4.5)

  // Case B: reversed scale where decrease() moves darker (like OpenCode v1-migrated themes where 100 is darkest, 900 is lightest)
  const darkToLight: DagTheme = {
    ...lightToDark,
    increase: (c, d = 1) => {
      const i = indexOf(c)
      return i < 0 ? c : greenScale[Math.max(0, i - d)]
    },
    decrease: (c, d = 1) => {
      const i = indexOf(c)
      return i < 0 ? c : greenScale[Math.min(greenScale.length - 1, i + d)]
    },
  }
  const pickedB = calibrateColor(greenScale[3], darkToLight, "light")
  expect(pickedB.equals(greenScale[6])).toBe(true)
  expect(contrastRatio(pickedB, lightBg)).toBeGreaterThanOrEqual(4.5)
})

test("dark theme keeps crisp balanced colors and lifts unreadable low-contrast colors", () => {
  const darkBg = RGBA.fromHex("#141417")
  const crispGreen = RGBA.fromHex("#4ade80")
  const dimGreen = RGBA.fromHex("#14331d")
  const darkTheme: DagTheme = {
    text: {
      base: RGBA.fromHex("#f4f4f5"),
      muted: RGBA.fromHex("#a1a1aa"),
      action: { primary: { base: RGBA.fromHex("#60a5fa") } },
      feedback: {
        success: { base: crispGreen },
        warning: { base: RGBA.fromHex("#fbbf24") },
        error: { base: RGBA.fromHex("#f87171") },
      },
    },
    background: { base: darkBg },
  }
  expect(statusColor("completed", darkTheme, "dark")).toBe(crispGreen)
  expect(contrastRatio(crispGreen, darkBg)).toBeGreaterThanOrEqual(4.5)

  const lifted = calibrateColor(dimGreen, darkTheme, "dark")
  expect(contrastRatio(lifted, darkBg)).toBeGreaterThanOrEqual(4.5)
  expect(relativeLuminance(lifted)).toBeGreaterThan(relativeLuminance(dimGreen))
})

test("cardBorderColor separates calm completed/pending cards from selected and attention cards", () => {
  const calibrated: DagTheme = {
    ...theme,
    background: { base: RGBA.fromHex("#ffffff") },
    border: { base: RGBA.fromHex("#cbd5e1") },
    text: {
      ...theme.text,
      feedback: {
        ...theme.text.feedback,
        info: { base: RGBA.fromHex("#0369a1") },
      },
    },
  }
  expect(cardBorderColor(node("done", "completed"), true, calibrated, "light")).toBe(calibrated.text.action.primary.base)
  expect(cardBorderColor(node("done", "completed"), false, calibrated, "light")).toBe(calibrated.border!.base)
  expect(cardBorderColor(node("reused", "reused"), false, calibrated, "light")).toBe(calibrated.border!.base)
  expect(cardBorderColor(node("skip", "skipped"), false, calibrated, "light")).toBe(calibrated.border!.base)
  expect(cardBorderColor(node("pend", "pending"), false, calibrated, "light")).toBe(calibrated.border!.base)
  expect(cardBorderColor(node("run", "running"), false, calibrated, "light")).toBe(calibrated.text.feedback.warning.base)
  expect(cardBorderColor(node("gate", "waiting_approval"), false, calibrated, "light")).toBe(calibrated.text.action.primary.base)
  expect(cardBorderColor(node("ask", "waiting_input"), false, calibrated, "light")).toBe(calibrated.text.feedback.info!.base)
  expect(cardBorderColor(node("fail", "failed"), false, calibrated, "light")).toBe(calibrated.text.feedback.error.base)
  expect(cardBorderColor(node("retry", "needs_retry"), false, calibrated, "light")).toBe(calibrated.text.feedback.warning.base)
  expect(cardBorderColor(node("intr", "interrupted"), false, calibrated, "light")).toBe(calibrated.text.feedback.warning.base)
  expect(
    cardBorderColor(
      node("perm", "completed", [], { hostPrompts: [{ kind: "permission", id: "p1", sessionID: "s1", directory: "/p", action: "bash", resources: ["ls"] }] }),
      false,
      calibrated,
      "light",
    ),
  ).toBe(calibrated.text.feedback.warning.base)
})

test("waiting_input glyph, color, ordering, activity, headline, and summary distinguish replies and host prompts", () => {
  const withInfo: DagTheme = {
    ...theme,
    text: { ...theme.text, feedback: { ...theme.text.feedback, info: { base: RGBA.fromHex("#0369a1") } } },
  }
  expect(statusGlyph("waiting_input")).toBe("?")
  expect(statusLabel("waiting_input")).toBe("Waiting reply")
  expect(statusColor("waiting_input", withInfo)).toBe(withInfo.text.feedback.info!.base)
  expect(statusColor("waiting_input", theme)).toBe(theme.text.action.primary.base)

  const askRun: DagViewRun = {
    runID: "r-ask",
    name: "feature-build",
    generation: 1,
    status: "paused",
    createdAt: 1_000,
    updatedAt: 11_000,
    nodes: [
      node("step1", "completed"),
      node("step2", "running", ["step1"]),
      node("ask", "waiting_input", ["step1"], {
        question: { id: "q1", text: "Choose target?\n1. SQLite\n2. Postgres", phase: "awaiting_answer", createdAt: 5_000 },
      }),
    ],
  }
  expect(orderNodes(askRun).map((n) => n.id)).toEqual(["ask", "step2", "step1"])
  expect(runActivity(askRun)).toBe("awaiting reply: ask")
  expect(runHeadline(askRun, 21_000)).toBe("waiting reply · 10s")
  expect(summarize([askRun]).text).toBe("Flow · 1 run · 1 waiting reply")
  expect(hasActionableRun(askRun)).toBe(true)

  const promptRun: DagViewRun = {
    runID: "r-prompt",
    name: "prompt-flow",
    generation: 1,
    status: "running",
    createdAt: 1_000,
    updatedAt: 6_000,
    nodes: [
      node("plan", "completed"),
      node("exec", "running", ["plan"], {
        hostPrompts: [{ kind: "permission", id: "req1", sessionID: "ses_1", directory: "/proj", action: "edit", resources: ["src/a.ts"] }],
      }),
    ],
  }
  expect(orderNodes(promptRun).map((n) => n.id)).toEqual(["exec", "plan"])
  expect(runActivity(promptRun)).toBe("awaiting 1 host prompt: exec")
  expect(runHeadline(promptRun, 11_000)).toBe("waiting prompt · 10s")
  expect(summarize([promptRun]).text).toBe("Flow · 1 run · 1 running · 1 host prompt")
  expect(hasActionableRun(promptRun)).toBe(true)
})

test("question parsing, phase labels, host form sync merge, and form field validation", () => {
  expect(parseQuestionOptions("Pick a database:\n1. SQLite\n2. PostgreSQL")).toEqual({
    body: "Pick a database:",
    options: ["SQLite", "PostgreSQL"],
  })
  expect(parseQuestionOptions("Single question without options?")).toEqual({
    body: "Single question without options?",
    options: [],
  })
  expect(questionPhaseLabel("awaiting_answer")).toBe("Awaiting reply")
  expect(questionPhaseLabel("answer_received", "user")).toBe("Answer recorded (user)")
  expect(questionPhaseLabel("resuming", "owner")).toBe("Resuming (owner)")
  expect(questionPhaseLabel("unresolved")).toBe("Delivery unresolved")

  const baseNode = node("exec", "running", [], {
    hostPrompts: [
      { kind: "permission", id: "perm1", sessionID: "s1", directory: "/p", action: "bash", resources: ["echo hi"] },
      { kind: "form", id: "old-form", sessionID: "s1", directory: "/p", title: "Stale" },
    ],
    promptSessions: [{ sessionID: "s1", directory: "/p" }, { sessionID: "s2", directory: "/p" }],
  })
  const synced = new Map([
    ["s1", []], // authoritative empty for s1 drops old-form while keeping perm1
    ["s2", [{ id: "new-form", title: "Auth token" }]],
  ])
  expect(mergeNodeHostPrompts(baseNode, synced)).toEqual([
    { kind: "permission", id: "perm1", sessionID: "s1", directory: "/p", action: "bash", resources: ["echo hi"] },
    { kind: "form", id: "new-form", sessionID: "s2", directory: "/p", title: "Auth token" },
  ])

  expect(isFormFieldVisible({ hidden: true }, {})).toBe(false)
  expect(isFormFieldVisible({ when: [{ key: "mode", op: "eq", value: "custom" }] }, { mode: "auto" })).toBe(false)
  expect(isFormFieldVisible({ when: [{ key: "mode", op: "eq", value: "custom" }] }, { mode: "custom" })).toBe(true)
  expect(validateFormFieldValue({ type: "integer", minimum: 1, maximum: 5 }, "3")).toEqual({ ok: true, value: 3 })
  expect(validateFormFieldValue({ type: "integer", minimum: 1, maximum: 5 }, "3.5").ok).toBe(false)
  expect(validateFormFieldValue({ type: "string", required: true }, "   ").ok).toBe(false)
})

test("host form conditions stay inactive when a referenced field is skipped", () => {
  const fieldB = { when: [{ key: "a", op: "eq", value: "yes" }] } as const
  const equal = { when: [{ key: "b", op: "eq", value: "x" }] } as const
  const notEqual = { when: [{ key: "b", op: "neq", value: "x" }] } as const
  const skipped = { a: "no" }
  expect(isFormFieldVisible(fieldB, skipped)).toBe(false)
  expect(isFormFieldVisible(equal, skipped)).toBe(false)
  expect(isFormFieldVisible(notEqual, skipped)).toBe(false)
  expect(isFormFieldVisible(notEqual, { a: "yes", b: undefined })).toBe(false)
  expect(isFormFieldVisible(notEqual, { a: "yes", b: "y" })).toBe(true)
  expect(isFormFieldVisible(notEqual, { a: "yes", b: "x" })).toBe(false)
  expect(isFormFieldVisible(notEqual, { a: "yes", b: [] })).toBe(true)
  expect(isFormFieldVisible(notEqual, { a: "yes", b: ["y"] })).toBe(true)
  expect(isFormFieldVisible(notEqual, { a: "yes", b: ["x", "y"] })).toBe(false)
})

test("host form submission omits blank optional numeric and constrained string fields", () => {
  const fields = [
    { key: "quantity", type: "number", required: false, raw: "" },
    { key: "weight", type: "number", raw: "   " },
    { key: "count", type: "integer", raw: "" },
    { key: "code", type: "string", minLength: 2, pattern: "^[A-Z]+$", raw: "" },
  ] as const
  const answer: Record<string, unknown> = { name: "kept" }
  for (const field of fields) {
    const checked = validateFormFieldValue(field, field.raw)
    expect(checked).toEqual({ ok: true, omit: true })
    if (checked.ok && !checked.omit) answer[field.key] = checked.value
  }
  expect(answer).toEqual({ name: "kept" })
})

test("host form keeps required and invalid numeric values from submitting", () => {
  for (const type of ["number", "integer"] as const) {
    for (const raw of ["", "   "]) {
      expect(validateFormFieldValue({ type, required: true }, raw)).toEqual({ ok: false, error: "A numeric value is required." })
    }
  }
  expect(validateFormFieldValue({ type: "number", required: false }, "abc")).toEqual({ ok: false, error: "Enter a finite number." })
})

test("sidebar footer, launcher routing, list ordering, and filtering", () => {
  expect(sidebarFooterLabel(7, ["ctrl+x d"])).toBe("All flows (7) · ctrl+x d")
  expect(sidebarFooterLabel(3, [])).toBe("All flows (3)")

  const finishedFlow: DagViewRun = { ...run, runID: "done-flow", status: "completed", updatedAt: 100, nodes: [node("w", "completed")] }
  const activeFlow: DagViewRun = { ...run, runID: "active-flow", status: "running", updatedAt: 50, nodes: [node("w", "running")] }
  const pausedFlow: DagViewRun = { ...run, runID: "paused-flow", status: "paused", updatedAt: 40, nodes: [node("g", "waiting_approval", [], { kind: "gate" })] }
  const callBatch: DagViewRun = { ...run, runID: "call-1", observed: true, status: "completed", updatedAt: 200, nodes: [node("c", "completed")] }

  expect(launcherTarget([])).toEqual({ kind: "empty" })
  expect(launcherTarget([finishedFlow, callBatch])).toEqual({ kind: "list" })
  expect(launcherTarget([finishedFlow, activeFlow])).toEqual({ kind: "details", runID: "active-flow" })
  expect(launcherTarget([activeFlow, pausedFlow])).toEqual({ kind: "details", runID: "paused-flow" })

  expect(orderRunsForList([finishedFlow, activeFlow, callBatch, pausedFlow]).map((r) => r.runID)).toEqual([
    "active-flow",
    "paused-flow",
    "call-1",
    "done-flow",
  ])
  expect(filterRuns([finishedFlow, callBatch], "all").map((r) => r.runID)).toEqual(["done-flow", "call-1"])
  expect(filterRuns([finishedFlow, callBatch], "flows").map((r) => r.runID)).toEqual(["done-flow"])
  expect(filterRuns([finishedFlow, callBatch], "calls").map((r) => r.runID)).toEqual(["call-1"])
  expect(nextRunListFilter(nextRunListFilter(nextRunListFilter("all")))).toBe("all")
})

test("a returning flow list retains its selection while loading and only defaults after data arrives", () => {
  const runs = [{ runID: "newest" }, { runID: "older" }]
  const duringLoad = runListSelection(undefined, "older")
  expect(duringLoad).toBe("older")
  expect(runListSelection(runs, duringLoad)).toBe("older")
  expect(runListSelection(runs, "filtered-out")).toBe("newest")
  expect(runListSelection([], "filtered-out")).toBeUndefined()
})

test("history counts unfiltered loaded runs and does not duplicate rows across cursor boundaries", () => {
  expect(runListHeading(200, 508)).toBe("All flows (200/508 loaded)")
  expect(runListHeading(400, 508, 0)).toBe("All flows (0 shown · 400/508 loaded)")
  const newest = { ...run, runID: "newest" }
  const older = { ...run, runID: "older" }
  expect(mergeRunPages([newest], [{ ...newest, status: "running" }, older])).toEqual([newest, older])
})

test("model summaries, card model lines, node chains, doing summary, and collapsible task text", () => {
  expect(shortModelId("openai/gpt-5.5")).toBe("gpt-5.5")
  expect(shortModelId("openrouter/anthropic/claude-sonnet-4")).toBe("anthropic/claude-sonnet-4")
  expect(shortModelId("gpt-5.5")).toBe("gpt-5.5")
  expect(shortModelId("")).toBe("")

  const richRun: DagViewRun = {
    ...run,
    status: "running",
    nodes: [
      node("plan", "completed", [], { agent: "prometheus", model: "openai/gpt-5.5" }),
      node("review", "running", ["plan"], { kind: "judge", title: "Review plan", agent: "momus", model: "anthropic/claude-sonnet-4" }),
      node("approve", "pending", ["review"], { kind: "gate", agent: "", model: "" }),
      node("exec", "pending", ["approve"], { agent: "sisyphus", model: "openai/gpt-5.5" }),
      node("exec2", "pending", ["exec"], { agent: "sisyphus", model: "openai/gpt-5.5" }),
    ],
  }
  expect(runModelPairs(richRun)).toEqual([
    "prometheus · gpt-5.5",
    "momus · claude-sonnet-4",
    "sisyphus · gpt-5.5",
  ])
  expect(runModelSummary(richRun, 80)).toBe("prometheus · gpt-5.5, momus · claude-sonnet-4, sisyphus · gpt-5.5")
  expect(runModelSummary(richRun, 35)).toBe("prometheus · gpt-5.5, +2")
  expect(nodeCardModelLine(richRun.nodes[1])).toBe("momus")
  expect(nodeCardModelLine(node("custom", "running", [], { model: "local/my-custom" }))).toBe("sisyphus")
  expect(nodeCardModelLine(node("empty", "running", [], { agent: "", model: "" }))).toBe("unassigned")
  expect(nodeCardModelLine(richRun.nodes[2])).toBe("human · gate")
  expect(runDoingSummary(richRun)).toBe("Running: review · Review plan")
  expect(runDoingSummary({ ...richRun, status: "failed", nodes: [node("exec", "failed", [], { title: "Run tests" })] })).toBe("Outcome: failed at exec · Run tests")

  expect(nodeModelChain(node("w", "running", [], { model: "p/next", fallbackModels: ["p/last"], failedModels: ["p/first"] }))).toEqual([
    { model: "p/first", state: "failed" }, { model: "p/next", state: "active" }, { model: "p/last", state: "pending" },
  ])
  for (const failedModels of [undefined, []]) {
    expect(nodeModelChain(node("w", "running", [], { fallbackModels: ["p/last"], failedModels }))).toEqual([])
  }
  const chain = nodeModelChain(node("w", "running", [], { model: "p/next#high", fallbackModels: ["openai/custom#high"], failedModels: ["proxy/claude-old"] }))
  expect(chain.map((step) => shortModelId(step.model))).toEqual(["claude-old", "next#high", "custom#high"])
  expect(nodeModelChain(node("w", "running", [], { model: "", failedModels: ["p/first"] }))).toEqual([{ model: "p/first", state: "failed" }])

  expect(defaultDetailTab(undefined)).toBe("task")
  expect(defaultDetailTab(node("running", "running", [], { task: "Build UI" }))).toBe("task")
  expect(defaultDetailTab(node("done", "completed", [], { task: "Build UI", result: '{"text":"Done"}' }))).toBe("result")

  const both = node("both", "completed", [], { task: "Do work", result: '{"text":"Finished"}' })
  const taskOnly = node("task", "running", [], { task: "Do work" })
  const resultOnly = node("result", "completed", [], { result: '{"text":"Finished"}' })
  const gateOnly = node("gate", "waiting_approval", [], { kind: "gate", prompt: "Approve?" })
  expect(resolveDetailTab(both, "result")).toBe("result")
  expect(resolveDetailTab(both, "task")).toBe("task")
  expect(resolveDetailTab(taskOnly, "result")).toBe("task")
  expect(resolveDetailTab(resultOnly, "task")).toBe("result")
  expect(resolveDetailTab(gateOnly, "result")).toBeUndefined()
  expect(resolveDetailTab(undefined, "result")).toBeUndefined()

  expect(nodeActionHint(gateOnly)).toEqual({ label: "a/r", tone: "primary" })
  expect(nodeActionHint(node("ask", "waiting_input", [], { question: { id: "q1", text: "Pick?", phase: "awaiting_answer", createdAt: 1 } }))).toEqual({ label: "i reply", tone: "info" })
  expect(nodeActionHint(node("perm", "running", [], { hostPrompts: [{ kind: "permission", id: "p1", sessionID: "s1", directory: "/p", action: "bash", resources: ["ls"] }] }))).toEqual({ label: "p prompt", tone: "warning" })
  expect(nodeActionHint(both)).toBeUndefined()
})

test("review nodes and run review summary surface pass, fail, running, pending, and missing verdicts cleanly", () => {
  const calibrated: DagTheme = {
    ...theme,
    background: { base: RGBA.fromHex("#ffffff") },
    border: { base: RGBA.fromHex("#cbd5e1") },
  }
  const failedReview = node("review", "completed", ["work"], { kind: "judge", review: { verdict: "fail", round: 2 } })
  const passedReview = node("review1", "completed", ["fix"], { kind: "judge", review: { verdict: "pass", round: 2 } })
  const noVerdictReview = node("review2", "completed", ["fix"], { kind: "judge", review: { round: 1 } })
  const runningReview = node("review3", "running", ["work"], { kind: "judge", review: { round: 2 } })
  const pendingReview = node("review4", "pending", ["work"], { kind: "judge", review: { round: 1 } })

  expect(describeNodeReview(failedReview)).toMatchObject({ label: "Review failed #2", detailLabel: "Review failed · round 2", glyph: "✗", tone: "error", attention: true })
  expect(nodeStatusLabel(failedReview)).toBe("Review failed #2")
  expect(nodeDetailStatusLabel(failedReview)).toBe("Review failed · round 2")
  expect(nodeDetailStatusLabel(failedReview, 3)).toBe("Review failed · round 2 of 3")
  expect(nodeDetailStatusLabel({ ...failedReview, review: { verdict: "pass" } }, 3)).toBe("Review passed")
  expect(nodeLiveGlyph(failedReview, 0)).toBe("✗")
  expect(nodeStatusColor(failedReview, calibrated, "light")).toBe(calibrated.text.feedback.error.base)
  expect(nodeLabelColor(failedReview, calibrated, "light")).toBe(calibrated.text.feedback.error.base)
  expect(cardBorderColor(failedReview, false, calibrated, "light")).toBe(calibrated.text.feedback.error.base)
  expect(borderTitle(nodeLiveGlyph(failedReview, 0), nodeStatusLabel(failedReview), 26, 1, nodeStatusFallbacks(failedReview))).toBe(" ✗ Review failed #2 ")

  expect(nodeStatusLabel(passedReview)).toBe("Review passed #2")
  expect(nodeStatusColor(passedReview, calibrated, "light")).toBe(calibrated.text.feedback.success.base)
  expect(cardBorderColor(passedReview, false, calibrated, "light")).toBe(calibrated.border!.base)

  expect(nodeStatusLabel(noVerdictReview)).toBe("Review: no verdict #1")
  expect(nodeLiveGlyph(noVerdictReview, 0)).toBe("!")
  expect(nodeStatusColor(noVerdictReview, calibrated, "light")).toBe(calibrated.text.feedback.warning.base)
  expect(cardBorderColor(noVerdictReview, false, calibrated, "light")).toBe(calibrated.text.feedback.warning.base)

  expect(nodeStatusLabel(runningReview)).toBe("Reviewing #2")
  expect(nodeStatusLabel(pendingReview)).toBe("Awaiting review #1")

  const completedWithFailedReview: DagViewRun = {
    ...run,
    status: "completed",
    reviewRounds: 3,
    nodes: [
      node("work", "completed"),
      node("review", "completed", ["work"], { kind: "judge", review: { verdict: "fail", round: 1 } }),
      node("work1", "completed", ["review"]),
      node("review1", "completed", ["work1"], { kind: "judge", review: { verdict: "fail", round: 2 } }),
      node("work2", "completed", ["review1"]),
      node("review2", "completed", ["work2"], { kind: "judge", review: { verdict: "fail", round: 3 } }),
      node("accept", "skipped", ["review2"], { kind: "gate" }),
    ],
  }
  expect(runReviewSummary(completedWithFailedReview)).toEqual({
    state: "failed",
    tone: "error",
    label: "Review failed 3/3",
    shortLabel: "review failed 3/3",
    round: 3,
    totalRounds: 3,
  })
  expect(runStatusGlyph(completedWithFailedReview)).toBe("✗")
  expect(runStatusColor(completedWithFailedReview, calibrated, "light")).toBe(calibrated.text.feedback.error.base)
  expect(runLabelColor(completedWithFailedReview, calibrated, "light")).toBe(calibrated.text.feedback.error.base)
  expect(runDoingSummary(completedWithFailedReview)).toBe("Outcome: completed · review failed 3/3 (7/7 settled)")
  expect(runDoingSummary({ ...completedWithFailedReview, status: "failed" })).toBe("Outcome: failed · review loop exhausted (3/3) (7/7 settled)")
  expect(runDoingSummary({ ...completedWithFailedReview, status: "failed", reviewRounds: 4 })).toBe("Outcome: failed · review failed 3/4 (7/7 settled)")

  const parallelReviews: DagViewRun = {
    ...run,
    status: "completed",
    nodes: [
      node("t1", "completed"),
      node("review-standards", "completed", ["t1"], { kind: "judge", review: { verdict: "pass" } }),
      node("review-spec", "completed", ["t1"], { kind: "judge", review: { verdict: "fail" } }),
    ],
  }
  expect(runReviewSummary(parallelReviews)).toMatchObject({ state: "failed", label: "Review failed", tone: "error" })
  expect(runDoingSummary({ ...parallelReviews, status: "failed" })).toBe("Outcome: failed · review failed (3/3 settled)")
  expect(runStatusGlyph(parallelReviews)).toBe("✗")
  expect(runReviewSummary({ ...run, nodes: [node("work", "completed")] })).toBeUndefined()
})

test("a continuation judge is not a review round and explains a stopped run", () => {
  const stopped: DagViewRun = { ...run, status: "failed", reviewRounds: 3, nodes: [
    node("work", "completed"),
    node("review", "completed", ["work"], { kind: "agent", review: { verdict: "fail", round: 1 } }),
    node("work1", "completed", ["review"]),
    node("review1", "completed", ["work1"], { kind: "agent", review: { verdict: "fail", round: 2 } }),
    node("review-judge", "completed", ["review1"], { kind: "judge" }),
    node("accept", "skipped", ["review1", "review-judge"], { kind: "gate" }),
  ] }
  expect(runReviewSummary(stopped)).toMatchObject({ state: "failed", label: "Review failed 2/3", round: 2, totalRounds: 3 })
  expect(runDoingSummary(stopped)).toBe("Outcome: failed · continuation judge stopped after round 2/3 (6/6 settled)")
  expect(runDoingSummary({ ...stopped, nodes: stopped.nodes.filter((node) => node.id !== "review-judge") })).toBe("Outcome: failed · review failed 2/3 (5/5 settled)")
})

test("a failed run with an unsettled sibling is not reported as an exhausted review loop", () => {
  const nodes = (sibling: string) => [
    node("work", "completed"),
    node("review", "completed", ["work"], { kind: "judge", review: { verdict: "fail", round: 1 } }),
    node("work1", "completed", ["review"]),
    node("review1", "completed", ["work1"], { kind: "judge", review: { verdict: "fail", round: 2 } }),
    node("work2", "completed", ["review1"]),
    node("review2", "completed", ["work2"], { kind: "judge", review: { verdict: "fail", round: 3 } }),
    node("side", sibling, ["work"]),
  ]
  const failed: DagViewRun = { ...run, status: "failed", reviewRounds: 3, nodes: nodes("interrupted") }
  expect(runReviewSummary(failed)).toMatchObject({ state: "failed", round: 3, totalRounds: 3 })
  expect(runDoingSummary(failed)).toBe("Outcome: failed (6/7 settled)")
  expect(runDoingSummary({ ...failed, nodes: nodes("blocked") })).toBe("Outcome: failed (6/7 settled)")
  // Once every node has settled, the same failed review at its last round is the loop running out of rounds.
  expect(runDoingSummary({ ...failed, nodes: nodes("completed") })).toBe("Outcome: failed · review loop exhausted (3/3) (7/7 settled)")
})

test("a passed parallel review cannot hide an execution failure in either node order", () => {
  const work = node("work", "completed")
  const passed = node("standards", "completed", [work.id], { kind: "judge", review: { verdict: "pass", round: 1 } })
  const failed = node("spec", "failed", [work.id], { kind: "judge", review: { round: 1 } })
  for (const wave of [[passed, failed], [failed, passed]]) {
    expect(runReviewSummary({ ...run, nodes: [work, ...wave], reviewRounds: 3 })).toMatchObject({
      state: "error", label: "Review failed 1/3", tone: "error", round: 1,
    })
  }
})

test("a review waiting for an answer is waiting, not an error", () => {
  const waiting = { ...run, nodes: [node("work", "completed"), node("review", "waiting_input", ["work"], { kind: "judge", review: { round: 1 } })] }
  expect(runReviewSummary(waiting)).toMatchObject({ state: "running", tone: "warning", label: "Review: waiting reply round 1", round: 1 })
})

test("the run's review summary follows the review furthest downstream, not the highest round number", () => {
  const grown: DagViewRun = { ...run, status: "completed", reviewRounds: 3, nodes: [
    node("work", "completed"),
    node("review", "completed", ["work"], { kind: "judge", review: { verdict: "pass", round: 1 } }),
    node("review2", "completed", ["work"], { kind: "judge", review: { verdict: "fail", round: 3 } }),
    node("work1", "completed", ["review2"]),
    node("review1", "completed", ["work1"], { kind: "judge", review: { verdict: "pass", round: 2 } }),
  ] }
  expect(runReviewSummary(grown)).toMatchObject({ state: "passed", round: 2 })
})

test("fallback chain keeps failed attempts ordered, identifies rescue and deduplicates remaining models", () => {
  for (const status of ["completed", "reused", "running", "starting"]) {
    expect(nodeModelChain(node("w", status, [], { model: "p/current", failedModels: ["p/first"], fallbackModels: ["p/first#default", "p/current#default", "p/next", "p/next#default"], rescued: true }))).toEqual([
      { model: "p/first", state: "failed" }, { model: "p/current", state: status === "completed" || status === "reused" ? "completed" : "active", rescued: true }, { model: "p/next", state: "pending" },
    ])
  }
  expect(nodeModelChain(node("w", "failed", [], { model: "p/last#default", failedModels: ["p/first", "p/last"], fallbackModels: ["p/last"] }))).toEqual([
    { model: "p/first", state: "failed" }, { model: "p/last", state: "failed" },
  ])
  expect(nodeModelChain(node("w", "running", [], { model: "p/owner", rescued: true }))).toEqual([{ model: "p/owner", state: "active", rescued: true }])
  expect(nodeModelChain(node("w", "running", [], { model: "p/first", failedModels: ["p/first"] }))).toEqual([
    { model: "p/first", state: "failed" }, { model: "p/first", state: "active" },
  ])
})

test("session reuse and receipt formatters stay silent when absent or clean without checks, and summarize switches/evidence cleanly", () => {
  expect(nodeSessionReuseLabel(node("work", "completed"))).toBeUndefined()
  expect(nodeSessionReuseLabel(node("fix", "running", [], { sessionReuseFallback: "context_budget_exceeded" }))).toBe("fresh (context_budget_exceeded)")
  expect(nodeSessionReuseLabel(node("fix", "running", ["work"], {
    sessionReusedFrom: { nodeID: "work" },
  }))).toBe("reused from work")
  expect(nodeSessionReuseLabel(node("fix", "running", ["work"], {
    sessionReusedFrom: { nodeID: "work", switchedModel: { from: "openai/gpt-5.4", to: "openai/gpt-5.5" } },
  }))).toBe("reused from work · gpt-5.4 → gpt-5.5")
  expect(nodeSessionReuseLabel(node("review", "running", ["work"], {
    sessionReusedFrom: { nodeID: "work", movedDirectory: { from: `${homedir()}/repo`, to: "/workspace/home" } },
  }))).toBe("reused from work · moved ~/repo → /workspace/home")
  expect(nodeSessionReuseLabel(node("fix", "running", ["work"], {
    sessionReusedFrom: {
      nodeID: "work",
      switchedAgent: { from: "quick", to: "deep-high" },
      switchedModel: { from: "openai/gpt-5.4", to: "anthropic/claude-opus-4" },
    },
  }))).toBe("reused from work · quick → deep-high · gpt-5.4 → claude-opus-4")

  expect(nodeReceiptDisplay(node("work", "completed"))).toBeUndefined()
  expect(nodeReceiptSummary(node("work", "completed"))).toBeUndefined()
  expect(nodeReceiptDisplay(node("work", "completed", [], {
    receipt: { status: "clean", checksPassed: [] },
  }))).toBeUndefined()
  expect(nodeReceiptDisplay(node("work", "completed", [], {
    receipt: { status: "verified", checksPassed: [] },
  }))).toBeUndefined()
  expect(nodeReceiptDisplay(node("work", "completed", [], {
    receipt: { status: "clean", checksPassed: ["test"] },
  }))).toEqual({ pills: [{ tone: "success", icon: "check-circle", text: "test" }] })
  expect(nodeReceiptSummary(node("work", "completed", [], {
    receipt: { status: "clean", checksPassed: ["test"] },
  }))).toEqual({ text: "✓ test", tone: "success" })
  expect(nodeReceiptDisplay(node("work", "completed", [], {
    receipt: { status: "verified", checksPassed: ["test", "typecheck"], nudges: 2 },
  }))).toEqual({ pills: [{ tone: "success", icon: "check-circle", text: "test · typecheck" }] })
  expect(nodeReceiptSummary(node("work", "completed", [], {
    receipt: { status: "verified", checksPassed: ["test", "typecheck"], nudges: 2 },
  }))).toEqual({ text: "✓ test · typecheck", tone: "success" })
  expect(nodeReceiptDisplay(node("work", "completed", [], {
    receipt: { status: "unverified", checksPassed: [], unverifiedClaims: ["test"] },
  }))).toEqual({ pills: [{ tone: "warning", icon: "help", text: "missing test" }] })
  expect(nodeReceiptDisplay(node("work", "completed", [], {
    receipt: { status: "unverified", checksPassed: [], unresolvedVerifyIssues: 1 },
  }))).toEqual({ pills: [{ tone: "warning", icon: "warn", text: "1 verify issue" }] })
  expect(nodeReceiptDisplay(node("work", "completed", [], {
    receipt: {
      status: "unverified",
      checksPassed: ["test", "typecheck"],
      unresolvedVerifyIssues: 3,
      unresolvedVerifyDetails: [{ checker: "eslint", kind: "failed", count: 3 }],
      nudges: 1,
    },
  }))).toEqual({
    pills: [
      { tone: "success", icon: "check-circle", text: "test · typecheck" },
      { tone: "warning", icon: "wrench", text: "eslint failed (3)" },
    ],
    rechecked: "rechecked",
  })
  expect(nodeReceiptDisplay(node("work", "completed", [], {
    receipt: {
      status: "unverified",
      checksPassed: ["lint"],
      unverifiedClaims: ["test", "build"],
      unresolvedVerifyIssues: 2,
      unresolvedVerifyDetails: [
        { checker: "tsc", kind: "issues", count: 2 },
        { checker: "eslint", kind: "failed", count: 1 },
      ],
      nudges: 2,
    },
  }))).toEqual({
    pills: [
      { tone: "success", icon: "check-circle", text: "lint" },
      { tone: "warning", icon: "help", text: "missing test, build" },
      { tone: "warning", icon: "warn", text: "2 tsc issues" },
      { tone: "warning", icon: "wrench", text: "eslint failed" },
    ],
    rechecked: "rechecked ×2",
  })
  expect(nodeReceiptSummary(node("work", "completed", [], {
    receipt: { status: "unverified", checksPassed: ["lint"], unverifiedClaims: ["test", "build"], unresolvedVerifyIssues: 3, nudges: 1 },
  }))).toEqual({ text: "✓ lint · ⚠ missing test, build · ⚠ 3 verify issues · ↻ rechecked", tone: "warning" })
  expect(nodeReceiptDisplay(node("work", "completed", [], {
    receipt: { status: "unverified", checksPassed: [] },
  }))).toEqual({ pills: [{ tone: "warning", icon: "warn", text: "unverified" }] })

  for (const mode of ["light", "dark"] as const) {
    const metaBg = detailMetaBackdrop(theme, mode)
    const metaTheme = { ...theme, background: { base: metaBg } }
    for (const tone of ["success", "warning"] as const) {
      const pill = capsuleColors(metaTheme, mode, tone)
      expect(contrastRatio(pill.bg, metaBg)).toBeGreaterThanOrEqual(1.08)
      expect(contrastRatio(pill.fg, pill.bg)).toBeGreaterThanOrEqual(4.5)
    }
  }
})
