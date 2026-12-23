import type { Note } from "./notes"

function normalize(value: string) {
  return value.normalize("NFKC").trim().toLowerCase()
}

function parse(args: string[]) {
  const usage = new Error("Usage: wiki search [TERM] [--domain ID] [--kind KIND] [--repo ALIAS] [--type knowledge|task] [--status STATUS]")
  if (!args.length || args.some(arg => !arg.trim() || /[\x00-\x1f\x7f-\x9f]/.test(arg))) throw usage
  const term = args[0].startsWith("--") ? "" : normalize(args[0])
  const filters = new Map<string, string>()
  for (let i = term ? 1 : 0; i < args.length; i += 2) {
    const key = /^--(domain|kind|repo|type|status)$/.exec(args[i])?.[1]
    if (!key || filters.has(key) || !args[i + 1] || args[i + 1].startsWith("--")) throw usage
    const value = normalize(args[i + 1])
    if (key === "type" && value !== "knowledge" && value !== "task") throw usage
    filters.set(key, value)
  }
  return { term, filters }
}

function tokens(text: string) {
  const result = new Set<string>()
  for (const [run] of text.matchAll(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}])+/gu)) {
    if (!/^\p{Script=Han}/u.test(run)) result.add(run)
    else {
      const chars = [...run]
      for (let i = 1; i < chars.length; i++) result.add(chars[i - 1] + chars[i])
    }
  }
  return result
}

function strings(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value]).filter((item): item is string => typeof item === "string")
}

const fillers = new Set(["如何", "怎么", "怎样", "我们", "可以", "能否", "这个", "哪些", "是否", "什么", "为何", "为什", "需要", "已经", "一个", "里的", "了什", "没有", "时候", "有什", "在哪", "哪儿", "哪里"])

function score(term: string, query: Set<string>, fields: [number, string[]][]) {
  if (!term) return 1
  const hits = new Map<string, number>()
  let literal = 0
  for (const [weight, values] of fields) {
    for (const value of values) {
      const text = normalize(value)
      if (text.includes(term)) literal = Math.max(literal, weight * (text === term ? 2 : 1))
      for (const token of tokens(text)) {
        if (query.has(token) && !fillers.has(token)) hits.set(token, Math.max(weight, hits.get(token) ?? 0))
      }
    }
  }
  // Count each clue once. A shared product name alone doesn't identify an unfamiliar feature.
  if (!literal) {
    const words = [...query].filter(token => !/^\p{Script=Han}/u.test(token))
    if (words.filter(word => hits.has(word)).length * 3 < words.length * 2) return 0
    if (/^(如何|怎么|怎样)/.test(term) && hits.size === 1 && query.size > 3) return 0
    if (!words.length && ![...hits.values()].some(weight => weight >= 5) && hits.size * 2 <= query.size) return 0
    if (hits.size < 2 && (words.length || ![...hits.values()].some(weight => weight >= 5))) return 0
  }
  return literal + [...hits.values()].reduce((sum, weight) => sum + weight, 0)
}

export function searchKnowledge(notes: Note[], args: string[]): string {
  const { term, filters } = parse(args)
  const query = tokens(term)
  const rows = []
  for (const { path, data, body } of notes) {
    const type = path.startsWith("wiki/") ? "knowledge" : "task"
    const facets: Record<string, string[]> = {
      type: [type], domain: strings(data.domain), kind: strings(data.kind), repo: strings(data.repos), status: strings(data.status),
    }
    if (![...filters].every(([key, value]) => facets[key].some(item => normalize(item) === value))) continue
    const labelText = (value: unknown, fallback: string) =>
      typeof value === "string" && value.trim() && !/[\x00-\x1f\x7f-\x9f]/.test(value) ? value : fallback
    const id = labelText(data.id, path)
    const title = labelText(data.title, "")
    const headings = body.split(/\r?\n/).filter(line => /^ {0,3}#{1,6}\s/.test(line))
    const rank = score(term, query, [
      [12, [id]], [8, [title, path.split("/").at(-1)!.slice(0, -3)]], [7, strings(data.aliases)], [5, headings], [2, Object.values(facets).flat()], [1, [body, path]],
    ])
    if (!rank) continue
    const label = `${id}${title ? ` ${title}` : ""} [${labelText(data.status, "?")}] (${path})`
    rows.push({ rank, path, label: `${type}: ${label}` })
  }
  return rows.sort((a, b) => b.rank - a.rank || a.path.localeCompare(b.path)).map(row => row.label).join("\n") || "No matches"
}
