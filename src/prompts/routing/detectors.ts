function extractModelName(model: string): string {
  return model.includes("/") ? (model.split("/").pop() ?? model) : model
}

export function isGptModel(model: string): boolean {
  const modelName = extractModelName(model).toLowerCase()
  return modelName.includes("gpt")
}

export function isClaudeOpus47Model(model: string): boolean {
  const modelName = extractModelName(model).toLowerCase().replaceAll(".", "-")
  return modelName.includes("claude-opus-4-7")
}

const GPT_NATIVE_SISYPHUS_RE = /gpt-5[.-](?:(?:3[.-])?codex|[4-9]|\d{2,})/i

export function isGptNativeSisyphusModel(model: string): boolean {
  const modelName = extractModelName(model).toLowerCase()
  return GPT_NATIVE_SISYPHUS_RE.test(modelName)
}

export function isGpt5_5Model(model: string): boolean {
  const modelName = extractModelName(model).toLowerCase()
  return modelName.includes("gpt-5.5") || modelName.includes("gpt-5-5")
}

export function isGpt5_6Model(model: string): boolean {
  const modelName = extractModelName(model).toLowerCase()
  return modelName.includes("gpt-5.6") || modelName.includes("gpt-5-6")
}

export function isGpt6Model(model: string): boolean {
  const modelName = extractModelName(model).toLowerCase()
  return modelName.includes("gpt-6")
}

export function isKimiK2Model(model: string): boolean {
  const modelName = extractModelName(model).toLowerCase()
  if (modelName.includes("kimi")) return true
  if (/k2[-.]?p[567]/.test(modelName)) return true
  return false
}

/**
 * Kimi Code addresses its models by rolling product ids that carry no version
 * signal. Moonshot upgraded `kimi-for-coding` to K2.8 Preview in place on
 * 2026-09-11 and left `kimi-for-coding-highspeed` on K2.7 Code HighSpeed.
 * https://www.kimi.com/code/docs/en/kimi-code/models.html (checked 2026-09-18)
 */
const KIMI_CODE_K27_MODEL_ID = "kimi-for-coding-highspeed"
const KIMI_CODE_K28_MODEL_ID = "kimi-for-coding"

export function isKimiK27Model(model: string): boolean {
  const modelName = extractModelName(model).toLowerCase()
  if (modelName === KIMI_CODE_K27_MODEL_ID) return true
  if (/kimi-k2[.\-]?7/.test(modelName)) return true
  if (/k2[-.]?p7/.test(modelName)) return true
  return false
}

export function isKimiK28Model(model: string): boolean {
  const modelName = extractModelName(model).toLowerCase()
  if (modelName === KIMI_CODE_K28_MODEL_ID) return true
  if (/kimi-k2[.\-]?8/.test(modelName)) return true
  if (/k2[-.]?p8/.test(modelName)) return true
  return false
}

/**
 * K2.7 Code and K2.8 Preview share one prompt. K2.8 is an efficiency and
 * context upgrade inside the same K2 coding family, not a new prompting
 * contract, so every prompt-routing site treats the two as one family.
 */
export function isKimiK2CodeModel(model: string): boolean {
  return isKimiK27Model(model) || isKimiK28Model(model)
}

export function isKimiK3Model(model: string): boolean {
  const modelName = extractModelName(model).toLowerCase()
  if (/kimi-k3/.test(modelName)) return true
  if (/k3[-.]?p?\d*$/.test(modelName)) return true
  return false
}

export function isMiniMaxModel(model: string): boolean {
  const modelName = extractModelName(model).toLowerCase()
  return modelName.includes("minimax")
}

export function isGlmModel(model: string): boolean {
  const modelName = extractModelName(model).toLowerCase()
  return modelName.includes("glm")
}

/**
 * Grok 4.5 / 4.6 need a digit boundary after the minor version: the xAI catalog
 * also ships grok-4.20 (and grok-4.1/4.2/4.3 fast tiers), so a bare substring
 * match on "grok-4-5" would swallow future grok-4.5x ids and "grok-4-2" would
 * swallow grok-4.20 today. Suffixed ids (grok-4.5-fast) still match.
 */
const GROK_45_RE = /grok-4-5(?![0-9])/
const GROK_46_RE = /grok-4-6(?![0-9])/

export function isGrok45Model(model: string): boolean {
  const modelName = extractModelName(model).toLowerCase().replaceAll(".", "-")
  return GROK_45_RE.test(modelName)
}

export function isGrok46Model(model: string): boolean {
  const modelName = extractModelName(model).toLowerCase().replaceAll(".", "-")
  return GROK_46_RE.test(modelName)
}

const GEMINI_PROVIDERS = ["google/", "google-vertex/"] as const

export function isGeminiModel(model: string): boolean {
  if (GEMINI_PROVIDERS.some((prefix) => model.startsWith(prefix))) return true

  if (
    model.startsWith("github-copilot/") &&
    extractModelName(model).toLowerCase().startsWith("gemini")
  )
    return true

  const modelName = extractModelName(model).toLowerCase()
  return modelName.startsWith("gemini-")
}
