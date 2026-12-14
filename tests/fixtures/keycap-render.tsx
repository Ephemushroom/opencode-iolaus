import assert from "node:assert/strict"
import type { Context } from "@opencode/plugin/tui/context"
import { ImageRenderable, NativeImage, RGBA, type Renderable } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities } from "@opentui/core/testing"
import { render } from "@opentui/solid"
import { Show, createSignal } from "solid-js"
import { KeyHints, ShortcutKeys, NodeKeyHints } from "../../src/tui/keycaps"
import { selectHint } from "../../src/tui/keycap-layout"
import { contrastRatio, type DagViewNode } from "../../src/tui/view"

delete process.env.TMUX
delete process.env.STY
const setup = await createTestRenderer({ width: 80, height: 8 })
const { renderer } = setup
const [shown, show] = createSignal(true)
const [hot, hover] = createSignal(false)
const [shortcut, change] = createSignal("ctrl+x d")
const [dark, toggle] = createSignal(false)
const context = { renderer, get themeMode() { return dark() ? "dark" : "light" } } as Context
const color = RGBA.fromHex("#777777")
const theme = () => ({ background: { base: RGBA.fromHex(dark() ? "#303438" : hot() ? "#e5e7e8" : "#f2f2f2") },
  text: { base: color, muted: color, action: { primary: { base: color } }, feedback: {} } })
let resolution = { width: 80 * 17, height: 8 * 44 }
Object.defineProperty(renderer, "resolution", { configurable: true, get: () => resolution })
const protocol = (kitty: boolean, tmux = false) => renderer.emit("capabilities", setRendererCapabilities(renderer, {
  kitty_graphics: kitty, sixel: !kitty, ...(tmux ? { multiplexer: "tmux" } : {}),
}))
const descendants = (root: Renderable): Renderable[] => root.getChildren().flatMap(child => [child, ...descendants(child)])
const images = () => descendants(renderer.root).filter((node): node is ImageRenderable => node instanceof ImageRenderable)
const before = renderer.listenerCount("frame")
const sources = new Set<NativeImage>()
try {
  protocol(true)
  await render(() => <Show when={shown()}><box>
    <ShortcutKeys context={context} theme={theme()} shortcut={shortcut()} maxWidth={12} hovered={hot()} />
    <KeyHints context={context} theme={theme()} hints={[selectHint()]} width={80} exit="close" />
    <NodeKeyHints context={context} theme={theme()} node={{ status: "waiting_approval" } as DagViewNode} width={21} />
  </box></Show>, renderer)
  for (const state of [0, 1, 2]) {
    hover(state > 0)
    toggle(state === 2)
    await setup.flush()
    assert.equal(images().length, 6, setup.captureCharFrame())
    for (const image of images()) {
      await image.loadPromise
      assert.ok(image.source instanceof NativeImage)
      sources.add(image.source)
    }
    const nav = images()[0]
    assert.equal(nav.width, 8)
    const { data, width, height } = nav.image!.raw()
    assert.deepEqual([width, height], [136, 44])
    const surface = theme().background.base.toInts()
    const at = (x: number, y: number) => [...data.slice((y * width + x) * 4, (y * width + x + 1) * 4)]
    const fill = at(8, 22)
    const bg = RGBA.fromInts(fill[0], fill[1], fill[2], 255)
    assert.ok(contrastRatio(bg, theme().background.base) >= 1.08)
    let contrast = 0
    for (let x = 0; x < width; x++) for (let y = 0; y < height; y++) {
      const value = at(x, y)
      assert.equal(value[3], 255)
      if (y < 8 || y >= 36 || x < 3 || x >= 133 || (x >= 97 && x < 103)) assert.deepEqual(value, surface)
      else contrast = Math.max(contrast, contrastRatio(RGBA.fromInts(value[0], value[1], value[2], 255), bg))
    }
    assert.ok(contrast >= 4.5)
    assert.deepEqual(at(96, 22), fill)
    assert.deepEqual(at(103, 22), fill)
    assert.deepEqual(at(50, 8), fill)
    assert.deepEqual(at(50, 35), fill)
  }
  const [shortcutImage, footerImage] = images()
  shortcutImage.onError?.(new Error("failed"))
  footerImage.onError?.(new Error("failed"))
  await setup.flush()
  assert.match(setup.captureCharFrame(), /ctrl\+x\s+d/)
  assert.match(setup.captureCharFrame(), /↑\s+↓\s+\/\s+j\s+k\s+select.*Esc\s+close/)
  resolution = { width: 80 * 12, height: 8 * 24 }
  protocol(false)
  await setup.flush()
  assert.equal(images()[0].effectiveProtocol, "sixel")
  assert.equal(images()[0].image!.raw().height, 24)
  change("alt+中 z")
  await setup.flush()
  assert.match(setup.captureCharFrame(), /alt\+中\s+z/)
  change("ctrl+x h")
  renderer.emit("capabilities", setRendererCapabilities(renderer, { kitty_graphics: false, sixel: false }))
  await setup.flush()
  assert.equal(images().length, 0)
  assert.match(setup.captureCharFrame(), /ctrl\+x\s+h/)
  protocol(true, true)
  await setup.flush()
  assert.equal(images().length, 0)
  show(false)
  await setup.flush()
  await renderer.idle()
  assert.equal(renderer.listenerCount("frame"), before)
  for (const source of sources) assert.throws(() => source.width, /disposed/)
  console.log("KEYCAP_PASS")
} finally { await setup.dispose() }
