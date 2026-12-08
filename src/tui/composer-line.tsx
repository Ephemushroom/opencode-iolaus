import type { Context } from "@opencode/plugin/tui/context"
import { measureEditText } from "@opentui/core"
import { Show, createMemo } from "solid-js"
import { CapsuleRow, roundedCapsuleSupport } from "./capsule"
import {
  capsuleColors, hasActionableRun, hostPromptCount, liveGlyph, pendingGateCount, pendingQuestionCount,
  runActivity, runComposerClock, runComposerLayout, runComposerWorktree, runHeaderTitle,
  settledCount, statusColor, statusGlyph, type DagTheme, type DagViewRun,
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
  const title = createMemo(() => runHeaderTitle(props.run))
  const location = createMemo(() => runComposerWorktree(props.run))
  const count = () => `${settledCount(props.run)}/${props.run.nodes.length}`
  const clock = () => runComposerClock(props.run, props.now)
  const activity = () => runActivity(props.run)
  const lineStatus = () => pendingQuestionCount(props.run) ? "waiting_input" : pendingGateCount(props.run) ? "waiting_approval"
    : hostPromptCount(props.run) ? "running" : props.run.status
  const lineGlyph = () => hasActionableRun(props.run) && !hostPromptCount(props.run) ? statusGlyph(lineStatus()) : liveGlyph(lineStatus(), Math.floor(props.now / 200))
  const tone = () => statusColor(lineStatus(), props.theme, props.context.themeMode)
  const layout = createMemo(() => {
    const measure = (text: string) => measureEditText(text, { widthMethod: props.context.renderer.widthMethod })
    const shared = location()
    return runComposerLayout(props.width, measure(`${title().prefix ?? ""}${title().title}`), measure(count()), measure(activity()), measure(clock()),
      shared ? measure(`${shared.reference ? `${shared.reference}   ` : ""}⎇ ${shared.branch}`) + 2 : 0)
  })
  return <box flexDirection="row" justifyContent="space-between" width="100%" height={1}
    onMouseUp={(event) => { if (event.button === 0) props.onOpen() }}>
    <box flexDirection="row" flexGrow={1} flexShrink={1} flexBasis={0} minWidth={0} height={1}>
      <text flexShrink={0} fg={tone()}>{`${lineGlyph()} `}</text>
      <box flexDirection="row" width={layout().titleWidth} flexShrink={0} minWidth={0}>
        <Show when={title().prefix}>{(prefix) => <text flexShrink={0} fg={props.theme.text.muted}>{prefix()}</text>}</Show>
        <text flexShrink={1} minWidth={0} wrapMode="none" truncate fg={props.theme.text.base} attributes={1}>{title().title}</text>
      </box>
      <text flexShrink={0} fg={props.theme.text.faint ?? props.theme.text.muted}> · </text>
      <text flexShrink={0} fg={props.theme.text.muted}>{count()}</text>
      <text flexShrink={0} fg={props.theme.text.faint ?? props.theme.text.muted}> · </text>
      <text flexShrink={1} minWidth={0} wrapMode="none" truncate fg={hasActionableRun(props.run) ? tone() : props.theme.text.muted}>{activity()}</text>
    </box>
    <box flexDirection="row" flexShrink={0} marginLeft={2} height={1}>
      <Show when={location()}>{(shared) => <Show when={layout().capsuleWidth}>
        <box marginRight={1} flexShrink={0}>
          <CapsuleRow width={layout().capsuleWidth} rounded={rounded()} labels={[
            ...(shared().reference ? [{ text: shared().reference!, ...capsuleColors(props.theme, props.context.themeMode, "reference") }] : []),
            { icon: "⎇", text: shared().branch, ...capsuleColors(props.theme, props.context.themeMode, "worktree") },
          ]} />
        </box>
      </Show>}</Show>
      <text flexShrink={0} fg={props.theme.text.muted}>{clock()}</text>
    </box>
  </box>
}
