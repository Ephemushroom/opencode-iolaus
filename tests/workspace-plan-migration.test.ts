import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs"
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { planRoot } from "../src/config/plan-root"
import { loadPlan } from "../src/roles/plan"
import { parseNote } from "../src/workspace/notes"
import { migratePlans } from "../src/workspace/plan-migration"

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "workspace-plans-"))
  roots.push(root)
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  const read = (path: string) => readFileSync(join(root, path), "utf8")
  return { root, write, read }
}

test("empty storage switch needs an initialized workspace and preview makes no changes", () => {
  const { root, write, read } = fixture()
  expect(() => migratePlans(root, "visible", true)).toThrow("Workspace.md")
  write("Workspace.md", "# Workspace")
  expect(migratePlans(root, "visible", false)).toContain("Preview")
  expect(readdirSync(root)).toEqual(["Workspace.md"])
  migratePlans(root, "visible", true)
  expect(read(".iolaus/plan-root")).toBe("work/plans\n")
  expect(migratePlans(root, "visible", true)).toContain("no changes")
  migratePlans(root, "hidden", true)
  expect(planRoot(root)).toBe(".iolaus/plans")
})

test("round trip preserves proposals, selectors, comments, original bytes, loose research and task notes", () => {
  const { root, write, read } = fixture()
  write("Workspace.md", "# Workspace")
  write("work/tasks/T-001.md", "untouched")
  write(".iolaus/plans/research.md", "notes")
  write(".iolaus/plans/proposal/spec.md", "# One\n> 状态：提案，待确认后再拆票。\n")
  write(".iolaus/plans/proposal/tickets/.DS_Store", "\0")
  const spec = "---\r\n# keep\r\nstatus: accepted # original\r\ncustom: 1\r\n---\r\n# My: Spec\r\n"
  write(".iolaus/plans/demo/spec.md", spec)
  const body = "# 02: Follow\n**Blocked by:** 01\n**Repo:** api\n**Base ref:** origin/main\n"
  write(".iolaus/plans/demo/tickets/02-follow.md", body)
  write(".iolaus/plans/demo/tickets/01-first.md", "# 01: First\n**Blocked by:** None\n**Worktree:** branch:test/example")
  expect(migratePlans(root, "visible", false)).toContain("Skipped 1: .iolaus/plans/research.md")
  const backup = migratePlans(root, "visible", true).split("Backup: ")[1]
  expect(readFileSync(join(backup, ".iolaus/plans/demo/spec.md"), "utf8")).toBe(spec)
  expect(readdirSync(join(root, ".iolaus/plans"))).toEqual(["research.md"])
  expect(loadPlan(root, "demo").ok).toBe(true)
  const visible = read("work/plans/demo/spec.md")
  expect(visible.endsWith(spec.slice(5))).toBe(true)
  expect(parseNote("spec", visible).data).toMatchObject({ type: "spec", id: "demo", status: "accepted", title: "My: Spec", tasks: [], knowledge: [] })
  expect(parseNote("proposal", read("work/plans/proposal/spec.md")).data.status).toBe("proposed")
  const ticket = parseNote("ticket", read("work/plans/demo/tickets/02-follow.md"))
  expect(ticket.body).toBe(body)
  expect(ticket.data).toMatchObject({ type: "ticket", id: "02", repo: "api", blocked_by: ["01"], status: "unknown", spec: "[[work/plans/demo/spec]]" })
  migratePlans(root, "hidden", true)
  expect(read(".iolaus/plans/demo/spec.md")).toBe(visible)
  expect(read(".iolaus/plans/research.md")).toBe("notes")
  expect(read("work/tasks/T-001.md")).toBe("untouched")
  expect(read(".iolaus/plans/proposal/tickets/.DS_Store")).toBe("\0")
  expect(loadPlan(root, "demo").ok).toBe(true)
  expect(existsSync(join(root, "work/plans/demo"))).toBe(false)
})

test("a competing migration and a stale staged copy cannot supersede a changed original", () => {
  const { root, write, read } = fixture()
  write("Workspace.md", "# Workspace")
  const path = ".iolaus/plans/a/spec.md"
  write(path, "# A")
  const rename = fs.renameSync
  const spy = spyOn(fs, "renameSync").mockImplementation((from, dest) => {
    if (from === join(root, ".iolaus/plans/a")) {
      expect(() => migratePlans(root, "visible", true)).toThrow("plan-migration.lock")
      expect(() => planRoot(root)).toThrow("plan-migration.lock")
      expect(loadPlan(root, "a").ok).toBe(false)
      write(path, "# B")
    }
    rename(from, dest)
  })
  try {
    expect(() => migratePlans(root, "visible", true)).toThrow("Changed file")
  } finally { spy.mockRestore() }
  expect(read(path)).toBe("# B")
  expect(planRoot(root)).toBe(".iolaus/plans")
  expect(migratePlans(root, "visible", true)).toContain("Applied")
  expect(parseNote("spec", read("work/plans/a/spec.md")).data.status).toBe("unknown")
})

test("a late publication failure restores both plans and leaves the old selector active", () => {
  const { root, write, read } = fixture()
  write("Workspace.md", "# Workspace")
  for (const slug of ["a", "b"]) write(`.iolaus/plans/${slug}/spec.md`, `# ${slug}`)
  const rename = fs.renameSync
  const spy = spyOn(fs, "renameSync").mockImplementation((from, dest) => {
    if (dest === join(root, ".iolaus/plan-root")) throw new Error("marker unavailable")
    rename(from, dest)
  })
  try {
    expect(() => migratePlans(root, "visible", true)).toThrow("Rolled back")
  } finally { spy.mockRestore() }
  expect(planRoot(root)).toBe(".iolaus/plans")
  for (const slug of ["a", "b"]) expect(read(`.iolaus/plans/${slug}/spec.md`)).toBe(`# ${slug}`)
  expect(readdirSync(join(root, "work/plans"))).toEqual([])
})

for (const conflict of ["duplicate", "unrelated", "symlink", "hardlink", "metadata", "ticket", "marker"]) {
  test(`reject ${conflict} before moving any plan`, () => {
    const { root, write, read } = fixture()
    write("Workspace.md", "# Workspace")
    write(".iolaus/plans/a/spec.md", "# A")
    if (conflict === "duplicate") write("work/plans/a/spec.md", "# A")
    if (conflict === "unrelated") write(".iolaus/plans/a/other.md", "keep")
    if (conflict === "symlink") symlinkSync("missing", join(root, "work"))
    if (conflict === "hardlink") {
      write("other.md", "outside the plan tree")
      linkSync(join(root, "other.md"), join(root, ".iolaus/plans/research.md"))
    }
    if (conflict === "metadata") write(".iolaus/plans/b/spec.md", "---\nid: other\n---\n# B")
    if (conflict === "ticket") write(".iolaus/plans/a/tickets/01-x.md", "# X\n**Blocked by:** 02")
    if (conflict === "marker") write(".iolaus/plan-root", "../outside")
    for (const apply of [false, true]) expect(() => migratePlans(root, "visible", apply)).toThrow()
    expect(read(".iolaus/plans/a/spec.md")).toBe("# A")
    expect(readdirSync(join(root, ".iolaus")).some(name => name.startsWith("plan-backup-"))).toBe(false)
  })
}
