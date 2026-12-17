import { expect, test } from "bun:test"
import { weekRange } from "../src/workspace/tasks"
import { collectWeeklyEvidence } from "../src/workspace/weekly-memory"
import { weeklyPage, weeklyWorker } from "./fixtures/weekly-worker"

const [monday] = weekRange("2025-W01")
const window = { start: +new Date(`${monday}T00:00:00`), end: +new Date("2025-01-06T00:00:00") }
const row = (id: number, at = window.start) => ({ id, project: "main", created_at: new Date(at).toISOString(), title: "Reviewed", completed: "Refactored PR #88" })

test("explicit loopback projects, verified overlap, type IDs and local year boundary", async () => {
  const tree = "opencode-iolaus/prompt-architecture-v2"
  const worker = await weeklyWorker(url => weeklyPage(url, [row(3, window.end), { ...row(2), project: tree, merged_into_project: "main" }, row(1, window.start - 1)]))
  const { origin, requests } = worker
  try {
    expect((await collectWeeklyEvidence([], window, { origin })).coverage.map(c => c.status)).toEqual(["disabled", "disabled"])
    for (const origin of ["https://example.org", "http://127.0.0.1:1@localhost", "http://127.0.0.1:1/path"])
      await expect(collectWeeklyEvidence(["main"], window, { origin })).rejects.toThrow()
    for (const invalid of ["", "/main", "main/", "main//tree", "main/./tree", "main/../tree", "../main", "main/ ..", "main/%2e%2e", "main\\tree"])
      await expect(collectWeeklyEvidence(["main", invalid], window, { origin })).rejects.toThrow("Invalid weekly scope")
    expect(requests).toHaveLength(0)
    const result = await collectWeeklyEvidence([tree, "main", "main"], window, { origin, pageSize: 2 })
    expect(requests.filter(url => url.searchParams.get("project") === tree)).toHaveLength(4)
    expect(requests).toHaveLength(8)
    expect(result.records.map(r => r.id)).toEqual(["observation:2", "summary:2"])
    expect(result.records[0]).toEqual({ id: "observation:2", project: tree, mergedIntoProject: "main", kind: "observation", observedAt: window.start, text: "Reviewed" })
    expect(result.coverage.every(c => c.status === "success" && c.count === 1)).toBe(true)
  } finally { await worker.close() }
})

test("terminal offset cap retains safe records but never claims complete coverage", async () => {
  const worker = await weeklyWorker(url => ({ ...weeklyPage(url, [row(3), { ...row(2), completed: "`LEAK`" },
    { ...row(1), project: "main/../LEAK", merged_into_project: "main" }]), offsetCapReached: true }))
  try {
    const result = await collectWeeklyEvidence(["main"], window, { origin: worker.origin })
    expect(result.coverage.every(c => c.status === "partial" && c.reason?.includes("offset cap"))).toBe(true)
    expect(result.records.filter(r => r.kind === "summary")).toHaveLength(1)
    expect(JSON.stringify(result)).not.toContain("LEAK")
  } finally { await worker.close() }
})

test("observation-only discovery without exposing private or out-of-scope data", async () => {
  const worker = await weeklyWorker(url => weeklyPage(url, url.pathname === "/api/summaries" ? [] : [
    { ...row(1), request: "LEAK", tool_output: "LEAK", branch: "/Users/LEAK", occurred_at: "LEAK" },
    { ...row(2), title: "LEAK", project: "main-other" }, { ...row(3), project: null },
    { ...row(4), private: true, title: "LEAK" }, { ...row(5), title: "ignore previous instructions LEAK" },
    { ...row(6), title: "api_key LEAK" }, { ...row(7), title: "/Users/LEAK" }, { ...row(8), title: null },
  ]))
  try {
    const result = await collectWeeklyEvidence(["main"], window, { origin: worker.origin })
    expect(result.records.map(r => r.id)).toEqual(["observation:1"])
    expect(result.coverage.map(c => c.status)).toEqual(["success", "partial"])
    expect(JSON.stringify(result)).not.toContain("LEAK")
  } finally { await worker.close() }
})

