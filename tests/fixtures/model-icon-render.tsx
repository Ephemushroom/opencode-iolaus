import assert from "node:assert/strict"
import { ImageRenderable, TextRenderable, RGBA, type Renderable } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities } from "@opentui/core/testing"
import { render } from "@opentui/solid"
import { Show, createSignal } from "solid-js"
import { ModelIcon, acquireModelImage } from "../../src/tui/model-icon"
import { MODEL_ICONS } from "../../src/tui/model-icons"
import { detailMetaBackdrop, type ThemeMode } from "../../src/tui/view"

const setup = await createTestRenderer({ width: 30, height: 4 })
const renderer = setup.renderer
const color = RGBA.fromHex("#ffffff")
const [background, setBackground] = createSignal(RGBA.fromHex("#fafafa"))
const theme = { get background() { return { base: background() } }, text: { base: color, muted: color, action: { primary: { base: color } }, feedback: { success: { base: color }, warning: { base: color }, error: { base: color } } } }
let resolution: { width: number; height: number } | null = null
Object.defineProperty(renderer, "resolution", { configurable: true, get: () => resolution })
const [mode, setMode] = createSignal<ThemeMode>("light")
const [model, setModel] = createSignal("openai/gpt-6")
const [shown, setShown] = createSignal(true)
const [raised, setRaised] = createSignal(false)
const metaTheme = () => ({ ...theme, background: { base: detailMetaBackdrop(theme, mode()) } })
const descendants = (root: Renderable): Renderable[] => root.getChildren().flatMap((child) => [child, ...descendants(child)])
const renderedImages = () => descendants(renderer.root).filter((node): node is ImageRenderable => node instanceof ImageRenderable)
const capabilities = (kitty_graphics: boolean, multiplexer?: "tmux") => {
  const caps = setRendererCapabilities(renderer, { kitty_graphics, multiplexer })
  renderer.emit("capabilities", caps)
}
const events = ["capabilities", "resize", "frame"] as const
const before = events.map((event) => renderer.listenerCount(event))
try {
  capabilities(false)
  await render(() => <box flexDirection="row" gap={1}><Show when={shown()}>
    <ModelIcon model={model()} renderer={renderer} theme={raised() ? metaTheme() : theme} mode={mode()} />
    <ModelIcon model={model()} renderer={renderer} theme={theme} mode={mode()} />
    <text>agent</text>
  </Show></box>, renderer)
  await setup.flush()
  for (const [index, event] of events.entries()) assert.equal(renderer.listenerCount(event), before[index] + 1)
  assert.equal(renderedImages().length, 0)
  assert.match(setup.captureCharFrame(), /◎ ◎ agent/)
  assert.equal(descendants(renderer.root).filter((node) => node instanceof TextRenderable).length, 3)
  capabilities(true)
  await setup.flush()
  assert.equal(renderedImages().length, 0)
  assert.match(setup.captureCharFrame(), /◎ ◎ agent/)
  resolution = { width: 720, height: 192 }
  renderer.emit("frame")
  await setup.flush()
  const icons = renderedImages()
  assert.equal(icons.length, 2)
  assert.equal(icons[0].source, icons[1].source)
  for (const icon of icons) {
    await icon.loadPromise
    assert.equal(icon.effectiveProtocol, "kitty")
    assert.equal(icon.image?.width, 48)
    assert.equal(icon.image?.height, 48)
    assert.equal(icon.image?.info().hasAlpha, false)
    assert.deepEqual([...icon.image!.raw().data.slice(0, 4)], [250, 250, 250, 255])
    assert.equal(icon.fit, "fill")
    assert.equal(icon.width, 2)
    assert.equal(icon.height, 1)
  }
  const initial = icons[0].source
  renderer.emit("frame")
  renderer.emit("resize", 30, 4)
  await setup.flush()
  assert.equal(renderedImages()[0].source, initial)
  resolution = { width: 300, height: 80 }
  renderer.requestRender()
  await setup.renderOnce()
  await setup.flush()
  for (const icon of renderedImages()) {
    await icon.loadPromise
    assert.equal(icon.image?.width, 20)
    assert.equal(icon.image?.height, 20)
  }
  assert.notEqual(renderedImages()[0].source, initial)
  const resized = renderedImages()[0].source
  resolution = { width: 510, height: 176 }
  renderer.emit("resize", 30, 4)
  await setup.flush()
  for (const icon of renderedImages()) {
    await icon.loadPromise
    assert.equal(icon.image?.width, 34)
    assert.equal(icon.image?.height, 44)
  }
  assert.notEqual(renderedImages()[0].source, resized)
  const surface = renderedImages()[0].source
  for (const width of [0, -1, NaN, Infinity]) {
    resolution = { width, height: 176 }
    renderer.emit("frame")
    await setup.flush()
    assert.equal(renderedImages().length, 0)
    assert.match(setup.captureCharFrame(), /◎ ◎ agent/)
  }
  resolution = { width: 510, height: 176 }
  capabilities(true)
  await setup.flush()
  assert.equal(renderedImages().length, 2)
  const recovered = renderedImages()[0].source
  setBackground(RGBA.fromHex("#123456"))
  await setup.flush()
  for (const icon of renderedImages()) {
    await icon.loadPromise
    assert.deepEqual([...icon.image!.raw().data.slice(0, 4)], [18, 52, 86, 255])
  }
  assert.notEqual(recovered, surface)
  assert.notEqual(renderedImages()[0].source, recovered)
  assert.equal(renderedImages()[0].source, renderedImages()[1].source)
  const light = renderedImages()[0].image!.raw().data
  setMode("dark")
  await setup.flush()
  for (const icon of renderedImages()) await icon.loadPromise
  assert.notDeepEqual(renderedImages()[0].image!.raw().data, light)
  setRaised(true)
  for (const cardMode of ["light", "dark"] as const) {
    setMode(cardMode)
    await setup.flush()
    for (const icon of renderedImages()) await icon.loadPromise
    const [metadata, graph] = renderedImages()
    assert.equal(metadata.image!.info().hasAlpha, false)
    assert.deepEqual([...metadata.image!.raw().data.slice(0, 4)], detailMetaBackdrop(theme, cardMode).toInts())
    assert.deepEqual([...graph.image!.raw().data.slice(0, 4)], [18, 52, 86, 255])
    assert.notEqual(metadata.source, graph.source)
  }
  setRaised(false)
  await setup.flush()
  capabilities(true, "tmux")
  await setup.flush()
  assert.equal(renderedImages().length, 0)
  assert.match(setup.captureCharFrame(), /◎ ◎ agent/)
  resolution = null
  renderer.emit("capabilities", setRendererCapabilities(renderer, { sixel: true }))
  await setup.flush()
  assert.equal(renderedImages().length, 0)
  resolution = { width: 300, height: 80 }
  renderer.requestRender()
  await setup.renderOnce()
  await setup.flush()
  assert.equal(renderedImages().length, 2)
  for (const icon of renderedImages()) {
    await icon.loadPromise
    assert.equal(icon.effectiveProtocol, "sixel")
    assert.equal(icon.image?.width, 20)
    assert.equal(icon.image?.height, 20)
    assert.equal(icon.image?.info().hasAlpha, false)
  }
  capabilities(false)
  await setup.flush()
  setModel("local/custom")
  await setup.flush()
  assert.doesNotMatch(setup.captureCharFrame(), /◎/)
  assert.match(setup.captureCharFrame(), /agent/)
  setModel("deepseek-flash")
  capabilities(true)
  await setup.flush()
  const broken = renderedImages()[0]
  broken.onError?.(new Error("QA native image failure"))
  await setup.flush()
  assert.match(setup.captureCharFrame(), /◈/)
  const bytes = MODEL_ICONS.gemini.png("light")
  const saved = bytes.slice()
  try {
    bytes.fill(0)
    setMode("light")
    setModel("gemini-flash")
    await setup.flush()
    assert.equal(renderedImages().length, 0)
    assert.match(setup.captureCharFrame(), /✦ ✦ agent/)
  } finally { bytes.set(saved) }
  setShown(false)
  await setup.flush()
  for (const [index, event] of events.entries()) assert.equal(renderer.listenerCount(event), before[index])
  const first = acquireModelImage(renderer, MODEL_ICONS.claude, "light")
  const second = acquireModelImage(renderer, MODEL_ICONS.claude, "light")
  assert.equal(first.image, second.image)
  first.release()
  assert.equal(second.image.width, 20)
  second.release()
  second.release()
  await renderer.idle()
  assert.throws(() => second.image.width, /disposed/)
  const other = await createTestRenderer({ width: 10, height: 2 })
  try {
    const local = acquireModelImage(renderer, MODEL_ICONS.kimi, "light")
    const foreign = acquireModelImage(other.renderer, MODEL_ICONS.kimi, "light")
    assert.notEqual(local.image, foreign.image)
    local.release()
    foreign.release()
    await Promise.all([renderer.idle(), other.renderer.idle()])
    assert.throws(() => foreign.image.width, /disposed/)
  } finally { await other.dispose() }
  console.log("MODEL_ICON_RENDER_PASS")
} finally {
  await setup.dispose()
}
