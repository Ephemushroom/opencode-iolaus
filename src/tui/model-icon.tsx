import { NativeImage, RGBA, type CliRenderer, type ResourceContext } from "@opentui/core"
import { Show, createMemo, createSignal, onCleanup } from "solid-js"
import { MODEL_ICONS, resolveModelFamily, supportsPixelModelIcons, type ModelIconSpec } from "./model-icons"
import { calibrateColor, type DagTheme, type ThemeMode } from "./view"

export type RGB = readonly [number, number, number]
export type PixelState = { supported: boolean; width: number; height: number }
export interface NativeImageLease {
  readonly image: NativeImage
  release(): void
}

export function modelIconCanvas(renderer: Pick<CliRenderer, "resolution" | "terminalWidth" | "terminalHeight">) {
  const { resolution, terminalWidth, terminalHeight } = renderer
  if (!resolution || resolution.width <= 0 || resolution.height <= 0 || terminalWidth <= 0 || terminalHeight <= 0) {
    return { width: 48, height: 48 }
  }
  return {
    width: Math.max(1, Math.round(2 * resolution.width / terminalWidth)),
    height: Math.max(1, Math.round(resolution.height / terminalHeight)),
  }
}

export function modelIconGeometry(width: number, height: number) {
  const size = Math.max(1, Math.min(width, height, Math.round(height * 0.75), Math.round(width * 0.90)))
  return { size, left: Math.floor((width - size) / 2), top: Math.floor((height - size) / 2) }
}

export function modelIconBackdrop(bg: RGBA | undefined, mode: ThemeMode): [number, number, number] {
  const fallback = mode === "light" ? 255 : 18
  if (!bg) return [fallback, fallback, fallback]
  const [red, green, blue, alpha] = bg.toInts()
  const opacity = alpha / 255
  const flatten = (channel: number) => Math.round(channel * opacity + fallback * (1 - opacity))
  return [flatten(red), flatten(green), flatten(blue)]
}

export function createImageCache(errorMessage: string) {
  const images = new WeakMap<ResourceContext, Map<string, { image: NativeImage; users: number }>>()
  return function acquire(renderer: CliRenderer, key: string, create: (owner: ResourceContext) => NativeImage): NativeImageLease {
    const owner = renderer.nativeScene?.resourceContext
    if (!owner) throw new Error(errorMessage)
    let cache = images.get(owner)
    if (!cache) images.set(owner, cache = new Map())
    let entry = cache.get(key)
    if (!entry) {
      entry = { image: create(owner), users: 0 }
      cache.set(key, entry)
    }
    entry.users++
    const held = entry
    let released = false
    return {
      image: held.image,
      release() {
        if (released) return
        released = true
        if (--held.users) return
        cache.delete(key)
        if (!renderer.idle) {
          held.image.dispose()
          return
        }
        void renderer.idle().then(() => held.image.dispose(), () => held.image.dispose())
      },
    }
  }
}

const acquireCachedModelImage = createImageCache("Model images require a native scene")

export function acquireModelImage(renderer: CliRenderer, spec: ModelIconSpec, mode: ThemeMode, options?: { bg?: RGBA; width?: number; height?: number }) {
  const target = modelIconCanvas(renderer)
  const width = options?.width ?? target.width
  const height = options?.height ?? target.height
  const backdrop = modelIconBackdrop(options?.bg, mode)
  const key = [spec.id, mode, ...backdrop, width, height].join(":")
  return acquireCachedModelImage(renderer, key, (owner) => {
    const { size, left, top } = modelIconGeometry(width, height)
    const decoded = NativeImage.decode(spec.png(mode), { owner })
    let resized: NativeImage | undefined
    let canvas: NativeImage | undefined
    try {
      const icon = size === decoded.width && size === decoded.height ? decoded :
        (resized = decoded.resize({ width: size, height: size, kernel: "mitchell" }))
      const pixels = new Uint8Array(width * height * 4)
      const pixel = [...backdrop, 255]
      for (let offset = 0; offset < pixels.length; offset += 4) pixels.set(pixel, offset)
      canvas = NativeImage.fromRgba(pixels, width, height, width * 4, { owner })
      return canvas.composite(icon, { left, top, blend: "source-over" })
    } finally {
      canvas?.dispose()
      resized?.dispose()
      decoded.dispose()
    }
  })
}

export function hasPixelResolution({ resolution, terminalWidth, terminalHeight }: Pick<CliRenderer, "resolution" | "terminalWidth" | "terminalHeight">) {
  return !!resolution && Number.isFinite(resolution.width) && resolution.width > 0 && Number.isFinite(resolution.height) && resolution.height > 0
    && Number.isFinite(terminalWidth) && terminalWidth > 0 && Number.isFinite(terminalHeight) && terminalHeight > 0
}

export function createPixelSupport(
  canvas: (renderer: Pick<CliRenderer, "resolution" | "terminalWidth" | "terminalHeight">) => { width: number; height: number },
  fallback: { width: number; height: number },
) {
  const support = new WeakMap<CliRenderer, { read: () => PixelState; users: number; update: () => void }>()
  return function pixelSupport(renderer: CliRenderer) {
    if (!renderer.nativeScene) return () => ({ supported: false, ...fallback })
    let entry = support.get(renderer)
    if (!entry) {
      const check = () => {
        const { resolution, terminalWidth, terminalHeight } = renderer
        const geometry = { resolution, terminalWidth, terminalHeight }
        const resolved = hasPixelResolution(geometry)
        return { supported: supportsPixelModelIcons(renderer.capabilities, resolved), ...(resolved ? canvas(geometry) : fallback) }
      }
      const [read, write] = createSignal(check(), { equals: (previous, next) =>
        previous.supported === next.supported && previous.width === next.width && previous.height === next.height })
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
}

export const pixelSupport = createPixelSupport(modelIconCanvas, { width: 48, height: 48 })

export function ModelIcon(props: { readonly model: string; readonly renderer: CliRenderer; readonly theme: DagTheme; readonly mode: ThemeMode }) {
  const family = createMemo(() => resolveModelFamily(props.model))
  const pixel = pixelSupport(props.renderer)
  return <Show when={family()}>{(family) => {
    const spec = () => MODEL_ICONS[family()]
    const image = createMemo(() => {
      const state = pixel()
      if (!state.supported) return undefined
      try {
        const lease = acquireModelImage(props.renderer, spec(), props.mode, { bg: props.theme.background?.base, width: state.width, height: state.height })
        onCleanup(lease.release)
        return lease.image
      } catch {
        return undefined
      }
    })
    const [failed, setFailed] = createSignal<NativeImage>()
    return <Show when={image() && failed() !== image() && image()} fallback={
      <text width={1} height={1} wrapMode="none" flexShrink={0} fg={calibrateColor(RGBA.fromHex(spec().color[props.mode]), props.theme, props.mode)}>{spec().glyph}</text>
    }>{(source) => <image source={source()} width={2} height={1} fit="fill" flexShrink={0} onError={() => setFailed(source())} />}</Show>
  }}</Show>
}
