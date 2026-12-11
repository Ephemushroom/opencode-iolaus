import { expect, test } from "bun:test"
import { buildClaudeFable5SisyphusPrompt } from "../src/prompts/agents/sisyphus/claude-fable-5"
import { getOraclePromptSelection } from "../src/prompts/agents/specialists/oracle"
import { getMomusPromptSelection } from "../src/prompts/agents/specialists/momus"
import { MOMUS_GPT_5_6_PROMPT } from "../src/prompts/agents/specialists/momus-gpt-5-6"
import { getMetisPrompt, METIS_K2_7_SYSTEM_PROMPT } from "../src/prompts/agents/specialists/metis"
import { bindNative, renderAgent } from "../src/prompts/render"

test("Oracle's shared GPT advisory body does not advertise a model ID", () => {
  const baseline = renderAgent("oracle", { model: "openai/gpt-5.5" })

  for (const model of ["proxy-codex/gpt-6.2-astra", "openai/gpt-6-2-astra-fast", "azure/GPT-6.2-ASTRA"]) {
    expect(getOraclePromptSelection(model)).toEqual({ prompt: baseline })
    const body = renderAgent("oracle", { model })
    expect(body === baseline).toBe(true)
    expect(bindNative(body)).not.toMatch(/\bgpt[- ]\d/i)
  }

  expect(getOraclePromptSelection("openai/gpt-5.5")).toEqual({ prompt: baseline })
  expect(renderAgent("oracle", { model: "openai/gpt-5.4" }) === baseline).toBe(false)
  expect(getOraclePromptSelection("gpt-6.2-astra/unknown-model")).toEqual(getOraclePromptSelection("custom/unknown-model"))
  expect(getOraclePromptSelection("custom/unknown-model").prompt).not.toBe(baseline)
})

test("modern GPT reviewers select only a prompt, without model identity or unused configuration", () => {
  for (const model of ["openai/gpt-5.5", "azure/gpt-5-5", "openai/gpt-5.6", "proxy-codex/gpt-6.2-astra"]) {
    expect(getMomusPromptSelection(model)).toEqual({ prompt: MOMUS_GPT_5_6_PROMPT })
    expect(bindNative(renderAgent("momus", { model }))).not.toMatch(/\bgpt[- ]\d/i)
  }
  expect(getMomusPromptSelection("openai/gpt-5.4").prompt).not.toBe(MOMUS_GPT_5_6_PROMPT)
  expect(getMomusPromptSelection("gpt-5.5/unknown-model")).toEqual(getMomusPromptSelection("custom/unknown-model"))
})

test("Metis shares the K2 planning contract without misidentifying K2.8 as K2.7", () => {
  for (const model of ["moonshot/kimi-k2.7", "moonshot/kimi-k2.8", "kimi/kimi-for-coding", "kimi/k2p8"]) {
    expect(getMetisPrompt(model)).toBe(METIS_K2_7_SYSTEM_PROMPT)
    expect(getMetisPrompt(model)).toContain("running on Kimi K2.")
    expect(getMetisPrompt(model)).not.toContain("running on Kimi K2.7")
  }
})

test("Fable aliases render the shared Sisyphus body without a model ID", () => {
  const build = (model: string) => buildClaudeFable5SisyphusPrompt(model, [])
  for (const model of [
    "proxy-cc/claude-fable-5-2", "amazon-bedrock/anthropic.claude-fable-5.2",
    "anthropic/claude-mythos-5-2", "anthropic/claude-fable-5",
  ]) {
    const body = renderAgent("sisyphus", { model })
    expect(body === build(model)).toBe(true)
    expect(bindNative(body)).not.toMatch(/\bclaude[- ](?:fable|mythos)[- ]\d/i)
  }

  for (const model of ["anthropic/claude-sonnet-5-2", "claude-fable-5-2/unknown-model"]) {
    expect(renderAgent("sisyphus", { model }) === build(model)).toBe(false)
  }
})

test("Opus 5.5 aliases receive the dedicated addendum; adjacent lanes do not", () => {
  for (const [model, hasAddendum] of [
    ["proxy-cc/claude-opus-5-5", true], ["amazon-bedrock/anthropic.claude-opus-5.5", true],
    ["anthropic/claude-opus-5", false], ["anthropic/claude-sonnet-5-5", false],
  ] as const) {
    const prompt = bindNative(renderAgent("sisyphus", { model }), undefined, { routing: true })
    expect({ model, hasAddendum: prompt.includes("<opus_5_5>") }).toEqual({ model, hasAddendum })
  }
})
