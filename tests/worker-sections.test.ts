import { expect, test } from "bun:test"
import { atlasSections } from "../src/prompts/agents/atlas"
import { buildDynamicHephaestusPrompt, hephaestusCalibration } from "../src/prompts/agents/hephaestus/route"
import { workerEmphasis } from "../src/prompts/agents/hephaestus/worker"
import { buildSisyphusJuniorPrompt, juniorCalibration } from "../src/prompts/agents/junior/route"
import { resolvePromptModel } from "../src/prompts/routing/lanes"

const operations = /\b(?:subagent|flow_control|flow_inspect|tools\.flow|patch|update_goal|get_goal|create_goal|iolaus_ask)\b|\/start-work|<completion>/

for (const id of ["gateway/us.openai.gpt-6.3-astra#high", "openai/claude-opus-5-5", "proxy-cc/gemini-4-carbon", "custom/k2p7", "custom/unknown"]) {
  const model = resolvePromptModel(id)
  test(`${id}: Atlas isolates phase duties`, () => {
    for (const [phase, tags] of [
      ["ticket", ["ticket_work", "reporting"]], ["fix", ["fix_work", "reporting"]],
      ["delivery", ["delivery"]], ["orchestrator", ["coordination"]], ["unbound", ["unbound"]],
    ] as const) {
      const text = atlasSections(model, phase)
      expect(text).not.toMatch(operations)
      for (const tag of ["ticket_work", "reporting", "fix_work", "delivery", "coordination", "unbound"]) {
        expect(text.includes(`<${tag}>`)).toBe(tags.some(value => value === tag))
      }
    }
  })

  test(`${id}: standalone workers reuse live calibration and guard inline extensions`, () => {
    expect(buildDynamicHephaestusPrompt({ model: id })).toContain(hephaestusCalibration(model))
    const junior = buildSisyphusJuniorPrompt(id)
    expect(junior).toContain(juniorCalibration(model))
    expect(buildSisyphusJuniorPrompt(id, "$&\ninline")).toBe(`${junior}\n\n$&\ninline`)
    expect(() => buildSisyphusJuniorPrompt(id, "file://task.md")).toThrow(TypeError)
    for (const text of [juniorCalibration(model), hephaestusCalibration(model), atlasSections(model, "ticket")]) {
      expect(text).not.toMatch(operations)
      expect(text.includes("GPT-6.3 Astra")).toBe(id.includes("gpt-6.3-astra"))
      expect(text.includes("Claude Opus 5.5")).toBe(id.includes("claude-opus"))
    }
  })
}

test("fallback and adjacent models do not inherit Astra identity or calibration", () => {
  for (const [role, calibrate] of [["Sisyphus-Junior", juniorCalibration], ["Hephaestus", hephaestusCalibration]] as const) {
    const model = resolvePromptModel("azure/GPT-6-3-ASTRA-fast")
    expect(calibrate(model)).toContain("GPT-6.3 Astra")
    expect(workerEmphasis(model, role)).not.toBe("")
    for (const id of ["gpt-6.3-astral", "openai/gpt-6.3-sol", "openai/claude-sonnet-5-5", "proxy-codex/deepseek-v4-flash"]) {
      const fallback = calibrate(resolvePromptModel(id))
      expect(fallback).not.toContain("Astra")
      expect(fallback).not.toContain(workerEmphasis(model, role))
    }
  }
})

test("worker labels follow the request, not a carrier, version fallback or reasoning setting", () => {
  for (const [id, label] of [
    ["openai/claude-sonnet-5-5", "Claude Sonnet 5.5"],
    ["proxy-cc/claude-fable-5-2", "Claude Fable 5.2"],
    ["proxy-cc/claude-haiku-4-5", "Claude Haiku 4.5"],
    ["gateway/gpt-6.4-astra#high", "GPT-6.4 Astra"],
    ["gateway/gemini-4-neon#high", "gemini-4-neon"],
  ]) {
    const model = resolvePromptModel(id)
    for (const text of [juniorCalibration(model), hephaestusCalibration(model), atlasSections(model, "unbound")]) {
      expect(text).toContain(label)
      expect(text).not.toContain("#high")
    }
  }
})
