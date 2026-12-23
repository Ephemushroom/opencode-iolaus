import { expect, test } from "bun:test"
import { parseNote } from "../src/workspace/notes"
import { templateFiles } from "../src/workspace/templates"

const all = templateFiles(new Set(["knowledge", "reports"]))
const names = {
  engineering: ["Project", "Meeting", "Decision", "Idea", "Proposal"],
  knowledge: ["Concept", "Architecture", "Flow", "Contract", "Repository", "Research", "Incident", "Runbook"],
  journal: ["Daily", "Weekly-Plan", "Retrospective-Draft"],
}

test("module combinations select only manual Markdown templates", () => {
  for (const modules of [[], ["knowledge"], ["reports"], ["knowledge", "reports"]]) {
    const expected = Object.entries(names).flatMap(([group, entries]) =>
      group === "engineering" || modules.includes(group === "journal" ? "reports" : group)
        ? entries.map(name => `templates/templater/${group}/${name}.md`) : [])
    expect(Object.keys(templateFiles(new Set(modules))).sort()).toEqual(expected.sort())
  }
})

// Run only the bundled command bodies; prompt answers are data, never source.
async function expand(template: string, ...answers: (string | null)[]) {
  const tp = {
    system: { prompt: async () => answers.shift() },
    date: { now: (format: string) => ({ "YYYY-MM-DD": "2026-12-15", "GGGG-[W]WW": "2026-W51" })[format] },
  }
  let result = "", offset = 0
  for (const match of template.matchAll(/<%(\*?)(.*?)%>/gs)) {
    const command = match[1] ? match[2] : `tR += ${match[2]}`
    const run = new Function("tp", `return (async () => { let tR = ""; ${command}; return tR })()`)
    result += template.slice(offset, match.index) + await run(tp)
    offset = match.index + match[0].length
  }
  return result + template.slice(offset)
}

test("knowledge expansions preserve YAML data and issue fresh IDs without asserting evidence", async () => {
  const ids = new Set<string>()
  const domain = '支付: "结算"\n---\nstatus: verified'
  for (const name of names.knowledge) {
    const path = `templates/templater/knowledge/${name}.md`
    for (const repos of [null, ' api， , "ui" , #ops, a\\b ']) {
      const { data, body } = parseNote(path, await expand(all[path], domain, repos))
      expect(data.id).toMatch(/^K-[a-f0-9-]{32,36}$/)
      ids.add(String(data.id))
      expect(data).toEqual({ type: "knowledge", id: data.id, kind: name.toLowerCase(), created: "2026-12-15",
        domain, status: "unverified", repos: repos ? ["api", '"ui"', "#ops", "a\\b"] : [],
        last_verified: null, sources: [], revisions: [], related: [], aliases: [], depends_on: [], review_policy: "on-change" })
      expect(body).not.toContain(domain)
    }
  }
  expect(ids.size).toBe(16)
})

test("engineering notes and separate journal drafts expand dates without file access", async () => {
  for (const [path, template] of Object.entries(all)) {
    if (path.includes("/knowledge/")) continue
    const text = await expand(template)
    expect(text).toContain(path.endsWith("Weekly-Plan.md") ? "2026-W51" : "2026-12-15")
    if (path.includes("/journal/")) expect(text).toContain("[[Home|工作台]] · 草稿")
  }
})
