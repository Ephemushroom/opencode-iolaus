import type { Context } from "@opencode/plugin/tui/context"
import { TextAttributes, type ScrollBoxRenderable } from "@opentui/core"
import { For, Show, createEffect, createMemo, on, type Accessor } from "solid-js"
import { HostMarkdown, useMarkdownStyle } from "./host-markdown"
import { Capsule, roundedCapsuleSupport } from "./capsule"
import type { DialogActions } from "./dialog-actions"
import { IconButton, iconButtonPixelSupport } from "./icon-button"
import type { DetailLayout } from "./layout"
import { ModelIcon } from "./model-icon"
import { InlineMarkdownText } from "./inline-markdown.tsx"
import { WorktreeIcon } from "./worktree-icon"
import {
  calibrateColor, calibratedTheme, capsuleColors, detailChipColors, detailMetaBackdrop, nodeDisplayParts, nodeDetailLocation,
  nodeDetailMetadata, nodeDetailStatusLabel, nodeLiveGlyph, nodeModelChain, nodeReceiptDisplay, nodeRelationsParts,
  nodeResult, nodeSessionReuseLabel, nodeStatusColor, nodeWorktreeProvenance, parseQuestionOptions, questionPhaseLabel, resultLabel,
  nodeVcsLabel, nodeWorktreeGroup, nodeWorktreeHydrationSummary, worktreeTeal,
  shortModelId, statusColor, toneColor, type DagViewNode, type DagViewRun, type DetailTab,
} from "./view"

export interface NodeDetailsHandle {
  readonly scrollPage: (direction: number) => void
  readonly resetScroll: () => void
}

