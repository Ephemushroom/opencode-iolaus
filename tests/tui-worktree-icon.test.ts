import { expect, test } from "bun:test"
import { PassThrough } from "node:stream"
import { createCliRenderer, ImageRenderable, RGBA } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import { modelIconBackdrop, modelIconCanvas, modelIconGeometry } from "../src/tui/model-icon"
import {
  WORKTREE_ICON_FALLBACK,
  acquireWorktreeImage,
  rasterizeWorktreeIcon,
  worktreeIconCanvas,
  worktreeIconGeometry,
  type WorktreeIconKind,
} from "../src/tui/worktree-icon"

const EXPECTED_FALLBACKS: readonly (readonly [WorktreeIconKind, string])[] = [
  ["repo", "▣"],
  ["home", "⌂"],
  ["branch", "├"],
  ["warn", "!"],
  ["link", "∞"],
  ["file-diff", "±"],
  ["merge", "⑂"],
  ["layers", "▦"],
  ["clipboard", "≡"],
  ["layers-ready", "✓"],
  ["ahead", "↑"],
  ["behind", "↓"],
  ["commit", "○"],
  ["error", "×"],
  ["help", "?"],
  ["check-circle", "✓"],
  ["wrench", "!"],
  ["refresh", "↻"],
  ["project", "◫"],
  ["focus", "◆"],
  ["team", "◈"],
]

const ALL_KINDS = EXPECTED_FALLBACKS.map(([kind]) => kind)

function measureInk(pixels: Uint8Array, width: number, height: number, bg: readonly [number, number, number]) {
  let minX = width, maxX = -1, minY = height, maxY = -1, count = 0, partial = 0, full = 0
  for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) {
    const offset = (row * width + column) * 4
    const diff = Math.max(
      Math.abs(pixels[offset]! - bg[0]),
      Math.abs(pixels[offset + 1]! - bg[1]),
      Math.abs(pixels[offset + 2]! - bg[2]),
    )
    if (diff === 0) continue
    count++
    minX = Math.min(minX, column); maxX = Math.max(maxX, column)
    minY = Math.min(minY, row); maxY = Math.max(maxY, row)
    if (diff >= 120) full++
    else partial++
  }
  return {
    count,
    full,
    partial,
    minX,
    maxX,
    minY,
    maxY,
    inkWidth: maxX - minX + 1,
    inkHeight: maxY - minY + 1,
    centerX: (minX + maxX) / 2,
    centerY: (minY + maxY) / 2,
  }
}

test("worktree icon fallback table matches all fixed BMP glyphs", () => {
  expect(Object.entries(WORKTREE_ICON_FALLBACK)).toEqual(EXPECTED_FALLBACKS.map(([kind, glyph]): [string, string] => [kind, glyph]))
  for (const [kind, glyph] of EXPECTED_FALLBACKS) {
    expect(WORKTREE_ICON_FALLBACK[kind]).toBe(glyph)
    expect(glyph.length).toBe(1)
    expect(Bun.stringWidth(glyph)).toBe(1)
    expect(/\p{Emoji_Presentation}/u.test(glyph)).toBe(false)
  }
})

test("worktree icon canvas and square geometry reuse model-icon metrics across normal and unusual ratios", () => {
  expect(worktreeIconCanvas).toBe(modelIconCanvas)
  expect(worktreeIconGeometry).toBe(modelIconGeometry)
  for (const [cellWidth, cellHeight, width, height, size] of [
    [17, 44, 34, 44, 31],
    [12, 24, 24, 24, 18],
    [10, 16, 20, 16, 12],
    [8.5, 22, 17, 22, 15],
    [6, 48, 12, 48, 11],
    [30, 16, 60, 16, 12],
    [0.1, 0.1, 1, 1, 1],
  ]) {
    const canvas = worktreeIconCanvas({
      resolution: { width: cellWidth * 30, height: cellHeight * 6 },
      terminalWidth: 30,
      terminalHeight: 6,
    })
    expect(canvas).toEqual({ width, height })
    const geom = worktreeIconGeometry(canvas.width, canvas.height)
    expect(geom.size).toBe(size)
    expect(geom.size).toBeLessThanOrEqual(Math.min(width, height))
  }
  expect(worktreeIconCanvas({ resolution: null, terminalWidth: 30, terminalHeight: 6 })).toEqual({ width: 48, height: 48 })
  expect(worktreeIconCanvas({ resolution: { width: 0, height: 100 }, terminalWidth: 30, terminalHeight: 6 })).toEqual({ width: 48, height: 48 })
})

