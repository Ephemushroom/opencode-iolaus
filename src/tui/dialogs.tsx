import type { Context } from "@opencode/plugin/tui/context"
import { trace } from "../shared/trace"
import { DagDialog } from "./dialog"
import { HomeRepoDialog } from "./homerepo"
import type { HomeRepoFilter } from "./homerepo-view"
import { DagListDialog } from "./list"
import { ProjectsDialog } from "./projects"
import type { ProjectFilter } from "./projects-view"
import { TeamDialog } from "./team"
import type { TeamTaskFilter } from "./team-view"
import type { RunListFilter } from "./view"

export interface OpenDagListOptions {
  readonly selectedRunID?: string
  readonly filter?: RunListFilter
  readonly pageCount?: number
}

export interface OpenDagDialogOptions {
  readonly listFilter?: RunListFilter
  readonly listPageCount?: number
  readonly backLabel?: string
  readonly backAction?: string
  readonly onBack?: () => void
}

export interface OpenTeamOptions {
  readonly filter?: TeamTaskFilter
  readonly selectedRunID?: string
  readonly member?: string
}

export interface OpenProjectsOptions {
  readonly filter?: ProjectFilter
  readonly selectedID?: string
  readonly details?: boolean
}

export function openProjectsDialog(context: Context, sessionID: string, options?: OpenProjectsOptions) {
  trace("iolaus.tui.projects.open", { sessionID, filter: options?.filter ?? "all", selectedID: options?.selectedID })
  context.ui.dialog.show(() => (
    <ProjectsDialog
      sessionID={sessionID}
      initialFilter={options?.filter}
      initialSelectedID={options?.selectedID}
      initialDetails={options?.details}
    />
  ))
}

export function openTeamDialog(context: Context, sessionID: string, options?: OpenTeamOptions) {
  trace("iolaus.tui.team.open", { sessionID, filter: options?.filter ?? "all", selectedRunID: options?.selectedRunID })
  context.ui.dialog.show(() => (
    <TeamDialog
      sessionID={sessionID}
      initialFilter={options?.filter}
      initialSelectedRunID={options?.selectedRunID}
      initialMember={options?.member}
      onOpenRun={(runID, filter, member) => openDagDialog(context, sessionID, runID, undefined, {
        backLabel: "Team",
        backAction: "team",
        onBack: () => {
          const route = context.ui.router.current()
          if (route.type !== "session" || route.sessionID !== sessionID) return
          openTeamDialog(context, sessionID, { filter, selectedRunID: runID, member })
        },
      })}
    />
  ))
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
      onTeam={options?.backAction === "team" ? undefined : () => openTeamDialog(context, sessionID, { selectedRunID: runID })}
      onBack={() => {
        trace("iolaus.tui.dialog.back", { sessionID, runID })
        if (options?.onBack) {
          options.onBack()
          return
        }
        openDagListDialog(context, sessionID, { selectedRunID: runID, filter: options?.listFilter, pageCount: options?.listPageCount })
      }}
      backLabel={options?.backLabel}
      backAction={options?.backAction}
    />
  ))
}
