import type { Context } from "@opencode/plugin/tui/context"
import { NativeImage, RGBA, type BoxRenderable } from "@opentui/core"
import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { keycapStrip, rasterizeKeys, type Strip } from "./keycap-raster"
import { createImageCache, modelIconBackdrop } from "./model-icon"
import { pixelCapsuleSupport } from "./pixel-capsule"
import { approvalHint, fitHints, promptHint, replyHint, shortcutKeys, type Hint } from "./keycap-layout"
import { measureCellWidth } from "./measure"
import { calibrateColor, nodeActionHint, type DagTheme, type DagViewNode } from "./view"

interface Props {
  context: Context
  theme: DagTheme
}

const acquireImage = createImageCache("Keycaps require a native scene")

function keyLayout(props: Props & { hovered?: boolean, plain?: boolean }) {
  const renderer = props.context.renderer
  const pixel = pixelCapsuleSupport(renderer)
  const [failed, setFailed] = createSignal<ReturnType<typeof pixel>>()
  const measure = (text: string) => measureCellWidth(text, renderer)
  const colors = createMemo(() => {
    const mode = props.context.themeMode, light = mode === "light"
    const fill = props.hovered ? light ? "#d6dadd" : "#444b50" : light ? "#e4e6e7" : "#363a3e"
    const bg = calibrateColor(RGBA.fromHex(fill), props.theme, mode, 1.08)
    const fg = calibrateColor(RGBA.fromHex(light ? "#40464a" : "#d6dbdd"), { ...props.theme, background: { base: bg } }, mode)
    return { bg, fg, surface: modelIconBackdrop(props.theme.background?.base, mode), muted: calibrateColor(props.theme.text.muted, props.theme, mode) }
  })
  const strip = (keys: string[]) => {
    const state = pixel()
    if (!props.plain && state.supported && failed() !== state) return keycapStrip(keys, state.cellWidth, state.cellHeight)
  }
  const acquire = (keys: string[], geometry: Strip) => {
    const { width, height } = geometry, { surface, bg, fg } = colors()
    const fill = modelIconBackdrop(bg, props.context.themeMode), ink = modelIconBackdrop(fg, props.context.themeMode)
    const id = [keys.join(" "), width, height, ...surface, ...fill, ...ink].join(":")
    const lease = acquireImage(renderer, id, owner =>
      NativeImage.fromRgba(rasterizeKeys(geometry, surface, fill, ink), width, height, width * 4, { owner }))
    onCleanup(lease.release)
    return lease.image
  }
  return { measure, colors, strip, acquire, fail: () => setFailed(pixel()), pressed: undefined as Hint | undefined }
}

type Layout = ReturnType<typeof keyLayout>

function Keys(props: { layout: Layout, keys: string[], sequence?: boolean }) {
  const { layout } = props
  const source = createMemo(() => {
    const strip = layout.strip(props.keys)
    if (!strip) return
    try {
      return { image: layout.acquire(props.keys, strip), cols: strip.cols }
    } catch { return false }
  })
  createEffect(() => { if (source() === false) layout.fail() })
  return <Show when={source()} fallback={<box flexDirection="row" height={1} flexShrink={0} gap={props.sequence ? 1 : 0}>
    <For each={props.keys}>{key => <text flexShrink={0} wrapMode="none" bg={layout.colors().bg} fg={layout.colors().fg}>{` ${key} `}</text>}</For>
  </box>}>
    {item => <image source={item().image} width={item().cols} height={1} flexShrink={0} fit="fill" onError={layout.fail} />}
  </Show>
}

export function ShortcutKeys(props: Props & { shortcut: string, maxWidth: number, hovered?: boolean, plain?: boolean }) {
  const layout = keyLayout(props)
  const keys = createMemo(() => {
    const all = shortcutKeys(props.shortcut, Infinity, layout.measure)
    const strip = layout.strip(all)
    if (!strip) return shortcutKeys(props.shortcut, props.maxWidth, layout.measure)
    return strip.cols <= props.maxWidth ? all : []
  })
  const compact = () => props.shortcut.trim().split(/\s+/).join(" ")
  return <Show when={keys().length} fallback={<Show when={layout.measure(compact()) <= props.maxWidth}>
    <text wrapMode="none" fg={layout.colors().muted}>{compact()}</text>
  </Show>}><Keys layout={layout} keys={keys()} sequence /></Show>
}

export function NodeKeyHints(props: Props & { node: DagViewNode, width: number }) {
  const hints = createMemo(() => {
    if (!nodeActionHint(props.node)) return []
    if (props.node.status !== "waiting_approval") return [props.node.question?.phase === "awaiting_answer" ? replyHint : promptHint]
    return [approvalHint]
  })
  return <Show when={hints().length}><KeyHints context={props.context} theme={props.theme} width={props.width} hints={hints()} /></Show>
}

function Action(props: { layout: Layout, hint: Hint }) {
  let box: BoxRenderable | undefined
  const inside = (x: number, y: number) => box && y === box.y && x >= box.x && x < box.x + box.width
  return <box ref={el => { box = el }} flexDirection="row" height={1} flexShrink={0} gap={1}
    onMouseDown={event => { props.layout.pressed = event.button === 0 && props.hint.onPress ? props.hint : undefined }}
    onMouseOut={event => {
      // Moving between a keycap and its label also emits mouse-out on the child.
      if (props.layout.pressed === props.hint && !inside(event.x, event.y)) props.layout.pressed = undefined
    }}
    onMouseUp={event => {
      const confirmed = props.layout.pressed === props.hint && event.button === 0 && inside(event.x, event.y)
      props.layout.pressed = undefined
      if (confirmed) props.hint.onPress?.()
    }}>
    <Keys layout={props.layout} keys={props.hint.keys} />
    <For each={props.hint.aliases}>{keys => <>
      <text fg={props.layout.colors().muted}>/</text><Keys layout={props.layout} keys={keys} />
    </>}</For>
    <Show when={props.hint.action}><text wrapMode="none" fg={props.layout.colors().muted}>{props.hint.action}</text></Show>
  </box>
}

export function KeyHints(props: Props & { hints: Hint[], width: number, exit?: string, note?: string }) {
  const layout = keyLayout(props)
  const fit = createMemo(() => {
    const size = (keys: string[]) => layout.strip(keys)?.cols
    const full = fitHints(props.hints, props.width, layout.measure, props.exit, props.note, size)
    if (!props.exit && !full.groups.length && props.hints.length === 1 && props.hints[0] === approvalHint) {
      return fitHints([{ ...approvalHint, action: "", pair: { ...approvalHint.pair!, action: "" } }], props.width, layout.measure, undefined, "", size)
    }
    return full
  })
  return <box flexDirection="row" height={1} flexShrink={0} width={props.exit ? "100%" : "auto"} justifyContent="space-between"
    onMouseUp={() => { layout.pressed = undefined }}>
    <box flexDirection="row" gap={2} flexShrink={0}>
      <Show when={fit().label}><text fg={layout.colors().muted} wrapMode="none">{fit().label}</text></Show>
      <For each={fit().groups}>{hint => <Action layout={layout} hint={hint} />}</For>
    </box>
    <Show when={fit().end}>{hint => <Action layout={layout} hint={hint()} />}</Show>
  </box>
}
