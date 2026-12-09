import type { Context } from "@opencode/plugin/tui/context"
import { measureEditText } from "@opentui/core"
import { Show, createMemo } from "solid-js"
import { Capsule, CapsuleRow, roundedCapsuleSupport } from "./capsule"
import {
  capsuleColors, hasActionableRun, hostPromptCount, liveGlyph, pendingGateCount, pendingQuestionCount,
  runActivity, runComposerClock, runComposerLayout, runComposerWorktree, runDisplayTitle, runProgressDisplay,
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
  const title = createMemo(() => runDisplayTitle(props.run))
  const location = createMemo(() => runComposerWorktree(props.run))
  const progress = () => runProgressDisplay(props.run)
  const measure = (text: string) => measureEditText(text, { widthMethod: props.context.renderer.widthMethod })
  const progressWidth = () => measure(progress().text) + (progress().icon ? 4 : 2)
  const clock = () => runComposerClock(props.run, props.now)
  const activity = () => {
    const activity = runActivity(props.run)
    return activity === title() || (props.run.observed && !hasActionableRun(props.run)) ? "" : activity
  }
  const lineStatus = () => pendingQuestionCount(props.run) ? "waiting_input" : pendingGateCount(props.run) ? "waiting_approval"
    : hostPromptCount(props.run) ? "running" : props.run.status
  const lineGlyph = () => hasActionableRun(props.run) && !hostPromptCount(props.run) ? statusGlyph(lineStatus()) : liveGlyph(lineStatus(), Math.floor(props.now / 200))
  const tone = () => statusColor(lineStatus(), props.theme, props.context.themeMode)
  const layout = createMemo(() => {
    const shared = location()
    return runComposerLayout(props.width, measure(title()), progressWidth(), measure(activity()), measure(clock()),
      shared ? measure(`${shared.reference ? `${shared.reference}   ` : ""}⎇ ${shared.branch}`) + 2 : 0, props.run.observed ? 9 : 8)
  })
  return <box flexDirection="row" justifyContent="space-between" width="100%" height={1}
    onMouseUp={(event) => { if (event.button === 0) props.onOpen() }}>
    <box flexDirection="row" flexGrow={1} flexShrink={1} flexBasis={0} minWidth={0} height={1}>
      <text flexShrink={0} fg={tone()}>{`${lineGlyph()} `}</text>
      <Capsule icon={props.run.observed ? "↳" : "◈"} text={props.run.observed ? "Calls" : "Flow"} width={props.run.observed ? 9 : 8} rounded={rounded()}
        surface={props.theme.background?.base} {...capsuleColors(props.theme, props.context.themeMode, props.run.observed ? "calls" : "flow")} />
      <box flexDirection="row" width={layout().titleWidth} marginLeft={1} marginRight={1} flexShrink={0} minWidth={0}>
        <text flexShrink={1} minWidth={0} wrapMode="none" truncate fg={props.theme.text.base} attributes={1}>{title()}</text>
      </box>
      <Capsule icon={progress().icon} text={progress().text} width={progressWidth()} rounded={rounded()} surface={props.theme.background?.base}
        {...capsuleColors(props.theme, props.context.themeMode, progress().tone)} />
      <Show when={layout().activityWidth}><text width={layout().activityWidth} marginLeft={1} flexShrink={0} minWidth={0} wrapMode="none" truncate fg={hasActionableRun(props.run) ? tone() : props.theme.text.muted}>{activity()}</text></Show>
    </box>
    <box flexDirection="row" flexShrink={0} marginLeft={2} height={1}>
      <Show when={location()}>{(shared) => <Show when={layout().capsuleWidth}>
        <box marginRight={1} flexShrink={0}>
          <CapsuleRow width={layout().capsuleWidth} rounded={rounded()} labels={[
            ...(shared().reference ? [{ text: shared().reference!, surface: props.theme.background?.base, ...capsuleColors(props.theme, props.context.themeMode, "reference") }] : []),
            { icon: "⎇", text: shared().branch, surface: props.theme.background?.base, ...capsuleColors(props.theme, props.context.themeMode, "worktree") },
          ]} />
        </box>
      </Show>}</Show>
      <text flexShrink={0} fg={props.theme.text.muted}>{clock()}</text>
    </box>
  </box>
}
