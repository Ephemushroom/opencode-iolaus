import { expect, test } from "bun:test"
import { comparison, score } from "../script/review-benchmark"
import { corpus } from "../script/review-bench/corpus"

function controls() {
  return corpus.flatMap(({ id, severity }) => ["fault", "fixed"].map(variant => ({
    id, variant, verdict: variant === "fault" ? "FAIL" : "PASS",
    findings: variant === "fault" ? [{ matchesFault: true, severity: String(severity), evidenceValid: true }] : [],
    usage: { inputTokens: 10, outputTokens: 5, agentCalls: 1, toolCalls: 2, elapsedMs: 100, rounds: 1, costUSD: 0.5 },
  })))
}

test("baseline and live graph probes distinguish skipped and agent reviews", () => {
  const { baseline, candidate } = comparison()
  expect(baseline.base).toBe("61eb121")
  expect(candidate.cases.light).toEqual(baseline.cases.light)
  expect(candidate.cases.skip).toEqual(baseline.cases.skip)
  expect(candidate.cases.custom.review).toBe("agent")
  expect(candidate.cases.hyperplan.review).toBe("agent")
  expect(candidate.cases.heavy.reviewChars).toBeGreaterThan(0)
})

test("scripted gold annotations count both sides of every pair in cost", () => {
  expect(score(controls().reverse())).toMatchObject({ recall: 1, severityAccuracy: 1, evidenceRate: 1, reReviewSuccess: 1,
    falsePositives: 0, inputTokens: 60, outputTokens: 30, toolCalls: 12, agentCalls: 6, elapsedMs: 600, rounds: 6, costPerConfirmedUSD: 1 })
})

test("miss, duplicate, wrong severity, unsupported claim and stale re-review are distinct", () => {
  const rows = controls()
  rows[0].findings = []
  rows[0].verdict = "INVALID"
  rows[2].findings[0].severity = "low"
  rows[2].findings[0].evidenceValid = false
  rows[2].findings.push(rows[2].findings[0], { ...rows[2].findings[0], matchesFault: false })
  rows[3].findings.push(rows[2].findings[0])
  const report = score(rows)
  expect(report.fixedCaseFalsePositiveRate).toBe(1 / 3)
  expect(report).toMatchObject({ recall: 2 / 3, severityAccuracy: 0.5, evidenceRate: 0.5, falsePositives: 2, reReviewSuccess: 1 / 3, invalidVerdicts: 1 })
  expect(report.pairs[1]).toMatchObject({ duplicates: 1, repeated: true, cleared: false })
})

test("blanket passes and missing telemetry cannot imply free confirmed findings", () => {
  const rows = controls().map(({ id, variant }) => ({ id, variant, findings: [], verdict: "PASS" }))
  expect(score(rows)).toMatchObject({ recall: 0, reReviewSuccess: 0, severityAccuracy: null, costPerConfirmedUSD: null, toolCalls: null })
  expect(score([...controls().slice(0, 5), rows[5]]).costPerConfirmedUSD).toBeNull()
})

test("reject incomplete or duplicated coverage and negative usage", () => {
  const rows = controls()
  expect(() => score(rows.slice(1))).toThrow()
  expect(() => score([...rows.slice(1), rows[1]])).toThrow("Missing")
  rows[1].usage.agentCalls = -1
  expect(() => score(rows)).toThrow()
})
