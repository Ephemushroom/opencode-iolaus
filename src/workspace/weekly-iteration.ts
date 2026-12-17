import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { parseNote } from "./notes"
import { date, line } from "./tasks"
import { inspect } from "./vault"

export type WeeklyWindow = { start: number; end: number }
export type Check = { id: string; condition: string; phase: string; environment: string }
export type Direction = {
  id: string; name: string; group: "main" | "special"; scope: string
  items: string[]; linked: string[]; refs: string[]; checks: Check[]
}
export type Iteration = {
  id: string; name: string; start: number; end: number; effective: number; goal: string; directions: Direction[]
}
export type Selection = { iteration: Iteration; warning?: never } | { iteration?: never; warning: string }

export const iterationExample = `---
id: spring
name: 春季迭代
from: 2026-03-02
until: 2026-03-30
versions:
  - effective: 2026-03-02
    confirmed: true
    goal: 简化结算
    directions:
      - id: checkout
        name: 结算
        group: main
        scope: 新结算页
        linked: [T-12]
        refs: ["org/shop#88"]
        checks:
          - { id: smoke, phase: test, environment: dev, condition: 冒烟通过 }
          - { id: release, phase: deploy, environment: prod, condition: 生产发布成功 }
      - id: study
        name: 性能调研
        group: special
        scope: 延迟分析
        checks:
          - { id: findings, phase: review, environment: none, condition: 结论评审通过 }
---
`

function requireValid(value: unknown): asserts value {
  if (!value) throw new Error("Invalid iteration")
}

function record(value: unknown): Record<string, unknown> {
  requireValid(value && typeof value === "object" && !Array.isArray(value))
  return value as Record<string, unknown>
}

function list(value: unknown): unknown[] {
  requireValid(Array.isArray(value))
  return value
}

function text(value: unknown) {
  requireValid(line(value) && value === value.trim() && value.length <= 240)
  return value
}

function token(value: unknown) {
  requireValid(line(value) && /^[a-z0-9][a-z0-9_-]{0,79}$/i.test(value))
  return value
}

function identifiers(value: unknown) {
  if (value === undefined) return []
  const ids = list(value).map(text)
  requireValid(new Set(ids).size === ids.length)
  for (const id of ids) {
    // Task identities can include an encoded Home key; never decode or open it.
    if (/^task:(?:[\w.-]|%[\da-f]{2})+:[\w-]+$/i.test(id)) continue
    requireValid(/^(?:[\w][\w.:@-]*|[\w-]+\/[\w.-]+#\d+)$/.test(id) && !id.includes(".."))
  }
  return ids
}

function midnight(value: unknown) {
  const day = text(value)
  date(day)
  return +new Date(`${day}T00:00:00`)
}

function direction(raw: unknown): Direction {
  const d = record(raw)
  requireValid(d.group === "main" || d.group === "special")
  const checks = list(d.checks).map(entry => {
    const c = record(entry)
    return { id: token(c.id), condition: text(c.condition), phase: token(c.phase), environment: token(c.environment) }
  })
  return { id: token(d.id), name: text(d.name), scope: text(d.scope), group: d.group, checks,
    items: identifiers(d.items), linked: identifiers(d.linked), refs: identifiers(d.refs) }
}

export function selectIteration(data: Record<string, unknown>, window: WeeklyWindow): Selection {
  const start = midnight(data.from), end = midnight(data.until)
  if (start > window.start || end < window.end) return { warning: "跨迭代，待确认范围" }
  let iteration: Iteration | undefined
  let previous = -Infinity
  const meanings = new Map<string, string>()
  for (const entry of list(data.versions)) {
    const v = record(entry)
    const effective = midnight(v.effective)
    if (effective >= window.end) continue
    requireValid(effective >= start && effective > previous && v.confirmed === true)
    previous = effective
    const directions = list(v.directions).map(direction)
    requireValid(directions.length && new Set(directions.map(d => d.id)).size === directions.length)
    const seen = new Set<string>()
    for (const d of directions) for (const check of d.checks) {
      const meaning = JSON.stringify([d.id, check])
      requireValid(!seen.has(check.id) && (!meanings.has(check.id) || meanings.get(check.id) === meaning))
      seen.add(check.id)
      meanings.set(check.id, meaning)
    }
    iteration = { id: token(data.id), name: text(data.name), start, end, effective, goal: text(v.goal), directions }
  }
  return iteration ? { iteration } : { warning: "缺少历史版本，待确认范围" }
}

export function readIteration(root: string, window: WeeklyWindow): Selection {
  const folder = "work/iterations"
  const missing = { warning: "未设置适用迭代，待确认范围" }
  try {
    requireValid(window.start < window.end)
    if (!inspect(root, folder, true)) return missing
    const matches = []
    for (const file of readdirSync(join(root, folder)).sort()) {
      if (!file.endsWith(".md") || file.startsWith(".")) continue
      const path = `${folder}/${file}`
      requireValid(inspect(root, path))
      const { data } = parseNote(path, readFileSync(join(root, path), "utf8"))
      const start = midnight(data.from), end = midnight(data.until)
      requireValid(`${token(data.id)}.md` === file && start < end)
      if (start < window.end && end > window.start) matches.push(data)
    }
    if (!matches.length) return missing
    if (matches.length > 1) return { warning: "迭代范围冲突或跨迭代，待确认" }
    return selectIteration(matches[0], window)
  } catch {
    return { warning: "迭代路径、格式或版本无效，待确认范围" }
  }
}
