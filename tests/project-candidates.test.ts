import { expect, test } from "bun:test"
import { projectCandidates } from "../src/projects/candidates"

function note(id: string, title: string, context = "") {
  return Object.freeze({ id, title, context, revision: "private" })
}

const notes = Object.freeze([
  note("studio-model", "Studio 2.3.0 模型接入", "## 决策\n视觉验收"),
  note("studio-old", "Studio 2.2 视觉验收"),
  note("studio-visual", "Studio 2.3 视觉验收"),
  note("billing", "钱包核对", "## 目标\n结算对账\n## 范围与非目标\n退款凭证\n## 约束\n视觉验收"),
])

test("mixed language matches distinguish topics and dotted versions", () => {
  expect(projectCandidates(notes, "node 20.11 Studio 2.3 模型接入").map(n => n.id)).toEqual(["studio-model"])
  expect(projectCandidates([note("api", "接口"), note("log", "日志")], "rapid dialog")).toEqual([])
  expect(projectCandidates(notes, "继续做 STUDIO v2.3 的视觉稿验收")).toEqual([{ id: "studio-visual", title: "Studio 2.3 视觉验收" }])
  expect(projectCandidates(notes, "模型接入，studio 2.3 进度").map(n => n.id)).toEqual(["studio-model"])
  expect(projectCandidates(notes, "studio 2.30 的视觉验收")).toEqual([])
})

test("goal and scope can supply evidence without exposing note data", () => {
  for (const text of ["检查结算对账", "核实退款凭证"]) {
    expect(projectCandidates(notes, text)).toEqual([{ id: "billing", title: "钱包核对" }])
  }
  expect(projectCandidates([note("other", "Other", "## Scope\n" + "-".repeat(2000) + "退款凭证")], "退款凭证")).toEqual([])
})

test("generic requests, numbers and unrelated subjects do not suffice", () => {
  const all = [...notes, note("123", "Project")]
  for (const text of ["123", "2.3", "Project", "继续项目验收", "Studio 2.3 支付问题", "天气预报"]) {
    expect(projectCandidates(all, text)).toEqual([])
  }
})

test("retain eligible focus and exact mentions ahead of fuzzy ties, at most four", () => {
  const all = [...Array.from({ length: 5 }, (_, i) => note(`alpha-${i}`, `Alpha Beta ${i}`)), ...notes]
  const text = "Alpha + Beta, studio-model 和 Studio 2.2 视觉验收"
  expect(projectCandidates(all, text, "billing").map(n => n.id)).toEqual(["billing", "studio-model", "studio-old", "alpha-0"])
  expect(projectCandidates(all, "", "absent")).toEqual([])
  expect(projectCandidates(notes, "billing", "billing")).toEqual([{ id: "billing", title: "钱包核对" }])
})
