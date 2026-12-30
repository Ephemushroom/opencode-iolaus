import { inflateSync } from "node:zlib"
import { NativeImage, RGBA, type CliRenderer } from "@opentui/core"
import { createMemo, createSignal, onCleanup, Show, type JSX } from "solid-js"
import { capsuleCanvas, rasterizeCapsule } from "./capsule-raster"
import { shortcutKeys } from "./keycap-layout"
import { keycapStrip, rasterizeKeys } from "./keycap-raster"
import { createImageCache, modelIconBackdrop, type RGB } from "./model-icon"
import { NAVIGATION_GLYPHS } from "./navigation-glyphs.generated"
import { pixelCapsuleSupport } from "./pixel-capsule"
import { calibrateColor, type DagTheme, type ThemeMode } from "./view"
import { rasterizeWorktreeIcon } from "./worktree-icon"

const acquire = createImageCache("Navigation rows require a native scene")
const LABEL_ICONS = { "All flows": "layers", Projects: "project", Team: "team", Worktrees: "branch" } as const
type Label = keyof typeof NAVIGATION_GLYPHS.Regular
type Props = {
  renderer: CliRenderer; mode: ThemeMode; label: Label; count: number | string; hovered: boolean; panel?: RGBA
  theme: DagTheme; accent: RGBA; shortcut?: string; cols: number; children: (plain: boolean) => JSX.Element
}

function palette(props: Props) {
  const { theme, mode, hovered, accent } = props
  const light = mode === "light"
  const rgb = (color?: RGBA) => modelIconBackdrop(color, mode)
  const fill = (hex: string) => calibrateColor(RGBA.fromHex(hex), theme, mode, 1.08)
  const ink = (hex: string, base: RGBA) => rgb(calibrateColor(RGBA.fromHex(hex), { ...theme, background: { base } }, mode))
  const key = fill(hovered ? light ? "#d6dadd" : "#444b50" : light ? "#e4e6e7" : "#363a3e")
  const count = fill(hovered ? light ? "#d3d7da" : "#474c50" : light ? "#dedfe0" : "#373a40")
  return {
    surface: rgb(theme.background?.base), panel: rgb(props.panel), icon: rgb(accent), title: rgb(hovered ? accent : theme.text.base),
    arrow: rgb(hovered ? accent : theme.text.muted), key: rgb(key), keyInk: ink(light ? "#40464a" : "#d6dbdd", key),
    count: rgb(count), countInk: ink(light ? "#55595d" : "#bec3c5", count),
  }
}

function raster(props: Pick<Props, "label" | "hovered" | "shortcut" | "count">, width: number, height: number, colors: ReturnType<typeof palette>) {
  const { label, hovered } = props
  const scale = height / 44, px = (n: number) => Math.round(n * scale)
  const keys = shortcutKeys(props.shortcut ?? "", Infinity, text => text.length)
  const strip = keycapStrip(keys, 1, height)
  const text = String(props.count), countWidth = px(26 + 14 * text.length)
  const countX = px(215), keyX = width - px(42) - (strip?.width ?? 0)
  if ((keys.length && !strip) || countX + countWidth + px(10) > keyX) throw new Error("Use text navigation")
  const pixels = new Uint8Array(width * height * 4)
  const base = [...colors.surface, 255]
  for (let i = 0; i < pixels.length; i += 4) pixels.set(base, i)
  const paste = (src: Uint8Array, w: number, x: number, y: number) => {
    for (let start = 0; start < src.length; start += w * 4, y++) {
      pixels.set(src.subarray(start, start + w * 4), (y * width + x) * 4)
    }
  }
  const blend = (x: number, y: number, color: RGB, alpha: number) => {
    const i = (y * width + x) * 4
    for (let c = 0; c < 3; c++) pixels[i + c] = Math.round(pixels[i + c] + (color[c] - pixels[i + c]) * Math.min(1, Math.max(0, alpha)))
  }
  paste(rasterizeWorktreeIcon(LABEL_ICONS[label], px(34), height, colors.surface, colors.icon), px(34), px(6), 0)
  paste(rasterizeCapsule(text, undefined, countWidth, px(40), colors.surface, colors.count, colors.countInk), countWidth, countX, px(2))
  if (strip) paste(rasterizeKeys(strip, colors.surface, colors.key, colors.keyInk), strip.width, keyX, 0)
  const glyph = NAVIGATION_GLYPHS[hovered ? "Medium" : "Regular"][label]
  const alpha = inflateSync(Buffer.from(glyph.alpha, "base64"))
  const w = px(glyph.width), h = px(glyph.height)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = Math.floor((x + 0.5) * glyph.width / w), v = Math.floor((y + 0.5) * glyph.height / h)
    blend(px(49) + x, px(glyph.top) + y, colors.title, alpha[v * glyph.width + u] / 255)
  }
  const radius = px(9), inset = px(2)
  for (let y = 0; y < height; y++) {
    const dy = Math.abs(y + 0.5 - height / 2)
    for (let x = width - px(26); x < width; x++) {
      const dx = width - x - 0.5 - (hovered ? 9 : 13) * scale
      const t = Math.max(0, Math.min(7 * scale, (dx + dy) / 2))
      blend(x, y, colors.arrow, 0.5 + 1.175 * scale - Math.hypot(dx - t, dy - t))
    }
    if (!hovered) continue
    const ry = Math.max(0, dy - height / 2 + radius + inset)
    for (let x = 0; x < width; x++) {
      const rx = Math.max(0, radius - Math.min(x, width - x - 1) - 0.5)
      if (rx || ry) blend(x, y, colors.panel, 0.5 + Math.hypot(rx, ry) - radius)
    }
  }
  return pixels
}

export function NavigationRow(props: Props) {
  const pixel = pixelCapsuleSupport(props.renderer)
  const [failed, setFailed] = createSignal<ReturnType<typeof pixel>>()
  const spec = createMemo(() => {
    const state = pixel()
    if (!state.supported || failed() === state || !props.cols || state.cellHeight < 10) return
    const { width, height } = capsuleCanvas(props.cols, state.cellWidth, state.cellHeight)
    const colors = palette(props)
    const { label, hovered, shortcut, count } = props
    const key = JSON.stringify([label, hovered, shortcut, count, width, height, colors])
    return { key, label, hovered, shortcut, count, width, height, colors }
  }, undefined, { equals: (a, b) => a?.key === b?.key })
  const image = createMemo(() => {
    const row = spec()
    if (!row) return
    const { key, width, height, colors } = row
    try {
      const lease = acquire(props.renderer, key, owner => NativeImage.fromRgba(raster(row, width, height, colors), width, height, width * 4, { owner }))
      onCleanup(lease.release)
      return lease.image
    } catch { return undefined }
  })
  return <Show when={image()} fallback={props.children(pixel().supported)}>
    {source => <image source={source()} width="100%" height={1} fit="fill" flexShrink={0} onError={() => setFailed(pixel())} />}
  </Show>
}