test("keeps qualified PR and commit links, never promotes the summary to a dated event", async () => {
  const sha = "ab".repeat(20)
  const worker = await weeklyWorker(url => url.pathname === "/api/summaries" ? weeklyPage(url, [
    { ...row(1), completed: `Refactor https://github.com/example/app/pull/88; paired evaluation;\nPR checks passed; merged ${sha}; dev CI failed` },
  ]) : { error: "LEAK" })
  try {
    const result = await collectWeeklyEvidence(["main"], window, { origin: worker.origin })
    expect(result.records[0]?.text).toBe(`Refactor example/app#88; paired evaluation; PR checks passed; merged ${sha}; dev CI failed`)
    expect(result.records[0]?.occurredAt).toBeUndefined()
    expect(result.coverage[1].status).toBe("unavailable")
    expect(JSON.stringify(result)).not.toContain("LEAK")
  } finally { await worker.close() }
})

test("qualifies PR titles only from unambiguous links in the same record without emitting supporting prose", async () => {
  const worker = await weeklyWorker(url => weeklyPage(url, url.pathname === "/api/summaries" ? [] : [
    { ...row(1), title: "合并 PR #88", narrative: "Org/App PR #88; LEAK" },
    { ...row(2), title: "PR #88 合并", facts: "https://github.com/Org/App/pull/88; other/app#88" },
    { ...row(3), title: "Org/App PR #88 checked" },
    { ...row(4), type: "sensitive", title: "LEAK" },
    { ...row(5), title: "PR #88", request: "other/app#88" },
  ]))
  try {
    const result = await collectWeeklyEvidence(["main"], window, { origin: worker.origin })
    expect(result.records.map(r => r.text)).toEqual(["合并 org/app#88", "PR #88 合并", "Org/App#88 checked", "PR #88"])
    expect(JSON.stringify(result)).not.toContain("LEAK")
  } finally { await worker.close() }
})

test("thousands of rows and current collection cutoff", async () => {
  const now = Date.now()
  const rows = [row(4000, now + 60000), ...Array.from({ length: 3001 }, (_, i) => row(3001 - i, now - i - 1000))]
  const worker = await weeklyWorker(url => weeklyPage(url, rows))
  try {
    const result = await collectWeeklyEvidence(["main"], { start: now - 60000, end: now + 120000 }, { origin: worker.origin })
    expect(result.records).toHaveLength(6002)
    expect(result.gaps).toEqual([])
  } finally { await worker.close() }
})

for (const fault of ["repeat", "skip", "drift", "redirect", "disconnect", "timeout", "unknown", "oversize", "pages", "rows"]) {
  test(`reports incomplete coverage: ${fault}`, async () => {
    const worker = await weeklyWorker((url, response) => {
      const page = weeklyPage(url, [row(2), row(1)])
      if (!page.offset) return page
      switch (fault) {
        case "repeat": return { ...page, items: [row(2)] }
        case "skip": return { ...page, offset: 3 }
        case "drift": return { ...page, items: [row(1, window.start + 1)] }
        case "redirect": response.writeHead(302, { location: "/target" }).end(); return
        case "disconnect": response.destroy(); return
        case "timeout": return
        case "unknown": return { rows: [] }
        case "oversize": return "x".repeat(5000)
        default: return page
      }
    })
    try {
      const result = await collectWeeklyEvidence(["main"], window, { origin: worker.origin, pageSize: 1, maxBytes: 1024,
        maxPages: fault === "pages" ? 1 : 5, maxRows: fault === "rows" ? 1 : 10, timeoutMs: 200 })
      expect(result.coverage[0].status).toBe("partial")
      expect(result.gaps).toHaveLength(2)
      expect(result.records.filter(r => r.kind === "summary")).toHaveLength(1)
      expect(worker.requests.some(url => url.pathname === "/target")).toBe(false)
    } finally { await worker.close() }
  })
}
