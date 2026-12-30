import assert from "node:assert/strict"
import type { Context } from "@opencode/plugin/tui/context"
import { ImageRenderable, RGBA, type Renderable } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities } from "@opentui/core/testing"
import { render } from "@opentui/solid"
import { createSignal } from "solid-js"
import { ReviewPill, reviewPillWidth } from "../../src/tui/review-pill"
import type { DagViewRun } from "../../src/tui/view"

for (const key of ["TMUX", "STY", "TERM_PROGRAM", "KITTY_WINDOW_ID", "WEZTERM_EXECUTABLE", "GHOSTTY_RESOURCES_DIR"]) delete process.env[key]
const setup = await createTestRenderer({ width: 40, height: 4 })
const { renderer } = setup
const context = { renderer, themeMode: "dark" } as Context
const text = RGBA.fromHex("#eeeeee")
const theme = { background: { base: RGBA.fromHex("#121212") }, text: { base: text, muted: text, action: { primary: { base: text } },
  feedback: { success: { base: text }, warning: { base: text }, error: { base: text } } } }
const sample = (status: string, round?: number, verdict?: "pass" | "fail"): DagViewRun => ({
  runID: "test", name: "Review", status: "running", generation: 1, createdAt: 1, updatedAt: 2,
  nodes: [{ id: "review", title: "Review", kind: "judge", status, attempt: 1, dependsOn: [], review: { round, verdict } }],
})
const [run, setRun] = createSignal(sample("pending"))
const [limit, setLimit] = createSignal(40)
const images = (root: Renderable): ImageRenderable[] => root.getChildren().flatMap((child) => child instanceof ImageRenderable ? [child] : images(child))
let width = -1
try {
  setRendererCapabilities(renderer, { terminal: { name: "unknown" } })
  await render(() => <box flexDirection="row"><ReviewPill context={context} theme={theme} run={run()} maxWidth={limit()} onWidth={(n) => { width = n }} /></box>, renderer)
  for (const [value, label] of [[sample("pending"), ""], [sample("running", 2), "R2 reviewing"], [sample("waiting_input", 2), "R2 waiting"],
    [sample("failed"), "Review error"], [sample("completed", 1), "R1 no verdict"], [sample("completed", 2, "fail"), "R2 fail"],
    [sample("skipped"), "Skipped"], [sample("reused"), "Reused"], [sample("cancelled"), "Cancelled"], [sample("completed", 1, "pass"), "R1 pass"]] as const) {
    setRun(value); await setup.flush()
    assert.equal(setup.captureCharFrame().trim(), label)
    assert.equal(width, reviewPillWidth(value))
    assert.equal(width, label ? label.length + 2 : 0)
  }
  renderer.emit("capabilities", setRendererCapabilities(renderer, { kitty_graphics: true }))
  await setup.flush()
  assert.equal(images(renderer.root).length, 0)
  assert.equal(setup.captureCharFrame().trim(), "R1 pass")
  Object.defineProperty(renderer, "resolution", { configurable: true, value: { width: renderer.terminalWidth * 24, height: renderer.terminalHeight * 48 } })
  renderer.emit("resize", renderer.width, renderer.height)
  await setup.flush()
  assert.equal(images(renderer.root).length, 1)
  assert.ok(width > 0 && width < 9)
  setLimit(width)
  images(renderer.root)[0].onError?.(new Error("QA image failure"))
  await setup.flush()
  assert.equal(images(renderer.root).length, 0)
  assert.equal(width, 0)
  setLimit(9); await setup.flush()
  assert.equal(setup.captureCharFrame().trim(), "R1 pass")
  assert.equal(width, 9)
  setRun(sample("failed")); await setup.flush()
  assert.equal(images(renderer.root).length, 1)
  assert.equal(width, 3)
  console.log("REVIEW_PILL_PASS")
} finally {
  await setup.dispose()
}
