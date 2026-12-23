import { expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { reviewKnowledge } from "../src/workspace/knowledge-review"
import type { Note } from "../src/workspace/notes"

const today = "2026-12-23"
function page(id: string, fields: Note["data"] = {}): Note {
  return { path: `wiki/billing/${id}.md`, body: "", data: {
    type: "knowledge", id, status: "verified", domain: "billing", repos: [], revisions: [], sources: [], ...fields,
  } }
}

function fixture(run: (cwd: string, before: string, head: string, blob: string) => void) {
  const root = mkdtempSync(join(tmpdir(), "wiki-review-"))
  const cwd = join(root, "checkout with spaces")
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], {
    cwd, encoding: "utf8", env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  }).trim()
  const write = (path: string, content: string) => writeFileSync(join(cwd, path), content)
  try {
    mkdirSync(join(cwd, "src"), { recursive: true })
    git("init", "-q", "-b", "main")
    write("src/keep.ts", "same")
    write("src/退款 rules.ts", "v1")
    write("obsolete.ts", "old")
    write(".gitattributes", "*.ts diff=tripwire\n")
    git("add", ".")
    git("commit", "-qm", "recorded version")
    const before = git("rev-parse", "HEAD")
    write("src/退款 rules.ts", "v2")
    unlinkSync(join(cwd, "obsolete.ts"))
    write("new.ts", "new")
    git("add", ".")
    git("commit", "-qm", "current version")
    const head = git("rev-parse", "HEAD"), blob = git("rev-parse", "HEAD:src/keep.ts")
    git("branch", before.slice(0, 9), head)
    git("replace", before, head)
    write("src/keep.ts", "dirty, ignored by committed comparisons")
    write("tripwire", "#!/bin/sh\ntouch TRIPPED\n")
    for (const key of ["diff.external", "diff.tripwire.textconv", "core.fsmonitor"]) git("config", key, "sh tripwire")
    mkdirSync(join(cwd, ".git/hooks"), { recursive: true })
    for (const hook of ["post-index-change", "reference-transaction", "post-checkout"]) {
      writeFileSync(join(cwd, ".git/hooks", hook), "#!/bin/sh\ntouch TRIPPED\n", { mode: 0o700 })
    }
    const index = readFileSync(join(cwd, ".git/index"))
    run(cwd, before, head, blob)
    expect(existsSync(join(cwd, "TRIPPED"))).toBe(false)
    expect(readFileSync(join(cwd, ".git/index"))).toEqual(index)
    expect(git("rev-parse", "HEAD")).toBe(head)
    expect(readFileSync(join(cwd, "src/keep.ts"), "utf8")).toStartWith("dirty")
  } finally { rmSync(root, { recursive: true, force: true }) }
}

function row(output: string, id: string) {
  return output.split("\n").find(s => s.startsWith(`${id} (`)) ?? ""
}

