import type { Context } from "@opencode/plugin/tui/context"
import { For, Show, createMemo, createSignal } from "solid-js"
import type { ProjectItem } from "../projects/schema"
import { HostMarkdown, useMarkdownStyle } from "./host-markdown"
import { measureCellWidth } from "./measure"
import { projectCount, projectDelivery, projectNotePreview, projectShortRevision, sanitizeProjectText, verificationDisplay } from "./projects-view"
import { calibrateColor, toneColor, worktreeTeal } from "./view"
import { WorktreeIcon, type WorktreeIconKind } from "./worktree-icon"

export function ProjectDetails(props: {
  context: Context; theme: Context["theme"]; item: ProjectItem; live: boolean; checking: boolean
}) {
  const { context } = props
  const [width, setWidth] = createSignal(0)
  const theme = () => props.theme
  const measure = (value: string) => measureCellWidth(value, context.renderer)
  const muted = () => calibrateColor(theme().text.muted, theme(), context.themeMode)
  const accent = () => worktreeTeal(theme(), context.themeMode)
  const markdown = useMarkdownStyle(context, theme)
  const note = createMemo(() => projectNotePreview(props.item.context ?? "", props.item.title))
  const verification = createMemo(() => verificationDisplay(props.item.verification, props.live))
  const delivery = createMemo(() => projectDelivery(props.item, props.live))
  const statusWidth = createMemo(() => Math.max(0, ...delivery().targets.map(t => measure(t.statusText))))
  const stackHead = createMemo(() => delivery().targets.some(t => measure(t.reference) + statusWidth() + 14 > width()))
  const showID = () => props.item.title !== props.item.id && props.item.branch !== `feat/${props.item.id}`
  const warnings = createMemo(() => [...delivery().blockers, ...(props.item.identityWarnings ?? []).map(w => `Identity: ${w}`)])
  const Mark = (p: { kind: WorktreeIconKind; fg?: ReturnType<typeof muted> }) =>
    <WorktreeIcon kind={p.kind} renderer={context.renderer} mode={context.themeMode} fg={p.fg ?? accent()} bg={theme().background.base} />
  const Section = (p: { kind: WorktreeIconKind; title: string }) =>
    <box flexDirection="row" gap={1} height={1} flexShrink={0} marginTop={1}>
      <Mark kind={p.kind} />
      <text attributes={1} fg={theme().text.base}>{p.title}</text>
      <box flexGrow={1} minWidth={0} flexBasis={0} border={["top"]} borderColor={theme().border.base} />
    </box>

  return <box flexShrink={0} width="100%" onSizeChange={function () { setWidth(this.width) }}>
    <box flexDirection="row" gap={2}>
      <text flexGrow={1} flexBasis={0} minWidth={0} attributes={1} fg={theme().text.base}>{sanitizeProjectText(props.item.title)}</text>
      <text flexShrink={0} fg={verification().tone === "muted" ? muted() : toneColor(verification().tone, theme(), context.themeMode)}>
        {props.checking ? "Checking…" : `${verification().glyph} ${verification().label}`}
      </text>
    </box>
    <box flexDirection="row" gap={1}>
      <Mark kind="branch" fg={muted()} />
      <text flexGrow={1} flexBasis={0} minWidth={0} fg={muted()}>{sanitizeProjectText(props.item.branch)}</text>
      <text flexShrink={0} fg={muted()}>{projectCount(props.item.flows, "flow")}</text>
      <Show when={!showID() && width() >= measure(props.item.branch) + 34}>
        <text flexShrink={0} fg={muted()}>{`· rev ${projectShortRevision(props.item.revision)}`}</text>
      </Show>
    </box>
    <Show when={showID() || width() < measure(props.item.branch) + 34}><box flexDirection="row" gap={1}>
      <Show when={showID()}><Mark kind="link" fg={muted()} /></Show>
      <text flexGrow={1} flexBasis={0} minWidth={0} fg={muted()}>{showID() ? props.item.id : ""}</text>
      <text flexShrink={0} fg={muted()}>{`rev ${projectShortRevision(props.item.revision)}`}</text>
    </box></Show>
    <Section kind="layers" title="Delivery" />
    <For each={warnings()}>{message => <box flexDirection="row" gap={1}>
      <Mark kind="warn" fg={theme().text.feedback.warning.base} />
      <text flexGrow={1} flexBasis={0} minWidth={0} fg={theme().text.feedback.warning.base}>{sanitizeProjectText(message)}</text>
    </box>}</For>
    <For each={delivery().targets}>{target => {
      const color = () => target.statusTone === "muted" ? muted() : toneColor(target.statusTone, theme(), context.themeMode)
      return <box flexShrink={0}>
        <box flexDirection="row" gap={1}>
          <Mark kind="repo" fg={muted()} />
          <text flexGrow={1} flexBasis={0} minWidth={0} attributes={1} fg={theme().text.base}>{`@${target.reference}`}</text>
          <Show when={!stackHead() && target.head}><text flexShrink={0} fg={muted()}>{target.head}</text></Show>
          <text flexShrink={0} fg={color()}>{target.statusText.padStart(statusWidth())}</text>
        </box>
        <Show when={stackHead() && target.head}><text marginLeft={3} fg={muted()}>{target.head}</text></Show>
        <Show when={!delivery().sharedBranch}><text marginLeft={3} fg={theme().text.base}>{target.branch}</text></Show>
        <text marginLeft={3} fg={muted()}>{target.directory}</text>
      </box>
    }}</For>
    <Show when={props.item.evidence}><text fg={muted()}>Evidence: {sanitizeProjectText(props.item.evidence!)}</text></Show>
    <Show when={note().content}>
      <Section kind="clipboard" title="Notes" />
      <HostMarkdown content={note().content} syntaxStyle={markdown()} fg={theme().text.base} tableOptions={{ style: "grid", cellPaddingX: 1 }} />
      <Show when={note().truncated}><text fg={muted()}>{`… ${note().truncated} more lines`}</text></Show>
    </Show>
    <For each={[["Tasks", props.item.tasks], ["Plans", props.item.plans], ["History", props.item.history ?? []]] as const}>
      {([label, values]) => <Show when={values.length}>
        <Section kind={label === "History" ? "commit" : "link"} title={label} />
        <For each={values}>{value => <text marginLeft={3} fg={muted()}>{sanitizeProjectText(value)}</text>}</For>
      </Show>}
    </For>
  </box>
}
