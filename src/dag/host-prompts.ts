import { Effect, Stream } from "effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import { flowChildIdentity } from "./ask"
import type { DagController } from "./controller"
import { DagValidationError } from "./errors"
import type { HostPrompt, HostPromptChanged } from "./rpc"
import type { DagChildIdentity, DagNodeRecord, DagRunRecord } from "./types"

type Host = Pick<Context, "event" | "session" | "permission">
type SessionInfo = Effect.Success<ReturnType<Host["session"]["get"]>>
type SessionPage = Effect.Success<ReturnType<Host["session"]["list"]>>
type Permission = Effect.Success<ReturnType<Host["permission"]["get"]>>
type PromptSession = { sessionID: string; directory: string }
type Binding = { root: DagChildIdentity; owner: string; session: PromptSession }
type Entry = { binding: Binding; prompt: HostPrompt }

export interface PermissionReplyTarget {
  readonly sessionID: string
  readonly runID: string
  readonly generation: number
  readonly nodeID: string
  readonly promptSessionID: string
  readonly requestID: string
  readonly decision: "once" | "reject"
}

const location = (session: SessionInfo): PromptSession => ({ sessionID: String(session.id), directory: String(session.location.directory) })
const promptKey = (kind: HostPrompt["kind"], sessionID: string, id: string) => JSON.stringify([kind, sessionID, id])
const permissionPrompt = (request: Permission, session: PromptSession): HostPrompt => ({ kind: "permission", id: String(request.id), ...session,
  action: request.action, resources: [...request.resources], ...(request.message === undefined ? {} : { message: request.message }) })

