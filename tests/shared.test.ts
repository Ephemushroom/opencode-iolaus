import { expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { canonicalProject, inside, relativeInside } from "../src/shared/paths"
import { asRecord } from "../src/shared/record"
import { DagRunnerError, errorMessage } from "../src/dag/errors"
import { subagentFailure, subagentOutcome } from "../src/dag/observe"
import { plannerWritable } from "../src/roles/guard"

test("relative containment distinguishes parent segments from dot-prefixed names", () => {
  for (const path of ["", "file.ts", "..notes", "..notes/file.ts"]) expect(relativeInside(path)).toBe(true)
  for (const path of ["..", "../file.ts", "/other/file.ts"]) expect(relativeInside(path)).toBe(false)
  expect(inside("/project", "/project")).toBe(true)
  expect(inside("/project", "/project/..notes")).toBe(true)
  expect(inside("/project", "/project-other/file.ts")).toBe(false)
  expect(inside("/project", "/project/../file.ts")).toBe(false)
  expect(plannerWritable("/project", "..notes/GLOSSARY.md")).toBe(false)
  expect(plannerWritable("/project", "notes/GLOSSARY.md")).toBe(true)
  expect(plannerWritable("/project", ".iolaus/plans/plan/spec.md")).toBe(true)
  expect(plannerWritable("/project", ".")).toBe(false)
})

test("canonical paths retain existing symlink and missing-target behavior", () => {
  const directory = mkdtempSync(join(tmpdir(), "iolaus-shared-paths-"))
  try {
    const alias = join(directory, "alias")
    symlinkSync(directory, alias)
    expect(canonicalProject(alias)).toBe(realpathSync(directory))
    expect(canonicalProject(join(alias, "missing"))).toBe(resolve(alias, "missing"))
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test("record narrowing rejects non-record inputs without changing record identity", () => {
  const record = { value: 1 }
  expect(asRecord(record)).toBe(record)
  for (const value of [null, undefined, [], [record], "text", 1, false, () => {}]) {
    expect(asRecord(value)).toBeUndefined()
    expect(subagentOutcome(value)).toEqual({})
    expect(subagentFailure(value)).toBeUndefined()
  }
  expect(subagentOutcome({ output: { sessionID: "ses_child", status: "running" } })).toEqual({ sessionID: "ses_child", status: "running" })
  expect(subagentFailure({ error: { message: " failed " } })).toBe("failed")
})

test("DAG error messages handle errors, host message records and scalar failures", () => {
  expect(errorMessage(new DagRunnerError({ message: "model failed", model: true }))).toBe("model failed")
  expect(errorMessage(new Error("invalid"))).toBe("invalid")
  expect(errorMessage({ message: "host failure" })).toBe("host failure")
  expect(errorMessage(null)).toBe("null")
  expect(errorMessage(undefined)).toBe("undefined")
  expect(errorMessage("failed")).toBe("failed")
})
