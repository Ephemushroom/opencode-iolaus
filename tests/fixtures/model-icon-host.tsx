import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { Plugin } from "@opencode/plugin/tui"
import { ImageRenderable, type Renderable } from "@opentui/core"
import { setRendererCapabilities } from "@opentui/core/testing"
import { For, createSignal } from "solid-js"
import { ModelIcon } from "../../src/tui/model-icon"
import { MODEL_ICONS } from "../../src/tui/model-icons"
import type { ThemeMode } from "../../src/tui/view"

export default Plugin.define({ id: "iolaus.qa.model-icons", setup(context) {
  context.keymap.layer(() => ({ commands: [{ bind: "f8", run: async () => {
    const renderer = context.renderer
    const original = renderer.capabilities
    const listeners = renderer.listenerCount("capabilities")
    const checks: string[] = []
    let panel: Renderable | undefined
    const [mode, setMode] = createSignal<ThemeMode>("light")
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
          <ModelIcon model={spec.id === "meta" ? "llama-4" : spec.id === "openai" ? "gpt-6" : spec.id === "cohere" ? "command-r" : spec.id === "perplexity" ? "sonar" : spec.id} renderer={renderer} theme={context.theme} mode={mode()} />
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
        assert.equal(image.width, 2)
        assert.equal(image.height, 1)
        assert.equal(image.loadError, null)
      }
      checks.push("all 13 families upgrade to loaded native Kitty images on the real host")
      const light = images()[1].image!.raw().data
      setMode("dark")
      await settle()
      assert.notDeepEqual(images()[1].image!.raw().data, light)
      checks.push("mounted OpenAI image switches to its dark variant")
      capabilities(true, "tmux")
      await settle()
      assert.equal(images().length, 0)
      checks.push("tmux downgrades all native images to text")
    } catch (error) { failure = String(error) }
    finally {
      context.ui.dialog.clear()
      renderer.emit("capabilities", setRendererCapabilities(renderer, original ?? {}))
      await settle()
      if (renderer.listenerCount("capabilities") !== listeners) failure ??= "capability listener leaked"
      writeFileSync(process.env.IOLAUS_QA_ICONS!, JSON.stringify({ verdict: failure ? "FAIL" : "PASS", checks, failure, listenersBefore: listeners, listenersAfter: renderer.listenerCount("capabilities") }, null, 2))
    }
  } }] }))
} })
