import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import type { Context } from "@opencode/plugin/tui/context"
import { ImageRenderable, RGBA, measureEditText, type Renderable } from "@opentui/core"
import { createTestRenderer, MouseButtons, setRendererCapabilities } from "@opentui/core/testing"
import { render } from "@opentui/solid"
import { Show, createMemo, createSignal } from "solid-js"
import type { HomeRepoView } from "../../src/dag/rpc"
import type { DialogActions } from "../../src/tui/dialog-actions"
import { HomeRepoDialog } from "../../src/tui/homerepo"
import { detailLayout } from "../../src/tui/layout"
import { HomeRepoEntry } from "../../src/tui/list-chrome"
import { NodeDetails } from "../../src/tui/node-details"
import { ProjectsDialog } from "../../src/tui/projects"
import { contrastRatio, relativeLuminance, type DagViewNode, type DagViewRun, type ThemeMode } from "../../src/tui/view"

for (const key of ["TMUX", "STY", "TERM_PROGRAM", "WEZTERM_EXECUTABLE", "KITTY_WINDOW_ID", "GHOSTTY_RESOURCES_DIR"]) delete process.env[key]
const setup = await createTestRenderer({ width: 160, height: 34 })
const { renderer } = setup
const [mode, setMode] = createSignal<ThemeMode>("dark")
const [width, setWidth] = createSignal(120)
const [scene, setScene] = createSignal<"dialog" | "entry" | "details" | "projects">("dialog")
const [projectsMount, setProjectsMount] = createSignal<{ key: number; initialSelectedID?: string }>({ key: 0 })
const [detailNode, setDetailNode] = createSignal<DagViewNode>({
  id: "work", title: "Worktree task", kind: "agent", agent: "deep-low", model: "openai/gpt-6-astra",
  status: "completed", attempt: 1, dependsOn: [], directory: "/repos/api-wt/work", worktree: true, branch: "iolaus/r1-work",
  createdFromRef: "origin/main", createdFromOid: "afd39bc1234567890",
})

const theme = createMemo(() => ({
  background: {
    base: RGBA.fromHex(mode() === "dark" ? "#121212" : "#ffffff"),
    raised: { base: RGBA.fromHex(mode() === "dark" ? "#1c1c20" : "#f0f0f2"), high: RGBA.fromHex(mode() === "dark" ? "#26262c" : "#e5e5e8") },
  },
  border: { base: RGBA.fromHex(mode() === "dark" ? "#3a3a42" : "#cccccc") },
  markdown: Object.fromEntries(["strong", "emphasis", "code", "linkText", "link", "heading", "listItem", "blockQuote"].map((k) => [k, RGBA.fromHex("#888888")])),
  syntax: Object.fromEntries(["comment", "string", "number", "keyword", "function", "variable", "type", "operator", "punctuation"].map((k) => [k, RGBA.fromHex("#888888")])),
  text: {
    base: RGBA.fromHex(mode() === "dark" ? "#eeeeee" : "#202020"),
    muted: RGBA.fromHex(mode() === "dark" ? "#aaaaaa" : "#666666"),
    faint: RGBA.fromHex(mode() === "dark" ? "#777777" : "#888888"),
    action: { primary: { base: RGBA.fromHex("#5588cc") } },
    feedback: {
      success: { base: RGBA.fromHex("#339966") },
      warning: { base: RGBA.fromHex("#bb9922") },
      error: { base: RGBA.fromHex("#dd4444") },
      info: { base: RGBA.fromHex("#4499cc") },
    },
  },
}))

const sidebarTheme = () => {
  const panel = RGBA.fromHex(mode() === "dark" ? "#141414" : "#f2f2f2")
  return {
    ...theme(),
    text: { ...theme().text, muted: RGBA.fromHex(mode() === "dark" ? "#aaaaaa" : "#808080") },
    background: { base: panel, raised: { base: panel, high: RGBA.fromHex(mode() === "dark" ? "#202020" : "#ffffff") } },
  }
}

const initialView: HomeRepoView = {
  homeRoot: "/repos/home",
  isHomeRepo: true,
  syncStatus: "ok",
  observedAt: 1000,
  repositories: [
    {
      alias: "api",
      commonDir: "/repos/api/.git",
      mainRoot: "/repos/api",
      containerDir: "/repos/api-wt",
      prodBranch: "main",
      mainBranch: "main",
      mainOffProd: false,
      mainDirtyCount: 0,
      colocatedJj: true, worktrunkReady: true, tags: ["backend"],
      worktrees: [
        { path: "/repos/api", role: "main", branch: "main", headOid: "1111111aaaa", dirtyCount: 0, bindings: [], claims: [] },
        {
          path: "/repos/api-wt/live", role: "linked", branch: "task/live", headOid: "2222222bbbb", dirtyCount: 0, mergedInProd: false,
          worktreeSet: "live", ahead: 2, behind: 1, commitSubject: "Refresh API", commitTime: Date.now() - 120000,
          bindings: [{ scopeKind: "task", scopeKey: "live", boundPath: "/repos/api-wt/live", branch: "task/live", worktreeGitDir: "/repos/api/.git/worktrees/live", stale: false }],
          claims: [{ plan: "deploy", status: "active", homeRoot: "/repos/home" }],
        },
      ],
      staleBindings: [
        { scopeKind: "plan", scopeKey: "old-plan", boundPath: "/repos/api-wt/gone", branch: "iolaus/old-plan", worktreeGitDir: "/repos/api/.git/worktrees/gone", stale: true },
      ],
    },
    {
      alias: "web",
      commonDir: "/repos/web/.git",
      mainRoot: "/repos/web",
      containerDir: "/repos/web-wt",
      prodBranch: "main",
      mainBranch: "feat/tmp",
      mainOffProd: true,
      mainDirtyCount: 2,
      worktrees: [
        { path: "/repos/web", role: "main", branch: "feat/tmp", headOid: "3333333cccc", dirtyCount: 2, bindings: [], claims: [],
          ahead: 751, behind: 194, mergedInProd: false,
          changes: [{ status: "R ", from: "before.ts", path: "after.ts" }, { status: "??", path: "new.ts" }] },
        { path: "/repos/outside/det", role: "linked", detached: true, headOid: "deadbeef999", outsideContainer: true, dirtyCount: 0, bindings: [], claims: [] },
      ],
      staleBindings: [],
    },
  ],
}

let currentView: HomeRepoView = structuredClone(initialView)
const pendingPreview = Promise.withResolvers<HomeRepoView>()
let healthRequests = 0
let pendingRefresh: ReturnType<typeof Promise.withResolvers<HomeRepoView>> | undefined
const unbindCalls: unknown[] = []
const toasts: { variant: string; title: string; message: string }[] = []
let closedCount = 0
let entryClicks = 0

type RegisteredCommand = { id?: string; bind: string; enabled?: () => boolean; run: () => unknown }
let activeLayer: (() => { enabled?: boolean; commands: RegisteredCommand[] }) | undefined