export function NodeDetails(props: {
  readonly context: Context
  readonly theme: Accessor<Context["theme"]>
  readonly run: Accessor<DagViewRun>
  readonly current: Accessor<DagViewNode | undefined>
  readonly selected: Accessor<string | undefined>
  readonly layout: Accessor<DetailLayout>
  readonly contentWidth: Accessor<number>
  readonly bodyHeight: Accessor<number>
  readonly detailOpen: Accessor<boolean>
  readonly activeTab: Accessor<DetailTab | undefined>
  readonly canSwitchTab: Accessor<boolean>
  readonly frame: Accessor<number>
  readonly directory: Accessor<string>
  readonly actions: DialogActions
  readonly onClose: () => void
  readonly onSelectTab: (tab: DetailTab) => void
  readonly ref: (handle: NodeDetailsHandle) => void
}) {
  const { context, theme, run, current, layout, contentWidth, bodyHeight, detailOpen, activeTab, canSwitchTab, frame } = props
  const { waiting, answerable, hasPendingPrompt, retryable, hasSession, decide, open, replyToQuestion, handleHostPrompt, effectiveHostPrompts } = props.actions
  const metaBg = createMemo(() => detailMetaBackdrop(theme(), context.themeMode))
  const metaTheme = createMemo(() => calibratedTheme({ ...theme(), background: { ...theme().background, base: metaBg() } }, context.themeMode))
  const rounded = roundedCapsuleSupport(context.renderer)
  const pixelButtons = iconButtonPixelSupport(context.renderer)
  const detailCapsule = createMemo(() => capsuleColors(metaTheme(), context.themeMode, "neutral"))
  const receiptPills = createMemo(() => ({
    success: capsuleColors(metaTheme(), context.themeMode, "success"),
    warning: capsuleColors(metaTheme(), context.themeMode, "warning"),
  }))
  const chips = createMemo(() => ({
    primary: detailChipColors(theme(), context.themeMode, "primary"),
    success: detailChipColors(theme(), context.themeMode, "success"),
    error: detailChipColors(theme(), context.themeMode, "error"),
    info: detailChipColors(theme(), context.themeMode, "info"),
    warning: detailChipColors(theme(), context.themeMode, "warning"),
    tab: detailChipColors(theme(), context.themeMode, "tab"),
    close: detailChipColors(theme(), context.themeMode, "close"),
    collapseHover: detailChipColors(theme(), context.themeMode, "collapseHover"),
  }))
  const modelChain = createMemo(() => {
    const node = current()
    return node ? nodeModelChain(node) : []
  })
  let detail: ScrollBoxRenderable | undefined
  const resetScroll = () => { if (detailOpen()) detail?.scrollTo(0) }
  createEffect(on(props.selected, resetScroll))
  props.ref({ resetScroll, scrollPage: (direction) => detail?.scrollBy(direction * Math.max(1, detail.viewport.height - 1)) })

  const markdown = useMarkdownStyle(context, theme)
  const separatorWidth = () => Math.max(10, (layout().detailWidth || contentWidth() || 80) - 4)
  const hasActions = () => waiting() || answerable() || hasPendingPrompt() || retryable()

  return <Show when={detailOpen()}>
    <box
      width={layout().mode === "split" ? layout().detailWidth : "100%"}
      height={bodyHeight()}
      flexShrink={0}
      flexDirection="column"
      border
      borderStyle="rounded"
      borderColor={theme().text.action.primary.base}
      paddingLeft={1}
      paddingRight={1}
      title={" Node details "}
      titleColor={theme().text.action.primary.base}
    >
      <Show when={current()} fallback={<text fg={theme().text.muted}>No node selected.</text>}>
        {(node) => {
          const resTabLabel = () => resultLabel(node().attempt, node().resultAttempt)
          const location = () => nodeDetailLocation(node(), run().directory ?? props.directory(), { narrow: layout().mode === "page" })
          const group = createMemo(() => nodeWorktreeGroup(node(), run()))
          const Label = (p: { children: string }) => <text width={group() ? 14 : 10} flexShrink={0}
            fg={calibrateColor(theme().text.faint ?? theme().text.muted, metaTheme(), context.themeMode)}>{p.children}</text>
          return <>
            <box flexDirection="column" flexShrink={0}>
              <box flexDirection="row" width="100%" justifyContent="space-between">
                <box flexDirection="row" flexShrink={1} minWidth={0}>
                  <Show when={layout().mode === "page"}>
                    <text flexShrink={0} fg={theme().text.action.primary.base} onMouseUp={(event) => { if (event.button === 0) props.onClose() }}>‹ Graph</text>
                    <text flexShrink={0} fg={theme().text.muted}>{"  "}</text>
                  </Show>
                  <text flexShrink={0} fg={nodeStatusColor(node(), theme(), context.themeMode)} attributes={1}>{`${nodeLiveGlyph(node(), frame())} `}</text>
                  <InlineMarkdownText flexShrink={1} minWidth={0} fg={theme().text.base} bold theme={theme()} mode={context.themeMode} parts={nodeDisplayParts(node(), run().observed).heading} />
                </box>
                <box flexDirection="row" flexShrink={0} marginLeft={1} gap={pixelButtons().supported ? 0 : 1}>
                  <Show when={hasSession()}><IconButton kind="open" renderer={context.renderer} theme={theme()} mode={context.themeMode} idle={chips().close} hover={chips().collapseHover} onPress={() => void open()} /></Show>
                  <IconButton kind="collapse" renderer={context.renderer} theme={theme()} mode={context.themeMode} idle={chips().close} hover={chips().collapseHover} onPress={props.onClose} />
                </box>
              </box>
              <Show when={canSwitchTab() || hasActions()}>
                <box flexDirection="row" height={1} flexShrink={0} justifyContent="space-between" columnGap={2}>
                  <Show when={canSwitchTab()} fallback={<box />}>
                    <box flexDirection="row" flexShrink={1} minWidth={0} gap={2}>
                      <text
                        flexShrink={1} wrapMode="none" truncate
                        bg={activeTab() === "result" ? chips().tab.bg : undefined}
                        fg={activeTab() === "result" ? chips().tab.fg : theme().text.muted}
                        attributes={activeTab() === "result" ? 1 : 0}
                        onMouseUp={(event) => { if (event.button === 0) props.onSelectTab("result") }}
                      >
                        {` ${resTabLabel()} `}
                      </text>
                      <text
                        flexShrink={0} wrapMode="none"
                        bg={activeTab() === "task" ? chips().tab.bg : undefined}
                        fg={activeTab() === "task" ? chips().tab.fg : theme().text.muted}
                        attributes={activeTab() === "task" ? 1 : 0}
                        onMouseUp={(event) => { if (event.button === 0) props.onSelectTab("task") }}
                      >
                        {" Task "}
                      </text>
                    </box>
                  </Show>
                  <Show when={hasActions()}>
                    <box flexDirection="row" gap={1} flexShrink={1}>
                      <Show when={waiting()}>
                        <text wrapMode="none" truncate bg={chips().success.bg} fg={chips().success.fg} onMouseUp={(event) => { if (event.button === 0) void decide("approve") }}>{" ✓ Approve "}</text>
                        <text wrapMode="none" truncate bg={chips().error.bg} fg={chips().error.fg} onMouseUp={(event) => { if (event.button === 0) void decide("reject") }}>{" × Reject "}</text>
                      </Show>
                      <Show when={answerable()}>
                        <text wrapMode="none" truncate bg={chips().info.bg} fg={chips().info.fg} onMouseUp={(event) => { if (event.button === 0) void replyToQuestion() }}>{" ↩ Reply "}</text>
                      </Show>
                      <Show when={hasPendingPrompt()}>
                        <text wrapMode="none" truncate bg={chips().warning.bg} fg={chips().warning.fg} onMouseUp={(event) => { if (event.button === 0) void handleHostPrompt() }}>{" ! Handle prompt "}</text>
                      </Show>
                      <Show when={retryable()}>
                        <text wrapMode="none" truncate bg={chips().primary.bg} fg={chips().primary.fg} onMouseUp={(event) => { if (event.button === 0) void decide("retry") }}>{" ↻ Retry node "}</text>
                      </Show>
                    </box>
                  </Show>
                </box>
              </Show>
              <text width="100%" wrapMode="none" truncate fg={theme().border?.base ?? theme().text.muted}>{"─".repeat(separatorWidth())}</text>
            </box>
            <scrollbox
              ref={(value) => { detail = value }}
              width="100%"
              flexGrow={1}
              flexShrink={1}
              minHeight={0}
              scrollX={false}
              contentOptions={{ flexDirection: "column", gap: 1 }}
            >
              <box flexDirection="column" flexShrink={0} backgroundColor={metaBg()} paddingLeft={1} paddingRight={1}>
                <box flexDirection="row">
                  <Label>Status</Label>
                  <box flexDirection="row" flexGrow={1} flexShrink={1} flexWrap="wrap" columnGap={1}>
                    <text fg={nodeStatusColor(node(), metaTheme(), context.themeMode)}>{nodeDetailStatusLabel(node(), run().reviewRounds)}</text>
                    <text fg={theme().text.muted}>{`· ${nodeDetailMetadata(node())}`}</text>
                    <Show when={node().model}>
                      <text fg={theme().text.muted}>·</text>
                      <ModelIcon model={node().model} renderer={context.renderer} theme={metaTheme()} mode={context.themeMode} />
                      <text fg={theme().text.base} attributes={1}>{node().model}</text>
                    </Show>
                    <Show when={node().attempt > 1}><text fg={theme().text.muted}>{`· attempt ${node().attempt}`}</text></Show>
                  </box>
                </box>
                <Show when={location()?.directory}>{(label) => <box flexDirection="row">
                  <Label>Dir</Label>
                  <text flexGrow={1} flexShrink={1} fg={theme().text.base}>{label()}</text>
                </box>}</Show>
                <Show when={location()?.badge}>{(badge) => <box width="100%" flexDirection="row" flexShrink={0}>
                  <Label>{badge().label}</Label>
                  <Capsule text={badge().text} rounded={rounded()} {...detailCapsule()} surface={metaBg()} />
                </box>}</Show>
                <Show when={nodeWorktreeProvenance(node())}>{(provenance) => <box flexDirection="row">
                  <Label>{provenance().label}</Label>
                  <text flexGrow={1} flexShrink={1} fg={provenance().tone === "info"
                    ? metaTheme().text.feedback.info?.base ?? metaTheme().text.action.primary.base
                    : calibrateColor(theme().text.base, metaTheme(), context.themeMode)}>{provenance().text}</text>
                </box>}</Show>
                <Show when={group()}>{(set) => <box flexDirection="row">
                  <Label>Worktree set</Label>
                  <WorktreeIcon kind="layers" renderer={context.renderer} mode={context.themeMode} fg={worktreeTeal(metaTheme(), context.themeMode)} bg={metaBg()} />
                  <text flexGrow={1} flexShrink={1} fg={metaTheme().text.base}>{set()}</text>
                </box>}</Show>
                <Show when={nodeVcsLabel(node())}>{(label) => <box flexDirection="row">
                  <Label>VCS</Label>
                  <text flexGrow={1} flexShrink={1} fg={metaTheme().text.muted}>{label()}</text>
                </box>}</Show>
                <Show when={nodeWorktreeHydrationSummary(node())}>{(summary) => <box flexDirection="row">
                  <Label>Hydrate</Label>
                  <text flexGrow={1} flexShrink={1} fg={toneColor(summary().tone, metaTheme(), context.themeMode)}>{summary().text}</text>
                </box>}</Show>
                <Show when={modelChain().length > 0}>
                  <box flexDirection="row">
                    <Label>Fallback</Label>
                    <box flexDirection="row" flexGrow={1} flexShrink={1} flexWrap="wrap" columnGap={1}>
                      <For each={modelChain()}>{(step, index) => <>
                        <Show when={index() > 0}><text fg={theme().text.faint ?? theme().text.muted}>→</text></Show>
                        <box flexDirection="row" columnGap={1}>
                          <Show when={step.state !== "pending"}>
                            <text fg={step.state === "failed" ? metaTheme().text.feedback.error.base : step.state === "completed" ? metaTheme().text.feedback.success.base : metaTheme().text.feedback.warning.base}>{step.state === "failed" ? "✗" : step.state === "completed" ? "✓" : "▶"}</text>
                          </Show>
                          <ModelIcon model={step.model} renderer={context.renderer} theme={metaTheme()} mode={context.themeMode} />
                          <text fg={step.state === "failed" ? metaTheme().text.feedback.error.base : step.state === "pending" ? theme().text.muted : theme().text.base}
                            attributes={step.state === "failed" ? TextAttributes.STRIKETHROUGH : step.state === "pending" ? 0 : TextAttributes.BOLD}>{shortModelId(step.model)}</text>
                          <Show when={step.rescued}><text fg={theme().text.muted}>(rescue)</text></Show>
                        </box>
                      </>}</For>
                    </box>
                  </box>
                </Show>
                <Show when={nodeSessionReuseLabel(node())}>{(label) => <box flexDirection="row">
                  <Label>Session</Label>
                  <text flexGrow={1} flexShrink={1} fg={theme().text.muted}>{label()}</text>
                </box>}</Show>
                <Show when={nodeReceiptDisplay(node())}>{(receipt) => <box flexDirection="row">
                  <Label>Checks</Label>
                  <box flexDirection="row" flexGrow={1} flexShrink={1} flexWrap="wrap" columnGap={1}>
                    <For each={receipt().pills}>{(pill) => {
                      const colors = () => receiptPills()[pill.tone]
                      return <box height={1} flexDirection="row" flexShrink={1} minWidth={3}>
                        <text width={1} flexShrink={0} bg={rounded() ? metaBg() : colors().bg} fg={colors().bg}>{rounded() ? "\uE0B6" : " "}</text>
                        <WorktreeIcon kind={pill.icon} renderer={context.renderer} mode={context.themeMode} fg={colors().fg} bg={colors().bg} />
                        <text flexShrink={1} wrapMode="none" truncate bg={colors().bg} fg={colors().fg}>{pill.text}</text>
                        <text width={1} flexShrink={0} bg={rounded() ? metaBg() : colors().bg} fg={colors().bg}>{rounded() ? "\uE0B4" : " "}</text>
                      </box>
                    }}</For>
                    <Show when={receipt().rechecked}>{(label) => <box height={1} flexDirection="row" flexShrink={0}>
                      <WorktreeIcon kind="refresh" renderer={context.renderer} mode={context.themeMode} fg={metaTheme().text.muted} bg={metaBg()} />
                      <text flexShrink={0} fg={metaTheme().text.muted}>{label()}</text>
                    </box>}</Show>
                  </box>
                </box>}</Show>
                <Show when={nodeRelationsParts(node(), run(), { narrow: layout().mode === "page" })}>{(parts) => <box flexDirection="row">
                  <Label>{run().observed ? "Calls" : "Deps"}</Label>
                  <InlineMarkdownText flexGrow={1} flexShrink={1} minWidth={0} fg={theme().text.base} theme={metaTheme()} mode={context.themeMode} parts={parts()} />
                </box>}</Show>
              </box>
              <Show when={node().question}>{(question) => {
                const parsed = createMemo(() => parseQuestionOptions(question().text))
                const headerColor = () => question().phase === "awaiting_answer"
                  ? statusColor("waiting_input", theme(), context.themeMode)
                  : question().phase === "unresolved" ? theme().text.feedback.error.base : theme().text.muted
                return <box flexDirection="column">
                  <text fg={headerColor()} attributes={1}>Agent question · {questionPhaseLabel(question().phase, question().answeredBy)}</text>
                  <HostMarkdown content={parsed().body} syntaxStyle={markdown()} fg={theme().text.base} tableOptions={{ style: "grid", cellPaddingX: 1 }} />
                  <Show when={parsed().options.length > 0}>
                    <For each={parsed().options}>{(option, index) => <text fg={theme().text.base}>  {index() + 1}. {option}</text>}</For>
                  </Show>
                  <Show when={question().phase === "awaiting_answer"}>
                    <text fg={statusColor("waiting_input", theme(), context.themeMode)} onMouseUp={(event) => { if (event.button === 0) void replyToQuestion() }}>↩ Reply to question</text>
                  </Show>
                </box>
              }}</Show>
              <Show when={effectiveHostPrompts().length > 0}>
                <box flexDirection="column">
                  <text fg={theme().text.feedback.warning.base} attributes={1}>Host prompts ({effectiveHostPrompts().length})</text>
                  <For each={effectiveHostPrompts()}>{(prompt) => <box flexDirection="column">
                    <Show when={prompt.kind === "permission" && prompt}>{(perm) => <>
                      <text fg={theme().text.base}>Permission · {perm().action}{perm().sessionID !== node().sessionID ? ` · session ${perm().sessionID.slice(-8)}` : ""}</text>
                      <text fg={theme().text.muted}>Resources: {perm().resources.join(", ") || "none"}</text>
                      <Show when={perm().message}><text fg={theme().text.muted}>{perm().message}</text></Show>
                      <text fg={theme().text.action.primary.base} onMouseUp={(event) => { if (event.button === 0) void handleHostPrompt(perm()) }}>Handle permission</text>
                    </>}</Show>
                    <Show when={prompt.kind === "form" && prompt}>{(form) => <>
                      <text fg={theme().text.base}>Form · {form().title}{form().sessionID !== node().sessionID ? ` · session ${form().sessionID.slice(-8)}` : ""}</text>
                      <text fg={theme().text.action.primary.base} onMouseUp={(event) => { if (event.button === 0) void handleHostPrompt(form()) }}>Answer form</text>
                    </>}</Show>
                  </box>}</For>
                </box>
              </Show>
              <Show when={node().prompt}>{(prompt) => (
                <box flexDirection="column">
                  <text fg={theme().text.action.primary.base} attributes={1}>Approval request</text>
                  <HostMarkdown content={prompt()} syntaxStyle={markdown()} fg={theme().text.base} tableOptions={{ style: "grid", cellPaddingX: 1 }} />
                </box>
              )}</Show>
              <Show when={node().error}>{(error) => (
                <box flexDirection="column">
                  <text fg={theme().text.feedback.error.base} attributes={1}>Error</text>
                  <text fg={theme().text.base}>{error()}</text>
                </box>
              )}</Show>
              <Show when={activeTab() === "result" && node().result}>{(result) => {
                const shown = createMemo(() => nodeResult(result()))
                return <box flexDirection="column">
                  <Show when={!canSwitchTab()}><text fg={theme().text.muted} attributes={1}>{resTabLabel()}</text></Show>
                  <Show when={shown().markdown} fallback={<text fg={theme().text.base}>{shown().text}</text>}>
                    <HostMarkdown content={shown().text} syntaxStyle={markdown()} fg={theme().text.base} tableOptions={{ style: "grid", cellPaddingX: 1 }} />
                  </Show>
                </box>
              }}</Show>
              <Show when={activeTab() === "task" && node().task}>{(task) => (
                <box flexDirection="column">
                  <Show when={!canSwitchTab()}><text fg={theme().text.action.primary.base} attributes={1}>Task</text></Show>
                  <HostMarkdown content={task()} syntaxStyle={markdown()} fg={theme().text.base} tableOptions={{ style: "grid", cellPaddingX: 1 }} />
                </box>
              )}</Show>
              <Show when={!node().result && !node().task && !node().error && !node().prompt && !node().question && effectiveHostPrompts().length === 0}>
                <text fg={theme().text.muted}>No result yet.</text>
              </Show>
            </scrollbox>
          </>
        }}
      </Show>
    </box>
  </Show>
}
