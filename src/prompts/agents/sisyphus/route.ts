import { claude56Family, isGemini4Release, type PromptModel } from "../../routing/lanes"
import { claude56 } from "./claude-5-6"
import { fable } from "./claude-fable-5"
import { opus5 } from "./claude-opus-5"
import { opus55 } from "./claude-opus-5-5"
import { gemini } from "./gemini"
import { astra } from "./gpt-6-astra"
import { astra63 } from "./gpt-6-3-astra"
import { calibratedIdentity, standalone } from "./standalone"

function behavior({ identity }: PromptModel): string {
  // Compatibility lanes can outlive the releases covered by a calibration.
  const family = claude56Family(identity)
  if (family) return claude56[family]
  switch (identity.label) {
    case "Claude Opus 5": return opus5
    case "Claude Opus 5.5": return opus55
    case "GPT-6 Astra":
    case "GPT-6.2 Astra": return astra
    case "GPT-6.3 Astra": return astra63
  }
  if (isGemini4Release(identity)) return gemini
  if (identity.className === "fable" && /^claude-(?:fable|mythos)-5(?:-[12])?$/.test(identity.descriptor)) return fable
  if (identity.descriptor === "claude-sonnet-5-5") {
    return "Apply mid-task corrections to the remaining work. Follow through on the original scope without adding an unsolicited second review."
  }
  // Borrowing an idiom does not imply Opus-specific behavior or identity.
  return ""
}

export function sisyphusCalibration(model: PromptModel): string {
  return calibratedIdentity(model, behavior(model))
}

export const buildSisyphusPromptForModel = standalone(sisyphusCalibration)
