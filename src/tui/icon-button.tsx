import { NativeImage, type CliRenderer, type ResourceContext, type RGBA } from "@opentui/core"
import { Show, createMemo, createSignal, onCleanup } from "solid-js"
import { modelIconBackdrop } from "./model-icon"
import { supportsPixelModelIcons } from "./model-icons"
import type { DagTheme, ThemeMode } from "./view"

export type IconButtonKind = "open" | "collapse" | "close"
const FALLBACK_GLYPH = { open: " → ", collapse: " » ", close: " ✕ " } satisfies Record<IconButtonKind, string>
type RGB = readonly [number, number, number]

export function iconButtonCanvas(renderer: Pick<CliRenderer, "resolution" | "terminalWidth" | "terminalHeight">) {
  const { resolution, terminalWidth, terminalHeight } = renderer
  if (!resolution || resolution.width <= 0 || resolution.height <= 0 || terminalWidth <= 0 || terminalHeight <= 0) {
    return { width: 72, height: 48 }
  }
  return {
    width: Math.max(1, Math.round(3 * resolution.width / terminalWidth)),
    height: Math.max(1, Math.round(resolution.height / terminalHeight)),
  }
}

const clamp01 = (value: number) => Math.max(0, Math.min(1, value))

function sdRoundedBox(px: number, py: number, cx: number, cy: number, halfWidth: number, halfHeight: number, radius: number) {
  const dx = Math.abs(px - cx) - halfWidth + radius
  const dy = Math.abs(py - cy) - halfHeight + radius
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - radius
}

function segmentDistance(px: number, py: number, startX: number, startY: number, endX: number, endY: number) {
  const dx = endX - startX, dy = endY - startY
  const along = clamp01(((px - startX) * dx + (py - startY) * dy) / (dx * dx + dy * dy))
  return Math.hypot(px - startX - along * dx, py - startY - along * dy)
}

function iconDistance(kind: IconButtonKind, nx: number, ny: number) {
  const segment = (startX: number, startY: number, endX: number, endY: number) => segmentDistance(nx, ny, startX, startY, endX, endY)
  if (kind === "close") return Math.min(segment(-0.54, -0.54, 0.54, 0.54), segment(-0.54, 0.54, 0.54, -0.54))
  if (kind === "open") {
    const b = 0.66, gap = 0.04, a = 0.72, head = 0.48
    return Math.min(
      segment(-b, -b, -gap, -b), segment(-b, -b, -b, b),
      segment(-b, b, b, b), segment(b, gap, b, b),
      segment(-gap, gap, a, -a), segment(a - head, -a, a, -a),
      segment(a, -a, a, -a + head),
    )
  }
  return Math.min(
    Math.abs(sdRoundedBox(nx, ny, 0, 0, 0.78, 0.66, 0.20)),
    segment(0.24, -0.66, 0.24, 0.66),
    segment(-0.38, -0.28, -0.06, 0), segment(-0.06, 0, -0.38, 0.28),
  )
}

export function rasterizeIconButton(kind: IconButtonKind, width: number, height: number, surface: RGB, bg: RGB, fg: RGB) {
  const padX = Math.max(1, Math.round(width * 0.05))
  const padY = Math.max(1, Math.round(height * 0.05))
  const btnW = Math.max(2, width - padX * 2), btnH = Math.max(2, height - padY * 2)
  const radius = Math.max(1, Math.min(btnW, btnH) * 0.24)
  const cx = width / 2, cy = height / 2
  const iconHalf = Math.max(1, Math.min(btnW, btnH) * 0.38)
  const strokePx = Math.max(1.3, iconHalf * 0.18)
  const strokeNorm = (strokePx * 0.5) / iconHalf
  const pixels = new Uint8Array(width * height * 4)
  for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) {
    const px = column + 0.5, py = row + 0.5
    const pillAlpha = clamp01(0.5 - sdRoundedBox(px, py, cx, cy, btnW / 2, btnH / 2, radius))
    const iconDist = pillAlpha > 0 ? iconDistance(kind, (px - cx) / iconHalf, (py - cy) / iconHalf) - strokeNorm : Infinity
    const iconAlpha = clamp01(0.5 - iconDist * iconHalf) * pillAlpha
    const offset = (row * width + column) * 4
    for (let channel = 0; channel < 3; channel++) {
      const base = surface[channel] + (bg[channel] - surface[channel]) * pillAlpha
      pixels[offset + channel] = Math.round(base + (fg[channel] - base) * iconAlpha)
    }
    pixels[offset + 3] = 255
  }
  return pixels
}

