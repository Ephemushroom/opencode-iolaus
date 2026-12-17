import { expect, test } from "bun:test"
import { weeklyProgress, type CheckEvidence } from "../src/workspace/weekly-progress"
import type { Iteration } from "../src/workspace/weekly-iteration"

const window = { start: 10, end: 20 }
function scope(total: number): Iteration {
  const checks = Array.from({ length: total }, (_, i) => ({ id: `c${i}`, condition: `发布${i}`, phase: "deploy", environment: "prod" }))
  return { id: "s", name: "S", goal: "交付", start: 0, end: 30, effective: 0, directions: [
    { id: "d", group: "main", name: "D", scope: "产品", checks, items: [], linked: [], refs: [] },
  ] }
}
const event: CheckEvidence = { iteration: "s", check: "c0", phase: "deploy", environment: "prod", at: 5,
  source: "receipt", verified: true, state: "done" }

test("validated percentages and independent floor bars", () => {
  for (const [done, total, percent, bars] of [[0,5,0,0], [1,3,33,3], [4,5,80,8], [199,200,99,9], [5,5,100,10], [1,300,1,0]]) {
    const events = Array.from({ length: total }, (_, i): CheckEvidence => ({ ...event, check: `c${i}`, state: i < done ? "done" : "pending" }))
    const report = weeklyProgress(scope(total), window, [...events, ...events])
    expect(report.terminal).toContain(`${"█".repeat(bars)}${"░".repeat(10-bars)} ${percent}%（${done}/${total}）`)
    expect(report.obsidian).toContain(`<progress value="${percent}" max="100"></progress> ${percent}%（${done}/${total}）`)
    expect(report.sections).toHaveLength(5)
  }
})

test("scope and ticks cannot prove delivery; conflict, reopen and cutoff retain provenance", () => {
  expect(weeklyProgress(scope(0), window).obsidian).not.toContain("<progress")
  const row = (...events: CheckEvidence[]) => weeklyProgress(scope(1), window, events).rows[0]
  expect(row({ ...event, environment: "dev" }, { ...event, verified: false }, { ...event, phase: "merge" }).percent).toBeNull()
  const reopen: CheckEvidence = { ...event, at: 15, source: "ticket", state: "reopened" }
  expect(row(event, { ...reopen, at: 20 }).percent).toBe(100)
  expect(row(event, reopen).percent).toBe(0)
  expect(row(event, reopen).checks[0].thisWeek).toBe(true)
  const conflict = row(reopen, { ...event, at: 15 })
  expect(conflict.terminal).toBe("— 待确认")
  expect(conflict.checks[0].sources).toEqual(["receipt", "ticket"])
  const old = row(event)
  expect(weeklyProgress(scope(2), window, [event]).rows[0].percent).toBe(50)
  expect(old.percent).toBe(100)
  const study = scope(1)
  study.directions[0].group = "special"
  Object.assign(study.directions[0].checks[0], { phase: "review", environment: "none" })
  expect(weeklyProgress(study, window, [{ ...event, phase: "review", environment: "none" }]).rows[0].percent).toBe(100)
})
