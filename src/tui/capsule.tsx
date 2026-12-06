import { measureEditText, type CliRenderer, type ColorInput } from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { For, createMemo, createSignal, onCleanup } from "solid-js"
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
  readonly bg: ColorInput
  readonly fg: ColorInput
  readonly surface?: ColorInput
}

export function Capsule(props: CapsuleLabel & { readonly rounded: boolean; readonly width?: number }) {
  const renderer = useRenderer()
  const width = createMemo(() => props.width ?? measureEditText(props.text, { widthMethod: renderer.widthMethod }) + 2)
  return <box width={width()} flexDirection="row" flexShrink={props.width === undefined ? 1 : 0} minWidth={3}>
    <text width={1} flexShrink={0} bg={props.rounded ? props.surface : props.bg} fg={props.bg}>{props.rounded ? "\uE0B6" : " "}</text>
    <text flexGrow={1} flexShrink={1} flexBasis={0} minWidth={1} wrapMode="none" truncate bg={props.bg} fg={props.fg}>{props.text}</text>
    <text width={1} flexShrink={0} bg={props.rounded ? props.surface : props.bg} fg={props.bg}>{props.rounded ? "\uE0B4" : " "}</text>
  </box>
}

export function CapsuleRow(props: { readonly labels: readonly CapsuleLabel[]; readonly width: number; readonly rounded: boolean }) {
  const renderer = useRenderer()
  const widths = createMemo(() => {
    const desired = props.labels.map((label, index) => ({ index, width: measureEditText(label.text, { widthMethod: renderer.widthMethod }) + 2 }))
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
  return <box width={props.width} flexDirection="row" gap={1} flexShrink={0}>
    <For each={props.labels}>{(label, index) => <Capsule {...label} rounded={props.rounded} width={widths()[index()]} />}</For>
  </box>
}
