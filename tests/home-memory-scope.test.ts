import { expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import type { Tool } from "@opencode/schema/tool"
import { registerHomeMemoryScope } from "../src/host/home-memory-scope"

type Resolve = (request: object) => Promise<unknown>
const registry = () => Reflect.get(globalThis, Symbol.for("opencode.home-memory-scope.v1")) as Set<Resolve>

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "scope-")))
  const directory = join(root, "Home")
  const location = { directory, workspaceID: "w" }
  const refs = ["A", "B", "C"].map(name => ({ name, path: join(root, name), source: { type: "local" } }))
  for (const path of [directory, ...refs.map(r => r.path)]) execFileSync("git", ["init", "-q", "-b", "main", path])
  const call = { sessionID: "s", agent: "build", messageID: "assistant" }
  const session = { id: "s", location, agent: "build", metadata: { memory_policy: "inherit", reference: "C" },
    time: { busy: 1 }, permissions: [{ action: "*", resource: "*", effect: "allow" }] }
  const messages = [{ type: "user", id: "u", text: refs[2].path }, { type: "assistant", id: call.messageID }]
  let tool: Tool.Info
  const answer = { targets: ["A", "B"] }
  const form = { beforeAnswer: async () => {} }
  const ctx = { location, session: { get: () => Effect.succeed(session), context: () => Effect.succeed(messages), form: {
    create: (form: object) => Effect.succeed(form), get: (input: { formID: string }) => Effect.promise(async () => {
      await form.beforeAnswer()
      return { id: input.formID, sessionID: "s", state: { status: "answered", answer } }
    }),
    cancel: () => Effect.void,
  } }, agent: { get: () => Effect.succeed({ data: { permissions: [] } }) }, reference: { list: () => Effect.succeed({ location, data: refs }) },
    tool: { transform: (fn: Function) => Effect.sync(() => fn({ add: (entry: Tool.Info) => { tool = entry } })) } }
  const preview = async (input: object) => (await Effect.runPromise(tool.execute(input as never, call as never))).output
  const state = { scheduled: false, now: 1000 }
  const run = async (check: () => Promise<void>) => {
    try { await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      yield* registerHomeMemoryScope(ctx as never, () => state.scheduled, () => state.now)
      yield* Effect.promise(check)
    }))) } finally { rmSync(root, { recursive: true, force: true }) }
  }
  return { run, preview, session, refs, messages, answer, call, location, state, form }
}

test("Home only by default; only the host form can add up to two local checkouts", async () => {
  const f = fixture()
  await f.run(async () => {
    const home = { directory: f.location.directory, branch: "main", detached: false }
    expect(await f.preview({})).toMatchObject({ ok: true, projects: [home] })
    expect(await f.preview({ select: true, aliases: ["C"] })).toMatchObject({ ok: false })
    expect(await f.preview({ select: true })).toMatchObject({ ok: true, projects: [home,
      { alias: "A", directory: f.refs[0].path, branch: "main" }, { alias: "B", directory: f.refs[1].path, branch: "main" }] })
    f.answer.targets.push("C")
    expect(await f.preview({ select: true })).toMatchObject({ ok: false, reason: "select_at_most_two" })
  })
})

test("a superseded form or a replaced checkout cannot grant a new selection", async () => {
  const f = fixture()
  await f.run(async () => {
    f.form.beforeAnswer = async () => { await f.preview({}) }
    expect(await f.preview({ select: true })).toMatchObject({ ok: false })
    f.form.beforeAnswer = async () => {
      execFileSync("git", ["-C", f.refs[0].path, "symbolic-ref", "HEAD", "refs/heads/switched"])
    }
    expect(await f.preview({ select: true })).toMatchObject({ ok: false, reason: "checkout_changed" })
  })
})

