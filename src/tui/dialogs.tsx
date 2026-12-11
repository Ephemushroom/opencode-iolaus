import type { Context } from "@opencode/plugin/tui/context"
import { trace } from "../shared/trace"
import { DagDialog } from "./dialog"
import { HomeRepoDialog } from "./homerepo"
import type { HomeRepoFilter } from "./homerepo-view"
import { DagListDialog } from "./list"
import type { RunListFilter } from "./view"

export interface OpenDagListOptions {
  readonly selectedRunID?: string
  readonly filter?: RunListFilter
  readonly pageCount?: number
}

export interface OpenDagDialogOptions {
  readonly listFilter?: RunListFilter
  readonly listPageCount?: number
}

export interface OpenHomeRepoOptions {
  readonly filter?: HomeRepoFilter
  readonly selectedID?: string
}

export function openHomeRepoDialog(context: Context, sessionID: string, options?: OpenHomeRepoOptions) {
  trace("iolaus.tui.homerepo.open", { sessionID, filter: options?.filter ?? "all", selectedID: options?.selectedID })
  context.ui.dialog.show(() => (
    <HomeRepoDialog
      sessionID={sessionID}
      initialFilter={options?.filter}
      initialSelectedID={options?.selectedID}
    />
  ))
}

export function openDagListDialog(context: Context, sessionID: string, options?: OpenDagListOptions) {
  trace("iolaus.tui.list.open", { sessionID, filter: options?.filter ?? "all", selectedRunID: options?.selectedRunID })
  context.ui.dialog.show(() => (
    <DagListDialog
      sessionID={sessionID}
      initialFilter={options?.filter}
      initialSelectedRunID={options?.selectedRunID}
      initialPageCount={options?.pageCount}
      onOpenRun={(runID, filter, pageCount) => openDagDialog(context, sessionID, runID, undefined, { listFilter: filter, listPageCount: pageCount })}
    />
  ))
}

export function openDagDialog(
  context: Context,
  sessionID: string,
  runID: string,
  nodeID?: string,
  options?: OpenDagDialogOptions,
) {
  trace("iolaus.tui.dialog.open", { sessionID, runID, nodeID })
  context.ui.dialog.show(() => (
    <DagDialog
      sessionID={sessionID}
      runID={runID}
      nodeID={nodeID}
      onBack={() => {
        trace("iolaus.tui.dialog.back", { sessionID, runID })
        openDagListDialog(context, sessionID, { selectedRunID: runID, filter: options?.listFilter, pageCount: options?.listPageCount })
      }}
    />
  ))
}
