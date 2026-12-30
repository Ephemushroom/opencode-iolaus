import type { Context } from "@opencode/plugin/tui/context"
import { Show, createEffect, createMemo, createSignal } from "solid-js"
import { pixelCapsuleCols } from "./capsule-raster"
import { measureCellWidth } from "./measure"
import { PixelCapsule, pixelCapsuleSupport } from "./pixel-capsule"
import { capsuleColors, reviewSuccessColors, runReviewSummary, type DagTheme, type DagViewRun } from "./view"

function display(run: DagViewRun) {
  const review = runReviewSummary(run)
  if (!review || review.state === "pending") return
  const round = review.round === undefined ? "" : `R${review.round}`
  const state = review.variant ?? review.state
  const word = { passed: "pass", failed: "fail", running: "reviewing", waiting: "waiting", no_verdict: "no verdict",
    error: "error", skipped: "Skipped", reused: "Reused", cancelled: "Cancelled" }[state]
  const icon = { passed: "shield-check", failed: "shield-cross", running: "shield-dots", waiting: "shield-pause",
    no_verdict: "shield-question", error: "shield-alert", skipped: undefined, reused: undefined, cancelled: undefined }[state]
  const label = round ? `${round} ${word}` : icon ? `Review ${word}` : word
  const compact = state === "failed" && !round ? "R fail" : state === "running" && round ? `${round} live`
    : state === "waiting" && round ? `${round} wait`
    : state === "no_verdict" ? round ? `${round} ?` : "no verdict" : label
  return { state, round, icon, label, compact, width: measureCellWidth(label) + 2 }
}

export function reviewPillWidth(run: DagViewRun): number {
  return display(run)?.width ?? 0
}

export function ReviewPill(props: {
  readonly context: Context; readonly theme: DagTheme; readonly run: DagViewRun
  readonly onWidth?: (width: number) => void; readonly maxWidth?: number
}) {
  const renderer = props.context.renderer
  const pixel = pixelCapsuleSupport(renderer)
  const [failed, setFailed] = createSignal(false)
  const badge = createMemo(() => display(props.run), undefined, {
    equals: (a, b) => a?.state === b?.state && a?.round === b?.round,
  })
  const fits = (width: number) => width <= (props.maxWidth ?? Infinity)
  const fallback = createMemo(() => {
    const item = badge()
    if (!item) return { label: "", width: 0 }
    return fits(item.width) ? item : { label: item.compact, width: measureCellWidth(item.compact, renderer) + 2 }
  })
  const cols = createMemo(() => {
    const item = badge(), geometry = pixel()
    if (!item) return 0
    return geometry.supported && item.icon ? pixelCapsuleCols(item.round, item.icon, item.width, geometry.cellWidth, geometry.cellHeight) : fallback().width
  })
  createEffect(() => {
    const width = failed() ? fallback().width : cols()
    props.onWidth?.(fits(width) ? width : 0)
  })
  const colors = createMemo(() => {
    const state = badge()?.state, mode = props.context.themeMode
    if (state === "passed") return reviewSuccessColors(props.theme, mode)
    return capsuleColors(props.theme, mode, state === "waiting" ? "info" : state === "running" || state === "no_verdict" ? "warning"
      : state === "skipped" || state === "reused" ? "neutral" : "error")
  })
  return <Show when={fits(cols()) && badge()}>{(item) =>
    <PixelCapsule renderer={renderer} mode={props.context.themeMode} rounded={pixel().rounded} surface={props.theme.background?.base}
      icon={item().icon} text={item().icon ? item().round : item().label} width={cols()} fallbackText={fallback().label} fallbackWidth={fallback().width}
      maxWidth={props.maxWidth} onFallbackChange={setFailed} {...colors()} />
  }</Show>
}
