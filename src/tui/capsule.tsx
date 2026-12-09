import { measureEditText, type CliRenderer, type ColorInput, type MouseEvent } from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { For, Show, createMemo, createSignal, onCleanup } from "solid-js"
import { supportsRoundedCapsules } from "./view"

export function roundedCapsuleSupport(renderer: CliRenderer) {
  const [rounded, setRounded] = createSignal(supportsRoundedCapsules(renderer.capabilities))
  const update = () => setRounded(supportsRoundedCapsules(renderer.capabilities))
  renderer.on("capabilities", update)
  onCleanup(() => renderer.off("capabilities", update))
  return rounded
}

interface CapsuleLabel {
  readonly text: string
  readonly icon?: string
  readonly iconFg?: ColorInput
  readonly bg: ColorInput
  readonly fg: ColorInput
  readonly surface?: ColorInput
}

export function Capsule(props: CapsuleLabel & {
  readonly rounded: boolean
  readonly width?: number
  readonly bold?: boolean
  readonly onMouseUp?: (event: MouseEvent) => void
  readonly onMouseOver?: (event: MouseEvent) => void
  readonly onMouseOut?: (event: MouseEvent) => void
}) {
  const renderer = useRenderer()
  const width = createMemo(() => props.width ?? measureEditText(props.icon ? `${props.icon} ${props.text}` : props.text, { widthMethod: renderer.widthMethod }) + 2)
  const [measuredWidth, setMeasuredWidth] = createSignal<number>()
  const available = () => Math.min(width(), measuredWidth() ?? width())
  const icon = createMemo(() => {
    if (!props.icon) return ""
    const cells = measureEditText(props.icon, { widthMethod: renderer.widthMethod })
    return available() < cells + 3 ? "" : available() === cells + 3 ? props.icon : `${props.icon} `
  })
  const text = createMemo(() => {
    const budget = available() - 2 - measureEditText(icon(), { widthMethod: renderer.widthMethod })
    if (budget > 3) return props.text
    let prefix = ""
    for (const character of props.text) {
      if (measureEditText(prefix + character, { widthMethod: renderer.widthMethod }) > budget) break
      prefix += character
    }
    return prefix
  })
  return <box width={width()} height={1} flexDirection="row" flexShrink={props.width === undefined ? 1 : 0} minWidth={3}
    onMouseUp={props.onMouseUp} onMouseOver={props.onMouseOver} onMouseOut={props.onMouseOut}
    onSizeChange={function () { setMeasuredWidth(this.width) }}>
    <text width={1} flexShrink={0} bg={props.rounded ? props.surface : props.bg} fg={props.bg}>{props.rounded ? "\uE0B6" : " "}</text>
    <Show when={icon()}>{(label) => <text flexShrink={0} attributes={props.bold ? 1 : 0} bg={props.bg} fg={props.iconFg ?? props.fg}>{label()}</text>}</Show>
    <text flexGrow={1} flexShrink={1} flexBasis={0} minWidth={1} wrapMode="none" truncate attributes={props.bold ? 1 : 0} bg={props.bg} fg={props.fg}>{text()}</text>
    <text width={1} flexShrink={0} bg={props.rounded ? props.surface : props.bg} fg={props.bg}>{props.rounded ? "\uE0B4" : " "}</text>
  </box>
}

export function CapsuleRow(props: { readonly labels: readonly CapsuleLabel[]; readonly width: number; readonly rounded: boolean }) {
  const renderer = useRenderer()
  const widths = createMemo(() => {
    const desired = props.labels.map((label, index) => ({ index, width: measureEditText(label.icon ? `${label.icon} ${label.text}` : label.text, { widthMethod: renderer.widthMethod }) + 2 }))
    const allocated: number[] = []
    let remaining = props.width - Math.max(0, desired.length - 1)
    const ordered = desired.toSorted((first, second) => first.width - second.width)
    for (const [position, label] of ordered.entries()) {
      const width = Math.min(label.width, Math.floor(remaining / (ordered.length - position)))
      allocated[label.index] = width
      remaining -= width
    }
    return allocated
  })
  return <box width={props.width} height={1} flexDirection="row" gap={1} flexShrink={0}>
    <For each={props.labels}>{(label, index) => <Show when={widths()[index()] >= 3}><Capsule {...label} rounded={props.rounded} width={widths()[index()]} /></Show>}</For>
  </box>
}
