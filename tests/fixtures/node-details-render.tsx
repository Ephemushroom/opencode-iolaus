import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import type { Context } from "@opencode/plugin/tui/context"
import { RGBA, TextAttributes, TextRenderable } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import { render } from "@opentui/solid"
import { createMemo, createSignal } from "solid-js"
import { InlineMarkdownText, inlineMarkdownChunks } from "../../src/tui/inline-markdown.tsx"
import { NodeDetails } from "../../src/tui/node-details"
import type { DialogActions } from "../../src/tui/dialog-actions"
import { detailLayout } from "../../src/tui/layout"
import { calibrateColor, contrastRatio, type DagViewRun, type ThemeMode } from "../../src/tui/view"

const setup = await createTestRenderer({ width: 160, height: 22 })
const { renderer } = setup
const [mode, setMode] = createSignal<ThemeMode>("dark")
const [width, setWidth] = createSignal(150)
const [text, setText] = createSignal("plain **bold** *italic* ~~old~~ `code` [docs](https://example.test)")
const [bold, setBold] = createSignal(false)
const [semantic, setSemantic] = createSignal(false)
const [token, setToken] = createSignal("#888888")
const theme = createMemo(() => ({
  background: { base: RGBA.fromHex(mode() === "dark" ? "#121212" : "#ffffff") },
  markdown: { strong: RGBA.fromHex(token()), emphasis: RGBA.fromHex(token()), code: RGBA.fromHex(token()), linkText: RGBA.fromHex(token()), link: RGBA.fromHex(token()), heading: RGBA.fromHex(token()), listItem: RGBA.fromHex(token()), blockQuote: RGBA.fromHex(token()) },
  syntax: Object.fromEntries(["comment", "string", "number", "keyword", "function", "variable", "type", "operator", "punctuation"].map((name) => [name, RGBA.fromHex(token())])),
  text: {
    base: RGBA.fromHex(mode() === "dark" ? "#eeeeee" : "#202020"), muted: RGBA.fromHex(mode() === "dark" ? "#aaaaaa" : "#666666"),
    action: { primary: { base: RGBA.fromHex("#5588cc") } },
    feedback: { success: { base: RGBA.fromHex("#339966") }, warning: { base: RGBA.fromHex("#bb9922") }, error: { base: RGBA.fromHex("#dd4444") } },
  },
}))
const context = { renderer, get themeMode() { return mode() } } as Context
const parent = { id: "1-parent", title: "**Parent**", kind: "agent", agent: "quick", model: "", status: "completed", attempt: 1, dependsOn: [] }
const [run, setRun] = createSignal<DagViewRun>({
  runID: "titles", name: "**Title**", status: "running", generation: 1, createdAt: 1, updatedAt: 2, observed: true,
  nodes: [parent, { ...parent, id: "step_*_1", title: "**Build** `model_api_selection`", status: "running", dependsOn: [parent.id] }],
})
const current = () => run().nodes[1]
const layout = createMemo(() => detailLayout(width(), true))
const actions = {
  waiting: () => false, answerable: () => false, hasPendingPrompt: () => false, retryable: () => false, hasSession: () => false,
  effectiveHostPrompts: () => [],
} as unknown as DialogActions
const samples: string[] = []
try {
  await render(() => <box width={width()} backgroundColor={theme().background.base}>
    <InlineMarkdownText id="inline-probe" width={width()} height={1} theme={theme()} mode={mode()} fg={theme().text.base}
      prefix="step_*_1 · " text={text()} suffix=" #2 " bold={bold()} semantic={semantic()} />
    <text height={1}>SEPARATOR</text>
    <NodeDetails context={context} theme={() => theme() as Context["theme"]} run={run} current={current} selected={() => current().id}
      layout={layout} contentWidth={width} bodyHeight={() => 16} detailOpen={() => true} activeTab={() => undefined} canSwitchTab={() => false}
      frame={() => 0} directory={() => "/project"} actions={actions} onClose={() => {}} onSelectTab={() => {}} ref={() => {}} />
  </box>, renderer)
  for (const nextMode of ["dark", "light"] as const) {
    setMode(nextMode)
    await setup.flush()
    const screen = setup.captureCharFrame()
    assert.match(screen.split("\n")[0], /step_\*_1 · plain bold italic old code docs #2/)
    assert.match(screen, /step_\*_1 · Build model_api_selection/)
    assert.doesNotMatch(screen, /\*\*|`/)
    const spans = setup.captureSpans().lines[0].spans
    const spanFor = (label: string) => spans.find((span) => label === "plain" ? span.text.includes(label) : span.text.trim() === label)!
    assert.deepEqual(spanFor("plain").fg.toInts(), theme().text.base.toInts())
    assert.equal(spanFor("bold").attributes & TextAttributes.BOLD, TextAttributes.BOLD)
    assert.equal(spanFor("italic").attributes & TextAttributes.ITALIC, TextAttributes.ITALIC)
    assert.equal(spanFor("old").attributes & TextAttributes.STRIKETHROUGH, TextAttributes.STRIKETHROUGH)
    assert.equal(spanFor("docs").attributes & TextAttributes.UNDERLINE, TextAttributes.UNDERLINE)
    for (const label of ["bold", "italic", "old", "code", "docs"]) assert.ok(contrastRatio(spanFor(label).fg, theme().background.base) >= 4.5)
    const probe = renderer.root.findDescendantById("inline-probe") as TextRenderable
    assert.equal(probe.chunks.find((chunk) => chunk.text === "docs")?.link?.url, "https://example.test")
    assert.equal(probe.wrapMode, "none")
    assert.equal(probe.truncate, true)
    samples.push(`${nextMode} wide\n${screen}`)
  }
  const original = run()
  setRun({ ...original, observed: false, reviewRounds: 3, nodes: [parent, { ...current(), status: "completed", review: { round: 2, verdict: "pass" } }] })
  await setup.flush()
  assert.match(setup.captureCharFrame(), /Review passed · round 2 of 3/)
  setRun(original)
  setToken("#007744")
  setBold(true)
  await setup.flush()
  assert.deepEqual(setup.captureSpans().lines[0].spans.find((span) => span.text.includes("bold"))!.fg.toInts(), calibrateColor(theme().markdown.strong, theme(), mode()).toInts())
  for (const chunk of (renderer.root.findDescendantById("inline-probe") as TextRenderable).chunks) assert.equal(chunk.attributes! & TextAttributes.BOLD, TextAttributes.BOLD)
  setSemantic(true)
  await setup.flush()
  for (const label of ["bold", "italic"]) assert.deepEqual(setup.captureSpans().lines[0].spans.find((span) => span.text.includes(label))!.fg.toInts(), theme().text.base.toInts())
  const styled = inlineMarkdownChunks([{ text: "**bold** *italic*", markdown: true }], { theme: theme(), fg: theme().text.feedback.error.base, semantic: true })
  assert.ok(styled.every((chunk) => chunk.fg === theme().text.feedback.error.base))
  for (const nextWidth of [70, 40, 24, 150]) {
    setWidth(nextWidth)
    await setup.flush()
    const screen = setup.captureCharFrame()
    assert.equal(screen.split("\n")[1].trim(), "SEPARATOR", "title remains exactly one row")
    assert.ok(screen.split("\n").every((line) => Bun.stringWidth(line.trimEnd()) <= nextWidth))
    assert.match(screen, /»/, "collapse action stays visible at narrow widths")
    if (nextWidth === 70) assert.match(screen, /Parent: #1 Parent/)
    if (nextWidth < 70) assert.match(screen.split("\n")[0], /\.\.\./)
    samples.push(`width ${nextWidth}\n${screen}`)
  }
  setText("new `api_v1_test` **title**\nline")
  setRun((value) => ({ ...value, nodes: [parent, { ...current(), id: "2-next", title: "*Next*", dependsOn: [parent.id] }] }))
  setBold(false)
  setSemantic(false)
  await setup.flush()
  assert.match(setup.captureCharFrame(), /new api_v1_test title line/)
  assert.match(setup.captureCharFrame(), /#2 Next/)
  assert.doesNotMatch(setup.captureCharFrame(), /model_api_selection|Build|plain bold/)
  assert.equal(setup.captureSpans().lines[0].spans.find((span) => span.text.includes("title"))!.attributes & TextAttributes.BOLD, TextAttributes.BOLD)
  setText("**unclosed [bad]() model_api_selection")
  await setup.flush()
  assert.match(setup.captureCharFrame(), /\*\*unclosed \[bad\]\(\) model_api_selection/)
  setText("")
  await setup.flush()
  assert.equal(setup.captureCharFrame().split("\n")[0].trim(), "step_*_1 ·  #2")
  for (const nextMode of ["dark", "light"] as const) for (const nextWidth of [70, 150]) {
    setMode(nextMode); setWidth(nextWidth)
    setRun((value) => ({ ...value, nodes: [parent, { ...current(), worktree: true, worktreeSet: "release-train", createdFromRef: "origin/main", createdFromOid: "a1b2c3d" + "0".repeat(33),
      worktreeHydration: { provider: "worktrunk", status: "ok", files: 42, reflinked: 42 } }] }))
    await setup.flush()
    assert.match(setup.captureCharFrame(), /Set\s+release-train/)
    const setSpans = setup.captureSpans().lines.flatMap(line => line.spans).filter(s => /Set|release-train/.test(s.text))
    assert.ok(setSpans.length && setSpans.every(s => contrastRatio(s.fg, s.bg) >= 4.5))
    assert.match(setup.captureCharFrame(), /Base\s+origin\/main @ a1b2c3d/)
    assert.match(setup.captureCharFrame(), /Hydrate\s+worktrunk · 42 files \(42 reflinked\)/)
    const hydrateSpan = setup.captureSpans().lines.flatMap((line) => line.spans).find((span) => span.text.includes("worktrunk"))!
    assert.ok(contrastRatio(hydrateSpan.fg, hydrateSpan.bg) >= 4.5)
    samples.push(`${nextMode} hydration ${nextWidth}\n${setup.captureCharFrame()}`)
    setRun((value) => ({ ...value, nodes: [parent, { ...current(), worktreeHydration: { provider: "worktrunk", status: "partial", error: "approval needed" } }] }))
    await setup.flush()
    assert.match(setup.captureCharFrame(), /worktrunk · partial \(approval needed\)/)
    const warningSpan = setup.captureSpans().lines.flatMap((line) => line.spans).find((span) => span.text.includes("worktrunk"))!
    assert.ok(contrastRatio(warningSpan.fg, warningSpan.bg) >= 4.5)
    samples.push(`${nextMode} warning ${nextWidth}\n${setup.captureCharFrame()}`)
    setRun((value) => ({ ...value, nodes: [parent, { ...current(), worktree: false, worktreeSet: undefined, worktreeHydration: undefined }] }))
    await setup.flush()
    assert.doesNotMatch(setup.captureCharFrame(), /Hydrate|Base|worktrunk|release-train|\bSet\b/)
    for (const state of ["removed", "jj-colocated"] as const) {
      setRun((value) => ({ ...value, nodes: [parent, { ...current(), worktree: true, directory: "/checkout", branch: "topic", worktreeState: state }] }))
      await setup.flush()
      const frame = setup.captureCharFrame(), label = state === "removed" ? "(removed)" : "jj (colocated)"
      if (state === "removed") {
        assert.match(frame, /Dir\s+\/checkout \(removed\)/)
        if (nextWidth === 70) assert.match(frame, /⎇ topic \(removed\)/)
        assert.doesNotMatch(frame, /VCS/)
      } else assert.match(frame, /VCS\s+jj \(colocated\)/)
      const spans = setup.captureSpans().lines.flatMap((line) => line.spans).filter((span) => span.text.includes(label))
      assert.ok(spans.length && spans.every((span) => contrastRatio(span.fg, span.bg) >= 4.5))
      samples.push(`${nextMode} ${state} ${nextWidth}\n${frame}`)
    }
    setRun((value) => ({ ...value, nodes: [parent, { ...current(), worktreeState: undefined }] }))
  }
  const evidence = process.env.IOLAUS_QA_CHROME_EVIDENCE
  if (evidence) { mkdirSync(evidence, { recursive: true }); writeFileSync(`${evidence}/inline-title-renderer-samples.txt`, samples.join("\n")) }
  console.log("NODE_DETAILS_RENDER_PASS: reactive titles/theme/mode/width, base attributes, semantic colors, AA, OSC8 chunks, literal IDs, relations, narrow truncation, malformed input")
} finally {
  await setup.dispose()
}
