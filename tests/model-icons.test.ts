import { expect, test } from "bun:test"
import { NativeImage, RGBA } from "@opentui/core"
import { createTerminalCapabilities } from "@opentui/core/testing"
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

test("pixel icons require Kitty or resolved Sixel and always exclude tmux", () => {
  expect(supportsPixelModelIcons(createTerminalCapabilities({ kitty_graphics: true }), false)).toBe(true)
  expect(supportsPixelModelIcons(createTerminalCapabilities({ sixel: true }), true)).toBe(true)
  expect(supportsPixelModelIcons(createTerminalCapabilities({ sixel: true }), false)).toBe(false)
  expect(supportsPixelModelIcons(createTerminalCapabilities({ kitty_graphics: true, multiplexer: "tmux" }), true)).toBe(false)
  expect(supportsPixelModelIcons(createTerminalCapabilities({ kitty_graphics: true, multiplexer: "tmux", image_protocol: "kitty" }), true)).toBe(false)
  expect(supportsPixelModelIcons(createTerminalCapabilities({ image_protocol: "blocks" }), true)).toBe(false)
  expect(supportsPixelModelIcons(null, true)).toBe(false)
  expect(supportsPixelModelIcons(undefined, false)).toBe(false)
})

test("real Solid/OpenTUI icon mounts, upgrades, switches theme and releases native images", async () => {
  const child = Bun.spawn([process.execPath, "--preload", "@opentui/solid/preload", "tests/fixtures/model-icon-render.tsx"], { cwd: process.cwd(), stdout: "pipe", stderr: "pipe" })
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  expect({ code, stderr }).toEqual({ code: 0, stderr: "" })
  expect(stdout).toContain("MODEL_ICON_RENDER_PASS")
}, 20000)
