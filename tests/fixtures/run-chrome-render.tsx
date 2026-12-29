import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import type { Context } from "@opencode/plugin/tui/context"
import { ImageRenderable, RGBA, measureEditText, type Renderable } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities } from "@opentui/core/testing"
import { render } from "@opentui/solid"
import { Show, createMemo, createSignal } from "solid-js"
import { ComposerLine } from "../../src/tui/composer-line"
import { RunHeader, measureRunHeader } from "../../src/tui/run-header"
import { AllFlowsBack } from "../../src/tui/list-chrome"
import { InlineMarkdownText } from "../../src/tui/inline-markdown.tsx"
import { capsuleVerticalBounds, pixelCapsuleCols } from "../../src/tui/capsule-raster"
import { pixelCapsuleSupport } from "../../src/tui/pixel-capsule"
import { contrastRatio, runDialogAlertColor, runDoingSummaryParts, showRunDoingSummary, type DagViewRun, type ThemeMode } from "../../src/tui/view"

for (const key of ["TMUX", "STY", "TERM_PROGRAM", "WEZTERM_EXECUTABLE", "KITTY_WINDOW_ID", "GHOSTTY_RESOURCES_DIR"]) delete process.env[key]
const setup = await createTestRenderer({ width: 180, height: 13 })
const { renderer } = setup
const [width, setWidth] = createSignal(170)
const [mode, setMode] = createSignal<ThemeMode>("dark")
const theme = () => ({
  background: { base: RGBA.fromHex(mode() === "dark" ? "#121212" : "#ffffff") },
  border: { base: RGBA.fromHex(mode() === "dark" ? "#444444" : "#cccccc") },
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
const [kindFailed, setKindFailed] = createSignal(false)
const measure = (text: string) => measureEditText(text, { widthMethod: renderer.widthMethod })
let layout: () => ReturnType<typeof measureRunHeader>
const assertTitleWidth = (header: string) => {
  assert.doesNotMatch(header, /Flow ·|Calls ·/)
  assert.ok(measure(header.trimEnd()) <= width())
  if (layout().singleRow && header.includes("◷") && header.includes("/")) assert.ok(measure(header.trimEnd()) >= width() - 1, header)
}
const evidence = process.env.IOLAUS_QA_CHROME_EVIDENCE
const samples: string[] = []
try {
  await render(() => {
    const pixel = pixelCapsuleSupport(renderer)
    layout = createMemo(() => {
      const textWidth = run().observed ? 9 : 8
      const kindWidth = pixel().supported && !kindFailed()
        ? pixelCapsuleCols(run().observed ? "Calls" : "Flow", run().observed ? "↳" : "◈", textWidth, pixel().cellWidth, pixel().cellHeight) : textWidth
      return measureRunHeader(run(), width(), 31000, measure, kindWidth)
    })
    return <box width={width()} backgroundColor={theme().background.base}>
    <box flexDirection="row" justifyContent="space-between"><AllFlowsBack context={context} theme={theme()} onBack={() => {}} /><text>✕</text></box>
    <text height={1} flexShrink={0} wrapMode="none" truncate fg={theme().border?.base ?? theme().text.muted}>{"─".repeat(Math.max(0, width()))}</text>
    <RunHeader run={run()} context={context} theme={theme()} now={31000} layout={layout()} onKindFallbackChange={setKindFailed} />
    <Show when={showRunDoingSummary(run())}><InlineMarkdownText theme={theme()} mode={mode()} semantic fg={runDialogAlertColor(run(), theme(), mode())} parts={runDoingSummaryParts(run())} /></Show>
    <text>BODY</text>
    <ComposerLine run={run()} context={context} theme={theme()} now={31000} width={width()} onOpen={() => {}} />
  </box>}, renderer)
  for (const nextMode of ["dark", "light"] as const) for (const nextWidth of [180, 170, 74, 66, 62]) {
    setMode(nextMode)
    setWidth(nextWidth)
    await setup.flush()
    await setup.renderOnce()
    const screen = setup.captureCharFrame()
    const lines = screen.split("\n")
    const metadataRow = nextWidth >= 170 ? 2 : 3
    assert.match(lines[0], /‹ All flows +✕/)
    assert.equal(lines[1].trimEnd(), "─".repeat(nextWidth))
    assert.deepEqual(setup.captureSpans().lines[1].spans[0].fg.toInts(), theme().border.base.toInts())
    assert.match(lines[2], /⏸ +◈ Flow +Review no verdict +Shared worktree header/)
    assertTitleWidth(lines[2])
    assert.match(lines[metadataRow], /◷ waiting approval · 20s +⏸ 4\/5 *$/)
    assert.doesNotMatch(screen, /━/)
    assert.equal(lines[metadataRow].includes("⎇"), nextWidth >= 74)
    if (nextWidth >= 170) {
      assert.match(lines[2], /Shared worktree header +@repo-a/)
      assert.match(lines[2], /@repo-a +⎇ iolaus\/12345678-a/)
      assert.match(lines[2], /12345678-a +│ ◷/)
      assert.equal(measureEditText(lines[2].trimEnd(), { widthMethod: renderer.widthMethod }), nextWidth - 1)
    }
    if (nextWidth === 74) assert.equal(measureEditText(lines[3].trimEnd(), { widthMethod: renderer.widthMethod }), nextWidth - 1)
    assert.match(lines[metadataRow + 1], /Awaiting approval: accept/)
    assert.equal(lines[metadataRow + 2].trim(), "BODY")
    assert.match(lines[metadataRow + 3], /⏸ 4\/5 *$/)
    assert.doesNotMatch(screen, /Flow ·|Calls ·|running ·|ctrl\+x d|quick · gpt/)
    for (const line of lines) assert.ok(measureEditText(line.trimEnd(), { widthMethod: renderer.widthMethod }) <= nextWidth, JSON.stringify({ nextWidth, line }))
    samples.push(`${nextMode} ${nextWidth}\n${screen}`)
  }
  for (const nextMode of ["light", "dark"] as const) for (const mixed of [false, true]) {
    setWidth(170); setMode(nextMode); setRun({ ...shared, nodes: ["web", "api"].map((reference, i) => ({ ...agent, reference, id: reference, worktreeSet: "rollout", branch: mixed && i ? "fix/override" : "fix/abc" })) })
    await setup.flush()
    const header = setup.captureCharFrame().split("\n")[2]
    assert.ok(header.includes("▦ 2 repos") && header.includes("⎇ fix/abc") === !mixed && measure(header.trimEnd()) <= width())
    assert.doesNotMatch(header, /rollout|fix\/override/)
    for (const token of ["▦", "2 repos", ...(mixed ? [] : ["⎇", "fix/abc"])]) {
      const span = setup.captureSpans().lines[2].spans.find(s => s.text.includes(token))!
      assert.ok(contrastRatio(span.fg, span.bg) >= 4.5)
    }
    samples.push(`set ${nextMode} ${mixed ? "mixed" : "shared"} branches\n${header}`)
    setRun({ ...shared, nodes: ["web", "api", "api"].map((reference, i) => ({ ...agent, reference, id: `n${i}`, worktreeSet: "studio-230-model-alignment", branch: "feat/studio-230-model-alignment" })) })
    await setup.flush()
    const compact = setup.captureCharFrame().split("\n")[2]
    assert.match(compact, /▦ 2 repos +⎇ feat\/studio-230-model-alignment/)
    assert.equal(compact.match(/studio-230-model-alignment/g)?.length, 1)
  }
  const live = { ...shared, name: "Migration", status: "running", nodes: [{ ...agent, id: "migrate", title: "Migrate PC + Mobile", status: "running" }] }
  setRun(live)
  setWidth(150)
  await setup.flush()
  const lines = setup.captureCharFrame().split("\n")
  assert.match(lines[2], /Migration +◷ 30s ━━━━━ +▶ 0\/1 *$/)
  assert.equal(lines[3].trim(), "BODY")
  assert.match(lines[4], /◈ Flow +Migration +Migrate PC \+ Mobile/)
  assert.match(lines[4], /@repo-a +⎇ iolaus\/12345678-a +│ ◷ 30s +▶ 0\/1 *$/)
  assert.doesNotMatch(lines[4], /migrate ·|running|Flow ·|━|ctrl\+x d/)
  const spans = setup.captureSpans().lines[4].spans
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
  assert.match(pendingHeader[2], /gen 2  ◷ 30s ━━━━━ +▶ 1\/2/)
  assert.doesNotMatch(pendingHeader[2], /Awaiting review/)
  assert.equal(pendingHeader[3].trim(), "BODY")
  setRun({ ...reviewing, nodes: [reviewing.nodes[0], { ...reviewing.nodes[1], status: "running" }] })
  await setup.flush()
  assert.match(setup.captureCharFrame().split("\n")[2], /Flow +R1 reviewing +Migration/)
  assert.equal(setup.captureCharFrame().split("\n")[3].trim(), "BODY")
  setRun({ ...reviewing, status: "completed", nodes: [reviewing.nodes[0], { ...reviewing.nodes[1], status: "completed", review: { round: 1, verdict: "pass" } }] })
  await setup.flush()
  assert.match(setup.captureCharFrame().split("\n")[2], /Flow +R1 pass +Migration +gen 2  ◷ 10s +2\/2 *$/)
  assert.doesNotMatch(setup.captureCharFrame(), /done in|━|1\/3/)
  assert.equal(setup.captureCharFrame().split("\n")[3].trim(), "BODY")
  setRun({ ...live, name: "数据库迁移", nodes: Array.from({ length: 12 }, (_, i) => ({ ...agent, id: `step${i}`, status: i < 10 ? "completed" : "running", branch: "feat/" + "long".repeat(30) })) })
  for (const nextWidth of [88, 40]) {
    setWidth(nextWidth)
    await setup.flush()
    const rows = setup.captureCharFrame().split("\n").filter(row => row.includes("10/12"))
    assert.equal(rows.length, 2)
    for (const row of rows) assert.equal(measure(row.trimEnd()), nextWidth - 1, row)
  }
  for (const nextWidth of [70, 62, 40]) {
    setWidth(nextWidth)
    setRun({ ...live, name: "Migration ".repeat(12) })
    await setup.flush()
    const screen = setup.captureCharFrame()
    const composer = screen.split("\n").findLast((line) => line.includes("▶ 0/1"))!
    assert.ok(composer, screen)
    assert.match(composer, /30s +▶ 0\/1\s*$/)
    assert.doesNotMatch(composer, /⎇|@repo/)
  }
  for (const nextMode of ["light", "dark"] as const) for (const nextWidth of [150, 99, 80]) for (const titled of [true, false]) {
    setMode(nextMode)
    setWidth(nextWidth)
    setRun({ ...live, observed: true, observedBatch: { kind: "request", id: "message-12345678" }, nodes: [{ ...live.nodes[0], title: titled ? "**Migrate** PC + Mobile" : undefined }] })
    await setup.flush()
    const header = setup.captureCharFrame().split("\n")[2]
    assert.match(header, titled ? /↳ Calls +Migrate PC \+ Mobile/ : /↳ Calls +request 12345678/)
    assert.equal(header.includes(" · 12345678"), titled && nextWidth >= 100)
    assert.equal(header.match(/12345678/g)?.length ?? 0, titled && nextWidth < 100 ? 0 : 1)
    assertTitleWidth(header)
    if (titled && nextWidth >= 100) {
      const suffix = setup.captureSpans().lines[2].spans.find((span) => span.text.includes(" · 12345678"))!
      assert.deepEqual(suffix.fg.toInts(), theme().text.faint.toInts())
    }
    samples.push(`Calls ${nextMode} ${nextWidth} ${titled ? "task" : "untitled"}\n${setup.captureCharFrame()}`)
  }
  for (const rounded of [true, false]) for (const nextMode of ["light", "dark"] as const) for (const observed of [true, false]) for (const nextWidth of [180, 150, 94, 88, 70, 62, 40]) {
    renderer.emit("capabilities", setRendererCapabilities(renderer, rounded ? { terminal: { name: "WezTerm" } } : { terminal: { name: "kitty" }, multiplexer: "tmux" }))
    setMode(nextMode)
    setWidth(nextWidth)
    setRun({ ...live, observed, name: "Migration ".repeat(12).trimEnd(), nodes: [{ ...live.nodes[0], title: "Migrate PC + Mobile" }] })
    await setup.flush()
    const screen = setup.captureCharFrame()
    assert.equal(screen.split("\n")[1].trimEnd(), "─".repeat(nextWidth))
    assert.match(screen.split("\n")[2], observed ? /↳ Calls/ : /◈ Flow/)
    assertTitleWidth(screen.split("\n")[2])
    const composer = screen.split("\n").findLast((line) => line.includes("▶ 0/1"))!
    assert.ok(composer, screen)
    assert.match(composer, /30s +[ ]▶ 0\/1[ ]\s*$/)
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
    const header = setup.captureCharFrame().split("\n")[2]
    assertTitleWidth(header)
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
  assert.match(markdownLines[2], /Migration api_v1_test +◷ 30s ━━━━━/)
  assert.equal(markdownLines[4].match(/Migration api_v1_test/g)?.length, 1, "composer deduplicates visible text rather than syntax")
  assert.doesNotMatch(markdownLines[2] + markdownLines[4], /\*\*|`/)
  assert.deepEqual(layout(), measureRunHeader({ ...run(), name: "Migration api_v1_test" }, width(), 31000, (text) => measureEditText(text, { widthMethod: renderer.widthMethod })))
  setRun({ ...live, status: "paused", nodes: [{ ...agent, id: "step_*_1", title: "**Approve** `api_v1_test`", status: "waiting_approval", kind: "gate" }] })
  await setup.flush()
  assert.match(setup.captureCharFrame(), /Awaiting approval: step_\*_1 · Approve api_v1_test/)
  assert.match(setup.captureCharFrame(), /awaiting approval: Approve api_v1_test/)
  assert.doesNotMatch(setup.captureCharFrame(), /\*\*|`/)
  Object.defineProperty(renderer, "resolution", { configurable: true, get: () => ({ width: renderer.terminalWidth * 20, height: renderer.terminalHeight * 44 }) })
  for (const protocol of ["kitty", "sixel"] as const) {
    renderer.emit("capabilities", setRendererCapabilities(renderer, { terminal: { name: "WezTerm" }, kitty_graphics: protocol === "kitty", sixel: protocol === "sixel" }))
    setWidth(150)
    setRun({ ...live, nodes: ["studio", "gateway", "gateway"].map((reference, i) => ({ ...agent, id: `task-${i}`, reference, worktreeSet: "alignment", branch: "feat/alignment" })) })
    await setup.flush()
    const icons = descendants(renderer.root).filter((n): n is ImageRenderable => n instanceof ImageRenderable && n.y === 2 && n.width === 2)
    assert.equal(icons.length, 3, "worktree group, branch and clock have real marks")
    for (const icon of icons.slice(0, 2)) {
      await icon.loadPromise
      assert.equal(icon.effectiveProtocol, protocol)
      icon.onError?.(new Error("QA image failure"))
    }
    await setup.flush()
    assert.match(setup.captureCharFrame().split("\n")[2], /▦ 2 repos\uE0B4 \uE0B6⎇ feat\/alignment/)
  }
  for (const protocol of ["kitty", "sixel"] as const) for (const nextMode of ["light", "dark"] as const) for (const observed of [false, true]) for (const nextWidth of [150, 40]) {
    renderer.emit("capabilities", setRendererCapabilities(renderer, { terminal: { name: "WezTerm" }, kitty_graphics: protocol === "kitty", sixel: protocol === "sixel" }))
    setMode(nextMode); setWidth(nextWidth); setRun({ ...live, observed, observedBatch: observed ? { kind: "request", id: "message-12345678" } : undefined })
    await setup.flush()
    const images = descendants(renderer.root).filter((node): node is ImageRenderable => node instanceof ImageRenderable)
    assert.deepEqual(images.map((image) => image.width), [6, 2, 5, 6, 2, 5], "header and Composer kind, clock and progress")
    assert.equal(images[2].x + images[2].width, nextWidth)
    assert.equal(images[5].x + images[5].width, nextWidth)
    assert.doesNotMatch(setup.captureCharFrame(), /◷/)
    assertTitleWidth(setup.captureCharFrame().split("\n")[2])
    for (const image of images) {
      await image.loadPromise
      assert.equal(image.effectiveProtocol, protocol)
      assert.equal(image.image!.info().hasAlpha, false)
      assert.equal(image.image!.width, image.width * 20)
      assert.equal(image.image!.height, 44)
      assert.ok(image.x >= 0 && image.x + image.width <= nextWidth, "pixel badges stay in the column budget")
      const { data, width, height } = image.image!.raw()
      if (image.width === 2) {
        const ink = []
        for (let i = 0; i < width * height; i++) if (data[i * 4] !== data[0]) ink.push(i)
        const xs = ink.map(i => i % width), ys = ink.map(i => Math.floor(i / width))
        assert.deepEqual([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)], [9, 30, 11, 32])
      }
      const { pillTop, pillBottom } = capsuleVerticalBounds(height)
      for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) {
        if (row >= pillTop && row < pillBottom) continue
        const offset = (row * width + column) * 4
        assert.deepEqual([...data.slice(offset, offset + 4)], theme().background.base.toInts())
      }
    }
    for (const image of images) image.onError?.(new Error("QA image load failure"))
    await setup.flush()
    const fallbackLines = setup.captureCharFrame().split("\n")
    const fallback = fallbackLines.findLast((line) => line.includes("▶ 0/1"))!
    assert.equal(fallbackLines.filter(line => line.includes("◷ 30s")).length, 2)
    assert.match(fallback, observed ? /↳ Calls/ : /◈ Flow/, `image failure restores full kind text: ${setup.captureCharFrame()}`)
    assert.match(fallbackLines[2], observed ? /↳ Calls/ : /◈ Flow/)
    assert.match(fallback, /30s +[ ]▶ 0\/1[ ]\s*$/)
    assert.ok(measure(fallback.trimEnd()) <= nextWidth)
    assert.ok(kindFailed())
    assert.deepEqual(layout(), measureRunHeader(run(), width(), 31000, measure, observed ? 9 : 8))
    assertTitleWidth(fallbackLines[2])
    samples.push(`fallback ${protocol} ${nextMode} ${nextWidth} ${observed ? "Calls" : "Flow"}\n${setup.captureCharFrame()}`)
    setMode(nextMode === "light" ? "dark" : "light")
    await setup.flush()
    const recovered = descendants(renderer.root).filter((node): node is ImageRenderable => node instanceof ImageRenderable)
    assert.deepEqual(recovered.map((image) => image.width), [6, 2, 5, 6, 2, 5], "a fresh image restores snug budgets after fallback")
    assert.equal(kindFailed(), false)
    assert.deepEqual(layout(), measureRunHeader(run(), width(), 31000, measure, 6))
    assertTitleWidth(setup.captureCharFrame().split("\n")[2])
  }
  setWidth(40)
  const secondRound = { ...live, nodes: [
    ...Array.from({ length: 11 }, (_, i) => ({ ...agent, id: `task-${i}` })),
    { ...agent, id: "review", status: "running", review: { round: 2 } },
  ] }
  const noVerdict = { ...shared, nodes: shared.nodes.map(node => node.review ? { ...node, review: { round: 1 } } : node) }
  const waitingReview = { ...secondRound, status: "paused", nodes: secondRound.nodes.map(node => node.id === "review" ? {
    ...node, status: "waiting_input", question: { id: "q", text: "Pick?", phase: "awaiting_answer" as const, createdAt: 1 },
  } : node) }
  for (const [value, expected] of [
    [shared, /Flow +no verdict +Sh.*er +⏸ 4\/5/],
    [secondRound, /Flow +R2 live +Mi.*on +▶ 11\/12/],
    [noVerdict, /Flow +R1 \? +Sh.*er +⏸ 4\/5/],
    [waitingReview, /Flow +R2 wait +Mi.*on +\? 11\/12/],
  ] as const) for (const kitty of [false, true]) {
    renderer.emit("capabilities", setRendererCapabilities(renderer, { terminal: { name: "unknown" }, kitty_graphics: kitty, sixel: false }))
    setRun(value); await setup.flush()
    if (kitty) {
      const images = descendants(renderer.root).filter((node): node is ImageRenderable => node instanceof ImageRenderable)
      assert.equal(images.filter(image => image.width !== 2).length, 6)
      assert.equal(images.filter(image => image.width === 2).length, setup.captureCharFrame().split("\n").filter(line => /\ds/.test(line)).length)
      for (const image of images) image.onError?.(new Error("QA narrow image failure"))
      await setup.flush()
    }
    const composer = setup.captureCharFrame().split("BODY").at(-1)!.trim()
    assert.match(composer, expected)
    assert.ok(measure(composer) <= 40)
  }
  if (evidence) {
    mkdirSync(evidence, { recursive: true })
    writeFileSync(`${evidence}/renderer-samples.txt`, samples.join("\n"))
  }
  console.log("RUN_CHROME_RENDER_PASS: H2, ED2, C2 Flow/Calls light/dark rounded/flat 180/150/94/88/70/62/40, long titles, right-aligned progress")
} finally {
  await setup.dispose()
}
