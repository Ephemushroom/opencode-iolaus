import { expect, test } from "bun:test"
import { parseOptions } from "../src/config/options"
import { resolveVariant } from "../src/prompts"
import { getHephaestusPromptSource } from "../src/prompts/agents/hephaestus/route"
import { getSisyphusJuniorPromptSource } from "../src/prompts/agents/junior/route"
import { buildSisyphusPromptForModel } from "../src/prompts/agents/sisyphus/route"
import { buildGpt55SisyphusPrompt } from "../src/prompts/agents/sisyphus/gpt-5-5"
import { buildClaudeOpus48SisyphusPrompt } from "../src/prompts/agents/sisyphus/claude-opus-4-8"
import { buildClaudeOpus5SisyphusPrompt } from "../src/prompts/agents/sisyphus/claude-opus-5"
import { buildClaudeOpus55SisyphusPrompt } from "../src/prompts/agents/sisyphus/claude-opus-5-5"
import { buildGpt6AstraSisyphusPrompt } from "../src/prompts/agents/sisyphus/gpt-6-astra"
import { identifyModel, resolvePromptIdiom, resolvePromptLane } from "../src/prompts/routing/lanes"
import { getMetisPrompt, METIS_K2_7_SYSTEM_PROMPT, METIS_SYSTEM_PROMPT } from "../src/prompts/agents/specialists/metis"
import { renderAgent } from "../src/prompts"
import { atlasPromptVariants } from "../src/prompts/agents/atlas"

test("variant precedence honors planner and specific family before fallback", () => {
  const variants = Object.fromEntries(["planner", "kimi-k3", "kimi", "gpt", "default"].map((name) => [name, { kind: "bundled" as const, content: name, filePath: name }]))
  for (const [modelID, expected] of [["openai/gpt-6", "gpt"], ["moonshot/kimi-k3", "kimi-k3"], ["moonshot/kimi-k2.5", "kimi"], ["custom/unknown", "default"]]) {
    expect(resolveVariant({ modelID, variants })).toBe(expected)
  }
  expect(resolveVariant({ agentName: "prometheus", modelID: "openai/gpt-6", variants })).toBe("planner")
  expect(() => resolveVariant({ variants: {} })).toThrow()
  expect(getHephaestusPromptSource("openai/gpt-6-astra")).toBe("gpt-6-astra")
  expect(getHephaestusPromptSource("openai/gpt-6.1-sol")).toBe("gpt-5-6")
})

test("Sisyphus selects retained family builders without asserting prose", () => {
  for (const [model, builder] of [
    ["openai/gpt-5.5", buildGpt55SisyphusPrompt],
    ["openai/gpt-6-astra", buildGpt6AstraSisyphusPrompt],
    ["proxy-codex/gpt-6.2-astra", buildGpt6AstraSisyphusPrompt],
    ["proxy-codex/gpt-6.2-sol", buildGpt55SisyphusPrompt],
    ["anthropic/claude-opus-4-8", buildClaudeOpus48SisyphusPrompt],
    ["anthropic/claude-opus-5", buildClaudeOpus5SisyphusPrompt],
    ["anthropic/claude-opus-5-5", buildClaudeOpus55SisyphusPrompt],
    // Kimi, GLM and DeepSeek borrow the Anthropic idiom: they get the Claude body,
    // which names the model actually running, not the retained Kimi/GLM variants.
    ["moonshot/kimi-k3", buildClaudeOpus5SisyphusPrompt],
    ["zai/glm-5.2", buildClaudeOpus5SisyphusPrompt],
    ["custom/deepseek-v4", buildClaudeOpus5SisyphusPrompt],
  ] as const) {
    expect(buildSisyphusPromptForModel(model, [], [], [], [])).toBe(builder(model, [], [], [], []))
  }
})

