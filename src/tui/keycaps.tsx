import type { Context } from "@opencode/plugin/tui/context"
import { For, Show, createMemo } from "solid-js"
import { approvalHint, fitHints, promptHint, replyHint, shortcutKeys, type Hint } from "./keycap-layout"
import { measureCellWidth } from "./measure"
import { detailChipColors, nodeActionHint, type DagTheme, type DagViewNode } from "./view"

interface Props {
  context: Context
  theme: DagTheme
}

function Keys(props: Props & { keys: string[], sequence?: boolean }) {
  const colors = createMemo(() => detailChipColors(props.theme, props.context.themeMode, "neutral"))
  return <box flexDirection="row" height={1} flexShrink={0} gap={props.sequence ? 1 : 0}>
    <For each={props.keys}>{key => <text flexShrink={0} wrapMode="none" bg={colors().bg} fg={colors().fg} attributes={1}>{` ${key} `}</text>}</For>
  </box>
}

export function ShortcutKeys(props: Props & { shortcut: string, maxWidth: number }) {
  const keys = createMemo(() => shortcutKeys(props.shortcut, props.maxWidth, text => measureCellWidth(text, props.context.renderer)))
  return <Show when={keys().length}><Keys {...props} keys={keys()} sequence /></Show>
}

export function NodeKeyHints(props: Props & { node: DagViewNode, width: number }) {
  const hints = createMemo(() => {
    if (!nodeActionHint(props.node)) return []
    if (props.node.status !== "waiting_approval") return [props.node.question?.phase === "awaiting_answer" ? replyHint : promptHint]
    const full = fitHints([approvalHint], props.width, text => measureCellWidth(text, props.context.renderer))
    return full.groups.length ? [approvalHint] : [{ ...approvalHint, action: "", pair: { ...approvalHint.pair!, action: "" } }]
  })
  return <Show when={hints().length}><KeyHints context={props.context} theme={props.theme} width={props.width} hints={hints()} /></Show>
}

function Action(props: Props & { hint: Hint }) {
  return <box flexDirection="row" height={1} flexShrink={0} gap={1}>
    <Keys {...props} keys={props.hint.keys} />
    <For each={props.hint.aliases}>{keys => <>
      <text fg={props.theme.text.muted}>/</text><Keys {...props} keys={keys} />
    </>}</For>
    <Show when={props.hint.action}><text wrapMode="none" fg={props.theme.text.muted}>{props.hint.action}</text></Show>
  </box>
}

export function KeyHints(props: Props & { hints: Hint[], width: number, exit?: string, note?: string }) {
  const fit = createMemo(() => fitHints(props.hints, props.width, text => measureCellWidth(text, props.context.renderer), props.exit, props.note))
  return <box flexDirection="row" height={1} flexShrink={0} width={props.exit ? "100%" : "auto"} justifyContent="space-between">
    <box flexDirection="row" gap={2} flexShrink={0}>
      <Show when={fit().label}><text fg={props.theme.text.muted} wrapMode="none">{fit().label}</text></Show>
      <For each={fit().groups}>{hint => <Action {...props} hint={hint} />}</For>
    </box>
    <Show when={fit().end}>{hint => <Action {...props} hint={hint()} />}</Show>
  </box>
}
