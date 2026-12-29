import { afterEach, beforeEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { inspectRepository } from "../src/homerepo/git"
import { WorkspaceProjects } from "../src/projects/runtime"
import { ProjectViewSchema } from "../src/projects/schema"
import { ProjectStore } from "../src/state/project-store"
import { HomeRepoStore } from "../src/state/home-repo-store"

let root: string, projects: WorkspaceProjects
const allow = () => true
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: {
  PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null"
} })
function create(name: string) {
  const home = join(root, name)
  mkdirSync(home)
  git(home, "init", "-q", "-b", "main")
  projects.execute({ home, read: allow, edit: allow, writable: true }, { sessionID: name, action: "new", id: "studio" })
  return home
}
function status(home: string, projectID: string, directory = home) {
  return ProjectViewSchema.parse(projects.execute({ home, read: allow, edit: () => false, writable: false,
    location: { directory, projectID } }, { sessionID: "first", action: "status", id: "studio" }))
}
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "project-identity-")))
  const db = join(root, "test.db")
  projects = new WorkspaceProjects(new ProjectStore(db), new HomeRepoStore(db), true)
})
afterEach(() => {
  projects.store.close(); projects.repos.close()
  rmSync(root, { recursive: true, force: true })
})

test("host normalization and duplicate clone hints do not transfer membership or leak identity", () => {
  const first = create("first"), second = create("second")
  const before = status(first, "legacy").items[0]
  const secret = "https://secret@example.org/private.git"
  const changed = status(first, secret).items[0]
  expect(changed.identityWarnings?.join()).toContain("ID changed")
  expect(changed.revision).toBe(before.revision)
  expect(changed.blockers).toEqual(before.blockers)
  const duplicate = status(second, secret)
  expect(duplicate.items[0].identityWarnings?.join()).toContain("duplicate remote")
  expect(duplicate.joined).toBeUndefined()
  expect(duplicate.writable).toBe(false)
  expect(JSON.stringify(duplicate)).not.toContain("secret")
  expect(JSON.stringify(projects.store.db.query("SELECT * FROM workspace_project_observations").all())).not.toContain("secret")
  const moved = join(root, "moved")
  renameSync(first, moved)
  const view = status(moved, secret)
  expect(view.items[0].identityWarnings?.join()).toContain("Home location changed")
  expect(view.joined).toBeUndefined()
})

test("a joined owner's background work fences verification and closure only in that Home", () => {
  const home = create("first"), other = create("other")
  const pending = new Set(["first"])
  projects = new WorkspaceProjects(projects.store, projects.repos, true, sid => pending.has(sid) ? ["shell"] : [])
  const close = () => projects.execute({home, read:allow, edit:allow, writable:true}, {sessionID:"first", action:"close", id:"studio"})
  expect(status(home,"host").items[0].blockers).toContain("Project execution still open")
  expect(status(other,"host").items[0].blockers).not.toContain("Project execution still open")
  expect(() => close()).toThrow("Settle active")
  pending.clear()
  expect(close().items[0].closed).toBe(true)
})

test("linked checkout retains exact binding across session moves and host ID changes", () => {
  const home = create("first"), repo = create("repo"), directory = join(root, "linked")
  git(repo, "-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "initial", "--allow-empty")
  git(repo, "worktree", "add", "-q", "-b", "feat/studio", directory)
  projects.repos.syncReferences(home, [{ name: "api", path: repo, source: { type: "local" } }], [], inspectRepository)
  projects.targets.adopt(home, "studio", "api", "feat/studio", "first", allow)
  const bindings = projects.repos.listBindings(home)
  expect(status(home, "home").items[0].identityWarnings).toBeUndefined()
  expect(status(home, "repo", directory).items[0].identityWarnings).toBeUndefined()
  expect(status(home, "new", directory).items[0].identityWarnings?.join()).toContain("ID changed")
  const back = status(home, "home").items[0].identityWarnings?.join()
  expect(back).toContain("ID changed")
  expect(back).not.toContain("duplicate")
  projects.store.observeIdentity({ home: repo, id: "other", slot: "api", directory, file: "old", common: "", admin: "", host: "" })
  expect(status(home, "home").items[0].identityWarnings?.join()).toContain("another project mapping")
  expect(projects.repos.listBindings(home)).toEqual(bindings)
  expect(projects.targets.infer(directory, allow)).toEqual({ home, id: "studio" })
  expect(projects.targets.infer(repo, allow)).toBeUndefined()
  expect(projects.targets.infer(directory, () => false)).toBeUndefined()
})
