import type { Context } from "@opencode/plugin/tui/context"
import { Show, createMemo } from "solid-js"
import { CapsuleRow, roundedCapsuleSupport } from "./capsule"
import { Progress } from "./progress"
import { inlineMarkdownPlainText } from "./inline-markdown.ts"
import { InlineMarkdownText } from "./inline-markdown.tsx"
import {
  capsuleColors, progressBar, runDialogClock, runDialogHeaderLayout, runDialogReviewSummary,
  runHeaderTitle, runLabelColor, runSharedWorktree, runStatusColor, runStatusGlyph, settledCount,
  toneColor, type DagTheme, type DagViewRun,
} from "./view"

export function measureRunHeader(run: DagViewRun, width: number, now: number, measure: (text: string) => number) {
  const title = runHeaderTitle(run)
  const review = runDialogReviewSummary(run)
  const bar = progressBar(settledCount(run), run.nodes.length, 6)
  const progress = `${bar.done}${bar.rest} ${bar.count}${run.generation > 1 ? ` · gen ${run.generation}` : ""}`
  const shared = runSharedWorktree(run)
  return runDialogHeaderLayout(width, measure(`${runStatusGlyph(run)} ${title.prefix ?? ""}${run.observed ? title.title : inlineMarkdownPlainText(title.title)}`),
    measure(`${progress} · ${runDialogClock(run, now)}${review ? ` · ${review.label}` : ""}`),
    shared ? measure(`${shared.reference ? `${shared.reference}   ` : ""}⎇ ${shared.branch}`) + 2 : 0)
}

export function RunHeader(props: {
  readonly run: DagViewRun
  readonly context: Context
  readonly theme: DagTheme
  readonly now: number
  readonly layout: ReturnType<typeof measureRunHeader>
}) {
  const rounded = roundedCapsuleSupport(props.context.renderer)
  const title = createMemo(() => runHeaderTitle(props.run))
  const review = createMemo(() => runDialogReviewSummary(props.run))
  const shared = createMemo(() => runSharedWorktree(props.run))
  const Title = () => <box flexDirection="row" width={props.layout.titleWidth} height={1} flexShrink={0} minWidth={0}>
    <text flexShrink={0} fg={runStatusColor(props.run, props.theme, props.context.themeMode)}>{`${runStatusGlyph(props.run, Math.floor(props.now / 200))} `}</text>
    <Show when={title().prefix}>{(prefix) => <text flexShrink={0} fg={props.theme.text.muted}>{prefix()}</text>}</Show>
    <InlineMarkdownText flexShrink={1} minWidth={0} bold fg={runLabelColor(props.run, props.theme, props.context.themeMode)} semantic={runLabelColor(props.run, props.theme, props.context.themeMode) !== props.theme.text.base} theme={props.theme} mode={props.context.themeMode} parts={[{ text: title().title, markdown: !props.run.observed }]} />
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
        { icon: "⎇", text: location().branch, ...capsuleColors(props.theme, props.context.themeMode, "worktree") },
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