test("all custom SDF strokes are opaque, anti-aliased, pairwise distinct and unclipped in light and dark modes", () => {
  for (const dark of [false, true]) {
    const bg = dark ? [28, 30, 32] as const : [250, 250, 250] as const
    const fg = dark ? [224, 232, 242] as const : [32, 36, 40] as const
    for (const [width, height] of [[34, 44], [24, 24], [17, 22], [20, 16], [48, 48]] as const) {
      const seen = new Set<string>()
      for (const kind of ALL_KINDS) {
        const pixels = rasterizeWorktreeIcon(kind, width, height, bg, fg)
        expect(pixels.length).toBe(width * height * 4)
        expect(pixels.every((value, offset) => Number.isFinite(value) && (offset % 4 !== 3 || value === 255))).toBe(true)
        for (const offset of [0, (width - 1) * 4, (height - 1) * width * 4, (width * height - 1) * 4]) {
          expect([...pixels.slice(offset, offset + 4)]).toEqual([...bg, 255])
        }
        const ink = measureInk(pixels, width, height, bg)
        expect(ink.count, `${kind} ${width}x${height}`).toBeGreaterThan(0)
        expect(ink.full, `${kind} ${width}x${height}`).toBeGreaterThan(0)
        expect(ink.partial, `${kind} ${width}x${height}`).toBeGreaterThan(0)
        expect(ink.minX, `${kind} ${width}x${height}`).toBeGreaterThan(0)
        expect(ink.maxX, `${kind} ${width}x${height}`).toBeLessThan(width - 1)
        expect(ink.minY, `${kind} ${width}x${height}`).toBeGreaterThan(0)
        expect(ink.maxY, `${kind} ${width}x${height}`).toBeLessThan(height - 1)
        const encoded = Buffer.from(pixels).toString("base64")
        expect(seen.has(encoded), `duplicate raster for ${kind} at ${width}x${height}`).toBe(false)
        seen.add(encoded)
      }
      expect(seen.size).toBe(ALL_KINDS.length)
    }
  }
  for (const kind of ALL_KINDS) {
    const tiny = rasterizeWorktreeIcon(kind, 1, 1, [10, 20, 30], [230, 240, 250])
    expect(tiny.length).toBe(4)
    expect(tiny[3]).toBe(255)
    expect(tiny.every((value) => Number.isFinite(value))).toBe(true)
  }
})

test("unusual cell ratios keep icons physically square and centered in available pixels", () => {
  const bg = [24, 30, 40] as const
  const fg = [235, 242, 250] as const
  const squareKinds: readonly WorktreeIconKind[] = ["layers", "error", "link"]
  for (const [width, height] of [[12, 48], [60, 16], [16, 44], [48, 20], [34, 44]] as const) {
    const { size } = worktreeIconGeometry(width, height)
    for (const kind of squareKinds) {
      const pixels = rasterizeWorktreeIcon(kind, width, height, bg, fg)
      const ink = measureInk(pixels, width, height, bg)
      expect(Math.abs(ink.inkWidth - ink.inkHeight), `${kind} ${width}x${height}`).toBeLessThanOrEqual(1)
      expect(ink.inkWidth, `${kind} ${width}x${height}`).toBeLessThanOrEqual(size + 1)
      expect(ink.inkHeight, `${kind} ${width}x${height}`).toBeLessThanOrEqual(size + 1)
      expect(Math.abs(ink.centerX - (width - 1) / 2), `${kind} ${width}x${height} centerX`).toBeLessThanOrEqual(1)
      expect(Math.abs(ink.centerY - (height - 1) / 2), `${kind} ${width}x${height} centerY`).toBeLessThanOrEqual(1)
    }
    for (const kind of ALL_KINDS) {
      const pixels = rasterizeWorktreeIcon(kind, width, height, bg, fg)
      const ink = measureInk(pixels, width, height, bg)
      expect(ink.inkWidth, `${kind} ${width}x${height}`).toBeLessThanOrEqual(size + 1)
      expect(ink.inkHeight, `${kind} ${width}x${height}`).toBeLessThanOrEqual(size + 1)
      expect(Math.abs(ink.centerX - (width - 1) / 2), `${kind} ${width}x${height} centerX`).toBeLessThanOrEqual(1.5)
      expect(Math.abs(ink.centerY - (height - 1) / 2), `${kind} ${width}x${height} centerY`).toBeLessThanOrEqual(1.5)
    }
  }
})

