import { stringify } from "yaml"

export function knowledgeBase(): string {
  const current = 'note.status != "superseded"'
  const browse = { type: "table", filters: { and: [current] }, order: ["file.name", "note.domain", "note.kind", "note.repos", "note.status"] }
  const maintenance = { type: "table", order: ["file.name", "note.domain", "note.status", "note.last_verified", "note.sources", "note.review_policy"] }
  return stringify({
    filters: { and: ['file.inFolder("wiki")', 'file.ext == "md"', 'note.type == "knowledge"'] },
    views: [
      { ...browse, name: "Topics", groupBy: { property: "note.domain", direction: "ASC" } },
      { ...browse, name: "Recent", sort: [{ property: "file.mtime", direction: "DESC" }], limit: 10, order: ["file.name", "file.mtime", "note.domain", "note.status"] },
      { ...browse, name: "By repository", filters: { and: [current, "!note.repos.isEmpty()"] }, order: ["file.name", "note.repos", "note.domain", "note.kind", "note.status"] },
      { ...browse, name: "By kind", groupBy: { property: "note.kind", direction: "ASC" } },
      { ...maintenance, name: "Needs review", filters: { and: [current, { or: ['note.status != "verified"', "note.last_verified.isEmpty()", "note.sources.isEmpty()"] }] } },
      { ...maintenance, name: "Stale", filters: { and: ['note.status == "stale"'] } },
      { ...maintenance, name: "History", filters: { and: ['note.status == "superseded"'] } },
    ],
  }, { aliasDuplicateObjects: false })
}

export function knowledgeHome(zh = false): string {
  return `## [[wiki/Index|${zh ? "知识库" : "Knowledge"}]]

[[views/Knowledge.base#Topics|${zh ? "按领域" : "Topics"}]] · [[views/Knowledge.base#By repository|${zh ? "按仓库" : "By repository"}]] · [[views/Knowledge.base#By kind|${zh ? "按类型" : "By kind"}]] · [[docs/knowledge-domains|${zh ? "领域词表" : "Domains"}]]

### ${zh ? "最近更新" : "Recent updates"}

![[views/Knowledge.base#Recent]]

### ${zh ? "知识维护" : "Knowledge maintenance"}

[[views/Knowledge.base#Needs review|${zh ? "待核实" : "Needs review"}]] · [[views/Knowledge.base#Stale|${zh ? "已过期" : "Stale"}]] · [[views/Knowledge.base#History|${zh ? "历史版本" : "History"}]]`
}

export function knowledgeInsights(zh = false): string {
  return `## ${zh ? "知识概览" : "Knowledge overview"}

${zh ? "仅统计未被替代的知识页。若表格为空，请检查索引和页面类型；查询不可用时数量未知，不代表零。" : "Only non-superseded knowledge pages count. If empty, check indexing and page types. Unavailable counts are unknown, not zero."} [[wiki/Index]] · [[views/Knowledge.base#Needs review]]

\`\`\`dataview
TABLE WITHOUT ID key AS "${zh ? "分组" : "Group"}", length(rows) AS "${zh ? "页数" : "Pages"}", length(filter(rows, (r) => r.status = "verified")) AS "${zh ? "已核实" : "Verified"}", length(filter(rows, (r) => r.status != "verified" OR !r.last_verified OR !length(r.sources))) AS "${zh ? "待核实" : "Needs review"}", length(filter(rows, (r) => r.status = "stale")) AS "${zh ? "已过时" : "Stale"}"
FROM "wiki"
WHERE type = "knowledge" AND status != "superseded"
FLATTEN list("${zh ? "总览" : "All"}", "${zh ? "领域" : "Domain"}: " + choice(domain, domain, "${zh ? "未知" : "Unknown"}"), "${zh ? "类型" : "Kind"}: " + choice(kind, kind, "${zh ? "未知" : "Unknown"}")) AS facet
GROUP BY facet
SORT key ASC
\`\`\``
}
