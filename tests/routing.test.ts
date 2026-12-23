import { expect, test } from "bun:test"
import { parseOptions } from "../src/config/options"
import { resolveVariant } from "../src/prompts"
import { getHephaestusPromptSource } from "../src/prompts/agents/hephaestus/route"
import { workerEmphasis } from "../src/prompts/agents/hephaestus/worker"
import { getSisyphusJuniorPromptSource } from "../src/prompts/agents/junior/route"
import { buildSisyphusPromptForModel, sisyphusCalibration } from "../src/prompts/agents/sisyphus/route"
import { calibratedIdentity } from "../src/prompts/agents/sisyphus/standalone"
import { buildClaudeOpus5SisyphusPrompt } from "../src/prompts/agents/sisyphus/claude-opus-5"
import { buildClaudeOpus55SisyphusPrompt } from "../src/prompts/agents/sisyphus/claude-opus-5-5"
import { buildGpt6AstraSisyphusPrompt } from "../src/prompts/agents/sisyphus/gpt-6-astra"
import { claude56Family, identifyModel, resolvePromptIdiom, resolvePromptLane, resolvePromptModel } from "../src/prompts/routing/lanes"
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

test("advisors select from the request model, not the carrier, reasoning suffix or a partial version", () => {
  for (const role of ["momus", "oracle"] as const) {
    const generic = renderAgent(role, { model: "custom/unknown" })
    const gpt = renderAgent(role, { model: "openai/gpt-5.4" })
    const modern = renderAgent(role, { model: "openai/gpt-6.3-astra" })
    expect(generic).not.toBe(gpt)
    expect(gpt).not.toBe(modern)
    for (const model of ["openai/unknown", "custom/unknown#gpt-6.3-astra", "proxy/notgpt-6", "openai/claude-opus-5-5"]) {
      expect(renderAgent(role, { model })).toBe(generic)
    }
    for (const model of ["custom/gpt-60", "custom/gpt-5.50", "custom/gpt-7-astra"]) {
      expect(renderAgent(role, { model })).toBe(gpt)
    }
    expect(renderAgent(role, { model: "anthropic/us.openai.gpt-6.3-astra#high" })).toBe(modern)
  }
})

test("Sisyphus selects retained family builders without asserting prose", () => {
  for (const [model, builder] of [
    ["openai/gpt-6-astra", buildGpt6AstraSisyphusPrompt],
    ["proxy-codex/gpt-6.2-astra", buildGpt6AstraSisyphusPrompt],
    ["anthropic/claude-opus-5", buildClaudeOpus5SisyphusPrompt],
    ["anthropic/claude-opus-5-5", buildClaudeOpus55SisyphusPrompt],
  ] as const) {
    expect(buildSisyphusPromptForModel(model, [], [], [], [])).toBe(builder(model, [], [], [], []))
  }
})

