import type { Context } from "@opencode/plugin/tui/context"
import { Show, createMemo } from "solid-js"
import { CapsuleRow, roundedCapsuleSupport } from "./capsule"
import { PixelCapsule, pixelCapsuleSupport } from "./pixel-capsule"
import { pixelCapsuleCols } from "./capsule-raster"
import { Progress, progressTextWidth } from "./progress"
import { RunClock } from "./run-clock"
import { ReviewPill, reviewPillWidth } from "./review-pill"
import { inlinePartsText } from "./inline-markdown.ts"
import { InlineMarkdownText } from "./inline-markdown.tsx"
import {
  capsuleColors, hasActionableRun, runDialogClock, runDialogHeaderLayout,
  runHeaderTitle, runLabelColor, runSharedWorktree, runWorktreeGroup, runStatusColor, runStatusGlyph, worktreeIdentityColors,
  type DagTheme, type DagViewRun,
} from "./view"

function headerLocation(run: DagViewRun) {
  const shared = runSharedWorktree(run)
  if (shared) return { ...shared, group: false }
  const set = runWorktreeGroup(run)
  return set && { reference: set.text, branch: set.branch, group: true }
}

export function measureRunHeader(run: DagViewRun, width: number, now: number, measure: (text: string) => number, kindWidth = run.observed ? 9 : 8) {
  const title = runHeaderTitle(run, width)
  const review = reviewPillWidth(run)
  const prefix = run.generation > 1 ? `gen ${run.generation}  ` : ""
  const clock = runDialogClock(run, now)
  const metadata = measure(prefix + clock) + 2 + 1 + progressTextWidth(run, measure)
  const shared = headerLocation(run)
  const titleWidth = measure(`${runStatusGlyph(run)} `) + kindWidth + 1 + (review ? review + 1 : 0) + measure(inlinePartsText(title.parts, true) + title.suffix)
  const locationWidth = shared ? [shared.group ? `▦ ${shared.reference}` : shared.reference, shared.branch && `⎇ ${shared.branch}`].filter((s): s is string => !!s).reduce((w, s, i) => w + measure(s) + 2 + (i ? 1 : 0), 0) : 0
  const compact = runDialogHeaderLayout(width, titleWidth, metadata, locationWidth)
  const expanded = runDialogHeaderLayout(width, titleWidth, metadata + 6, locationWidth)
  const bar = run.status === "running" && !hasActionableRun(run) && width >= metadata + 6 && expanded.singleRow === compact.singleRow ? 5 : 0
  const layout = bar ? expanded : compact
  return { ...layout, suffix: title.suffix, prefix, clock, bar, review }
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
  const shared = createMemo(() => headerLocation(props.run))
  const Title = () => <box flexDirection="row" width={props.layout.titleWidth} height={1} flexShrink={0} minWidth={0}>
    <text flexShrink={0} fg={runStatusColor(props.run, props.theme, props.context.themeMode)}>{`${runStatusGlyph(props.run, Math.floor(props.now / 200))} `}</text>
    <PixelCapsule renderer={props.context.renderer} mode={props.context.themeMode} icon={kindIcon()} text={kindText()} width={kindWidth()} fallbackWidth={kindTextWidth()} onFallbackChange={props.onKindFallbackChange} rounded={rounded()}
      surface={props.theme.background?.base} {...capsuleColors(props.theme, props.context.themeMode, title().kind)} />
    <Show when={props.layout.review}><box marginLeft={1} flexShrink={0}><ReviewPill context={props.context} theme={props.theme} run={props.run} /></box></Show>
    <box flexDirection="row" marginLeft={1} flexShrink={1} minWidth={0}>
      <InlineMarkdownText flexShrink={1} minWidth={0} bold fg={runLabelColor(props.run, props.theme, props.context.themeMode)} semantic={runLabelColor(props.run, props.theme, props.context.themeMode) !== props.theme.text.base} theme={props.theme} mode={props.context.themeMode} parts={title().parts} />
      <Show when={props.layout.suffix}><text flexShrink={0} fg={props.theme.text.faint ?? props.theme.text.muted}>{props.layout.suffix}</text></Show>
    </box>
  </box>
  const Metadata = () => <box flexDirection="row" height={1} flexShrink={1} minWidth={0}>
    <RunClock context={props.context} theme={props.theme} prefix={props.layout.prefix} time={props.layout.clock} />
    <Progress run={props.run} context={props.context} theme={props.theme} width={props.layout.bar} />
  </box>
  const Capsules = () => <Show when={shared()}>{(location) => <Show when={props.layout.capsuleWidth}>
    <box flexShrink={0}>
      <CapsuleRow width={props.layout.capsuleWidth} rounded={rounded()} mode={location().group ? props.context.themeMode : undefined} labels={[
        ...(location().reference ? [{ text: location().reference!, ...(location().group
          ? { icon: "▦", ...worktreeIdentityColors(props.theme, props.context.themeMode, "set") }
          : capsuleColors(props.theme, props.context.themeMode, "reference")) }] : []),
        ...(location().branch ? [{ icon: "⎇", text: location().branch!, ...capsuleColors(props.theme, props.context.themeMode, "worktree") }] : []),
      ]} />
    </box>
  </Show>}</Show>
  return <box width="100%" flexDirection={props.layout.singleRow ? "row" : "column"} flexShrink={0}>
    <Title />
    <box flexDirection="row" flexGrow={1} height={1} justifyContent="flex-end">
      <Capsules />
      <Show when={!props.layout.singleRow}><box flexGrow={1} /></Show>
      <Show when={props.layout.singleRow && props.layout.capsuleWidth}><text fg={props.theme.border?.base ?? props.theme.text.muted}> │ </text></Show>
      <Metadata />
    </box>
  </box>
}