const projectID = "studio-230-model-alignment"
const projectTitle = "Studio 2.3.0 · 图片与视频单模型接入"
const projectTargets = ["cloudflare", "zoombo-studio"].map((reference, i) => ({
  reference, branch: `feat/${projectID}`, directory: `~/Programme/${reference}-wt/${projectID}`,
  stale: false, dirty: i ? 106 : 140, head: i ? "4ea89c0" : "01aeba0",
}))
const projectView = { joined: projectID, focus: projectID, writable: true, items: [{
  id: projectID, title: projectTitle, closed: false, branch: `feat/${projectID}`, sessions: 1, flows: 0, verification: "unknown",
  targets: projectTargets, revision: "be8d6d4af113", plans: [], tasks: [], blockers: projectTargets.map(t => `${t.reference}: ${t.dirty} local changes`),
  context: `# ${projectTitle}\n\n**进展** 核对 [[work/tasks/T-005|双仓差异]]。\n\n## 目标与范围\n\n- 测试 \`/generate\` 与交付记录。`,
}] }

let projectHandler: (input: Record<string, unknown>, opts?: unknown) => Promise<unknown> = async () => projectView
const projectCalls: Array<{ input: Record<string, unknown>; opts?: unknown }> = []

const context = {
  renderer,
  get themeMode() { return mode() },
  get theme() { return { ...theme(), surface: () => theme() } },
  location: { directory: "/repos/home" },
  data: {
    session: { get: () => ({ location: { directory: "/repos/home" } }) },
    location: { default: () => ({ directory: "/repos/home" }) },
  },
  client: {
    rpc: () => ({
      projects: async (input: Record<string, unknown>, opts?: unknown) => {
        projectCalls.push({ input, opts })
        return projectHandler(input, opts)
      },
      events: { on: () => () => {} },
      homeRepo: async (input: { preview?: boolean }) => {
        if (input.preview) return pendingPreview.promise
        healthRequests++
        if (pendingRefresh) return pendingRefresh.promise
        return currentView
      },
      homeRepoUnbind: async (input: { commonDir: string; scopeKind: string; scopeKey: string; expectedPath: string; expectedBranch: string }) => {
        unbindCalls.push(input)
        currentView = {
          ...currentView,
          repositories: currentView.repositories.map((repo) => repo.commonDir !== input.commonDir ? repo : {
            ...repo,
            worktrees: repo.worktrees.map((wt) => ({
              ...wt,
              bindings: wt.bindings.filter((b) => !(b.scopeKind === input.scopeKind && b.scopeKey === input.scopeKey)),
            })),
            staleBindings: repo.staleBindings.filter((b) => !(b.scopeKind === input.scopeKind && b.scopeKey === input.scopeKey)),
          }),
        }
        return currentView
      },
    }),
  },
  keymap: {
    shortcuts: (id: string) => id === "iolaus.homerepo.show" ? ["", "ctrl+x h"] : [],
    layer: (spec: () => { enabled?: boolean; commands: RegisteredCommand[] }) => { activeLayer = spec },
  },
  ui: {
    router: { current: () => ({ type: "session", sessionID: "ses-1" }) },
    dialog: {
      set: () => {},
      clear: () => { closedCount += 1 },
      show: () => {},
      select: async () => undefined,
    },
    toast: { show: (item: { variant: string; title: string; message: string }) => { toasts.push(item) } },
  },
} as unknown as Context

const detailRun = createMemo<DagViewRun>(() => ({
  runID: "r1", name: "Provenance run", status: "completed", generation: 1, createdAt: 1, updatedAt: 2,
  directory: "/repos/home", nodes: [detailNode()],
}))
const detailActions = {
  waiting: () => false, answerable: () => false, hasPendingPrompt: () => false, retryable: () => false, hasSession: () => false,
  effectiveHostPrompts: () => [],
} as unknown as DialogActions

function runCommand(idOrBind: string) {
  const layer = activeLayer?.()
  assert.ok(layer, "keymap layer should be registered")
  const cmd = layer.commands.find((c) => c.id === idOrBind || c.bind === idOrBind)
  assert.ok(cmd, `command ${idOrBind} must exist`)
  if (cmd.enabled) assert.equal(cmd.enabled(), true, `command ${idOrBind} must be enabled`)
  return cmd.run()
}

