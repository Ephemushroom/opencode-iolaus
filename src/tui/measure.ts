import { measureEditText, type CliRenderer } from "@opentui/core"

let nativeMeasurement: boolean | undefined

export function measureCellWidth(text: string, renderer?: Pick<CliRenderer, "widthMethod">): number {
  if (nativeMeasurement === undefined) {
    const probe: unknown = typeof measureEditText === "function" ? measureEditText("a", { widthMethod: "wcwidth" }) : undefined
    nativeMeasurement = typeof probe === "number" && Number.isFinite(probe)
  }
  if (nativeMeasurement) {
    const width: unknown = measureEditText(text, { widthMethod: renderer?.widthMethod ?? "wcwidth" })
    if (typeof width === "number" && Number.isFinite(width)) return width
  }
  if (typeof globalThis.Bun?.stringWidth === "function") return globalThis.Bun.stringWidth(text)
  let width = 0
  for (const character of text) {
    const code = character.codePointAt(0)!
    if (code < 32 || (code >= 0x7f && code < 0xa0) || /[\p{Mark}\p{Cf}]/u.test(character)) continue
    width += code >= 0x1100 && (code <= 0x115f || code === 0x2329 || code === 0x232a
      || (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f)
      || (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff)
      || (code >= 0xfe10 && code <= 0xfe19) || (code >= 0xfe30 && code <= 0xfe6f)
      || (code >= 0xff00 && code <= 0xff60) || (code >= 0xffe0 && code <= 0xffe6)
      || (code >= 0x20000 && code <= 0x3fffd) || /\p{Emoji_Presentation}/u.test(character)) ? 2 : 1
  }
  return width
}

const segmenter = typeof Intl?.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : undefined

export function truncateCellWidth(text: string, maxCells: number, renderer?: Pick<CliRenderer, "widthMethod">): string {
  if (maxCells <= 0) return ""
  if (measureCellWidth(text, renderer) <= maxCells) return text
  const ellipsis = "…"
  const ellipsisWidth = measureCellWidth(ellipsis, renderer)
  if (maxCells < ellipsisWidth) return ""
  if (maxCells === ellipsisWidth) return ellipsis
  const limit = maxCells - ellipsisWidth
  let result = ""
  let used = 0
  const parts = segmenter ? Array.from(segmenter.segment(text), (item) => item.segment) : Array.from(text)
  for (const grapheme of parts) {
    const cells = measureCellWidth(grapheme, renderer)
    if (used + cells > limit) break
    result += grapheme
    used += cells
  }
  return `${result}${ellipsis}`
}
