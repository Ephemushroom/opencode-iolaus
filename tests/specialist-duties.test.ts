import { expect, test } from "bun:test"
import { CATEGORY_NAMES } from "../src/prompts/catalog"
import { categoryDuty } from "../src/prompts/sections/category-duty"
import { EXPLORE_PROMPT } from "../src/prompts/agents/specialists/explore"
import { buildLibrarianPrompt } from "../src/prompts/agents/specialists/librarian"
import { getMetisPrompt, METIS_K2_7_SYSTEM_PROMPT, METIS_SYSTEM_PROMPT } from "../src/prompts/agents/specialists/metis"
import { MULTIMODAL_LOOKER_PROMPT } from "../src/prompts/agents/specialists/multimodal-looker"
import { getOraclePromptSelection } from "../src/prompts/agents/specialists/oracle"

test("category duties are distinct without their names and leave live protocols to the composer", () => {
  const duties = CATEGORY_NAMES.map(categoryDuty)
  expect(new Set(duties).size).toBe(CATEGORY_NAMES.length)
  for (const duty of duties) {
    expect(duty.trim()).not.toBe("")
    expect(duty).not.toMatch(/ESCALATE:|<Category_Context|skill\(|tools\.|subagent\(/)
  }
})

test("specialists do not assume a host tool catalog or a workflow", () => {
  for (const body of [EXPLORE_PROMPT, buildLibrarianPrompt(), MULTIMODAL_LOOKER_PROMPT,
    METIS_SYSTEM_PROMPT, METIS_K2_7_SYSTEM_PROMPT,
    ...["unknown", "gpt-5.4", "gpt-6.3-astra"].map(model => getOraclePromptSelection(model).prompt)]) {
    expect(body).not.toMatch(/tools\.|subagent\(|skill\(|flow_control|flow_inspect|iolaus_ask|context7|grep_app|VERDICT:|ESCALATE:/)
  }
})

test("Metis uses the K2 coding identity only for compatible model names", () => {
  for (const id of ["openai/kimi-k2.8", "k2.p7", "kimi-for-coding-highspeed"]) {
    expect(getMetisPrompt(id)).toBe(METIS_K2_7_SYSTEM_PROMPT)
  }
  for (const id of ["kimi-k2.7/unknown", "moonshot/kimi-k3", "openai/kimi-k2.6", "custom/kimi-k2.80", "k2p70"]) {
    expect(getMetisPrompt(id)).toBe(METIS_SYSTEM_PROMPT)
  }
})

test("Oracle chooses modern advice by version, not prefix collisions or inherited lane", () => {
  const modern = getOraclePromptSelection("gpt-5.5")
  expect(getOraclePromptSelection("anthropic/gpt-6.3-astra")).toEqual(modern)
  for (const id of ["gpt-5.50", "gpt-60", "openai/claude-sonnet-5-5", "gpt-6/unknown"]) {
    expect(getOraclePromptSelection(id)).not.toEqual(modern)
  }
})
