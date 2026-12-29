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
  context.keymap.layer(() => ({
    mode: "global",
    commands: [
      { id: "iolaus.dag.show", title: "Iolaus Flow: show details", group: "Iolaus", bind: "<leader>d", palette: true,
        enabled: () => context.ui.router.current().type === "session",
        run: async () => {
          const route = context.ui.router.current()
          if (route.type !== "session") return
          const target = dagTarget(context, route.sessionID)
          try {
            const view = await rpc.snapshot({ sessionID: target.sessionID }, { location: { directory: target.directory } })
            const active = context.ui.router.current()
            if (active.type !== "session" || active.sessionID !== target.sessionID) return
            const decision = launcherTarget(view.runs)
            if (decision.kind === "details") openDagDialog(context, target.sessionID, decision.runID)
            else if (decision.kind === "list") openDagListDialog(context, target.sessionID)
            else context.ui.toast.show({ variant: "info", title: "Iolaus Flow", message: "No flows in this session" })
          } catch (error) {
            context.ui.toast.show({ variant: "error", title: "Iolaus Flow", message: error instanceof Error ? error.message : String(error) })
          }
        },
      },
      { id: "iolaus.dag.list", title: "Iolaus Flow: all flows", group: "Iolaus", bind: false, palette: true,
        enabled: () => context.ui.router.current().type === "session",
        run: () => {
          const route = context.ui.router.current()
          if (route.type !== "session") return
          openDagListDialog(context, route.sessionID)
        },
      },
      { id: "iolaus.homerepo.show", title: "Iolaus Home Repo: worktrees", group: "Iolaus", bind: "<leader>h", palette: true,
        enabled: () => context.ui.router.current().type === "session",
        run: () => {
          const route = context.ui.router.current()
          if (route.type !== "session") return
          openHomeRepoDialog(context, route.sessionID)
        },
      },
      { id: "iolaus.team.show", title: "Iolaus Team: dashboard", group: "Iolaus", bind: false, palette: true,
        enabled: () => context.ui.router.current().type === "session",
        run: () => {
          const route = context.ui.router.current()
          if (route.type !== "session") return
          openTeamDialog(context, route.sessionID)
        },
      },
      { id: "iolaus.projects.show", title: "Iolaus Projects: workspace projects", group: "Iolaus", bind: false, palette: true,
        enabled: () => context.ui.router.current().type === "session",
        run: () => {
          const route = context.ui.router.current()
          if (route.type !== "session") return
          openProjectsDialog(context, route.sessionID)
        },
      },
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
