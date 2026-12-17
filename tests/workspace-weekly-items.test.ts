import { expect, test } from "bun:test"
import { weeklyItems } from "../src/workspace/weekly-items"
import type { WeeklyRecord } from "../src/workspace/weekly-memory"

const start = +new Date(2026, 11, 7), end = +new Date(2026, 11, 14)
const window = { start, end }
const summary: WeeklyRecord = { id: "1", kind: "summary", project: "root", observedAt: start,
  text: "https://github.com/Org/App/pull/88 重构；配对评测；PR 检查通过；合并；dev CI run 2 failed" }

test("PR #88 is one memory lead with distinct checks, not deployment proof", () => {
  const records: WeeklyRecord[] = [summary, { ...summary, project: "tree" }, { ...summary, id: "2" },
    { ...summary, kind: "observation", occurredAt: start, text: "org/app#88 CI run 1 passed; other/app#88 CI run 3 failed" },
    { ...summary, id: "3", occurredAt: end, text: "org/app#88 fixed" }]
  const items = weeklyItems([], records, window)
  expect(items).toEqual(weeklyItems([], [...records, ...records].reverse(), window))
  expect(items.map(i => i.id)).toEqual(["org/app#88", "other/app#88"])
  expect(items[0].facts.filter(f => f.stage === "check")).toHaveLength(3)
  expect(items[0].facts.find(f => f.stage === "evaluation")).toMatchObject({ evidence: "undated" })
  expect(items[0].facts.find(f => f.stage === "merge")?.sources).toHaveLength(2)
  expect(JSON.stringify(items)).not.toContain("fixed")
})

test("Home scoped activity retains reopen, excludes later changes and never joins separate PRs", () => {
  const notes = ["T-1", "T-2"].map(id => ({ path: `work/tasks/${id}.md`, body: "", data: {
    type: "task", title: "same", status: "done", activity: ["2026-12-06 done", "2026-12-07 ready org/app#1 org/app#2", "2026-12-14 done"] } }))
  const records = [{ ...summary, text: "T-1 org/app#1; T-1 org/app#2" }]
  const items = weeklyItems(notes, records, window, "a")
  expect(items).toHaveLength(4)
  expect(items[2].refs).toEqual(["T-1", "org/app#1", "org/app#2"])
  expect(items[2].facts.map(f => f.stage)).toEqual(["ready"])
  expect(items[2].facts[0].text).toContain("reopened")
  expect(items[2].id).not.toBe(weeklyItems(notes, records, window, "b")[2].id)
})

test("task source PRs and commits are undated links only; notes and foreign URLs do not supply facts", () => {
  const sha = "ab".repeat(20)
  const sources = ["https://github.com/Org/App/pull/88", `https://github.com/Org/App/commit/${sha}`,
    "https://example.com/Org/App/pull/90", "see PR #89", null]
  const [item] = weeklyItems([{ path: "work/tasks/T-001.md", body: "", data: { type: "task", status: "inbox", sources,
    activity: ["2026-12-07 inbox"] } }], [], window)
  expect(item.refs).toEqual(["T-001", sha, "org/app#88"])
  expect(item.facts.map(f => f.stage)).toEqual(["inbox"])
  expect(item.gaps.join()).toContain("not dated evidence")
})

test("unlinked observations stay independent, short SHAs and bare numbers are not links", () => {
  const record = { ...summary, kind: "observation" as const, text: "research #88 abc1234", occurredAt: start }
  const items = weeklyItems([], [record, { ...record, id: "2" }, { ...record, id: "3", observedAt: end }], window)
  expect(items).toHaveLength(2)
  expect(items[0]).toMatchObject({ refs: [], facts: [{ stage: "research", evidence: "memory" }] })
})

test("separate research is not merged via a shared summary; full SHA remains a link", () => {
  const sha = "a".repeat(40)
  const items = weeklyItems([], [{ ...summary, text: `org/app#88 ${sha}; research another topic` }], window)
  expect(items).toHaveLength(2)
  expect(items[0].refs).toEqual([sha, "org/app#88"])
  expect(items[1].refs).toEqual([])
})
