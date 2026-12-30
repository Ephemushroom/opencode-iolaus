import assert from "node:assert/strict"
import { ImageRenderable, NativeImage, RGBA, type Renderable } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities, MouseButtons } from "@opentui/core/testing"
import { render } from "@opentui/solid"
import { Show, createSignal } from "solid-js"
import { IconButton, acquireIconButtonImage } from "../../src/tui/icon-button"

const setup = await createTestRenderer({ width: 30, height: 4 })
const renderer = setup.renderer
const color = RGBA.fromHex("#202020")
const [surface, setSurface] = createSignal(RGBA.fromHex("#fafafa"))
const theme = { get background() { return { base: surface() } }, text: { base: color, muted: color, action: { primary: { base: color } }, feedback: { success: { base: color }, warning: { base: color }, error: { base: color } } } }
const idle = { bg: RGBA.fromHex("#dcdcdc"), fg: color }
const hover = { bg: RGBA.fromHex("#b4b4b4"), fg: color }
let resolution: { width: number; height: number } | null = null
Object.defineProperty(renderer, "resolution", { configurable: true, get: () => resolution })
const [shown, setShown] = createSignal(true)
const presses = { open: 0, collapse: 0, close: 0 }
const descendants = (root: Renderable): Renderable[] => root.getChildren().flatMap((child) => [child, ...descendants(child)])
const renderedImages = () => descendants(renderer.root).filter((node): node is ImageRenderable => node instanceof ImageRenderable)
const capabilities = (caps: Parameters<typeof setRendererCapabilities>[1]) => renderer.emit("capabilities", setRendererCapabilities(renderer, caps))
const events = ["capabilities", "resize", "frame"] as const
const before = events.map((event) => renderer.listenerCount(event))
const seen = new Set<NativeImage>()
const inspect = async (width: number, height: number, protocol: string) => {
  assert.equal(renderedImages().length, 3)
  for (const icon of renderedImages()) {
    await icon.loadPromise
    assert.equal(icon.width, 3)
    assert.equal(icon.height, 1)
    assert.equal(icon.fit, "fill")
    assert.equal(icon.effectiveProtocol, protocol)
    assert.equal(icon.image?.width, width)
    assert.equal(icon.image?.height, height)
    assert.equal(icon.image?.info().hasAlpha, false)
    seen.add(icon.image!)
  }
}
try {
  capabilities({ kitty_graphics: false })
  await render(() => <box flexDirection="row" gap={1}><Show when={shown()}>
    <IconButton kind="open" renderer={renderer} theme={theme} mode="light" idle={idle} hover={hover} onPress={() => presses.open++} />
    <IconButton kind="collapse" renderer={renderer} theme={theme} mode="light" idle={idle} hover={hover} onPress={() => presses.collapse++} />
    <IconButton kind="close" renderer={renderer} theme={theme} mode="light" idle={idle} hover={hover} onPress={() => presses.close++} />
  </Show></box>, renderer)
  await setup.flush()
  for (const [index, event] of events.entries()) assert.equal(renderer.listenerCount(event), before[index] + 1)
  assert.equal(renderedImages().length, 0)
  assert.match(setup.captureCharFrame(), / →   »   ✕ /)
  await setup.mockMouse.click(1, 0)
  await setup.mockMouse.click(5, 0)
  await setup.mockMouse.click(9, 0)
  assert.deepEqual(presses, { open: 1, collapse: 1, close: 1 })
  await setup.mockMouse.moveTo(20, 2)
  capabilities({ kitty_graphics: true })
  await setup.flush()
  assert.equal(renderedImages().length, 0)
  resolution = { width: 720, height: 192 }
  renderer.emit("frame")
  await setup.flush()
  await inspect(72, 48, "kitty")
  const initial = renderedImages()[0].source
  renderer.emit("frame")
  renderer.emit("resize", 30, 4)
  await setup.flush()
  assert.equal(renderedImages()[0].source, initial)
  resolution = { width: 510, height: 176 }
  renderer.emit("resize", 30, 4)
  await setup.flush()
  await inspect(51, 44, "kitty")
  const idleImage = renderedImages()[0].source
  const readyHover = acquireIconButtonImage(renderer, "open", 51, 44, [250, 250, 250], [180, 180, 180], [32, 32, 32])
  readyHover.release()
  await renderer.idle()
  assert.equal(readyHover.image.width, 51, "hover image was already leased before hovering")
  seen.add(readyHover.image)
  await setup.mockMouse.moveTo(1, 0)
  await setup.flush()
  assert.equal(renderedImages()[0].source, readyHover.image)
  await setup.mockMouse.click(1, 0, MouseButtons.RIGHT)
  assert.equal(presses.open, 1)
  await setup.mockMouse.click(1, 0)
  assert.equal(presses.open, 2)
  await setup.mockMouse.moveTo(20, 2)
  await setup.flush()
  assert.equal(renderedImages()[0].source, idleImage)
  setSurface(RGBA.fromHex("#123456"))
  await setup.flush()
  await inspect(51, 44, "kitty")
  assert.deepEqual([...renderedImages()[0].image!.raw().data.slice(0, 4)], [18, 52, 86, 255])
  capabilities({ kitty_graphics: true, multiplexer: "tmux" })
  await setup.flush()
  assert.equal(renderedImages().length, 0)
  assert.match(setup.captureCharFrame(), / →   »   ✕ /)
  resolution = null
  capabilities({ sixel: true })
  await setup.flush()
  assert.equal(renderedImages().length, 0)
  resolution = { width: 360, height: 96 }
  renderer.requestRender()
  await setup.renderOnce()
  await setup.flush()
  await inspect(36, 24, "sixel")
  renderedImages()[0].onError?.(new Error("QA native image failure"))
  await setup.flush()
  assert.equal(renderedImages().length, 2)
  assert.match(setup.captureCharFrame(), / → /)
  setShown(false)
  await setup.flush()
  await renderer.idle()
  for (const [index, event] of events.entries()) assert.equal(renderer.listenerCount(event), before[index])
  for (const image of seen) assert.throws(() => image.width, /disposed/)
  capabilities({ kitty_graphics: false })
  setShown(true)
  await setup.flush()
  assert.match(setup.captureCharFrame(), / →   »   ✕ /)
  setShown(false)
  await setup.flush()
  for (const [index, event] of events.entries()) assert.equal(renderer.listenerCount(event), before[index])
  console.log("ICON_BUTTON_RENDER_PASS")
} finally { await setup.dispose() }