const samples: string[] = []
const descendants = (root: Renderable): Renderable[] => root.getChildren().flatMap(child => [child, ...descendants(child)])
const images = () => descendants(renderer.root).filter(node => node instanceof ImageRenderable)
try {
  pendingRefresh = Promise.withResolvers<HomeRepoView>()
  await render(() => (
    <box width={width()} backgroundColor={theme().background.base}>
      <Show when={scene() === "projects" && projectsMount()} keyed>{mount => <ProjectsDialog sessionID="ses-1" initialSelectedID={mount.initialSelectedID} context={context} />}</Show>
      <Show when={scene() === "dialog"}>
        <HomeRepoDialog sessionID="ses-1" context={context} />
      </Show>
      <Show when={scene() === "entry"}>
        <box backgroundColor={sidebarTheme().background.base} flexDirection="column">
          <HomeRepoEntry context={context} theme={sidebarTheme()} references={3} onOpen={() => { entryClicks += 1 }} />
          <text>END</text>
        </box>
      </Show>
      <Show when={scene() === "details"}>
        <NodeDetails
          context={context}
          theme={() => theme() as Context["theme"]}
          run={detailRun}
          current={detailNode}
          selected={() => detailNode().id}
          layout={() => detailLayout(width(), true)}
          contentWidth={width}
          bodyHeight={() => 16}
          detailOpen={() => true}
          activeTab={() => undefined}
          canSwitchTab={() => false}
          frame={() => 0}
          directory={() => "/repos/home"}
          actions={detailActions}
          onClose={() => {}}
          onSelectTab={() => {}}
          ref={() => {}}
        />
      </Show>
    </box>
  ), renderer)

  // 1. HomeRepoDialog across dark/light themes and wide/medium/narrow terminal widths (exercising useWideDialog + onResize)
  await setup.flush()
  assert.match(setup.captureCharFrame(), /All … +Warnings … +Bound …/)
  assert.match(setup.captureCharFrame(), /Loading worktrees/)
  pendingPreview.resolve({ ...currentView, repositories: currentView.repositories.map(repo => ({
    ...repo, mainDirtyCount: undefined, staleBindings: [],
    worktrees: repo.worktrees.map(({ path, role, branch, detached, headOid }) => ({ path, role, branch, detached, headOid, bindings: [], claims: [] })),
  })) })
  await setup.flush()
  assert.match(setup.captureCharFrame(), /All … +Warnings … +Bound … +checking…/)
  assert.match(setup.captureCharFrame(), /Unverified/)
  assert.match(setup.captureCharFrame(), /± +\? +↑ +\? +↓ +\?/)
  assert.doesNotMatch(setup.captureCharFrame(), /No local changes|Same commit|± +\d|▦ live|deploy|old-plan/)
  runCommand("iolaus.homerepo.refresh")
  assert.equal(healthRequests, 1)
  runCommand("iolaus.homerepo.down")
  await setup.flush()
  const selectedPreview = setup.captureCharFrame().split("\n").findIndex(line => /▌ .*task\/live/.test(line))
  assert.ok(selectedPreview > 0)
  const unbind = activeLayer!().commands.find(c => c.id === "iolaus.homerepo.unbind")!
  assert.equal(unbind.enabled!(), false)
  await unbind.run()
  assert.equal(unbindCalls.length, 0)
  setWidth(40)
  setup.resize(42, 34)
  await setup.flush()
  assert.match(setup.captureCharFrame(), /Checking… +r  refresh +Esc  close/)
  pendingRefresh.reject(new Error("health unavailable"))
  await setup.flush()
  assert.match(setup.captureCharFrame(), /Unverified +r  refresh +Esc  close/)
  assert.equal(unbind.enabled!(), false)
  setWidth(150)
  setup.resize(160, 34)
  pendingRefresh = Promise.withResolvers<HomeRepoView>()
  runCommand("iolaus.homerepo.refresh")
  pendingRefresh.resolve(currentView)
  pendingRefresh = undefined
  await setup.flush()
  assert.match(setup.captureCharFrame().split("\n")[selectedPreview], /▌ .*task\/live/)
  assert.equal(unbind.enabled!(), true)
  runCommand("iolaus.homerepo.up")
  for (const nextMode of ["dark", "light"] as const) {
    for (const termWidth of [158, 100, 72, 42]) {
      const tmux = termWidth === 100 || termWidth === 72
      renderer.emit("capabilities", setRendererCapabilities(renderer, { terminal: { name: "unknown" }, multiplexer: tmux ? "tmux" : undefined, kitty_graphics: tmux }))
      setMode(nextMode)
      const expectedWidth = Math.min(termWidth - 2, Math.max(116, termWidth - 8))
      setWidth(expectedWidth)
      setup.resize(termWidth, 34)
      await setup.flush()
      await setup.flush()
      const screen = setup.captureCharFrame()
      const lines = screen.split("\n")
      assert.match(lines[0], /All 5 +Warnings 3 +Bound 2/)
      assert.match(lines[1].trim(), /^─+$/)
      assert.match(screen, /▣  @api 3 ✓  jj ─/)
      assert.doesNotMatch(screen, /◆ ROOT|dirty 2|✓ live|set:live|task:live|claim:deploy/)
      assert.match(screen, /▌ *⌂  main @root/)
      assert.match(screen, /!  feat\/tmp @root.*± 2/)
      assert.match(screen, /├  task\/live.*∞ +▦ +≡ +↑ 2 +↓ 1/)
      assert.equal(lines[0].includes("Hide details"), expectedWidth >= 70)
      assert.equal(lines[4].indexOf("∞"), lines[5].indexOf("∞"), "badge column has one left edge")
      assert.equal(lines[3].indexOf("↑"), lines[4].indexOf("↑"))
      const wideCounts = lines.find(line => line.includes("↑ 751"))!
      assert.equal(wideCounts.indexOf("↑"), lines[4].indexOf("↑"), "one- and three-digit ahead values start in the same column")
      assert.equal(wideCounts.indexOf("↓ 194"), lines[4].indexOf("↓ 1"), "behind never shifts with ahead")
      assert.ok(wideCounts.indexOf("↓ 194") + 5 <= (termWidth >= 100 ? Math.floor((expectedWidth - 2) * 0.62) : expectedWidth - 2))
      assert.match(screen, /▣  @web 2 prod: main/)
      assert.match(screen, /Commits +Unknown/)
      assert.equal(lines[2].includes("No local changes"), termWidth >= 100)
      assert.match(screen, /\/repos\/api/)
      assert.match(screen, /task\/live/)
      assert.match(screen, termWidth === 42 ? /iolau\.\.\.-plan +∞ stale/ : /iolaus\/old-plan +∞ stale/)
      assert.match(screen, /\(detached deadbee\)/)
      assert.doesNotMatch(screen, /\bclean\b|\blinked\b/)
      assert.match(screen, /Esc  close/)
      for (const line of lines) {
        assert.ok(measureEditText(line.trimEnd(), { widthMethod: renderer.widthMethod }) <= expectedWidth,
          `overflow at ${nextMode} width=${expectedWidth}: ${JSON.stringify(line.trimEnd())}`)
      }
      // Verify AA contrast on filter tray tabs and visible text spans
      const spans = setup.captureSpans().lines
      const escape = spans.flatMap(line => line.spans).find(span => span.text.trim() === "Esc")!
      assert.ok(contrastRatio(escape.fg, escape.bg) >= 4.5, `${nextMode} Escape key meets AA`)
      assert.equal(lines.find(line => line.includes("Esc  close"))!.trimEnd().length, expectedWidth - 1)
      for (const label of ["All 5", "Warnings 3", "Bound 2"]) {
        const span = spans[0].spans.find((s) => s.text.includes(label))!
        assert.ok(contrastRatio(span.fg, span.bg) >= 4.5, `${nextMode} filter ${label} meets AA`)
      }
      const selectedLine = spans[3]
      const selectedBg = selectedLine.spans.find((s) => s.text.includes("▌"))!.bg
      assert.ok(selectedBg.toInts()[2] > selectedBg.toInts()[0], "selected rows use a blue tint in both themes")
      assert.notDeepEqual(selectedBg.toInts(), theme().background.base.toInts(), `${nextMode} selected row uses raised backdrop`)
      for (const span of spans.flatMap(line => line.spans)) {
        if (!span.text.replace(/[─│└\s]/g, "")) continue
        assert.ok(contrastRatio(span.fg, span.bg) >= 4.5, `${nextMode} span ${JSON.stringify(span.text)} meets AA`)
      }
      if (termWidth === 158 || termWidth === 72 || termWidth === 42) {
        samples.push(`HOME_REPO_DIALOG ${nextMode} dialogWidth=${expectedWidth}\n${screen}`)
      }
    }
  }

  Object.defineProperty(renderer, "resolution", { configurable: true, get: () => ({ width: renderer.terminalWidth * 20, height: renderer.terminalHeight * 44 }) })
  for (const protocol of ["kitty", "sixel", "tmux", "plain"]) {
    const pixel = protocol === "kitty" || protocol === "sixel"
    renderer.emit("capabilities", setRendererCapabilities(renderer, { multiplexer: protocol === "tmux" ? "tmux" : undefined,
      kitty_graphics: protocol === "kitty" || protocol === "tmux", sixel: protocol === "sixel" }))
    await setup.flush()
    const icons = images()
    if (pixel) {
      assert.ok(icons.filter(icon => icon.width === 2 && icon.height === 1).length >= 14)
      assert.equal(icons.filter(icon => icon.y === 0 && icon.width === 3).length, 2, "two toolbar buttons")
      const change = icons.find(icon => icon.y === 7 && icon.width > 2)
      assert.ok(change && change.width < 5, "FileDiff icon and digit share one tightly fitted capsule")
      assert.doesNotMatch(setup.captureCharFrame(), /▣|⌂|±|»/)
    } else {
      assert.equal(icons.length, 0)
      assert.match(setup.captureCharFrame(), /▌ *⌂  main @root/)
    }
    assert.match(setup.captureCharFrame(), /task\/live.*2 +.*1/)
  }
  runCommand("iolaus.homerepo.legend")
  await setup.flush()
  assert.match(setup.captureCharFrame(), /Worktrees legend/)
  assert.match(setup.captureCharFrame(), /↑  ↓  scroll +Esc  back/)
  assert.doesNotMatch(setup.captureCharFrame(), /d  details|u  unbind|r  refresh/)
  assert.match(setup.captureCharFrame(), /Repository/)
  runCommand("pagedown")
  await setup.flush()
  assert.doesNotMatch(setup.captureCharFrame(), /Repository/)
  runCommand("escape")
  await setup.flush()
  assert.equal(closedCount, 0)
  assert.match(setup.captureCharFrame(), /▌ *⌂  main @root/)

  // 2. Interactive keyboard navigation, filtering, refresh, unbind, empty states
  setMode("dark")
  setWidth(120)
  setup.resize(128, 34)
  await setup.flush()
  await setup.flush()
  // Initially first row (main, no binding) is selected -> u unbind disabled
  assert.equal(activeLayer!().commands.find((c) => c.id === "iolaus.homerepo.unbind")!.enabled!(), false)
  assert.doesNotMatch(setup.captureCharFrame(), /u  unbind/)

  // Navigate down to task/live (bound) -> u unbind enabled
  runCommand("iolaus.homerepo.down")
  await setup.flush()
  assert.equal(activeLayer!().commands.find((c) => c.id === "iolaus.homerepo.unbind")!.enabled!(), true)
  assert.match(setup.captureCharFrame(), /u  unbind/)
  assert.match(setup.captureCharFrame(), /Refresh API/)
  assert.match(setup.captureCharFrame(), /Plan claim +≡ +deploy · active/)
  const hide = setup.captureCharFrame().split("\n")[0].indexOf("Hide details")
  assert.ok(hide > 0)
  await setup.mockMouse.click(hide + 3, 0)
  await setup.flush()
  assert.match(setup.captureCharFrame(), /« Show details/)
  assert.match(setup.captureCharFrame(), /▌  ├  task\/live.*\n +\/repos\/api-wt\/live/)
  assert.doesNotMatch(setup.captureCharFrame(), /Refresh API/)
  const collapsed = setup.captureCharFrame().split("\n")
  const task = collapsed.find(line => line.includes("task/live"))!
  const changed = collapsed.find(line => line.includes("↑ 751"))!
  assert.equal(changed.indexOf("↑"), task.indexOf("↑"))
  assert.equal(changed.indexOf("↓"), task.indexOf("↓"))
  assert.equal(task.indexOf("task/live"), collapsed.find(line => line.includes("/repos/api-wt/live"))!.indexOf("/repos/api-wt/live"))
  assert.ok(task.indexOf("∞") > 80, "collapsed status stays anchored right, not next to the branch")
  samples.push(`HOME_REPO_COLLAPSED dark dialogWidth=120\n${collapsed.slice(0, 13).join("\n")}`)
  runCommand("d")
  await setup.flush()
  assert.match(setup.captureCharFrame(), /Refresh API/)
  const legend = setup.captureCharFrame().split("\n")[0].indexOf("Legend")
  assert.ok(legend > 0)
  await setup.mockMouse.click(legend, 0)
  await setup.flush()
  assert.match(setup.captureCharFrame(), /Worktrees legend/)
  assert.match(setup.captureCharFrame(), /↑  ↓  \/  j  k  scroll +PgUp  PgDn  page +Esc  back/)
  runCommand("escape")
  await setup.flush()
  assert.match(setup.captureCharFrame(), /Refresh API/)

  // Navigate down to stale binding (iolaus/old-plan) and unbind it
  runCommand("iolaus.homerepo.down")
  await setup.flush()
  await runCommand("iolaus.homerepo.unbind")
  await setup.flush()
  assert.equal(unbindCalls.length, 1)
  assert.deepEqual(unbindCalls[0], {
    sessionID: "ses-1",
    commonDir: "/repos/api/.git",
    scopeKind: "plan",
    scopeKey: "old-plan",
    expectedPath: "/repos/api-wt/gone",
    expectedBranch: "iolaus/old-plan",
  })
  assert.equal(toasts.length, 1)
  assert.match(toasts[0].message, /Unbound plan:old-plan/)
  assert.match(setup.captureCharFrame(), /All 4 +Warnings 2 +Bound 1/)
  assert.doesNotMatch(setup.captureCharFrame(), /iolaus\/old-plan/)

  // Cycle filter: all -> warnings -> bound -> all
  runCommand("iolaus.homerepo.filter")
  await setup.flush()
  assert.doesNotMatch(setup.captureCharFrame(), /task\/live/)
  assert.match(setup.captureCharFrame(), /feat\/tmp/)
  runCommand("iolaus.homerepo.filter")
  await setup.flush()
  assert.match(setup.captureCharFrame(), /task\/live/)
  assert.doesNotMatch(setup.captureCharFrame(), /feat\/tmp/)
  // Unbind the remaining live binding so Bound filter becomes empty
  await runCommand("iolaus.homerepo.unbind")
  await setup.flush()
  // task/live still has active claim -> still Bound; switch to empty-claim view via refresh to check filtered empty state
  runCommand("iolaus.homerepo.filter")
  await setup.flush()

  // A linked production checkout retains its identity when assignments overflow.
  currentView = { ...initialView, repositories: [{
    ...initialView.repositories[1], prodBranch: "release",
    worktrees: [initialView.repositories[1].worktrees[0], {
      path: "/repos/web-wt/release", role: "linked", branch: "release", dirtyCount: 19,
      bindings: [{ scopeKind: "task", scopeKey: "cache-refresh", boundPath: "/repos/web-wt/release", branch: "release", worktreeGitDir: "/repos/web/.git/worktrees/release", stale: false }],
      claims: [], ahead: 3,
    }, {
      path: "/repos/web-wt/det", role: "linked", branch: "release", detached: true, bindings: [], claims: [],
    }, {
      path: "/repos/web-wt/long", role: "linked", branch: "feature/" + "升级".repeat(24), dirtyCount: 19,
      worktreeSet: "release-upgrade", bindings: [], claims: [],
    }],
  }] }
  await runCommand("iolaus.homerepo.refresh")
  await setup.flush()
  assert.match(setup.captureCharFrame(), /!  release +∞ +± 19 +↑ 3 +↓ \?/)
  assert.match(setup.captureCharFrame(), /before.ts → after.ts/)
  assert.match(setup.captureCharFrame(), /Untracked +new.ts/)
  const releases = setup.captureSpans().lines.flatMap(line => line.spans).filter(span => span.text.trim() === "release")
  assert.deepEqual(releases.map(span => span.attributes & 1), [1, 0])
  runCommand("iolaus.homerepo.filter")
  runCommand("iolaus.homerepo.filter")
  await setup.flush()
  assert.match(setup.captureCharFrame(), /@web 2 prod: release .*feat\/tmp.*2/)
  runCommand("iolaus.homerepo.filter")
  setWidth(40)
  setup.resize(42, 34)
  await setup.flush()
  assert.match(setup.captureCharFrame(), /!  release .*± 19/)
  assert.match(setup.captureCharFrame(), /!  feat.*升级.*▦ +± 19/)
  runCommand("iolaus.homerepo.up")
  await setup.flush()
  assert.match(setup.captureCharFrame(), /▌ *!  feat\/tmp @root/)
  assert.doesNotMatch(setup.captureCharFrame(), /new\.ts/)
  runCommand("]")
  await setup.flush()
  assert.match(setup.captureCharFrame(), /new\.ts/)
  runCommand("[")
  await setup.flush()
  assert.match(setup.captureCharFrame(), /\/repos\/web/)
  setWidth(120)
  setup.resize(128, 34)
  await setup.flush()
  // Screenshot regression: pills with different digit counts and a binding share the same merge gap.
  currentView = { ...initialView, repositories: [{ ...initialView.repositories[0], staleBindings: [],
    worktrees: [4, 15, 5, 0].map((dirtyCount, i) => ({
      ...initialView.repositories[0].worktrees[1], branch: `topic/${i}`, path: `/repos/api-wt/${i}`,
      ahead: undefined, behind: [2, 3, 48, 1][i], dirtyCount, mergedInProd: true, worktreeSet: undefined,
      bindings: i === 3 ? initialView.repositories[0].worktrees[1].bindings : [], claims: [],
    })),
  }] }
  await runCommand("iolaus.homerepo.refresh")
  Object.defineProperty(renderer, "resolution", { configurable: true, get: () => ({ width: renderer.terminalWidth * 13, height: renderer.terminalHeight * 34 }) })
  for (const protocol of ["kitty", "sixel"]) {
    renderer.emit("capabilities", setRendererCapabilities(renderer, { kitty_graphics: protocol === "kitty", sixel: protocol === "sixel" }))
    await setup.flush()
    const strips = images().filter(icon => icon.y >= 3 && icon.y < 7 && icon.width > 2)
    assert.deepEqual(strips.map(icon => icon.width), [6, 6, 6, 3])
    assert.equal(new Set(strips.map(icon => icon.x)).size, 1)
    for (const strip of strips) {
      await strip.loadPromise
      const { data } = strip.image!.raw()
      const width = strip.image!.width
      assert.equal(width, strip.width * 13)
      const pitch = data.length / (34 * width)
      const occupied = Array.from({ length: width }, (_, x) => Array.from({ length: 34 }, (_, y) =>
        [0, 1, 2].some(channel => Math.abs(data[(y * width + x) * pitch + channel] - data[channel]) > 1)).some(Boolean))
      const gap = occupied.map(value => value ? "#" : " ").join("").trim().match(/ +/g)
      assert.deepEqual(gap, [" ".repeat(7)], `${protocol}: exactly seven background pixels between painted marks`)
    }
    const arrowX = images().find(icon => icon.y === 3 && icon.width === 2 && icon.x > strips[0].x)!.x
    assert.equal(arrowX - strips[0].x, 14, "six columns of ink plus separator and an empty seven-column ahead track")
    strips[0].onError?.(new Error("simulated strip failure"))
    await setup.flush()
    assert.ok(images().some(icon => icon.width === 5 && icon.y === 3), "image error restores the full-width capsule fallback")
    assert.ok(images().some(icon => icon.y === 3 && icon.x === arrowX), "fallback keeps the behind track fixed")
    renderer.emit("capabilities", setRendererCapabilities(renderer, { kitty_graphics: false, sixel: false }))
    await setup.flush()
    const textRows = setup.captureCharFrame().split("\n").slice(3, 7)
    assert.match(textRows[0], /± 4 ⑂/)
    assert.match(textRows[1], /± 15 ⑂/)
    assert.match(textRows[3], /∞ ⑂/)
    assert.ok(textRows.every(line => line.indexOf("↓") === arrowX))
  }
  pendingRefresh = Promise.withResolvers<HomeRepoView>()
  const refreshDone = runCommand("iolaus.homerepo.refresh")
  await setup.flush()
  assert.match(setup.captureCharFrame().split("\n")[0], /refreshing…/)
  pendingRefresh.resolve({
    homeRoot: "/repos/home", isHomeRepo: true, syncStatus: "ok", observedAt: 1500,
    repositories: [{
      alias: "cleanrepo", commonDir: "/repos/c/.git", mainRoot: "/repos/c", containerDir: "/repos/c-wt",
      prodBranch: "main", mainBranch: "main", mainOffProd: false, mainDirtyCount: 0,
      worktrees: [{ path: "/repos/c", role: "main", branch: "main", dirtyCount: 0, bindings: [], claims: [] }],
      staleBindings: [],
    }],
  })
  pendingRefresh = undefined
  await refreshDone
  await setup.flush()
  setWidth(120)
  setup.resize(128, 34)
  await setup.flush()
  assert.match(setup.captureCharFrame(), /1\/1 │ +.*details.*close/)
  setWidth(94)
  setup.resize(102, 34)
  await setup.flush()
  assert.doesNotMatch(setup.captureCharFrame(), /1\/1 │/)
  runCommand("iolaus.homerepo.filter") // -> warnings (0 matches)
  await setup.flush()
  assert.match(setup.captureCharFrame(), /No matching worktrees\. Press f to change filter\./)

  // Non-Home-Repo empty state
  currentView = { homeRoot: "/repos/home", isHomeRepo: false, syncStatus: "ok", observedAt: 2000, repositories: [] }
  await runCommand("iolaus.homerepo.refresh")
  await setup.flush()
  assert.match(setup.captureCharFrame(), /No local references configured in this workspace\./)

  // Escape closes dialog
  runCommand("escape")
  assert.equal(closedCount, 1)

  // 3. HomeRepoEntry sidebar row (dark/light, idle/hover, symmetric with AllFlowsEntry in 34-col sidebar)
  setScene("entry")
  setWidth(34)
  for (const nextMode of ["dark", "light"] as const) {
    setMode(nextMode)
    await setup.mockMouse.moveTo(30, 10)
    await setup.flush()
    assert.match(setup.captureCharFrame(), /⎇ Worktrees +3 +ctrl\+x   h  ›/)
    samples.push(`HOME_REPO_ENTRY ${nextMode}\n${setup.captureCharFrame().split("\n").slice(0, 3).join("\n")}`)
    const panelBg = sidebarTheme().background.base
    const idleBg = setup.captureSpans().lines[0].spans.find((s) => s.text.includes("Worktrees"))!.bg
    for (const state of ["idle", "hover"] as const) {
      if (state === "hover") { await setup.mockMouse.moveTo(4, 0); await setup.flush() }
      const rowSpans = setup.captureSpans().lines[0].spans
      const bg = rowSpans.find((s) => s.text.includes("Worktrees"))!.bg
      for (const label of ["⎇", "Worktrees", "3", "ctrl+x", " h ", "›"]) {
        const span = rowSpans.find((s) => s.text.includes(label))!
        assert.ok(contrastRatio(span.fg, span.bg) >= 4.5, `HomeRepoEntry ${nextMode} ${state} ${label} meets AA`)
      }
      if (state === "idle") {
        assert.equal(contrastRatio(bg, panelBg), 1)
        continue
      }
      const prev = idleBg
      assert.ok(contrastRatio(bg, prev) >= 1.05, `HomeRepoEntry ${nextMode} ${state} lift >= 1.05`)
      assert.ok(nextMode === "dark" ? relativeLuminance(bg) > relativeLuminance(prev) : relativeLuminance(bg) < relativeLuminance(prev))
    }
  }
  await setup.mockMouse.click(4, 0, MouseButtons.RIGHT)
  assert.equal(entryClicks, 0)
  await setup.mockMouse.click(10, 0)
  assert.equal(entryClicks, 1)

  // 4. NodeDetails Base / Target provenance in dark & light themes
  setScene("details")
  setWidth(140)
  for (const nextMode of ["dark", "light"] as const) {
    setMode(nextMode)
    // Flow base
    setDetailNode({
      id: "work", title: "Worktree task", kind: "agent", agent: "deep-low", model: "openai/gpt-6-astra",
      status: "completed", attempt: 1, dependsOn: [], directory: "/repos/api-wt/work", worktree: true, branch: "iolaus/r1-work",
      createdFromRef: "origin/main", createdFromOid: "afd39bc1234567890",
    })
    await setup.flush()
    let screen = setup.captureCharFrame()
    assert.match(screen, /Base\s+origin\/main @ afd39bc/)
    assert.equal((screen.match(/\bBase\b/g) ?? []).length, 1)
    const baseLine = setup.captureSpans().lines.find((l) => l.spans.some((s) => s.text.includes("origin/main")))!
    const baseSpan = baseLine.spans.find((s) => s.text.includes("origin/main"))!
    assert.ok(contrastRatio(baseSpan.fg, baseSpan.bg) >= 4.5, `${nextMode} Base provenance meets AA`)

    // Borrowed target
    setDetailNode({
      id: "t1", title: "Borrowed ticket", kind: "agent", agent: "atlas", model: "openai/gpt-6-astra",
      status: "completed", attempt: 1, dependsOn: [], directory: "/repos/api-wt/live", worktree: true, branch: "task/live",
      planTarget: { ownership: "borrowed", cleanupEligible: false, prBaseBranch: "main" },
    })
    await setup.flush()
    screen = setup.captureCharFrame()
    assert.match(screen, /Target\s+borrowed · kept on ship · PR → main/)
    const targetLine = setup.captureSpans().lines.find((l) => l.spans.some((s) => s.text.includes("borrowed")))!
    const targetSpan = targetLine.spans.find((s) => s.text.includes("borrowed"))!
    assert.ok(contrastRatio(targetSpan.fg, targetSpan.bg) >= 4.5, `${nextMode} Target provenance meets AA`)
    samples.push(`NODE_DETAILS_BORROWED ${nextMode}\n${screen.split("\n").slice(0, 12).join("\n")}`)

    // Created target with base + PR
    setDetailNode({
      id: "t2", title: "Created ticket", kind: "agent", agent: "atlas", model: "openai/gpt-6-astra",
      status: "completed", attempt: 1, dependsOn: [], directory: "/repos/api-wt/plan", worktree: true, branch: "iolaus/plan",
      planTarget: { ownership: "created", cleanupEligible: true, baseRef: "origin/master", reviewBaseOid: "81b19acdeadbeef", prBaseBranch: "master" },
    })
    await setup.flush()
    screen = setup.captureCharFrame()
    assert.match(screen, /Target\s+origin\/master @ 81b19ac · PR → master/)
    assert.doesNotMatch(screen, /\bBase\b/)

    // Plain node omits Base/Target completely
    setDetailNode({
      id: "plain", title: "Plain node", kind: "agent", agent: "quick", model: "openai/gpt-6-astra",
      status: "completed", attempt: 1, dependsOn: [], directory: "/repos/home",
    })
    await setup.flush()
    screen = setup.captureCharFrame()
    assert.doesNotMatch(screen, /\bBase\b|\bTarget\b/)
  }

  const projectFooter = (exit: string) => {
    const lines = setup.captureCharFrame().split("\n").map(line => line.trimEnd())
    const y = lines.findLastIndex(line => line.length > 0)
    assert.ok(y > 0 && lines[y].endsWith(` ${exit}`), lines.slice(-10).join("\n"))
    assert.equal(lines[y - 1], "", "no separate action row above the footer")
    assert.equal(measureEditText(lines[y], { widthMethod: renderer.widthMethod }), width() - 1, "Esc stays flush right")
    return { y, line: lines[y] }
  }
  setScene("projects")
  for (const nextMode of ["dark", "light"] as const) for (const pixel of [false, true]) {
    setMode(nextMode)
    renderer.emit("capabilities", setRendererCapabilities(renderer, { kitty_graphics: pixel, sixel: false, multiplexer: pixel ? undefined : "tmux" }))
    for (const nextWidth of [150, 94, 76, 40]) {
      setWidth(nextWidth)
      setup.resize(nextWidth + 2, 38)
      await setup.flush()
      const narrow = nextWidth < 94
      const footer = projectFooter("close")
      if (nextWidth === 150) assert.match(footer.line, /select +.*leave +.*unfocus +.*new +.*adopt +.*close project +.*filter +.*refresh +.*scroll +.*close$/)
      if (narrow) {
        assert.match(footer.line, /details/)
        runCommand("d")
        await setup.flush()
        assert.match(projectFooter("back").line, /list/)
      }
      const screen = setup.captureCharFrame()
      assert.match(screen, /unverified/)
      assert.match(screen, /@cloudflare/)
      assert.match(screen, /@zoombo-studio/)
      assert.equal(screen.match(/feat\/studio-230/g)?.length, 1, screen)
      assert.match(screen, /双仓差异/)
      assert.doesNotMatch(screen, /\*\*进展|\[\[work|## 目标/)
      assert.equal(screen.match(/local changes/g)?.length, 2)
      const rows = screen.split("\n").filter(line => line.includes("local changes"))
      assert.equal(rows[0].indexOf("local changes"), rows[1].indexOf("local changes"))
      if (!narrow) {
        assert.match(screen, /Joined +Focus +2 repos · 1 (session|sess\.)/)
        const spans = setup.captureSpans().lines.flatMap(line => line.spans)
        for (const token of ["Joined", "Focus", "local changes"]) {
          const span = spans.find(s => s.text.includes(token))!
          assert.ok(contrastRatio(span.fg, span.bg) >= 4.5, `${nextMode} ${token} AA`)
        }
      }
      assert.ok(pixel ? images().length >= 8 : !images().length)
      samples.push(`PROJECTS ${nextMode} ${pixel ? "kitty" : "tmux"} ${nextWidth}\n${screen.trimEnd()}`)
      if (narrow) { runCommand("escape"); await setup.flush() }
    }
  }

  // 5. ProjectsDialog direct row click Join/Switch, preview isolation, remoteHome, busy/error/misclick guards and narrow mode
  const makeProject = (id: string, title: string, closed = false) => ({
    id, title, closed, branch: `feat/${id}`, sessions: 1, flows: 0, verification: "unknown" as const,
    targets: [], revision: "r1", plans: [], tasks: [], blockers: [],
  })
  const baseItems = [
    makeProject("studio", "Studio Model"),
    makeProject("cf", "Cloudflare Sync"),
    makeProject("gateway", "Gateway Pricing"),
    makeProject("archived", "Archived Work", true),
  ]
  const remountProjects = async (nextWidth: number, nextView: Record<string, unknown>, handler?: typeof projectHandler, initialSelectedID?: string) => {
    projectCalls.length = 0
    toasts.length = 0
    projectHandler = handler ?? (async () => nextView)
    setWidth(nextWidth)
    setup.resize(nextWidth + 2, 38)
    setProjectsMount(prev => ({ key: prev.key + 1, initialSelectedID }))
    await setup.flush()
    await setup.flush()
  }
  const joinCalls = () => projectCalls.filter(call => call.input.action === "join")
  const btn = (id: string) => renderer.root.findDescendantById(`project-join-${id}`)
  const rowNode = (id: string) => renderer.root.findDescendantById(`project-${id}`)

  // The screenshot case: an open, focused but unjoined project, with all actions available.
  for (const protocol of ["tmux", "kitty", "sixel"]) {
    renderer.emit("capabilities", setRendererCapabilities(renderer, { kitty_graphics: protocol === "kitty", sixel: protocol === "sixel", multiplexer: protocol === "tmux" ? "tmux" : undefined }))
    await remountProjects(144, { writable: true, focus: "studio", items: baseItems })
    const { line, y } = projectFooter("close")
    assert.match(line, /select +.*join +.*unfocus +.*new +.*adopt +.*close project +.*filter +.*refresh +.*scroll +.*close$/)
    if (protocol === "tmux") assert.doesNotMatch(line, / \/ /, "drop aliases before actions with wider text keycaps")
    else assert.match(line, / \/ /, "keep aliases when they fit")
    const x = line.indexOf("join")
    await setup.mockMouse.click(x, y, MouseButtons.RIGHT)
    await setup.mockMouse.pressDown(line.indexOf("new"), y)
    await setup.mockMouse.moveTo(x, y)
    await setup.mockMouse.release(x, y)
    await setup.flush()
    assert.equal(joinCalls().length, 0, "do not join after right click or dragging onto the shortcut")
    const keyX = protocol === "tmux" ? line.indexOf("Enter") : x - 2
    await setup.mockMouse.click(protocol === "sixel" ? x : keyX, y)
    await setup.flush()
    assert.deepEqual(joinCalls().map(c => c.input.id), ["studio"], `${protocol}: footer click at ${keyX},${y} joins the selected project once: ${line}`)
    samples.push(`PROJECTS ${protocol} 144 footer\n${line}`)
  }

  // 5a. Wide split with remoteHome (non-bound worktree): Switch on non-current rows, AA contrast, preview isolation & misclick guards
  renderer.emit("capabilities", setRendererCapabilities(renderer, { kitty_graphics: false, sixel: false, multiplexer: "tmux" }))
  let activeRemoteView = { writable: true, remoteHome: "/repos/studio-home", joined: "studio", items: baseItems }
  let pendingJoin: ReturnType<typeof Promise.withResolvers<Record<string, unknown>>> | undefined
  await remountProjects(120, activeRemoteView, async (input) => {
    if (input.action === "join" && pendingJoin) return pendingJoin.promise
    if (input.action === "join") {
      activeRemoteView = { ...activeRemoteView, joined: String(input.id) }
    }
    return activeRemoteView
  })
  for (const nextMode of ["dark", "light"] as const) {
    setMode(nextMode)
    await setup.mockMouse.moveTo(1, 35)
    await setup.flush()
    const screen = setup.captureCharFrame()
    assert.match(screen, /Projects · studio-home/)
    assert.match(screen, /Manage from owning Home/)
    assert.doesNotMatch(screen, /n  new|s  focus|x  close/)
    assert.equal(btn("studio"), undefined, "joined row hides Switch")
    assert.equal(btn("archived"), undefined, "closed row hides Switch")
    assert.ok(btn("cf"), "unjoined open row cf shows Switch")
    assert.ok(btn("gateway"), "unjoined open row gateway shows Switch")
    const cfBtn = btn("cf")!
    for (const hoverState of ["idle", "hover"] as const) {
      if (hoverState === "hover") { await setup.mockMouse.moveTo(cfBtn.x + 1, cfBtn.y); await setup.flush() }
      const spans = setup.captureSpans().lines[cfBtn.y].spans
      const switchSpan = spans.find(s => s.text.includes("Switch"))!
      assert.ok(switchSpan, `${nextMode} ${hoverState} Switch span exists`)
      assert.ok(contrastRatio(switchSpan.fg, switchSpan.bg) >= 4.5, `${nextMode} ${hoverState} Switch AA`)
    }
    const headerSpan = setup.captureSpans().lines[0].spans.find(s => s.text.includes("studio-home"))!
    assert.ok(headerSpan && contrastRatio(headerSpan.fg, headerSpan.bg) >= 4.5, `${nextMode} remoteHome label AA`)
  }
  setMode("dark")
  await setup.flush()

  // Click title of non-current row (gateway): previews only, zero join RPC
  const gatewayRow = rowNode("gateway")!
  await setup.mockMouse.click(gatewayRow.x + 3, gatewayRow.y)
  await setup.flush()
  assert.equal(joinCalls().length, 0, "title click must not join")
  assert.match(setup.captureCharFrame(), /▌ Gateway Pricing/)

  // Misclick guards: right-click, cross-button drag, button-to-title drag, title-to-button drag
  const cfBtn = btn("cf")!
  const gatewayBtn = btn("gateway")!
  await setup.mockMouse.click(cfBtn.x + 1, cfBtn.y, MouseButtons.RIGHT)
  await setup.flush()
  assert.equal(joinCalls().length, 0, "right click must not join")
  await setup.mockMouse.pressDown(cfBtn.x + 1, cfBtn.y)
  await setup.mockMouse.moveTo(gatewayBtn.x + 1, gatewayBtn.y)
  await setup.mockMouse.release(gatewayBtn.x + 1, gatewayBtn.y)
  await setup.flush()
  assert.equal(joinCalls().length, 0, "dragging across Switch buttons must not join")
  await setup.mockMouse.pressDown(cfBtn.x + 1, cfBtn.y)
  await setup.mockMouse.moveTo(rowNode("cf")!.x + 3, rowNode("cf")!.y)
  await setup.mockMouse.release(rowNode("cf")!.x + 3, rowNode("cf")!.y)
  await setup.flush()
  assert.equal(joinCalls().length, 0, "dragging Switch to title must not join")
  assert.match(setup.captureCharFrame(), /▌ Gateway Pricing/, "dragging Switch to title must not change preview selection")
  await setup.mockMouse.pressDown(gatewayRow.x + 3, gatewayRow.y)
  await setup.mockMouse.moveTo(cfBtn.x + 1, cfBtn.y)
  await setup.mockMouse.release(cfBtn.x + 1, cfBtn.y)
  await setup.flush()
  assert.equal(joinCalls().length, 0, "dragging title to Switch must not join")

  // Direct click on non-current row Switch button while gateway is selected: busy lock + exact row id + expectedHome
  pendingJoin = Promise.withResolvers<Record<string, unknown>>()
  await setup.mockMouse.click(cfBtn.x + 1, cfBtn.y)
  await setup.flush()
  assert.equal(joinCalls().length, 1)
  assert.deepEqual(joinCalls()[0].input, { sessionID: "ses-1", action: "join", id: "cf", expectedHome: "/repos/studio-home" })
  assert.match(setup.captureCharFrame(), /Switching…/)
  await setup.mockMouse.click(btn("gateway")!.x + 1, btn("gateway")!.y)
  assert.equal(activeLayer!().commands.some(c => c.bind === "return"), false, "Enter action hidden while busy")
  await setup.flush()
  assert.equal(joinCalls().length, 1, "clicking another row while busy must not issue a second join")
  activeRemoteView = { ...activeRemoteView, joined: "cf" }
  pendingJoin.resolve(activeRemoteView)
  pendingJoin = undefined
  await setup.flush()
  await setup.flush()
  assert.match(setup.captureCharFrame(), /✓ Switched to Cloudflare Sync \(cf\)/)
  assert.equal(toasts.at(-1)?.variant, "success")
  assert.match(toasts.at(-1)?.message ?? "", /Switched to Cloudflare Sync \(cf\)/)
  assert.equal(btn("cf"), undefined, "newly joined row hides Switch")
  assert.ok(btn("studio"), "previously joined row shows Switch")
  assert.match(setup.captureCharFrame(), /▌ Cloudflare Sync/)

  // RPC error rejection shows error without false success toast
  toasts.length = 0
  const beforeErr = joinCalls().length
  projectHandler = async (input) => {
    if (input.action === "join") throw new Error("network offline")
    return activeRemoteView
  }
  await setup.mockMouse.click(btn("gateway")!.x + 1, btn("gateway")!.y)
  await setup.flush()
  assert.equal(joinCalls().length, beforeErr + 1)
  assert.match(setup.captureCharFrame(), /network offline/)
  assert.equal(toasts.length, 0, "failed join must not emit success toast")
  assert.ok(btn("gateway"), "Switch button re-enabled after failure")

  // RPC view.error shows error without false success toast
  projectHandler = async (input) => input.action === "join" ? { ...activeRemoteView, error: "denied by host" } : activeRemoteView
  await setup.mockMouse.click(btn("gateway")!.x + 1, btn("gateway")!.y)
  await setup.flush()
  assert.match(setup.captureCharFrame(), /denied by host/)
  assert.equal(toasts.length, 0, "view.error must not emit success toast")

  // Mismatched result.view.joined reports info notice instead of success
  projectHandler = async (input) => input.action === "join" ? { ...activeRemoteView, joined: "studio" } : activeRemoteView
  await setup.mockMouse.click(btn("gateway")!.x + 1, btn("gateway")!.y)
  await setup.flush()
  assert.equal(toasts.at(-1)?.variant, "info")
  assert.match(toasts.at(-1)?.message ?? "", /Project state changed/)

  // Enter key still joins selected project
  projectHandler = async (input) => {
    if (input.action === "join") activeRemoteView = { ...activeRemoteView, joined: String(input.id) }
    return activeRemoteView
  }
  const studioRow = rowNode("studio")!
  await setup.mockMouse.click(studioRow.x + 3, studioRow.y)
  await setup.flush()
  toasts.length = 0
  runCommand("return")
  await setup.flush()
  assert.equal(joinCalls().at(-1)?.input.id, "studio")
  assert.equal(toasts.at(-1)?.variant, "success")

  // 5b. Narrow mode (width=40): remoteHome suffix omitted, row Join stays in list with feedback, title click opens details
  let narrowView: Record<string, unknown> = { writable: true, remoteHome: "/repos/very-long-remote-home-name", items: baseItems }
  await remountProjects(40, narrowView, async (input) => {
    if (input.action === "join") narrowView = { ...narrowView, joined: String(input.id) }
    return narrowView
  })
  const narrowScreen = setup.captureCharFrame()
  assert.match(projectFooter("close").line, /Enter +join +d +details/)
  assert.doesNotMatch(narrowScreen, /very-long-remote-home-name/)
  for (const line of narrowScreen.split("\n")) {
    assert.ok(measureEditText(line.trimEnd(), { widthMethod: renderer.widthMethod }) <= 40, `narrow overflow: ${JSON.stringify(line.trimEnd())}`)
  }
  assert.match(narrowScreen, / Join /)
  const narrowGatewayBtn = btn("gateway")!
  await setup.mockMouse.click(narrowGatewayBtn.x + 1, narrowGatewayBtn.y)
  await setup.flush()
  assert.deepEqual(joinCalls().map(c => c.input.id), ["gateway"])
  assert.match(setup.captureCharFrame(), /✓ Joined Gateway Pricing \(gateway\)/)
  assert.match(setup.captureCharFrame(), /Cloudflare Sync/, "narrow Join must stay in list instead of opening details")
  assert.equal(toasts.at(-1)?.variant, "success")
  const narrowCfRow = rowNode("cf")!
  await setup.mockMouse.click(narrowCfRow.x + 2, narrowCfRow.y)
  await setup.flush()
  assert.match(setup.captureCharFrame(), /unverified/, "narrow title click opens details")
  assert.equal(joinCalls().length, 1, "narrow title click must not trigger join")

  // 5c. Linked remoteHome restricts Join button strictly to the linked project ID
  const linkedView = { writable: true, remoteHome: "/repos/studio-home", linked: "studio", items: baseItems }
  await remountProjects(120, linkedView)
  assert.ok(btn("studio"))
  assert.equal(btn("cf"), undefined)
  assert.equal(btn("gateway"), undefined)
  const linkedCfRow = rowNode("cf")!
  await setup.mockMouse.click(linkedCfRow.x + 3, linkedCfRow.y)
  await setup.flush()
  assert.equal(activeLayer!().commands.some(c => c.bind === "return"), false)

  // 5d. Read-only view hides all Join buttons
  await remountProjects(120, { writable: false, remoteHome: "/repos/studio-home", items: baseItems })
  assert.equal(btn("studio"), undefined)
  assert.equal(btn("cf"), undefined)
  assert.match(setup.captureCharFrame(), /Read-only session/)
  assert.doesNotMatch(projectFooter("close").line, /join|adopt|close project/)

  // 5e. Local Home keeps management actions and omits remoteHome suffix
  await remountProjects(120, { writable: true, items: baseItems })
  assert.doesNotMatch(setup.captureCharFrame(), /Projects · /)
  assert.match(setup.captureCharFrame(), /n  new/)
  assert.ok(btn("cf"))
  const evidence = process.env.IOLAUS_QA_CHROME_EVIDENCE
  if (evidence) { mkdirSync(evidence, { recursive: true }); writeFileSync(`${evidence}/homerepo-renderer-samples.txt`, samples.join("\n\n")) }
  console.log("HOMEREPO_DIALOG_RENDER_PASS: HomeRepoDialog and ProjectsDialog dark/light, wide/narrow, AA contrast; row Join/Switch mouse interaction, misclick guards, remoteHome, busy/error states, Markdown, delivery alignment, HomeRepoEntry and NodeDetails")
} finally {
  await setup.dispose()
  assert.equal(renderer.listenerCount("capabilities"), 0, "all capability listeners retire on unmount")
  assert.equal(renderer.listenerCount("frame"), 0, "all frame listeners retire on unmount")
  assert.equal(renderer.listenerCount("resize"), 0, "all resize listeners retire on unmount")
}
