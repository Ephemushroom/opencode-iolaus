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
import { command, reads } from "./projects/command"
import { sanitizeProjectText } from "./tui/projects-view"

function DagLauncher(props: { readonly context: Context }) {
  const { context } = props
  const rpc = context.client.rpc(IOLAUS_DAG_RPC)
  useDagAttention(context)
  const inSession = () => context.ui.router.current().type === "session"
  context.keymap.layer(() => ({
    mode: "global", priority: 10,
    commands: [{ id: "iolaus.project", title: "Iolaus Projects · list, join or switch", bind: false,
      slash: { name: "project", arguments: true },
      run: async (input) => {
        const route = context.ui.router.current()
        const notify = (variant: "info" | "error", message: string) => context.ui.toast.show({ variant, title: "Projects", message: sanitizeProjectText(message) })
        if (route.type !== "session") return notify("error", "Open a session first")
        const { sessionID } = route
        const { directory } = dagTarget(context, sessionID)
        const current = () => {
          const active = context.ui.router.current()
          return active.type === "session" && active.sessionID === sessionID && dagTarget(context, sessionID).directory === directory
        }
        try {
          const args = input?.trim()
          if (!args || args === "list" || args === "join") return openProjectsDialog(context, sessionID, { filter: args === "join" ? "open" : "all" })
          const request = command(sessionID, `/project ${input}`)
          const view = await rpc.projects(request, { location: { directory } })
          if (!current()) return
          if (view.error) return notify("error", view.error)
          const { action, id } = request
          if (reads.has(action)) return openProjectsDialog(context, sessionID, { selectedID: id ?? view.joined ?? view.inferred ?? view.focus, details: true })
          if ((action === "join" || action === "new") && view.joined !== id) return notify("info", "Project state changed; check current selection")
          notify("info", action === "join" ? `Joined ${id}` : action === "leave" ? "Left project" : `${action} ${id ?? ""} completed`)
        } catch (error) {
          if (current()) notify("error", error instanceof Error ? error.message : String(error))
        }
      },
    }],
  }))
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
    commands: panels.map(({ id, title, bind, open }) => ({
      id, title, group: "Iolaus", bind, palette: true as const, enabled: inSession,
      run: () => {
        const route = context.ui.router.current()
        if (route.type === "session") return open(route.sessionID)
      },
    })),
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
