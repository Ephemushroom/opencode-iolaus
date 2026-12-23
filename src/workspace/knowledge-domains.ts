import type { Note } from "./notes"

export const registryPath = "docs/knowledge-domains.md"
export const domainKey = (s: string) => s.normalize("NFKC").trim().toLowerCase().replace(/[ _]+/g, "-")
const slug = /^[a-z0-9][a-z0-9-]{0,63}$/

export const registrySeed = `# Knowledge domains

Use one stable lowercase slug per domain. Keep the display label and comma-separated aliases unique. Add a row when the first topic needs it.

| ID | Label | Aliases | Scope |
| --- | --- | --- | --- |
`

export function domains(raw: string) {
  const lookup = new Map<string, string>()
  const ids = new Set<string>()
  const issues: string[] = []
  for (const row of raw.split(/\r?\n/)) {
    if (!row.trim().startsWith("|")) continue
    const parts = row.trim().split("|").slice(1, -1).map(s => s.trim())
    const [id, label, aliases] = parts
    if (id === "ID" || /^:?-+:?$/.test(id)) continue
    if (parts.length !== 4 || !slug.test(id) || !label || ids.has(id)) {
      issues.push(`Invalid or repeated domain row: ${id}`)
      continue
    }
    ids.add(id)
    for (const name of [id, label, ...aliases.split(/[,，]/)].map(domainKey).filter(Boolean)) {
      if (lookup.has(name) && lookup.get(name) !== id) issues.push(`Ambiguous domain: ${name}`)
      lookup.set(name, id)
    }
  }
  return { issues, resolve: (value: unknown) => typeof value === "string" ? lookup.get(domainKey(value)) : undefined }
}

export function knowledgeHealth(notes: Note[], index: string, registry: ReturnType<typeof domains>) {
  const topics = notes.filter(n => n.path.startsWith("wiki/") && n.data.type === "knowledge")
  const issues = [...registry.issues]
  const labels = new Map<string, string>()
  const targets = new Set(Array.from(index.matchAll(/\[\[(wiki\/[^\]#|\\\n]+)(?=\\?\||#|\]\])/g), m => m[1].replace(/\.md$/, "").toLowerCase()))
  for (const { data, path } of topics) {
    if (data.status === "superseded") continue
    const domain = registry.resolve(data.domain)
    if (!domain) issues.push(`${path}: unregistered domain`)
    else if (!path.toLowerCase().startsWith(`wiki/${domain}/`)) issues.push(`${path}: suggested folder wiki/${domain}/`)
    if (data.depends_on === undefined && Array.isArray(data.related) && data.related.length) issues.push(`${path}: related is navigation only; check whether any links are prerequisites (depends_on)`)
    if (!targets.has(path.slice(0, -3).toLowerCase())) issues.push(`${path}: not linked from wiki/Index.md`)
    for (const name of [data.title, path.split("/").at(-1)!.slice(0, -3), ...(Array.isArray(data.aliases) ? data.aliases : [])]) {
      if (typeof name !== "string" || !name.trim()) continue
      const key = domainKey(name)
      const other = labels.get(key)
      if (other && other !== path) issues.push(`${path}: duplicate name or alias candidate: ${other}`)
      labels.set(key, path)
    }
  }
  const current = topics.filter(n => n.data.status !== "superseded")
  const needs = current.filter(({ data }) => data.status !== "verified" || !data.last_verified || !Array.isArray(data.sources) || !data.sources.length)
  return [`Topics: ${current.length}; needs review: ${needs.length}; history: ${topics.length - current.length}; source drift: unchecked`,
    ...issues, ...(!topics.length ? ["No knowledge pages yet"] : [])].join("\n")
}
