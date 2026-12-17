import type { Iteration } from "./weekly-iteration"

export type WeeklySubject = { id: string; refs: readonly string[] }

export function classifyItems(items: readonly WeeklySubject[], iteration?: Iteration) {
  const subjects = new Map<string, Set<string>>()
  for (const { id, refs } of items) {
    const keys = subjects.get(id) ?? new Set([id])
    for (const ref of refs) keys.add(ref)
    subjects.set(id, keys)
  }
  return [...subjects.keys()].sort().map(id => {
    const keys = subjects.get(id)!
    const candidates = (["items", "linked", "refs"] as const).flatMap(basis =>
      (iteration?.directions ?? []).flatMap(d => {
        const matches = d[basis].filter(key => basis === "items" ? key === id : keys.has(key))
        return matches.length ? [{ direction: d.id, group: d.group, basis, matches }] : []
      }))
    const best = candidates.filter(c => c.basis === candidates[0].basis)
    const choice = best.length === 1 ? best[0] : undefined
    return { id, direction: choice?.direction, group: choice?.group, candidates,
      reason: choice ? { items: "本人指定", linked: "已确认任务或计划", refs: "范围引用" }[choice.basis]
        : best.length ? "归属冲突，待确认" : "缺少归属依据，待确认" }
  })
}