test("GPT-6.2 resolves to the retained prompt families", () => {
  for (const [model, className, lane, hephaestus] of [
    ["proxy-codex/gpt-6.2-astra", "astra", "gpt-6-astra", "gpt-6-astra"],
    ["proxy-codex/gpt-6.2-sol", "sol", "gpt-5-5", "gpt-5-6"],
  ] as const) {
    expect(identifyModel(model)).toMatchObject({ vendor: "openai", className, version: [6, 2] })
    expect(resolvePromptLane(model)?.lane).toBe(lane)
    expect(getHephaestusPromptSource(model)).toBe(hephaestus)
    expect(getSisyphusJuniorPromptSource(model)).toBe(lane)
  }
})

test("Astra 6.3 uses the nearest class version across aliases without taking adjacent models", () => {
  for (const [model, version] of [
    ["openai/gpt-6.3-astra", [6, 3]], ["azure/GPT-6-3-ASTRA-fast", [6, 3]],
    ["proxy-codex/gpt-6.3-astra#high", [6, 3]], ["gateway/us.openai.gpt-6.10-astra", [6, 10]],
    ["gpt-7-astra", [7]],
  ] as const) {
    expect(identifyModel(model)).toMatchObject({ vendor: "openai", className: "astra", version })
    expect(resolvePromptLane(model)).toMatchObject({ lane: "gpt-6-3-astra", version: [6, 3] })
    expect(getHephaestusPromptSource(model)).toBe("gpt-6-3-astra")
    expect(getSisyphusJuniorPromptSource(model)).toBe("gpt-6-3-astra")
  }
  for (const suffix of ["", "-sol", "-luna", "-terra", "-astral"]) {
    const model = `openai/gpt-6.3${suffix}`
    expect(resolvePromptLane(model)?.lane).toBe("gpt-5-5")
    expect(getHephaestusPromptSource(model)).toBe("gpt-5-6")
    expect(getSisyphusJuniorPromptSource(model)).toBe("gpt-5-5")
    expect(renderAgent("sisyphus", { model })).toBe(buildGpt55SisyphusPrompt(model, []))
  }
})

test("prompt lanes resolve by vendor, class and nearest version inside the class", () => {
  const lane = (model: string) => resolvePromptLane(model)?.lane
  // Anthropic classes keep their own prompt and pick the newest version at or below.
  expect(lane("proxy-cc/claude-opus-5-5")).toBe("claude-opus-5-5")
  expect(lane("anthropic/claude-opus-5")).toBe("claude-opus-5")
  expect(lane("anthropic/claude-opus-4-7")).toBe("claude-opus-4-7")
  // Fable 5.1 has its own row pointing at the Fable 5 body: the version resolves
  // through the table instead of falling back to the nearest lower entry.
  expect(lane("anthropic/claude-fable-5-1")).toBe("claude-fable-5")
  expect(lane("anthropic/claude-fable-5")).toBe("claude-fable-5")
  // A class with no entry never borrows another class's prompt.
  expect(lane("anthropic/claude-sonnet-5-5")).toBeUndefined()
  expect(lane("anthropic/claude-haiku-4-5")).toBeUndefined()
  // OpenAI codenames are their own classes; Astra has its own prompt, the rest share the retained body.
  expect(lane("proxy-codex/gpt-6-astra")).toBe("gpt-6-astra")
  expect(lane("proxy-codex/gpt-6.1-sol")).toBe("gpt-5-5")
  expect(lane("openai/gpt-6-luna-fast")).toBe("gpt-5-5")
  expect(lane("openai/gpt-5.6-terra")).toBe("gpt-5-5")
  // The model name beats the provider: an OpenAI-compatible transport still serves Claude.
  expect(lane("openai/claude-opus-4-8")).toBe("claude-opus-4-8")
  expect(identifyModel("openai/claude-opus-4-8").vendor).toBe("anthropic")
  expect(lane("openai/gpt-6-astra")).toBe("gpt-6-astra")
  // Non-OpenAI vendors are not table-routed.
  expect(identifyModel("bryan/gemini-4-argon").vendor).toBe("google")
  expect(lane("bryan/gemini-4-argon")).toBeUndefined()
})

