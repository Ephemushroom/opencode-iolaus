import { afterEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { assertPlanPath, planRoot } from "../src/config/plan-root"
import { checkViews } from "../src/workspace/obsidian"
import { loadPlan } from "../src/roles/plan"
import { parseNote } from "../src/workspace/notes"

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "plan workspace-"))
  roots.push(root)
  const read = (path: string) => readFileSync(join(root, path), "utf8")
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  const run = (...args: string[]) => execFileSync(process.execPath, [resolve(import.meta.dir, "../src/workspace/cli.ts"), ...args],
    { cwd: root, stdio: "pipe", encoding: "utf8" }).trim()
  return { root, read, write, run }
}

test("no discovery by heuristic, parent, or unchecked paths", () => {
  const { root, write, run } = fixture()
  write("work/plans/one/spec.md", "# Legacy")
  expect(run("plans")).toBe(".iolaus/plans")
  expect(() => run("plans", "visible", "--apply")).toThrow("Workspace.md")
  for (const path of ["bad/../../read", "work//plans", "work\\plans", "/abs", "bad/./file"]) expect(() => assertPlanPath(root, path)).toThrow()
  write(".iolaus/plan-root", "work/plans\n")
  expect(() => planRoot(root)).toThrow("Workspace.md")
  write("Workspace.md", "# Workspace")
  expect(planRoot(root)).toBe("work/plans")
  expect(planRoot(join(root, "work"))).toBe(".iolaus/plans")
  for (const invalid of ["", "work/plans/", "work/plans\nother", "../other", "../../work/plans", "work/other"]) {
    write(".iolaus/plan-root", invalid)
    expect(() => planRoot(root)).toThrow("plan-root")
  }
})

test("plan switch connects original content, task backlink, native views and execution", () => {
  const { root, read, write, run } = fixture()
  run("init", "--profile", "custom", "--plugins", "dataview", "--apply")
  const home = "# Custom dashboard\n\nKeep me!\n"
  write("Home.md", home)
  write(".iolaus/plans/research.md", "untouched")
  const body = "# One\n\n> 状态：提案，待确认首批入口；未实施。\n"
  write(".iolaus/plans/one/spec.md", body)
  write(".iolaus/plans/one/tickets/01-a.md", "# 01: test\n**Blocked by:** None\n**Repo:** web\n- [ ] Verify\n")
  expect(run("plans", "visible")).toContain("views/Specs.base")
  expect(read("Home.md")).toBe(home)
  expect(read(".iolaus/plans/one/spec.md")).toBe(body)
  expect(() => run("plans", "visible", "--apply", "oops")).toThrow()
  run("plans", "visible", "--apply")
  expect(read(".iolaus/plans/research.md")).toBe("untouched")
  expect(run("plans")).toBe("work/plans")
  const spec = "work/plans/one/spec.md", ticket = "work/plans/one/tickets/01-a.md"
  expect(parseNote(spec, read(spec))).toMatchObject({ body, data: { type: "spec", id: "one", status: "proposed" } })
  expect(loadPlan(root, "one")).toMatchObject({ ok: true, plan: { spec, tickets: [{ repo: "web", path: ticket }] } })
  expect(read("Home.md").startsWith(home)).toBe(true)
  expect(read("views/Insights.md")).toContain("views/Tickets.base")
  const prior = readdirSync(join(root, ".iolaus"))
  run("plans", "visible", "--apply")
  expect(readdirSync(join(root, ".iolaus"))).toEqual(prior)
  expect(read("Home.md").split("views/Specs.base#Proposed")).toHaveLength(2)
  expect(run("init", "--show", "views/Specs.base")).toBe(read("views/Specs.base").trim())
  const cli = (args: string[]) => args[1] === "vault" ? root : args[3] === "view=All specs" ? spec : args[3] === "view=All tickets" ? ticket : ""
  expect(checkViews(root, [], "2026-12-15", "Example", cli)).toContain("All tickets: 1")
  expect(() => checkViews(root, [], "2026-12-15", "Example", args => args[3] === "view=All specs" ? "" : cli(args))).toThrow("All specs")
  run("todo", "add", "Sample")
  expect(() => run("todo", "plan", "T-001", "missing")).toThrow("Missing visible spec")
  run("todo", "plan", "T-001", "one")
  expect(read("work/tasks/T-001.md")).toContain("[[work/plans/one/spec]]")
  run("plans", "hidden", "--apply")
  expect(run("plans")).toBe(".iolaus/plans")
  expect(loadPlan(root, "one")).toMatchObject({ ok: true, plan: { spec: ".iolaus/plans/one/spec.md" } })
})

test("unsafe navigation destinations abort before switching", () => {
  const { root, run } = fixture()
  run("init", "--apply")
  symlinkSync(join(root, "Home.md"), join(root, "views/Specs.base"))
  expect(() => run("plans", "visible", "--apply")).toThrow()
  expect(planRoot(root)).toBe(".iolaus/plans")
})
