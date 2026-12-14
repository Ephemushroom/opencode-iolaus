import type { Context } from "@opencode/plugin/tui/context"
import type { ScrollBoxRenderable } from "@opentui/core"
import { For, Show, createEffect, createMemo, on } from "solid-js"
import { rowPrimaryLabel, rowSecondaryLine, type HomeRepoSelectableRow } from "./homerepo-view"
import { IconButton } from "./icon-button"
import { KeyHints } from "./keycaps"
import { selectHint, pageHint } from "./keycap-layout"
import { calibrateColor, detailChipColors, worktreeColors, worktreeIdentityColors, worktreeTeal, type DagTheme } from "./view"
import { changeLabel, commitAge, worktreeDetail, worktreeLegend, type DetailField, type WorktreeSymbol } from "./worktree-detail-view"
import { WorktreeIcon } from "./worktree-icon"

interface PaneProps {
  readonly context: Context
  readonly theme: DagTheme
  readonly width: number
  readonly height: number
  readonly scrollRef: (box: ScrollBoxRenderable) => void
}

function paneColors(props: Pick<PaneProps, "context" | "theme">) {
  const ink = () => props.theme.text
  const mode = () => props.context.themeMode
  const muted = () => calibrateColor(ink().muted, props.theme, mode())
  const symbol = (kind?: WorktreeSymbol) => {
    if (kind === "warn" || kind === "file-diff") return ink().feedback.warning.base
    if (kind === "error") return ink().feedback.error.base
    if (kind === "link" || kind === "layers-ready" || kind === "ahead") return worktreeTeal(props.theme, mode())
    if (kind === "home" || kind === "merge") return calibrateColor(worktreeIdentityColors(props.theme, mode(), "root").fg, props.theme, mode())
    if (kind === "branch" || kind === "layers") return ink().action.primary.base
    return muted()
  }
  const mark = (kind: WorktreeSymbol) => <WorktreeIcon kind={kind} renderer={props.context.renderer} mode={mode()}
    fg={symbol(kind)} bg={props.theme.background?.base} />
  return { ink, muted, symbol, mark }
}

function Fields(props: Pick<PaneProps, "theme" | "context" | "width"> & { readonly items: readonly DetailField[]; readonly legend?: boolean }) {
  const { ink, mark, muted, symbol } = paneColors(props)
  const stacked = () => props.width < (props.legend ? 56 : 30)
  return <For each={props.items}>{(item) => (
    <box flexDirection={stacked() ? "column" : "row"} width="100%" flexShrink={0} marginBottom={stacked() ? 1 : 0}>
      <box flexDirection="row" width={props.legend ? 18 : 14} flexShrink={0}>
        <Show when={props.legend}><box width={3}><Show when={item.icon}>{(kind) => mark(kind())}</Show></box></Show>
        <text fg={props.legend ? symbol(item.icon) : muted()} attributes={props.legend ? 1 : 0}>{item.label}</text>
      </box>
      <box flexDirection="row" flexShrink={1} flexGrow={1} minWidth={0}>
        <Show when={!props.legend && item.icon}>{(kind) => <box width={3} flexShrink={0}>{mark(kind())}</box>}</Show>
        <text flexShrink={1} minWidth={0} fg={!props.legend && item.icon ? symbol(item.icon) : ink().base}>{item.value}</text>
      </box>
    </box>
  )}</For>
}

