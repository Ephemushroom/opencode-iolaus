import assert from "node:assert/strict"
import { PassThrough } from "node:stream"
import type { Context } from "@opencode/plugin/tui/context"
import { createCliRenderer, RGBA } from "@opentui/core"
import { render } from "@opentui/solid"
import { createSignal } from "solid-js"
import { SidebarView } from "../../src/tui/sidebar"
import type { DagViewRun } from "../../src/tui/view"

const stdin = new PassThrough(), stdout = new PassThrough()
let output = ""
stdout.on("data", chunk => { output += chunk.toString() })
const renderer = await createCliRenderer({
  stdin: stdin as unknown as NodeJS.ReadStream, stdout: stdout as unknown as NodeJS.WriteStream,
  width: 38, height: 24, environment: { TERM: "xterm-kitty" }, kittyImageTransport: "raw",
  exitSignals: [], exitOnCtrlC: false, useMouse: false, consoleMode: "disabled",
})
const context = { renderer, themeMode: "light", keymap: { shortcuts: () => [] } } as unknown as Context
const ink = { base: RGBA.fromHex("#333333") }
const theme = { background: { base: RGBA.fromHex("#f2f2f2") }, border: ink,
  text: { ...ink, muted: ink.base, action: { primary: ink }, feedback: { success: ink, warning: ink, error: ink, info: ink } } }
const recent: DagViewRun = { runID: "recent", name: "PR #406", status: "completed", createdAt: 0, updatedAt: 345000, generation: 1,
  nodes: ["google/gemini-3-pro", "proxy-codex/gpt-6.3-astra"].map((model, i) => ({ id: `n${i}`, kind: "agent", agent: "quick", model, status: "completed", attempt: 1, dependsOn: [] })) }
const [runs, setRuns] = createSignal([recent])
const [width, setWidth] = createSignal(38)
async function frame() {
  renderer.requestRender()
  await renderer.idle()
  const commands = [...output.matchAll(/\x1b_G([^;\x1b]*)(?:;[^\x1b]*)?\x1b\\/g)].map(m => m[1])
  output = ""
  return commands.filter(cmd => /a=[ptd],/.test(cmd))
}
try {
  stdin.write("\x1b_Gi=31337;OK\x1b\\")
  await Bun.sleep(50)
  assert.equal(renderer.capabilities?.kitty_graphics, true)
  await render(() => <box width={width()}><SidebarView context={context} theme={theme} runs={runs()} total={runs().length}
    status="ready" now={355000} open={() => {}} openList={() => {}} /></box>, renderer)
  assert.deepEqual(await frame(), [], "do not emit provisional placements")
  stdin.write("\x1b[4;1056;646t")
  await Bun.sleep(50)
  const first = await frame()
  const strip = first.find(cmd => cmd.includes("a=p,") && cmd.includes("c=10,r=1") && cmd.includes("w=170,h=44"))
  assert.ok(strip, first.join("\n"))
  assert.ok(!first.some(cmd => cmd.includes("a=p,") && cmd.includes("c=2,r=1")))
  const identity = strip.match(/i=\d+,p=\d+,/)![0]
  setRuns([structuredClone(recent)])
  assert.deepEqual(await frame(), [], "no reupload, deletion or reposition for an unchanged snapshot")
  setWidth(37)
  const moved = await frame()
  const remove = moved.findIndex(cmd => cmd.includes("a=d,") && cmd.includes(identity))
  assert.ok(remove >= 0 && moved.findIndex(cmd => cmd.includes("a=p,") && cmd.includes(identity)) > remove, moved.join("\n"))
  assert.ok(!moved.some(cmd => cmd.includes("a=t,") && cmd.includes("s=170,v=44")))
  const reviewed: DagViewRun = { ...recent, nodes: [recent.nodes[0], { ...recent.nodes[1], kind: "judge", review: { round: 2, verdict: "pass" } }] }
  setRuns([reviewed])
  assert.ok((await frame()).some(cmd => cmd.includes("a=p,")), "the new review pill is visible")
  setRuns([structuredClone(reviewed)])
  assert.deepEqual(await frame(), [], "a repeated R2 pass snapshot must not touch Kitty placements")
  console.log("SIDEBAR_PLACEMENTS_PASS: Kitty resolution, opaque tail, stable snapshot, one-cell move")
} finally {
  renderer.destroy()
  await renderer.closed
  stdin.destroy(); stdout.destroy()
}
