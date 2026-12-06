import assert from "node:assert/strict"
import { PassThrough } from "node:stream"
import { createCliRenderer, ImageRenderable, RGBA } from "@opentui/core"
import { acquireModelImage } from "../../src/tui/model-icon"
import { MODEL_ICONS } from "../../src/tui/model-icons"

const stdin = new PassThrough()
const stdout = new PassThrough()
let output = ""
stdout.on("data", (chunk) => { output += chunk.toString() })
const renderer = await createCliRenderer({
  stdin: stdin as unknown as NodeJS.ReadStream,
  stdout: stdout as unknown as NodeJS.WriteStream,
  width: 30,
  height: 6,
  environment: { TERM: "xterm-kitty" },
  kittyImageTransport: "raw",
  exitOnCtrlC: false,
  exitSignals: [],
  useMouse: false,
  consoleMode: "disabled",
})
let lease: ReturnType<typeof acquireModelImage> | undefined
try {
  stdin.write("\x1b_Gi=31337;OK\x1b\\\x1b[4;264;510t")
  await Bun.sleep(50)
  assert.equal(renderer.capabilities?.kitty_graphics, true)
  assert.deepEqual(renderer.resolution, { width: 510, height: 264 })
  lease = acquireModelImage(renderer, MODEL_ICONS.claude, "light", { bg: RGBA.fromHex("#fafafa") })
  const image = new ImageRenderable(renderer, { source: lease.image, width: 2, height: 1, fit: "fill", protocol: "kitty" })
  renderer.root.add(image)
  await image.loadPromise
  renderer.requestRender()
  await renderer.idle()
  const sequences = [...output.matchAll(/\x1b_G([^;\x1b]*)(?:;([^\x1b]*))?\x1b\\/g)]
  const upload = sequences.find((match) => match[1].includes("a=t") && match[1].includes("s=34,v=44"))
  assert.ok(upload, "missing 34x44 Kitty upload")
  assert.match(upload[1], /(?:^|,)f=24(?:,|$)/)
  const placement = sequences.find((match) => match[1].includes("a=p"))
  assert.ok(placement, "missing Kitty placement")
  assert.match(placement[1], /c=2,r=1/)
  assert.match(placement[1], /w=34,h=44/)
  assert.deepEqual([...Buffer.from(upload[2], "base64").subarray(0, 3)], [250, 250, 250])
  renderer.root.remove(image)
  image.destroy()
  lease.release()
  await renderer.idle()
} finally {
  lease?.release()
  renderer.destroy()
  await renderer.closed
  stdin.destroy()
  stdout.destroy()
}
console.log("MODEL_ICON_PROTOCOL_PASS")
