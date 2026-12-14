import { inflateSync } from "node:zlib"
import { CAPSULE_GLYPHS } from "./capsule-glyphs.generated"
import { fileDiffDistance } from "./file-diff-stroke"

type RGB = readonly [number, number, number]
export type CapsuleAlign = "center" | "left" | "right"
type GlyphKey = keyof typeof CAPSULE_GLYPHS.glyphs
const masks = new Map<GlyphKey, Uint8Array>()
const clamp = (value: number) => Math.max(0, Math.min(1, value))

function glyphMask(key: GlyphKey) {
  let pixels = masks.get(key)
  if (!pixels) {
    pixels = inflateSync(Buffer.from(CAPSULE_GLYPHS.glyphs[key].alpha, "base64"))
    masks.set(key, pixels)
  }
  return pixels
}

function roundedBox(horizontal: number, vertical: number, halfWidth: number, halfHeight: number, radius: number) {
  const deltaX = Math.abs(horizontal) - halfWidth + radius
  const deltaY = Math.abs(vertical) - halfHeight + radius
  return Math.hypot(Math.max(deltaX, 0), Math.max(deltaY, 0)) + Math.min(Math.max(deltaX, deltaY), 0) - radius
}

function segment(horizontal: number, vertical: number, startX: number, startY: number, endX: number, endY: number) {
  const deltaX = endX - startX, deltaY = endY - startY
  const along = clamp(((horizontal - startX) * deltaX + (vertical - startY) * deltaY) / (deltaX * deltaX + deltaY * deltaY))
  return Math.hypot(horizontal - startX - along * deltaX, vertical - startY - along * deltaY)
}

const shields = new Set(["shield-check", "shield-cross", "shield-pause", "shield-dots", "shield-alert", "shield-question"])

function shieldDistance(icon: string, x: number, y: number) {
  const side = Math.abs(x)
  const body = Math.max(side - 0.86, -y - 1 + side * 0.32, Math.hypot(side + 0.28, Math.max(0, y + 0.13)) - 1.14)
  const mark = icon === "shield-check" ? Math.min(segment(x, y, -0.44, -0.06, -0.12, 0.25), segment(x, y, -0.12, 0.25, 0.45, -0.36)) - 0.125
    : icon === "shield-cross" ? segment(side, Math.abs(y + 0.08), 0, 0, 0.32, 0.32) - 0.12
    : icon === "shield-pause" ? roundedBox(side - 0.22, y + 0.08, 0.11, 0.36, 0.05)
    : icon === "shield-dots" ? Math.hypot(Math.min(side, Math.abs(side - 0.42)), y + 0.08) - 0.135
    : Math.min(Math.hypot(x, y - 0.35) - 0.125, icon === "shield-alert" ? segment(x, y, 0, -0.53, 0, 0.01) - 0.12
      : Math.min(Math.max(Math.abs(Math.hypot(x, y + 0.34) - 0.23), y + 0.34), segment(x, y, 0.23, -0.34, 0, -0.06), segment(x, y, 0, -0.06, 0, 0.03)) - 0.105)
  return Math.max(body, -mark)
}

function iconDistance(icon: string, horizontal: number, vertical: number) {
  if (shields.has(icon)) return shieldDistance(icon, horizontal, vertical)
  const stroke = 0.13
  if (icon === "±") return (fileDiffDistance(12 + horizontal * 11, 12 + vertical * 11) - 1) / 11
  if (icon === "◈") return Math.min(Math.abs((Math.abs(horizontal) + Math.abs(vertical) - 0.82) / Math.SQRT2) - 0.12,
    (Math.abs(horizontal) + Math.abs(vertical) - 0.26) / Math.SQRT2)
  if (icon === "▶") return Math.max(-horizontal - 0.58, (horizontal + Math.abs(vertical) * (1.16 / 0.68) - 0.58) / Math.hypot(1, 1.16 / 0.68))
  if (icon === "⏸") return roundedBox(Math.abs(horizontal) - 0.30, vertical, 0.13, 0.65, 0.04)
  if (icon === "✗") return Math.min(segment(horizontal, vertical, -0.5, -0.5, 0.5, 0.5), segment(horizontal, vertical, -0.5, 0.5, 0.5, -0.5)) - stroke
  return Math.min(segment(horizontal, vertical, -0.52, -0.58, -0.52, 0.22), segment(horizontal, vertical, -0.52, 0.22, 0.52, 0.22),
    segment(horizontal, vertical, 0.16, -0.14, 0.52, 0.22), segment(horizontal, vertical, 0.16, 0.58, 0.52, 0.22)) - stroke
}