test("main marks, badges and arrows use successively smaller view boxes; help has a separate dot", () => {
  const bg = [0, 0, 0] as const
  const side = 96, { size } = worktreeIconGeometry(side, side)
  const render = (kind: WorktreeIconKind) => rasterizeWorktreeIcon(kind, side, side, bg, [255, 255, 255])
  for (const [kind, units, ratio] of [["help", 22, 0.89], ["layers", 22, 0.81], ["ahead", 18, 0.77]] as const) {
    const ink = measureInk(render(kind), side, side, bg)
    expect(Math.abs(ink.inkHeight - size * ratio * units / 24)).toBeLessThan(2)
  }
  const help = render("help")
  const center = Array.from({ length: side }, (_, row) => help[(row * side + side / 2) * 4]! > 127 ? "#" : ".").join("")
  expect(center.match(/#+/g)?.length).toBe(5) // ring, hook top, stem, dot, ring
})

test("prototype stroke invariants hold for mirrored arrows, commit ring, cross and layers-ready check", () => {
  const width = 34, height = 44
  const bg = [255, 255, 255] as const
  const fg = [20, 20, 20] as const

  const ahead = rasterizeWorktreeIcon("ahead", width, height, bg, fg)
  const behind = rasterizeWorktreeIcon("behind", width, height, bg, fg)
  for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) {
    const topOffset = (row * width + col) * 4
    const mirrorOffset = ((height - 1 - row) * width + col) * 4
    expect([...ahead.slice(topOffset, topOffset + 4)]).toEqual([...behind.slice(mirrorOffset, mirrorOffset + 4)])
  }
  let aheadTop = 0, aheadBottom = 0
  for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) {
    if (ahead[(row * width + col) * 4]! < 128) {
      if (row < height / 2) aheadTop++
      else aheadBottom++
    }
  }
  expect(aheadTop).toBeGreaterThan(aheadBottom)

  const commit = rasterizeWorktreeIcon("commit", width, height, bg, fg)
  expect([...commit.slice((Math.floor(height / 2) * width + Math.floor(width / 2)) * 4, (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4 + 4)]).toEqual([...bg, 255])
  for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) {
    const a = (row * width + col) * 4
    const hMirror = (row * width + (width - 1 - col)) * 4
    const vMirror = ((height - 1 - row) * width + col) * 4
    expect([...commit.slice(a, a + 4)]).toEqual([...commit.slice(hMirror, hMirror + 4)])
    expect([...commit.slice(a, a + 4)]).toEqual([...commit.slice(vMirror, vMirror + 4)])
  }

  const errorIcon = rasterizeWorktreeIcon("error", width, height, bg, fg)
  expect(errorIcon[(Math.floor(height / 2) * width + Math.floor(width / 2)) * 4]!).toBeLessThan(128)

  const layers = rasterizeWorktreeIcon("layers", width, height, bg, fg)
  const ready = rasterizeWorktreeIcon("layers-ready", width, height, bg, fg)
  let topDiff = 0, bottomRightDiff = 0
  for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) {
    const offset = (row * width + col) * 4
    if (layers[offset] !== ready[offset]) {
      if (row < Math.floor(height * 0.45)) topDiff++
      if (row > Math.floor(height * 0.5) && col > Math.floor(width * 0.5)) bottomRightDiff++
    }
  }
  expect(topDiff).toBe(0)
  expect(bottomRightDiff).toBeGreaterThan(10)
})

