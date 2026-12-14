import { inflateSync } from "node:zlib"
import { KEYCAP_ALPHA, KEYCAP_GLYPHS } from "./keycap-glyphs.generated"

type RGB = readonly [number, number, number]
let alpha: Uint8Array | undefined

export function keycapStrip(keys: string[], cellWidth: number, cellHeight: number) {
  if (!keys.length || keys.some(key => !Object.hasOwn(KEYCAP_GLYPHS, key))) return
  const height = Math.max(1, Math.round(cellHeight)), scale = height / 44
  const cap = Math.max(1, Math.round(height * 0.64)), gap = Math.max(1, Math.round(scale * 6))
  let cursor = 0
  const boxes = keys.map(key => {
    const [w, h, offset] = KEYCAP_GLYPHS[key]
    const inkWidth = Math.max(1, Math.round(w * scale)), inkHeight = Math.max(1, Math.round(h * scale))
    const width = Math.max(cap + Math.round(2 * scale), inkWidth + Math.round(cap * 0.63))
    const x = cursor
    cursor += width + gap
    return { x, width, inkWidth, inkHeight, w, h, offset }
  })
  const span = cursor - gap, cols = Math.ceil(span / cellWidth)
  const width = Math.round(cols * cellWidth)
  return { boxes, cap, cols, width, height, left: Math.round((width - span) / 2) }
}

export type Strip = NonNullable<ReturnType<typeof keycapStrip>>

export function rasterizeKeys(strip: Strip, surface: RGB, bg: RGB, fg: RGB) {
  const mask = alpha ??= inflateSync(Buffer.from(KEYCAP_ALPHA, "base64"))
  const { width, height, cap, left } = strip
  const pixels = new Uint8Array(width * height * 4)
  for (let i = 0; i < pixels.length; i += 4) {
    pixels.set(surface, i)
    pixels[i + 3] = 255
  }
  const top = Math.round((height - cap) / 2), radius = Math.round(cap * 0.21)
  for (const box of strip.boxes) {
    const { x, w, h, offset, inkWidth, inkHeight } = box
    for (let row = 0; row < cap; row++) for (let col = 0; col < box.width; col++) {
      const dx = Math.max(0, radius - Math.min(col, box.width - col - 1) - 0.5)
      const dy = Math.max(0, radius - Math.min(row, cap - row - 1) - 0.5)
      const fill = Math.min(1, Math.max(0, radius + 0.5 - Math.hypot(dx, dy)))
      const i = ((top + row) * width + left + x + col) * 4
      for (let c = 0; c < 3; c++) pixels[i + c] = Math.round(surface[c] + fill * (bg[c] - surface[c]))
    }
    const start = left + x + Math.round((box.width - inkWidth) / 2), y = Math.round((height - inkHeight) / 2)
    for (let row = 0; row < inkHeight; row++) for (let col = 0; col < inkWidth; col++) {
      const x0 = col * w / inkWidth, x1 = (col + 1) * w / inkWidth
      const y0 = row * h / inkHeight, y1 = (row + 1) * h / inkHeight
      let total = 0
      for (let v = Math.floor(y0); v < y1; v++) for (let u = Math.floor(x0); u < x1; u++) {
        total += mask[offset + v * w + u] * (Math.min(u + 1, x1) - Math.max(u, x0)) * (Math.min(v + 1, y1) - Math.max(v, y0))
      }
      const ink = total / (255 * (x1 - x0) * (y1 - y0))
      const i = ((y + row) * width + start + col) * 4
      for (let c = 0; c < 3; c++) pixels[i + c] = Math.round(bg[c] + ink * (fg[c] - bg[c]))
    }
  }
  return pixels
}
