import { resolveImageRenderProtocol, type TerminalCapabilities } from "@opentui/core"
import { MODEL_ICON_PNG } from "./model-icons.generated"
import type { ThemeMode } from "./view"

export type ModelIconFamily = keyof typeof MODEL_ICON_PNG

export interface ModelIconSpec {
  readonly id: ModelIconFamily
  readonly label: string
  readonly glyph: string
  readonly color: { readonly light: string; readonly dark: string }
  readonly png: (mode: ThemeMode) => Uint8Array
}

function spec(id: ModelIconFamily, label: string, glyph: string, light: string, dark = light): ModelIconSpec {
  const decoded = new Map<string, Uint8Array>()
  return { id, label, glyph, color: { light, dark }, png(mode) {
    const encoded = (mode === "dark" ? MODEL_ICON_PNG[id].dark : undefined) ?? MODEL_ICON_PNG[id].light
    let bytes = decoded.get(encoded)
    if (!bytes) {
      bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0))
      decoded.set(encoded, bytes)
    }
    return bytes
  } }
}

export const MODEL_ICONS: Readonly<Record<ModelIconFamily, ModelIconSpec>> = {
  claude: spec("claude", "Claude", "✳", "#c96442", "#d97757"),
  openai: spec("openai", "OpenAI", "◎", "#202020", "#eeeeee"),
  gemini: spec("gemini", "Gemini", "✦", "#4285f4", "#8ab4f8"),
  deepseek: spec("deepseek", "DeepSeek", "◈", "#4d6bfe", "#8095ff"),
  kimi: spec("kimi", "Kimi", "◐", "#027aff", "#65a8ff"),
  qwen: spec("qwen", "Qwen", "❖", "#615ced", "#a19bff"),
  glm: spec("glm", "GLM", "◇", "#3859ff", "#8095ff"),
  grok: spec("grok", "Grok", "✕", "#202020", "#eeeeee"),
  minimax: spec("minimax", "MiniMax", "◉", "#f23f5d", "#ff7890"),
  mistral: spec("mistral", "Mistral", "▲", "#e85d04", "#ffad42"),
  meta: spec("meta", "Meta", "∞", "#0866ff", "#65a8ff"),
  cohere: spec("cohere", "Cohere", "◈", "#39594d", "#8fc8ab"),
  perplexity: spec("perplexity", "Perplexity", "✶", "#20808d", "#65c8d0"),
}

export const families: readonly [ModelIconFamily, RegExp, RegExp][] = [
  ["claude", /^claude/, /^anthropic(?:$|-)/],
  ["openai", /^(?:gpt-|codex|o[134](?:$|[-.\d]))/, /^(?:openai|codex|proxy-codex)(?:$|-)/],
  ["gemini", /^gemini/, /^google(?:$|-)/],
  ["deepseek", /^deepseek/, /^(?:deepseek|ds)(?:$|-)/],
  ["kimi", /^(?:kimi|moonshot|k2p|k3)/, /^(?:kimi|moonshot)(?:$|-)/],
  ["qwen", /^(?:qwen|qwq)/, /^qwen(?:$|-)/],
  ["glm", /^(?:glm|chatglm|zhipu)/, /^(?:zai|zhipu|glm)(?:$|-)/],
  ["grok", /^grok/, /^xai(?:$|-)/],
  ["minimax", /^minimax/, /^minimax(?:$|-)/],
  ["mistral", /^(?:mistral|codestral|pixtral|devstral)/, /^mistral(?:$|-)/],
  ["meta", /^(?:llama|meta-)/, /^meta(?:$|-)/],
  ["cohere", /^(?:command|aya)/, /^cohere(?:$|-)/],
  ["perplexity", /^sonar/, /^perplexity(?:$|-)/],
]

export function resolveModelFamily(model: string): ModelIconFamily | undefined {
  const parts = model.trim().toLowerCase().split("#", 1)[0].split("/")
  const name = parts.pop() ?? ""
  return families.find(([, pattern]) => pattern.test(name))?.[0]
    ?? families.find(([, , provider]) => parts.some((part) => provider.test(part)))?.[0]
}

export function supportsPixelModelIcons(capabilities: TerminalCapabilities | null | undefined, hasResolution: boolean): boolean {
  if (!hasResolution || !capabilities || capabilities.multiplexer === "tmux") return false
  const protocol = resolveImageRenderProtocol("auto", capabilities, hasResolution)
  return protocol === "kitty" || protocol === "sixel"
}