export function createHostPromptObserver(ctx: Host, controller: DagController, emit: (change: HostPromptChanged) => Effect.Effect<void, unknown>, trace?: (event: string, data: Record<string, unknown>) => void) {
  const entries = new Map<string, Entry>()
  const versions = new Map<string, number>()
  let clock = 0
  let hydrating = true
  const track = (key: string) => { if (hydrating) versions.set(key, ++clock) }
  const get = (sessionID: string) => ctx.session.get({ sessionID: sessionID as never }).pipe(Effect.orElseSucceed(() => undefined))
  const resolveBinding = (sessionID: string) => Effect.gen(function* () {
    if (sessionID === "global") return undefined
    const session = yield* get(sessionID)
    if (!session) return undefined
    const seen = new Set<string>()
    for (let current: SessionInfo | undefined = session; current && !seen.has(String(current.id)); current = current.parentID ? yield* get(String(current.parentID)) : undefined) {
      seen.add(String(current.id))
      const root = flowChildIdentity(current)
      if (!root) continue
      const child = yield* controller.activeChild(root)
      if (child) return child.directoryDrift || !child.owned || child.node.status === "waiting_input" ? undefined : { root, owner: child.run.ownerSessionID, session: location(session) } satisfies Binding
    }
    return undefined
  })
  const publish = (entry: Entry, change: HostPromptChanged["change"]) => emit({ sessionID: entry.binding.owner, runID: entry.binding.root.runID,
    nodeID: entry.binding.root.nodeID, promptSessionID: entry.prompt.sessionID, kind: entry.prompt.kind, id: entry.prompt.id, change }).pipe(Effect.ignore)
  const put = (binding: Binding, prompt: HostPrompt) => Effect.gen(function* () {
    const key = promptKey(prompt.kind, prompt.sessionID, prompt.id)
    const previous = entries.get(key)
    const entry = { binding, prompt }
    if (previous?.binding.root.token === binding.root.token && JSON.stringify(previous.prompt) === JSON.stringify(prompt)) return
    entries.set(key, entry)
    yield* publish(entry, "added")
  })
  const remove = (key: string) => Effect.gen(function* () {
    const previous = entries.get(key)
    if (!previous) return
    entries.delete(key)
    yield* publish(previous, "removed")
  })
  const prune = () => Effect.forEach([...entries], ([key, entry]) => Effect.gen(function* () {
    const binding = yield* resolveBinding(entry.prompt.sessionID)
    if ((!binding || binding.root.token !== entry.binding.root.token) && entries.get(key) === entry) yield* remove(key)
  }), { discard: true })

  const sessionsFor = (run: DagRunRecord, node: DagNodeRecord) => Effect.gen(function* () {
    if (run.definition.observed || !node.execution || !node.runtime || !["starting", "running"].includes(node.status) || (node.definition.kind ?? "agent") !== "agent") return []
    const rootSession = yield* get(node.execution.sessionID)
    const root = rootSession && flowChildIdentity(rootSession)
    if (!root || root.runID !== run.runID || root.nodeID !== node.definition.id || root.token !== node.runtime.identity.token) return []
    const sessions: PromptSession[] = []
    const queue = [rootSession]
    const seen = new Set<string>()
    for (const parent of queue) {
      const sessionID = String(parent.id)
      if (seen.has(sessionID)) continue
      seen.add(sessionID)
      const nested = flowChildIdentity(parent)
      if (sessionID !== root.sessionID && nested && (yield* controller.activeChild(nested))) continue
      sessions.push(location(parent))
      let cursor: SessionPage["cursor"]["next"]
      do {
        const page = yield* ctx.session.list({ parentID: parent.id, limit: 100, ...(cursor ? { cursor } : {}) }).pipe(Effect.orElseSucceed(() => undefined))
        if (!page) break
        queue.push(...page.data.filter((child) => child.parentID === parent.id))
        cursor = page.data.length ? page.cursor.next : undefined
      } while (cursor)
    }
    const child = yield* controller.activeChild(root)
    return child && !child.directoryDrift && child.node.status !== "waiting_input" ? sessions : []
  })

  const syncPermissions = (session: PromptSession) => Effect.gen(function* () {
    if (!ctx.permission?.list) return
    const stamp = clock
    const requests = yield* ctx.permission.list({ sessionID: session.sessionID as never }).pipe(Effect.orElseSucceed(() => undefined))
    if (!requests) return
    const binding = yield* resolveBinding(session.sessionID)
    if (!binding) return
    const found = new Set<string>()
    for (const request of requests) {
      if (request.sessionID !== session.sessionID) continue
      const prompt = permissionPrompt(request, binding.session)
      const key = promptKey(prompt.kind, prompt.sessionID, prompt.id)
      found.add(key)
      if ((versions.get(key) ?? 0) <= stamp) yield* put(binding, prompt)
    }
    for (const [key, entry] of entries) {
      if (entry.prompt.kind === "permission" && entry.prompt.sessionID === session.sessionID && !found.has(key) && (versions.get(key) ?? 0) <= stamp) yield* remove(key)
    }
  })

  const project = (run: DagRunRecord, node: DagNodeRecord) => Effect.gen(function* () {
    const promptSessions = yield* sessionsFor(run, node)
    const ids = new Set(promptSessions.map((session) => session.sessionID))
    const hostPrompts = [...entries.values()].filter(({ prompt, binding }) => binding.root.runID === run.runID && binding.root.nodeID === node.definition.id
      && binding.root.token === node.runtime?.identity.token && ids.has(prompt.sessionID)).map(({ prompt }) => prompt)
    return { promptSessions, hostPrompts }
  })

  const permissionReply = (target: PermissionReplyTarget) => Effect.gen(function* () {
    const reject = (code: string, reason: string) => Effect.fail(new DagValidationError(`${code}: ${reason}`))
    const matches = (binding: Binding | undefined) => binding && binding.owner === target.sessionID && binding.root.runID === target.runID && binding.root.nodeID === target.nodeID
    const binding = yield* resolveBinding(target.promptSessionID)
    if (!binding || !matches(binding)) return yield* reject("host_prompt_not_owned", "Prompt no longer belongs to the selected Flow node")
    const input = { sessionID: target.promptSessionID as never, requestID: target.requestID as never }
    const request = yield* ctx.permission.get(input).pipe(Effect.orElseSucceed(() => undefined))
    const latest = yield* resolveBinding(target.promptSessionID)
    if (!latest || !matches(latest) || latest.root.token !== binding.root.token) return yield* reject("host_prompt_not_owned", "Prompt no longer belongs to the selected Flow node")
    const child = yield* controller.activeChild(latest.root)
    if (!child || child.directoryDrift || child.run.generation !== target.generation) return yield* reject("stale_generation", "The Flow changed while handling the permission")
    if (!request || request.id !== target.requestID || request.sessionID !== target.promptSessionID) return yield* reject("host_prompt_resolved", "Permission no longer pending")
    yield* ctx.permission.reply({ ...input, decision: target.decision }).pipe(Effect.mapError(() => new DagValidationError("host_prompt_resolved: Permission no longer pending")))
    const key = promptKey("permission", target.promptSessionID, target.requestID)
    track(key)
    yield* remove(key)
  })

  const start = Effect.gen(function* () {
    yield* Effect.addFinalizer(() => Effect.sync(() => { entries.clear(); versions.clear() }))
    const stream = ctx.event.subscribe({ types: ["permission.asked", "permission.replied", "form.created", "form.replied", "form.cancelled", "session.deleted"] })
    yield* Effect.forkScoped(Stream.runForEach(stream, (event) => Effect.gen(function* () {
      if (event.type === "session.deleted") {
        yield* prune()
        return
      }
      const asked = event.type === "permission.asked", created = event.type === "form.created"
      const sessionID = String(created ? event.data.form.sessionID : event.data.sessionID)
      const id = String(event.type === "permission.replied" ? event.data.requestID : created ? event.data.form.id : event.data.id)
      const kind = event.type === "permission.replied" || asked ? "permission" : "form"
      const key = promptKey(kind, sessionID, id)
      if (kind === "permission") track(key)
      if (!asked && !created) return yield* remove(key)
      const binding = yield* resolveBinding(sessionID)
      if (!binding) return
      if (event.type === "permission.asked") yield* put(binding, permissionPrompt(event.data, binding.session))
      else if (event.type === "form.created") yield* put(binding, { kind: "form", id, title: event.data.form.title, ...binding.session })
    }).pipe(Effect.catchCause((cause) => Effect.sync(() => trace?.("iolaus.dag.host-prompt.failed", { cause: String(cause).slice(0, 300) }))))), { startImmediately: true })
    yield* Effect.forkScoped(Effect.gen(function* () {
      const runs = yield* controller.list(undefined, { open: true })
      for (const run of runs) for (const node of run.nodes) {
        const sessions = yield* sessionsFor(run, node)
        yield* Effect.forEach(sessions, syncPermissions, { discard: true })
      }
    }).pipe(Effect.ensuring(Effect.sync(() => { hydrating = false; versions.clear() }))))
  })
  return { start, project, prune, permissionReply }
}

export type HostPromptObserver = ReturnType<typeof createHostPromptObserver>