function iconInkAspect(icon: string | undefined) {
  if (icon && shields.has(icon)) return 0.86 * 1.32
  if (icon === "±") return 9 / 11
  if (icon === "◈") return 0.82 + 0.12 * Math.SQRT2
  if (icon === "▶") return 0.58
  if (icon === "⏸") return 0.43
  if (icon === "✗") return 0.63
  if (icon === "↳") return 0.65
  if (icon === "?") return CAPSULE_GLYPHS.glyphs["?"].width / CAPSULE_GLYPHS.capHeight
  return 0
}

function areaAlpha(key: GlyphKey, left: number, top: number, right: number, bottom: number) {
  const glyph = CAPSULE_GLYPHS.glyphs[key], pixels = glyphMask(key)
  let total = 0
  for (let row = Math.max(0, Math.floor(top)); row < Math.min(glyph.height, Math.ceil(bottom)); row++) {
    const vertical = Math.min(row + 1, bottom) - Math.max(row, top)
    for (let column = Math.max(0, Math.floor(left)); column < Math.min(glyph.width, Math.ceil(right)); column++) {
      total += pixels[row * glyph.width + column] * vertical * (Math.min(column + 1, right) - Math.max(column, left))
    }
  }
  return total / ((right - left) * (bottom - top) * 255)
}

export function capsuleCanvas(cols: number, cellWidth: number, cellHeight: number) {
  return { width: Math.max(1, Math.round(cols * cellWidth)), height: Math.max(1, Math.round(cellHeight)) }
}

export function capsuleVerticalBounds(height: number) {
  const pillHeight = Math.max(1, Math.round(height * 0.68))
  const pillTop = Math.min(Math.floor((height - pillHeight) / 2), Math.max(height >= 4 ? 1 : 0, Math.round(height * 0.465 - pillHeight / 2)))
  return { pillHeight, pillTop, pillBottom: pillTop + pillHeight, centerY: pillTop + pillHeight / 2 }
}

function capsuleMetrics(text: string, icon: string | undefined, height: number) {
  const keys: GlyphKey[] = text === "Flow" || text === "Calls" ? [text] : [...text].map((character) => {
    if (!Object.hasOwn(CAPSULE_GLYPHS.glyphs, character)) throw new Error(`Unsupported capsule glyph: ${character}`)
    return character as GlyphKey
  })
  if (icon && !shields.has(icon) && !["◈", "↳", "▶", "⏸", "?", "✗", "±"].includes(icon)) throw new Error(`Unsupported capsule icon: ${icon}`)
  const { pillHeight } = capsuleVerticalBounds(height)
  const capHeight = pillHeight * 0.56
  const iconAspect = iconInkAspect(icon)
  if (!keys.length && icon && shields.has(icon)) return { keys, pillHeight, textMinX: 0, textInkWidth: 0, top: 0, bottom: 0,
    capHeight, naturalScale: 1, naturalWidth: capHeight * iconAspect, iconAspect }
  const glyphs = keys.map((key) => CAPSULE_GLYPHS.glyphs[key])
  const advance = glyphs.reduce((sum, glyph) => sum + glyph.advance, 0)
  const textMinX = glyphs[0].left
  const lastGlyph = glyphs[glyphs.length - 1]
  const textInkWidth = advance - lastGlyph.advance + lastGlyph.left + lastGlyph.width - textMinX
  const opticalGlyphs = keys.includes("/") && keys.some((key) => /^\d$/.test(key))
    ? keys.filter((key) => /^\d$/.test(key)).map((key) => CAPSULE_GLYPHS.glyphs[key]) : glyphs
  const top = Math.min(...opticalGlyphs.map((glyph) => glyph.top))
  const bottom = Math.max(...opticalGlyphs.map((glyph) => glyph.top + glyph.height))
  const naturalScale = capHeight / CAPSULE_GLYPHS.capHeight
  const naturalWidth = textInkWidth * naturalScale + (icon ? capHeight * (iconAspect + 0.30) : 0)
  return { keys, pillHeight, textMinX, textInkWidth, top, bottom, capHeight, naturalScale, naturalWidth, iconAspect }
}

export function pixelCapsuleCols(text: string, icon: string | undefined, textCols: number, cellWidth: number, cellHeight: number): number {
  if (cellWidth <= 0) return textCols
  try {
    const { pillHeight, naturalWidth } = capsuleMetrics(text, icon, cellHeight)
    const targetPillWidth = Math.max(pillHeight, naturalWidth + pillHeight * 0.86)
    const inset = Math.max(1, cellHeight * 0.06)
    return Math.min(textCols, Math.max(3, Math.ceil((targetPillWidth + inset * 2) / cellWidth)))
  } catch {
    return textCols
  }
}