test("live calibration separates actual identity from compatibility lanes and tool guidance", () => {
  for (const [id, label] of [
    ["azure/GPT-6-3-ASTRA-FAST", "GPT-6.3 Astra"], ["gateway/us.openai.gpt-6.4-astra#high", "GPT-6.4 Astra"],
    ["openai/gpt-6.2-nova", "a GPT-family model"], ["openai/claude-opus-5-5", "Claude Opus 5.5"],
    ["proxy-cc/claude-opus-5-6", "Claude Opus 5.6"],
  ]) {
    const facts = resolvePromptModel(id)
    expect(facts.identity).toEqual(identifyModel(id))
    expect(facts.lane).toEqual(resolvePromptLane(id))
    expect(facts.idiom).toBe(resolvePromptIdiom(id))
    const calibration = sisyphusCalibration(facts)
    expect(calibration).toContain(label)
    expect(calibration).not.toMatch(/flow_|tools\.|subagent|`patch`|skill\(/)
    expect(renderAgent("sisyphus", { model: id })).toStartWith(calibration)
  }
  for (const id of ["moonshot/kimi-k3", "zai/glm-5.2", "custom/deepseek-v4", "claude-opus-5-5/unknown", "custom/claude-opuslike-5-5"]) {
    expect(sisyphusCalibration(resolvePromptModel(id))).not.toMatch(/Claude|Opus|<opus_|GPT-/i)
  }
})

test("future releases keep their identity without borrowing a prior release's live calibration", () => {
  for (const [model, label] of [["gateway/gpt-7-astra#high", "GPT-7 Astra"], ["openai/claude-opus-5-50", "Claude Opus 5.50"]]) {
    const facts = resolvePromptModel(model)
    expect(facts.lane).toBeDefined()
    expect(facts.identity.label).toBe(label)
    expect(sisyphusCalibration(facts)).toBe(calibratedIdentity(facts, ""))
    for (const role of ["sisyphus", "hephaestus", "sisyphus-junior", "atlas"] as const) {
      const text = renderAgent(role, { model, profile: role === "atlas" ? "atlas-ticket" : undefined })
      expect(text).toContain(label)
      expect(text).not.toMatch(/<opus_5_5>|#high/)
    }
  }
})

test("Claude 5.6 routes actual Opus and Sonnet releases, not compatibility lanes or partial IDs", () => {
  for (const family of ["opus", "sonnet"] as const) {
    const id = `claude-${family}-5-6`
    const label = family === "opus" ? "Claude Opus 5.6" : "Claude Sonnet 5.6"
    for (const model of [id, `anthropic/${id}`, `amazon-bedrock/global.anthropic.${id}`,
      `openrouter/anthropic/claude-${family}-5.6#high`, `openai/${id.toUpperCase()}`]) {
      const facts = resolvePromptModel(model)
      expect(facts.identity).toMatchObject({ vendor: "anthropic", className: family, version: [5, 6], descriptor: id, label })
      expect(facts.lane?.lane).toBe(id)
      expect(claude56Family(facts.identity)).toBe(family)
      expect(sisyphusCalibration(facts)).toBe(sisyphusCalibration(resolvePromptModel(id)))
    }
    for (const suffix of ["0", "-1", "-20261221", "-preview"]) {
      const facts = resolvePromptModel(`gateway/${id}${suffix}`)
      expect(facts.lane?.lane).toBe(id)
      expect(claude56Family(facts.identity)).toBeUndefined()
      expect(sisyphusCalibration(facts)).toBe(calibratedIdentity(facts, ""))
      expect(workerEmphasis(facts, "Sisyphus-Junior")).toBe("")
    }
    for (const model of [`${id}/unknown`, `custom/unknown#${id}`, `custom/not${id}`, `custom/${id}x`,
      `anthropic/claude-${family}-5-5`, `proxy-cc/claude-${family}-5-7`]) {
      expect(claude56Family(identifyModel(model))).toBeUndefined()
    }
  }
  expect(resolvePromptLane("anthropic/claude-sonnet")).toBeUndefined()
  expect(resolvePromptLane("anthropic/claude-sonnet-4-6")).toBeUndefined()
  for (const model of ["claude-haiku-5-6", "claude-fable-5-6", "claude-mythos-5-6", "gpt-5.6", "glm-5.6", "kimi-k3", "deepseek-v4"]) {
    expect(claude56Family(identifyModel(model))).toBeUndefined()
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
  for (const suffix of ["", "-sol", "-luna", "-terra", "-astral", "-astra2"]) {
    const model = `openai/gpt-6.3${suffix}`
    expect(resolvePromptLane(model)?.lane).toBe("gpt-5-5")
    expect(getHephaestusPromptSource(model)).toBe("gpt-5-6")
    expect(getSisyphusJuniorPromptSource(model)).toBe("gpt-5-5")
    expect(sisyphusCalibration(resolvePromptModel(model))).not.toContain("Astra")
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
    expect(renderAgent("sisyphus", { model })).not.toContain("Claude Opus")
    expect(renderAgent("atlas", { model })).toBe(atlasPromptVariants.anthropic)
  }
  expect(identifyModel("custom/K2.P7").vendor).toBe("moonshot")
  expect(identifyModel("custom/k2p4").vendor).toBe("other")
  expect(identifyModel("custom/k2p9").vendor).toBe("other")
  expect(identifyModel("custom/k2p70").vendor).toBe("other")
  expect(identifyModel("custom/k3#high").vendor).toBe("moonshot")
  expect(identifyModel("custom/unknown#gpt-6.3-astra").vendor).toBe("other")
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
