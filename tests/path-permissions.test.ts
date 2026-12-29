import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { allowsPath, evaluate, type PermissionRule } from "../src/ast-grep/permissions"
import { canSnapshot } from "../src/host/reviews"
import { projectNote } from "../src/projects/notes"

test("the last matching rule wins across both spellings, including ask", () => {
  const target = "/repo/src/a.ts"
  const relative = { action: "*", resource: "src/*", effect: "allow" } as const
  const absolute = { action: "read", resource: target, effect: "deny" } as const
  expect(canSnapshot("/repo", target, [relative, absolute])).toBe(false)
  expect(canSnapshot("/repo", target, [absolute, relative])).toBe(true)
  expect(canSnapshot("/repo", target, [relative, { ...absolute, effect: "allow" }, { ...relative, effect: "ask" }])).toBe(false)
  expect(canSnapshot("/repo", target, [{ ...absolute, effect: "allow" }])).toBe(true)
})

test("a sibling worktree needs both external and absolute edit grants", () => {
  const target = "/repo-wt/task/src/a.ts"
  const rules: PermissionRule[] = [{ action: "edit", resource: "src/*", effect: "allow" }]
  const edit = () => allowsPath("edit", "/repo", target, rules)
  expect(allowsPath("edit", "/repo-wt/task", target, rules)).toBe(true)
  rules.push({ action: "external_directory", resource: "/repo-wt/*", effect: "allow" })
  expect(edit()).toBe(false)
  rules.push({ action: "edit", resource: target, effect: "allow" })
  expect(edit()).toBe(true)
  rules.push({ action: "external_directory", resource: target, effect: "ask" })
  expect(edit()).toBe(false)
})

test("project notes respect absolute exclusions and later relative exceptions", () => {
  const root = mkdtempSync(join(tmpdir(), "iolaus-permissions-"))
  try {
    const note = "work/projects/demo.md"
    mkdirSync(join(root, "work/projects"), { recursive: true })
    writeFileSync(join(root, note), "# Demo")
    const rules: PermissionRule[] = [{ action: "read", resource: "work/*", effect: "allow" },
      { action: "read", resource: join(root, note), effect: "deny" }]
    const read = () => projectNote(root, "demo", path => allowsPath("read", root, path, rules))
    expect(read()).toBeUndefined()
    rules.push({ action: "read", resource: note, effect: "allow" })
    expect(read()?.title).toBe("Demo")
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test("Windows paths fold case; non-file resources never acquire aliases", () => {
  const rules = [{ action: "*", resource: "C:/Repo/*", effect: "allow" }] as const
  expect(evaluate("edit", "file", rules, "c:\\repo\\file")).toBe("allow")
  expect(evaluate("skill", "file", rules, "C:/Repo/file")).toBe("ask")
})