const images = new WeakMap<ResourceContext, Map<string, { image: NativeImage; users: number }>>()

export function acquireIconButtonImage(renderer: CliRenderer, kind: IconButtonKind, width: number, height: number, surface: RGB, bg: RGB, fg: RGB) {
  const owner = renderer.nativeScene?.resourceContext
  if (!owner) throw new Error("Icon button images require a native scene")
  let cache = images.get(owner)
  if (!cache) images.set(owner, cache = new Map())
  const key = [kind, width, height, ...surface, ...bg, ...fg].join(":")
  let entry = cache.get(key)
  if (!entry) {
    entry = { image: NativeImage.fromRgba(rasterizeIconButton(kind, width, height, surface, bg, fg), width, height, width * 4, { owner }), users: 0 }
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
    void renderer.idle().then(() => held.image.dispose(), () => held.image.dispose())
  } }
}

type PixelState = { supported: boolean; width: number; height: number }
const support = new WeakMap<CliRenderer, { read: () => PixelState; users: number; update: () => void }>()

export function iconButtonPixelSupport(renderer: CliRenderer) {
  if (!renderer.nativeScene) return () => ({ supported: false, width: 72, height: 48 })
  let entry = support.get(renderer)
  if (!entry) {
    const check = () => ({
      supported: supportsPixelModelIcons(renderer.capabilities, Boolean(
        renderer.terminalWidth > 0 && renderer.terminalHeight > 0 && renderer.resolution && renderer.resolution.width > 0 && renderer.resolution.height > 0,
      )),
      ...iconButtonCanvas(renderer),
    })
    const [read, write] = createSignal(check(), { equals: (previous, next) =>
      previous.supported === next.supported && previous.width === next.width && previous.height === next.height })
    entry = { read, users: 0, update: () => write(check()) }
    support.set(renderer, entry)
    renderer.on("capabilities", entry.update)
    renderer.on("resize", entry.update)
    renderer.on("frame", entry.update)
  }
  entry.users++
  const held = entry
  onCleanup(() => {
    if (--held.users) return
    renderer.off("capabilities", held.update)
    renderer.off("resize", held.update)
    renderer.off("frame", held.update)
    support.delete(renderer)
  })
  return entry.read
}

export function IconButton(props: {
  readonly kind: IconButtonKind
  readonly renderer: CliRenderer
  readonly theme: DagTheme
  readonly mode: ThemeMode
  readonly idle: { bg: RGBA; fg: RGBA }
  readonly hover: { bg: RGBA; fg: RGBA }
  readonly onPress: () => void
  readonly marginLeft?: number
}) {
  const [hovered, setHovered] = createSignal(false)
  const [failed, setFailed] = createSignal<NativeImage>()
  onCleanup(() => setHovered(false))
  const pixel = iconButtonPixelSupport(props.renderer)
  const images = createMemo(() => {
    const state = pixel()
    if (!state.supported) return undefined
    const surface = modelIconBackdrop(props.theme.background?.base, props.mode)
    const acquire = (colors: { bg: RGBA; fg: RGBA }) => acquireIconButtonImage(props.renderer, props.kind, state.width, state.height,
      surface, modelIconBackdrop(colors.bg, props.mode), modelIconBackdrop(colors.fg, props.mode))
    try {
      const idle = acquire(props.idle)
      onCleanup(idle.release)
      const hover = acquire(props.hover)
      onCleanup(hover.release)
      return { idle: idle.image, hover: hover.image }
    } catch {
      return undefined
    }
  })
  const activeImage = () => hovered() ? images()?.hover : images()?.idle
  const activeColors = () => hovered() ? props.hover : props.idle
  return <box width={3} height={1} flexShrink={0} marginLeft={props.marginLeft}
    onMouseOver={() => setHovered(true)} onMouseOut={() => setHovered(false)}
    onMouseUp={(event) => { if (event.button === 0) props.onPress() }}>
    <Show when={activeImage() && failed() !== activeImage() && activeImage()} fallback={
      <text width={3} height={1} flexShrink={0} attributes={1} bg={activeColors().bg} fg={activeColors().fg}>{FALLBACK_GLYPH[props.kind]}</text>
    }>{(source) => <image source={source()} width={3} height={1} fit="fill" flexShrink={0} onError={() => setFailed(activeImage())} />}</Show>
  </box>
}
