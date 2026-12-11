import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import type { Context } from "@opencode/plugin/tui/context"
import { ImageRenderable, RGBA, measureEditText, type Renderable } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities, MouseButtons } from "@opentui/core/testing"
import { render } from "@opentui/solid"
import { createSignal } from "solid-js"
import { SidebarView } from "../../src/tui/sidebar"
import { contrastRatio, sidebarCardBorderColor, type DagViewRun, type ThemeMode } from "../../src/tui/view"

for (const key of ["TMUX", "STY", "TERM_PROGRAM", "WEZTERM_EXECUTABLE", "KITTY_WINDOW_ID", "GHOSTTY_RESOURCES_DIR"]) delete process.env[key]
const setup = await createTestRenderer({ width: 60, height: 45 })
const { renderer } = setup
const [width, setWidth] = createSignal(38)
const [mode, setMode] = createSignal<ThemeMode>("dark")
const theme = () => ({
  background: { base: RGBA.fromHex(mode() === "dark" ? "#141414" : "#f2f2f2") },
  border: { base: RGBA.fromHex("#777777") },
  text: { base: RGBA.fromHex(mode() === "dark" ? "#eeeeee" : "#202020"), muted: RGBA.fromHex("#888888"),
    action: { primary: { base: RGBA.fromHex("#5588cc") } },
    feedback: { info: { base: RGBA.fromHex("#2288cc") }, success: { base: RGBA.fromHex("#339966") }, warning: { base: RGBA.fromHex("#bb9922") }, error: { base: RGBA.fromHex("#dd4444") } } },
})
const context = { renderer, get themeMode() { return mode() }, keymap: { shortcuts: () => ["ctrl+x d"] } } as Context
const worker = { kind: "agent", agent: "quick", model: "openai/gpt-6-astra", status: "running", attempt: 1, dependsOn: [], worktree: true, branch: "fix/sidebar", reference: "app" }
const live: DagViewRun = { runID: "live", name: "**Capsule** cards", status: "running", generation: 1, createdAt: 1000, updatedAt: 11000, reviewRounds: 3,
  nodes: Array.from({ length: 6 }, (_, index) => ({ ...worker, id: `node-${index}`, title: `Task ${index}`, ...(index === 2 ? { review: { round: 1 }, kind: "judge" } : {}) })) }
