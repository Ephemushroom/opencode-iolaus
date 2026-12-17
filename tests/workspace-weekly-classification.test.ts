import { expect, test } from "bun:test"
import { classifyItems } from "../src/workspace/weekly-classification"
import type { Iteration } from "../src/workspace/weekly-iteration"

const common = { name: "同名", scope: "产品", checks: [] }
const iteration: Iteration = { id: "s", name: "S", goal: "交付", start: 0, end: 50, effective: 0, directions: [
  { ...common, id: "studio", group: "main", items: ["fix"], linked: [], refs: ["org/ui#1", "org/api#1", "org/ui#3"] },
  { ...common, id: "canvas", group: "special", items: [], linked: ["T-1"], refs: ["org/ui#2", "org/ui#3"] },
] }

test("explicit > confirmed link > scope, never infer from title/repo or task presence", () => {
  const items = [{ id: "fix", refs: ["T-1"] }, { id: "webhook", refs: ["org/api#1", "org/ui#1"] },
    { id: "task", refs: ["T-1", "org/ui#1"] }, { id: "shared", refs: ["org/ui#3"] }]
  const before = JSON.stringify({ items, iteration })
  const result = classifyItems([...items, ...items].reverse(), iteration)
  expect(result.map(r => r.direction)).toEqual(["studio", undefined, "canvas", "studio"])
  expect(result[0].reason).toBe("本人指定")
  expect(result[1].candidates).toHaveLength(2)
  expect(result[2].group).toBe("special")
  expect(result).toEqual(classifyItems(items, iteration))
  expect(classifyItems(items).every(r => !r.direction)).toBe(true)
  expect(JSON.stringify({ items, iteration })).toBe(before)
})
