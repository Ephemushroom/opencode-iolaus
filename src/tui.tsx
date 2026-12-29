import { Plugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import { trace } from "./shared/trace"
import { IOLAUS_DAG_RPC } from "./dag/rpc"
import { dagTarget } from "./tui/data"
import { DagComposerStatus } from "./tui/composer-line"
import { DagSidebar } from "./tui/sidebar"
import { openDagDialog, openDagListDialog, openHomeRepoDialog, openProjectsDialog, openTeamDialog } from "./tui/dialogs"
import { useDagAttention } from "./tui/hooks"
import { createSlotPresence } from "./tui/presence"
import { launcherTarget } from "./tui/view"

function DagLauncher(props: { readonly context: Context }) {
  const { context } = props
  const rpc = context.client.rpc(IOLAUS_DAG_RPC)
  useDagAttention(context)
  const inSession = () => context.ui.router.current().type === "session"
  const showFlow = async (sessionID: string) => {
    const target = dagTarget(context, sessionID)
    try {
      const view = await rpc.snapshot({ sessionID }, { location: { directory: target.directory } })
      const active = context.ui.router.current()
      if (active.type !== "session" || active.sessionID !== sessionID) return
      const decision = launcherTarget(view.runs)
      if (decision.kind === "details") openDagDialog(context, sessionID, decision.runID)
      else if (decision.kind === "list") openDagListDialog(context, sessionID)
      else context.ui.toast.show({ variant: "info", title: "Iolaus Flow", message: "No flows in this session" })
    } catch (error) {
      context.ui.toast.show({ variant: "error", title: "Iolaus Flow", message: error instanceof Error ? error.message : String(error) })
    }
  }
  const panels = [
    { id: "iolaus.dag.show", title: "Flow details", bind: "<leader>d", open: showFlow },
    { id: "iolaus.dag.list", title: "All flows", bind: false, open: (id: string) => openDagListDialog(context, id) },
    { id: "iolaus.team.show", title: "Team dashboard", bind: false, open: (id: string) => openTeamDialog(context, id) },
    { id: "iolaus.projects.show", title: "Projects", bind: false, open: (id: string) => openProjectsDialog(context, id) },
    { id: "iolaus.homerepo.show", title: "Worktrees", bind: "<leader>h", open: (id: string) => openHomeRepoDialog(context, id) },
  ] as const
  context.keymap.layer(() => ({
    mode: "global",
    commands: [
      { id: "iolaus.show", title: "Iolaus", group: "Panels", bind: false, palette: true, enabled: inSession,
        run: async () => {
          const route = context.ui.router.current()
          if (route.type !== "session") return
          const choice = await context.ui.dialog.select({
            title: "Iolaus", placeholder: "Open a panel",
            options: panels.map(({ id, title }) => ({ title, value: id, description: context.keymap.shortcuts(id).find(Boolean) })),
          })
          const active = context.ui.router.current()
          if (!choice || active.type !== "session" || active.sessionID !== route.sessionID) return
          await panels.find(panel => panel.id === choice)?.open(route.sessionID)
        },
      },
      ...panels.map(({ id, title, bind, open }) => ({
        id, title: `Iolaus: ${title}`, group: "Iolaus", bind, enabled: inSession,
        run: () => {
          const route = context.ui.router.current()
          if (route.type === "session") return open(route.sessionID)
        },
      })),
    ],
  }))
  return null
}

export default Plugin.define({
  id: "iolaus.tui",
  setup(context) {
    trace("iolaus.tui.loaded", { host: context.app.version })
    const presence = createSlotPresence()
    const unregisterLauncher = context.ui.slot({ append: "app", render: () => <DagLauncher context={context} /> })
    const unregisterSidebar = context.ui.slot({ append: "sidebar.content", render: (props) => <DagSidebar sessionID={props.sessionID} context={context} presence={presence} /> })
    const unregisterStatus = context.ui.slot({ append: "session.composer.top", render: (props) => <DagComposerStatus sessionID={props.sessionID} context={context} presence={presence} /> })
    return () => { unregisterLauncher(); unregisterSidebar(); unregisterStatus(); trace("iolaus.tui.closed") }
  },
})
