import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { inflateSync } from "node:zlib"
import { createTestRenderer } from "@opentui/core/testing"
import { capsuleCanvas, capsuleVerticalBounds, pixelCapsuleCols, rasterizeCapsule } from "../src/tui/capsule-raster"
import { CAPSULE_GLYPHS } from "../src/tui/capsule-glyphs.generated"
import { acquireCapsuleImage } from "../src/tui/pixel-capsule"
import { measureCapsuleInk } from "./fixtures/capsule-measure"

const badges = [
  ["R1", "shield-check", 9], ["R23", "shield-cross", 10],
  ["Flow", "◈", 8], ["Calls", "↳", 9], ["0/3", "▶", 7], ["2/3", "▶", 7], ["3/3", undefined, 5], ["0/0", undefined, 5],
  ["4/5", "⏸", 7], ["0/1", "?", 7], ["1/3", "✗", 7], ["5/5", undefined, 5],
  ["12/40", undefined, 7], ["999/999", undefined, 9], ["100/120", "▶", 11],
  ["1", "±", 5], ["123", "±", 7],
] as const

test("review shields have distinct antialiased marks without changing the round", () => {
  expect(pixelCapsuleCols("", "shield-alert", 14, 20, 44)).toBe(3)
  for (const height of [20, 44, 64]) {
    const variants = ["check", "cross", "dots", "pause", "alert", "question"].map((mark) => {
      const pixels = rasterizeCapsule("R2", `shield-${mark}`, height * 3, height, [0, 0, 0], [0, 0, 0], [0, 255, 0], [255, 0, 0])
      const shield = pixels.filter((_, i) => i % 4 === 0)
      expect(shield.includes(255)).toBe(true)
      expect(shield.some((value) => value > 0 && value < 255)).toBe(true)
      return { shield: shield.join(), round: pixels.filter((_, i) => i % 4 === 1).join() }
    })
    expect(new Set(variants.map((v) => v.shield)).size).toBe(6)
    expect(new Set(variants.map((v) => v.round)).size).toBe(1)
  }
})

test("review pills switch between native images and full text", async () => {
  const child = Bun.spawn([process.execPath, "--preload", "@opentui/solid/preload", "tests/fixtures/review-pill-render.tsx"], { stdout: "pipe", stderr: "pipe" })
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  expect({ code, stderr }).toEqual({ code: 0, stderr: "" })
  expect(stdout).toContain("REVIEW_PILL_PASS")
})

test("capsule ink is optically centered with extra bottom breathing room", () => {
  for (const [text, icon, textCols] of badges) {
    const width = pixelCapsuleCols(text, icon, textCols, 20, 44) * 20, height = 44
    const pixels = rasterizeCapsule(text, icon, width, height, [0, 0, 0], [64, 64, 64], [255, 255, 255])
    const measured = measureCapsuleInk(pixels, width, height)
    const { pillTop, pillBottom, centerY } = capsuleVerticalBounds(height)
    expect([measured.pillMinY, measured.pillMaxY + 1], text).toEqual([pillTop, pillBottom])
    expect(pillTop, text).toBeLessThan(height - pillBottom)
    expect(Math.abs(measured.leftPad - measured.rightPad), text).toBeLessThanOrEqual(2)
    expect(Math.abs(measured.inkCenterY - centerY), text).toBeLessThanOrEqual(1.5)
  }
})

