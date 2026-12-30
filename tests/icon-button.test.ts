import { expect, test } from "bun:test"
import { createTestRenderer } from "@opentui/core/testing"
import { acquireIconButtonImage, iconButtonCanvas, rasterizeIconButton, type IconButtonKind } from "../src/tui/icon-button"

const kinds: IconButtonKind[] = ["open", "collapse", "expand", "close"]

test("button canvas matches three terminal cells and falls back to 3:2 pixels", () => {
  for (const [cellWidth, cellHeight, width, height] of [[17, 44, 51, 44], [12, 24, 36, 24], [8.5, 22, 26, 22], [0.1, 0.1, 1, 1]]) {
    expect(iconButtonCanvas({ resolution: { width: cellWidth * 30, height: cellHeight * 6 }, terminalWidth: 30, terminalHeight: 6 })).toEqual({ width, height })
  }
  for (const resolution of [null, { width: 0, height: 100 }, { width: 100, height: -1 }]) {
    expect(iconButtonCanvas({ resolution, terminalWidth: 30, terminalHeight: 6 })).toEqual({ width: 72, height: 48 })
  }
  expect(iconButtonCanvas({ resolution: { width: 100, height: 100 }, terminalWidth: 0, terminalHeight: 6 })).toEqual({ width: 72, height: 48 })
  for (const glyph of [" → ", " » ", " « ", " ✕ "]) expect(Bun.stringWidth(glyph)).toBe(3)
})

test("SDF buttons have opaque surface corners, pill interiors and smooth distinct icons in both modes", () => {
  for (const dark of [false, true]) for (const [width, height] of [[51, 44], [36, 24], [72, 48]]) {
    const surface = dark ? [24, 24, 24] as const : [250, 250, 250] as const
    const bg = dark ? [48, 48, 48] as const : [224, 224, 224] as const
    const fg = dark ? [230, 230, 230] as const : [32, 32, 32] as const
    const buffers = kinds.map((kind) => {
      const pixels = rasterizeIconButton(kind, width, height, surface, bg, fg)
      expect(pixels.length).toBe(width * height * 4)
      expect(pixels.filter((_, offset) => offset % 4 === 3).every((alpha) => alpha === 255)).toBe(true)
      for (const offset of [0, (width - 1) * 4, (height - 1) * width * 4, (width * height - 1) * 4]) {
        expect([...pixels.slice(offset, offset + 4)]).toEqual([...surface, 255])
      }
      const channels = pixels.filter((_, offset) => offset % 4 === 0)
      expect(channels.includes(bg[0])).toBe(true)
      expect(channels.includes(fg[0])).toBe(true)
      expect(channels.some((value) => value > Math.min(bg[0], fg[0]) && value < Math.max(bg[0], fg[0]))).toBe(true)
      expect(pixels).not.toEqual(rasterizeIconButton(kind, width, height, surface, [128, 128, 128], fg))
      return pixels
    })
    expect(new Set(buffers.map((buffer) => Buffer.from(buffer).toString("base64"))).size).toBe(kinds.length)
  }
  for (const kind of kinds) expect(rasterizeIconButton(kind, 1, 1, [0, 0, 0], [20, 20, 20], [255, 255, 255])[3]).toBe(255)
})

test("expand mirrors the collapse chevron while keeping the right panel divider", () => {
  const width = 51, height = 44
  const surface = [250, 250, 250] as const, bg = [224, 224, 224] as const, fg = [32, 32, 32] as const
  const collapse = rasterizeIconButton("collapse", width, height, surface, bg, fg)
  const expand = rasterizeIconButton("expand", width, height, surface, bg, fg)
  const rightStart = Math.ceil(width / 2)
  for (let y = 0; y < height; y++) for (let x = rightStart; x < width; x++) {
    const offset = (y * width + x) * 4
    expect([...expand.slice(offset, offset + 4)]).toEqual([...collapse.slice(offset, offset + 4)])
  }
  const midRow = Math.floor(height / 2)
  const tipColumns = (pixels: Uint8Array) => {
    const columns: number[] = []
    for (let x = 18; x < 26; x++) if (pixels[(midRow * width + x) * 4]! < (bg[0] + fg[0]) / 2) columns.push(x)
    return columns
  }
  const collapseTip = tipColumns(collapse)
  const expandTip = tipColumns(expand)
  expect(collapseTip.length).toBeGreaterThan(0)
  expect(expandTip.length).toBeGreaterThan(0)
  expect(Math.max(...expandTip)).toBeLessThan(Math.min(...collapseTip))
})

