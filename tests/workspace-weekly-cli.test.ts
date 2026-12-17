import { expect, test } from "bun:test"
import { execFile } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { weeklyPage, weeklyWorker } from "./fixtures/weekly-worker"

test("weekly CLI: explicit scope, recent pages, filtered PR, reviewed static snapshot and offline ledger", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "weekly-cli-"))
  writeFileSync(join(cwd, "Workspace.md"), "--project untrusted")
  const rows = Array.from({ length: 1800 }, (_, i) => ({ id: i + 1, project: "demo", title: `Research ${i}`,
    created_at: new Date(Date.parse("2025-01-03T12:00Z") - i * 60000).toISOString() }))
  const worker = await weeklyWorker(url => weeklyPage(url, url.pathname.endsWith("observations") ? rows : [
    { ...rows[0], completed: "org/shop#88 refactor; paired evaluation; PR checks passed; merged; dev CI failed" }]))
  const cli = (args: string[], input = "") => new Promise<string>((resolve, reject) => {
    const child = execFile(process.execPath, [join(import.meta.dir, "../src/workspace/cli.ts"), "weekly", ...args],
      { cwd, env: { ...process.env, IOLAUS_WEEKLY_WORKER: worker.origin } }, (error, stdout) => error ? reject(error) : resolve(stdout))
    child.stdin!.end(input)
  })
  const base = ["evidence", "2025-W01"], selected = [...base, "--project", "demo"]
  try {
    const ledger = await cli(["report", "2025-W01"])
    expect(await cli(base)).toContain("disabled")
    for (const args of [["--save"], ["--page", "0"], ["--filter"], ["--project"], ["--git", "org/shop", "main", "123"], ["--reviewed-stdin"]])
      await expect(cli([...selected, ...args])).rejects.toThrow()
    expect(worker.requests).toHaveLength(0)
    const first = await cli(selected)
    expect(first).toContain("1801 unique")
    expect(first).toContain("next --page 2")
    expect(first).toContain("observation:1 ")
    expect(await cli([...selected, "--page", "2"])).not.toContain("observation:1 ")
    const pr = await cli([...selected, "--filter", "shop#88"])
    expect(pr.match(/org\/shop#88 →/g)).toHaveLength(1)
    expect(pr).toContain("PR checks passed")
    expect(pr).toContain("dev CI failed")
    expect(pr).not.toContain("Research")
    expect(worker.requests.every(r => r.searchParams.get("project") === "demo")).toBe(true)
    const iteration = { id: "web", name: "Web 2.1", from: "2024-12-30", until: "2025-01-06", versions: [
      { effective: "2024-12-30", confirmed: true, goal: "Checkout", directions: [
        { id: "shop", group: "main", name: "Shop", scope: "checkout", refs: ["org/shop#88"], checks: [
          { id: "pr", phase: "merge", environment: "none", condition: "merged" },
          { id: "prod", phase: "deploy", environment: "prod", condition: "live" }] }] }] }
    const receipt = { iteration: "web", check: "pr", phase: "merge", environment: "none", source: "github-pr", locator: "PR88", ref: "org/shop#88", state: "done", at: "2025-01-02T12:00Z" }
    const later = { ...receipt, check: "prod", phase: "deploy", environment: "prod", source: "deployment", at: "2025-01-08T12:00Z" }
    const snapshot = await cli([...selected, "--reviewed-stdin", "--obsidian", "--filter", "shop#88"], JSON.stringify({ iteration, receipts: [receipt, later] }))
    expect(snapshot).toContain('<progress value="50" max="100"></progress> 50%（1/2）')
    expect(snapshot).toContain("outside cutoff")
    expect(snapshot).toContain("→ shop")
    await expect(cli([...base, "--reviewed-stdin"], JSON.stringify({ iteration, receipts: [{ ...later, source: "github-pr" }] }))).rejects.toThrow()
    const count = worker.requests.length
    expect(await cli(["report", "2025-W01"])).toBe(ledger)
    expect(worker.requests).toHaveLength(count)
    expect(readdirSync(cwd)).toEqual(["Workspace.md"])
    mkdirSync(join(cwd, "work/tasks"), { recursive: true })
    writeFileSync(join(cwd, "work/tasks/T-001.md"), `---
type: task
status: inbox
title: PRIVATE_TITLE
sources: [https://github.com/org/app/pull/88]
activity: ["2025-01-02 inbox PRIVATE_DETAIL"]
---
PRIVATE_BODY`)
    const task = await cli([...base, "--filter", "APP#88"])
    expect(task).toContain("refs: org/app#88")
    expect(task).toContain("not dated evidence")
    expect(task).not.toContain("PRIVATE")
    expect(await cli([...base, "--filter", "PRIVATE"])).toContain("0 matching links")
    expect(worker.requests).toHaveLength(count)
  } finally { await worker.close(); rmSync(cwd, { recursive: true }) }
})