test("only the current primary turn can resolve a selection; invalidation and disposal are final", async () => {
  const f = fixture()
  let resolve!: Resolve
  const request = { ...f.call, ...f.location }
  await f.run(async () => {
    resolve = [...registry()].at(-1)!
    const select = () => f.preview({ select: true })
    const selected = await select()
    expect(await resolve({ ...request, workspaceID: "elsewhere" })).toBeUndefined()
    expect(await resolve(request)).toEqual(selected)
    await f.preview({})
    expect(await resolve(request)).toMatchObject({ projects: [{ directory: f.location.directory }] })
    for (const field of ["parentID", "fork"]) {
      Object.assign(f.session, { [field]: "other" })
      expect(await select()).toMatchObject({ ok: false })
      Reflect.deleteProperty(f.session, field)
    }
    f.state.scheduled = true
    expect(await select()).toMatchObject({ ok: false })
    f.state.scheduled = false
    await select()
    f.state.now += 121000
    expect(await resolve(request)).toMatchObject({ ok: false, reason: "expired" })
    await select()
    f.session.time.busy++
    expect(await resolve(request)).toMatchObject({ ok: false })
    await select()
    f.messages[0].id = "new-user"
    expect(await resolve(request)).toMatchObject({ ok: false })
    await select()
    f.session.location = { ...f.location, directory: f.refs[2].path }
    expect(await resolve(request)).toMatchObject({ ok: false })
    f.session.location = f.location
    expect(await resolve(request)).toMatchObject({ projects: [{ directory: f.location.directory }] })
  })
  expect(registry().has(resolve)).toBeFalse()
  expect(await resolve(request)).toBeUndefined()
})

test("a linked checkout requires a real backlink; forwarded and synthetic requests cannot select", async () => {
  const f = fixture()
  await f.run(async () => {
    const select = () => f.preview({ select: true })
    const repo = f.refs[0].path, linked = `${repo}-linked`, copy = `${repo}-copy`
    execFileSync("git", ["-C", repo, "-c", "user.name=QA", "-c", "user.email=qa@example.test", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "fixture"])
    execFileSync("git", ["-C", repo, "worktree", "add", "-q", "--detach", linked])
    f.refs[0].path = linked
    f.answer.targets = ["A"]
    expect(await select()).toMatchObject({ ok: true, projects: [{ directory: f.location.directory }, { directory: linked, detached: true }] })
    mkdirSync(copy)
    copyFileSync(join(linked, ".git"), join(copy, ".git"))
    f.refs[0].path = copy
    expect(await select()).toMatchObject({ ok: false, reason: "invalid_checkout" })
    f.refs[0].path = repo
    f.messages[0].type = "synthetic"
    expect(await select()).toMatchObject({ ok: false, reason: "primary_turn_required" })
    Object.assign(f.messages[0], { type: "user", metadata: { sessionOrigin: "other" } })
    expect(await select()).toMatchObject({ ok: false, reason: "primary_turn_required" })
  })
})

test("pin form choices and recheck references, permissions and checkout on every read", async () => {
  const f = fixture()
  await f.run(async () => {
    const resolve = [...registry()].at(-1)!
    const read = () => resolve({ ...f.call, ...f.location })
    const select = () => f.preview({ select: true })
    await select()
    f.refs[0].path = f.refs[2].path
    expect(await read()).toMatchObject({ ok: false, reason: "reference_changed" })
    f.refs[0].path = join(f.refs[2].path, "..", "A")
    expect(await read()).toMatchObject({ projects: [{ directory: f.location.directory }] })
    await select()
    f.session.permissions[0].effect = "deny"
    expect(await read()).toMatchObject({ ok: false, reason: "permission_denied" })
    expect(await select()).toMatchObject({ ok: false, reason: "permission_denied" })
    f.session.permissions[0].effect = "allow"
    await select()
    execFileSync("git", ["-C", f.refs[1].path, "symbolic-ref", "HEAD", "refs/heads/next"])
    expect(await read()).toMatchObject({ ok: false, reason: "checkout_changed" })
    await select()
    f.refs[1].name = "renamed"
    expect(await read()).toMatchObject({ ok: false, reason: "reference_changed" })
  })
})
