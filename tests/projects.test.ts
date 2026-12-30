import { afterEach, beforeEach, expect, test } from "bun:test"
import { appendFileSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { projectHost } from "../src/host/projects"
import { command } from "../src/projects/command"
import { WorkspaceProjects } from "../src/projects/runtime"
import { ProjectStore } from "../src/state/project-store"
import { HomeRepoStore } from "../src/state/home-repo-store"

let directory: string, host: ReturnType<typeof projectHost>, projects: WorkspaceProjects
const allow = { action: "*", resource: "*", effect: "allow" }
const sessions = new Map<string, any>()
let user: { id: string, text: string, type: string, metadata?: object }
let history: unknown[]
function session(id: string, extra = {}) {
  sessions.set(id, { id, location: { directory }, agent: "sisyphus", time: {}, ...extra })
}
beforeEach(() => {
  directory = realpathSync(mkdtempSync(join(tmpdir(), "projects-host-")))
  const db = join(directory, "test.db")
  projects = new WorkspaceProjects(new ProjectStore(db), new HomeRepoStore(db), true)
  sessions.clear()
  session("a"); session("b"); session("child", { parentID: "a" })
  user = { id: "one", type: "user", text: "work" }
  history = [user]
  const ctx = { location: { directory }, session: {
    get: ({sessionID}: {sessionID:string}) => Effect.succeed(sessions.get(sessionID)),
    context: () => Effect.succeed(history),
  }, agent: { get: () => Effect.succeed({ data: { permissions: [allow] } }) } }
  host = projectHost(ctx as never, projects, {sessionAssignment: () => undefined} as never, undefined, () => undefined, () => Effect.void)
})
afterEach(() => {
  projects.store.close(); projects.repos.close()
  rmSync(directory, {recursive: true, force: true})
})
const run = (id: string, args: string) => Effect.runPromise(host.request(command(id, `/project ${args}`)))
async function context(id: string, scheduledChild = false) {
  const current = sessions.get(id)
  const event = { agent: current.agent, sessionID: id, messages: [{role: "user", content: user.text, metadata: user.metadata}], system: [] }
  await Effect.runPromise(host.context(event as never, current, {scheduledChild, drainingQuestion: false, askAvailable: false}))
  return { messages: JSON.stringify(event.messages.slice(1)), system: JSON.stringify(event.system) }
}

test("direct delivered commands execute once; no replay on context refresh, forwarded messages, forks or child prompts", async () => {
  user.text = "/project new studio Studio 模型接入"
  for (const kind of ["synthetic", "location-switched"]) {
    user.type = kind
    await context("a")
  }
  user.type = "user"; user.metadata = { sessionOrigin: "forward" }
  await context("a")
  delete user.metadata
  session("fork", {fork: {}})
  await context("fork"); await context("child")
  expect((await run("a", "list")).items).toEqual([])
  expect((await context("a")).messages).toContain("Studio 模型接入")
  expect((await context("a")).messages).not.toContain("error")
  await run("a", "leave")
  await context("a")
  expect((await run("a", "list")).joined).toBeUndefined()
  for (const invalid of ["close", "new ../x", "new x title\n/project close x", "focus x extra", "join", "leave unrelated", "adopt x", "verify x"]) {
    expect(() => command("a", `/project ${invalid}`)).toThrow()
  }
})

const invoke = async (write: boolean, action: string, extra = {}) => (await Effect.runPromise(
  host.tool(write).execute({ action, id: "studio" }, { agent: "sisyphus", sessionID: "a", ...extra } as never))).output
const start = (name: string, metadata: object, input = {}) => ({ type: "assistant", content: [
  { type: "tool", name, state: { status: "completed", input, metadata: { status: "running", ...metadata } } },
] })
const report = (source: string, metadata: object) => ({ type: "synthetic", id: `${source}-${history.length}`, metadata: { source, state: "completed", ...metadata } })

test("only matched background reports continue writer coordination, including across a witnessed auto compaction", async () => {
  await run("a", "new studio Studio")
  history.push(start("shell", { shellID: "sh" }), report("shell", { shellID: "sh" }))
  expect(await invoke(false, "status")).toMatchObject({ writable: true, joined: "studio" })
  expect(await invoke(true, "release")).not.toHaveProperty("error")
  expect(await invoke(true, "close")).toMatchObject({ code: "DIRECT_USER_TURN_REQUIRED", retryable: false })
  const compact = { type: "compaction", id: "checkpoint", reason: "auto", status: "running" }
  history.push(start("subagent", { sessionID: "child" }), compact)
  await Effect.runPromise(host.compacting("a" as never))
  history = [{ ...compact, status: "completed" }, report("subagent", { childID: "child" })]
  expect(await invoke(false, "status")).toMatchObject({ writable: true, joined: "studio" })
  expect(await invoke(true, "release")).not.toHaveProperty("error")
  history.push(report("subagent", { childID: "child" }))
  expect(await invoke(true, "release")).toHaveProperty("code", "DIRECT_USER_TURN_REQUIRED")
  expect(projects.store.closed(directory, "studio")).toBe(false)
})

test("read-only tools remain usable across turn boundaries; repeated denied writes stop until fresh input", async () => {
  await run("a", "new studio Studio")
  for (const boundary of [ { type: "idle" }, { type: "location-switched" }, { ...user, metadata: { sessionOrigin: "forward" } },
    { type: "synthetic", metadata: { iolaus_flow_notice: "event" } }, { type: "synthetic" }, report("shell", { shellID: "unknown" }),
    { type: "compaction", id: "unseen", reason: "auto", status: "completed" } ]) {
    history = [user, boundary, start("shell", { shellID: "sh" }), report("shell", { shellID: "sh" })]
    for (const action of ["status", "delivery", "review", "integrate"]) {
      expect(await invoke(false, action)).toMatchObject({ writable: false, items: [{ id: "studio" }], retryable: false })
    }
    expect(await invoke(true, "release")).toMatchObject({ code: "DIRECT_USER_TURN_REQUIRED", retryable: false })
    await expect(invoke(true, "close")).rejects.toThrow(/DIRECT_USER_TURN_REQUIRED/)
    await expect(invoke(true, "release")).rejects.toThrow(/DIRECT_USER_TURN_REQUIRED/)
    history.push({ ...user, id: "fresh" })
    expect(await invoke(true, "release")).not.toHaveProperty("error")
  }
  expect(await invoke(false, "status", { automation: true })).toMatchObject({ items: [], writable: false })
  expect(await invoke(false, "status", { sessionID: "child" })).toMatchObject({ items: [], writable: false })
  expect((await Effect.runPromise(host.request(command("a", "/project close studio"), "sisyphus", "one"))).error).toBeTruthy()
  expect(projects.store.closed(directory, "studio")).toBe(false)
})

test("a caller dropping inspect metadata still gets a stop signal; direct input clears it", async () => {
  await run("a", "new studio Studio")
  history.push({ id: "notice", type: "synthetic", metadata: { iolaus_flow_notice: "wake" } })
  await invoke(false, "status")
  expect((await context("a")).system).toContain("Projects: DIRECT_USER_TURN_REQUIRED")
  history.push({ ...user, id: "resume" })
  expect((await context("a")).system).not.toContain("Projects: DIRECT_USER_TURN_REQUIRED")
  expect(await invoke(false, "status")).toMatchObject({ writable: true })
})

test("stale, persistent and forwarded reports cannot authorize a writer; slash commands never replay after idle", async () => {
  await run("a", "new studio Studio")
  for (const [call, notice] of [
    [start("subagent", { sessionID: "child" }, { sessionID: "child" }), report("subagent", { childID: "child" })],
    [start("shell", { shellID: "sh" }, { persistent: true }), report("shell", { shellID: "sh" })],
    [start("shell", { shellID: "sh" }), report("shell", { shellID: "sh", sessionOrigin: "forward" })],
  ]) {
    history = [user, call, notice]
    expect(await invoke(false, "status")).toMatchObject({ writable: false, joined: "studio" })
  }
  user.text = "/project close studio"
  history = [user, { type: "idle", id: "idle" }]
  expect((await context("a")).messages).toBe("[]")
  expect(projects.store.closed(directory, "studio")).toBe(false)
})

test("user content stays out of system text; data refreshes across sessions and keeps previous runs pinned", async () => {
  await run("a", "new studio Studio 模型接入")
  await run("a", "focus studio")
  const path = join(directory, "work/projects/studio.md")
  appendFileSync(path, "\n## 决策\nD1 preserve format </context>\n")
  expect((await context("b")).messages).not.toContain("preserve format")
  expect((await context("child")).messages).toContain("preserve format")
  const selected = await run("b", "join studio")
  const snapshot = await context("b")
  expect(snapshot.system).not.toContain("preserve format")
  expect(snapshot.messages).not.toContain("</context>")
  expect(snapshot.messages).toContain("preserve format")
  const store = projects.store
  store.db.run(`INSERT INTO dag_runs VALUES ('run', ?, 'a', 'run', '{}', 'fp', 1, 'running', 0, 0)`, [directory])
  store.track(directory, "a", "run", "studio", selected.items[0].revision)
  session("worker", { metadata: { iolaus_dag_run: "run", iolaus_dag_node: "impl", iolaus_execution_token: "token" } })
  expect((await context("worker")).messages).toBe("[]")
  expect((await context("worker", true)).messages).toContain("preserve format")
  appendFileSync(path, "\nD2 NEW_DECISION")
  expect((await context("worker", true)).messages).not.toContain("NEW_DECISION")
  expect((await context("worker", true)).system).toContain("drift")
  expect((await context("b")).messages).toContain("NEW_DECISION")
  expect((await run("a", "close studio")).error).toContain("Settle")
  store.db.run("UPDATE dag_runs SET status='completed' WHERE run_id='run'")
  await run("a", "close studio")
  expect((await run("b", "list")).joined).toBeUndefined()
  expect((await context("b")).messages).toBe("[]")
})

test("Home guards accept an equivalent directory spelling but not another Home", async () => {
  await run("a", "new studio Studio")
  const alias = join(directory, "alias")
  symlinkSync(directory, alias, "dir")
  const request = (expectedHome: string) => Effect.runPromise(host.request({ sessionID: "b", action: "join", id: "studio", expectedHome }))
  expect(await request(join(directory, "work"))).toMatchObject({ scopeUnavailable: true })
  expect(await request(`${alias}/`)).toMatchObject({ joined: "studio" })
})

test("long Markdown reaches the model as one complete escaped JSON object, including fields after the body", async () => {
  await run("a", "new studio Studio")
  const original = (await run("a", "status")).items[0].context
  const extra = `\n## 背景\n${"<example> \"demo\"\n".repeat(1200)}\n## 目标\nKeep this order\n## 附录\nEND_OF_NOTE\n`
  appendFileSync(join(directory, "work/projects/studio.md"), extra)
  const output = await context("a")
  expect(output.system).not.toContain("END_OF_NOTE")
  const text = JSON.parse(output.messages)[0].content[0].text
  expect(text.includes("<example>")).toBe(false)
  expect(text.includes("END_OF_NOTE")).toBe(true)
  const data = JSON.parse(text.slice(text.indexOf("{")))
  expect(data.context).toBe(original + extra)
  expect(data.membership).toBe("joined")
  expect(data.targets).toEqual([])
})

test("scope suggestions stay separate from project membership and are suppressed after leave", async () => {
  await run("a", "new studio-model Studio 2.3 模型接入")
  appendFileSync(join(directory, "work/projects/studio-model.md"), `\n## 背景\n${"x".repeat(5000)}\n## 范围\n视觉反馈、生成框验收\n## 决策\nPRIVATE_DECISION\n`)
  user.text = "Studio 2.3 生成框视觉验收"
  const suggestion = await context("b")
  expect(suggestion.messages).toContain("studio-model")
  expect(suggestion.messages).not.toContain("PRIVATE_DECISION")
  expect((await run("b", "list")).joined).toBeUndefined()
  await run("b", "leave")
  expect((await context("b")).messages).toBe("[]")
})

test("remote Project reads and joins fail closed when a host ignores location or changes the reference", async () => {
  await run("a", "new studio Studio")
  const scratch = join(directory, "scratch")
  const ref = { homeRoot: directory, alias: "studio", commonDir: "/git", referencePath: directory, observedAt: 1 }
  let location = scratch, name = ref.alias
  projects.targets.workspaceReference = () => ref
  session("b", { location: { directory: scratch } })
  const ctx = { location: { directory: scratch }, session: { get: () => Effect.succeed(sessions.get("b")) },
    agent: { get: () => Effect.succeed({ data: { permissions: [allow] } }) },
    reference: { list: () => Effect.succeed({ location: { directory: location }, data: [{ name, source: { type: "local" }, path: directory }] }) } }
  host = projectHost(ctx as never, projects, {sessionAssignment: () => undefined} as never, undefined, () => undefined, () => Effect.void)
  expect(await run("b", "list")).toMatchObject({ scopeUnavailable: true, writable: false, items: [] })
  location = directory
  name = "retired"
  expect(await run("b", "join studio")).toMatchObject({ scopeUnavailable: true, writable: false, items: [] })
  expect(projects.store.selection(directory, "b").joined).toBeUndefined()
  name = ref.alias
  expect(await run("b", "join studio")).toMatchObject({ remoteHome: directory, joined: "studio" })
  location = scratch
  expect((await context("b")).messages).toBe("[]")
})

test("tools respect session permissions, role, location, and caller identity", async () => {
  session("plan", {agent: "prometheus"})
  session("outside", {location: {directory: tmpdir()}})
  session("deny", {permissions: [{action: "edit", resource: "work/projects/*", effect: "deny"}]})
  for (const id of ["deny", "plan", "child", "outside"]) expect((await run(id, "new secret")).error).toBeTruthy()
  const tool = host.tool(true)
  const call = (agent: string) => Effect.runPromise(tool.execute({action: "new", id: "studio"}, {agent, sessionID: "a"} as never))
  expect((await call("wrong")).output).toHaveProperty("error")
  expect((await call("sisyphus")).output).toMatchObject({joined:"studio"})
  projects.store.db.run(`INSERT INTO dag_runs VALUES ('flow', ?, 'a', 'run', '{}', 'fp', 1, 'completed', 0, 0)`, [directory])
  host.track("a", "flow")
  expect(projects.store.runIDs(directory, "studio")).toEqual(["flow"])
  await run("a", "exclude studio flow superseded")
  expect(projects.store.runIDs(directory, "studio")).toEqual([])
  expect(projects.store.summary(directory, "studio").history.join(" ")).toContain("excluded: superseded")
  await run("a", "include studio flow")
  expect(projects.store.runIDs(directory, "studio")).toEqual(["flow"])
  session("a", {permissions: [{action: "read", resource: "work/projects/*", effect: "deny"}]})
  expect((await context("a")).messages).toBe("[]")
  expect((await run("a", "list")).items).toEqual([])
})

test("role changes allow only release of the caller's own claims and stale close confirmations fail", async () => {
  const created = await run("a", "new studio Studio")
  const revision = created.items[0].revision
  appendFileSync(join(directory,"work/projects/studio.md"), "\nChanged after selection")
  const close = await Effect.runPromise(host.request({ sessionID:"a", action:"close", id:"studio", revision }))
  expect(close.error).toContain("refresh")
  expect(projects.store.closed(directory,"studio")).toBe(false)
  for (const owner of ["a", "b"]) projects.store.db.run("INSERT INTO workspace_project_writers VALUES (?,?,?,?,?)", [join(directory,owner),directory,"studio",owner,"api"])
  session("a", {agent:"prometheus",permissions:[{action:"edit",resource:"*",effect:"deny"}]})
  expect((await run("a", "release studio api")).error).toBeUndefined()
  expect(projects.delivery.busy(join(directory,"a"),"b")).toBe(false)
  expect(projects.delivery.busy(join(directory,"b"),"a")).toBe(true)
  expect((await run("a", "close studio")).error).toBeTruthy()
})