test("51x44 pill and icon proportions match adjacent heading height without clipping", () => {
  const width = 51, height = 44
  const surface = [250, 250, 250] as const, bg = [224, 224, 224] as const, fg = [32, 32, 32] as const
  for (const kind of kinds) {
    const pixels = rasterizeIconButton(kind, width, height, surface, bg, fg)
    let pillMinX = width, pillMaxX = -1, pillMinY = height, pillMaxY = -1
    let iconMinY = height, iconMaxY = -1
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const r = pixels[(y * width + x) * 4]!
      if (r < surface[0] - 2) {
        pillMinX = Math.min(pillMinX, x); pillMaxX = Math.max(pillMaxX, x)
        pillMinY = Math.min(pillMinY, y); pillMaxY = Math.max(pillMaxY, y)
      }
      if (r < (bg[0] + fg[0]) / 2) {
        iconMinY = Math.min(iconMinY, y); iconMaxY = Math.max(iconMaxY, y)
      }
    }
    const pillW = pillMaxX - pillMinX + 1
    const pillH = pillMaxY - pillMinY + 1
    const iconH = iconMaxY - iconMinY + 1
    expect(pillW).toBeGreaterThanOrEqual(Math.ceil(width * 0.82))
    expect(pillH).toBeGreaterThanOrEqual(Math.ceil(height * 0.85))
    expect(iconH).toBeGreaterThanOrEqual(Math.ceil(height * 0.42))
    expect(iconH).toBeLessThanOrEqual(Math.floor(height * 0.70))
  }
})

test("native button images share owner-scoped leases, distinguish every key field and retire at idle", async () => {
  const setup = await createTestRenderer({ width: 30, height: 6 })
  const other = await createTestRenderer({ width: 30, height: 6 })
  const leases: ReturnType<typeof acquireIconButtonImage>[] = []
  const acquire = (...args: Parameters<typeof acquireIconButtonImage>) => {
    const lease = acquireIconButtonImage(...args)
    leases.push(lease)
    return lease
  }
  const base = ["open", 51, 44, [250, 250, 250], [220, 220, 220], [32, 32, 32]] as const
  try {
    const first = acquire(setup.renderer, ...base)
    const shared = acquire(setup.renderer, ...base)
    expect(first.image.info()).toMatchObject({ width: 51, height: 44, hasAlpha: false })
    expect(shared.image).toBe(first.image)
    const variants = [
      acquire(other.renderer, ...base),
      acquire(setup.renderer, "close", 51, 44, base[3], base[4], base[5]),
      acquire(setup.renderer, "collapse", 51, 44, base[3], base[4], base[5]),
      acquire(setup.renderer, "expand", 51, 44, base[3], base[4], base[5]),
      acquire(setup.renderer, "open", 52, 44, base[3], base[4], base[5]),
      acquire(setup.renderer, "open", 51, 45, base[3], base[4], base[5]),
      acquire(setup.renderer, "open", 51, 44, [251, 250, 250], base[4], base[5]),
      acquire(setup.renderer, "open", 51, 44, base[3], [221, 220, 220], base[5]),
      acquire(setup.renderer, "open", 51, 44, base[3], base[4], [33, 32, 32]),
    ]
    for (const variant of variants) expect(variant.image).not.toBe(first.image)
    expect(variants[2]!.image).not.toBe(variants[3]!.image)
    first.release()
    first.release()
    await setup.renderer.idle()
    expect(shared.image.width).toBe(51)
    shared.release()
    const replaced = acquire(setup.renderer, ...base)
    expect(replaced.image).not.toBe(shared.image)
    await setup.renderer.idle()
    expect(() => shared.image.width).toThrow("disposed")
  } finally {
    for (const lease of leases) lease.release()
    await Promise.all([setup.renderer.idle(), other.renderer.idle()])
    for (const lease of leases) expect(() => lease.image.width).toThrow("disposed")
    await Promise.all([setup.dispose(), other.dispose()])
  }
})

