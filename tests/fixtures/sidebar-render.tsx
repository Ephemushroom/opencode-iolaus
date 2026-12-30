import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import type { Context } from "@opencode/plugin/tui/context"
import { ImageRenderable, NativeImage, RGBA, measureEditText, type Renderable } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities, MouseButtons } from "@opentui/core/testing"
import { render } from "@opentui/solid"
import { createSignal } from "solid-js"
import { SidebarView } from "../../src/tui/sidebar"
import { acquireModelImage } from "../../src/tui/model-icon"
import { MODEL_ICONS } from "../../src/tui/model-icons"
import { pixelCapsuleCols } from "../../src/tui/capsule-raster"
import { failedReviewGate } from "./narrow-review"
import { capsuleColors, contrastRatio, relativeLuminance, sidebarCardBorderColor, type DagViewRun, type ThemeMode } from "../../src/tui/view"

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
const context = { renderer, get themeMode() { return mode() }, keymap: { shortcuts: (id: string) => ["iolaus.projects.show", "iolaus.team.show"].includes(id) ? [] : [id === "iolaus.homerepo.show" ? "ctrl+x h" : "ctrl+x d"] } } as Context
const worker = { kind: "agent", agent: "quick", model: "openai/gpt-6-astra", status: "running", attempt: 1, dependsOn: [], worktree: true, branch: "fix/sidebar", reference: "app" }
const live: DagViewRun = { runID: "live", name: "**Capsule** cards", status: "running", generation: 1, createdAt: 1000, updatedAt: 11000, reviewRounds: 3,
  nodes: Array.from({ length: 6 }, (_, index) => ({ ...worker, id: `node-${index}`, title: `Task ${index}`, ...(index === 2 ? { review: { round: 1 }, kind: "judge" } : {}) })) }
