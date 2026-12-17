import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { iterationExample, readIteration } from "../src/workspace/weekly-iteration"

const roots: string[] = []
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "weekly-"))
  roots.push(root)
  const folder = join(root, "work/iterations")
  return { root, folder, path: join(folder, "spring.md") }
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
const week = { start: +new Date(2026, 2, 2), end: +new Date(2026, 2, 9) }

test("optional, read-only and versioned at local exclusive cutoff", () => {
  const { root, folder, path } = fixture()
  expect(readIteration(root, week).warning).toBeTruthy()
  expect(readdirSync(root)).toEqual([])
  mkdirSync(folder, { recursive: true })
  const version = iterationExample.slice(iterationExample.indexOf("  - effective:"))
  const raw = iterationExample.slice(0, -4) + version.replace("03-02", "03-09").replace("简化结算", "缩短耗时")
  writeFileSync(path, raw)
  expect(readIteration(root, week).iteration?.goal).toBe("简化结算")
  expect(readIteration(root, { start: week.end, end: week.end + 1 }).iteration?.goal).toBe("缩短耗时")
  expect(readIteration(root, { ...week, start: week.start - 1 }).warning).toContain("跨迭代")
  expect(readFileSync(path, "utf8")).toBe(raw)
  writeFileSync(join(folder, "other.md"), iterationExample.replace("spring", "other"))
  expect(readIteration(root, week).warning).toContain("冲突")
})

test("missing history, duplicate IDs, unsafe links and unconfirmed versions fail closed", () => {
  const { root, folder, path } = fixture()
  mkdirSync(folder, { recursive: true })
  for (const raw of [iterationExample.replace("effective: 2026-03-02", "effective: 2026-03-09"),
    iterationExample.replace("release", "smoke"), iterationExample.replace("org/shop#88", "../private"),
    iterationExample.replace("true", "false")]) {
    writeFileSync(path, raw)
    expect(readIteration(root, week).iteration).toBeUndefined()
  }
  symlinkSync(path, join(folder, "other.md"))
  expect(readIteration(root, week).warning).toContain("路径")
})