test("worktree image cache shares owner-scoped leases, distinguishes every key field and retires at idle", async () => {
  const setup = await createTestRenderer({ width: 30, height: 6 })
  const other = await createTestRenderer({ width: 30, height: 6 })
  const leases: ReturnType<typeof acquireWorktreeImage>[] = []
  const acquire = (...args: Parameters<typeof acquireWorktreeImage>) => {
    const lease = acquireWorktreeImage(...args)
    leases.push(lease)
    return lease
  }
  const fg = RGBA.fromHex("#345e99")
  const bg = RGBA.fromHex("#eaf0fa")
  try {
    const first = acquire(setup.renderer, "branch", "light", { fg, bg, width: 34, height: 44 })
    const shared = acquire(setup.renderer, "branch", "light", { fg, bg, width: 34, height: 44 })
    expect(first.image.info()).toMatchObject({ width: 34, height: 44, hasAlpha: false })
    expect(shared.image).toBe(first.image)
    expect([...first.image.raw().data.slice(0, 4)]).toEqual([...modelIconBackdrop(bg, "light"), 255])

    const variants = [
      acquire(other.renderer, "branch", "light", { fg, bg, width: 34, height: 44 }),
      acquire(setup.renderer, "merge", "light", { fg, bg, width: 34, height: 44 }),
      acquire(setup.renderer, "branch", "light", { fg, bg, width: 35, height: 44 }),
      acquire(setup.renderer, "branch", "light", { fg, bg, width: 34, height: 45 }),
      acquire(setup.renderer, "branch", "light", { fg, bg: RGBA.fromHex("#ffffff"), width: 34, height: 44 }),
      acquire(setup.renderer, "branch", "light", { fg: RGBA.fromHex("#915700"), bg, width: 34, height: 44 }),
      acquire(setup.renderer, "branch", "light", { fg, width: 34, height: 44 }),
      acquire(setup.renderer, "branch", "dark", { fg, width: 34, height: 44 }),
      acquire(setup.renderer, "branch", "light", { fg: RGBA.fromInts(52, 94, 153, 128), bg, width: 34, height: 44 }),
    ]
    for (const variant of variants) expect(variant.image).not.toBe(first.image)
    expect([...variants[6]!.image.raw().data.slice(0, 4)]).toEqual([255, 255, 255, 255])
    expect([...variants[7]!.image.raw().data.slice(0, 4)]).toEqual([18, 18, 18, 255])

    first.release()
    first.release()
    await setup.renderer.idle()
    expect(shared.image.width).toBe(34)

    shared.release()
    const replacement = acquire(setup.renderer, "branch", "light", { fg, bg, width: 34, height: 44 })
    expect(replacement.image).not.toBe(shared.image)
    await setup.renderer.idle()
    expect(() => shared.image.width).toThrow("disposed")

    const idle = Object.getOwnPropertyDescriptor(setup.renderer, "idle")
    Object.defineProperty(setup.renderer, "idle", { configurable: true, value: undefined })
    try {
      const immediate = acquire(setup.renderer, "repo", "dark", { fg, width: 24, height: 24 })
      immediate.release()
      expect(() => immediate.image.width).toThrow("disposed")
    } finally {
      if (idle) Object.defineProperty(setup.renderer, "idle", idle)
      else Reflect.deleteProperty(setup.renderer, "idle")
    }

    expect(() => acquireWorktreeImage({} as never, "repo", "light", { fg })).toThrow("native scene")
  } finally {
    for (const lease of leases) lease.release()
    await Promise.all([setup.renderer.idle(), other.renderer.idle()])
    for (const lease of leases) expect(() => lease.image.width).toThrow("disposed")
    await Promise.all([setup.dispose(), other.dispose()])
  }
})