const recent: DagViewRun = { ...live, runID: "recent", observed: true, observedBatch: { kind: "request", id: "msg-12345678" }, status: "completed", updatedAt: 246000, nodes: [
  { ...worker, id: "done", title: "Inspect API", status: "completed" },
  { ...worker, id: "review", title: "Review migrations", status: "completed", kind: "judge", model: "anthropic/claude-fable", review: { round: 2, verdict: "pass" } },
] }
const [runs, setRuns] = createSignal([live, recent])
const [total, setTotal] = createSignal(6)
const [team, setTeam] = createSignal<{ done: number; total: number }>()
const [homeRepo, setHomeRepo] = createSignal<{ references: number }>()
const [showProjects, setShowProjects] = createSignal(false)
const [sameProject, setSameProject] = createSignal(false)
const project = { id: "studio", title: "Studio 2.3.0 · 图片与视频单模型接入" }
const clicks: unknown[] = []
let lists = 0
let homes = 0
const samples: string[] = []
const measurements: unknown[] = []
const descendants = (root: Renderable): Renderable[] => root.getChildren().flatMap((child) => [child, ...descendants(child)])
const screen = () => setup.captureCharFrame()
const row = (text: string) => screen().split("\n").findIndex((line) => line.includes(text))
try {
  await render(() => <box width={width()} backgroundColor={theme().background.base}>
    <SidebarView context={context} theme={theme()} runs={runs()} total={total()} homeRepo={homeRepo()} openHomeRepo={() => { homes++ }} status="ready" now={135000} open={(...target) => clicks.push(target)} openList={() => { lists++ }}
      team={team()} openTeam={() => clicks.push(["team"])}
      projects={showProjects() ? sameProject() ? { total: 1, open: 1, joined: project, focus: project }
        : { total: 2, open: 2, joined: project, focus: { ...project, id: "gateway" } } : undefined}
      openProjects={id => clicks.push(["projects", id])} />
  </box>, renderer)
  let cellWidth = 20
  Object.defineProperty(renderer, "resolution", { configurable: true, get: () => cellWidth ? { width: renderer.terminalWidth * cellWidth, height: renderer.terminalHeight * 44 } : null })
  const pair = { ...recent, name: "PR #406", observed: false, nodes: ["google/gemini-3-pro", "proxy-codex/gpt-6.3-astra"].map((model, i) => ({ ...worker, id: `agent-${i}`, model, status: "completed" })) }
  const recentImages = () => descendants(renderer.root.findDescendantById("sidebar-recent-recent")!).filter((n): n is ImageRenderable => n instanceof ImageRenderable)
  for (const protocol of ["kitty", "sixel"]) {
    setRuns([pair]); setMode("light"); setWidth(37); cellWidth = 0
    renderer.emit("capabilities", setRendererCapabilities(renderer, { terminal: { name: "WezTerm" }, kitty_graphics: protocol === "kitty", sixel: protocol === "sixel" }))
    await setup.flush()
    assert.equal(recentImages().length, 0)
    assert.match(screen(), /✦ +◎ +.*2\/2/)
    cellWidth = 17; renderer.emit("frame"); await setup.flush()
    const tail = async () => {
      const images = recentImages()
      assert.equal(images.length, 2, "Recent has one kind pill and one continuous model + gap + progress image")
      const strip = images[1]
      await strip.loadPromise
      assert.equal(strip.effectiveProtocol, protocol)
      assert.equal(strip.x + strip.width, width())
      const pill = pixelCapsuleCols("2/2", undefined, 5, cellWidth, 44)
      assert.equal(strip.width, 5 + pill)
      const raw = strip.image!.raw()
      assert.equal(raw.width, Math.round(strip.width * cellWidth))
      assert.equal(raw.height, 44)
      const bg = setup.captureSpans().lines[strip.y - 1].spans.find(s => s.text.includes("PR #406"))!.bg
      const expected = new Uint8Array(4 * cellWidth)
      for (let x = 0; x < cellWidth; x++) expected.set(bg.toInts(), x * 4)
      for (let y = 0; y < 44; y++) {
        const start = (y * raw.width + 4 * cellWidth) * 4
        assert.deepEqual(raw.data.subarray(start, start + expected.length), expected, "old right half must be covered by an opaque cell")
      }
      for (const [index, spec] of [MODEL_ICONS.gemini, MODEL_ICONS.openai].entries()) {
        const lease = acquireModelImage(renderer, spec, mode(), { bg })
        try {
          const icon = lease.image.raw()
          for (let y = 0; y < 44; y++) {
            const start = (y * raw.width + index * icon.width) * 4
            assert.deepEqual(raw.data.subarray(start, start + icon.width * 4), icon.data.subarray(y * icon.stride, y * icon.stride + icon.width * 4))
          }
        } finally { lease.release() }
      }
      return strip
    }
    const original = await tail(), source = original.source, y = original.y, kind = recentImages()[0].source
    const evidence = process.env.IOLAUS_QA_SIDEBAR_EVIDENCE
    if (evidence) {
      mkdirSync(evidence, { recursive: true })
      writeFileSync(`${evidence}/recent-${protocol}-170x44.rgba`, original.image!.raw().data)
    }
    for (const [cols, active] of [[38, false], [37, false], [37, true], [34, true], [44, false], [37, false]] as const) {
      setWidth(cols); setRuns([...(active ? [live] : []), structuredClone(pair)])
      await setup.flush()
      const current = await tail()
      assert.equal(current === original, true, "moving a Recent record must retain its placement node")
      assert.equal(current.source === source, true, "unchanged pixels should keep the same image")
      assert.equal(recentImages()[0].source === kind, true, "the kind must not re-upload on fresh RPC objects")
      assert.equal(current.y > y, active)
    }
    setRuns([{ ...pair, runID: "second" }, pair]); await setup.flush()
    const other = renderer.root.findDescendantById("sidebar-recent-second")!
    const copied = descendants(other).filter((n): n is ImageRenderable => n instanceof ImageRenderable)
    assert.equal(copied[1].source === source, true, "identical strips share a renderer-owned lease")
    assert.equal((await tail()) === original, true)
    setRuns([pair]); await setup.flush()
    assert.ok(source instanceof NativeImage && source.width === 170, "remaining user keeps the shared strip alive")
    setRuns([{ ...pair, status: "failed", name: "Updated title" }]); await setup.flush()
    assert.match(screen(), /Updated title/)
    assert.ok(recentImages()[1].source !== source, "status changes must invalidate progress")
    assert.throws(() => source.width, /disposed/, "last user retires the strip at idle")
    setRuns([pair]); await setup.flush(); await tail()
    for (const px of [18, 17]) {
      cellWidth = px; renderer.emit("frame"); await setup.flush(); await tail()
    }
    await setup.mockMouse.moveTo(4, original.y - 1); await setup.flush(); await tail()
    await setup.mockMouse.moveTo(55, 44); await setup.flush()
    const current = await tail()
    current.onError?.(new Error("QA strip error")); await setup.flush()
    assert.match(screen(), /✦ +◎ +.*2\/2/)
    assert.equal(recentImages().length, 1)
    cellWidth = 0; renderer.emit("frame"); await setup.flush()
    assert.equal(recentImages().length, 0, "unknown resolution must not use provisional images")
    cellWidth = 17; renderer.emit("frame"); await setup.flush(); await tail()
    setRuns([{ ...pair, nodes: pair.nodes.map(n => ({ ...n, model: "unknown/unknown" })) }]); await setup.flush()
    assert.equal(recentImages()[1].width, 5, "no empty slot or spacer for unrecognized families")
    setRuns([{ ...pair, nodes: pair.nodes.map(n => ({ ...n, model: "openai/gpt-6" })) }]); await setup.flush()
    assert.equal(recentImages()[1].width, 8, "one icon for duplicate families plus gap and progress")
    setRuns([pair]); cellWidth = 17.25; renderer.emit("frame"); await setup.flush()
    const fractional = recentImages()[1]
    await fractional.loadPromise
    assert.equal(fractional.image!.width, Math.round(fractional.width * cellWidth))
    assert.equal(fractional.image!.info().hasAlpha, false)
    setRuns([recent]); await setup.flush()
    const reviewedSources = recentImages().map(image => image.source)
    assert.equal(reviewedSources.length, 3)
    setRuns([structuredClone(recent)]); await setup.flush()
    assert.ok(recentImages().every((image, i) => image.source === reviewedSources[i]), "R2 pass image stability")
    setRuns([{ ...recent, nodes: recent.nodes.map(n => n.review ? { ...n, review: { round: 2, verdict: "fail" } } : n) }]); await setup.flush()
    assert.ok(recentImages()[1].source !== reviewedSources[1], "pass → fail updates the review icon")
  }
  cellWidth = 20; setRuns([live, recent])
  for (const protocol of ["plain", "tmux", "kitty", "sixel"] as const) for (const nextMode of ["dark", "light"] as const) for (const nextWidth of [34, 38, 44]) {
    await setup.mockMouse.moveTo(55, 44)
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
    assert.match(screen(), /\+2 more/)
    assert.match(screen(), /RECENT ─/)
    assert.match(screen(), /Inspect API/)
    assert.match(screen(), /4m 5s/)
    if (protocol === "plain" || protocol === "tmux") assert.match(screen(), /▱ All flows .6. +ctrl\+x +d +›/)
    const nav = renderer.root.findDescendantById("nav-iolaus.dag.show")!
    assert.equal(nav.y, row("Inspect API") + 2)
    assert.doesNotMatch(screen(), /Worktrees/)
    const card = renderer.root.findDescendantById("sidebar-recent-recent")!
    assert.equal(card.height, 2)
    assert.equal(card.x, 0)
    assert.equal(renderer.root.findDescendantById("sidebar-header")!.x, 0)
    assert.equal(renderer.root.findDescendantById("sidebar-active-live")!.x, 0)
    assert.equal(screen().split("\n")[row("RECENT")].trimEnd(), `RECENT ${"─".repeat(nextWidth - 7)}`)
    assert.equal(card.y, row("RECENT") + 1)
    assert.equal(row("╭"), 1)
    assert.equal(row("RECENT"), row("╰") + 1)
    const activeHeader = setup.captureSpans().lines[row("Capsule cards")].spans.find((span) => span.text.includes("Capsule"))!
    assert.deepEqual(activeHeader.bg.toInts(), theme().background.base.toInts())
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
      assert.match(screen(), /◈ Flow. +.R1 reviewing. *.▶ 0\/6/)
      assert.match(screen(), /↳ Calls. +.R2 pass.*2\/2/)
      assert.equal(screen().split("\n")[card.y + 1].indexOf("2/2") + 4, nextWidth)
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
      for (const parent of [card, renderer.root.findDescendantById("sidebar-active-live")!]) {
        const pills = descendants(parent).filter((child): child is ImageRenderable => child instanceof ImageRenderable && child.width > 2)
        assert.equal(pills.length, 3)
        assert.equal(pills[2].x + pills[2].width, nextWidth - (parent === card ? 0 : 2))
        const bounds = pills.map((image) => {
          const { data, width, height } = image.image!.raw()
          const occupied = Array.from({ length: width }, (_, column) => column).filter((column) => {
            const offset = (Math.floor(height * 0.465) * width + column) * 4
            return [0, 1, 2].some((channel) => data[offset + channel] !== data[channel])
          })
          if (image === pills[0]) {
            assert.equal(occupied[0], Math.max(1, Math.round(height * 0.04)))
            assert.ok(width - occupied.at(-1)! - 1 >= Math.round(height * 0.14))
          }
          return { left: image.x * 20 + occupied[0], right: image.x * 20 + occupied.at(-1)! }
        })
        assert.equal(pills[0].x, parent.x + 2)
        assert.equal(pills[1].x, pills[0].x + pills[0].width)
        assert.ok(bounds[1].left - bounds[0].right - 1 >= 8)
        measurements.push({ protocol, mode: nextMode, width: nextWidth, parent: parent.id, pixelLeftInset: bounds[0].left - pills[0].x * 20, pixelGap: bounds[1].left - bounds[0].right - 1 })
      }
      const count = descendants(renderer.root.findDescendantById("sidebar-header")!).find((child): child is ImageRenderable => child instanceof ImageRenderable)!
      const raw = count.image!.raw()
      const occupied = Array.from({ length: raw.width }, (_, column) => column).filter((column) => {
        const offset = (Math.floor(raw.height * 0.465) * raw.width + column) * 4
        return [0, 1, 2].some((channel) => raw.data[offset + channel] !== raw.data[channel])
      })
      assert.equal(count.x + count.width, nextWidth)
      assert.ok(Math.abs(raw.width - occupied.at(-1)! - 1 - raw.height * 0.06) <= 1)
    }
    const idle = setup.captureSpans().lines[row("Inspect API")].spans.find((span) => span.text.includes("Inspect"))!.bg
    assert.deepEqual(idle.toInts(), theme().background.base.toInts())
    const checkGreen = () => {
      if (nextMode !== "light") return
      for (const label of images.length ? ["✓"] : ["✓", "R2 pass"]) {
        const line = setup.captureSpans().lines[card.y + (label === "✓" ? 0 : 1)]
        const span = line.spans.find((span) => span.text.includes(label))!
        const [red, green, blue] = span.fg.toInts()
        assert.ok(green > red && green > blue, `${label}: ${span.fg.toInts()}`)
        assert.ok(contrastRatio(span.fg, span.bg) >= 4.5)
        measurements.push({ protocol, mode: nextMode, width: nextWidth, label, fg: span.fg.toInts(), bg: span.bg.toInts(), contrast: contrastRatio(span.fg, span.bg) })
      }
    }
    checkGreen()
    await setup.mockMouse.moveTo(card.x + 2, card.y)
    await setup.flush()
    const hovered = setup.captureSpans().lines[row("Inspect API")].spans.find((span) => span.text.includes("Inspect"))!
    assert.ok(contrastRatio(hovered.bg, idle) >= 1.05)
    assert.ok(contrastRatio(hovered.fg, hovered.bg) >= 4.5)
    checkGreen()
    for (const surface of [idle, hovered.bg]) for (const tone of ["flow", "calls", "warning", "error", "info", "worktree", "reference", "neutral"] as const) {
      const fill = capsuleColors({ ...theme(), background: { base: surface } }, nextMode, tone).bg
      assert.ok(nextMode === "light" ? relativeLuminance(fill) < relativeLuminance(surface) : relativeLuminance(fill) > relativeLuminance(surface))
    }
    for (const line of setup.captureSpans().lines.slice(card.y, card.y + 2)) for (const span of line.spans) {
      if (span.text.trim() && !/[\uE0B6\uE0B4\u2580-\u259f]/.test(span.text)) assert.ok(contrastRatio(span.fg, span.bg) >= 4.5, `${span.text}: ${contrastRatio(span.fg, span.bg)}`)
    }
    const backdrop = async () => {
      const image = descendants(nav).find((child): child is ImageRenderable => child instanceof ImageRenderable)
      if (!image) return setup.captureSpans().lines[nav.y].spans[0].bg
      await image.loadPromise
      const { data, width } = image.image!.raw()
      const i = (22 * width + 300) * 4
      return RGBA.fromInts(data[i], data[i + 1], data[i + 2], data[i + 3])
    }
    const entryIdle = await backdrop()
    assert.deepEqual(entryIdle.toInts(), idle.toInts(), `${protocol} idle ${nextWidth}`)
    await setup.mockMouse.moveTo(4, nav.y)
    await setup.flush()
    const entryHover = await backdrop()
    assert.ok(contrastRatio(entryHover, entryIdle) >= 1.05, `hover ${protocol} ${nextMode} ${entryHover.toInts()} vs ${entryIdle.toInts()}`)
    assert.deepEqual(entryHover.toInts(), RGBA.fromHex(nextMode === "light" ? "#e5e7e8" : "#303438").toInts())
    if (protocol === "kitty" || protocol === "sixel") {
      const image = descendants(nav).find((child): child is ImageRenderable => child instanceof ImageRenderable)!
      await image.loadPromise
      const { width, height, data } = image.image!.raw()
      const at = (x: number, y: number) => [...data.slice((y * width + x) * 4, (y * width + x + 1) * 4)]
      assert.equal(height, 44)
      assert.equal(width, nextWidth * 20)
      for (let x = 0; x < width; x++) {
        for (const y of [0, 1, 42, 43]) assert.deepEqual(at(x, y), entryIdle.toInts(), `${protocol} inset ${x},${y}`)
        if (x >= 9 && x < width - 9) for (const y of [2, 41]) assert.deepEqual(at(x, y), entryHover.toInts())
      }
      const ink = (x: number) => Array.from({ length: 40 }, (_, y) => y + 2).filter(y => at(x, y).join() !== entryHover.toInts().join())
      assert.equal(ink(235).length, 27)
      assert.equal(ink(width - 57).length, 28)
      assert.ok(ink(width - 12).length > 0, "arrow ink")
      assert.deepEqual(at(0, 2), entryIdle.toInts(), "rounded corner")
    }
    measurements.push({ protocol, mode: nextMode, width: nextWidth, recentHoverContrast: contrastRatio(hovered.bg, idle), entryIdleContrast: contrastRatio(entryIdle, idle), entryHoverContrast: contrastRatio(entryHover, entryIdle) })
    samples.push(`${protocol} ${nextMode} ${nextWidth}\n${screen().trimEnd()}`)
  }
  renderer.emit("capabilities", setRendererCapabilities(renderer, { multiplexer: "tmux" }))
  for (const nextMode of ["dark", "light"] as const) for (const nextWidth of [34, 44]) {
    setWidth(nextWidth); setMode(nextMode); setRuns([{ ...live, nodes: live.nodes.map(n => ({ ...n, reference: n.id, worktreeSet: "rollout" })) }]); await setup.flush()
    const line = row("▦ 5 repos")
    assert.doesNotMatch(screen(), /rollout/)
    assert.ok(line >= 0 && measureEditText(screen().split("\n")[line].trimEnd(), { widthMethod: renderer.widthMethod }) <= nextWidth)
    for (const token of ["▦", "5 repos", "⎇", "fix/sidebar"]) {
      const span = setup.captureSpans().lines[line].spans.find(s => s.text.includes(token))!
      const contrast = contrastRatio(span.fg, span.bg); assert.ok(contrast >= 4.5); measurements.push({ nextMode, nextWidth, token, contrast })
    }
    samples.push(`set ${nextMode} ${nextWidth}\n${screen().trimEnd()}`)
  }
  setWidth(44)
  await setup.flush()
  setRuns([live, recent, { ...recent, runID: "older", updatedAt: recent.updatedAt - 1000 }])
  await setup.flush()
  const firstRecent = renderer.root.findDescendantById("sidebar-recent-recent")!
  const secondRecent = renderer.root.findDescendantById("sidebar-recent-older")!
  assert.equal(secondRecent.y, firstRecent.y + firstRecent.height)
  const pillLine = screen().split("\n")[firstRecent.y + 1]
  assert.equal(pillLine.indexOf("↳ Calls"), firstRecent.x + 3)
  assert.match(pillLine, /↳ Calls +R2 pass +◎ +✳ +2\/2/)
  setRuns([live, recent])
  await setup.flush()
  await setup.mockMouse.click(4, 0, MouseButtons.RIGHT)
  await setup.flush()
  assert.match(screen(), /▼ Iolaus/)
  await setup.mockMouse.click(40, 0)
  await setup.flush()
  assert.match(screen(), /▶ Iolaus \(1 running · 6\)/)
  assert.doesNotMatch(screen(), /RECENT|All flows|Capsule cards/)
  await setup.mockMouse.click(4, 0)
  await setup.flush()
  await setup.mockMouse.click(8, row("Task 0"))
  assert.deepEqual(clicks.pop(), ["live", "node-0"])
  await setup.flush()
  await setup.mockMouse.click(6, row("+2 more"))
  assert.deepEqual(clicks.pop(), ["live"])
  await setup.flush()
  await setup.mockMouse.click(6, row("Inspect API"))
  assert.deepEqual(clicks.pop(), ["recent"])
  await setup.flush()
  await setup.mockMouse.click(6, row("All flows"))
  assert.equal(lists, 1)
  for (const status of ["waiting_approval", "waiting_input", "host_prompt"] as const) {
    const next = { ...live, status: "paused", nodes: [{ ...worker, id: "attention", title: "Attention", kind: status === "waiting_approval" ? "gate" : "agent", status: status === "host_prompt" ? "running" : status,
      ...(status === "waiting_input" ? { question: { id: "q", text: "Pick?", phase: "awaiting_answer" as const, createdAt: 1 } } : {}),
      ...(status === "host_prompt" ? { hostPrompts: [{ kind: "form" as const, id: "prompt", sessionID: "child", directory: "/qa", title: "Choose" }] } : {}) }] }
    setRuns([next, recent])
    await setup.flush()
    const border = setup.captureSpans().lines[row("╭")].spans.find((span) => span.text.includes("╭"))!
    assert.deepEqual(border.fg.toInts(), sidebarCardBorderColor(next, theme(), mode()).toInts())
    assert.doesNotMatch(screen(), /\[object Object\]/)
    for (const size of [34, 38, 44]) {
      setWidth(size); await setup.flush()
      const line = screen().split("\n")[row("Attention")]
      if (status === "waiting_approval") assert.match(line, size === 44 ? /⏸ ◇ Attention +a +approve +r +reject/ : /⏸ ◇ Attention +a +r +│/)
      if (status === "host_prompt") assert.match(line, /Attention +p +prompt/)
      if (status === "waiting_input") assert.match(line, /Attention +i +reply/)
      const spans = setup.captureSpans().lines[row("Attention")].spans
      for (const key of status === "waiting_approval" ? ["a", "r"] : [status === "host_prompt" ? "p" : "i"]) {
        const cap = spans.find(span => span.text.trim() === key)!
        assert.notDeepEqual(cap.bg.toInts(), theme().background.base.toInts())
        assert.ok(contrastRatio(cap.fg, cap.bg) >= 4.5)
      }
    }
    await setup.mockMouse.click(4, 0)
    await setup.flush()
    assert.match(screen(), /▶ Iolaus \(1 waiting · 6\)/)
    await setup.mockMouse.click(4, 0)
    await setup.flush()
  }
  setRuns([live, { ...recent, nodes: recent.nodes.map((node) => node.review ? { ...node, review: { round: 2, verdict: "fail" } } : node) }])
  await setup.flush()
  assert.match(screen(), /R2 fail/)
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
  setTeam({ done: 2, total: 2 }); setRuns([recent]); setHomeRepo({ references: 2 }); setShowProjects(true)
  for (const protocol of ["kitty", "sixel", "tmux"] as const) for (const nextMode of ["dark", "light"] as const) for (const size of [34, 38, 44]) {
    renderer.emit("capabilities", setRendererCapabilities(renderer, { terminal: { name: "WezTerm" }, multiplexer: protocol === "tmux" ? "tmux" : undefined, kitty_graphics: protocol === "kitty", sixel: protocol === "sixel" }))
    setMode(nextMode); setWidth(size); await setup.flush()
    const entry = renderer.root.findDescendantById("nav-iolaus.team.show")!
    assert.equal(entry.y, 1); assert.equal(entry.width, size); assert.equal(row("RECENT"), 2)
    assert.equal(renderer.root.findDescendantById("nav-iolaus.dag.show")!.y, 5)
    assert.equal(screen().split("\n")[6].trimEnd(), "─".repeat(size))
    if (protocol === "tmux") assert.match(screen(), /◈ Team +2\/2 +›/)
    else assert.ok(descendants(entry).some(child => child instanceof ImageRenderable && child.width === size))
    await setup.mockMouse.click(size - 1, entry.y)
    assert.deepEqual(clicks.pop(), ["team"])
  }
  setRuns([live]); setTeam({ done: 0, total: 1 }); await setup.flush()
  assert.match(screen(), /◈ Team +0\/1 +›/); assert.equal(row("╭"), 2)
  await setup.mockMouse.click(4, 0); await setup.flush(); assert.doesNotMatch(screen(), /◈ Team/)
  await setup.mockMouse.click(4, 0); await setup.flush(); assert.equal(row("◈ Team"), 1)
  setTeam(undefined); setShowProjects(false); await setup.flush(); assert.equal(row("◈ Team"), -1)
  renderer.emit("capabilities", setRendererCapabilities(renderer, { multiplexer: "tmux" }))
  setWidth(34); setRuns([]); setTotal(0); setHomeRepo({ references: 2 })
  for (const nextMode of ["dark", "light"] as const) {
    setMode(nextMode)
    await setup.mockMouse.moveTo(55, 44)
    await setup.flush()
    assert.match(screen(), /⎇ Worktrees +2 +ctrl\+x +h +›/)
    assert.doesNotMatch(screen(), /All flows/)
    const homeLine = setup.captureSpans().lines[row("Worktrees")]
    for (const span of homeLine.spans) if (span.text.trim()) assert.ok(contrastRatio(span.fg, span.bg) >= 4.5)
    await setup.mockMouse.click(6, row("Worktrees"))
    await setup.mockMouse.click(4, 0)
    await setup.flush()
    assert.doesNotMatch(screen(), /Worktrees|All flows/)
    await setup.mockMouse.click(4, 0)
    await setup.flush()
    assert.match(screen(), /Worktrees +2/)
    setTotal(6)
    setRuns([recent, { ...recent, runID: "second" }, { ...recent, runID: "third" }])
    await setup.flush()
    assert.equal(row("RECENT"), 1)
    assert.deepEqual(screen().split("\n").flatMap((line, i) => line.includes("Inspect API") ? [i] : []), [2, 4, 6])
    assert.equal(screen().split("\n")[0].trimEnd(), "▼ Iolaus")
    assert.equal(row("All flows"), 8)
    assert.equal(screen().split("\n")[9].trimEnd(), "─".repeat(width()))
    assert.equal(row("Worktrees"), 10)
    const allLine = setup.captureSpans().lines[row("All flows")].spans.find(s => s.text.includes("All flows"))!
    const homeSpan = setup.captureSpans().lines[row("Worktrees")].spans.find(s => s.text.includes("Worktrees"))!
    assert.deepEqual(homeSpan.bg.toInts(), allLine.bg.toInts())
    assert.equal(screen().split("\n")[row("All flows")].indexOf("▱"), screen().split("\n")[row("Worktrees")].indexOf("⎇"))
    setShowProjects(true)
    await setup.flush()
    assert.deepEqual(["All flows", "Projects", "Joined", "Focus", "Worktrees"].map(label => row(label)), [8, 10, 11, 12, 13])
    for (const cols of [44, 38, 34]) {
      setWidth(cols); await setup.flush()
      const lines = screen().split("\n")
      assert.match(lines[10], /◫ Projects +2 +›/)
      assert.equal(lines[10].indexOf("2"), lines[13].indexOf("2"))
      assert.equal(lines[10].indexOf("›"), lines[13].indexOf("›"))
      for (const line of lines.slice(11, 13)) {
        assert.equal(line.indexOf("Studio"), 13)
        assert.ok(measureEditText(line.trimEnd(), { widthMethod: renderer.widthMethod }) <= cols)
        assert.ok(line.trimEnd().endsWith("…"))
      }
      for (const line of setup.captureSpans().lines.slice(10, 14)) for (const span of line.spans) {
        if (span.text.trim()) assert.ok(contrastRatio(span.fg, span.bg) >= 4.5, span.text)
      }
      samples.push(`projects ${nextMode} ${cols}\n${lines.slice(8, 14).join("\n")}`)
    }
    await setup.mockMouse.click(30, 12)
    assert.deepEqual(clicks.pop(), ["projects", "gateway"])
    setSameProject(true); setRuns([]); setTotal(2)
    await setup.mockMouse.moveTo(55, 44); await setup.flush()
    assert.deepEqual(["Iolaus", "All flows", "Projects", "Studio", "Worktrees"].map(row), [0, 1, 3, 4, 5])
    assert.doesNotMatch(screen(), /No active flows|Joined|Focus/)
    assert.match(screen(), /● ◆ +Studio/)
    assert.equal(screen().match(/Studio/g)?.length, 1)
    await setup.mockMouse.moveTo(8, 4); await setup.flush()
    assert.match(screen(), /Joined \+ Focus +Studio/)
    assert.equal(row("Worktrees"), 5)
    await setup.mockMouse.click(8, 4)
    assert.deepEqual(clicks.pop(), ["projects", "studio"])
    setSameProject(false); setShowProjects(false)
    setRuns([]); setTotal(0)
  }
  assert.equal(homes, 2)
  setHomeRepo({ references: 10 }); setTotal(4); setRuns([recent]); setSameProject(true); setShowProjects(true)
  renderer.emit("capabilities", setRendererCapabilities(renderer, { terminal: { name: "WezTerm" }, kitty_graphics: true, multiplexer: undefined }))
  await setup.flush()
  const leading = async (command: string) => {
    const icon = descendants(renderer.root.findDescendantById(`nav-iolaus.${command}.show`)!).find((child): child is ImageRenderable => child instanceof ImageRenderable)!
    await icon.loadPromise
    assert.equal(icon.width, 34)
    return icon.image!.raw().data
  }
  assert.notDeepEqual(await leading("homerepo"), await leading("dag"))
  const projectPixels = await leading("projects")
  assert.notDeepEqual(projectPixels, await leading("homerepo"))
  assert.notDeepEqual(projectPixels, await leading("dag"))
  const projectRow = renderer.root.findDescendantById("nav-iolaus.projects.show")!
  await setup.mockMouse.moveTo(30, projectRow.y); await setup.flush()
  assert.notDeepEqual(projectPixels, await leading("projects"))
  await setup.mockMouse.click(30, projectRow.y)
  assert.deepEqual(clicks.pop(), ["projects", undefined])
  for (const protocol of ["kitty", "sixel"] as const) for (const nextMode of ["light", "dark"] as const) for (const cols of [34, 38, 44]) {
    setMode(nextMode); setWidth(cols)
    renderer.emit("capabilities", setRendererCapabilities(renderer, { terminal: { name: "WezTerm" }, multiplexer: undefined,
      kitty_graphics: protocol === "kitty", sixel: protocol === "sixel" }))
    await setup.mockMouse.moveTo(55, 44); await setup.flush()
    const testFallback = protocol === "sixel" && nextMode === "dark" && cols === 44
    for (const [offset, id] of ["nav-iolaus.projects.show", "sidebar-project-joined-focus", "nav-iolaus.homerepo.show"].entries()) {
      const box = renderer.root.findDescendantById(id)!
      const nav = id.startsWith("nav-")
      const marks = descendants(box).filter((node): node is ImageRenderable => node instanceof ImageRenderable)
      assert.equal(marks.length, nav ? 1 : 2)
      for (const mark of marks) {
        await mark.loadPromise
        assert.equal(mark.effectiveProtocol, protocol)
        assert.equal(mark.y, projectRow.y + offset)
        assert.equal(mark.width, nav ? cols : 2)
        if (!nav) assert.equal(screen().split("\n")[mark.y].indexOf("Studio"), 7)
        if (testFallback) mark.onError?.(new Error("QA project icon fallback"))
      }
    }
    if (!testFallback) continue
    await setup.flush()
    assert.match(screen(), /◫ Projects +\uE0B61\uE0B4 +›/)
    assert.match(screen(), /● ◆ +Studio/)
  }
  setShowProjects(false); await setup.flush()
  await setup.mockMouse.click(0, renderer.root.findDescendantById("nav-iolaus.homerepo.show")!.y)
  assert.equal(homes, 3)
  setRuns([]); setTotal(0)
  setHomeRepo({ references: 0 }); await setup.flush()
  assert.doesNotMatch(screen(), /Worktrees/)
  renderer.emit("capabilities", setRendererCapabilities(renderer, { terminal: { name: "unknown" }, kitty_graphics: false, sixel: false }))
  setWidth(34); setRuns([failedReviewGate(live)]); setTotal(1)
  await setup.flush()
  assert.match(screen(), /Flow +R fail +⏸ 11\/12/)
  assert.match(screen(), /\+8 more/)
  const evidence = process.env.IOLAUS_QA_SIDEBAR_EVIDENCE
  if (evidence) { mkdirSync(evidence, { recursive: true }); writeFileSync(`${evidence}/renderer-samples.txt`, samples.join("\n")); writeFileSync(`${evidence}/measurements.json`, JSON.stringify(measurements, null, 2)) }
  console.log("SIDEBAR_RENDER_PASS: 24 dark/light 34/38/44 plain/tmux/Kitty/Sixel cases; collapse, attention, worktree, cap, recent, contrast and navigation")
} finally {
  await setup.dispose()
}
