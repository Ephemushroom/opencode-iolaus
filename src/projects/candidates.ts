import type { ProjectNote } from "./notes"

const generic = /项目|目标|范围|任务|工作|继续|处理|跟进|进度|更新|检查|测试|验收|开发|计划|版本|发布|上线|需求|问题|修复|\b(?:project|task|work|goal|scope|the|and|for|with|this|update|check|test|review|release|version|status)\b/g

function terms(text: string) {
  const words = new Set<string>()
  for (const [word] of text.replace(generic, " ").matchAll(/[a-z]{3,}|[\p{Script=Han}]+/gu)) {
    if (/^[a-z]/.test(word)) words.add(word)
    else for (let i = 1; i < word.length; i++) words.add(word.slice(i - 1, i + 1))
  }
  return words
}

function excerpt(context: string) {
  // Scope sections can follow a long introduction. Bound the matching excerpt, not the source Markdown.
  const sections = context.split(/(?=^#{1,6}\s+)/m)
  return sections.filter(s => /^#{1,6}[ \t]+(?:目标|范围|goals?\b|scope\b)/i.test(s))
    .map(s => s.slice(0, 512).replace(/^[^\n]*/, "")).join(" ").slice(0, 1024)
}

function versions(text: string) {
  return (text.match(/\d+(?:\.\d+)+/g) ?? []).map(v => v.replace(/^(\d+\.\d+)\.0$/, "$1"))
}

function mentions(query: string, label: string) {
  if (label.length < 3 || !/\p{L}/u.test(label.replace(generic, ""))) return false
  if (!/^[a-z0-9_-]+$/.test(label)) return query.includes(label)
  for (let i = query.indexOf(label); i !== -1; i = query.indexOf(label, i + 1)) {
    if (!/[a-z0-9_]/.test(query[i - 1] ?? "") && !/[a-z0-9_]/.test(query[i + label.length] ?? "")) return true
  }
  return false
}

export function projectCandidates(notes: readonly ProjectNote[], text: string, focus?: string): { id: string, title: string }[] {
  const query = text.slice(0, 4000).toLowerCase()
  const wanted = terms(query), requested = new Set(versions(query))
  const ranked: { id: string, title: string, score: number }[] = []
  for (const { id, title, context } of notes) {
    const labels = [id, title].map(s => s.toLowerCase())
    const exact = labels.some(s => mentions(query, s))
    if (id === focus || exact) {
      ranked.push({ id, title, score: id === focus ? Infinity : Number.MAX_SAFE_INTEGER })
      continue
    }
    if (wanted.size < 2) continue
    const name = labels.join(" "), body = excerpt(context).toLowerCase()
    const named = versions(name)
    const current = named.length ? named : versions(body)
    const sameVersion = current.some(v => requested.has(v))
    if (requested.size && current.length && !sameVersion) continue
    const primary = terms(name)
    let hits = 0, score = 0
    for (const word of new Set([...primary, ...terms(body)])) {
      if (!wanted.has(word)) continue
      hits++
      score += primary.has(word) ? 2 : 1
    }
    if (hits >= 2) ranked.push({ id, title, score: score + (sameVersion ? 2 : 0) })
  }
  return ranked.sort((a, b) => b.score - a.score).slice(0, 4).map(({ id, title }) => ({ id, title }))
}