for (const fixture of ["render", "protocol"]) test(`icon button ${fixture} fixture`, async () => {
  const child = Bun.spawn([process.execPath, ...(fixture === "render" ? ["--preload", "@opentui/solid/preload"] : []), `tests/fixtures/icon-button-${fixture}.${fixture === "render" ? "tsx" : "ts"}`], { cwd: process.cwd(), stdout: "pipe", stderr: "pipe" })
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  expect({ code, stderr }).toEqual({ code: 0, stderr: "" })
  expect(stdout).toContain(`ICON_BUTTON_${fixture.toUpperCase()}_PASS`)
}, 20000)

test("icon button toggles collapse and expand fallback and Kitty images cleanly", async () => {
  const script = `
import assert from "node:assert/strict"
import { ImageRenderable, RGBA } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities } from "@opentui/core/testing"
import { render } from "@opentui/solid"
import { Show, createComponent, createSignal } from "solid-js"
import { IconButton } from "./src/tui/icon-button"

const setup = await createTestRenderer({ width: 20, height: 3 })
const renderer = setup.renderer
const color = RGBA.fromHex("#202020")
const theme = { background: { base: RGBA.fromHex("#fafafa") }, text: { base: color, muted: color, action: { primary: { base: color } }, feedback: { success: { base: color }, warning: { base: color }, error: { base: color } } } }
const idle = { bg: RGBA.fromHex("#dcdcdc"), fg: color }
const hover = { bg: RGBA.fromHex("#b4b4b4"), fg: color }
const [kind, setKind] = createSignal("collapse")
const [shown, setShown] = createSignal(true)
let presses = 0
const descendants = (root) => root.getChildren().flatMap((child) => [child, ...descendants(child)])
const renderedImages = () => descendants(renderer.root).filter((node) => node instanceof ImageRenderable)
const events = ["capabilities", "resize", "frame"]
const before = events.map((event) => renderer.listenerCount(event))
try {
  renderer.emit("capabilities", setRendererCapabilities(renderer, { kitty_graphics: false }))
  await render(() => createComponent(Show, {
    get when() { return shown() },
    get children() {
      return createComponent(IconButton, {
        get kind() { return kind() },
        renderer,
        theme,
        mode: "light",
        idle,
        hover,
        onPress: () => { presses++; setKind((current) => current === "collapse" ? "expand" : "collapse") },
      })
    },
  }), renderer)
  await setup.flush()
  assert.match(setup.captureCharFrame(), / » /)
  await setup.mockMouse.click(1, 0)
  await setup.flush()
  assert.equal(presses, 1)
  assert.match(setup.captureCharFrame(), / « /)
  renderer.emit("capabilities", setRendererCapabilities(renderer, { kitty_graphics: true }))
  assert.equal(renderedImages().length, 0)
  Object.defineProperty(renderer, "resolution", { configurable: true, value: { width: renderer.terminalWidth * 17, height: renderer.terminalHeight * 44 } })
  renderer.emit("frame")
  await setup.flush()
  const [expandImage] = renderedImages()
  assert.ok(expandImage)
  await expandImage.loadPromise
  assert.equal(expandImage.width, 3)
  assert.equal(expandImage.height, 1)
  const expandSource = expandImage.source
  setKind("collapse")
  await setup.flush()
  const [collapseImage] = renderedImages()
  await collapseImage.loadPromise
  const collapseSource = collapseImage.source
  assert.notEqual(collapseSource, expandSource)
  setShown(false)
  await setup.flush()
  await renderer.idle()
  for (const [index, event] of events.entries()) assert.equal(renderer.listenerCount(event), before[index])
  assert.throws(() => expandSource.width, /disposed/)
  assert.throws(() => collapseSource.width, /disposed/)
  console.log("ICON_BUTTON_EXPAND_PASS")
} finally { await setup.dispose() }
`
  const child = Bun.spawn([process.execPath, "--preload", "@opentui/solid/preload", "-e", script], { cwd: process.cwd(), stdout: "pipe", stderr: "pipe" })
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  expect({ code, stderr }).toEqual({ code: 0, stderr: "" })
  expect(stdout).toContain("ICON_BUTTON_EXPAND_PASS")
}, 20000)