test("left-aligned change chips draw a folded file with plus and minus before the digits", () => {
  for (const height of [16, 24, 48, 96]) {
    const width = height * 3, black = [0, 0, 0] as const
    const pixels = rasterizeCapsule("42", "±", width, height, black, black, [0, 255, 0], [255, 0, 0], "left")
    const columns = (channel: number) => Array.from({ length: width }, (_, x) => x).filter((x) =>
      Array.from({ length: height }, (_, y) => pixels[(y * width + x) * 4 + channel]!).some((v) => v > 80))
    const icon = columns(0), text = columns(1)
    expect(icon.length).toBeGreaterThan(height * 0.22)
    expect(icon.at(-1)!).toBeLessThan(text[0]!)
    if (height < 48) continue
    const runs = (x: number) => Array.from({ length: height }, (_, y) => pixels[(y * width + x) * 4]! > 100 ? "#" : ".").join("").match(/#+/g)
    expect(runs(icon[Math.floor(icon.length * 0.4)]!)?.length).toBe(4) // top, plus, minus, bottom
    if (height === 96) expect(runs(icon[Math.floor(icon.length * 0.74)]!)?.length).toBe(3) // diagonal, fold, bottom
  }
})

test("vertical geometry snaps the optical center to integer pill edges", () => {
  expect(capsuleVerticalBounds(24)).toEqual({ pillHeight: 16, pillTop: 3, pillBottom: 19, centerY: 11 })
  expect(capsuleVerticalBounds(44)).toEqual({ pillHeight: 30, pillTop: 5, pillBottom: 35, centerY: 20 })
  expect(capsuleVerticalBounds(48)).toEqual({ pillHeight: 33, pillTop: 6, pillBottom: 39, centerY: 22.5 })
  for (let height = 1; height <= 128; height++) {
    const { pillTop, pillBottom } = capsuleVerticalBounds(height)
    expect(pillTop).toBeGreaterThanOrEqual(height >= 5 ? 1 : 0)
    expect(height - pillBottom).toBeGreaterThanOrEqual(pillTop)
  }
})

test("offline alpha atlas is bounded and contains glyphs, not ratio combinations", () => {
  expect(readFileSync("src/tui/capsule-glyphs.generated.ts").length).toBeLessThan(15000)
  expect(CAPSULE_GLYPHS.fontIndex).toBe(2)
  expect(Object.keys(CAPSULE_GLYPHS.glyphs).sort()).toEqual([..."0123456789/?R", "Flow", "Calls"].sort())
  const advances = new Set<number>()
  for (const [key, glyph] of Object.entries(CAPSULE_GLYPHS.glyphs)) {
    const mask = inflateSync(Buffer.from(glyph.alpha, "base64"))
    expect(mask.length).toBe(glyph.width * glyph.height)
    expect(mask.includes(255)).toBe(true)
    expect(mask.some((value) => value > 0 && value < 255)).toBe(true)
    expect(glyph.top).toBeLessThan(0)
    if (/^\d$/.test(key)) advances.add(glyph.advance)
  }
  expect(advances.size).toBe(1)
})

test("pixel columns fit snug glyph metrics without reducing text fallback budgets", () => {
  for (const [text, icon, textCols, expected] of [
    ["Flow", "◈", 8, 6], ["Calls", "↳", 9, 6], ["0/3", "▶", 7, 5],
    ["3/3", undefined, 5, 4], ["0/0", undefined, 5, 4], ["12/40", undefined, 7, 5],
  ] as const) expect(pixelCapsuleCols(text, icon, textCols, 20, 44)).toBe(expected)
  expect(pixelCapsuleCols("branch", undefined, 8, 20, 44)).toBe(8)
  expect(pixelCapsuleCols("Flow", "!", 8, 20, 44)).toBe(8)
  expect(pixelCapsuleCols("Flow", "◈", 8, 0, 44)).toBe(8)
  expect(pixelCapsuleCols("Flow", "◈", 8, -1, 44)).toBe(8)
  expect(pixelCapsuleCols("Flow", "◈", 8, 4, 48)).toBe(8)
  expect(pixelCapsuleCols("0/0", undefined, 5, 30, 44)).toBe(3)
})

test("wide cell and fixed-width canvases keep the pill snug and centered", () => {
  const surface = [250, 250, 250] as const
  for (const cols of [pixelCapsuleCols("Flow", "◈", 8, 30, 44), 8, 16]) {
    const { width, height } = capsuleCanvas(cols, 30, 44)
    const pixels = rasterizeCapsule("Flow", "◈", width, height, surface, [210, 210, 210], [20, 20, 20])
    const occupied = Array.from({ length: width }, (_, column) => column).filter((column) =>
      pixels[(Math.floor(capsuleVerticalBounds(height).centerY) * width + column) * 4] !== surface[0])
    expect(occupied.length).toBeLessThanOrEqual(102)
    expect(occupied[0] + occupied.at(-1)!).toBe(width - 1)
  }
})

for (const dark of [false, true]) for (const [cellWidth, cellHeight] of [[20, 44], [16, 44], [24, 48], [12, 24], [4, 48], [30, 44]]) {
  test(`slim opaque raster ${dark ? "dark" : "light"} ${cellWidth}x${cellHeight}`, () => {
    const surface = dark ? [18, 18, 18] as const : [250, 250, 250] as const
    const bg = dark ? [45, 45, 45] as const : [220, 220, 220] as const
    const fg = dark ? [230, 230, 230] as const : [32, 32, 32] as const
    const iconFg = [100, 170, 240] as const
    const seen = new Set<string>()
    for (const [text, icon, textCols] of badges) {
      const cols = pixelCapsuleCols(text, icon, textCols, cellWidth, cellHeight)
      const { width, height } = capsuleCanvas(cols, cellWidth, cellHeight)
      expect([width, height]).toEqual([cols * cellWidth, cellHeight])
      const pixels = rasterizeCapsule(text, icon, width, height, surface, bg, fg, iconFg)
      expect(pixels.length).toBe(width * height * 4)
      expect(pixels.every((value, offset) => Number.isFinite(value) && (offset % 4 !== 3 || value === 255))).toBe(true)
      const { pillTop, pillBottom } = capsuleVerticalBounds(height)
      if (height >= 24) expect(pillTop).toBeLessThan(height - pillBottom)
      let solid = 0, ink = 0, iconInk = 0, minInk = width, maxInk = -1
      for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) {
        const offset = (row * width + column) * 4
        const pixel = pixels.subarray(offset, offset + 3)
        if (row < pillTop || row >= pillBottom) expect([...pixel]).toEqual([...surface])
        if (pixel.every((value, channel) => value === bg[channel])) solid++
        if (pixel.every((value, channel) => Math.abs(value - fg[channel]) < 70)) {
          ink++; minInk = Math.min(minInk, column); maxInk = Math.max(maxInk, column)
        }
        if (pixel[2] - pixel[0] > 40) iconInk++
      }
      expect(solid).toBeGreaterThan(width)
      expect(ink).toBeGreaterThan(0)
      expect(minInk).toBeGreaterThan(0)
      expect(maxInk).toBeLessThan(width - 1)
      if (icon) expect(iconInk).toBeGreaterThan(0)
      const encoded = Buffer.from(pixels).toString("base64")
      expect(seen.has(encoded)).toBe(false)
      seen.add(encoded)
    }
  })
}