const recent: DagViewRun = { ...live, runID: "recent", observed: true, observedBatch: { kind: "request", id: "msg-12345678" }, status: "completed", updatedAt: 246000, nodes: [
  { ...worker, id: "done", title: "Inspect API", status: "completed" },
  { ...worker, id: "review", title: "Review migrations", status: "completed", kind: "judge", model: "anthropic/claude-fable", review: { round: 2, verdict: "pass" } },
] }
const [runs, setRuns] = createSignal([live, recent])
const clicks: unknown[] = []
let lists = 0
const samples: string[] = []
const descendants = (root: Renderable): Renderable[] => root.getChildren().flatMap((child) => [child, ...descendants(child)])
const screen = () => setup.captureCharFrame()
const row = (text: string) => screen().split("\n").findIndex((line) => line.includes(text))
try {
  await render(() => <box width={width()} backgroundColor={theme().background.base}>
    <SidebarView context={context} theme={theme()} runs={runs()} total={6} status="ready" now={135000} open={(...target) => clicks.push(target)} openList={() => { lists++ }} />
  </box>, renderer)
  Object.defineProperty(renderer, "resolution", { configurable: true, get: () => ({ width: renderer.terminalWidth * 20, height: renderer.terminalHeight * 44 }) })
  for (const protocol of ["plain", "tmux", "kitty", "sixel"] as const) for (const nextMode of ["dark", "light"] as const) for (const nextWidth of [34, 38, 44]) {
    renderer.emit("capabilities", setRendererCapabilities(renderer, { terminal: { name: protocol === "plain" ? "unknown" : "WezTerm" }, multiplexer: protocol === "tmux" ? "tmux" : undefined, kitty_graphics: protocol === "kitty", sixel: protocol === "sixel" }))
    setMode(nextMode); setWidth(nextWidth)
    await setup.mockMouse.moveTo(55, 44)
    await setup.flush()
    assert.match(screen(), /▼ Iolaus/)
    assert.match(screen(), /╭─+╮/)
    assert.doesNotMatch(screen(), /╌|╎|Flow ·|Calls ·|12345678|done in/)
    assert.match(screen(), /Capsule cards/)
    assert.match(screen(), /2m 14s/)
    assert.match(screen(), /⎇ fix\/sidebar/)
    assert.match(screen(), /@app/)
    assert.match(screen(), /Reviewing 1\/3/)
    assert.match(screen(), /\+2 more/)
    assert.match(screen(), /RECENT ─/)
    assert.match(screen(), /Inspect API/)
    assert.match(screen(), /4m 5s/)
    assert.match(screen(), /rev/)
    assert.match(screen(), /All flows 6 +ctrl\+x d ›/)
    const card = renderer.root.findDescendantById("sidebar-recent-recent")!
    assert.equal(card.height, 2)
    for (const line of screen().split("\n")) assert.ok(measureEditText(line.trimEnd(), { widthMethod: renderer.widthMethod }) <= nextWidth, `${nextWidth}: ${line}`)
    for (const child of descendants(card)) assert.ok(child.x >= card.x && child.x + child.width <= card.x + card.width, `recent overflow ${child.id}: ${child.x}+${child.width}`)
    const border = setup.captureSpans().lines[row("╭")].spans.find((span) => span.text.includes("╭"))!
    assert.deepEqual(border.fg.toInts(), theme().border.base.toInts())
    const images = descendants(renderer.root).filter((child): child is ImageRenderable => child instanceof ImageRenderable)
    if (protocol === "plain" || protocol === "tmux") {
      assert.equal(images.length, 0)
      assert.match(screen(), /◈ Flow/)
      assert.match(screen(), /↳ Calls/)
      assert.match(screen(), /▶ 0\/6/)
      assert.match(screen(), /2\/2/)
    } else {
      assert.ok(images.length >= 9)
      for (const image of images) {
        await image.loadPromise
        assert.equal(image.effectiveProtocol, protocol)
        assert.equal(image.image!.info().hasAlpha, false)
        assert.ok(image.x + image.width <= nextWidth)
      }
      const recentBg = setup.captureSpans().lines[row("Inspect API")].spans.find((span) => span.text.includes("Inspect"))!.bg
      for (const image of descendants(card).filter((child): child is ImageRenderable => child instanceof ImageRenderable)) assert.deepEqual([...image.image!.raw().data.slice(0, 4)], recentBg.toInts())
    }
    const idle = setup.captureSpans().lines[row("Inspect API")].spans.find((span) => span.text.includes("Inspect"))!.bg
    await setup.mockMouse.moveTo(card.x + 2, card.y)
    await setup.flush()
    const hovered = setup.captureSpans().lines[row("Inspect API")].spans.find((span) => span.text.includes("Inspect"))!
    assert.ok(contrastRatio(hovered.bg, idle) >= 1.05)
    assert.ok(contrastRatio(hovered.fg, hovered.bg) >= 4.5)
    for (const line of setup.captureSpans().lines.slice(card.y, card.y + 2)) for (const span of line.spans) {
      if (span.text.trim() && !/[\uE0B6\uE0B4\u2580-\u259f]/.test(span.text)) assert.ok(contrastRatio(span.fg, span.bg) >= 4.5, `${span.text}: ${contrastRatio(span.fg, span.bg)}`)
    }
    samples.push(`${protocol} ${nextMode} ${nextWidth}\n${screen().trimEnd()}`)
  }
  renderer.emit("capabilities", setRendererCapabilities(renderer, { multiplexer: "tmux" }))
  setWidth(44)
  await setup.flush()
  await setup.mockMouse.click(4, 0, MouseButtons.RIGHT)
  assert.match(screen(), /▼ Iolaus/)
  await setup.mockMouse.click(40, 0)
  await setup.flush()
  assert.match(screen(), /▶ Iolaus \(1 running · 6\)/)
  assert.doesNotMatch(screen(), /RECENT|All flows|Capsule cards/)
  await setup.mockMouse.click(4, 0)
  await setup.flush()
  await setup.mockMouse.click(8, row("Task 0"))
  assert.deepEqual(clicks.pop(), ["live", "node-0"])
  await setup.mockMouse.click(6, row("+2 more"))
  assert.deepEqual(clicks.pop(), ["live"])
  await setup.mockMouse.click(6, row("Inspect API"))
  assert.deepEqual(clicks.pop(), ["recent"])
  await setup.mockMouse.click(6, row("All flows"))
  assert.equal(lists, 1)
  for (const status of ["waiting_approval", "waiting_input", "host_prompt"] as const) {
    const next = { ...live, status: "paused", nodes: [{ ...worker, id: "attention", title: "Attention", kind: status === "waiting_approval" ? "gate" : "agent", status: status === "host_prompt" ? "running" : status,
      ...(status === "host_prompt" ? { hostPrompts: [{ kind: "form" as const, id: "prompt", sessionID: "child", directory: "/qa", title: "Choose" }] } : {}) }] }
    setRuns([next, recent])
    await setup.flush()
    const border = setup.captureSpans().lines[row("╭")].spans.find((span) => span.text.includes("╭"))!
    assert.deepEqual(border.fg.toInts(), sidebarCardBorderColor(next, theme(), mode()).toInts())
    assert.doesNotMatch(screen(), /\[object Object\]/)
    if (status === "waiting_approval") assert.match(screen(), /⏸ ◇ Attention +a\/r(?! ◇)/)
    if (status === "host_prompt") assert.match(screen(), /Attention +p prompt/)
    await setup.mockMouse.click(4, 0)
    await setup.flush()
    assert.match(screen(), /▶ Iolaus \(1 waiting · 6\)/)
    await setup.mockMouse.click(4, 0)
    await setup.flush()
  }
  setRuns([live, { ...recent, nodes: recent.nodes.map((node) => node.review ? { ...node, review: { round: 2, verdict: "fail" } } : node) }])
  await setup.flush()
  assert.match(screen(), /review failed 2\/3/)
  const failedTitle = setup.captureSpans().lines[row("Inspect API")].spans.find((span) => span.text.includes("Inspect"))!
  assert.ok(contrastRatio(failedTitle.fg, failedTitle.bg) >= 4.5)
  for (const nextWidth of [34, 38, 44]) {
    setWidth(nextWidth)
    setRuns([{ ...live, name: "数据库迁移".repeat(20), nodes: live.nodes.map((node) => ({ ...node, title: "检查数据库".repeat(20) })) }, recent])
    renderer.emit("capabilities", setRendererCapabilities(renderer, { terminal: { name: "WezTerm" }, kitty_graphics: true }))
    await setup.flush()
    for (const image of descendants(renderer.root).filter((child): child is ImageRenderable => child instanceof ImageRenderable)) image.onError?.(new Error("QA image failure"))
    await setup.flush()
    assert.match(screen(), /◈ Flow/)
    assert.match(screen(), /↳ Calls/)
    assert.match(screen(), /2m 14s/)
    for (const line of screen().split("\n")) assert.ok(measureEditText(line.trimEnd(), { widthMethod: renderer.widthMethod }) <= nextWidth)
  }
  const evidence = process.env.IOLAUS_QA_SIDEBAR_EVIDENCE
  if (evidence) { mkdirSync(evidence, { recursive: true }); writeFileSync(`${evidence}/renderer-samples.txt`, samples.join("\n")) }
  console.log("SIDEBAR_RENDER_PASS: 24 dark/light 34/38/44 plain/tmux/Kitty/Sixel cases; collapse, attention, worktree, cap, recent, contrast and navigation")
} finally {
  await setup.dispose()
}
