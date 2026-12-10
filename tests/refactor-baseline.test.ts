import { expect, test } from "bun:test"
import * as prompts from "../src/prompts"
import { buildClaudeFable5SisyphusPrompt } from "../src/prompts/agents/sisyphus/claude-fable-5"
import { buildClaudeOpus47SisyphusPrompt } from "../src/prompts/agents/sisyphus/claude-opus-4-7"
import { buildClaudeOpus48SisyphusPrompt } from "../src/prompts/agents/sisyphus/claude-opus-4-8"
import { buildClaudeOpus5SisyphusPrompt } from "../src/prompts/agents/sisyphus/claude-opus-5"
import { buildClaudeOpus55SisyphusPrompt } from "../src/prompts/agents/sisyphus/claude-opus-5-5"
import { buildFallbackSisyphusPrompt } from "../src/prompts/agents/sisyphus/dynamic-prompt"
import { buildGeminiSisyphusPrompt } from "../src/prompts/agents/sisyphus/gemini"
import { buildGpt54SisyphusPrompt } from "../src/prompts/agents/sisyphus/gpt-5-4"
import { buildGpt55SisyphusPrompt } from "../src/prompts/agents/sisyphus/gpt-5-5"
import { buildGpt6AstraSisyphusPrompt } from "../src/prompts/agents/sisyphus/gpt-6-astra"
import { buildGrok4SisyphusPrompt } from "../src/prompts/agents/sisyphus/grok-4"
import { atlasPromptVariants } from "../src/prompts/agents/atlas"
import { ultraworkPromptVariants } from "../src/prompts/modes/ultrawork"
import { graphFingerprint, normalizedDefinition } from "../src/dag/fingerprint"
import type { DagDefinition } from "../src/dag/types"

test("prompt library public export keys remain stable", () => {
  expect(Object.keys(prompts).sort()).toEqual([
    "AGENT_NAMES", "CATEGORY_NAMES", "MODE_NAMES", "PRIMARY_AGENTS",
    "agentID", "agentName", "bindNative", "categoryID", "categoryName",
    "explicitMode", "modeMarker", "renderAgent", "renderCategory", "renderMode", "resolveVariant",
  ])
})

test("omitted graph concurrency retains the legacy normalized four digest", () => {
  const definition: DagDefinition = {
    name: "baseline",
    nodes: [
      { id: "work", agent: "deep-low", prompt: "Inspect the module", dependsOn: [] },
      { id: "review", agent: "momus", prompt: "Review the result", dependsOn: ["work"], inputs: [{ node: "work" }] },
    ],
  }
  expect(normalizedDefinition(definition)).toMatchObject({ maxParallel: 4 })
  expect(graphFingerprint(definition)).toBe("8918e7561ac60dce93f6cff0208011b65554c92f3308457a8a13fbb7160f5e2d")
  expect(graphFingerprint({ ...definition, maxParallel: 4 })).toBe(graphFingerprint(definition))
  expect(graphFingerprint({ ...definition, maxParallel: 1 })).not.toBe(graphFingerprint(definition))
})

const builders = {
  opus47: buildClaudeOpus47SisyphusPrompt,
  opus48: buildClaudeOpus48SisyphusPrompt,
  opus5: buildClaudeOpus5SisyphusPrompt,
  opus55: buildClaudeOpus55SisyphusPrompt,
  fable: buildClaudeFable5SisyphusPrompt,
  gpt54: buildGpt54SisyphusPrompt,
  gpt55: buildGpt55SisyphusPrompt,
  astra: buildGpt6AstraSisyphusPrompt,
  grok: buildGrok4SisyphusPrompt,
  fallback: buildFallbackSisyphusPrompt,
  gemini: buildGeminiSisyphusPrompt,
}
const variants = Object.fromEntries([
  "opus-4-7", "gpt", "gemini", "kimi-k3", "kimi-k2-7", "kimi", "glm", "minimax", "planner", "default",
].map((variant) => [variant, { kind: "bundled" as const, content: variant, filePath: variant }]))

for (const [model, builder, atlas, mode, variant] of [
  ["anthropic/claude-opus-4-7", "opus47", "opus-4-7", "default", "opus-4-7"],
  ["anthropic/claude-opus-4-8", "opus48", "anthropic", "default", "default"],
  ["anthropic/claude-opus-5", "opus5", "anthropic", "default", "default"],
  ["anthropic/claude-opus-5-5", "opus55", "anthropic", "default", "default"],
  ["anthropic/claude-fable-5", "fable", "anthropic", "default", "default"],
  ["openai/gpt-5.4", "gpt54", "gpt", "gpt", "gpt"],
  ["openai/gpt-5.5", "gpt55", "gpt", "gpt", "gpt"],
  ["openai/gpt-5.6", "gpt55", "gpt", "gpt", "gpt"],
  ["openai/gpt-6-astra", "astra", "gpt", "gpt", "gpt"],
  ["openai/gpt-6.2-sol", "gpt55", "gpt", "gpt", "gpt"],
  ["google/gemini-4", "gemini", "gemini", "gemini", "gemini"],
  ["xai/grok-4-6", "grok", "default", "default", "default"],
  ["xai/gr0k-4-6", "fallback", "default", "default", "default"],
  ["moonshot/kimi-k2.6", "opus5", "anthropic", "default", "kimi"],
  ["moonshot/kimi-k3", "opus5", "anthropic", "default", "kimi-k3"],
  ["zhipu/glm-5.2", "opus5", "anthropic", "default", "glm"],
  ["custom/deepseek-v4", "opus5", "anthropic", "default", "default"],
  ["custom/k2p7", "opus5", "anthropic", "default", "kimi-k2-7"],
  ["custom/unknown-model", "fallback", "default", "default", "default"],
] as const) {
  test(`baseline model routing: ${model}`, () => {
    expect(prompts.renderAgent("sisyphus", { model })).toBe(builders[builder](model, [], [], [], []))
    expect(prompts.renderAgent("atlas", { model })).toBe(atlasPromptVariants[atlas])
    expect(prompts.renderMode("ultrawork", model)).toBe(ultraworkPromptVariants[mode])
    expect(prompts.resolveVariant({ modelID: model, variants })).toBe(variant)
    expect(prompts.resolveVariant({ modelID: model, agentName: "prometheus", variants })).toBe("planner")
  })
}