test("real Solid/OpenTUI WorktreeIcon shares listeners, upgrades Kitty/Sixel, tracks exact backdrop and cleans up", async () => {
  const script = `
import assert from "node:assert/strict"
import { ImageRenderable, TextRenderable, RGBA } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities } from "@opentui/core/testing"
import { render } from "@opentui/solid"
import { Show, createComponent, createSignal } from "solid-js"
import { ModelIcon } from "./src/tui/model-icon"
import { WORKTREE_ICON_FALLBACK, WorktreeIcon } from "./src/tui/worktree-icon"

const setup = await createTestRenderer({ width: 40, height: 4 })
const renderer = setup.renderer
const color = RGBA.fromHex("#202124")
const theme = { background: { base: RGBA.fromHex("#fafafa") }, text: { base: color, muted: color, action: { primary: { base: color } }, feedback: { success: { base: color }, warning: { base: color }, error: { base: color } } } }
let resolution = null
Object.defineProperty(renderer, "resolution", { configurable: true, get: () => resolution })
const [mode, setMode] = createSignal("light")
const [kind, setKind] = createSignal("branch")
const [fg, setFg] = createSignal(RGBA.fromHex("#527298"))
const [bg, setBg] = createSignal(RGBA.fromHex("#fafafa"))
const [shown, setShown] = createSignal(true)
const descendants = (root) => root.getChildren().flatMap((child) => [child, ...descendants(child)])
const renderedImages = () => descendants(renderer.root).filter((node) => node instanceof ImageRenderable)
const renderedTexts = () => descendants(renderer.root).filter((node) => node instanceof TextRenderable)
const caps = (next) => renderer.emit("capabilities", setRendererCapabilities(renderer, next))
const events = ["capabilities", "resize", "frame"]
const before = events.map((event) => renderer.listenerCount(event))
const seen = new Set()

try {
  caps({ kitty_graphics: false })
  await render(() => createComponent(Show, {
    get when() { return shown() },
    get children() {
      return [
        createComponent(WorktreeIcon, {
          get kind() { return kind() },
          renderer,
          get mode() { return mode() },
          get fg() { return fg() },
          get bg() { return bg() },
        }),
        createComponent(WorktreeIcon, {
          kind: "layers-ready",
          renderer,
          get mode() { return mode() },
          fg: RGBA.fromHex("#266c5d"),
          get bg() { return bg() },
        }),
        createComponent(ModelIcon, {
          model: "openai/gpt-6",
          renderer,
          theme,
          get mode() { return mode() },
        }),
      ]
    },
  }), renderer)
  await setup.flush()
  for (const [index, event] of events.entries()) assert.equal(renderer.listenerCount(event), before[index] + 1)
  assert.equal(renderedImages().length, 0)
  for (const [k, glyph] of Object.entries(WORKTREE_ICON_FALLBACK)) {
    setKind(k)
    await setup.flush()
    const texts = renderedTexts()
    assert.equal(texts[0].width, 2)
    assert.equal(texts[0].height, 1)
    assert.ok(setup.captureCharFrame().includes(glyph), "missing fallback glyph for " + k)
  }

  setKind("branch")
  caps({ kitty_graphics: true })
  resolution = { width: 960, height: 192 }
  renderer.emit("frame")
  await setup.flush()
  assert.equal(renderedImages().length, 3)
  for (const icon of renderedImages()) {
    await icon.loadPromise
    assert.equal(icon.width, 2)
    assert.equal(icon.height, 1)
    assert.equal(icon.fit, "fill")
    assert.equal(icon.effectiveProtocol, "kitty")
    assert.equal(icon.image?.width, 48)
    assert.equal(icon.image?.height, 48)
    assert.equal(icon.image?.info().hasAlpha, false)
    seen.add(icon.image)
  }

  const initial = renderedImages()[0].source
  renderer.emit("frame")
  renderer.emit("resize", 40, 4)
  await setup.flush()
  assert.equal(renderedImages()[0].source, initial)

  resolution = { width: 680, height: 176 }
  renderer.emit("resize", 40, 4)
  await setup.flush()
  for (const icon of renderedImages()) {
    await icon.loadPromise
    assert.equal(icon.image?.width, 34)
    assert.equal(icon.image?.height, 44)
    seen.add(icon.image)
  }

  resolution = { width: 1200, height: 64 }
  renderer.requestRender()
  await setup.renderOnce()
  await setup.flush()
  await renderedImages()[0].loadPromise
  assert.equal(renderedImages()[0].image?.width, 60)
  assert.equal(renderedImages()[0].image?.height, 16)
  seen.add(renderedImages()[0].image)

  setBg(RGBA.fromHex("#eaf0fa"))
  await setup.flush()
  await renderedImages()[0].loadPromise
  assert.deepEqual([...renderedImages()[0].image.raw().data.slice(0, 4)], [234, 240, 250, 255])
  seen.add(renderedImages()[0].image)

  setBg(undefined)
  setMode("dark")
  await setup.flush()
  await renderedImages()[0].loadPromise
  assert.deepEqual([...renderedImages()[0].image.raw().data.slice(0, 4)], [18, 18, 18, 255])
  seen.add(renderedImages()[0].image)

  const beforeFg = renderedImages()[0].source
  setFg(RGBA.fromHex("#f6c16d"))
  await setup.flush()
  await renderedImages()[0].loadPromise
  assert.notEqual(renderedImages()[0].source, beforeFg)
  seen.add(renderedImages()[0].image)

  caps({ kitty_graphics: true, multiplexer: "tmux" })
  await setup.flush()
  assert.equal(renderedImages().length, 0)
  assert.ok(setup.captureCharFrame().includes("├"))

  resolution = null
  caps({ sixel: true })
  await setup.flush()
  assert.equal(renderedImages().length, 0)

  resolution = { width: 480, height: 96 }
  renderer.requestRender()
  await setup.renderOnce()
  await setup.flush()
  assert.equal(renderedImages().length, 3)
  for (const icon of renderedImages()) {
    await icon.loadPromise
    assert.equal(icon.effectiveProtocol, "sixel")
    assert.equal(icon.image?.width, 24)
    assert.equal(icon.image?.height, 24)
    seen.add(icon.image)
  }

  renderedImages()[0].onError?.(new Error("simulated image error"))
  await setup.flush()
  assert.equal(renderedImages().length, 2)
  assert.ok(setup.captureCharFrame().includes("├"))

  setKind("warn")
  await setup.flush()
  assert.equal(renderedImages().length, 3)
  await renderedImages()[0].loadPromise
  seen.add(renderedImages()[0].image)

  setShown(false)
  await setup.flush()
  await renderer.idle()
  for (const [index, event] of events.entries()) assert.equal(renderer.listenerCount(event), before[index])
  for (const image of seen) assert.throws(() => image.width, /disposed/)
  console.log("WORKTREE_ICON_RENDER_PASS")
} finally { await setup.dispose() }
`
  const child = Bun.spawn([process.execPath, "--preload", "@opentui/solid/preload", "-e", script], {
    cwd: process.cwd(),
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  expect({ code, stderr }).toEqual({ code: 0, stderr: "" })
  expect(stdout).toContain("WORKTREE_ICON_RENDER_PASS")
}, 20000)

test("real CLI renderer emits opaque Kitty RGB for WorktreeIcon with 2x1 placement and exact selection backdrop", async () => {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  let output = ""
  stdout.on("data", (chunk) => { output += chunk.toString() })
  const renderer = await createCliRenderer({
    stdin: stdin as unknown as NodeJS.ReadStream,
    stdout: stdout as unknown as NodeJS.WriteStream,
    width: 30,
    height: 6,
    environment: { TERM: "xterm-kitty" },
    kittyImageTransport: "raw",
    exitOnCtrlC: false,
    exitSignals: [],
    useMouse: false,
    consoleMode: "disabled",
  })
  let lease: ReturnType<typeof acquireWorktreeImage> | undefined
  try {
    stdin.write("\x1b_Gi=31337;OK\x1b\\\x1b[4;264;510t")
    await Bun.sleep(50)
    expect(renderer.capabilities?.kitty_graphics).toBe(true)
    expect(worktreeIconCanvas(renderer)).toEqual({ width: 34, height: 44 })
    lease = acquireWorktreeImage(renderer, "layers-ready", "dark", {
      fg: RGBA.fromHex("#8fdac5"),
      bg: RGBA.fromHex("#26374c"),
    })
    const image = new ImageRenderable(renderer, { source: lease.image, width: 2, height: 1, fit: "fill", protocol: "kitty" })
    renderer.root.add(image)
    await image.loadPromise
    renderer.requestRender()
    await renderer.idle()
    const sequences = [...output.matchAll(/\x1b_G([^;\x1b]*)(?:;([^\x1b]*))?\x1b\\/g)]
    const upload = sequences.find((match) => match[1].includes("a=t") && match[1].includes("s=34,v=44"))
    expect(upload).toBeDefined()
    expect(upload![1]).toMatch(/(?:^|,)f=24(?:,|$)/)
    const placement = sequences.find((match) => match[1].includes("a=p"))
    expect(placement).toBeDefined()
    expect(placement![1]).toMatch(/c=2,r=1/)
    expect(placement![1]).toMatch(/w=34,h=44/)
    expect([...Buffer.from(upload![2], "base64").subarray(0, 3)]).toEqual([38, 55, 76])
    renderer.root.remove(image)
    image.destroy()
    lease.release()
    await renderer.idle()
  } finally {
    lease?.release()
    renderer.destroy()
    await renderer.closed
    stdin.destroy()
    stdout.destroy()
  }
}, 20000)
