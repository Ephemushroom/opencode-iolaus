import { expect, test } from "bun:test"
import { parse } from "yaml"
import { knowledgeBase, knowledgeHome, knowledgeInsights } from "../src/workspace/knowledge-views"
import { scaffold } from "../src/workspace/scaffold"

test("native knowledge navigation separates current topics from history without community plugins", () => {
  const files = scaffold(["knowledge"])
  expect(files["views/Insights.md"]).toBeUndefined()
  expect(files["views/Knowledge.base"]).toBe(knowledgeBase())
  expect(files["Home.md"]).toContain(knowledgeHome())
  const { views, filters } = parse(knowledgeBase())
  expect(filters.and).toContain('note.type == "knowledge"')
  expect(views.map((v: { name: string }) => v.name)).toEqual(["Topics", "Recent", "By repository", "By kind", "Needs review", "Stale", "History"])
  expect(views[0].groupBy.property).toBe("note.domain")
  expect(views[1].sort).toEqual([{ property: "file.mtime", direction: "DESC" }])
  expect(views[2].order).toContain("note.repos")
  expect(views[3].groupBy.property).toBe("note.kind")
  for (const view of views.slice(0, 5)) expect(view.filters.and).toContain('note.status != "superseded"')
  expect(views[5].filters.and).toEqual(['note.status == "stale"'])
  expect(views[6].filters.and).toEqual(['note.status == "superseded"'])
  for (const zh of [true, false]) {
    const home = knowledgeHome(zh)
    expect(home.match(/!\[\[views\/Knowledge.base#[^\]]+\]\]/g)).toEqual(["![[views/Knowledge.base#Recent]]"])
    for (const view of views) expect(home).toContain(`Knowledge.base#${view.name}`)
  }
})

test("knowledge insights keep other modules separate and use one read-only facet query", () => {
  const files = scaffold([], ["dataview", "templater-obsidian"], true)
  expect(files["views/Insights.md"]).toContain(knowledgeInsights())
  for (const zh of [true, false]) {
    const section = knowledgeInsights(zh)
    expect(section).toMatch(/^## /)
    expect(section).toContain('FROM "wiki"')
    expect(section).toContain('status != "superseded"')
    expect(section).toContain("GROUP BY facet")
    expect(section).not.toMatch(/dataviewjs|work\/tasks|Tickets.base/)
  }
  const pages = Object.entries(files).filter(([path]) => path === "templates/native/Knowledge.md" || path.startsWith("templates/templater/knowledge/"))
  expect(pages).toHaveLength(9)
  for (const [, page] of pages) {
    expect(page).toContain("wiki/<domain>/")
    expect(page).toMatch(/domain:.*\nkind:/)
    expect(page).toMatch(/## (What questions|能回答什么问题)/)
    for (const field of ["aliases: []", "depends_on: []", "review_policy: on-change"]) expect(page).toContain(field)
  }
})
