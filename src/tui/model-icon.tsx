import { NativeImage, RGBA, type CliRenderer, type ResourceContext } from "@opentui/core"
import { Show, createMemo, createSignal, onCleanup } from "solid-js"
import { MODEL_ICONS, resolveModelFamily, supportsPixelModelIcons, type ModelIconSpec } from "./model-icons"
import { calibrateColor, type DagTheme, type ThemeMode } from "./view"

const images = new WeakMap<ResourceContext, Map<Uint8Array, { image: NativeImage; users: number }>>()

export function acquireModelImage(renderer: CliRenderer, spec: ModelIconSpec, mode: ThemeMode) {
  const owner = renderer.nativeScene.resourceContext
  let cache = images.get(owner)
  if (!cache) images.set(owner, cache = new Map())
  const bytes = spec.png(mode)
  let entry = cache.get(bytes)
  if (!entry) {
    entry = { image: NativeImage.decode(bytes, { owner }), users: 0 }
    cache.set(bytes, entry)
  }
  entry.users++
  const held = entry
  let released = false
  return { image: held.image, release() {
    if (released) return
    released = true
    if (--held.users) return
    cache.delete(bytes)
    void renderer.idle().then(() => held.image.dispose(), () => held.image.dispose())
  } }
}

const support = new WeakMap<CliRenderer, { read: () => boolean; users: number; update: () => void }>()

function pixelSupport(renderer: CliRenderer) {
  let entry = support.get(renderer)
  if (!entry) {
    const check = () => supportsPixelModelIcons(renderer.capabilities, Boolean(
      renderer.terminalWidth > 0 && renderer.terminalHeight > 0 && renderer.resolution && renderer.resolution.width > 0 && renderer.resolution.height > 0,
    ))
    const [read, write] = createSignal(check())
    entry = { read, users: 0, update: () => write(check()) }
    support.set(renderer, entry)
    renderer.on?.("capabilities", entry.update)
    renderer.on?.("frame", entry.update)
  }
  entry.users++
  const held = entry
  onCleanup(() => {
    if (--held.users) return
    renderer.off?.("capabilities", held.update)
    renderer.off?.("frame", held.update)
    support.delete(renderer)
  })
  return entry.read
}

export function ModelIcon(props: { readonly model: string; readonly renderer: CliRenderer; readonly theme: DagTheme; readonly mode: ThemeMode }) {
  const family = createMemo(() => resolveModelFamily(props.model))
  const pixel = pixelSupport(props.renderer)
  return <Show when={family()}>{(family) => {
    const spec = () => MODEL_ICONS[family()]
    const image = createMemo(() => {
      if (!pixel()) return undefined
      try {
        const lease = acquireModelImage(props.renderer, spec(), props.mode)
        onCleanup(lease.release)
        return lease.image
      } catch {
        return undefined
      }
    })
    const [failed, setFailed] = createSignal<NativeImage>()
    return <Show when={image() && failed() !== image() && image()} fallback={
      <text width={1} height={1} wrapMode="none" flexShrink={0} fg={calibrateColor(RGBA.fromHex(spec().color[props.mode]), props.theme, props.mode)}>{spec().glyph}</text>
    }>{(source) => <image source={source()} width={2} height={1} fit="fit" flexShrink={0} onError={() => setFailed(source())} />}</Show>
  }}</Show>
}
