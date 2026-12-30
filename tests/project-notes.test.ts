import { afterEach, beforeEach, expect, test } from "bun:test"
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { createProjectNote, projectLinks, projectNotes } from "../src/projects/notes"

let home: string
const allow = () => true
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "project-notes-")) })
afterEach(() => rmSync(home, { recursive: true, force: true }))

function put(relative: string, text: string) {
  const path = join(home, relative)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
  return path
}

test("new project is exclusive and round trips structured business context", () => {
  expect(() => createProjectNote(home, "../bad", "Bad", allow)).toThrow()
  expect(() => createProjectNote(home, "app", "App", () => false)).toThrow()
  const item = createProjectNote(home, "app", '客户端: "一"', allow)
  expect(projectNotes(home, allow)).toEqual([item])
  expect(projectNotes(home, () => false)).toEqual([])
  for (const label of ["决策", "约束", "验收"]) expect(item.context).toContain(label)
  expect(() => createProjectNote(home, "app", "Other", allow)).toThrow()
  expect(projectNotes(home, allow)).toEqual([item])
})

test("legacy notes preserve Markdown order, whitespace and whole-file revisions", () => {
  put("work/projects/old.md", "记录日期：2026-01-01\n\n## 目标与验收标准")
  const body = `\n# Name\n${"a".repeat(5000)}\n## 决策\nA\n## 约束\nB\n## 验收\nC  \n\n`
  const path = put("work/projects/app.md", body)
  const [app, old] = projectNotes(home, allow)
  expect(old.title).toBe("old")
  expect(app.title).toBe("Name")
  expect(app.context.length).toBe(body.length)
  expect(app.context).toBe(body)
  writeFileSync(path, readFileSync(path, "utf8").replace("aaa", "baa"))
  expect(projectNotes(home, allow)[0].revision).not.toBe(app.revision)
})

test("128 KiB is a file byte limit including metadata, not a character budget", () => {
  const header = "---\ntype: project\nid: app\n---\n"
  const tail = "\n## 附录\n末尾\n"
  const body = "x".repeat(128 * 1024 - Buffer.byteLength(header + tail)) + tail
  const path = put("work/projects/app.md", header + body)
  expect(projectNotes(home, allow)[0].context.length).toBe(body.length)
  expect(projectNotes(home, allow)[0].context).toBe(body)
  writeFileSync(path, header + body + "!")
  expect(projectNotes(home, allow)).toEqual([])
})

test("reject invalid metadata, unsafe files and linked ancestors", () => {
  for (const [i, yaml] of ["id: mismatch", "type: task", "id: a\nid: b", "title: [", "id: null"].entries())
    put(`work/projects/p${i}.md`, `---\n${yaml}\n---\n# App`)
  put("work/projects/broken.md", "---\ntype: project")
  put("work/projects/huge.md", "a".repeat(200000))
  const source = put("work/projects/source.md", "# Linked")
  linkSync(source, join(home, "work/projects/alias.md"))
  symlinkSync(source, join(home, "work/projects/link.md"))
  expect(projectNotes(home, allow)).toEqual([])
  const other = join(home, "other")
  mkdirSync(other)
  symlinkSync(join(home, "work"), join(other, "work"))
  expect(() => createProjectNote(other, "new", "New", allow)).toThrow()
})

test("task wiki links and explicit plan refs follow only the active root", () => {
  put("work/projects/app.md", '---\ntype: project\nid: app\nplans: ["[[work/plans/show/spec]]"]\n---\n')
  put("work/tasks/one.md", '---\nprojects: ["[[work/projects/app.md|App]]"]\nplan: hidden\n---\n')
  put("work/tasks/two.md", '---\nprojects: ["[[other/app]]"]\n---\n')
  put(".iolaus/plans/hidden/spec.md", "# Hidden")
  put("work/plans/show/spec.md", "# Visible")
  expect(projectLinks(home, "app", allow)).toEqual({ tasks: ["one"], plans: ["hidden"] })
  put("Workspace.md", "")
  put(".iolaus/plan-root", "work/plans")
  expect(projectLinks(home, "app", allow)).toEqual({ tasks: ["one"], plans: ["show"] })
  expect(projectLinks(home, "app", path => !path.endsWith("spec.md")).plans).toEqual([])
  put(".iolaus/plan-root", "../escape")
  expect(projectLinks(home, "app", allow)).toEqual({ tasks: ["one"], plans: [] })
})