test("review compares real cited tree entries, separates repo drift and missing evidence, and never runs drivers", () => {
  fixture((cwd, before, head, blob) => {
    const args = ["review", "--repo", "api", "--checkout", cwd]
    const cited = (id: string, source: string, revision = before) => page(id, {
      repos: ["other", "api"], revisions: [`other@${head}`, `api@${revision}`], sources: ["other: new.ts", source],
    })
    const notes = [
      cited("Changed", "api: src/keep.ts; src/退款 rules.ts#validate", before.slice(0, 9)),
      cited("Stable", "api:src/keep.ts:12"), cited("Current", "api:src/keep.ts", head),
      cited("Gone", "api:obsolete.ts"), cited("Added", "api:new.ts"),
      cited("Partial", "api:src/退款 rules.ts; absent.ts"), cited("Missing", "api:missing.ts"),
      cited("Opaque", "https://example.invalid/?token=hidden"), cited("Bad", "api:../new.ts; /new.ts; :/; src/*.ts"),
      cited("Unknown", "api:new.ts", "a".repeat(40)), cited("Blob", "api:new.ts", blob),
      cited("Option", "api:new.ts", "--help"), page("NoPin", { repos: ["api"], revisions: [`other@${before}`] }),
      page("Conflict", { repos: ["api"], revisions: [`api@${before}`, `api@${head}`], sources: ["api:new.ts"] }),
      page("Other", { repos: ["other"], revisions: [`api@${before}`], sources: ["api: new.ts"] }),
    ]
    const original = structuredClone(notes)
    const output = reviewKnowledge(notes, args, today)
    expect(notes).toEqual(original)
    for (const id of ["Changed", "Gone", "Added", "Partial"]) expect(row(output, id)).toContain("source file changed: 1")
    expect(row(output, "Changed")).toContain("other repos not checked")
    expect(row(output, "Changed")).toContain("review source 2 file 2")
    expect(row(output, "Stable")).toContain("repo drift · cited files unchanged")
    expect(row(output, "Current")).toContain("revision matches HEAD · cited files unchanged")
    for (const id of ["Missing", "Partial", "Opaque", "Bad"]) {
      expect(row(output, id)).toContain("repo drift")
      expect(row(output, id)).toContain("unknown")
      expect(row(output, id)).not.toContain("unchanged")
    }
    for (const id of ["Unknown", "Blob", "Option", "NoPin", "Conflict"]) {
      expect(row(output, id)).toContain("unknown")
      expect(row(output, id)).not.toContain("drift")
    }
    expect(row(output, "Other")).toBe("")
    for (const privateValue of [cwd, "hidden", before, "--help", "src/退款 rules.ts"]) expect(output).not.toContain(privateValue)
  })
})