test("prompt idiom: GLM, Kimi and DeepSeek borrow Anthropic; Gemini, Grok and unknown keep their own", () => {
  const idiom = (model: string) => resolvePromptIdiom(model)
  for (const model of ["anthropic/claude-opus-5-5", "anthropic/claude-fable-5-1", "zai/glm-5.3", "moonshot/kimi-k3", "moonshot/kimi-k2.8", "deepseek/deepseek-v4", "ds-bryan/anthropic-v4-flash"]) {
    expect({ model, idiom: idiom(model) }).toEqual({ model, idiom: "anthropic" })
  }
  expect(idiom("openai/gpt-6-astra")).toBe("openai")
  expect(idiom("bryan/gemini-4-argon")).toBe("google")
  expect(idiom("xai/grok-4-6")).toBe("xai")
  expect(idiom("custom/unknown-model")).toBe("other")
})

test("options reject stale OMO settings and unknown names", () => {
  expect(parseOptions({ enabled: false }).enabled).toBe(false)
  expect(parseOptions({ agents: ["oracle", "oracle"], modes: [] }).agents).toEqual(["oracle"])
  for (const input of [{ enabled: "false" }, { team_mode: { enabled: true } }, { agents: ["build"] }, { modes: ["typo"] }]) {
    expect(() => parseOptions(input)).toThrow()
  }
})

test("Kimi shorthand and rolling coding IDs consistently borrow the Anthropic idiom", () => {
  for (const name of [
    "k2p5", "k2p6", "k2p7", "k2p8", "k2.p5", "k2-p6", "k2.p7", "k2-p8",
    "k3", "k3p1", "k3-p2", "k3.1", "kimi-for-coding", "kimi-for-coding-highspeed",
    "kimi-for-coding-preview", "kimi-k2.7", "kimi-k2.8", "kimi-k3",
  ]) {
    const model = `custom/${name}`
    expect(identifyModel(model).vendor).toBe("moonshot")
    expect(resolvePromptIdiom(model)).toBe("anthropic")
    expect(resolvePromptLane(model)).toBeUndefined()
    expect(getSisyphusJuniorPromptSource(model)).toBe("default")
    expect(getHephaestusPromptSource(model)).toBe("claude")
    expect(renderAgent("sisyphus", { model })).toBe(buildClaudeOpus5SisyphusPrompt(model, [], [], [], []))
    expect(renderAgent("atlas", { model })).toBe(atlasPromptVariants.anthropic)
  }
  expect(identifyModel("custom/K2.P7").vendor).toBe("moonshot")
  expect(identifyModel("custom/k2p4").vendor).toBe("other")
  expect(identifyModel("custom/k2p9").vendor).toBe("other")
})

test("Metis retains its reachable K2-code variant independently of prompt idiom", () => {
  for (const model of ["custom/k2p7", "custom/k2p8", "moonshot/kimi-for-coding", "moonshot/kimi-for-coding-highspeed"]) {
    expect(getMetisPrompt(model)).toBe(METIS_K2_7_SYSTEM_PROMPT)
  }
  for (const model of ["custom/k2p5", "custom/k2p6", "custom/k3p1", "custom/unknown"]) {
    expect(getMetisPrompt(model)).toBe(METIS_SYSTEM_PROMPT)
  }
})

test("public variant resolution retains caller key order and fallback rules", () => {
  const modelID = "custom/k2p7"
  const source = { kind: "bundled" as const, content: "", filePath: "" }
  expect(resolveVariant({ modelID, variants: { kimi: source, "kimi-k2-7": source } })).toBe("kimi")
  expect(resolveVariant({ modelID, variants: { "kimi-k2-7": source, kimi: source } })).toBe("kimi-k2-7")
  expect(resolveVariant({ modelID, agentName: "PROMETHEUS", variants: { kimi: source, planner: source } })).toBe("planner")
  expect(resolveVariant({ modelID, agentName: "prometheus", variants: { kimi: source } })).toBe("kimi")
  expect(resolveVariant({ variants: { first: source, default: source, last: source } })).toBe("default")
  expect(resolveVariant({ variants: { first: source, last: source } })).toBe("first")
  expect(resolveVariant({ modelID: "custom/unknown", variants: { first: source, last: source } })).toBe("first")
  expect(() => resolveVariant({ agentName: "prometheus", variants: {} })).toThrow(TypeError)
})
