import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import type { Context } from "@opencode/plugin/tui/context"
import { ImageRenderable, RGBA, measureEditText, type Renderable } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities, MouseButtons } from "@opentui/core/testing"
import { render } from "@opentui/solid"
import { For, Show, createSignal } from "solid-js"
import { AllFlowsBack, AllFlowsEntry, RunFilters, RunListRow } from "../../src/tui/list-chrome"
import { roundedCapsuleSupport } from "../../src/tui/capsule"
import { failedReviewGate } from "./narrow-review"
import { capsuleVerticalBounds } from "../../src/tui/capsule-raster"
import { contrastRatio, detailMetaBackdrop, relativeLuminance, runListGroups, type DagViewRun, type RunListFilter, type ThemeMode } from "../../src/tui/view"

for (const key of ["TMUX", "STY", "TERM_PROGRAM", "WEZTERM_EXECUTABLE", "KITTY_WINDOW_ID", "GHOSTTY_RESOURCES_DIR"]) delete process.env[key]
const setup = await createTestRenderer({ width: 180, height: 20 })
const { renderer } = setup
const [width, setWidth] = createSignal(150)
const [mode, setMode] = createSignal<ThemeMode>("dark")
const [selected, setSelected] = createSignal("flow")
const [filter, setFilter] = createSignal<RunListFilter>("all")
const theme = () => ({
  background: { base: RGBA.fromHex(mode() === "dark" ? "#121212" : "#ffffff") },
  text: {
    base: RGBA.fromHex(mode() === "dark" ? "#eeeeee" : "#202020"),
    muted: RGBA.fromHex(mode() === "dark" ? "#aaaaaa" : "#666666"),
    action: { primary: { base: RGBA.fromHex("#5588cc") } },
    feedback: { success: { base: RGBA.fromHex("#339966") }, warning: { base: RGBA.fromHex("#bb9922") }, error: { base: RGBA.fromHex("#dd4444") } },
  },
})
const [shortcuts, setShortcuts] = createSignal(["", "ctrl+x d", "f9"])
const context = { renderer, get themeMode() { return mode() }, keymap: { shortcuts } } as Context
const sidebarTheme = () => {
  const panel = RGBA.fromHex(mode() === "dark" ? "#141414" : "#f2f2f2")
  return { ...theme(), text: { ...theme().text, muted: RGBA.fromHex(mode() === "dark" ? "#aaaaaa" : "#808080") }, background: { base: panel, raised: { base: panel, high: RGBA.fromHex(mode() === "dark" ? "#202020" : "#ffffff") } } }
}
const worker = { id: "work", title: "Inspect migrations", kind: "agent", agent: "quick", model: "openai/gpt-6-astra#high", status: "running", attempt: 1, dependsOn: [] }
const flow: DagViewRun = { runID: "flow", name: "Migration", status: "running", generation: 1, createdAt: 1000, updatedAt: 11000, nodes: [worker] }
const calls: DagViewRun = { ...flow, runID: "calls", observed: true, observedBatch: { kind: "request", id: "msg-12345678" }, status: "completed", nodes: [
  { ...worker, status: "completed" }, { ...worker, id: "other", status: "completed", model: "openai/gpt-5#low" },
  { ...worker, id: "review", status: "completed", agent: "momus", model: "anthropic/claude-fable#high" },
] }
const runs = [flow, calls, { ...flow, runID: "gate", name: "Approval", status: "paused", nodes: [{ ...worker, kind: "gate", status: "waiting_approval" }] }]
const [viewRuns, setViewRuns] = createSignal(runs)
const samples: string[] = []
let backClicks = 0, entryClicks = 0, rowClicks = 0
try {
  await render(() => {
    const rounded = roundedCapsuleSupport(renderer)
    return <box width={width()} backgroundColor={theme().background.base}>
      <box flexDirection="row" justifyContent="space-between"><RunFilters context={context} theme={theme()} runs={viewRuns()} filter={filter()} onSelect={setFilter} /><text>✕</text></box>
      <text height={1}>{"─".repeat(width())}</text>
      <For each={runListGroups(viewRuns())}>{(group) => <>
        <Show when={group.label}><text height={1}>{group.label}</text></Show>
        <For each={group.runs}>{(run) => <RunListRow context={context} theme={theme()} rounded={rounded()} run={run} width={width()} now={31000} selected={selected() === run.runID} onSelect={() => setSelected(run.runID)} onOpen={() => { rowClicks++ }} />}</For>
      </>}</For>
      <AllFlowsBack context={context} theme={theme()} onBack={() => { backClicks++ }} />
      <box backgroundColor={sidebarTheme().background.base}>
        <AllFlowsEntry context={context} theme={sidebarTheme()} total={12} onOpen={() => { entryClicks++ }} />
        <text>END</text>
      </box>
    </box>
  }, renderer)
  for (const rounded of [true, false]) for (const nextMode of ["dark", "light"] as const) for (const nextWidth of [180, 150, 94, 70, 40]) for (const nextSelected of ["flow", "calls"]) {
    renderer.emit("capabilities", setRendererCapabilities(renderer, rounded ? { terminal: { name: "WezTerm" } } : { terminal: { name: "kitty" }, multiplexer: "tmux" }))
    setMode(nextMode); setWidth(nextWidth); setSelected(nextSelected)
    await setup.flush()
    const screen = setup.captureCharFrame(), lines = screen.split("\n")
    assert.match(lines[0], /All 3 +Flows 2 +Calls 1/)
    assert.doesNotMatch(lines[0], /All flows|loaded/)
    assert.match(screen, /ACTIVE · 2/)
    assert.match(screen, /RECENT · 1/)
    assert.match(screen, /◈ Flow/)
    assert.match(screen, /↳ Calls/)
    assert.match(screen, /▶ 0\/1/)
    assert.match(screen, /⏸ 0\/1/)
    assert.match(screen, /3\/3/)
    assert.match(screen, /◎ quick/)
    assert.match(screen, /✳ momus/)
    assert.match(screen, /human · gate/)
    assert.doesNotMatch(screen, /gpt-|claude-|Review passed|#high/)
    assert.match(screen, /‹ All flows/)
    assert.match(screen, /▱ All flows .12. +ctrl\+x +d +›/)
    assert.match(lines[3], /Migration +30s .▶ 0\/1./)
    assert.equal(lines[3].indexOf("0/1") + 4, nextWidth)
    assert.doesNotMatch(screen, /f9/)
    assert.equal(lines.findIndex((line) => line.trim() === "END"), 12, "all chrome and rows keep fixed one/two-row heights")
    assert.equal(screen.includes("\uE0B6"), rounded)
    if (nextWidth >= 70) assert.match(screen, /Inspect migrations \(\+2\)/)
    if (nextWidth >= 100) assert.match(screen, /· 12345678/)
    for (const line of lines) assert.ok(measureEditText(line.trimEnd(), { widthMethod: renderer.widthMethod }) <= nextWidth)
    const spans = setup.captureSpans().lines
    const entryBg = spans[11].spans.find((span) => span.text.includes("All flows"))!.bg
    const panelBg = spans[12].spans.find((span) => span.text.includes("END"))!.bg
    assert.deepEqual(entryBg.toInts(), panelBg.toInts())
    const chosenRow = nextSelected === "flow" ? 3 : 8
    const chosenBg = spans[chosenRow].spans.find((span) => span.text.includes("›"))!.bg
    assert.notDeepEqual(chosenBg.toInts(), theme().background.base.toInts())
    const icon = spans[chosenRow + 1].spans.find((span) => span.text.includes("◎"))!
    assert.deepEqual(icon.bg.toInts(), chosenBg.toInts(), "model glyph has the selected row backdrop")
    if (rounded) for (const span of spans[chosenRow].spans.filter((span) => /\uE0B6|\uE0B4/.test(span.text))) assert.deepEqual(span.bg.toInts(), chosenBg.toInts())
    samples.push(`${nextMode} ${nextWidth} ${rounded ? "rounded" : "flat"} selected=${nextSelected}\n${screen}`)
  }
  for (const value of ["all", "flows", "calls"] as const) {
    setFilter(value)
    await setup.flush()
    const spans = setup.captureSpans().lines[0].spans
    for (const label of ["All", "Flows", "Calls"]) {
      const span = spans.find((span) => span.text.includes(`${label} `))!
      assert.ok(contrastRatio(span.fg, span.bg) >= 4.5)
    }
  }
  setWidth(94)
  for (const nextMode of ["dark", "light"] as const) {
    setMode(nextMode)
    await setup.mockMouse.moveTo(80, 15)
    await setup.flush()
    const panelBg = sidebarTheme().background.base
    const entryIdleBg = setup.captureSpans().lines[11].spans.find((span) => span.text.includes("All flows"))!.bg
    for (const state of ["idle", "hover"] as const) {
      if (state === "hover") { await setup.mockMouse.moveTo(4, 11); await setup.flush() }
      const spans = setup.captureSpans().lines[11].spans
      const background = spans.find((span) => span.text.includes("All flows"))!.bg
      for (const label of ["▱", "All flows", "12", "ctrl+x", " d ", "›"]) {
        const span = spans.find((span) => span.text.includes(label))!
        assert.ok(contrastRatio(span.fg, span.bg) >= 4.5, `${nextMode} ${state} ES1 ${label} meets AA`)
      }
      const previous = state === "idle" ? panelBg : entryIdleBg
      if (state === "idle") { assert.deepEqual(background.toInts(), panelBg.toInts()); continue }
      assert.ok(contrastRatio(background, previous) >= 1.05, `${nextMode} ${state} ES1 surface separation`)
      assert.ok(nextMode === "dark" ? relativeLuminance(background) > relativeLuminance(previous) : relativeLuminance(background) < relativeLuminance(previous), `${nextMode} ${state} ES1 directional lift`)
      samples.push(`ES1 ${nextMode} ${state} panel=${panelBg.toInts()} background=${background.toInts()} contrast=${contrastRatio(background, previous)}\n${spans.map((span) => `${JSON.stringify(span.text)} fg=${span.fg.toInts()} contrast=${contrastRatio(span.fg, span.bg)}`).join("\n")}`)
    }
  }
  await setup.flush()
  await setup.mockMouse.click(3, 0)
  assert.equal(filter(), "all")
  await setup.mockMouse.click(10, 0)
  assert.equal(filter(), "flows")
  await setup.mockMouse.click(20, 0)
  assert.equal(filter(), "calls")
  const backdropAt = (row: number, text: string) => setup.captureSpans().lines[row].spans.find((span) => span.text.includes(text))!.bg.toInts()
  await setup.mockMouse.moveTo(80, 15)
  await setup.flush()
  const backIdle = backdropAt(10, "All flows"), entryIdle = backdropAt(11, "All flows")
  await setup.mockMouse.moveTo(4, 10)
  await setup.flush()
  assert.notDeepEqual(backdropAt(10, "All flows"), backIdle)
  await setup.mockMouse.click(4, 10, MouseButtons.RIGHT)
  assert.equal(backClicks, 0)
  await setup.mockMouse.click(4, 10)
  assert.equal(backClicks, 1)
  await setup.mockMouse.moveTo(4, 11)
  await setup.flush()
  assert.deepEqual(backdropAt(10, "All flows"), backIdle)
  assert.notDeepEqual(backdropAt(11, "All flows"), entryIdle)
  await setup.mockMouse.click(80, 11)
  assert.equal(entryClicks, 1, "entire sidebar entry is clickable")
  await setup.mockMouse.click(20, 3)
  assert.equal(selected(), "flow")
  assert.equal(rowClicks, 1)
  const descendants = (root: Renderable): Renderable[] => root.getChildren().flatMap((child) => [child, ...descendants(child)])
  Object.defineProperty(renderer, "resolution", { configurable: true, get: () => ({ width: renderer.terminalWidth * 20, height: renderer.terminalHeight * 44 }) })
  for (const protocol of ["kitty", "sixel"] as const) for (const nextMode of ["light", "dark"] as const) for (const nextSelected of ["flow", "calls"]) {
    renderer.emit("capabilities", setRendererCapabilities(renderer, { terminal: { name: "WezTerm" }, kitty_graphics: protocol === "kitty", sixel: protocol === "sixel" }))
    setMode(nextMode); setSelected(nextSelected)
    await setup.flush()
    for (const run of [flow, calls]) {
      const row = renderer.root.findDescendantById(`dag-list-run-${run.runID}`)!
      const images = descendants(row).filter((node): node is ImageRenderable => node instanceof ImageRenderable)
      assert.equal(images.length, run === flow ? 3 : 4)
      assert.deepEqual(images.slice(0, 2).map((image) => image.width), run === flow ? [6, 5] : [6, 4], "kind and progress use snug column budgets")
      for (const image of images) {
        await image.loadPromise
        assert.equal(image.effectiveProtocol, protocol)
        assert.equal(image.image!.info().hasAlpha, false)
        const background = nextSelected === run.runID ? detailMetaBackdrop(theme(), nextMode) : theme().background.base
        assert.deepEqual([...image.image!.raw().data.slice(0, 4)], background.toInts(), "native model image composites onto exact row background")
        if (image.width > 2) {
          const { data, width, height } = image.image!.raw()
          const { pillTop, pillBottom } = capsuleVerticalBounds(height)
          for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) {
            if (row < pillTop || row >= pillBottom) assert.deepEqual([...data.slice((row * width + column) * 4, (row * width + column) * 4 + 4)], background.toInts(), "slim badge margins exactly match selected/unselected surface")
          }
        }
      }
    }
  }
  setShortcuts(["alt+j z"])
  await setup.flush()
  assert.match(setup.captureCharFrame(), /▱ All flows .12. +alt\+j +z +›/)
  setShortcuts(["ctrl+x d"])
  Object.defineProperty(renderer, "resolution", { configurable: true, get: () => ({ width: renderer.terminalWidth * 17, height: renderer.terminalHeight * 44 }) })
  renderer.emit("capabilities", renderer.capabilities)
  await setup.flush()
  await setup.mockMouse.moveTo(4, 10)
  await setup.flush()
  const idleNav = descendants(renderer.root).find((node): node is ImageRenderable => node instanceof ImageRenderable && node.y === 11)!
  const idleBounds = [idleNav.x, idleNav.y, idleNav.width, idleNav.height]
  await setup.mockMouse.moveTo(93, 11)
  await setup.flush()
  const nav = descendants(renderer.root).filter((node): node is ImageRenderable => node instanceof ImageRenderable && node.y === 11)
  assert.equal(nav.length, 1)
  assert.deepEqual([nav[0].x, nav[0].y, nav[0].width, nav[0].height], idleBounds)
  assert.equal(nav[0].x, 0)
  assert.equal(nav[0].width, 94)
  await nav[0].loadPromise
  assert.equal(nav[0].image!.raw().width, 94 * 17)
  await setup.mockMouse.click(93, 11, MouseButtons.RIGHT)
  assert.equal(entryClicks, 1)
  await setup.mockMouse.click(93, 11)
  assert.equal(entryClicks, 2)
  for (const image of nav) image.onError?.(new Error("QA navigation image failure"))
  await setup.flush()
  assert.match(setup.captureCharFrame(), /▱ All flows .12. +ctrl\+x +d +›/)
  assert.ok(!descendants(renderer.root).some(node => node instanceof ImageRenderable && node.y === 11))
  setWidth(34); setShortcuts(["ctrl+shift+中 z"])
  await setup.flush()
  assert.match(setup.captureCharFrame(), /All flows .12. +ctrl\+shift\+中 z +›/)
  setWidth(94); setShortcuts(["ctrl+x d"])
  await setup.flush()
  const brokenRow = renderer.root.findDescendantById("dag-list-run-flow")!
  const broken = descendants(brokenRow).find((node): node is ImageRenderable => node instanceof ImageRenderable)!
  broken.onError?.(new Error("QA image load failure"))
  await setup.flush()
  assert.match(setup.captureCharFrame(), /◈ Flow/, "list image failure restores the full text badge")
  renderer.emit("capabilities", setRendererCapabilities(renderer, { terminal: { name: "kitty" }, multiplexer: "tmux" }))
  setWidth(40)
  setShortcuts(["alt+j z"])
  setViewRuns([{ ...flow, status: "completed", nodes: Array.from({ length: 12 }, (_, i) => ({ ...worker, id: String(i), status: "completed", ...(i === 11 ? { review: { round: 2, verdict: "fail" as const } } : {}) })) }])
  await setup.flush()
  assert.match(setup.captureCharFrame(), /◈ Flow +R2 fail +Mi.*on +✗ 12\/12/)
  assert.match(setup.captureCharFrame(), /alt\+j +z +›/)
  setShortcuts([]); await setup.flush()
  assert.doesNotMatch(setup.captureCharFrame(), /alt\+j|ctrl\+x/)
  setViewRuns([{ ...flow, name: "数据库迁移".repeat(20), nodes: Array.from({ length: 8 }, (_, index) => ({ ...worker, id: `${index}`, agent: `agent-${index}-with-a-very-long-name` })) }])
  await setup.flush()
  const overflow = setup.captureCharFrame()
  assert.match(overflow, /\+7/)
  assert.match(overflow, /▶ 0\/8/)
  assert.equal(overflow.split("\n").findIndex((line) => line.trim() === "END"), 6)
  for (const line of overflow.split("\n")) assert.ok(measureEditText(line.trimEnd(), { widthMethod: renderer.widthMethod }) <= 40)
  setViewRuns([{ ...flow, nodes: [] }])
  await setup.flush()
  assert.match(setup.captureCharFrame(), /No nodes/)
  setWidth(150)
  setViewRuns([{ ...flow, name: "**Release** `api_v1_test`" }, { ...calls, nodes: [{ ...worker, title: "*Inspect* `model_api_selection`" }, ...calls.nodes.slice(1)] }])
  await setup.flush()
  assert.match(setup.captureCharFrame(), /Release api_v1_test/)
  assert.match(setup.captureCharFrame(), /Inspect model_api_selection \(\+2\)/)
  assert.doesNotMatch(setup.captureCharFrame(), /\*|`/)
  const listenerCounts: number[] = []
  renderer.emit("capabilities", setRendererCapabilities(renderer, { terminal: { name: "unknown" }, kitty_graphics: false, sixel: false }))
  setWidth(40); setViewRuns([failedReviewGate(flow)])
  await setup.flush()
  assert.match(setup.captureCharFrame(), /Flow +R fail +Mi.*on +⏸ 11\/12/)
  setWidth(150)
  renderer.emit("capabilities", setRendererCapabilities(renderer, { terminal: { name: "WezTerm" }, kitty_graphics: true }))
  for (const count of [12, 200, 200, 200, 200, 200]) {
    setViewRuns(Array.from({ length: count }, (_, index) => ({ ...flow, runID: `refresh-${index}` })))
    await setup.flush()
    listenerCounts.push(renderer.listenerCount("capabilities"))
  }
  assert.deepEqual(listenerCounts, Array(6).fill(5), "list refreshes retain only list, back and count capsules, model-icon and pixel-capsule listeners")
  const evidence = process.env.IOLAUS_QA_CHROME_EVIDENCE
  if (evidence) { mkdirSync(evidence, { recursive: true }); writeFileSync(`${evidence}/list-renderer-samples.txt`, samples.join("\n")) }
  console.log("LIST_CHROME_RENDER_PASS: dark/light rounded/flat 180/150/94/70/40; clicks, hover, Kitty/Sixel row backdrops, transparent navigation, AA text, remapped and absent shortcuts; 12/200-row refresh capability listeners: " + listenerCounts.join(","))
} finally {
  await setup.dispose()
  assert.equal(renderer.listenerCount("capabilities"), 0, "all capability listeners retire on unmount")
}
