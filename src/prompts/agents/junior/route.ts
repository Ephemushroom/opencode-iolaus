import { resolvePromptModel, type PromptModel } from "../../routing/lanes"
import { resolvePromptAppend } from "../../sections/prompt-append"
import { publicWorker, workerEmphasis, workerIdentity } from "../hephaestus/worker"

export type SisyphusJuniorPromptSource = "default" | "gpt" | "gpt-5-5" | "gpt-6-astra" | "gpt-6-3-astra" | "gpt-5-4" | "gemini"

export function getSisyphusJuniorPromptSource(model = ""): SisyphusJuniorPromptSource {
  const { identity, lane, idiom } = resolvePromptModel(model)
  if (idiom === "google") return "gemini"
  if (lane?.lane === "gpt-6-astra" || lane?.lane === "gpt-6-3-astra") return lane.lane
  if (identity.vendor !== "openai" || !identity.className) return "default"
  const [major, minor] = identity.version
  if (major === 6 || (major === 5 && (minor === 5 || minor === 6))) return "gpt-5-5"
  if (major === 5 && minor === 4) return "gpt-5-4"
  return "gpt"
}

export function juniorCalibration(model: PromptModel): string {
  return [workerIdentity("Sisyphus-Junior", model), workerEmphasis(model, "Sisyphus-Junior")].filter(Boolean).join(" ")
}

export function buildSisyphusJuniorPrompt(model: string | undefined, promptAppend?: string): string {
  const resolved = resolvePromptModel(model ?? "")
  const prompt = publicWorker(resolved, juniorCalibration(resolved))
  return promptAppend ? `${prompt}\n\n${resolvePromptAppend(promptAppend)}` : prompt
}