test("canvas rounds fractional cells exactly and rejects non-badge text", () => {
  expect(capsuleCanvas(7, 8.5, 22.2)).toEqual({ width: 60, height: 22 })
  expect(capsuleCanvas(1, 0.1, 0.1)).toEqual({ width: 1, height: 1 })
  expect(() => rasterizeCapsule("branch", undefined, 100, 44, [0, 0, 0], [30, 30, 30], [255, 255, 255])).toThrow("Unsupported capsule glyph")
})

test("capsule cache shares owner-scoped leases and retires every key variant at idle", async () => {
  const setup = await createTestRenderer({ width: 30, height: 6 })
  const other = await createTestRenderer({ width: 30, height: 6 })
  const leases: ReturnType<typeof acquireCapsuleImage>[] = []
  const acquire = (...args: Parameters<typeof acquireCapsuleImage>) => {
    const lease = acquireCapsuleImage(...args)
    leases.push(lease)
    return lease
  }
  const base = ["0/3", "▶", 7, 140, 44, [250, 250, 250], [220, 220, 220], [32, 32, 32], [80, 100, 160]] as const
  try {
    const first = acquire(setup.renderer, ...base), shared = acquire(setup.renderer, ...base)
    expect(first.image.info()).toMatchObject({ width: 140, height: 44, hasAlpha: false })
    expect(shared.image).toBe(first.image)
    const centered = acquire(setup.renderer, ...base, "center")
    expect(centered.image).toBe(first.image)
    centered.release()
    const variants = [
      acquire(setup.renderer, ...base, "left"),
      acquire(setup.renderer, ...base, "right"),
      acquire(other.renderer, ...base),
      acquire(setup.renderer, "0/4", "▶", 7, 140, 44, base[5], base[6], base[7], base[8]),
      acquire(setup.renderer, "0/3", "⏸", 7, 140, 44, base[5], base[6], base[7], base[8]),
      acquire(setup.renderer, "0/3", "▶", 8, 140, 44, base[5], base[6], base[7], base[8]),
      acquire(setup.renderer, "0/3", "▶", 7, 141, 44, base[5], base[6], base[7], base[8]),
      acquire(setup.renderer, "0/3", "▶", 7, 140, 45, base[5], base[6], base[7], base[8]),
      acquire(setup.renderer, "0/3", "▶", 7, 140, 44, [251, 250, 250], base[6], base[7], base[8]),
      acquire(setup.renderer, "0/3", "▶", 7, 140, 44, base[5], [221, 220, 220], base[7], base[8]),
      acquire(setup.renderer, "0/3", "▶", 7, 140, 44, base[5], base[6], [33, 32, 32], base[8]),
      acquire(setup.renderer, "0/3", "▶", 7, 140, 44, base[5], base[6], base[7], [81, 100, 160]),
    ]
    for (const variant of variants) expect(variant.image).not.toBe(first.image)
    first.release(); first.release()
    await setup.renderer.idle()
    expect(shared.image.width).toBe(140)
    shared.release()
    const replacement = acquire(setup.renderer, ...base)
    expect(replacement.image).not.toBe(shared.image)
    await setup.renderer.idle()
    expect(() => shared.image.width).toThrow("disposed")
    const idle = Object.getOwnPropertyDescriptor(setup.renderer, "idle")
    Object.defineProperty(setup.renderer, "idle", { configurable: true, value: undefined })
    try {
      const immediate = acquire(setup.renderer, "7/9", undefined, 5, 100, 44, base[5], base[6], base[7])
      immediate.release()
      expect(() => immediate.image.width).toThrow("disposed")
    } finally {
      if (idle) Object.defineProperty(setup.renderer, "idle", idle)
      else Reflect.deleteProperty(setup.renderer, "idle")
    }
  } finally {
    for (const lease of leases) lease.release()
    await Promise.all([setup.renderer.idle(), other.renderer.idle()])
    for (const lease of leases) expect(() => lease.image.width).toThrow("disposed")
    await Promise.all([setup.dispose(), other.dispose()])
  }
})

test("pixel capsule lifecycle and composer padding through a native renderer", async () => {
  const child = Bun.spawn([process.execPath, "--preload", "@opentui/solid/preload", "tests/fixtures/pixel-capsule-render.tsx"], { stdout: "pipe", stderr: "pipe" })
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  expect({ code, stderr }).toEqual({ code: 0, stderr: "" })
  expect(stdout).toContain("PIXEL_CAPSULE_RENDER_PASS")
}, 30000)