test("review follows only reverse on-change dependencies, with cycle and ambiguity protection", () => {
  fixture((cwd, before) => {
    const direct = { repos: ["api"], revisions: [`api@${before}`], sources: ["api: obsolete.ts"] }
    const depends_on = ["[[wiki/billing/Root.md#Heading|details]]"]
    const notes = [
      page("Root", { ...direct, depends_on: ["[[wiki/billing/Leaf]]"] }),
      page("Mid", { depends_on, repos: ["web"] }), page("Leaf", { depends_on: ["[[wiki/billing/mid]]"] }),
      page("Sidebar", { related: depends_on }), page("Other", { supersedes: depends_on }),
      page("Stable", { ...direct, sources: ["api:src/keep.ts"] }), page("StableChild", { depends_on: ["[[wiki/billing/Stable]]"] }),
      page("Manual", { ...direct, review_policy: "manual", review_after: today, depends_on }),
      page("History", { ...direct, review_policy: "historical", depends_on }), page("Replaced", { ...direct, status: "superseded" }),
      page("Twin", direct), page("twin"), page("Ambiguous", { depends_on: ["[[wiki/billing/Twin]]"] }),
    ]
    const output = reviewKnowledge(notes, ["review", "--checkout", cwd, "--repo", "api"], today)
    expect(row(output, "Mid")).toContain("review: depends_on Root")
    expect(row(output, "Leaf")).toContain("review: depends_on Mid")
    expect(output.match(/^Root \(/gm)).toHaveLength(1)
    for (const id of ["Sidebar", "Other", "StableChild", "Ambiguous"]) expect(row(output, id)).toBe("")
    expect(row(output, "Manual")).toContain(`manual · review_after due: ${today} · Git not checked`)
    for (const id of ["History", "Replaced"]) expect(row(output, id)).toEndWith("historical · Git not checked")
  })
})

test("review without a checkout only reports policy and reminders; a nested, linked or missing path is never a fallback", () => {
  fixture((cwd, before) => {
    const notes = [page("Past", { review_after: "2026-01-01", repos: ["api"], checkout: cwd, sources: ["api:new.ts"], revisions: [`api@${before}`] }),
      page("Later", { review_after: "2027-01-01" }), page("Bad", { review_after: "2026-02-30" }), page("Policy", { review_policy: "daily" })]
    const output = reviewKnowledge(notes, ["review"], today)
    expect(row(output, "Past")).toContain("review_after due: 2026-01-01 · Git not checked")
    expect(row(output, "Later")).toContain("review_after scheduled")
    expect(row(output, "Bad")).toContain("review_after unknown")
    expect(row(output, "Policy")).toContain("unknown policy · Git not checked")
    expect(output).not.toContain("repo drift")
    symlinkSync(cwd, join(cwd, "link"))
    for (const path of ["src", "link", "missing"]) {
      const result = reviewKnowledge(notes, ["review", "--repo", "api", "--checkout", join(cwd, path)], today)
      expect(row(result, "Past")).toContain("unknown: local Git root")
      expect(result).not.toContain(cwd)
      expect(result).not.toContain("source file changed")
    }
  })
})

test("candidate explains strong and contextual matches and a no-change decision without printing free text", () => {
  const hidden = "https://user:password@example.invalid/?token=private"
  const notes = [page("Main", { title: "Refund Rules", aliases: ["退款约束"], repos: ["api"], sources: ["api: a.ts; b.ts#fn", hidden] }),
    page("Context", { repos: ["api"] }), page("Past", { title: "Discounts", review_policy: "historical" }),
    page("user-profile", { domain: "Studio Web" }),
    page("Unsafe", { id: "ghp_PRIVATE", aliases: ["退款约束"], title: "Bearer PRIVATE" }),
    { ...page("Task", { title: "Discounts" }), path: "work/tasks/Task.md" }]
  const original = structuredClone(notes)
  const preview = (...args: string[]) => reviewKnowledge(notes, ["candidate", ...args], today)
  const update = preview("ＲＥＦＵＮＤ  rules", "--repo", "api", "--domain", "Billing", "--source", "api:b.ts")
  expect(update).toContain("update:")
  expect(update).toContain("match: Main (wiki/billing/Main.md) · title, source, repo, domain")
  expect(update).toContain("context only: Context")
  expect(preview("User Profile", "--domain", "studio-web")).toContain("· title, domain")
  expect(preview("New", "--source", "b.ts", "--repo", "api")).toContain("match: Main")
  expect(preview("退款约束")).toContain("Ambiguous")
  expect(preview("退款约束")).toContain("· alias")
  expect(preview("退款约束")).not.toContain("PRIVATE")
  const create = preview("Discounts", "--repo", "api", "--domain", "billing")
  expect(create).toContain("create:")
  expect(create).toContain("historical")
  expect(create).not.toContain("Task")
  expect(preview("Refund Rules", "--no-change")).toContain("skip: --no-change")
  const output = preview("Bearer PRIVATE", "--source", hidden)
  expect(output).toContain("· source")
  for (const sensitive of ["user", "password", "token", "private", "PRIVATE"]) expect(output).not.toContain(sensitive)
  expect(notes).toEqual(original)
})

test("review and candidate reject partial, duplicate, unknown or cross-command flags before inspection", () => {
  for (const args of [[], ["other"], ["review", "--repo", "api"], ["review", "--checkout", "/"],
    ["review", "--repo", "api", "--checkout", "./relative"], ["review", "--repo", "api", "--checkout", "//server/share"],
    ["review", "--repo", "../app", "--checkout", "/"],
    ["review", "--repo", "api", "--checkout", "/", "--repo", "api"], ["review", "--no-change"],
    ["candidate"], ["candidate", "--repo", "api"], ["candidate", "a", "b"], ["candidate", "x", "--checkout", "/"],
    ["candidate", "x", "--no-change", "--no-change"], ["candidate", "x", "--source", "\n"], ["candidate", "x", "--apply"]]) {
    expect(() => reviewKnowledge([], args, today)).toThrow("Usage: wiki")
  }
})
