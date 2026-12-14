import assert from "node:assert/strict"
import { mock } from "bun:test"
import { EventEmitter } from "node:events"
import * as core from "@opentui/core"
import { createRenderer } from "solid-js/universal"
import { createRoot } from "solid-js"
import type { Context } from "@opencode/plugin/tui/context"

const nodes: CompatNode[] = []
const reveals: string[] = []
const scrolls: number[] = []
let initiallyFocused = false
class CompatNode extends EventEmitter {
  children: CompatNode[] = []
  parent?: CompatNode
  props: Record<string, unknown> = {}
  focused = initiallyFocused
  width = 100
  height = 30
  viewport = { height: 12 }
  isDestroyed = false
  minWidth: number | null = null
  measured = false
  constructor(readonly kind: string) { super(); nodes.push(this) }
  focus() { if (!this.focused) { this.focused = true; this.emit("focused") } }
  blur() { this.focused = false; this.emit("blurred") }
  getLayout() { this.measured = true; return { x: 0, y: 0, width: this.width, height: this.height } }
  scrollChildIntoView(id: string) {
    assert.ok(nodes.find((node) => node.props.id === id)?.measured, "compat scroll targets must be measured to serialize their IDs")
    reveals.push(id)
  }
  scrollBy(amount: number) { scrolls.push(amount) }
  scrollTo(amount: number) { scrolls.push(amount) }
}
const renderer = new Proxy({ width: 110, height: 40, nativeScene: undefined }, {
  get(target, property) {
    if (["on", "off", "capabilities", "resolution", "terminalWidth", "terminalHeight", "widthMethod", "idle"].includes(String(property))) {
      throw new Error(`Unsupported renderer access: ${String(property)}`)
    }
    return Reflect.get(target, property)
  },
})
let resize: ((width: number, height: number) => void)[] = []
const host = createRenderer<CompatNode>({
  createElement: (kind) => new CompatNode(kind),
  createTextNode: (text) => { const node = new CompatNode("literal"); node.props.text = text; return node },
  replaceText: (node, text) => { node.props.text = text },
  setProperty: (node, name, value) => { node.props[name] = value },
  insertNode(parent, node, anchor) {
    if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1)
    node.parent = parent
    parent.children.splice(anchor ? parent.children.indexOf(anchor) : parent.children.length, 0, node)
  },
  removeNode: (parent, node) => { parent.children.splice(parent.children.indexOf(node), 1); node.parent = undefined },
  isTextNode: (node) => node.kind === "literal",
  getParentNode: (node) => node.parent,
  getFirstChild: (node) => node.children[0],
  getNextSibling: (node) => node.parent?.children[node.parent.children.indexOf(node) + 1],
})
let measureCalls = 0
const inert: unknown = new Proxy(() => {}, { apply: () => { measureCalls++; return inert } })
mock.module("@opentui/core", () => ({ ...core, measureEditText: inert }))
mock.module("@opentui/solid", () => ({
  ...host,
  useRenderer: () => renderer,
  onResize: (callback: (width: number, height: number) => void) => { resize.push(callback) },
  createDynamic: (component: () => string, props: Record<string, unknown>) => {
    const node = host.createElement(component())
    host.spread(node, props)
    return node
  },
}))
type Layer = Parameters<Context["keymap"]["layer"]>[0]
let layer: Layer | undefined
let closed = 0
const opened: string[] = []
const color = core.RGBA.fromHex("#eeeeee")
const theme = {
  background: { base: core.RGBA.fromHex("#121212") },
  text: { base: color, muted: color, action: { primary: { base: color } }, feedback: { success: { base: color }, warning: { base: color }, error: { base: color } } },
}
const run = {
  runID: "run", name: "Native compatibility", generation: 1, status: "paused", createdAt: 1, updatedAt: 2,
  nodes: Array.from({ length: 8 }, (_, index) => ({ id: `node-${index}`, kind: "agent", agent: "quick", model: "openai/gpt-6", status: "completed", dependsOn: [], attempt: 1, task: "# Task", result: JSON.stringify({ text: "# Result" }), sessionID: `child-${index}`, worktree: true, reference: "@repo", branch: "feature/native" })),
}
const context = {
  renderer, theme, themeMode: "dark", location: { directory: "/project" },
  data: { session: { get: () => ({ location: { directory: "/project" } }) }, location: { default: () => ({ directory: "/project" }) } },
  client: { rpc: () => ({ snapshot: async () => ({ runs: [run], total: 1 }), list: async () => ({ runs: [run], total: 1 }), events: { on: () => () => {} } }) },
  ui: { dialog: { set: () => {}, clear: () => { closed++ } }, router: { current: () => ({ type: "session", sessionID: "owner" }), navigate: (route: { sessionID: string }) => opened.push(route.sessionID) } },
  keymap: { layer: (value: Layer) => { layer = value } },
}
mock.module("@opencode/plugin/tui", () => ({ usePlugin: () => context, Plugin: { define: (value: unknown) => value } }))
const { DagDialog } = await import("../../src/tui/dialog")
const { DagListDialog } = await import("../../src/tui/list")
const { ComposerLine, DagComposerStatus } = await import("../../src/tui/composer-line")
const { Capsule, CapsuleRow, roundedCapsuleSupport } = await import("../../src/tui/capsule")
const { createSlotPresence } = await import("../../src/tui/presence")
const { pixelCapsuleSupport } = await import("../../src/tui/pixel-capsule")
const pixel = pixelCapsuleSupport(renderer as unknown as core.CliRenderer)
const savedEnv = {
  TERM_PROGRAM: process.env.TERM_PROGRAM,
  WEZTERM_EXECUTABLE: process.env.WEZTERM_EXECUTABLE,
  KITTY_WINDOW_ID: process.env.KITTY_WINDOW_ID,
  GHOSTTY_RESOURCES_DIR: process.env.GHOSTTY_RESOURCES_DIR,
  TMUX: process.env.TMUX,
  STY: process.env.STY,
}
try {
  delete process.env.TMUX
  delete process.env.STY
  delete process.env.WEZTERM_EXECUTABLE
  delete process.env.KITTY_WINDOW_ID
  delete process.env.GHOSTTY_RESOURCES_DIR
  process.env.TERM_PROGRAM = "WezTerm"
  assert.deepEqual(pixel(), { supported: false, rounded: true, cellWidth: 24, cellHeight: 48 })
  assert.equal(roundedCapsuleSupport(renderer as unknown as core.CliRenderer)(), true, "rounded capsules detect WezTerm via env when nativeScene is absent")
  process.env.TMUX = "/tmp/tmux-501/default,1,0"
  assert.deepEqual(pixel(), { supported: false, rounded: false, cellWidth: 24, cellHeight: 48 })
  assert.equal(roundedCapsuleSupport(renderer as unknown as core.CliRenderer)(), false, "rounded capsules stay off inside tmux when nativeScene is absent")
  delete process.env.TMUX
  delete process.env.TERM_PROGRAM
  assert.equal(roundedCapsuleSupport(renderer as unknown as core.CliRenderer)(), false, "rounded capsules stay off on unknown terminal env when nativeScene is absent")
} finally {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}
const flush = async () => { for (let turn = 0; turn < 10; turn++) await Promise.resolve() }
const command = async (key: string) => {
  const current = layer!()
  assert.ok(current.enabled, `keymap disabled: ${key}`)
  const command = current.commands?.find((entry) => typeof entry.bind === "string" && entry.bind.split(",").includes(key) && (typeof entry.enabled !== "function" || entry.enabled()))
  assert.ok(command, `missing enabled command: ${key}`)
  await command.run?.()
  await flush()
}
const mount = (component: () => unknown) => {
  nodes.length = 0
  resize = []
  let dispose = () => {}
  createRoot((cleanup) => { dispose = cleanup; component() })
  return dispose
}
let dispose = mount(() => DagDialog({ sessionID: "owner", runID: "run" }))
try {
  await flush()
  const panel = nodes.find((node) => node.props.focusable)!
  assert.equal(panel.listenerCount("focused"), 1)
  assert.equal(panel.listenerCount("blurred"), 1)
  panel.blur()
  assert.equal(layer!().enabled, false)
  panel.focus()
  assert.equal(layer!().enabled, true)
  const mouse = panel.props.onMouseDown as (event: { button: number }) => void
  mouse({ button: 0 })
  await command("j")
  assert.equal(reveals.at(-1), "dag-dialog-node-node-1")
  await command("down")
  await command("up")
  await command("k")
  assert.equal(reveals.at(-1), "dag-dialog-node-node-0")
  await command("return")
  assert.ok(nodes.some((node) => node.kind === "markdown" && node.props.content === "# Result"), "selected reply renders as Markdown")
  assert.ok(nodes.filter((node) => node.kind === "markdown").every((node) => node.props.syntaxStyle === undefined))
  await command("t")
  await command("pageup")
  await command("pagedown")
  assert.ok(scrolls.some((amount) => amount < 0) && scrolls.some((amount) => amount > 0))
  await command("escape")
  await command("space")
  await command("d")
  await command("escape")
  assert.equal(closed, 1)
  for (const callback of resize) callback(80, 25)
  for (const node of nodes) for (const key of ["width", "height"]) {
    const value = node.props[key]
    if (typeof value === "number") assert.ok(Number.isFinite(value), `${node.kind}.${key} is NaN`)
  }
  assert.equal(measureCalls, 1, "inert measure is probed only once")
  dispose()
  assert.equal(panel.listenerCount("focused"), 0)
  assert.equal(panel.listenerCount("blurred"), 0)
  dispose = mount(() => {
    DagComposerStatus({ context: context as unknown as Context, sessionID: "owner", presence: createSlotPresence() })
    ComposerLine({ context: context as unknown as Context, run, theme, now: 1000, width: 100, onOpen: () => {} })
    Capsule({ text: "\u4e2d\u6587", rounded: false, bg: color, fg: color })
    CapsuleRow({ labels: [{ text: "\u4e2d\u6587", bg: color, fg: color }, { text: "native", bg: color, fg: color }], width: 20, rounded: false })
  })
  await flush()
  assert.equal(nodes.find((node) => node.props.id === "dag-composer-status")?.props.paddingBottom, 1)
  assert.ok(nodes.some((node) => node.kind === "box" && node.props.width === 6), "CJK capsule uses display cells plus two caps")
  for (const node of nodes) {
    if (typeof node.props.width === "number") assert.ok(Number.isFinite(node.props.width), "composer/capsule width is finite")
  }
  dispose()
  initiallyFocused = true
  dispose = mount(() => DagListDialog({ sessionID: "owner", onOpenRun: (id) => opened.push(id) }))
  await flush()
  const listPanel = nodes.find((node) => node.props.focusable)!
  assert.equal(listPanel.listenerCount("focused"), 1)
  assert.equal(layer!().enabled, true, "already-focused panels enable keyboard without another focus event")
  ;(listPanel.props.onMouseDown as (event: { button: number }) => void)({ button: 0 })
  await command("j")
  assert.equal(reveals.at(-1), "dag-list-run-run")
  const row = nodes.find((node) => node.props.id === "dag-list-run-run")!
  assert.equal(row.props.onMouseDown, undefined)
  ;(row.props.onMouseUp as (event: { button: number }) => void)({ button: 0 })
  assert.equal(opened.at(-1), "run")
  await command("return")
  await command("f")
  await command("escape")
  dispose()
  assert.equal(listPanel.listenerCount("focused"), 0)
  console.log("NATIVE_COMPAT_PASS: scene, focus, mouse, reveal, resize, widths, keyboard, cleanup")
} finally { dispose() }
