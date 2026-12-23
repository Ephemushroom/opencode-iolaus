import type { Note } from "./notes"
import { taskIdentity, taskKey } from "./tasks"
import { searchKnowledge } from "./knowledge-search"

type Kind = "task" | "knowledge" | "source"
type Point<K extends Kind = Kind> = { readonly kind: K; readonly key: string }
type Edge =
  | { from: Point<"task" | "knowledge">; to: Point<"knowledge">; relation?: "related" | "depends_on" | "knowledge" | "supersedes" }
  | { from: Point<"knowledge">; to: Point<"source"> }
export type KnowledgePath = { readonly from: Point; readonly to: Point; readonly edges: readonly Edge[] }

export function identity(point: Point): KnowledgePath {
  return { from: point, to: point, edges: [] }
}

export function edge(step: Edge): KnowledgePath {
  const { from, to } = step
  if (!(from.kind === "task" && to.kind === "knowledge") &&
      !(from.kind === "knowledge" && (to.kind === "knowledge" || to.kind === "source"))) {
    throw new Error("Unsupported knowledge edge")
  }
  return { from, to, edges: [step] }
}

export function compose(left: KnowledgePath, right: KnowledgePath): KnowledgePath {
  if (left.to.kind !== right.from.kind || left.to.key !== right.from.key) {
    throw new Error("Path endpoint mismatch")
  }
  return { from: left.from, to: right.to, edges: [...left.edges, ...right.edges] }
}

function text(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && !/[\x00-\x1f\x7f-\x9f]/.test(value)
}

function day(value: unknown) {
  return text(value) && /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().startsWith(value)
}

export function knowledge(notes: Note[], args: string[]): string {
  const [action, query] = args
  if (action !== "search" && !(action === "lint" && args.length === 1) &&
      !(["explore", "impact"].includes(action) && args.length === 2 && text(query))) {
    throw new Error("Usage: knowledge lint | explore <id> | search <term> | impact <repo>")
  }
  const issues: string[] = []
  const reserved = new Set<string>()
  const rows = notes.filter(n => /^(wiki\/.+|work\/tasks\/[^/]+)\.md$/.test(n.path) &&
    !["wiki/Index.md", "wiki/Log.md"].includes(n.path)).map(note => {
    const { path, data } = note
    const kind = path.startsWith("wiki/") ? "knowledge" : "task"
    const issue = (message: string) => issues.push(`${path}: ${message}`)
    function list(field: string): string[] {
      const value = data[field]
      if (kind === "task" && value == null) return []
      if (!Array.isArray(value)) {
        issue(`expected ${field}: string[]`)
        return []
      }
      const items = value.filter(text)
      if (items.length !== value.length) issue(`invalid ${field} entry`)
      return items
    }
    if (data.type !== kind) issue(`expected type: ${kind}`)
    let id = text(data.id) ? data.id : path
    if (kind === "task") {
      id = taskIdentity(note, reserved).id
    } else if (!text(data.id)) issue("missing or invalid id")
    const repos = list("repos")
    const relations = kind === "knowledge" ? ["related", "depends_on", "supersedes"] as const : ["knowledge"] as const
    const links = relations.flatMap(relation => {
      if ((relation === "depends_on" || relation === "supersedes") && data[relation] === undefined) return []
      return list(relation).map(link => ({ relation, link }))
    })
    const outgoing: KnowledgePath[] = []
    if (kind === "knowledge") {
      if (data.aliases !== undefined) list("aliases")
      if (data.review_policy !== undefined && (!text(data.review_policy) || !["manual", "on-change", "historical"].includes(data.review_policy))) issue("invalid review_policy")
      if (data.review_after != null && !day(data.review_after)) issue("invalid review_after")
      if (!text(data.status) || !["verified", "proposed", "unverified", "stale", "superseded"].includes(data.status)) {
        issue("invalid knowledge status")
      } else if (data.status !== "verified") issue(`status: ${data.status}`)
      if (!day(data.last_verified)) issue("missing or invalid last_verified")
      const sources = list("sources")
      if (!sources.length) issue("missing source evidence")
      for (const key of sources) outgoing.push(edge({ from: { kind, key: path }, to: { kind: "source", key } }))
      const covered = new Set<string>()
      for (const revision of list("revisions")) {
        const match = /^(.+)@[a-f0-9]{7,64}$/i.exec(revision)
        if (!match || !repos.includes(match[1])) issue(`invalid revision: ${revision}`)
        else covered.add(match[1])
      }
      for (const repo of repos) if (!covered.has(repo)) issue(`missing revision: ${repo}`)
    }
    const title = text(data.title) ? ` ${data.title}` : ""
    const status = text(data.status) ? data.status : "?"
    const label = `${id}${title} [${status}] (${path})`
    return { note, kind, id, label, repos, links, outgoing, issue, incoming: [] as KnowledgePath[] } as const
  })
  if (action === "search") return searchKnowledge(rows.map(({ note, id }) => ({ ...note, data: { ...note.data, id } })), args.slice(1))
  const byPath = new Map(rows.map(row => [row.note.path, row]))
  const ids = Map.groupBy(rows, row => taskKey(row.id))
  const targets = Map.groupBy(rows.filter(row => row.kind === "knowledge"), row => row.note.path.toLowerCase())
  for (const row of rows) {
    if (ids.get(taskKey(row.id))!.length > 1) row.issue(`ambiguous id: ${row.id}`)
    for (const { link, relation } of row.links) {
      const name = /^\[\[(wiki\/[^\[\]#|]+)(?:#[^\[\]|]+)?(?:\|[^\[\]]+)?\]\]$/.exec(link)?.[1]
      const matches = name && targets.get(name.toLowerCase().replace(/\.md$/, "") + ".md")
      if (!matches || matches.length !== 1) {
        row.issue(`${matches ? "ambiguous" : "broken"} link: ${link}`)
        continue
      }
      const target = matches[0]
      if (relation === "depends_on" && target === row) row.issue("self dependency")
      const path = edge({ from: { kind: row.kind, key: row.note.path }, to: { kind: "knowledge", key: target.note.path }, relation })
      row.outgoing.push(path)
      target.incoming.push(path)
    }
  }
  if (action === "lint") return issues.join("\n") || "OK"
  const reverse = action === "impact"
  const roots = reverse ? rows.filter(row => row.repos.includes(query)) : ids.get(taskKey(query)) ?? []
  if (!reverse && roots.length !== 1) throw new Error(`${roots.length ? "Ambiguous" : "Unknown"} id: ${query}`)
  const seen = new Set(roots.map(row => row.note.path))
  const pending = roots.map(row => identity({ kind: row.kind, key: row.note.path })).reverse()
  const output: string[] = []
  while (pending.length) {
    const path = pending.pop()!
    const row = byPath.get((reverse ? path.from : path.to).key)!
    output.push(reverse ? `${row.label} · ${path.edges.length ? row.kind === "task" ? "linked task" : "indirect dependency" : "direct repository"}` : row.label)
    for (const step of reverse ? row.incoming : row.outgoing) {
      const first = step.edges[0]
      const relation = "relation" in first ? first.relation : undefined
      if (reverse && (relation === "related" || relation === "supersedes")) continue
      const next = reverse ? step.from : step.to
      output.push(`  ${reverse ? "<-" : "->"} ${next.kind}: ${next.key}${relation && relation !== "knowledge" ? ` (${relation})` : ""}`)
      if (next.kind === "source" || seen.has(next.key)) continue
      seen.add(next.key)
      pending.push(reverse ? compose(step, path) : compose(path, step))
    }
  }
  return output.join("\n") || "No matches"
}
