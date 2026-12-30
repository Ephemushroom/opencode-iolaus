import { expect, test } from "bun:test"
import { NativeImage, RGBA } from "@opentui/core"
import { createTerminalCapabilities, createTestRenderer } from "@opentui/core/testing"
import { acquireModelImage, modelIconBackdrop, modelIconCanvas, modelIconGeometry } from "../src/tui/model-icon"
import { MODEL_ICONS, resolveModelFamily, supportsPixelModelIcons } from "../src/tui/model-icons"
import { MODEL_ICON_PNG, MODEL_ICON_VERSION } from "../src/tui/model-icons.generated"
import { calibrateColor, contrastRatio, type DagTheme } from "../src/tui/view"

test("model brands follow model names before provider aliases, preserving nested IDs and variants", () => {
  const models = {
    claude: ["proxy-cc/claude-opus-5-5#high", "proxy-cc/claude-fable-5-2#xhigh", "anthropic/custom", "openrouter/anthropic/claude-sonnet-4"],
    openai: ["proxy-codex/gpt-6-astra#high", "codex/gpt-6.2-astra#high", "o1", "o3-mini", "o4-mini", "codex-max", "openai/custom", "proxy-codex/custom"],
    gemini: ["bryan/gemini-4-neon#xhigh", "bryan/gemini-4-hydrogen#low", "google/custom", "google-vertex/custom"],
    deepseek: ["ds-bryan/deepseek-flash#max", "ds-bryan/custom", "openai/deepseek-v3"],
    kimi: ["kimi-bryan/kimi-k3#high", "moonshot-v1", "k2p", "k3", "kimi-bryan/custom"],
    qwen: ["qwen-bryan/qwen3.8-max#high", "qwq-32b", "qwen-bryan/custom"],
    glm: ["zai-bryan/glm-5.3#high", "chatglm-3", "zhipu-v4", "zai-bryan/custom"],
    grok: ["xai-bryan/grok-4.6#xhigh", "xai/custom"],
    minimax: ["minimax-bryan/MiniMax-M4#high", "minimax-bryan/custom"],
    mistral: ["mistral-large", "codestral-latest", "pixtral-12b", "devstral-small"],
    meta: ["llama-4", "meta-llama/llama-3", "meta/custom"],
    cohere: ["command-r", "aya-expanse", "cohere/custom"],
    perplexity: ["sonar-pro", "perplexity/custom"],
  }
  for (const [family, ids] of Object.entries(models)) for (const id of ids) {
    expect(family).toBe(resolveModelFamily(id)!)
    expect(family).toBe(resolveModelFamily(` ${id.toUpperCase()} `)!)
  }
  for (const id of ["", "local/my-custom", "unknown/model#claude", "local/not-gpt", "o2custom"]) expect(resolveModelFamily(id)).toBeUndefined()
})

