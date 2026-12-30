import type { Context } from "@opencode/plugin/tui/context"
import { NativeImage, RGBA } from "@opentui/core"
import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { Capsule } from "./capsule"
import { capsuleCanvas, pixelCapsuleCols, rasterizeCapsule } from "./capsule-raster"
import { measureCellWidth } from "./measure"
import { acquireModelImage, createImageCache, modelIconBackdrop } from "./model-icon"
import { MODEL_ICONS, resolveModelFamily } from "./model-icons"
import { pixelCapsuleSupport } from "./pixel-capsule"
import { calibrateColor, capsuleColors, runProgressDisplay, type DagTheme } from "./view"

const acquireTail = createImageCache("Recent images require a native scene")

export function RecentTail(props: {
  context: Context; theme: DagTheme; rounded: boolean; models: readonly string[]
  progress: ReturnType<typeof runProgressDisplay>; onWidth: (cols: number) => void
}) {
  const { renderer } = props.context
  const pixel = pixelCapsuleSupport(renderer)
  const [failed, setFailed] = createSignal<ReturnType<typeof pixel>>()
  const colors = createMemo(() => capsuleColors(props.theme, props.context.themeMode, props.progress.tone))
  const textCols = () => measureCellWidth(props.progress.text, renderer) + (props.progress.icon ? 4 : 2)
  const models = createMemo(() => props.models.flatMap(model => {
    const family = resolveModelFamily(model)
    return family ? [MODEL_ICONS[family]] : []
  }))
  const geometry = createMemo(() => {
    const state = pixel()
    if (!state.supported || failed() === state) return
    const { cellWidth, cellHeight } = state
    const { text, icon } = props.progress
    const pillCols = pixelCapsuleCols(text, icon, textCols(), cellWidth, cellHeight)
    const specs = models()
    const cols = pillCols + (specs.length ? specs.length * 2 + 1 : 0)
    const { width, height } = capsuleCanvas(cols, cellWidth, cellHeight)
    const pillWidth = capsuleCanvas(pillCols, cellWidth, cellHeight).width
    const edges = specs.map((_, i) => Math.round((i + 1) * 2 * cellWidth))
    const mode = props.context.themeMode, surface = props.theme.background?.base
    const base = modelIconBackdrop(surface, mode)
    const bg = modelIconBackdrop(colors().bg, mode), fg = modelIconBackdrop(colors().fg, mode)
    const key = JSON.stringify([mode, base, bg, fg, specs.map(s => s.id), text, icon, cols, width, height, pillWidth, edges])
    return { key, mode, surface, base, bg, fg, specs, text, icon, cols, width, height, pillCols, pillWidth, edges }
  }, undefined, { equals: (a, b) => a?.key === b?.key })

  const source = createMemo(() => {
    const g = geometry()
    if (!g) return
    const { width, height, pillWidth, base } = g
    try {
      const lease = acquireTail(renderer, g.key, owner => {
        // Paint the interstitial cell too: a one-column move must overwrite the previous icon's right half.
        const pixels = new Uint8Array(width * height * 4)
        const backdrop = [...base, 255]
        for (let offset = 0; offset < pixels.length; offset += 4) pixels.set(backdrop, offset)
        const paste = (left: number, data: Uint8Array, w: number, stride = w * 4) => {
          for (let y = 0; y < height; y++) pixels.set(data.subarray(y * stride, y * stride + w * 4), (y * width + left) * 4)
        }
        let left = 0
        for (const [i, spec] of g.specs.entries()) {
          const next = g.edges[i]
          const icon = acquireModelImage(renderer, spec, g.mode, { bg: g.surface, width: next - left, height })
          try {
            const raw = icon.image.raw()
            paste(left, raw.data, raw.width, raw.stride)
          } finally { icon.release() }
          left = next
        }
        paste(width - pillWidth, rasterizeCapsule(g.text, g.icon, pillWidth, height, base, g.bg, g.fg, g.fg, "right"), pillWidth)
        return NativeImage.fromRgba(pixels, width, height, width * 4, { owner })
      })
      onCleanup(lease.release)
      return { image: lease.image, cols: g.cols, pillCols: g.pillCols }
    } catch { return false }
  })
  createEffect(() => {
    const strip = source()
    if (strip === false) setFailed(pixel())
    props.onWidth(strip ? strip.pillCols : textCols())
  })
  return <Show when={source()} fallback={<>
    <Show when={models().length}><box flexDirection="row" height={1} marginRight={1} flexShrink={0}>
      <For each={models()}>{spec => <text width={2} height={1} wrapMode="none" flexShrink={0}
        fg={calibrateColor(RGBA.fromHex(spec.color[props.context.themeMode]), props.theme, props.context.themeMode)}>{spec.glyph}</text>}</For>
    </box></Show>
    <Capsule text={props.progress.text} icon={props.progress.icon} width={textCols()} rounded={props.rounded}
      surface={props.theme.background?.base} {...colors()} />
  </>}>
    {strip => <image source={strip().image} width={strip().cols} height={1} fit="fill" flexShrink={0} onError={() => setFailed(pixel())} />}
  </Show>
}