export function WorktreeDetails(props: PaneProps & { readonly row: HomeRepoSelectableRow; readonly preview: boolean }) {
  const { ink, mark, muted } = paneColors(props)
  const detail = createMemo(() => worktreeDetail(props.row, props.preview))
  const wt = createMemo(() => props.row.kind === "worktree" ? props.row.worktree : undefined)
  const age = createMemo(() => {
    const time = wt()?.commitTime
    return time === undefined || props.preview ? undefined : commitAge(time, Date.now())
  })
  const hiddenChanges = () => (wt()?.dirtyCount ?? 0) - (wt()?.changes?.length ?? 0)
  const changes = createMemo(() => !props.preview && !wt()?.missing && wt()?.dirtyCount && props.width >= 38
    ? worktreeColors(props.theme, props.context.themeMode, "changes") : undefined)
  const accent = createMemo(() => calibrateColor(worktreeColors(props.theme, props.context.themeMode, "selection").fg, props.theme, props.context.themeMode))
  const fieldsWidth = () => Math.max(1, props.width - 4)
  const rule = () => <text height={1} flexShrink={0} wrapMode="none" truncate fg={props.theme.border?.base ?? muted()}>{"─".repeat(fieldsWidth())}</text>
  const statusColor = () => props.preview ? muted() : props.row.kind === "stale" || wt()?.missing ? ink().feedback.error.base
    : wt()?.dirtyCount ? ink().feedback.warning.base : wt()?.dirtyCount === 0 ? ink().feedback.success.base : muted()
  let scroll: ScrollBoxRenderable | undefined
  createEffect(on(() => props.row.id, () => scroll?.scrollTo(0)))
  return <scrollbox ref={(box) => { scroll = box; props.scrollRef(box) }} width={props.width} height={props.height} flexShrink={0}
    scrollX={false} contentOptions={{ flexDirection: "column", paddingLeft: 1, paddingRight: 1 }}>
    <box flexDirection="row" width="100%" flexShrink={0}>
      {mark("repo")}
      <text marginLeft={1} flexGrow={1} flexShrink={1} minWidth={0} truncate wrapMode="none" fg={muted()}>{detail().repository}</text>
      <Show when={changes()} fallback={<text marginLeft={1} flexShrink={0} fg={statusColor()}>{detail().status}</text>}>
        {chip => <box flexDirection="row" flexShrink={0} marginLeft={1} paddingLeft={1} paddingRight={1} backgroundColor={chip().bg}>
          <WorktreeIcon kind="file-diff" renderer={props.context.renderer} mode={props.context.themeMode} fg={chip().fg} bg={chip().bg} />
          <text marginLeft={1} fg={chip().fg} attributes={1}>{detail().status}</text>
        </box>}
      </Show>
    </box>
    <text flexShrink={0} attributes={1} fg={accent()}>{rowPrimaryLabel(props.row)}</text>
    <text flexShrink={0} wrapMode="char" fg={muted()}>{rowSecondaryLine(props.row).path}</text>
    <Show when={props.row.kind === "stale"}><text flexShrink={0} fg={ink().feedback.error.base}>Recorded target no longer matches a live checkout.</text></Show>
    <Show when={detail().comparison.length}>
      {rule()}
      <Fields context={props.context} width={fieldsWidth()} theme={props.theme} items={detail().comparison} />
    </Show>
    <Show when={wt()?.headOid}>{(oid) => <>
      {rule()}
      <box flexDirection="row" width="100%" flexShrink={0}>
        {mark("commit")}
        <text marginLeft={1} fg={muted()}>HEAD </text>
        <text flexGrow={1} attributes={1} fg={accent()}>{oid().slice(0, 7)}</text>
        <Show when={age()}>{(label) =>
          <text flexShrink={0} fg={muted()}>{label()}</text>
        }</Show>
      </box>
      <Show when={!props.preview && wt()?.commitSubject}>{(subject) => <text flexShrink={0} fg={ink().base}>{subject()}</text>}</Show>
    </>}</Show>
    <Show when={!props.preview && wt()?.dirtyCount}>
      {rule()}
      <text flexShrink={0} fg={muted()}>Uncommitted files</text>
      <For each={wt()?.changes} fallback={<text fg={muted()}>File list unavailable</text>}>{(change) => (
        <box flexDirection="row" width="100%" flexShrink={0}>
          <text width={Math.min(12, Math.floor(fieldsWidth() / 3))} flexShrink={0} fg={change.status === "??" ? ink().feedback.success.base : ink().feedback.warning.base}>{changeLabel(change.status)}</text>
          <text marginLeft={1} minWidth={0} flexShrink={1} wrapMode="char" fg={ink().base}>{change.from ? `${change.from} → ${change.path}` : change.path}</text>
        </box>
      )}</For>
      <Show when={wt()?.changes?.length && hiddenChanges() > 0}>
        <text fg={muted()}>{`+${hiddenChanges()} more`}</text>
      </Show>
    </Show>
    {rule()}
    <Fields context={props.context} width={fieldsWidth()} theme={props.theme} items={detail().assignments} />
  </scrollbox>
}

export function WorktreeLegend(props: PaneProps & { readonly onClose: () => void }) {
  return <box width={props.width} height={props.height} flexDirection="column" flexShrink={0}>
    <box flexDirection="row" width="100%" flexShrink={0}>
      <text flexGrow={1} fg={props.theme.text.base} attributes={1}>Worktrees legend</text>
      <IconButton kind="close" renderer={props.context.renderer} theme={props.theme} mode={props.context.themeMode}
        idle={detailChipColors(props.theme, props.context.themeMode, "close")}
        hover={detailChipColors(props.theme, props.context.themeMode, "error")} onPress={props.onClose} />
    </box>
    <scrollbox ref={(box) => props.scrollRef(box)} width="100%" flexGrow={1} minHeight={0} scrollX={false}
      contentOptions={{ flexDirection: "column" }}>
      <Fields context={props.context} width={props.width - 2} theme={props.theme} items={worktreeLegend} legend />
    </scrollbox>
    <KeyHints context={props.context} theme={props.theme} width={props.width} exit="back" hints={[selectHint("scroll"), pageHint("page")]} />
  </box>
}
