import { Plugin, PluginContextProvider } from "@opencode/plugin/tui"
import { appendFileSync } from "node:fs"
import { DagDialog } from "../../src/tui/dialog"
import { DagListDialog } from "../../src/tui/list"
import { ComposerLine } from "../../src/tui/composer-line"
import type { DagViewRun } from "../../src/tui/view"

export default Plugin.define({ id: "iolaus.qa.native-compat", setup(context) {
  const record = (value: unknown) => appendFileSync(process.env.IOLAUS_COMPAT_RECEIPT!, `${JSON.stringify(value)}\n`)
  const nodes: DagViewRun["nodes"] = Array.from({ length: 12 }, (_, index) => ({
    id: `node-${index}`, title: `Native card ${index}`, kind: "agent", agent: "quick", model: "openai/gpt-6",
    status: "completed", dependsOn: index ? [`node-${index - 1}`] : [], attempt: 1,
    task: `## TASK_${index}\n\n**Native task** with Chinese \u4e2d\u6587 and emoji \u{1f600}`,
    result: JSON.stringify({ text: `## RESULT_${index}\n\n${Array.from({ length: 40 }, (_, line) => `Result line ${line}`).join("\n\n")}` }),
    sessionID: `child-${index}`, worktree: true, reference: "repo", branch: "feature/native",
  }))
  nodes[1] = { ...nodes[1], kind: "gate", status: "waiting_approval", prompt: "Approve **native** compatibility?", sessionID: undefined }
  nodes[2] = { ...nodes[2], status: "waiting_input", question: { id: "question", text: "Which color?", phase: "awaiting_answer", createdAt: 1 } }
  nodes[3] = { ...nodes[3], status: "running", hostPrompts: [{ kind: "permission", id: "permission", sessionID: "child-3", directory: context.location?.directory ?? "/project", action: "shell", resources: ["echo test"] }] }
  const run: DagViewRun = { runID: "compat", name: "Native Compatibility", generation: 1, status: "paused", nodes, createdAt: Date.now() - 30000, updatedAt: Date.now() }
  const runs = Array.from({ length: 24 }, (_, index) => ({ ...run, runID: index ? `history-${index}` : run.runID, name: index ? `History ${index}` : run.name, status: index ? "completed" : run.status, observed: index % 2 === 1 }))
  const rpc = {
    snapshot: async () => ({ runs, total: 25 }),
    list: async (input: { cursor?: unknown }) => { record({ list: Boolean(input.cursor) }); return { runs: input.cursor ? [{ ...run, runID: "older", name: "Older loaded", status: "completed" }] : runs, total: 25, ...(input.cursor ? {} : { nextCursor: { runID: "last", updatedAt: 1 } }) } },
    action: async (input: unknown) => { record({ action: input }); return { runs, total: 25 } },
    events: { on: () => () => {} },
  }
  const adapted = new Proxy(context, { get(target, property) {
    if (property === "client") return new Proxy(target.client, { get(client, key) { return key === "rpc" ? () => rpc : Reflect.get(client, key) } })
    if (property === "ui") return { ...target.ui,
      dialog: { ...target.ui.dialog, show: (render: () => import("solid-js").JSX.Element) => target.ui.dialog.show(() => <PluginContextProvider value={adapted}>{render()}</PluginContextProvider>) },
      router: { ...target.ui.router, current: () => ({ type: "session", sessionID: "owner" }), navigate: async (route: unknown) => { record({ navigate: route }) } },
    }
    return Reflect.get(target, property)
  } })
  const open = (nodeID?: string) => context.ui.dialog.show(() => <PluginContextProvider value={adapted}>
    <DagDialog sessionID="owner" runID="compat" nodeID={nodeID} onBack={list} />
  </PluginContextProvider>)
  const list = () => context.ui.dialog.show(() => <PluginContextProvider value={adapted}>
    <DagListDialog sessionID="owner" onOpenRun={() => open()} />
  </PluginContextProvider>)
  context.keymap.layer(() => ({ commands: [
    { bind: "f6", run: () => open() }, { bind: "f7", run: list },
  ] }))
  context.ui.slot({ append: "home.footer", render: () => <ComposerLine run={run} context={adapted} theme={context.theme} now={Date.now()} width={context.renderer.width - 4} onOpen={() => open()} /> })
  record({ loaded: context.app.version, nativeScene: Boolean(context.renderer.nativeScene) })
} })