export function rasterizeCapsule(text: string, icon: string | undefined, width: number, height: number, surface: RGB, bg: RGB, fg: RGB, iconFg: RGB = fg, align: CapsuleAlign = "center") {
  const { keys, pillHeight, textMinX, textInkWidth, top, bottom, capHeight, naturalScale, naturalWidth, iconAspect } = capsuleMetrics(text, icon, height)
  const { centerY } = capsuleVerticalBounds(height)
  const inset = Math.min(width * 0.05, Math.max(1, height * 0.06))
  const leftInset = Math.max(1, Math.round(height * 0.04))
  const rightInset = Math.max(leftInset, Math.round(height * 0.14))
  const pillWidth = Math.min(width - (align === "left" ? leftInset + rightInset : inset * 2), Math.max(pillHeight, Math.round(naturalWidth + pillHeight * 0.96)))
  const centerX = align === "left" ? leftInset + pillWidth / 2 : align === "right" ? width - inset - pillWidth / 2 : width / 2
  const padding = Math.min(pillHeight * 0.35, pillWidth * 0.12)
  const fit = Math.min(1, Math.max(0.01, pillWidth - padding * 2) / naturalWidth)
  const scale = naturalScale * fit, iconSize = capHeight * fit, gap = text ? iconSize * 0.30 : 0
  const iconInkWidth = iconSize * iconAspect
  const contentWidth = textInkWidth * scale + (icon ? iconInkWidth + gap : 0)
  const contentLeft = centerX - contentWidth / 2
  const baseline = centerY - (top + bottom) * scale / 2
  const pixels = new Uint8Array(width * height * 4)
  const blend = (column: number, row: number, color: RGB, alpha: number) => {
    const offset = (row * width + column) * 4
    for (let channel = 0; channel < 3; channel++) pixels[offset + channel] = Math.round(pixels[offset + channel] + (color[channel] - pixels[offset + channel]) * alpha)
  }
  for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) {
    const offset = (row * width + column) * 4
    pixels.set([...surface, 255], offset)
    const alpha = clamp(0.5 - roundedBox(column + 0.5 - centerX, row + 0.5 - centerY, pillWidth / 2, pillHeight / 2, Math.min(pillHeight, pillWidth) / 2))
    blend(column, row, bg, alpha)
  }
  const drawGlyph = (key: GlyphKey, left: number, baseline: number, scale: number, color: RGB) => {
    const glyph = CAPSULE_GLYPHS.glyphs[key]
    const startX = left + glyph.left * scale, startY = baseline + glyph.top * scale
    for (let row = Math.max(0, Math.floor(startY)); row < Math.min(height, Math.ceil(startY + glyph.height * scale)); row++) {
      for (let column = Math.max(0, Math.floor(startX)); column < Math.min(width, Math.ceil(startX + glyph.width * scale)); column++) {
        blend(column, row, color, areaAlpha(key, (column - startX) / scale, (row - startY) / scale, (column + 1 - startX) / scale, (row + 1 - startY) / scale))
      }
    }
  }
  if (icon === "?") {
    const glyph = CAPSULE_GLYPHS.glyphs["?"]
    drawGlyph("?", contentLeft - glyph.left * scale, centerY - (glyph.top + glyph.height / 2) * scale, scale, iconFg)
  } else if (icon) {
    const half = iconSize / 2 * (shields.has(icon) ? 1.32 : 1)
    for (let row = Math.max(0, Math.floor(centerY - half - 0.5)); row < Math.min(height, Math.ceil(centerY + half + 0.5)); row++) {
      for (let column = Math.max(0, Math.floor(contentLeft - 0.5)); column < Math.min(width, Math.ceil(contentLeft + iconInkWidth + 0.5)); column++) {
        blend(column, row, iconFg, clamp(0.5 - iconDistance(icon, (column + 0.5 - contentLeft - iconInkWidth / 2) / half, (row + 0.5 - centerY) / half) * half))
      }
    }
  }
  let cursor = contentLeft + (icon ? iconInkWidth + gap : 0) - textMinX * scale
  for (const key of keys) {
    drawGlyph(key, cursor, baseline, scale, fg)
    cursor += CAPSULE_GLYPHS.glyphs[key].advance * scale
  }
  return pixels
}
