import ui from "@opencode/ui"
import {
  MODEL_ICON_META,
  MODEL_ICON_PNG,
  MODEL_ICON_VERSION,
  modelIconDataUrl,
  resolveModelFamily,
  type ModelIconFamily,
  type ModelIconMeta,
} from "./model-icons.generated"

export { MODEL_ICON_META, MODEL_ICON_PNG, MODEL_ICON_VERSION, modelIconDataUrl, resolveModelFamily }
export type { ModelIconFamily, ModelIconMeta }

export interface ModelIconRenderer {
  readonly versionFor: (models: readonly string[], dark: boolean) => string
  readonly render: (model: string | undefined, dark: boolean, size?: number) => UiNode | null
  readonly dispose: () => void
}

export function createModelIconRenderer(images: Pick<ImagesService, "Load" | "State" | "Release">): ModelIconRenderer {
  const cache = new Map<string, ImageId>()

  function getOrLoad(family: ModelIconFamily, dark: boolean): ImageId {
    const asset = MODEL_ICON_PNG[family]
    const variant = dark && asset.dark ? "dark" : "light"
    const key = `${family}:${variant}`
    let handle = cache.get(key)
    if (!handle) {
      handle = images.Load(modelIconDataUrl(family, dark), { maxSize: 48 })
      cache.set(key, handle)
    }
    return handle
  }

  function renderFallback(meta: ModelIconMeta, dark: boolean, size: number): UiNode {
    return ui.text(meta.glyph, {
      size: Math.max(11, Math.round(size * 0.9)),
      weight: "semibold",
      color: ui.hex(dark ? meta.color.dark : meta.color.light),
      noWrap: true,
      label: meta.label,
    })
  }

  return {
    versionFor(models, dark) {
      const statuses: string[] = []
      const seen = new Set<string>()
      for (let i = 0; i < models.length; i++) {
        const family = resolveModelFamily(models[i])
        if (!family || seen.has(family)) continue
        seen.add(family)
        const handle = getOrLoad(family, dark)
        const state = images.State(handle)
        statuses.push(`${family}:${state.status}`)
      }
      return `${dark ? "d" : "l"}:${statuses.join(",")}`
    },

    render(model, dark, size = 15) {
      if (!model) return null
      const family = resolveModelFamily(model)
      if (!family) return null
      const meta = MODEL_ICON_META[family]
      const handle = getOrLoad(family, dark)
      const state = images.State(handle)
      if (state.status === "failed") {
        return renderFallback(meta, dark, size)
      }
      return ui.image(
        {
          image: handle,
          w: size,
          h: size,
          fit: "contain",
          label: meta.label,
          help: `${meta.label} (${model})`,
        },
        renderFallback(meta, dark, size),
      )
    },

    dispose() {
      for (const handle of cache.values()) {
        try {
          images.Release(handle)
        } catch {
          // Ignore release failures during teardown.
        }
      }
      cache.clear()
    },
  }
}
