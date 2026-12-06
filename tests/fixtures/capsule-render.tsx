import assert from "node:assert/strict"
import { RGBA, measureEditText } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities } from "@opentui/core/testing"
import { render } from "@opentui/solid"
import { Show, createSignal } from "solid-js"
import { Capsule, CapsuleRow, roundedCapsuleSupport } from "../../src/tui/capsule"
import { capsuleColors, detailMetaBackdrop, type ThemeMode } from "../../src/tui/view"

for (const key of ["TMUX", "STY", "TERM_PROGRAM", "WEZTERM_EXECUTABLE", "KITTY_WINDOW_ID", "GHOSTTY_RESOURCES_DIR"]) delete process.env[key]
const setup = await createTestRenderer({ width: 100, height: 5 })
const renderer = setup.renderer
const [shown, setShown] = createSignal(true)
const [width, setWidth] = createSignal(38)
const [mode, setMode] = createSignal<ThemeMode>("dark")
const [cards, setCards] = createSignal(false)
const [cardWidth, setCardWidth] = createSignal(27)
const [alias, setAlias] = createSignal("opencode-iolaus-a")
const [worktree, setWorktree] = createSignal(true)
const [branch, setBranch] = createSignal("iolaus/056f1e73-a")
const [caps, setCaps] = createSignal(true)
const [compactWidth, setCompactWidth] = createSignal(0)
const text = RGBA.fromHex("#eeeeee")
const theme = () => ({
  background: { base: RGBA.fromHex(mode() === "dark" ? "#121212" : "#ffffff") },
  text: { base: text, muted: text, action: { primary: { base: text } }, feedback: { success: { base: text }, warning: { base: text }, error: { base: text } } },
})
const metaBg = () => detailMetaBackdrop(theme(), mode())
const colors = () => capsuleColors(theme(), mode(), "worktree")
const neutral = () => capsuleColors({ ...theme(), background: { base: metaBg() } }, mode(), "neutral")
const before = renderer.listenerCount("capabilities")
function Rows() {
  const rounded = roundedCapsuleSupport(renderer)
  return <box width={width()} backgroundColor={theme().background.base}>
    <CapsuleRow width={width()} rounded={rounded()} labels={[
      { text: "@repo-a", ...capsuleColors(theme(), mode(), "reference") },
      { icon: "⎇", text: "feature/very-long-branch-that-must-truncate", ...colors() },
    ]} />
    <box width="100%" backgroundColor={metaBg()} flexDirection="row">
      <text width={10} flexShrink={0}>Worktree</text>
      <Capsule text="⎇ feature/very-long-branch-that-must-truncate" rounded={rounded()} {...neutral()} surface={metaBg()} />
    </box>
  </box>
}
function Card() {
  return <box width={cardWidth()} flexShrink={0} flexDirection="column" paddingLeft={1} paddingRight={1} border borderStyle="rounded">
    <CapsuleRow width={cardWidth() - 4} rounded={caps()} labels={[
      { text: `@${alias()}`, ...capsuleColors(theme(), mode(), "reference") },
      ...(worktree() ? [{ icon: "⎇", text: branch(), ...colors() }] : []),
    ]} />
  </box>
}
try {
  setRendererCapabilities(renderer, { terminal: { name: "unknown" } })
  await render(() => <box backgroundColor={theme().background.base}>
    <Show when={shown()}><Rows /></Show>
    <Show when={cards()}><box flexDirection="row" gap={1}><Card /><Card /></box></Show>
    <Show when={compactWidth()}><Capsule icon="⎇" text="branch" width={compactWidth()} rounded={caps()} {...colors()} /></Show>
  </box>, renderer)
  await setup.flush()
  assert.equal(renderer.listenerCount("capabilities"), before + 1)
  assert.match(setup.captureCharFrame(), / @\S+ /)
  assert.doesNotMatch(setup.captureCharFrame(), /\uE0B6|\uE0B4/)
  renderer.emit("capabilities", setRendererCapabilities(renderer, { terminal: { name: "WezTerm" } }))
  for (const nextMode of ["light", "dark"] as const) for (const nextWidth of [38, 22, 14]) {
    setMode(nextMode)
    setWidth(nextWidth)
    await setup.flush()
    await setup.renderOnce()
    const lines = setup.captureCharFrame().split("\n")
    assert.match(lines[0], /^\uE0B6[^\uE0B4]+\uE0B4 \uE0B6/, lines[0])
    assert.equal(lines[0].trimEnd().length, nextWidth)
    assert.ok(lines[0].trimEnd().endsWith("\uE0B4"), lines[0])
    assert.ok(lines[1].trimEnd().endsWith("\uE0B4"), lines[1])
    const spans = setup.captureSpans().lines
    for (const [row, surface, fill] of [[0, theme().background.base, colors().bg], [1, metaBg(), neutral().bg]] as const) {
      const caps = spans[row].spans.filter((span) => span.text.includes("\uE0B6") || span.text.includes("\uE0B4"))
      const last = caps.at(-1)!
      assert.deepEqual(last.fg.toInts(), fill.toInts())
      assert.deepEqual(last.bg.toInts(), surface.toInts())
      assert.equal(last.text.trim(), "\uE0B4")
    }
  }
  renderer.emit("capabilities", setRendererCapabilities(renderer, { terminal: { name: "kitty" }, multiplexer: "tmux" }))
  await setup.flush()
  assert.doesNotMatch(setup.captureCharFrame(), /\uE0B6|\uE0B4/)
  setShown(false)
  await setup.flush()
  assert.equal(renderer.listenerCount("capabilities"), before)
  setCards(true)
  let layouts = 0
  for (const rounded of [true, false]) for (const nextWidth of [24, 25, 26, 27, 28, 29, 30, 38, 44]) for (const hasWorktree of [true, false]) for (let length = 1; length <= 40; length++) {
    setCaps(rounded)
    setCardWidth(nextWidth)
    setWorktree(hasWorktree)
    setAlias(("opencode-iolaus-upstream-reference-alias-a").slice(0, length))
    setMode(length % 2 ? "light" : "dark")
    await setup.flush()
    await setup.renderOnce()
    const line = setup.captureCharFrame().split("\n")[1]
    const context = JSON.stringify({ rounded, nextWidth, hasWorktree, length, line })
    assert.equal(line[0], "│", context)
    assert.equal(line[nextWidth - 1], "│", context)
    assert.equal(line[nextWidth], " ", context)
    assert.equal(line[nextWidth + 1], "│", context)
    assert.equal(line[2 * nextWidth], "│", context)
    assert.equal(line.slice(2 * nextWidth + 1).trim(), "", context)
    for (const start of [0, nextWidth + 1]) {
      const content = line.slice(start + 1, start + nextWidth - 1)
      assert.match(content, /@/, context)
      if (length <= 6) assert.ok(content.includes(`@${alias()}`), context)
      if (hasWorktree) assert.match(content, /⎇\s*\S/, context)
      if (rounded) {
        assert.equal(content.match(/\uE0B6/g)?.length, hasWorktree ? 2 : 1, context)
        assert.equal(content.match(/\uE0B4/g)?.length, hasWorktree ? 2 : 1, context)
        assert.doesNotMatch(content, /\uE0B6\s*\uE0B4/, context)
      } else assert.doesNotMatch(content, /\uE0B6|\uE0B4/, context)
    }
    if (hasWorktree) {
      const spans = setup.captureSpans().lines[1].spans
      const icons = spans.filter((span) => span.text.includes("⎇"))
      assert.equal(icons.length, 2, context)
      for (const icon of icons) {
        assert.deepEqual(icon.fg.toInts(), colors().iconFg!.toInts(), context)
        assert.deepEqual(icon.bg.toInts(), colors().bg.toInts(), context)
      }
      const branches = spans.filter((span) => span.text.trim() && !/[⎇\uE0B6\uE0B4]/.test(span.text) && span.bg.toInts().join() === colors().bg.toInts().join())
      assert.equal(branches.length, 2, context)
      for (const label of branches) assert.deepEqual(label.fg.toInts(), colors().fg.toInts(), context)
    }
    if ([24, 27, 30].includes(nextWidth) && hasWorktree && [1, 17, 40].includes(length)) console.log(`CAPSULE_CARD_SAMPLE ${context}`)
    layouts++
  }
  console.log(`CAPSULE_CARD_LAYOUTS_PASS ${layouts}`)
  console.log("CAPSULE_ICON_COLORS_PASS")
  for (const rounded of [true, false]) for (const nextWidth of [24, 27, 30, 44]) for (const [nextAlias, nextBranch] of [
    ["o", "main"],
    ["opencode-iolaus-upstream", "a"],
    ["项目仓库", "feature/分支改进-e\u0301"],
    ["re\u0301fe\u0301rence-longue", "feature/very-long-branch-name-that-must-truncate"],
  ]) {
    setCaps(rounded)
    setCardWidth(nextWidth)
    setWorktree(true)
    setAlias(nextAlias)
    setBranch(nextBranch)
    await setup.flush()
    const line = setup.captureCharFrame().split("\n")[1]
    const context = JSON.stringify({ rounded, nextWidth, nextAlias, nextBranch, line })
    const sections = line.split("│")
    assert.equal(sections.length, 5, context)
    assert.equal(sections[0], "", context)
    assert.equal(sections[2], " ", context)
    assert.equal(sections[4].trim(), "", context)
    for (const content of [sections[1], sections[3]]) {
      assert.equal(measureEditText(content, { widthMethod: renderer.widthMethod }), nextWidth - 2, context)
      assert.match(content, /@/, context)
      assert.match(content, /⎇/, context)
      assert.doesNotMatch(content, /\uE0B6\s*\uE0B4/, context)
      if (nextAlias === "o") assert.ok(content.includes("@o") && content.includes("⎇ main"), context)
      if (nextBranch === "a") assert.ok(content.includes("⎇ a"), context)
    }
    console.log(`CAPSULE_TEXT_SAMPLE ${context}`)
  }
  console.log("CAPSULE_TEXT_LAYOUTS_PASS 32")
  setCards(false)
  for (const rounded of [true, false]) for (const nextWidth of [3, 4, 5, 6, 8]) {
    setCaps(rounded)
    setCompactWidth(nextWidth)
    await setup.flush()
    const line = setup.captureCharFrame().split("\n")[0]
    assert.equal(line.slice(nextWidth).trim(), "")
    assert.ok(line.slice(1, nextWidth - 1).trim(), JSON.stringify({ rounded, nextWidth, line }))
    if (nextWidth >= 4) assert.match(line, /⎇\s*\S/)
    else assert.doesNotMatch(line, /⎇/)
    if (rounded) {
      assert.equal(line[0], "\uE0B6")
      assert.equal(line[nextWidth - 1], "\uE0B4")
    }
  }
  console.log("CAPSULE_COMPACT_LAYOUTS_PASS 10")
  console.log("CAPSULE_RENDER_PASS")
} finally {
  await setup.dispose()
}
