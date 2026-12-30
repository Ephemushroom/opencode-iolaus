import { expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ProjectError, projectFailure } from "../src/projects/errors"
import { WorkspaceProjects } from "../src/projects/runtime"
import { ProjectViewSchema } from "../src/projects/schema"
import { ProjectScopeError } from "../src/projects/targets"
import { HomeRepoStore } from "../src/state/home-repo-store"
import { ProjectStore } from "../src/state/project-store"

test("recovery depends on the code, not message wording", () => {
  for (const code of ["ACCESS_DENIED", "INVALID_CALLER", "INVALID_REQUEST", "HOME_REQUIRED", "PROJECT_NOT_FOUND",
    "PROJECT_EXISTS", "PROJECT_CLOSED", "NOT_JOINED", "TARGET_BUSY", "TARGET_STALE", "BINDING_CONFLICT",
    "ACTIVE_EXECUTION", "DELIVERY_BLOCKED", "STALE_REVISION", "TEMPORARILY_UNAVAILABLE", "OPERATION_FAILED"] as const) {
    const view = ProjectViewSchema.parse(projectFailure(code, "refresh"))
    expect(view).toMatchObject({ code, items: [], error: "refresh", writable: false,
      retryable: code === "STALE_REVISION" || code === "TEMPORARILY_UNAVAILABLE" })
    expect(view.nextAction).toBeTruthy()
  }
  expect(new ProjectScopeError("missing")).toBeInstanceOf(ProjectError)
})

test("verification blockers take precedence over a stale revision", () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "project-errors-")))
  const db = `${home}/state.db`
  const projects = new WorkspaceProjects(new ProjectStore(db), new HomeRepoStore(db), true)
  try {
    const access = { home, writable: true, read: () => true, edit: () => true }
    const request = { sessionID: "s", id: "demo" }
    projects.execute(access, { ...request, action: "new" })
    for (const [action, code] of [["verify", "DELIVERY_BLOCKED"], ["close", "STALE_REVISION"]] as const) {
      try {
        projects.execute(access, { ...request, action, revision: "old", ...(action === "verify" ? { evidence: "checked" } : {}) })
        throw new Error("Expected a refusal")
      } catch (error) {
        expect(error).toBeInstanceOf(ProjectError)
        expect(error).toMatchObject({ code })
      }
    }
  } finally {
    projects.store.close()
    projects.repos.close()
    rmSync(home, { recursive: true, force: true })
  }
})
