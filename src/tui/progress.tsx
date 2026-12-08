import type { Context } from "@opencode/plugin/tui/context"
import { Show } from "solid-js"
import { calibratedTheme, progressBar, settledCount, type DagTheme, type DagViewRun } from "./view"

/** `━━━━━━━━━━━━ 4/8`: the settled part of the bar in the success colour, the rest in the border colour. */
export function Progress(props: { readonly run: DagViewRun; readonly context: Context; readonly theme?: DagTheme; readonly width?: number }) {
  const theme = () => props.theme ?? calibratedTheme(props.context.theme, props.context.themeMode)
  const bar = () => progressBar(settledCount(props.run), props.run.nodes.length, props.width)
  // An empty text still takes a cell, so a bar with nothing done (or nothing left) drops that part.
  return <box flexDirection="row">
    <Show when={bar().done}><text flexShrink={0} fg={theme().text.feedback.success.base}>{bar().done}</text></Show>
    <Show when={bar().rest}><text flexShrink={0} fg={theme().border?.base ?? theme().text.muted}>{bar().rest}</text></Show>
    <text flexShrink={1} wrapMode="none" truncate fg={theme().text.muted}>{` ${bar().count}${props.run.generation > 1 ? ` · gen ${props.run.generation}` : ""}`}</text>
  </box>
}
