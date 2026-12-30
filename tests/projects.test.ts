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
let historyReads: number
function session(id: string, extra = {}) {
  sessions.set(id, { id, location: { directory }, agent: "sisyphus", time: { busy: 1 }, ...extra })
}
beforeEach(() => {
  directory = realpathSync(mkdtempSync(join(tmpdir(), "projects-host-")))
  const db = join(directory, "test.db")
  projects = new WorkspaceProjects(new ProjectStore(db), new HomeRepoStore(db), true)
  sessions.clear()
  session("a"); session("b"); session("child", { parentID: "a" })
  user = { id: "one", type: "user", text: "work" }
  history = [user]
  historyReads = 0
  const ctx = { location: { directory }, session: {
    get: ({sessionID}: {sessionID:string}) => Effect.succeed(sessions.get(sessionID)),
    context: () => { historyReads++; return Effect.succeed(history) },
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
test("tool permissions depend on the caller and live project, never transcript contents or checkpoint memory", async () => {
  await run("a", "new studio Studio")
  for (const messages of [[], [{ type: "idle" }], [{ type: "location-switched" }], [{ ...user, metadata: { sessionOrigin: "forward" } }],
    [{ type: "synthetic", metadata: { iolaus_flow_notice: "event" } }], [{ type: "synthetic" }],
    [{ type: "compaction", status: "completed" }, { type: "synthetic", metadata: { source: "subagent" } }]]) {
    history = messages
    for (const action of ["status", "delivery", "review", "integrate"]) {
      expect(await invoke(false, action)).toMatchObject({ writable: true, items: [{ id: "studio" }] })
    }
    expect(await invoke(true, "close")).toMatchObject({ items: [{ closed: true }] })
    expect(await invoke(true, "reopen")).toMatchObject({ items: [{ closed: false }] })
  }
  expect(historyReads).toBe(0)
})

test("no message origin can grant callers access they do not have", async () => {
  await run("a", "new studio Studio")
  session("fork", { fork: {} }); session("worker", { metadata: { iolaus_dag_run: "run" } })
  session("archived", { time: { archived: 1 } })
  for (const caller of [{ automation: true }, { agent: "other" }, ...["child", "fork", "worker", "archived"].map(sessionID => ({ sessionID }))]) {
    expect(await invoke(false, "status", caller)).toMatchObject({ items: [], writable: false, code: "INVALID_CALLER" })
    expect(await invoke(true, "close", caller)).toMatchObject({ items: [], writable: false, retryable: false })
  }
  session("a", { permissions: [{ action: "edit", resource: "*", effect: "deny" }] })
  expect(await invoke(true, "close")).toMatchObject({ code: "ACCESS_DENIED", retryable: false })
  expect(await invoke(false, "status")).toMatchObject({ writable: false, items: [{ closed: false }] })
})

test("only repeated unchanged write failures escalate; live recovery, reads and other operations stay available", async () => {
  await run("a", "new studio Studio")
  await run("a", "close studio")
  for (let i = 0; i < 2; i++) {
    expect(await invoke(true, "join")).toMatchObject({ code: "PROJECT_CLOSED", retryable: false, nextAction: expect.any(String) })
    expect(await invoke(false, "status")).toMatchObject({ items: [{ closed: true }] })
  }
  expect(await invoke(true, "focus")).toHaveProperty("code", "PROJECT_CLOSED")
  await expect(invoke(true, "join")).rejects.toThrow(/PROJECT_CLOSED/)
  expect(await invoke(true, "join", { sessionID: "b" })).toHaveProperty("code", "PROJECT_CLOSED")
  session("a", { time: { busy: 123 } })
  expect(await invoke(true, "join")).toHaveProperty("code", "PROJECT_CLOSED")
  await run("b", "reopen studio")
  expect(await invoke(true, "join")).toMatchObject({ joined: "studio" })
  await run("b", "close studio")
  expect(await invoke(true, "join")).toHaveProperty("code", "PROJECT_CLOSED")
  expect(historyReads).toBe(0)
})

test("stale verification guidance is scoped to the exact revision and never prevents a corrected write", async () => {
  const created = await run("a", "new studio Studio")
  const close = async (revision: string) => (await Effect.runPromise(host.tool(true).execute(
    { action: "close", id: "studio", revision }, { sessionID: "a", agent: "sisyphus" } as never))).output
  for (let i = 0; i < 2; i++) expect(await close("old")).toMatchObject({ code: "STALE_REVISION", retryable: true })
  await expect(close("old")).rejects.toThrow(/STALE_REVISION/)
  expect(await close("older")).toHaveProperty("code", "STALE_REVISION")
  expect(await close(created.items[0].revision)).toMatchObject({ items: [{ closed: true }] })
})

test("chat commands require the original direct message even when an older command is in context", async () => {
  await run("a", "new studio Studio")
  user.text = "/project close studio"
  for (const type of ["idle", "agent-switched", "location-switched", "synthetic", "compaction"]) {
    history = [user, { type, id: "other", status: "completed", text: user.text }]
    expect((await context("a")).messages).toBe("[]")
  }
  history = [{ ...user, metadata: { sessionOrigin: "forward" } }]
  expect((await context("a")).messages).toBe("[]")
  expect(projects.store.closed(directory, "studio")).toBe(false)
})

test("a rejected direct command cannot execute on refresh after permissions change", async () => {
  await run("a", "new studio Studio")
  user.text = "/project close studio"
  session("a", { permissions: [{ action: "edit", resource: "*", effect: "deny" }] })
  expect((await context("a")).messages).toContain("ACCESS_DENIED")
  session("a")
  await context("a")
  expect(projects.store.closed(directory, "studio")).toBe(false)
  user.id = "two"
  await context("a")
  expect(projects.store.closed(directory, "studio")).toBe(true)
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
