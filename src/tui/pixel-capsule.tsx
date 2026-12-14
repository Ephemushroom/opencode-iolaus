import { NativeImage, type CliRenderer, type ResourceContext, type RGBA } from "@opentui/core"
import { Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { Capsule } from "./capsule"
import { capsuleCanvas, rasterizeCapsule, type CapsuleAlign } from "./capsule-raster"
import { modelIconBackdrop } from "./model-icon"
import { supportsPixelModelIcons } from "./model-icons"
import { supportsRoundedCapsules, type ThemeMode } from "./view"

type PixelState = { supported: boolean; rounded: boolean; cellWidth: number; cellHeight: number }
const support = new WeakMap<CliRenderer, { read: () => PixelState; users: number; update: () => void }>()

export function pixelCapsuleSupport(renderer: CliRenderer) {
  if (!renderer.nativeScene) return () => ({ supported: false, rounded: supportsRoundedCapsules(undefined), cellWidth: 24, cellHeight: 48 })
  let entry = support.get(renderer)
  if (!entry) {
    const check = () => {
      const { resolution, terminalWidth, terminalHeight } = renderer
      const resolved = Boolean(resolution && resolution.width > 0 && resolution.height > 0 && terminalWidth > 0 && terminalHeight > 0)
      return {
        supported: supportsPixelModelIcons(renderer.capabilities, resolved),
        rounded: supportsRoundedCapsules(renderer.capabilities),
        cellWidth: resolved ? resolution!.width / terminalWidth : 24,
        cellHeight: resolved ? resolution!.height / terminalHeight : 48,
      }
    }
    const [read, write] = createSignal(check(), { equals: (previous, next) => previous.supported === next.supported && previous.rounded === next.rounded && previous.cellWidth === next.cellWidth && previous.cellHeight === next.cellHeight })
    entry = { read, users: 0, update: () => write(check()) }
    support.set(renderer, entry)
    renderer.on?.("capabilities", entry.update)
    renderer.on?.("resize", entry.update)
    renderer.on?.("frame", entry.update)
  }
  entry.users++
  const held = entry
  onCleanup(() => {
    if (--held.users) return
    renderer.off?.("capabilities", held.update)
    renderer.off?.("resize", held.update)
    renderer.off?.("frame", held.update)
    support.delete(renderer)
  })
  return entry.read
}

type RGB = readonly [number, number, number]
const images = new WeakMap<ResourceContext, Map<string, { image: NativeImage; users: number }>>()

export function acquireCapsuleImage(renderer: CliRenderer, text: string, icon: string | undefined, cols: number, width: number, height: number, surface: RGB, bg: RGB, fg: RGB, iconFg: RGB = fg, align: CapsuleAlign = "center") {
  const owner = renderer.nativeScene?.resourceContext
  if (!owner) throw new Error("Capsule images require a native scene")
  let cache = images.get(owner)
  if (!cache) images.set(owner, cache = new Map())
  const key = [text, icon ?? "", cols, width, height, align, ...surface, ...bg, ...fg, ...iconFg].join(":")
  let entry = cache.get(key)
  if (!entry) {
    entry = { image: NativeImage.fromRgba(rasterizeCapsule(text, icon, width, height, surface, bg, fg, iconFg, align), width, height, width * 4, { owner }), users: 0 }
    cache.set(key, entry)
  }
  entry.users++
  const held = entry
  let released = false
  return { image: held.image, release() {
    if (released) return
    released = true
    if (--held.users) return
    cache.delete(key)
    if (!renderer.idle) { held.image.dispose(); return }
    void renderer.idle().then(() => held.image.dispose(), () => held.image.dispose())
  } }
}

export function PixelCapsule(props: {
  readonly renderer: CliRenderer; readonly mode: ThemeMode; readonly text: string; readonly icon?: string
  readonly width: number; readonly fallbackWidth?: number; readonly rounded: boolean; readonly surface?: RGBA; readonly bg: RGBA; readonly fg: RGBA; readonly iconFg?: RGBA
  readonly onFallbackChange?: (fallback: boolean) => void
  readonly fallbackText?: string
  readonly maxWidth?: number
  readonly align?: CapsuleAlign
}) {
  const pixel = pixelCapsuleSupport(props.renderer)
  const [failed, setFailed] = createSignal<NativeImage>()
  const image = createMemo(() => {
    const state = pixel()
    if (!state.supported || (!props.icon && props.fallbackText)) return undefined
    const { width, height } = capsuleCanvas(props.width, state.cellWidth, state.cellHeight)
    try {
      const lease = acquireCapsuleImage(props.renderer, props.text, props.icon, props.width, width, height,
        modelIconBackdrop(props.surface, props.mode), modelIconBackdrop(props.bg, props.mode), modelIconBackdrop(props.fg, props.mode), modelIconBackdrop(props.iconFg ?? props.fg, props.mode), props.align)
      onCleanup(lease.release)
      return lease.image
    } catch {
      return undefined
    }
  })
  const source = createMemo(() => image() && failed() !== image() && image())
  createEffect(() => props.onFallbackChange?.(!source()))
  const fallbackWidth = () => props.fallbackWidth ?? props.width
  return <Show when={source()} fallback={<Show when={fallbackWidth() <= (props.maxWidth ?? Infinity)}>
    <Capsule rounded={props.rounded} surface={props.surface} bg={props.bg} fg={props.fg} iconFg={props.iconFg}
      text={props.fallbackText ?? props.text} icon={props.fallbackText ? undefined : props.icon} width={fallbackWidth()} />
  </Show>}>
    {(source) => <image source={source()} width={props.width} height={1} flexShrink={0} fit="fill" onError={() => setFailed(source())} />}
  </Show>
}
