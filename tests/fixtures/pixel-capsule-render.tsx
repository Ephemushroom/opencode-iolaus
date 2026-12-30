import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import type { Context } from "@opencode/plugin/tui/context"
import { ImageRenderable, NativeImage, RGBA, type Renderable } from "@opentui/core"
import { createTestRenderer, setRendererCapabilities } from "@opentui/core/testing"
import { render } from "@opentui/solid"
import { For, Show, createSignal } from "solid-js"
import { PixelCapsule, pixelCapsuleSupport } from "../../src/tui/pixel-capsule"
import { capsuleVerticalBounds, pixelCapsuleCols, rasterizeCapsule } from "../../src/tui/capsule-raster"
import { measureCapsuleInk } from "./capsule-measure"
import { DagComposerStatus } from "../../src/tui/composer-line"
import { createSlotPresence } from "../../src/tui/presence"
import { capsuleColors, type ThemeMode, type DagViewRun } from "../../src/tui/view"

for (const key of ["TMUX", "STY", "TERM_PROGRAM", "WEZTERM_EXECUTABLE", "KITTY_WINDOW_ID", "GHOSTTY_RESOURCES_DIR"]) delete process.env[key]
const setup = await createTestRenderer({ width: 100, height: 30 })
const { renderer } = setup
let resolution: { width: number; height: number } | null = null
Object.defineProperty(renderer, "resolution", { configurable: true, get: () => resolution })
const [shown, setShown] = createSignal(true)
const [mode, setMode] = createSignal<ThemeMode>("dark")
const [background, setBackground] = createSignal("#121212")
const [badges, setBadges] = createSignal([
  { text: "Flow", icon: "◈", width: 8 }, { text: "Calls", icon: "↳", width: 9 },
  { text: "0/3", icon: "▶", width: 7 }, { text: "2/3", icon: "▶", width: 7 }, { text: "3/3", width: 5 }, { text: "0/0", width: 5 },
  { text: "4/5", icon: "⏸", width: 7 }, { text: "0/1", icon: "?", width: 7 }, { text: "1/3", icon: "✗", width: 7 },
  { text: "12/40", width: 7 }, { text: "999/999", width: 9 },
])
const color = RGBA.fromHex("#bbbbbb")
const theme = () => ({ background: { base: RGBA.fromHex(background()) }, text: { base: color, muted: color, action: { primary: { base: color } }, feedback: { success: { base: color }, warning: { base: color }, error: { base: color } } } })
const run: DagViewRun = { runID: "composer", name: "Capsule QA", status: "running", generation: 1, nodes: [], createdAt: Date.now(), updatedAt: Date.now() }
const context = { renderer, get themeMode() { return mode() }, get theme() { return theme() }, location: { directory: "/project" },
  data: { session: { get: () => ({ location: { directory: "/project" } }) } },
  client: { rpc: () => ({ snapshot: async () => ({ runs: [run], total: 1 }), events: { on: () => () => {} } }) },
} as unknown as Context
const descendants = (root: Renderable): Renderable[] => root.getChildren().flatMap((child) => [child, ...descendants(child)])
const renderedImages = () => descendants(renderer.root).filter((node): node is ImageRenderable => node instanceof ImageRenderable)
const sources = new Set<NativeImage>()
const samples: { text: string; label: string; mode: ThemeMode; cellWidth: number; width: number; height: number; rgba: string }[] = []
const measurements: object[] = []
const badgeCount = badges().length
let captureSamples = true
const events = ["capabilities", "resize", "frame"] as const
const before = events.map((event) => renderer.listenerCount(event))
const capabilities = (protocol: "kitty" | "sixel" | "plain", tmux = false) => renderer.emit("capabilities", setRendererCapabilities(renderer, {
  terminal: { name: "WezTerm" }, kitty_graphics: protocol === "kitty", sixel: protocol === "sixel", ...(tmux ? { multiplexer: "tmux" } : {}),
}))
const inspect = async (protocol: "kitty" | "sixel") => {
  const images = renderedImages()
  assert.equal(images.length, badges().length + 3)
  assert.equal(images[badges().length + 1].width, 2, "Composer clock between kind and progress")
  for (const [index, image] of images.entries()) {
    await image.loadPromise
    assert.ok(image.source instanceof NativeImage)
    sources.add(image.source)
    assert.equal(image.effectiveProtocol, protocol)
    assert.equal(image.image!.info().hasAlpha, false)
    assert.equal(image.height, 1)
    const { data, width, height } = image.image!.raw()
    const expectedWidth = Math.round(image.width * (resolution ? resolution.width / renderer.terminalWidth : 24))
    assert.equal(width, expectedWidth)
    assert.equal(height, Math.round(resolution ? resolution.height / renderer.terminalHeight : 48))
    const surface = theme().background.base.toInts()
    const { pillTop, pillBottom, centerY } = capsuleVerticalBounds(height)
    for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) {
      const offset = (row * width + column) * 4
      assert.equal(data[offset + 3], 255)
      if (row < pillTop || row >= pillBottom) assert.deepEqual([...data.slice(offset, offset + 4)], surface)
    }
    if (index < badges().length) {
      const badge = badges()[index]
      assert.equal(image.width, pixelCapsuleCols(badge.text, badge.icon, badge.width, resolution!.width / renderer.terminalWidth, resolution!.height / renderer.terminalHeight))
      if (captureSamples && protocol === "kitty" && [2000, 1200, 3000].includes(resolution!.width)) {
        samples.push({ text: `${mode()} ${resolution!.width / renderer.terminalWidth}x${height} ${badge.icon ?? ""} ${badge.text}`, label: badge.text, mode: mode(), cellWidth: resolution!.width / renderer.terminalWidth, width, height, rgba: Buffer.from(data).toString("base64") })
        if (mode() === "dark" && resolution!.width === 2000) {
          const measured = measureCapsuleInk(rasterizeCapsule(badge.text, badge.icon, width, height, [0, 0, 0], [64, 64, 64], [255, 255, 255]), width, height)
          assert.ok(Math.abs(measured.leftPad - measured.rightPad) <= 2, badge.text)
          assert.ok(Math.abs(measured.inkCenterY - centerY) <= 1.5, badge.text)
          measurements.push({ text: badge.text, icon: badge.icon ?? null, width, height, pillTop, pillBottom, centerY, ...measured })
        }
      }
    }
  }
  assert.equal(renderer.root.findDescendantById("dag-composer-status")!.height, 1, "pixel Composer needs no extra row")
  return images.map((image) => image.source)
}
try {
  capabilities("plain")
  await render(() => <Show when={shown()}>{() => {
    const pixel = pixelCapsuleSupport(renderer)
    return <box backgroundColor={theme().background.base}>
    <For each={badges()}>{(badge) => <PixelCapsule {...badge} width={pixel().supported ? pixelCapsuleCols(badge.text, badge.icon, badge.width, pixel().cellWidth, pixel().cellHeight) : badge.width} fallbackWidth={badge.width} renderer={renderer} mode={mode()} rounded={false} surface={theme().background.base}
      {...capsuleColors(theme(), mode(), badge.text === "Flow" ? "flow" : badge.text === "Calls" ? "calls" : "warning")} />}</For>
    <DagComposerStatus context={context} sessionID="owner" presence={createSlotPresence()} />
  </box>}}</Show>, renderer)
  await setup.flush()
  assert.equal(renderedImages().length, 0)
  assert.match(setup.captureCharFrame(), /◈ Flow/)
  assert.match(setup.captureCharFrame(), /▶ 0\/3/)
  assert.equal(renderer.root.findDescendantById("dag-composer-status")!.height, 2, "text Composer adds a bottom row")
  capabilities("kitty")
  await setup.flush()
  assert.equal(renderedImages().length, 0)
  assert.match(setup.captureCharFrame(), /◈ Flow/)
  resolution = { width: renderer.terminalWidth * 17, height: renderer.terminalHeight * 44 }
  renderer.emit("frame")
  await setup.flush()
  await inspect("kitty")
  resolution = { width: renderer.terminalWidth * 17, height: Infinity }
  renderer.emit("resize", renderer.width, renderer.height)
  await setup.flush()
  assert.equal(renderedImages().length, 0)
  assert.match(setup.captureCharFrame(), /◈ Flow/)
  for (const protocol of ["kitty", "sixel"] as const) for (const nextMode of ["light", "dark"] as const) for (const [cellWidth, cellHeight] of [[20, 44], [16, 44], [24, 48], [12, 24], [30, 44]]) {
    setMode(nextMode); setBackground(nextMode === "light" ? "#ffffff" : "#121212")
    resolution = { width: cellWidth * renderer.terminalWidth, height: cellHeight * renderer.terminalHeight }
    capabilities(protocol)
    await setup.flush()
    const previous = await inspect(protocol)
    renderer.emit("frame")
    await setup.flush()
    assert.deepEqual(renderedImages().map((image) => image.source), previous, "unchanged frames retain cache entries")
  }
  captureSamples = false
  const old = renderedImages()[0].source
  setBackground("#283746")
  await setup.flush()
  await inspect("sixel")
  await renderer.idle()
  assert.ok(old instanceof NativeImage)
  assert.throws(() => old.width, /disposed/, "surface change retires old leases")
  resolution = { width: renderer.terminalWidth * 17, height: renderer.terminalHeight * 36 }
  renderer.emit("resize", renderer.width, renderer.height)
  await setup.flush()
  await inspect("sixel")
  resolution = { width: renderer.terminalWidth * 18, height: renderer.terminalHeight * 40 }
  renderer.emit("frame")
  await setup.flush()
  await inspect("sixel")
  resolution = { width: renderer.terminalWidth * 20, height: renderer.terminalHeight * 44 }
  renderer.emit("frame")
  await setup.flush()
  const broken = renderedImages()[0]
  assert.equal(broken.width, 6)
  broken.onError?.(new Error("QA image load failure"))
  await setup.flush()
  assert.match(setup.captureCharFrame(), /◈ Flow/, "image error restores text")
  assert.equal(renderedImages().length, badges().length + 2)
  capabilities("kitty", true)
  await setup.flush()
  assert.equal(renderedImages().length, 0)
  assert.equal(renderer.root.findDescendantById("dag-composer-status")!.height, 2)
  assert.match(setup.captureCharFrame(), /↳ Calls/)
  resolution = null
  capabilities("sixel")
  await setup.flush()
  assert.equal(renderedImages().length, 0)
  const listeners: number[][] = []
  resolution = { width: renderer.terminalWidth * 12, height: renderer.terminalHeight * 24 }
  capabilities("kitty")
  for (const count of [12, 200, 12, 200]) {
    setBadges(Array.from({ length: count }, () => ({ text: "0/0", width: 5 })))
    await setup.flush()
    const images = await inspect("kitty")
    assert.ok(images.slice(0, count).every((image) => image === images[0]), "large refreshes share identical badge images")
    listeners.push(events.map((event) => renderer.listenerCount(event)))
  }
  // Capsule and clock geometry each have one shared subscription, plus rounded-cap detection.
  assert.ok(listeners.every((counts) => counts.every((count, index) => count === before[index] + (index === 0 ? 3 : 2))), JSON.stringify(listeners))
  setShown(false)
  await setup.flush()
  await renderer.idle()
  for (const [index, event] of events.entries()) assert.equal(renderer.listenerCount(event), before[index])
  for (const source of sources) assert.throws(() => source.width, /disposed/, "all observed sources retire after unmount")
  const evidence = process.env.IOLAUS_QA_CHROME_EVIDENCE
  if (evidence) {
    mkdirSync(evidence, { recursive: true })
    const png = execFileSync("python3", ["-c", `
import base64, io, json, sys
from PIL import Image, ImageDraw, ImageFont
payload = json.load(sys.stdin)
samples, count = payload["samples"], payload["badgeCount"]
sheet_height = count * 52 * 2
canvas = Image.new("RGB", (1260, sheet_height + 260), "#808080")
draw = ImageDraw.Draw(canvas)
for index, sample in enumerate(samples):
    image = Image.frombytes("RGBA", (sample["width"], sample["height"]), base64.b64decode(sample["rgba"]))
    left = (index // count % 3) * 420
    top = (index // (count * 3) * count + index % count) * 52
    canvas.paste(image, (left+220, top+4))
    draw.text((left+6, top+18), sample["text"], fill="white")
labels = ["Flow", "Calls", "0/3", "2/3", "3/3", "4/5", "0/1", "1/3"]
font = ImageFont.truetype("/System/Library/Fonts/Monaco.ttf", 28)
text_bounds = font.getbbox("I5")
for mode_index, mode in enumerate(["light", "dark"]):
    top = sheet_height + mode_index * 126
    surface = "#ffffff" if mode == "light" else "#121212"
    foreground = "#202020" if mode == "light" else "#eeeeee"
    draw.rectangle((0, top, 1259, top+125), fill=surface)
    draw.text((12, top+6), "Inline alignment: 44px cells; cyan = 45.5% (20.02px); pill center = 20px; Monaco I5 calibrated to guide (not a Ghostty capture)", fill=foreground)
    left = 12
    for label in labels:
        sample = next(sample for sample in samples if sample["mode"] == mode and sample["cellWidth"] == 20 and sample["label"] == label)
        image = Image.frombytes("RGBA", (sample["width"], sample["height"]), base64.b64decode(sample["rgba"]))
        canvas.paste(image, (left, top+36))
        draw.text((left+4, top+92), label, fill=foreground)
        draw.text((left+sample["width"]+4, top+36+44*0.455-(text_bounds[1]+text_bounds[3])/2), "I5", font=font, fill=foreground)
        left += sample["width"] + 52
    guide = top + 36 + round(44 * 0.455)
    for column in range(0, 1260, 4):
        draw.point((column, guide), fill="#20a7ba")
canvas.save(sys.stdout.buffer, format="PNG", optimize=True)
`], { input: JSON.stringify({ samples, badgeCount }) })
    writeFileSync(`${evidence}/pixel-capsule-native-samples.png`, png)
    writeFileSync(`${evidence}/pixel-capsule-measurements.json`, JSON.stringify({ colors: { surface: 0, background: 64, ink: 255 }, inkThreshold: 96, pixelCenters: true, measurements }, null, 2))
    writeFileSync(`${evidence}/pixel-capsule-renderer.json`, JSON.stringify({ verdict: "PASS", protocols: ["kitty", "sixel"], geometry: [[20, 44], [16, 44], [24, 48], [12, 24], [30, 44]], retiredSources: sources.size, listeners, composerHeights: { pixel: 1, text: 2 }, imageErrorFallback: "6-column pixel Flow restores full 8-column text" }))
  }
  console.log(`PIXEL_CAPSULE_RENDER_PASS: Kitty/Sixel light/dark, exact opaque margins, error/tmux/plain fallback, composer padding, ${sources.size} sources retired, listeners ${JSON.stringify(listeners)}`)
} finally { await setup.dispose() }
