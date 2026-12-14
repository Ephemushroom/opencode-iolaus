import type { Context } from "@opencode/plugin/tui/context"
import { Show } from "solid-js"
import { calibratedTheme, capsuleColors, progressBar, runProgressDisplay, settledCount, type DagTheme, type DagViewRun } from "./view"
import { PixelCapsule, pixelCapsuleSupport } from "./pixel-capsule"
import { pixelCapsuleCols } from "./capsule-raster"
import { measureCellWidth } from "./measure"

export function progressTextWidth(run: DagViewRun, measure: (text: string) => number) {
  const { text, icon } = runProgressDisplay(run)
  return measure(text) + (icon ? measure(icon) + 3 : 2)
}

export function Progress(props: { readonly run: DagViewRun; readonly context: Context; readonly theme?: DagTheme; readonly width?: number; readonly onFallbackChange?: (fallback: boolean) => void }) {
  const pixel = pixelCapsuleSupport(props.context.renderer)
  const badge = () => runProgressDisplay(props.run)
  const fallback = () => progressTextWidth(props.run, text => measureCellWidth(text, props.context.renderer))
  const cols = () => pixel().supported ? pixelCapsuleCols(badge().text, badge().icon, fallback(), pixel().cellWidth, pixel().cellHeight) : fallback()
  const theme = () => props.theme ?? calibratedTheme(props.context.theme, props.context.themeMode)
  const bar = () => progressBar(settledCount(props.run), props.run.nodes.length, props.width)
  // An empty text still takes a cell, so a bar with nothing done (or nothing left) drops that part.
  return <box flexDirection="row" flexShrink={0}>
    <Show when={props.run.status === "running" && props.width}>
      <Show when={bar().done}><text flexShrink={0} fg={theme().text.feedback.success.base}>{bar().done}</text></Show>
      <Show when={bar().rest}><text flexShrink={0} fg={theme().border?.base ?? theme().text.muted}>{bar().rest}</text></Show>
      <box width={1} />
    </Show>
    <PixelCapsule renderer={props.context.renderer} mode={props.context.themeMode} icon={badge().icon} text={badge().text} width={cols()} fallbackWidth={fallback()} rounded={pixel().rounded} align="right"
      onFallbackChange={props.onFallbackChange} surface={theme().background?.base} {...capsuleColors(theme(), props.context.themeMode, badge().tone)} />
  </box>
}
