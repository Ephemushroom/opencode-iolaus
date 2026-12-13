import { rasterizeCapsule } from "./capsule-raster"
import type { WorktreeBadge } from "./homerepo-view"
import type { RGB } from "./model-icon"
import { rasterizeWorktreeIcon } from "./worktree-icon"

const black: RGB = [0, 0, 0]
const white: RGB = [255, 255, 255]

export function createWorktreeStrip(cellWidth: number, cellHeight: number) {
  const height = Math.max(1, Math.round(cellHeight))
  const gap = Math.max(1, Math.round(cellWidth / 2))
  const cache = new Map<string, { pixels: Uint8Array, width: number, left: number, ink: number }>()

  function mask(kind: WorktreeBadge["kind"] | "label", text = "") {
    const key = `${kind}:${text}`
    const cached = cache.get(key)
    if (cached) return cached

    // Red tracks total coverage, green the foreground contribution within it.
    const width = Math.max(1, Math.round(cellWidth * (text ? text.length + 4 : 2)))
    const pixels = kind === "label" ? rasterizeCapsule(text, undefined, width, height, black, black, white)
      : text ? rasterizeCapsule(text, "±", width, height, black, [255, 0, 0], white, white, "left")
      : rasterizeWorktreeIcon(kind, width, height, black, white)
    let left = width, right = -1
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] <= 20) continue
      const x = (i / 4) % width
      left = Math.min(left, x)
      right = Math.max(right, x)
    }
    const result = { pixels, width, left, ink: Math.max(0, right - left + 1) }
    if (cache.size >= 128) cache.delete(cache.keys().next().value!)
    cache.set(key, result)
    return result
  }

  function layout(badges: readonly WorktreeBadge[]) {
    const parts: { shape: ReturnType<typeof mask>; start: number; index: number }[] = []
    let next = 0
    for (const [index, { kind, text }] of badges.entries()) {
      const pill = kind === "file-diff" && text !== "?"
      const shape = mask(kind, pill ? text : "")
      if (index) next += gap
      parts.push({ shape, start: next, index })
      next += shape.ink
      if (!pill && text) {
        const label = mask("label", text)
        next += Math.max(1, Math.round(cellWidth / 4))
        parts.push({ shape: label, start: next, index })
        next += label.ink
      }
    }
    return { parts, cols: Math.ceil(next / cellWidth) }
  }

  function render(badges: readonly WorktreeBadge[], surface: RGB, colors: readonly RGB[], pill: RGB) {
    const { parts, cols } = layout(badges)
    const width = Math.round(cols * cellWidth)
    const pixels = new Uint8Array(width * height * 4)
    const backdrop = [...surface, 255]
    for (let i = 0; i < pixels.length; i += 4) pixels.set(backdrop, i)
    for (const { shape, start, index } of parts) {
      const color = colors[index]
      for (let y = 0; y < height; y++) for (let x = 0; x < shape.ink; x++) {
        const source = (y * shape.width + shape.left + x) * 4
        const coverage = shape.pixels[source]
        if (!coverage) continue
        const fg = shape.pixels[source + 1]
        const target = (y * width + start + x) * 4
        for (let c = 0; c < 3; c++) {
          pixels[target + c] = Math.round((surface[c] * (255 - coverage) + pill[c] * (coverage - fg) + color[c] * fg) / 255)
        }
      }
    }
    return { pixels, width, height }
  }

  return { cellWidth, height, columns: (badges: readonly WorktreeBadge[]) => layout(badges).cols, render }
}
