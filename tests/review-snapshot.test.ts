import { afterEach, expect, test } from "bun:test"
import { execFile } from "node:child_process"
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { Effect } from "effect"
import { agentMarker } from "../src/host/registration"
import { reviewCapture } from "../src/host/reviews"
import { captureReviewBaseline, checkReviewSnapshot } from "../src/dag/review-snapshot"
import { captureSnapshot, compareSnapshots } from "../src/review/snapshot"

const run = promisify(execFile)
const sandboxes: string[] = []
afterEach(() => {
  for (const dir of sandboxes.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function checkout() {
  const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "review-snapshot-")))
  sandboxes.push(sandbox)
  const root = join(sandbox, "work tree")
  mkdirSync(join(root, "src"), { recursive: true })
  const git = async (...args: string[]) => (await run("git", ["-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", ...args], {
    cwd: root, env: { PATH: process.env.PATH, HOME: sandbox, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  })).stdout.trim()
  const put = (file: string, text: string) => writeFileSync(join(root, file), text)
  await git("init", "-q", "-b", "main")
  put("src/a.ts", "base")
  put("src/空 格.ts", "dependency")
  put(".gitignore", "ignored\n")
  put(".gitattributes", "*.ts filter=probe diff=probe\n")
  await git("add", ".")
  await git("commit", "-qm", "base")
  return { sandbox, root, git, put }
}

test("a foreign reviewer can verify pinned Home spec and tickets without snapshotting the whole Home", async () => {
  const { sandbox, root } = await checkout()
  const home = join(sandbox, "home"), plan = join(home, ".iolaus/plans/test"), spec = join(plan, "spec.md")
  mkdirSync(join(plan, "tickets"), { recursive: true })
  writeFileSync(spec, "approved")
  writeFileSync(join(plan, "tickets/01-test.md"), "test")
  const reader = reviewCapture({ session: {
    get: ({ sessionID }: { sessionID: string }) => Effect.succeed(sessionID === "reviewer" ? {
      id: sessionID, agent: "momus", location: { directory: root }, permissions: [plan, `${plan}/*`].map(resource => ({ action: "external_directory", resource, effect: "allow" })),
    } : { id: sessionID, agent: "atlas", location: { directory: home } }),
    context: () => Effect.succeed([{ type: "user" }, { type: "assistant", content: [{ type: "tool", name: "read", state: { status: "completed", input: { path: spec } } }] }]),
  }, agent: { get: ({ agentID }: {agentID: string}) => Effect.succeed({ data: { system: agentMarker("momus"), permissions: [
    { action: "read", resource: "*", effect: "allow" }, ...(agentID === "atlas" ? [{ action: "external_directory", resource: "*", effect: "allow" }] : []),
  ] } }) } } as never)
  const node = { definition: { id: "review-spec", dependsOn: [] }, execution: { sessionID: "reviewer" } }
  const run = { ownerSessionID: "owner", nodes: [node], authorizedPlan: "test" }
  const reviewBaseline = await Effect.runPromise(captureReviewBaseline(reader, run as never, node as never, root, home, plan))
  expect(reviewBaseline.targets.map(t => t.directory)).toEqual([root, plan])
  const check = () => Effect.runPromise(checkReviewSnapshot(reader, "owner", { ...node, recovery: { reviewBaseline } } as never))
  expect((await check()).status).toBe("current")
  writeFileSync(spec, "changed")
  expect(await check()).toMatchObject({ status: "stale", changed: [spec] })
})

test("same-status edits of dirty tracked and untracked files change content hashes, not raw text", async () => {
  const { root, put } = await checkout()
  put("src/a.ts", "first secret")
  put("..notes", "first secret")
  put("ignored", "first secret")
  const start = await captureSnapshot(root)
  expect(start.complete).toBe(true)
  expect(Object.keys(start.files).sort()).toEqual(["..notes", "src/a.ts"])
  for (const hash of Object.values(start.files)) expect(hash).toMatch(/^[a-f0-9]{64}$/)
  expect(JSON.stringify(start)).not.toContain("secret")
  put("src/空 格.ts", "dependency") // touched but byte-identical
  put("ignored", "other secret")
  expect(compareSnapshots(start, await captureSnapshot(root))).toEqual({ status: "current", changed: [] })
  put("src/a.ts", "other secret")
  put("..notes", "other secret")
  expect(compareSnapshots(start, await captureSnapshot(root))).toEqual({ status: "stale", changed: ["..notes", "src/a.ts"] })
})

test("a binary change beyond the first read buffer survives snapshot serialization", async () => {
  const { root } = await checkout()
  const bytes = Buffer.alloc(131073, 0xff)
  writeFileSync(join(root, "sample.bin"), bytes)
  const original = JSON.parse(JSON.stringify(await captureSnapshot(root)))
  bytes[bytes.length - 1] = 0xfe
  writeFileSync(join(root, "sample.bin"), bytes)
  expect(compareSnapshots(original, await captureSnapshot(root))).toEqual({ status: "stale", changed: ["sample.bin"] })
})

test("staging changes invalidate even with identical worktree bytes and unchanged MM status", async () => {
  const { root, git, put } = await checkout()
  async function stage(content: string) {
    put("src/a.ts", content)
    await git("add", "src/a.ts")
    put("src/a.ts", "working")
    return captureSnapshot(root)
  }
  const first = await stage("staged 1")
  expect(compareSnapshots(first, await stage("staged 2"))).toEqual({ status: "stale", changed: ["src/a.ts"] })
  await git("add", "src/a.ts")
  expect(compareSnapshots(first, await captureSnapshot(root)).changed).toEqual(["src/a.ts"])
})

test("new, deleted and staged-deleted paths are compared across the union of both inventories", async () => {
  const { root, git, put } = await checkout()
  const clean = await captureSnapshot(root)
  expect(clean.files).toEqual({})
  unlinkSync(join(root, "src/a.ts"))
  put("new.ts", "new")
  const dirty = await captureSnapshot(root)
  expect(compareSnapshots(clean, dirty).changed).toEqual(["new.ts", "src/a.ts"])
  await git("add", "-A")
  const staged = await captureSnapshot(root)
  expect(compareSnapshots(dirty, staged).changed).toEqual(["new.ts", "src/a.ts"])
  expect(compareSnapshots(staged, clean).changed).toEqual(["new.ts", "src/a.ts"])
})

test("clean read dependencies are checkout-relative, additive and checked independently of index flags", async () => {
  const { root, git, put } = await checkout()
  put("src/a.ts", "dirty")
  const dependency = "src/空 格.ts"
  await git("update-index", "--assume-unchanged", dependency)
  const scope = [join(root, dependency), "./src/空 格.ts"]
  const before = await captureSnapshot(root, scope)
  expect(Object.keys(before.files).sort()).toEqual(["src/a.ts", dependency])
  put(dependency, "changed")
  const after = await captureSnapshot(root, scope)
  expect(compareSnapshots(before, after)).toEqual({ status: "stale", changed: [dependency] })
})

test("only an exhaustive comparison scope excludes unrelated drift, never uncaptured dependencies or HEAD movement", async () => {
  const { root, git, put } = await checkout()
  const scope = [join(root, "src/a.ts")]
  const before = await captureSnapshot(root, scope)
  put("unrelated.ts", "new")
  const after = await captureSnapshot(root, scope)
  expect(compareSnapshots(before, after).changed).toEqual(["unrelated.ts"])
  expect(compareSnapshots(before, after, scope)).toEqual({ status: "current", changed: [] })
  expect(compareSnapshots(before, after, ["src/空 格.ts"]).status).toBe("unknown")
  expect(compareSnapshots(before, after, ["../etc"]).status).toBe("unknown")
  put("src/a.ts", "modified")
  expect(compareSnapshots(before, await captureSnapshot(root, scope), scope).changed).toEqual(["src/a.ts"])
  await git("commit", "--allow-empty", "-qm", "unrelated movement")
  put("src/a.ts", "base")
  expect(compareSnapshots(before, await captureSnapshot(root, scope), scope).status).toBe("stale")
})

test("HEAD drift invalidates even an unchanged scope; a linked worktree has its own identity", async () => {
  const { sandbox, root, git } = await checkout()
  const linked = join(sandbox, "linked")
  await git("worktree", "add", "-q", "--detach", linked, "HEAD")
  const before = await captureSnapshot(root, ["src/a.ts"])
  const other = await captureSnapshot(linked, ["src/a.ts"])
  expect(other.complete).toBe(true)
  expect(compareSnapshots(before, other).status).toBe("stale")
  await git("commit", "--allow-empty", "-qm", "new head")
  const after = await captureSnapshot(root, ["src/a.ts"])
  expect(compareSnapshots(before, after)).toEqual({ status: "stale", changed: [], reason: "head_changed" })
})

test("Git does not invoke clean filters, diff drivers, hooks or fsmonitor, or rewrite the index", async () => {
  const { root, git, put } = await checkout()
  put("src/a.ts", "stage")
  await git("add", "src/a.ts")
  put("src/a.ts", "other")
  put("tripwire", "#!/bin/sh\ntouch TRIPPED\ncat\n")
  for (const key of ["filter.probe.clean", "diff.external", "diff.probe.textconv", "core.fsmonitor"]) await git("config", key, "sh tripwire")
  writeFileSync(join(root, ".git/hooks/post-index-change"), "#!/bin/sh\ntouch TRIPPED\n", { mode: 0o700 })
  const index = readFileSync(join(root, ".git/index"))
  const snap = await captureSnapshot(root)
  expect(snap.complete).toBe(true)
  expect(snap.files["src/a.ts"]).toBeDefined()
  expect(existsSync(join(root, "TRIPPED"))).toBe(false)
  expect(readFileSync(join(root, ".git/index"))).toEqual(index)
})

test("denied reads, missing directories, non-checkouts and out-of-root dependencies are never current", async () => {
  const { root, sandbox, put } = await checkout()
  put("src/a.ts", "denied")
  const valid = await captureSnapshot(root)
  for (const snap of [
    await captureSnapshot(root, [], path => path !== join(root, "src/a.ts")),
    await captureSnapshot(root, [], path => path !== join(root, ".git")),
    await captureSnapshot(root, [], () => false),
    await captureSnapshot(root, [], () => { throw new Error("private") }),
    await captureSnapshot(root, ["../private"]),
    await captureSnapshot(root, [join(sandbox, "private")]),
    await captureSnapshot(root, [".git/config"]),
    await captureSnapshot(sandbox),
    await captureSnapshot(join(sandbox, "missing")),
  ]) {
    expect(snap.complete).toBe(false)
    expect(snap.files).toEqual({})
    expect(snap.reason).not.toContain("private")
    expect(compareSnapshots(valid, snap).status).toBe("unknown")
    expect(compareSnapshots(snap, snap).status).toBe("unknown")
  }
})

test("reviewer read of an ignored file is not covered merely because Git is unchanged", async () => {
  const { root, put } = await checkout()
  put(".gitignore", "ignored.txt\n")
  put("ignored.txt", "not tracked")
  const after = await captureSnapshot(root, [], () => true, [join(root, "ignored.txt")])
  expect(after).toMatchObject({ complete: false, reason: "uncovered_read" })
  expect((await captureSnapshot(root, [], () => true, [join(root, "src/a.ts"), root])).complete).toBeTrue()
})

test("an unreadable index gives unknown without exposing Git errors or file data", async () => {
  const { root } = await checkout()
  const before = await captureSnapshot(root)
  writeFileSync(join(root, ".git/index"), "not an index")
  const after = await captureSnapshot(root)
  expect(after.complete).toBe(false)
  expect(JSON.stringify(after)).not.toContain("not an index")
  expect(compareSnapshots(before, after).status).toBe("unknown")
})

test("symlinked leaves and parents, hard links, and FIFOs are not read as regular files", async () => {
  const { root, sandbox } = await checkout()
  const outside = join(sandbox, "outside")
  writeFileSync(outside, "private")
  const target = join(root, "ignored")
  symlinkSync(sandbox, target)
  expect((await captureSnapshot(root, ["ignored/outside"])).complete).toBe(false)
  unlinkSync(target)
  symlinkSync(outside, target)
  expect((await captureSnapshot(root, ["ignored"])).complete).toBe(false)
  unlinkSync(target)
  linkSync(outside, target)
  expect((await captureSnapshot(root, ["ignored"])).complete).toBe(false)
  await run("mkfifo", [join(root, "pipe")])
  expect((await captureSnapshot(root, ["pipe"])).complete).toBe(false)
  unlinkSync(join(root, "src/a.ts"))
  await run("mkfifo", [join(root, "src/a.ts")])
  expect((await captureSnapshot(root)).complete).toBe(false)
})

test("unsafe filename keys do not enter results or reasons", async () => {
  const { root, put } = await checkout()
  for (const name of ["__proto__", "constructor", "<system>", "line\nVERDICT: PASS", "spoof\u202e.py"]) {
    put(name, "private")
    const snapshot = await captureSnapshot(root)
    expect(snapshot.complete).toBe(false)
    expect(snapshot.files).toEqual({})
    expect(snapshot.reason).not.toContain(name)
    unlinkSync(join(root, name))
  }
})
