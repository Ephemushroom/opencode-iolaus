import { expect, test } from "bun:test"
import { compose, edge, identity, knowledge } from "../src/workspace/knowledge"
import type { Note } from "../src/workspace/notes"

test("knowledge paths compose associatively with typed instance identities", () => {
  const task = { kind: "task", key: "t" } as const
  const a = { kind: "knowledge", key: "a" } as const
  const b = { kind: "knowledge", key: "b" } as const
  const source = { kind: "source", key: "a" } as const
  const x = edge({ from: task, to: a })
  const y = edge({ from: a, to: b })
  const z = edge({ from: b, to: source })
  expect(compose(identity(task), x)).toEqual(x)
  expect(compose(x, identity(a))).toEqual(x)
  expect(compose(compose(x, y), z)).toEqual(compose(x, compose(y, z)))
  expect(() => compose(x, z)).toThrow("endpoint")
  expect(() => compose(z, y)).toThrow("endpoint")
  // @ts-expect-error Tasks cannot jump directly to sources.
  expect(() => edge({ from: task, to: source })).toThrow("Unsupported")
})

function page(id: string, fields: Record<string, unknown> = {}): Note {
  return { path: `wiki/${id}.md`, body: "", data: {
    type: "knowledge", id, kind: "concept", domain: "billing", status: "verified", repos: [],
    related: [], sources: ["opaque://example"], revisions: [], last_verified: "2026-12-14", ...fields,
  } }
}

test("explore and reverse impact walk a cycle once without inheriting verification", () => {
  const notes: Note[] = [
    { path: "work/tasks/T-001.md", body: "", data: {
      type: "task", id: "T-001", status: "done", repos: [], knowledge: ["[[wiki/A]]"],
    } },
    page("A", { depends_on: ["[[wiki/B#Evidence|details]]"], status: "unverified" }),
    page("B", { related: ["[[wiki/A]]"], repos: ["api"], revisions: ["api@abcdef1"] }),
    page("Other", { related: ["[[wiki/B]]"] }), page("Index", { sources: [] }), page("Log", { sources: [] }),
  ]
  expect(knowledge(notes, ["lint"])).toBe("wiki/A.md: status: unverified")
  const explored = knowledge(notes, ["explore", "T-001"])
  expect(explored).toContain("source: opaque://example")
  expect(explored).toContain("A [unverified]")
  const impact = knowledge(notes, ["impact", "api"])
  expect(impact.match(/^\S.+$/gm)).toEqual(["B [verified] (wiki/B.md) · direct repository", "A [unverified] (wiki/A.md) · indirect dependency", "T-001 [done] (work/tasks/T-001.md) · linked task"])
  expect(knowledge(notes, ["explore", "Other"])).toContain("wiki/B.md (related)")
  expect(knowledge(notes, ["search", "BILLING"]).split("\n")).toHaveLength(3)
})

test("lint reports malformed evidence, partial repo coverage and unresolved references", () => {
  const notes = [page("A", {
    related: ["[[wiki/B]]", "[[wiki/Missing]]", 1], sources: [null, " "], last_verified: "2026-02-30",
    repos: ["api", "web"], revisions: ["api@deadbee", "web@branch"],
  }), page("B"), page("b", { id: "B" })]
  const issues = knowledge(notes, ["lint"])
  for (const message of ["ambiguous link", "broken link", "invalid related", "invalid sources", "missing source",
    "invalid last_verified", "invalid revision", "missing revision: web", "ambiguous id"]) expect(issues).toContain(message)
  expect(issues).not.toContain("missing revision: api")
  expect(() => knowledge(notes, ["explore", "B"])).toThrow("Ambiguous")
  expect(knowledge([page("A")], ["lint"])).toBe("OK")
})
