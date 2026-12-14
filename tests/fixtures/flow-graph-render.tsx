import assert from "node:assert/strict"
import type { Context } from "@opencode/plugin/tui/context"
import { RGBA, ScrollBoxRenderable, type Renderable } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import { render } from "@opentui/solid"
import { Show, createMemo, createSignal } from "solid-js"
import { FlowGraph, type FlowGraphHandle } from "../../src/tui/flow-graph"
import { detailLayout } from "../../src/tui/layout"
import type { DagViewRun } from "../../src/tui/view"

const setup = await createTestRenderer({ width: 60, height: 20 })
const { renderer } = setup
const context = { renderer, themeMode: "dark" } as Context
const text = RGBA.fromHex("#eeeeee")
const theme = () => ({
  background: { base: RGBA.fromHex("#121212") },
  text: { base: text, muted: text, action: { primary: { base: text } }, feedback: { success: { base: text }, warning: { base: text }, error: { base: text } } },
})
const [run, setRun] = createSignal<DagViewRun>({
  runID: "run", name: "Graph regression", generation: 1, status: "paused", createdAt: 1, updatedAt: 2,
  nodes: Array.from({ length: 8 }, (_, index) => ({ id: `node-${index}`, kind: "gate", agent: "", model: "", status: "pending", dependsOn: index ? [`node-${index - 1}`] : [], attempt: 1 })),
})
const [selected, setSelected] = createSignal<string | undefined>("node-0")
const [width, setWidth] = createSignal(58)
const [height, setHeight] = createSignal(20)
const [bodyHeight, setBodyHeight] = createSignal(10)
const [detailOpen, setDetailOpen] = createSignal(false)
const [shown, setShown] = createSignal(true)
const layout = createMemo(() => detailLayout(width(), detailOpen()))
const current = createMemo(() => run().nodes.find((node) => node.id === selected()))
let graph: FlowGraphHandle | undefined
let contentHeight = 0
const descendants = (root: Renderable): Renderable[] => root.getChildren().flatMap((child) => [child, ...descendants(child)])
const scrollbox = () => descendants(renderer.root).find((node): node is ScrollBoxRenderable => node instanceof ScrollBoxRenderable)!
const frameBaseline = renderer.listenerCount("frame")
try {
  await render(() => <Show when={shown()}><FlowGraph context={context} theme={theme} run={run} current={current}
    selected={selected} layout={layout} contentWidth={width} terminalHeight={height} bodyHeight={bodyHeight}
    detailOpen={detailOpen} frame={() => 0} directory={() => "/project"} onSelect={setSelected}
    onContentHeight={(value) => { contentHeight = value }} ref={(handle) => { graph = handle }} /></Show>, renderer)
  await setup.flush()
  await setup.renderOnce()
  const initialHeight = contentHeight
  assert.ok(initialHeight > 10)
  graph!.scrollPage(1)
  await setup.flush()
  const scrolled = scrollbox().scrollTop
  assert.ok(scrolled > 0)
  assert.equal(renderer.listenerCount("frame"), frameBaseline)
  setRun((value) => ({ ...value, nodes: [...value.nodes, { ...value.nodes[7], id: "node-8", dependsOn: ["node-7"] }] }))
  await setup.flush()
  await setup.renderOnce()
  assert.ok(contentHeight > initialHeight, "graph update must actually remeasure content height")
  assert.equal(renderer.listenerCount("frame"), frameBaseline, "height-only remeasurement must not restart reveal")
  renderer.emit("frame")
  await setup.flush()
  assert.equal(scrollbox().scrollTop, scrolled, "remeasurement must retain the manual scroll offset")
  setBodyHeight(9)
  await setup.flush()
  assert.equal(renderer.listenerCount("frame"), frameBaseline, "body-height change alone is not a reveal trigger")
  assert.equal(scrollbox().scrollTop, scrolled)

  setSelected("node-8")
  await setup.flush()
  renderer.emit("frame")
  await setup.flush()
  assert.ok(scrollbox().scrollTop > scrolled, "selection must reveal the selected last card")
  graph!.scrollPage(-1)
  await setup.flush()
  setHeight(21)
  await setup.flush()
  renderer.emit("frame")
  await setup.flush()
  assert.match(setup.captureCharFrame(), /› node-8/, "terminal height must retrigger selected-card reveal")
  graph!.scrollPage(-1)
  setWidth(56)
  await setup.flush()
  renderer.emit("frame")
  await setup.flush()
  assert.match(setup.captureCharFrame(), /› node-8/, "content width must retrigger selected-card reveal")

  setDetailOpen(true)
  await setup.flush()
  assert.equal(scrollbox(), undefined, "narrow detail mode hides the graph")
  assert.equal(renderer.listenerCount("frame"), frameBaseline)
  setDetailOpen(false)
  await setup.flush()
  renderer.emit("frame")
  await setup.flush()
  assert.match(setup.captureCharFrame(), /› node-8/, "closing the narrow detail page reveals the same selection")
  setRun((value) => ({ ...value, observed: true, nodes: [{ ...value.nodes[0], id: "1-build-api", title: "**Build** `api`" }] }))
  setSelected("1-build-api")
  await setup.flush()
  assert.match(setup.captureCharFrame(), /#1 Build api/)
  assert.doesNotMatch(setup.captureCharFrame(), /\*\*|`/)
  setRun((value) => ({ ...value, observed: false, nodes: [{ ...value.nodes[0], id: "step_*_1", title: "*Inspect* `model_api_selection`" }] }))
  setSelected("step_*_1")
  await setup.flush()
  assert.match(setup.captureCharFrame(), /step_\*_1/)
  assert.match(setup.captureCharFrame(), /Inspect model_api_selection/)
  setRun(value => ({ ...value, nodes: [{ ...value.nodes[0], status: "waiting_approval" }] }))
  await setup.flush()
  assert.match(setup.captureCharFrame(), / a  approve   r  reject/)
  setWidth(26)
  await setup.flush()
  assert.match(setup.captureCharFrame(), / a    r /)
  assert.doesNotMatch(setup.captureCharFrame(), /approve|reject/)
  setRun(value => ({ ...value, nodes: [{ ...value.nodes[0], kind: "agent", status: "waiting_input",
    question: { phase: "awaiting_answer", text: "Choose", id: "q", createdAt: 1 } }] }))
  await setup.flush()
  assert.match(setup.captureCharFrame(), / i  reply/)
  setRun(value => ({ ...value, nodes: [{ ...value.nodes[0], status: "running", question: undefined,
    hostPrompts: [{ kind: "permission", id: "p", sessionID: "s", directory: "/project", action: "read", resources: [] }] }] }))
  await setup.flush()
  assert.match(setup.captureCharFrame(), / p  prompt/)
  setShown(false)
  await setup.flush()
  assert.equal(renderer.listenerCount("frame"), frameBaseline, "unmount removes the reveal listener")
  console.log("FLOW_GRAPH_RENDER_PASS: selection, resize, page restoration, manual scroll, height remeasurement, cleanup")
} finally {
  renderer.destroy()
}
