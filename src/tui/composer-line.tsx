import type { Context } from "@opencode/plugin/tui/context"
import { measureCellWidth } from "./measure"
import { For, Show, createMemo, createSignal } from "solid-js"
import { CapsuleRow, roundedCapsuleSupport } from "./capsule"
import { PixelCapsule, pixelCapsuleSupport } from "./pixel-capsule"
import { pixelCapsuleCols } from "./capsule-raster"
import { ReviewPill, reviewPillWidth } from "./review-pill"
import { Progress, progressTextWidth } from "./progress"
import { RunClock } from "./run-clock"
import { openDagDialog } from "./dialogs"
import { useDagData, useNow } from "./hooks"
import type { SlotPresence } from "./presence"
import { inlinePartsText } from "./inline-markdown.ts"
import { InlineMarkdownText } from "./inline-markdown.tsx"
import {
  calibratedTheme, capsuleColors, hasActionableRun, hostPromptCount, isActiveRun, liveGlyph, pendingGateCount, pendingQuestionCount,
  runActivityParts, runComposerClock, runComposerLayout, runComposerWorktree, runDisplayTitleParts, runProgressDisplay,
  statusColor, statusGlyph, type DagTheme, type DagViewRun,
} from "./view"

export function ComposerLine(props: {
  readonly run: DagViewRun
  readonly context: Context
  readonly theme: DagTheme
  readonly now: number
  readonly width: number
  readonly onOpen: () => void
}) {
  const rounded = roundedCapsuleSupport(props.context.renderer)
  const pixel = pixelCapsuleSupport(props.context.renderer)
  const [kindFailed, setKindFailed] = createSignal(false)
  const [progressFailed, setProgressFailed] = createSignal(false)
  const title = createMemo(() => runDisplayTitleParts(props.run))
  const location = createMemo(() => runComposerWorktree(props.run))
  const progress = () => runProgressDisplay(props.run)
  const measure = (text: string) => measureCellWidth(text, props.context.renderer)
  const fallbackWidth = () => progressTextWidth(props.run, measure)
  const [reviewWidth, setReviewWidth] = createSignal<number>()
  const kindTextWidth = () => props.run.observed ? 9 : 8
  const kindText = () => props.run.observed ? "Calls" : "Flow"
  const kindIcon = () => props.run.observed ? "↳" : "◈"
  const badgeWidth = (text: string, icon: string | undefined, textCols: number) => pixel().supported
    ? pixelCapsuleCols(text, icon, textCols, pixel().cellWidth, pixel().cellHeight) : textCols
  const kindWidth = () => badgeWidth(kindText(), kindIcon(), kindTextWidth())
  const progressWidth = () => badgeWidth(progress().text, progress().icon, fallbackWidth())
  const activity = () => {
    const activity = runActivityParts(props.run)
    return inlinePartsText(activity, true) === inlinePartsText(title(), true) || (props.run.observed && !hasActionableRun(props.run)) ? [] : activity
  }
  const lineStatus = () => pendingQuestionCount(props.run) ? "waiting_input" : pendingGateCount(props.run) ? "waiting_approval"
    : hostPromptCount(props.run) ? "running" : props.run.status
  const lineGlyph = () => hasActionableRun(props.run) && !hostPromptCount(props.run) ? statusGlyph(lineStatus()) : liveGlyph(lineStatus(), Math.floor(props.now / 200))
  const tone = () => statusColor(lineStatus(), props.theme, props.context.themeMode)
  const layout = createMemo(() => {
    const shared = location()
    const count = progressFailed() ? fallbackWidth() : progressWidth()
    const kind = kindFailed() ? kindTextWidth() : kindWidth()
    const review = reviewPillWidth(props.run) ? reviewWidth() ?? reviewPillWidth(props.run) : 0
    const prefix = kind + (review ? review + 1 : 0)
    const titleWidth = measure(inlinePartsText(title(), true))
    const reserve = Math.min(titleWidth, 7)
    const reviewLimit = Math.max(0, props.width - kind - count - 6 - reserve)
    const clock = runComposerClock(props.run, props.now)
    const clockWidth = measure(clock) + 2
    const time = props.width >= prefix + count + clockWidth + 6 + reserve ? clock : ""
    return { time, reviewLimit, ...runComposerLayout(props.width, titleWidth, count, measure(inlinePartsText(activity(), true)), time ? clockWidth : 0,
      shared ? measure(`${shared.reference ? `${shared.reference}   ` : ""}⎇ ${shared.branch}`) + 2 : 0, prefix) }
  })
  return <box flexDirection="row" justifyContent="space-between" width="100%" height={1}
    onMouseUp={(event) => { if (event.button === 0) props.onOpen() }}>
    <box flexDirection="row" flexGrow={1} flexShrink={1} flexBasis={0} minWidth={0} height={1}>
      <text flexShrink={0} fg={tone()}>{`${lineGlyph()} `}</text>
      <PixelCapsule renderer={props.context.renderer} mode={props.context.themeMode} icon={kindIcon()} text={kindText()} width={kindWidth()} fallbackWidth={kindTextWidth()} onFallbackChange={setKindFailed} rounded={rounded()}
        surface={props.theme.background?.base} {...capsuleColors(props.theme, props.context.themeMode, props.run.observed ? "calls" : "flow")} />
      <Show when={reviewPillWidth(props.run)}><box marginLeft={reviewWidth() === 0 ? 0 : 1} flexShrink={0}><ReviewPill context={props.context} theme={props.theme} run={props.run} maxWidth={layout().reviewLimit} onWidth={setReviewWidth} /></box></Show>
      <box flexDirection="row" width={layout().titleWidth} marginLeft={1} flexShrink={0} minWidth={0}>
        <InlineMarkdownText flexShrink={1} minWidth={0} fg={props.theme.text.base} bold theme={props.theme} mode={props.context.themeMode} parts={title()} />
      </box>
      <Show when={layout().activityWidth}><InlineMarkdownText width={layout().activityWidth} marginLeft={1} flexShrink={0} minWidth={0} fg={hasActionableRun(props.run) ? tone() : props.theme.text.muted} semantic theme={props.theme} mode={props.context.themeMode} parts={activity()} /></Show>
    </box>
    <box flexDirection="row" flexShrink={0} marginLeft={2} height={1}>
      <Show when={location()}>{(shared) => <Show when={layout().capsuleWidth}>
        <box flexDirection="row" flexShrink={0}>
          <CapsuleRow width={layout().capsuleWidth} rounded={rounded()} labels={[
            ...(shared().reference ? [{ text: shared().reference!, surface: props.theme.background?.base, ...capsuleColors(props.theme, props.context.themeMode, "reference") }] : []),
            { icon: "⎇", text: shared().branch, surface: props.theme.background?.base, ...capsuleColors(props.theme, props.context.themeMode, "worktree") },
          ]} />
          <text fg={props.theme.border?.base ?? props.theme.text.muted}> │ </text>
        </box>
      </Show>}</Show>
      <Show when={layout().time}><RunClock context={props.context} theme={props.theme} time={layout().time} /></Show>
      <Progress context={props.context} run={props.run} theme={props.theme} onFallbackChange={setProgressFailed} />
    </box>
  </box>
}

export function DagComposerStatus(props: { readonly sessionID: string; readonly context: Context; readonly presence: SlotPresence }) {
  const { context } = props
  const pixel = pixelCapsuleSupport(context.renderer)
  const theme = createMemo(() => calibratedTheme(context.theme, context.themeMode))
  const { runs } = useDagData(props, false)
  const now = useNow(200)
  const active = createMemo(() => runs().filter(isActiveRun))
  const shown = createMemo(() => !props.presence.visible(props.sessionID) && active().length > 0)
  const [width, setWidth] = createSignal(Math.max(0, context.renderer.width - 4))
  return <Show when={shown()}>
    <box id="dag-composer-status" flexDirection="column" paddingLeft={2} paddingRight={2} paddingBottom={pixel().supported ? 0 : 1} onSizeChange={function () { setWidth(Math.max(0, this.width - 4)) }}>
      <For each={active()}>{(run) => <ComposerLine run={run} context={context} theme={theme()} now={now()} width={width()}
        onOpen={() => openDagDialog(context, props.sessionID, run.runID)} />}</For>
    </box>
  </Show>
}