test("embedded LobeHub images decode natively to nonempty transparent 48x48 RGBA with cached variants", () => {
  expect(MODEL_ICON_VERSION).toBe("2.13.0")
  expect(Object.keys(MODEL_ICONS)).toHaveLength(13)
  for (const spec of Object.values(MODEL_ICONS)) for (const mode of ["light", "dark"] as const) {
    const bytes = spec.png(mode)
    expect(bytes).toBe(spec.png(mode))
    expect([...bytes.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
    const header = new DataView(bytes.buffer, bytes.byteOffset)
    expect(header.getUint32(16)).toBe(48)
    expect(header.getUint32(20)).toBe(48)
    expect(bytes[25]).toBe(6)
    const image = NativeImage.decode(bytes)
    try {
      expect(image.info()).toMatchObject({ width: 48, height: 48, hasAlpha: true, format: "png" })
      const alpha = image.raw().data.filter((_, index) => index % 4 === 3)
      expect(alpha.some((value) => value > 0)).toBe(true)
      expect(alpha.some((value) => value === 0)).toBe(true)
    } finally { image.dispose() }
  }
  for (const family of ["openai", "grok"] as const) {
    expect(MODEL_ICON_PNG[family].dark).toBeDefined()
    expect(MODEL_ICONS[family].png("light")).not.toEqual(MODEL_ICONS[family].png("dark"))
  }
})

test("fallback glyphs are one-cell BMP text and brand accents meet AA on both surfaces", () => {
  for (const spec of Object.values(MODEL_ICONS)) {
    expect(spec.glyph.length).toBe(1)
    expect(Bun.stringWidth(spec.glyph)).toBe(1)
    expect(/\p{Emoji_Presentation}/u.test(spec.glyph)).toBe(false)
    for (const mode of ["light", "dark"] as const) {
      const color = RGBA.fromHex(spec.color[mode])
      const theme: DagTheme = {
        background: { base: RGBA.fromHex(mode === "light" ? "#ffffff" : "#121212") },
        text: { base: color, muted: color, action: { primary: { base: color } }, feedback: { success: { base: color }, warning: { base: color }, error: { base: color } } },
      }
      expect(contrastRatio(calibrateColor(color, theme, mode), theme.background!.base)).toBeGreaterThanOrEqual(4.5)
    }
  }
})

test("pixel icons require resolved geometry for both Kitty and Sixel and always exclude tmux", () => {
  expect(supportsPixelModelIcons(createTerminalCapabilities({ kitty_graphics: true }), false)).toBe(false)
  expect(supportsPixelModelIcons(createTerminalCapabilities({ kitty_graphics: true }), true)).toBe(true)
  expect(supportsPixelModelIcons(createTerminalCapabilities({ sixel: true }), true)).toBe(true)
  expect(supportsPixelModelIcons(createTerminalCapabilities({ sixel: true }), false)).toBe(false)
  expect(supportsPixelModelIcons(createTerminalCapabilities({ kitty_graphics: true, multiplexer: "tmux" }), true)).toBe(false)
  expect(supportsPixelModelIcons(createTerminalCapabilities({ kitty_graphics: true, multiplexer: "tmux", image_protocol: "kitty" }), true)).toBe(false)
  expect(supportsPixelModelIcons(createTerminalCapabilities({ image_protocol: "blocks" }), true)).toBe(false)
  expect(supportsPixelModelIcons(null, true)).toBe(false)
  expect(supportsPixelModelIcons(undefined, false)).toBe(false)
})

test("pixel canvas matches terminal rounding and centers a bounded square icon", () => {
  for (const [cellWidth, cellHeight, width, height, size, left, top] of [
    [17, 44, 34, 44, 31, 1, 6],
    [12, 24, 24, 24, 18, 3, 3],
    [10, 16, 20, 16, 12, 4, 2],
    [8.5, 22, 17, 22, 15, 1, 3],
    [8.25, 21.5, 17, 22, 15, 1, 3],
    [0.1, 0.1, 1, 1, 1, 0, 0],
  ]) {
    const canvas = modelIconCanvas({ resolution: { width: cellWidth * 30, height: cellHeight * 6 }, terminalWidth: 30, terminalHeight: 6 })
    expect(canvas).toEqual({ width, height })
    expect(modelIconGeometry(canvas.width, canvas.height)).toEqual({ size, left, top })
  }
  const fallback = modelIconCanvas({ resolution: null, terminalWidth: 30, terminalHeight: 6 })
  expect(fallback).toEqual({ width: 48, height: 48 })
  expect(modelIconGeometry(fallback.width, fallback.height)).toEqual({ size: 36, left: 6, top: 6 })
})

test("surface backdrops flatten alpha over the mode fallback", () => {
  expect(modelIconBackdrop(undefined, "light")).toEqual([255, 255, 255])
  expect(modelIconBackdrop(undefined, "dark")).toEqual([18, 18, 18])
  expect(modelIconBackdrop(RGBA.fromHex("#fafafa"), "light")).toEqual([250, 250, 250])
  expect(modelIconBackdrop(RGBA.fromInts(100, 150, 200, 128), "light")).toEqual([177, 202, 227])
  expect(modelIconBackdrop(RGBA.fromInts(100, 150, 200, 128), "dark")).toEqual([59, 84, 109])
  expect(modelIconBackdrop(RGBA.fromInts(100, 150, 200, 0), "dark")).toEqual([18, 18, 18])
})

test("composed icons are opaque surface-matched squares cached by owner, background and geometry", async () => {
  const setup = await createTestRenderer({ width: 30, height: 6 })
  const leases: ReturnType<typeof acquireModelImage>[] = []
  const acquire = (spec: typeof MODEL_ICONS.claude, mode: "light" | "dark", bg: string, width: number, height: number) => {
    const lease = acquireModelImage(setup.renderer, spec, mode, { bg: RGBA.fromHex(bg), width, height })
    leases.push(lease)
    return lease
  }
  try {
    for (const spec of Object.values(MODEL_ICONS)) for (const mode of ["light", "dark"] as const) {
      const bg = mode === "light" ? "#efeff0" : "#232329"
      const backdrop = [...modelIconBackdrop(RGBA.fromHex(bg), mode), 255]
      const { image } = acquire(spec, mode, bg, 34, 44)
      expect(image.info()).toMatchObject({ width: 34, height: 44, hasAlpha: false })
      const { data } = image.raw()
      const { size, left, top } = modelIconGeometry(34, 44)
      let foreground = 0
      for (let row = 0; row < 44; row++) for (let column = 0; column < 34; column++) {
        const offset = (row * 34 + column) * 4
        expect(data[offset + 3]).toBe(255)
        const pixel = [...data.slice(offset, offset + 4)]
        if (column < left || column >= left + size || row < top || row >= top + size) expect(pixel).toEqual(backdrop)
        else if (pixel.some((channel, index) => channel !== backdrop[index])) foreground++
      }
      expect(foreground).toBeGreaterThan(0)
    }
    const first = acquire(MODEL_ICONS.claude, "light", "#fafafa", 34, 44)
    const shared = acquire(MODEL_ICONS.claude, "light", "#fafafa", 34, 44)
    expect(shared.image).toBe(first.image)
    expect(acquire(MODEL_ICONS.claude, "light", "#ffffff", 34, 44).image).not.toBe(first.image)
    expect(acquire(MODEL_ICONS.claude, "light", "#fafafa", 24, 24).image).not.toBe(first.image)
    first.release()
    await setup.renderer.idle()
    expect(shared.image.width).toBe(34)
  } finally {
    for (const lease of leases) lease.release()
    await setup.renderer.idle()
    for (const lease of leases) expect(() => lease.image.width).toThrow("disposed")
    await setup.dispose()
  }
})

test("real CLI renderer emits opaque Kitty RGB with exact pixel and cell placement", async () => {
  const child = Bun.spawn([process.execPath, "tests/fixtures/model-icon-protocol.ts"], { cwd: process.cwd(), stdout: "pipe", stderr: "pipe" })
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  expect({ code, stderr }).toEqual({ code: 0, stderr: "" })
  expect(stdout).toContain("MODEL_ICON_PROTOCOL_PASS")
}, 20000)

test("real Solid/OpenTUI icon mounts, upgrades, switches theme and releases native images", async () => {
  const child = Bun.spawn([process.execPath, "--preload", "@opentui/solid/preload", "tests/fixtures/model-icon-render.tsx"], { cwd: process.cwd(), stdout: "pipe", stderr: "pipe" })
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  expect({ code, stderr }).toEqual({ code: 0, stderr: "" })
  expect(stdout).toContain("MODEL_ICON_RENDER_PASS")
}, 20000)
