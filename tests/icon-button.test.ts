import { expect, test } from "bun:test"
import { createTestRenderer } from "@opentui/core/testing"
import { acquireIconButtonImage, iconButtonCanvas, rasterizeIconButton, type IconButtonKind } from "../src/tui/icon-button"

const kinds: IconButtonKind[] = ["open", "collapse", "close"]

test("button canvas matches three terminal cells and falls back to 3:2 pixels", () => {
  for (const [cellWidth, cellHeight, width, height] of [[17, 44, 51, 44], [12, 24, 36, 24], [8.5, 22, 26, 22], [0.1, 0.1, 1, 1]]) {
    expect(iconButtonCanvas({ resolution: { width: cellWidth * 30, height: cellHeight * 6 }, terminalWidth: 30, terminalHeight: 6 })).toEqual({ width, height })
  }
  for (const resolution of [null, { width: 0, height: 100 }, { width: 100, height: -1 }]) {
    expect(iconButtonCanvas({ resolution, terminalWidth: 30, terminalHeight: 6 })).toEqual({ width: 72, height: 48 })
  }
  expect(iconButtonCanvas({ resolution: { width: 100, height: 100 }, terminalWidth: 0, terminalHeight: 6 })).toEqual({ width: 72, height: 48 })
  for (const glyph of [" → ", " » ", " ✕ "]) expect(Bun.stringWidth(glyph)).toBe(3)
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
    expect(buffers[0]).not.toEqual(buffers[1])
    expect(buffers[1]).not.toEqual(buffers[2])
    expect(buffers[2]).not.toEqual(buffers[0])
  }
  for (const kind of kinds) expect(rasterizeIconButton(kind, 1, 1, [0, 0, 0], [20, 20, 20], [255, 255, 255])[3]).toBe(255)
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
      acquire(setup.renderer, "open", 52, 44, base[3], base[4], base[5]),
      acquire(setup.renderer, "open", 51, 45, base[3], base[4], base[5]),
      acquire(setup.renderer, "open", 51, 44, [251, 250, 250], base[4], base[5]),
      acquire(setup.renderer, "open", 51, 44, base[3], [221, 220, 220], base[5]),
      acquire(setup.renderer, "open", 51, 44, base[3], base[4], [33, 32, 32]),
    ]
    for (const variant of variants) expect(variant.image).not.toBe(first.image)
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
