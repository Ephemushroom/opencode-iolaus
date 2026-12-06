import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { Plugin } from "@opencode/plugin/tui"
import { ImageRenderable, RGBA, type Renderable } from "@opentui/core"
import { setRendererCapabilities } from "@opentui/core/testing"
import { For, createSignal } from "solid-js"
import { ModelIcon, modelIconBackdrop } from "../../src/tui/model-icon"
import { MODEL_ICONS } from "../../src/tui/model-icons"
import type { ThemeMode } from "../../src/tui/view"

export default Plugin.define({ id: "iolaus.qa.model-icons", setup(context) {
  context.keymap.layer(() => ({ commands: [{ bind: "f8", run: async () => {
    const renderer = context.renderer
    const original = renderer.capabilities
    const events = ["capabilities", "resize", "frame"] as const
    const listeners = Object.fromEntries(events.map((event) => [event, renderer.listenerCount(event)]))
    const originalResolution = Object.getOwnPropertyDescriptor(renderer, "resolution")
    let resolution: { width: number; height: number } | null = null
    Object.defineProperty(renderer, "resolution", { configurable: true, get: () => resolution })
    const checks: string[] = []
    let panel: Renderable | undefined
    const [mode, setMode] = createSignal<ThemeMode>("light")
    const surface = context.theme.surface?.("dialog") ?? context.theme
    const [background, setBackground] = createSignal(surface.background.base)
    const theme = () => ({ ...surface, background: { ...surface.background, base: background() } })
    const descendants = (root: Renderable): Renderable[] => root.getChildren().flatMap((child) => [child, ...descendants(child)])
    const images = () => panel ? descendants(panel).filter((item): item is ImageRenderable => item instanceof ImageRenderable) : []
    const settle = async () => {
      renderer.requestRender()
      await new Promise((done) => setTimeout(done, 100))
      await renderer.idle()
      await Promise.all(images().map((image) => image.loadPromise))
    }
    const capabilities = (kitty_graphics: boolean, multiplexer: "none" | "tmux" = "none") => {
      renderer.emit("capabilities", setRendererCapabilities(renderer, { kitty_graphics, multiplexer }))
    }
    let failure: string | undefined
    try {
      capabilities(false)
      context.ui.dialog.show(() => <box ref={(value) => { panel = value }} flexDirection="column">
        <text>Model icon host probe</text>
        <For each={Object.values(MODEL_ICONS)}>{(spec) => <box flexDirection="row" gap={1}>
          <ModelIcon model={spec.id === "meta" ? "llama-4" : spec.id === "openai" ? "gpt-6" : spec.id === "cohere" ? "command-r" : spec.id === "perplexity" ? "sonar" : spec.id} renderer={renderer} theme={theme()} mode={mode()} />
          <text>{spec.label}</text>
        </box>}</For>
      </box>)
      await settle()
      assert.equal(images().length, 0)
      checks.push("all families use text before pixel capabilities")
      capabilities(true)
      await settle()
      assert.equal(images().length, 13)
      for (const image of images()) {
        assert.equal(image.effectiveProtocol, "kitty")
        assert.equal(image.image?.width, 48)
        assert.equal(image.image?.height, 48)
        assert.equal(image.image?.info().hasAlpha, false)
        assert.deepEqual([...image.image!.raw().data.slice(0, 4)], [...modelIconBackdrop(background(), mode()), 255])
        assert.equal(image.fit, "fill")
        assert.equal(image.width, 2)
        assert.equal(image.height, 1)
        assert.equal(image.loadError, null)
      }
      checks.push("all 13 families upgrade to loaded native Kitty images on the real host")
      const unresolved = images()[0].source
      resolution = { width: renderer.terminalWidth * 10, height: renderer.terminalHeight * 20 }
      await settle()
      for (const image of images()) {
        assert.equal(image.image?.width, 20)
        assert.equal(image.image?.height, 20)
      }
      assert.notEqual(images()[0].source, unresolved)
      checks.push("late pixel resolution on a frame rebuilds opaque 20x20 canvases")
      resolution = { width: renderer.terminalWidth * 17, height: renderer.terminalHeight * 44 }
      renderer.emit("resize", renderer.terminalWidth, renderer.terminalHeight)
      await settle()
      for (const image of images()) {
        assert.equal(image.image?.width, 34)
        assert.equal(image.image?.height, 44)
      }
      const stable = images()[0].source
      await settle()
      assert.equal(images()[0].source, stable)
      checks.push("resize rebuilds 34x44 canvases and unchanged frames retain the image")
      setBackground(RGBA.fromHex("#fafafa"))
      await settle()
      for (const image of images()) assert.deepEqual([...image.image!.raw().data.slice(0, 4)], [250, 250, 250, 255])
      const lightSurface = images()[0].source
      setBackground(RGBA.fromHex("#18181b"))
      await settle()
      assert.notEqual(images()[0].source, lightSurface)
      for (const image of images()) {
        assert.deepEqual([...image.image!.raw().data.slice(0, 4)], [24, 24, 27, 255])
        assert.equal(image.image?.info().hasAlpha, false)
        assert.ok(image.image!.raw().data.every((channel, index) => index % 4 !== 3 || channel === 255))
      }
      checks.push("theme surface changes rebuild all images with exact opaque corner RGB")
      const light = images()[1].image!.raw().data
      setMode("dark")
      await settle()
      assert.notDeepEqual(images()[1].image!.raw().data, light)
      checks.push("mounted OpenAI image switches to its dark variant")
      renderer.emit("capabilities", setRendererCapabilities(renderer, { sixel: true, multiplexer: "none" }))
      await settle()
      for (const image of images()) {
        assert.equal(image.effectiveProtocol, "sixel")
        assert.equal(image.image?.width, 34)
        assert.equal(image.image?.height, 44)
        assert.equal(image.image?.info().hasAlpha, false)
      }
      checks.push("Sixel uses the same opaque surface-matched 34x44 composition")
      capabilities(true, "tmux")
      await settle()
      assert.equal(images().length, 0)
      checks.push("tmux downgrades all native images to text")
    } catch (error) { failure = String(error) }
    finally {
      context.ui.dialog.clear()
      if (originalResolution) Object.defineProperty(renderer, "resolution", originalResolution)
      else Reflect.deleteProperty(renderer, "resolution")
      renderer.emit("capabilities", setRendererCapabilities(renderer, original ?? {}))
      await settle()
      const after = Object.fromEntries(events.map((event) => [event, renderer.listenerCount(event)]))
      for (const event of events) if (after[event] !== listeners[event]) failure ??= `${event} listener leaked`
      writeFileSync(process.env.IOLAUS_QA_ICONS!, JSON.stringify({ verdict: failure ? "FAIL" : "PASS", checks, failure, listenersBefore: listeners, listenersAfter: after }, null, 2))
    }
  } }] }))
} })
