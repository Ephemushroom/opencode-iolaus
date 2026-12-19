import { expect, mock, test } from "bun:test"
import { createIolausRpcClient } from "../gui/rpc"
import { createIolausController } from "../gui/state"
import type { HomeRepoView } from "../gui/types"

const scope = { server: "a", directory: "/home", sessionId: "ses_1" }
const path = `/Users/example/${"nested/".repeat(30)}checkout`
const binding = { scopeKind: "task", scopeKey: "long".repeat(80), boundPath: path, branch: "topic", worktreeGitDir: ".git", stale: false } as const
const repo = { commonDir: "A", mainRoot: "/a", containerDir: "/a-wt", staleBindings: [] }
const view: HomeRepoView = {
  homeRoot: scope.directory, isHomeRepo: true, syncStatus: "ok", observedAt: 1,
  repositories: [
    { ...repo, staleBindings: [{ ...binding, stale: true }], worktrees: [{
      role: "linked", path, dirtyCount: 1, bindings: [binding], claims: [],
      changes: [{ status: "R", from: `${path}/old`, path: `${path}/new` }],
    }] },
    { ...repo, commonDir: "B", mainRoot: "/b", worktrees: [{ role: "main", path: "/b", bindings: [], claims: [] }] },
  ],
}

// Desktop supplies @opencode/ui at runtime. Capture the node tree and invoke its actual handlers.
interface Node {
  kind: string
  props: Record<string, unknown> & { onPress?: () => void; onChange?: (e: { value: string }) => void }
  children: Node[]
}
function nodes(node: Node): Node[] {
  return [node, ...node.children.flatMap(nodes)]
}
function keyed(node: Node, key: string) {
  const found = nodes(node).find((item) => item.props.key === key)
  if (!found) throw new Error(`Missing ${key}`)
  return found
}

test("Worktrees controls preserve hidden groups across filters, refresh and details, isolated by scope", async () => {
  mock.module("@opencode/ui", () => ({ default: new Proxy({}, {
    get: (_, kind) => (first: string | object, second: object | Node[] = []) => ({
      kind, props: typeof first === "string" ? { ...second, text: first } : first,
      children: Array.isArray(second) ? second.filter(Boolean) : [],
    }),
  }) }))
  const component = (name: string) => import(`../gui/components/${name}.ts`)
  const { renderWorktreesContent } = await component("worktrees")
  const { renderWorktreeDetailDialog } = await component("worktree-dialog")
  const controller = createIolausController({
    rpc: createIolausRpcClient({ IsLive: () => true, RpcAsync: async () => ({ ok: true, status: 200, text: "", json: view }) }),
    onChange() {}, isServerLive: () => true,
  })
  const state = controller.getScope(scope)
  const t = (key: string) => key
  const panel = (): Node => renderWorktreesContent(scope, state, { controller, t })
  await controller.refreshHomeRepo(scope)
  keyed(panel(), "worktrees:collapse-all").props.onPress!()
  expect(nodes(panel()).some((n) => n.props.text === "⚠ 2")).toBe(true)
  expect(nodes(panel()).some((n) => String(n.props.key).startsWith("wt:"))).toBe(false)
  keyed(panel(), "worktrees:filter").props.onChange!({ value: "warnings" })
  keyed(panel(), "worktrees:expand-all").props.onPress!()
  keyed(panel(), "worktrees:filter").props.onChange!({ value: "all" })
  await controller.refreshHomeRepo(scope, { force: true })
  expect([...state.collapsedWorktreeRepos]).toEqual(["B"])
  for (const change of [{ server: "b" }, { sessionId: "ses_2" }, { directory: "/other" }]) {
    expect(controller.getScope({ ...scope, ...change }).collapsedWorktreeRepos.size).toBe(0)
  }

  for (const id of [`wt:A:${path}`, `stale:A:task:${binding.scopeKey}`, "gone"]) {
    if (id === "gone") controller.openWorktreeModal(scope, id)
    else keyed(panel(), id).props.onPress!()
    const dialog: Node = renderWorktreeDetailDialog(controller, t, String)
    expect(dialog.props.h).toBe("full")
    const [header, body, footer] = dialog.children
    expect(header.props.shrink).toBe(false)
    expect(footer.props.shrink).toBe(false)
    expect(body.props).toMatchObject({ scrollY: true, minH: 0, grow: 1, shrink: true })
    const text = nodes(body).map((n) => String(n.props.text).replaceAll("\u200b", ""))
    if (id === "gone") expect(text).toContain("worktrees.empty")
    else {
      expect(text).toContain(path)
      expect(text).toContain(`task:${binding.scopeKey}`)
      if (id.startsWith("wt:")) expect(text).toContain(`${path}/old → ${path}/new`)
      else expect(text.filter((s) => s === "worktrees.staleBinding")).toHaveLength(1)
    }
    keyed(footer, "worktree:close").props.onPress!()
    expect(controller.getWorktreeModal().open).toBe(false)
    expect([...state.collapsedWorktreeRepos]).toEqual(["B"])
  }
  keyed(panel(), "worktrees:toggle:B").props.onPress!()
  expect(keyed(panel(), "wt:B:/b")).toBeDefined()
  controller.dispose()
})
