import assert from "node:assert/strict"
import { mkdirSync, writeFileSync } from "node:fs"
import type { Context } from "@opencode/plugin/tui/context"
import { ImageRenderable, RGBA, measureEditText, type Renderable } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities } from "@opentui/core/testing"
import { render } from "@opentui/solid"
import { createMemo, createSignal } from "solid-js"
import type { TeamResponse } from "../../src/dag/rpc"
import type { TeamView } from "../../src/team/types"
import { TeamDialog } from "../../src/tui/team"
import type { TeamTaskFilter } from "../../src/tui/team-view"
import { contrastRatio, type ThemeMode } from "../../src/tui/view"

for (const key of ["TMUX", "STY", "TERM_PROGRAM", "WEZTERM_EXECUTABLE", "KITTY_WINDOW_ID", "GHOSTTY_RESOURCES_DIR"]) delete process.env[key]
const setup = await createTestRenderer({ width: 160, height: 34 })
const { renderer } = setup
const [mode, setMode] = createSignal<ThemeMode>("dark")
const [width, setWidth] = createSignal(120)
const [activeSession, setActiveSession] = createSignal("ses-1")
const [sessionDir, setSessionDir] = createSignal("/repos/team")

const theme = createMemo(() => ({
  background: {
    base: RGBA.fromHex(mode() === "dark" ? "#121212" : "#ffffff"),
    raised: { base: RGBA.fromHex(mode() === "dark" ? "#1c1c20" : "#f0f0f2"), high: RGBA.fromHex(mode() === "dark" ? "#26262c" : "#e5e5e8") },
  },
  border: { base: RGBA.fromHex(mode() === "dark" ? "#3a3a42" : "#cccccc") },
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

const now = Date.now()
const initialTeam: TeamView = {
  id: "team-00001234-abcd",
  goal: "Ship team coordination dashboard\nwith live updates",
  status: "active",
  members: [
    { id: "alpha", agent: "quick" },
    { id: "beta", agent: "deep-low" },
  ],
  tasks: [
    { id: "done-1", title: "Schema contract", status: "done", assignee: "alpha", report: "verified" },
    { id: "work-1", title: "Wire dashboard UI", status: "working", assignee: "alpha", owner: "alpha", runID: "run-wave-0002", attempt: 1 },
    { id: "dep-1", title: "Verify narrow width", status: "blocked", dependsOn: ["work-1"] },
    { id: "man-1", title: "Add RPC handler", status: "blocked", assignee: "beta", report: "Missing fixture input" },
  ],
  messages: [
    { from: "lead", to: "alpha", text: "Start with schema", at: now - 120_000 },
    { from: "alpha", to: "beta", text: "RPC ready\n\u001b[31mcheck UI", at: now - 30_000 },
  ],
  runs: [
    { runID: "run-wave-0001", status: "completed", members: [{ id: "alpha", status: "completed" }, { id: "beta", status: "failed" }] },
    { runID: "run-wave-0002", status: "running", members: [{ id: "alpha", status: "running" }, { id: "beta", status: "pending" }] },
  ],
}

let currentResponse: TeamResponse = { team: structuredClone(initialTeam) }
let teamRequests = 0
let pendingTeam: ReturnType<typeof Promise.withResolvers<TeamResponse>> | undefined
const openedRuns: Array<{ runID: string; filter: TeamTaskFilter }> = []
let closedCount = 0
const rpcListeners = new Map<string, Set<(event: { data: { sessionID: string }; location?: { directory?: string } }) => void>>()
const emitRpc = (name: string, sessionID: string, directory: string) => {
  for (const handler of rpcListeners.get(name) ?? []) handler({ data: { sessionID }, location: { directory } })
}

type RegisteredCommand = { id?: string; bind: string; enabled?: () => boolean; run: () => unknown }
let activeLayer: (() => { enabled?: boolean; commands: RegisteredCommand[] }) | undefined

const context = {
  renderer,
  get themeMode() { return mode() },
  get theme() { return { ...theme(), surface: () => theme() } },
  get location() { return { directory: sessionDir() } },
  data: {
    session: { get: () => ({ location: { directory: sessionDir() } }) },
    location: { default: () => ({ directory: sessionDir() }) },
  },
  client: {
    rpc: () => ({
      team: async () => {
        teamRequests += 1
        if (pendingTeam) return pendingTeam.promise
        return currentResponse
      },
      events: {
        on: (name: string, handler: (event: { data: { sessionID: string }; location?: { directory?: string } }) => void) => {
          let set = rpcListeners.get(name)
          if (!set) rpcListeners.set(name, set = new Set())
          set.add(handler)
          return () => { set!.delete(handler) }
        },
      },
    }),
  },
  keymap: {
    layer: (spec: () => { enabled?: boolean; commands: RegisteredCommand[] }) => { activeLayer = spec },
  },
  ui: {
    router: { current: () => ({ type: "session", sessionID: activeSession() }) },
    dialog: {
      set: () => {},
      clear: () => { closedCount += 1 },
    },
  },
} as unknown as Context

function runCommand(idOrBind: string) {
  const layer = activeLayer?.()
  assert.ok(layer, "keymap layer should be registered")
  const cmd = layer.commands.find((c) => c.id === idOrBind || c.bind === idOrBind)
  assert.ok(cmd, `command ${idOrBind} must exist`)
  if (cmd.enabled) assert.equal(cmd.enabled(), true, `command ${idOrBind} must be enabled`)
  return cmd.run()
}

const descendants = (root: Renderable): Renderable[] => root.getChildren().flatMap((child) => [child, ...descendants(child)])
const images = () => descendants(renderer.root).filter((node) => node instanceof ImageRenderable)
const samples: string[] = []

try {
  pendingTeam = Promise.withResolvers<TeamResponse>()
  await render(() => (
    <box width={width()} backgroundColor={theme().background.base}>
      <TeamDialog
        sessionID="ses-1"
        context={context}
        onOpenRun={(runID, filter) => { openedRuns.push({ runID, filter }) }}
      />
    </box>
  ), renderer)

  await setup.flush()
  assert.match(setup.captureCharFrame(), /Loading team dashboard/)
  pendingTeam.resolve(currentResponse)
  pendingTeam = undefined
  await setup.flush()
  await setup.flush()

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
      assert.match(screen, /Team/)
      assert.match(screen, /active/)
      if (termWidth >= 72) {
        assert.match(screen, /Ship team coordination dashboard with live updates/)
        assert.match(screen, /TASKS · 1\/4 · 1 blocked/)
      } else {
        assert.match(screen, /Goal +Ship team coor.*live updates/)
        assert.match(screen, /TASKS · 1\/4 .*blocked/)
      }
      assert.match(screen, /man-1/)
      assert.match(screen, /Missing fixture input/)
      assert.match(screen, /waiting on work-1/)
      assert.doesNotMatch(screen, /verified/)
      assert.match(screen, /▸ done/)
      assert.match(screen, /alpha/)
      assert.match(screen, /W2/)
      assert.match(screen, /W1/)
      if (termWidth >= 100) {
        assert.match(screen, /MESSAGES · 2/)
        assert.match(screen, /RPC ready[^\n]*\n[^\n]*check UI/)
      } else {
        runCommand("pagedown"); await setup.flush()
        assert.match(setup.captureCharFrame(), /RPC ready[^\n]*\n[^\n]*check UI/)
        runCommand("pageup"); await setup.flush()
      }
      assert.ok(!screen.includes("\u001b"), "control escapes must be stripped")
      assert.match(screen, /Esc  close/)
      for (const line of lines) {
        assert.ok(measureEditText(line.trimEnd(), { widthMethod: renderer.widthMethod }) <= expectedWidth,
          `overflow at ${nextMode} width=${expectedWidth}: ${JSON.stringify(line.trimEnd())}`)
      }
      const spans = setup.captureSpans().lines
      for (const span of spans.flatMap((line) => line.spans)) {
        if (!span.text.replace(/[─│└▌\s]/g, "")) continue
        assert.ok(contrastRatio(span.fg, span.bg) >= 4.5, `${nextMode} width=${expectedWidth} span ${JSON.stringify(span.text)} meets AA`)
      }
      if (termWidth === 158 || termWidth === 72 || termWidth === 42) {
        samples.push(`TEAM_DIALOG ${nextMode} dialogWidth=${expectedWidth}\n${screen}`)
      }
    }
  }

  // Pixel capability probe & fallback
  Object.defineProperty(renderer, "resolution", { configurable: true, get: () => ({ width: renderer.terminalWidth * 20, height: renderer.terminalHeight * 44 }) })
  setWidth(120)
  setup.resize(128, 34)
  for (const protocol of ["kitty", "sixel", "tmux", "plain"]) {
    const pixel = protocol === "kitty" || protocol === "sixel"
    renderer.emit("capabilities", setRendererCapabilities(renderer, { multiplexer: protocol === "tmux" ? "tmux" : undefined,
      kitty_graphics: protocol === "kitty" || protocol === "tmux", sixel: protocol === "sixel" }))
    await setup.flush()
    const icons = images()
    if (pixel) {
      assert.ok(icons.some((icon) => icon.y === 0 && icon.width >= 3), "pixel progress capsule renders in top bar")
    } else {
      assert.equal(icons.length, 0)
      assert.match(setup.captureCharFrame(), /1\/4/)
    }
  }

  // Navigation, filter cycling, Flow open, and route safety
  runCommand("e"); await setup.flush()
  assert.match(setup.captureCharFrame(), /verified/)
  runCommand("e"); await setup.flush()
  assert.doesNotMatch(setup.captureCharFrame(), /verified/)
  runCommand("m"); await setup.flush()
  assert.match(setup.captureCharFrame(), /TASKS @beta/)
  assert.match(setup.captureCharFrame(), /MESSAGES · @beta · 1 of 2/)
  assert.doesNotMatch(setup.captureCharFrame(), /Start with schema|done-1/)
  runCommand("escape"); await setup.flush()
  assert.equal(closedCount, 0)
  assert.match(setup.captureCharFrame(), /Start with schema/)
  runCommand("iolaus.team.filter") // -> blocked
  await setup.flush()
  let screen = setup.captureCharFrame()
  assert.match(screen, /man-1/)
  assert.match(screen, /dep-1/)
  assert.doesNotMatch(screen, /done-1/)
  assert.match(screen, /→ work-1 Wire dashboard UI/)
  assert.doesNotMatch(screen, /▶ work-1/)

  runCommand("iolaus.team.down") // -> W1
  await setup.flush()
  runCommand("iolaus.team.open")
  assert.deepEqual(openedRuns, [{ runID: "run-wave-0001", filter: "blocked" }])

  // Route switch prevents stale Flow opening
  setActiveSession("ses-other")
  runCommand("iolaus.team.open")
  assert.equal(openedRuns.length, 1)
  setActiveSession("ses-1")

  // RPC event filtering and refresh
  const beforeEvents = teamRequests
  emitRpc("teamChanged", "ses-other", "/repos/team")
  emitRpc("teamChanged", "ses-1", "/repos/other")
  emitRpc("updated", "ses-other", "/repos/team")
  await setup.flush()
  assert.equal(teamRequests, beforeEvents, "foreign session/dir events are ignored")

  currentResponse = { team: { ...initialTeam, goal: "Updated after teamChanged" } }
  emitRpc("teamChanged", "ses-1", "/repos/team")
  await setup.flush()
  await setup.flush()
  assert.equal(teamRequests, beforeEvents + 1)
  assert.match(setup.captureCharFrame(), /Updated after teamChanged/)

  currentResponse = { team: { ...initialTeam, goal: "Updated after flow updated" } }
  emitRpc("updated", "ses-1", "/repos/team")
  await setup.flush()
  await setup.flush()
  assert.equal(teamRequests, beforeEvents + 2)
  assert.match(setup.captureCharFrame(), /Updated after flow updated/)

  // Manual refresh and error retention
  pendingTeam = Promise.withResolvers<TeamResponse>()
  const refreshDone = runCommand("iolaus.team.refresh")
  await setup.flush()
  assert.match(setup.captureCharFrame(), /refreshing…/)
  pendingTeam.reject(new Error("network down"))
  pendingTeam = undefined
  await refreshDone
  await setup.flush()
  screen = setup.captureCharFrame()
  assert.match(screen, /Could not refresh team: network down/)
  assert.match(screen, /Updated after flow updated/)

  // Empty state
  currentResponse = {}
  await runCommand("iolaus.team.refresh")
  await setup.flush()
  assert.match(setup.captureCharFrame(), /No team in this session\./)

  // Escape closes dialog
  runCommand("escape")
  assert.equal(closedCount, 1)

  const evidence = process.env.IOLAUS_QA_CHROME_EVIDENCE
  if (evidence) { mkdirSync(evidence, { recursive: true }); writeFileSync(`${evidence}/team-renderer-samples.txt`, samples.join("\n\n")) }
} finally {
  await setup.dispose()
  assert.equal(renderer.listenerCount("capabilities"), 0, "all capability listeners retire on unmount")
  assert.equal(renderer.listenerCount("frame"), 0, "all frame listeners retire on unmount")
  assert.equal(renderer.listenerCount("resize"), 0, "all resize listeners retire on unmount")
  assert.equal(rpcListeners.get("teamChanged")?.size ?? 0, 0, "teamChanged listeners retire on unmount")
  assert.equal(rpcListeners.get("updated")?.size ?? 0, 0, "updated listeners retire on unmount")
}

// Regression: preserve older wave selection through loading/error/retry, prefer reassigned assignee, use explicit interrupted flag
const setup2 = await createTestRenderer({ width: 128, height: 34 })
const renderer2 = setup2.renderer
const rpcListeners2 = new Map<string, Set<(event: { data: { sessionID: string }; location?: { directory?: string } }) => void>>()
const openedRuns2: Array<{ runID: string; filter: TeamTaskFilter }> = []
let activeLayer2: (() => { enabled?: boolean; commands: RegisteredCommand[] }) | undefined
let pending2: ReturnType<typeof Promise.withResolvers<TeamResponse>> | undefined
const regressionTeam: TeamView = {
  ...initialTeam,
  tasks: [
    { id: "int-1", title: "Reassigned claim", status: "blocked", owner: "alpha", assignee: "beta", interrupted: true, report: "Worker exited unexpectedly" },
    { id: "fake-int", title: "Manual prefix report", status: "blocked", owner: "alpha", assignee: "alpha", report: "Claim interrupted. Waiting for secret" },
  ],
}
const context2 = {
  renderer: renderer2,
  get themeMode() { return "dark" as const },
  get theme() { return { ...theme(), surface: () => theme() } },
  get location() { return { directory: "/repos/team" } },
  data: {
    session: { get: () => ({ location: { directory: "/repos/team" } }) },
    location: { default: () => ({ directory: "/repos/team" }) },
  },
  client: {
    rpc: () => ({
      team: async (input: unknown) => {
        assert.deepEqual(input, { sessionID: "ses-1", runID: "run-wave-0001" })
        return pending2 ? pending2.promise : { team: regressionTeam }
      },
      events: {
        on: (name: string, handler: (event: { data: { sessionID: string }; location?: { directory?: string } }) => void) => {
          let set = rpcListeners2.get(name)
          if (!set) rpcListeners2.set(name, set = new Set())
          set.add(handler)
          return () => { set!.delete(handler) }
        },
      },
    }),
  },
  keymap: {
    layer: (spec: () => { enabled?: boolean; commands: RegisteredCommand[] }) => { activeLayer2 = spec },
  },
  ui: {
    router: { current: () => ({ type: "session", sessionID: "ses-1" }) },
    dialog: { set: () => {}, clear: () => {} },
  },
} as unknown as Context
function runCommand2(idOrBind: string) {
  const layer = activeLayer2?.()
  assert.ok(layer, "keymap layer should be registered")
  const cmd = layer.commands.find((c) => c.id === idOrBind || c.bind === idOrBind)
  assert.ok(cmd, `command ${idOrBind} must exist`)
  if (cmd.enabled) assert.equal(cmd.enabled(), true, `command ${idOrBind} must be enabled`)
  return cmd.run()
}

try {
  pending2 = Promise.withResolvers<TeamResponse>()
  await render(() => (
    <box width={120} backgroundColor={theme().background.base}>
      <TeamDialog
        sessionID="ses-1"
        initialSelectedRunID="run-wave-0001"
        context={context2}
        onOpenRun={(runID, filter) => { openedRuns2.push({ runID, filter }) }}
      />
    </box>
  ), renderer2)

  await setup2.flush()
  assert.match(setup2.captureCharFrame(), /Loading team dashboard/)
  pending2.reject(new Error("temporary outage"))
  pending2 = undefined
  await setup2.flush()
  await setup2.flush()
  assert.match(setup2.captureCharFrame(), /Team unavailable: temporary outage/)

  pending2 = Promise.withResolvers<TeamResponse>()
  const retryDone = runCommand2("iolaus.team.refresh")
  await setup2.flush()
  assert.match(setup2.captureCharFrame(), /Loading team dashboard/)
  pending2.resolve({ team: regressionTeam })
  pending2 = undefined
  await retryDone
  await setup2.flush()
  await setup2.flush()

  const screen2 = setup2.captureCharFrame()
  assert.match(screen2, /▌[^\n]*W1/)
  assert.doesNotMatch(screen2, /▌[^\n]*W2/)
  runCommand2("iolaus.team.open")
  assert.deepEqual(openedRuns2, [{ runID: "run-wave-0001", filter: "all" }])

  const intLine = screen2.split("\n").find((line) => line.includes("int-1") && line.includes("interrupted"))
  assert.ok(intLine, "int-1 row should render")
  assert.match(intLine, /@beta/)
  assert.doesNotMatch(intLine, /@alpha/)
  assert.match(intLine, /interrupted/)
  assert.match(screen2, /Worker exited unexpectedly/)

  const manualLine = screen2.split("\n").find((line) => line.includes("fake-int") && line.includes("blocked"))
  assert.ok(manualLine, "fake-int row should render")
  assert.match(manualLine, /\bblocked\b/)
  assert.doesNotMatch(manualLine, /\binterrupted\b/)

  // Opening an older wave must reveal it after layout, even below a long task list.
  const narrow = await createTestRenderer({ width: 72, height: 24 })
  try {
    regressionTeam.runs.push(...Array.from({ length: 22 }, (_, i) => ({ ...initialTeam.runs[0], runID: `later-${i}` })))
    await render(() => <box width={68}>
      <TeamDialog sessionID="ses-1" initialSelectedRunID="run-wave-0001" context={{ ...context2, renderer: narrow.renderer } as Context} />
    </box>, narrow.renderer)
    await narrow.flush(); await narrow.flush(); await narrow.flush()
    assert.match(narrow.captureCharFrame(), /▌[^\n]*W1\b/)
    for (let i = 0; i < 4; i++) runCommand2("pageup")
    await narrow.flush()
    assert.match(narrow.captureCharFrame(), /TEAM · 2 flagged/)
    await runCommand2("iolaus.team.refresh")
    await narrow.flush(); await narrow.flush()
    assert.match(narrow.captureCharFrame(), /TEAM · 2 flagged/)
    assert.doesNotMatch(narrow.captureCharFrame(), /▌[^\n]*W1\b/)
  } finally { await narrow.dispose() }
  assert.equal(narrow.renderer.listenerCount("frame"), 0)

  console.log("TEAM_DASHBOARD_RENDER_PASS: TeamDialog dark/light 158/100/72/42 zero-overflow & AA contrast; pixel/fallback; events/filtering/refresh/empty/route-guard/regressions")
} finally {
  await setup2.dispose()
  assert.equal(renderer2.listenerCount("capabilities"), 0, "all capability listeners retire on unmount")
  assert.equal(renderer2.listenerCount("frame"), 0, "all frame listeners retire on unmount")
  assert.equal(renderer2.listenerCount("resize"), 0, "all resize listeners retire on unmount")
  assert.equal(rpcListeners2.get("teamChanged")?.size ?? 0, 0, "teamChanged listeners retire on unmount")
  assert.equal(rpcListeners2.get("updated")?.size ?? 0, 0, "updated listeners retire on unmount")
}
