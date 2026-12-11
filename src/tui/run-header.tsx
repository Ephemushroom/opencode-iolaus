import type { Context } from "@opencode/plugin/tui/context"
import { Show, createMemo } from "solid-js"
import { CapsuleRow, roundedCapsuleSupport } from "./capsule"
import { PixelCapsule, pixelCapsuleSupport } from "./pixel-capsule"
import { pixelCapsuleCols } from "./capsule-raster"
import { Progress } from "./progress"
import { inlinePartsText } from "./inline-markdown.ts"
import { InlineMarkdownText } from "./inline-markdown.tsx"
import {
  capsuleColors, progressBar, runDialogClock, runDialogHeaderLayout, runDialogReviewSummary,
  runHeaderTitle, runLabelColor, runSharedWorktree, runSharedWorktreeSet, runStatusColor, runStatusGlyph, settledCount,
  toneColor, type DagTheme, type DagViewRun,
} from "./view"

function headerLocation(run: DagViewRun) {
  const shared = runSharedWorktree(run)
  if (shared) return shared
  const set = runSharedWorktreeSet(run)
  return set && { reference: `set:${set.set}`, branch: set.branch }
}

export function measureRunHeader(run: DagViewRun, width: number, now: number, measure: (text: string) => number, kindWidth = run.observed ? 9 : 8) {
  const title = runHeaderTitle(run, width)
  const review = runDialogReviewSummary(run)
  const bar = progressBar(settledCount(run), run.nodes.length, 6)
  const progress = `${bar.done}${bar.rest} ${bar.count}${run.generation > 1 ? ` · gen ${run.generation}` : ""}`
  const shared = headerLocation(run)
  const layout = runDialogHeaderLayout(width, measure(`${runStatusGlyph(run)} `) + kindWidth + 1 + measure(inlinePartsText(title.parts, true) + title.suffix),
    measure(`${progress} · ${runDialogClock(run, now)}${review ? ` · ${review.label}` : ""}`),
    shared ? [shared.reference, shared.branch && `⎇ ${shared.branch}`].filter((s): s is string => !!s).reduce((w, s, i) => w + measure(s) + 2 + (i ? 1 : 0), 0) : 0)
  return { ...layout, suffix: title.suffix }
}

export function RunHeader(props: {
  readonly run: DagViewRun
  readonly context: Context
  readonly theme: DagTheme
  readonly now: number
  readonly layout: ReturnType<typeof measureRunHeader>
  readonly onKindFallbackChange?: (fallback: boolean) => void
}) {
  const rounded = roundedCapsuleSupport(props.context.renderer)
  const pixel = pixelCapsuleSupport(props.context.renderer)
  const title = createMemo(() => runHeaderTitle(props.run))
  const kindTextWidth = () => props.run.observed ? 9 : 8
  const kindText = () => props.run.observed ? "Calls" : "Flow"
  const kindIcon = () => props.run.observed ? "↳" : "◈"
  const kindWidth = () => pixel().supported
    ? pixelCapsuleCols(kindText(), kindIcon(), kindTextWidth(), pixel().cellWidth, pixel().cellHeight) : kindTextWidth()
  const review = createMemo(() => runDialogReviewSummary(props.run))
  const shared = createMemo(() => headerLocation(props.run))
  const Title = () => <box flexDirection="row" width={props.layout.titleWidth} height={1} flexShrink={0} minWidth={0}>
    <text flexShrink={0} fg={runStatusColor(props.run, props.theme, props.context.themeMode)}>{`${runStatusGlyph(props.run, Math.floor(props.now / 200))} `}</text>
    <PixelCapsule renderer={props.context.renderer} mode={props.context.themeMode} icon={kindIcon()} text={kindText()} width={kindWidth()} fallbackWidth={kindTextWidth()} onFallbackChange={props.onKindFallbackChange} rounded={rounded()}
      surface={props.theme.background?.base} {...capsuleColors(props.theme, props.context.themeMode, title().kind)} />
    <box flexDirection="row" marginLeft={1} flexShrink={1} minWidth={0}>
      <InlineMarkdownText flexShrink={1} minWidth={0} bold fg={runLabelColor(props.run, props.theme, props.context.themeMode)} semantic={runLabelColor(props.run, props.theme, props.context.themeMode) !== props.theme.text.base} theme={props.theme} mode={props.context.themeMode} parts={title().parts} />
      <Show when={props.layout.suffix}><text flexShrink={0} fg={props.theme.text.faint ?? props.theme.text.muted}>{props.layout.suffix}</text></Show>
    </box>
  </box>
  const Metadata = () => <box flexDirection="row" width={props.layout.metadataWidth} height={1} flexShrink={0} marginLeft={props.layout.singleRow ? 2 : 0}>
    <box flexShrink={0}><Progress run={props.run} context={props.context} theme={props.theme} width={6} /></box>
    <text flexShrink={1} minWidth={0} wrapMode="none" truncate fg={props.theme.text.muted}>{` · ${runDialogClock(props.run, props.now)}`}</text>
    <Show when={review()}>{(summary) => <text flexShrink={1} minWidth={0} wrapMode="none" truncate fg={toneColor(summary().tone, props.theme, props.context.themeMode)}>{` · ${summary().label}`}</text>}</Show>
  </box>
  const Capsules = () => <Show when={shared()}>{(location) => <Show when={props.layout.capsuleWidth}>
    <box marginLeft={2} flexShrink={0}>
      <CapsuleRow width={props.layout.capsuleWidth} rounded={rounded()} labels={[
        ...(location().reference ? [{ text: location().reference!, ...capsuleColors(props.theme, props.context.themeMode, "reference") }] : []),
        ...(location().branch ? [{ icon: "⎇", text: location().branch!, ...capsuleColors(props.theme, props.context.themeMode, "worktree") }] : []),
      ]} />
    </box>
  </Show>}</Show>
  return <box width="100%" flexShrink={0}>
    <Show when={props.layout.singleRow} fallback={<>
      <Title />
      <box flexDirection="row" justifyContent="space-between" width="100%" height={1} flexShrink={0}>
        <Metadata />
        <Capsules />
      </box>
    </>}>
      <box flexDirection="row" justifyContent="space-between" width="100%" height={1} flexShrink={0}>
        <box flexDirection="row" flexShrink={1} minWidth={0}>
          <Title />
          <Metadata />
        </box>
        <Capsules />
      </box>
    </Show>
  </box>
}
