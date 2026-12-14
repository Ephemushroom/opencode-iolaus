import type { Context } from "@opencode/plugin/tui/context"
import { NativeImage } from "@opentui/core"
import { Show, createMemo, createSignal, onCleanup } from "solid-js"
import { createImageCache, modelIconBackdrop, pixelSupport, type RGB } from "./model-icon"
import type { DagTheme } from "./view"

const acquire = createImageCache("Clock images require a native scene")

function clockPixels(width: number, height: number, bg: RGB, fg: number[]) {
  const pixels = new Uint8Array(width * height * 4)
  const scale = Math.min(height / 44, width / 26)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const dx = (x + 0.5 - width / 2) / scale
    const dy = (y + 0.5 - height / 2) / scale
    const rim = Math.abs(Math.hypot(dx, dy) - 10)
    const minute = Math.hypot(dx, dy - Math.max(-6, Math.min(0, dy)))
    const t = Math.max(0, Math.min(1, (4 * dx + 2 * dy) / 20))
    const hour = Math.hypot(dx - 4 * t, dy - 2 * t)
    const distance = Math.min(rim, minute, hour) * scale - Math.max(0.65, scale)
    const alpha = Math.max(0, Math.min(1, 0.5 - distance)) * fg[3] / 255
    const offset = (y * width + x) * 4
    for (let c = 0; c < 3; c++) pixels[offset + c] = Math.round(bg[c] + (fg[c] - bg[c]) * alpha)
    pixels[offset + 3] = 255
  }
  return pixels
}

export function RunClock(props: { context: Context; theme: DagTheme; time: string; prefix?: string }) {
  const renderer = props.context.renderer
  const pixel = pixelSupport(renderer)
  const [failed, setFailed] = createSignal<NativeImage>()
  const image = createMemo(() => {
    const { supported, width, height } = pixel()
    if (!supported) return undefined
    const bg = modelIconBackdrop(props.theme.background?.base, props.context.themeMode)
    const fg = props.theme.text.muted.toInts()
    try {
      const lease = acquire(renderer, [width, height, ...bg, ...fg].join(":"), owner =>
        NativeImage.fromRgba(clockPixels(width, height, bg, fg), width, height, width * 4, { owner }))
      onCleanup(lease.release)
      return lease.image
    } catch {
      return undefined
    }
  })
  return <box flexDirection="row" marginRight={1} height={1} flexShrink={1} minWidth={0}>
    <Show when={props.prefix}><text fg={props.theme.text.muted} wrapMode="none">{props.prefix}</text></Show>
    <Show when={image() && failed() !== image() && image()} fallback={<text width={2} flexShrink={0} fg={props.theme.text.muted}>{"◷ "}</text>}>
      {source => <image source={source()} width={2} height={1} flexShrink={0} fit="fill" onError={() => setFailed(source())} />}
    </Show>
    <text flexShrink={1} minWidth={0} wrapMode="none" truncate fg={props.theme.text.muted}>{props.time}</text>
  </box>
}
