import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import type { Context } from "@opencode/plugin/tui/context"
import { ImageRenderable, RGBA, measureEditText, type Renderable } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities } from "@opentui/core/testing"
import { render } from "@opentui/solid"
import { Show, createMemo, createSignal } from "solid-js"
import { ComposerLine } from "../../src/tui/composer-line"
import { RunHeader, measureRunHeader } from "../../src/tui/run-header"
import { Progress } from "../../src/tui/progress"
import { AllFlowsBack } from "../../src/tui/list-chrome"
import { InlineMarkdownText } from "../../src/tui/inline-markdown.tsx"
import { capsuleVerticalBounds } from "../../src/tui/capsule-raster"
import { runDialogAlertColor, runDoingSummaryParts, showRunDoingSummary, type DagViewRun, type ThemeMode } from "../../src/tui/view"

for (const key of ["TMUX", "STY", "TERM_PROGRAM", "WEZTERM_EXECUTABLE", "KITTY_WINDOW_ID", "GHOSTTY_RESOURCES_DIR"]) delete process.env[key]
const setup = await createTestRenderer({ width: 180, height: 12 })
const { renderer } = setup
const [width, setWidth] = createSignal(170)
const [mode, setMode] = createSignal<ThemeMode>("dark")
const theme = () => ({
  background: { base: RGBA.fromHex(mode() === "dark" ? "#121212" : "#ffffff") },
  text: {
    base: RGBA.fromHex(mode() === "dark" ? "#eeeeee" : "#202020"),
    muted: RGBA.fromHex(mode() === "dark" ? "#aaaaaa" : "#666666"), faint: RGBA.fromHex("#888888"),
    action: { primary: { base: RGBA.fromHex("#5588cc") } },
    feedback: { success: { base: RGBA.fromHex("#339966") }, warning: { base: RGBA.fromHex("#bb9922") }, error: { base: RGBA.fromHex("#dd4444") } },
  },
})
const context = { renderer, get themeMode() { return mode() }, get theme() { return theme() } } as Context
const agent = { kind: "agent", agent: "quick", model: "openai/gpt-5.5", status: "completed", dependsOn: [], attempt: 1, worktree: true, branch: "iolaus/12345678-a", reference: "repo-a" }
const shared: DagViewRun = {
  runID: "header", name: "Shared worktree header", status: "paused", generation: 1, createdAt: 1000, updatedAt: 11000,
  nodes: ["first", "second", "third"].map((id) => ({ ...agent, id })),
}
shared.nodes.push({ ...agent, id: "review", kind: "judge", review: {} }, { ...agent, id: "accept", kind: "gate", status: "waiting_approval" })
const [run, setRun] = createSignal(shared)
const layout = createMemo(() => measureRunHeader(run(), width(), 31000, (text) => measureEditText(text, { widthMethod: renderer.widthMethod })))
const evidence = process.env.IOLAUS_QA_CHROME_EVIDENCE
const samples: string[] = []
try {
  await render(() => <box width={width()} backgroundColor={theme().background.base}>
    <box flexDirection="row" justifyContent="space-between"><AllFlowsBack context={context} theme={theme()} onBack={() => {}} /><text>✕</text></box>
    <RunHeader run={run()} context={context} theme={theme()} now={31000} layout={layout()} />
    <Show when={showRunDoingSummary(run())}><InlineMarkdownText theme={theme()} mode={mode()} semantic fg={runDialogAlertColor(run(), theme(), mode())} parts={runDoingSummaryParts(run())} /></Show>
    <text>BODY</text>
    <ComposerLine run={run()} context={context} theme={theme()} now={31000} width={width()} onOpen={() => {}} />
    <Progress run={run()} context={context} theme={theme()} />
  </box>, renderer)
  for (const nextMode of ["dark", "light"] as const) for (const nextWidth of [180, 170, 74, 66, 62]) {
    setMode(nextMode)
    setWidth(nextWidth)
    await setup.flush()
    await setup.renderOnce()
    const screen = setup.captureCharFrame()
    const lines = screen.split("\n")
    const metadataRow = nextWidth >= 170 ? 1 : 2
    assert.match(lines[0], /‹ All flows +✕/)
    assert.match(lines[1], /⏸ Shared worktree header/)
    assert.match(lines[metadataRow], /━━━━━━ 4\/5 · waiting approval · 20s · Review: no verdict/)
    assert.equal(lines[metadataRow].includes("⎇"), nextWidth >= 74)
    if (nextWidth >= 170) {
      assert.match(lines[1], /Shared worktree header {2}━━━━━━/)
      assert.match(lines[1], /@repo-a +⎇ iolaus\/12345678-a/)
      assert.equal(lines[1].indexOf("@repo-a"), nextWidth - layout().capsuleWidth + 1)
      assert.equal(measureEditText(lines[1].trimEnd(), { widthMethod: renderer.widthMethod }), nextWidth - 1)
    }
    if (nextWidth === 74) assert.equal(measureEditText(lines[2].trimEnd(), { widthMethod: renderer.widthMethod }), nextWidth - 1)
    assert.match(lines[metadataRow + 1], /Awaiting approval: accept/)
    assert.equal(lines[metadataRow + 2].trim(), "BODY")
    assert.match(lines[metadataRow + 4], /━━━━━━━━━━━━ 4\/5/)
    assert.doesNotMatch(screen, /Flow ·|running ·|ctrl\+x d|quick · gpt/)
    for (const line of lines) assert.ok(measureEditText(line.trimEnd(), { widthMethod: renderer.widthMethod }) <= nextWidth, JSON.stringify({ nextWidth, line }))
    samples.push(`${nextMode} ${nextWidth}\n${screen}`)
  }
  const live = { ...shared, name: "Migration", status: "running", nodes: [{ ...agent, id: "migrate", title: "Migrate PC + Mobile", status: "running" }] }
  setRun(live)
  setWidth(150)
  await setup.flush()
  const lines = setup.captureCharFrame().split("\n")
  assert.match(lines[1], /Migration {2}━━━━━━ 0\/1 · 30s/)
  assert.equal(lines[2].trim(), "BODY")
  assert.match(lines[3], /◈ Flow +Migration +▶ 0\/1 +Migrate PC \+ Mobile/)
  assert.match(lines[3], /@repo-a +⎇ iolaus\/12345678-a +30s/)
  assert.doesNotMatch(lines[3], /migrate ·|running|Flow ·|━|ctrl\+x d/)
  const spans = setup.captureSpans().lines[3].spans
  const color = (text: string) => spans.find((span) => span.text.includes(text))!.fg.toInts()
  assert.deepEqual(color("Migration"), theme().text.base.toInts())
  assert.deepEqual(color("Migrate PC"), theme().text.muted.toInts())
  assert.notDeepEqual(color("0/1"), theme().text.muted.toInts())
  assert.deepEqual(color("30s"), theme().text.muted.toInts())
  const reviewing = { ...live, generation: 2, reviewRounds: 3, nodes: [
    { ...live.nodes[0], status: "completed" },
    { ...agent, id: "review", kind: "judge", status: "pending", review: { round: 1 } },
  ] }
  setRun(reviewing)
  await setup.flush()
  const pendingHeader = setup.captureCharFrame().split("\n")
  assert.match(pendingHeader[1], /━━━━━━ 1\/2 · gen 2 · 30s/)
  assert.doesNotMatch(pendingHeader[1], /Awaiting review/)
  assert.equal(pendingHeader[2].trim(), "BODY")
  setRun({ ...reviewing, nodes: [reviewing.nodes[0], { ...reviewing.nodes[1], status: "running" }] })
  await setup.flush()
  assert.match(setup.captureCharFrame().split("\n")[1], /Reviewing 1\/3/)
  assert.equal(setup.captureCharFrame().split("\n")[2].trim(), "BODY")
  setRun({ ...reviewing, status: "completed", nodes: [reviewing.nodes[0], { ...reviewing.nodes[1], status: "completed", review: { round: 1, verdict: "pass" } }] })
  await setup.flush()
  assert.match(setup.captureCharFrame().split("\n")[1], /Review passed 1\/3/)
  assert.equal(setup.captureCharFrame().split("\n")[2].trim(), "BODY")
  for (const nextWidth of [70, 62, 40]) {
    setWidth(nextWidth)
    setRun({ ...live, name: "Migration ".repeat(12) })
    await setup.flush()
    const screen = setup.captureCharFrame()
    const composer = screen.split("\n").find((line) => line.includes("▶ 0/1"))!
    assert.ok(composer, screen)
    assert.match(composer, /30s\s*$/)
    assert.doesNotMatch(composer, /⎇|@repo/)
  }
  setWidth(150)
  setRun({ ...live, observed: true, observedBatch: { kind: "request", id: "message-12345678" } })
  await setup.flush()
  assert.match(setup.captureCharFrame().split("\n")[1], /Calls · request 12345678 {2}━━━━━━/)
  samples.push(`Calls 150\n${setup.captureCharFrame()}`)
  for (const rounded of [true, false]) for (const nextMode of ["light", "dark"] as const) for (const observed of [true, false]) for (const nextWidth of [180, 150, 94, 88, 70, 62, 40]) {
    renderer.emit("capabilities", setRendererCapabilities(renderer, rounded ? { terminal: { name: "WezTerm" } } : { terminal: { name: "kitty" }, multiplexer: "tmux" }))
    setMode(nextMode)
    setWidth(nextWidth)
    setRun({ ...live, observed, name: "Migration ".repeat(12), nodes: [{ ...live.nodes[0], title: "Migrate PC + Mobile" }] })
    await setup.flush()
    const screen = setup.captureCharFrame()
    const composer = screen.split("\n").find((line) => line.includes("▶ 0/1"))!
    assert.ok(composer, screen)
    assert.match(composer, /30s\s*$/)
    assert.ok(measureEditText(composer.trimEnd(), { widthMethod: renderer.widthMethod }) <= nextWidth)
    assert.equal(composer.includes("\uE0B6"), rounded)
    assert.match(composer, observed ? /↳ Calls/ : /◈ Flow/)
    if (observed && nextWidth >= 62) assert.equal(composer.match(/Migrate PC \+ Mobile/g)?.length, 1)
    if (nextWidth < 88) assert.doesNotMatch(composer, /⎇|@repo/)
    samples.push(`C2 ${nextMode} ${nextWidth} ${observed ? "Calls" : "Flow"} ${rounded ? "rounded" : "flat"}\n${composer}`)
  }
  for (const title of ["Migration", "数据库迁移", "Migration ".repeat(12).trimEnd()]) for (const nextWidth of [120, 170]) {
    setWidth(nextWidth)
    setRun({ ...live, name: title })
    await setup.flush()
    const header = setup.captureCharFrame().split("\n")[1]
    const measured = measureEditText(`${header.slice(0, header.indexOf("━━━━━━")).trimEnd()}`, { widthMethod: renderer.widthMethod })
    assert.equal(measureEditText(header.slice(0, header.indexOf("━━━━━━")), { widthMethod: renderer.widthMethod }) - measured, 2, JSON.stringify({ title, nextWidth, header, layout: layout() }))
    assert.equal(measured, layout().titleWidth)
    assert.ok(measureEditText(header.trimEnd(), { widthMethod: renderer.widthMethod }) <= nextWidth)
    samples.push(`title ${nextWidth}\n${header}`)
  }
  setWidth(150)
  setRun({ ...live, status: "paused", nodes: [{ ...agent, id: "approve", title: "Approve the plan", status: "waiting_approval", kind: "gate" }] })
  await setup.flush()
  const waiting = setup.captureCharFrame().split("\n").find((line) => line.includes("awaiting approval:"))!
  assert.match(waiting, /awaiting approval: Approve the plan/)
  const waitingSpans = setup.captureSpans().lines.find((line) => line.spans.some((span) => span.text.includes("awaiting approval:")))!.spans
  const activity = waitingSpans.find((span) => span.text.includes("awaiting approval:"))!
  const glyph = waitingSpans.find((span) => span.text.includes("⏸"))!
  assert.deepEqual(activity.fg.toInts(), glyph.fg.toInts())
  assert.notDeepEqual(activity.fg.toInts(), theme().text.muted.toInts())
  const descendants = (root: Renderable): Renderable[] => root.getChildren().flatMap((child) => [child, ...descendants(child)])
  setRun({ ...live, name: "**Migration** `api_v1_test`", nodes: [{ ...live.nodes[0], title: "Migration api_v1_test" }] })
  await setup.flush()
  const markdownLines = setup.captureCharFrame().split("\n")
  assert.match(markdownLines[1], /Migration api_v1_test {2}━━━━━━/)
  assert.equal(markdownLines[3].match(/Migration api_v1_test/g)?.length, 1, "composer deduplicates visible text rather than syntax")
  assert.doesNotMatch(markdownLines[1] + markdownLines[3], /\*\*|`/)
  assert.deepEqual(layout(), measureRunHeader({ ...run(), name: "Migration api_v1_test" }, width(), 31000, (text) => measureEditText(text, { widthMethod: renderer.widthMethod })))
  setRun({ ...live, status: "paused", nodes: [{ ...agent, id: "step_*_1", title: "**Approve** `api_v1_test`", status: "waiting_approval", kind: "gate" }] })
  await setup.flush()
  assert.match(setup.captureCharFrame(), /Awaiting approval: step_\*_1 · Approve api_v1_test/)
  assert.match(setup.captureCharFrame(), /awaiting approval: Approve api_v1_test/)
  assert.doesNotMatch(setup.captureCharFrame(), /\*\*|`/)
  Object.defineProperty(renderer, "resolution", { configurable: true, get: () => ({ width: renderer.terminalWidth * 20, height: renderer.terminalHeight * 44 }) })
  for (const protocol of ["kitty", "sixel"] as const) for (const nextMode of ["light", "dark"] as const) for (const observed of [false, true]) for (const nextWidth of [150, 40]) {
    renderer.emit("capabilities", setRendererCapabilities(renderer, { terminal: { name: "WezTerm" }, kitty_graphics: protocol === "kitty", sixel: protocol === "sixel" }))
    setMode(nextMode); setWidth(nextWidth); setRun({ ...live, observed })
    await setup.flush()
    const images = descendants(renderer.root).filter((node): node is ImageRenderable => node instanceof ImageRenderable)
    assert.equal(images.length, 2, "kind and progress are the only pixel badges; worktrees stay text")
    assert.deepEqual(images.map((image) => image.width), [6, 5], "Composer uses snug kind/progress columns")
    for (const image of images) {
      await image.loadPromise
      assert.equal(image.effectiveProtocol, protocol)
      assert.equal(image.image!.info().hasAlpha, false)
      assert.equal(image.image!.width, image.width * 20)
      assert.equal(image.image!.height, 44)
      assert.ok(image.x >= 0 && image.x + image.width <= nextWidth, "pixel badges stay in the column budget")
      const { data, width, height } = image.image!.raw()
      const { pillTop, pillBottom } = capsuleVerticalBounds(height)
      for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) {
        if (row >= pillTop && row < pillBottom) continue
        const offset = (row * width + column) * 4
        assert.deepEqual([...data.slice(offset, offset + 4)], theme().background.base.toInts())
      }
    }
  }
  for (const image of descendants(renderer.root).filter((node): node is ImageRenderable => node instanceof ImageRenderable)) image.onError?.(new Error("QA image load failure"))
  await setup.flush()
  const fallback = setup.captureCharFrame().split("\n").find((line) => line.includes("▶ 0/1"))!
  assert.match(fallback, /↳ Calls/, `image failure restores full kind text: ${setup.captureCharFrame()}`)
  assert.match(fallback, /30s\s*$/)
  assert.ok(measureEditText(fallback.trimEnd(), { widthMethod: renderer.widthMethod }) <= 40)
  setMode("light")
  await setup.flush()
  const recovered = descendants(renderer.root).filter((node): node is ImageRenderable => node instanceof ImageRenderable)
  assert.deepEqual(recovered.map((image) => image.width), [6, 5], "a fresh image restores snug budgets after fallback")
  if (evidence) {
    mkdirSync(evidence, { recursive: true })
    writeFileSync(`${evidence}/renderer-samples.txt`, samples.join("\n"))
  }
  console.log("RUN_CHROME_RENDER_PASS: H2, ED2, C2 Flow/Calls light/dark rounded/flat 180/150/94/88/70/62/40, long titles, sidebar bar")
} finally {
  await setup.dispose()
}
