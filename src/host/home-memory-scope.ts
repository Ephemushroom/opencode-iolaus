import type { Context } from "@opencode/plugin/effect/plugin"
import { Form } from "@opencode/schema/form"
import type { Tool } from "@opencode/schema/tool"
import { DateTime, Effect } from "effect"
import { realpathSync, statSync } from "node:fs"
import { isAbsolute, join } from "node:path"
import { evaluate, type PermissionRule } from "../ast-grep/permissions"
import { inside } from "../shared/paths"
import { inspectWorktreeAt } from "../homerepo/git"
import { checkoutMetadata } from "../homerepo/skill-scope"

const denied = (reason: string) => ({ ok: false as const, reason })

// Pin the form's options without launching Git for every unselected reference.
function inspect(path: string, allowed: (path: string) => boolean) {
  try {
    if (!isAbsolute(path)) return denied("invalid_checkout")
    const directory = realpathSync(path)
    if (!allowed(directory)) return denied("permission_denied")
    const metadata = checkoutMetadata(directory)
    if (!metadata) return denied("invalid_checkout")
    const { common, admin } = metadata
    if (!allowed(common) || !allowed(admin)) return denied("permission_denied")
    const head = join(admin, "HEAD")
    if (realpathSync(head) !== head) return denied("invalid_checkout")
    const stamp = JSON.stringify([directory, common, admin, head].map(p => {
      const { dev, ino, mtimeMs } = statSync(p)
      return [p, dev, ino, p === head ? mtimeMs : null]
    }))
    return { ok: true as const, directory, common, admin, stamp }
  } catch { return denied("invalid_checkout") }
}

function checkout(path: string, allowed: (path: string) => boolean, alias?: string) {
  const identity = inspect(path, allowed)
  if (!identity.ok) return identity
  const { directory, common, admin, stamp } = identity
  const git = inspectWorktreeAt(directory, false)
  if (!git || common !== git.commonDir || admin !== git.worktreeGitDir) return denied("invalid_checkout")
  if (!allowed(git.mainRoot)) return denied("permission_denied")
  const project = { ...(alias ? { alias } : {}), directory, ...(git.branch ? { branch: git.branch } : {}), detached: git.detached,
    ...(git.headOid ? { headOid: git.headOid } : {}) }
  return { ok: true as const, project, stamp, pin: JSON.stringify([stamp, project]) }
}

export type MemoryRequest = { sessionID: string; agent: string; messageID: string; directory: string; workspaceID?: string }
type Request = MemoryRequest
type Choice = { alias: string; directory: string; stamp: string }
type Selection = { turn: string; expiresAt: number; choices: Choice[]; pins: string[] }
const key = Symbol.for("opencode.home-memory-scope.v1")
const host: typeof globalThis & { [key]?: Set<(request: Request) => Promise<unknown>> } = globalThis
const millis = (value: unknown) => typeof value === "number" ? value : DateTime.isDateTime(value) ? DateTime.toEpochMillis(value) : 0

export function primaryMemoryTurn(ctx: Context, scheduled: (id: string) => unknown, active: () => boolean) {
  return (request: Request) => Effect.gen(function* () {
    const sessionID = request.sessionID as never
    const session = yield* ctx.session.get({ sessionID })
    const busy = millis(session.time.busy)
    if (!active() || session.id !== sessionID || !session.agent || session.agent !== request.agent || session.fork || session.parentID
      || busy <= millis(session.time.idle) || session.time.archived || scheduled(sessionID)
      || session.metadata?.iolaus_dag_run !== undefined || session.metadata?.iolaus_dag_node !== undefined
      || session.location.workspaceID !== ctx.location.workspaceID || session.location.directory !== ctx.location.directory) return
    const messages = yield* ctx.session.context({ sessionID })
    const user = messages.findLast(m => m.type === "user" || m.type === "synthetic")
    if (user?.type !== "user" || !user.id || user.metadata?.sessionOrigin !== undefined
      || messages.findLast(m => m.type === "assistant")?.id !== request.messageID
      || messages.findIndex(m => m.id === request.messageID) <= messages.indexOf(user)) return
    const agent = (yield* ctx.agent.get({ agentID: session.agent })).data
    if (!agent) return
    const rules: PermissionRule[] = [...(agent.permissions ?? []), ...(session.permissions ?? [])]
    const home = realpathSync(ctx.location.directory)
    const allowed = (path: string) => inside(home, path) || evaluate("external_directory", path, rules) === "allow"
    return { turn: JSON.stringify([user.id, busy, session.agent]), allowed, rules }
  })
}

export function registerHomeMemoryScope(ctx: Context, scheduled: (id: string) => unknown, now = Date.now) {
  const selections = new Map<string, Selection>()
  const pending = new Map<string, symbol>()
  let active = true
  const current = primaryMemoryTurn(ctx, scheduled, () => active)
  const references = () => Effect.gen(function* () {
    const { location, data } = yield* ctx.reference.list()
    if (location.directory !== ctx.location.directory) return []
    const names = new Set<string>(), duplicates = new Set<string>()
    for (const ref of data) {
      if (names.has(ref.name)) duplicates.add(ref.name)
      names.add(ref.name)
    }
    return data.filter(r => r.source.type === "local" && r.name && !duplicates.has(r.name))
      .map(r => ({ alias: r.name, directory: String(r.path) }))
  })
  const validate = (request: Request, saved?: Selection) => Effect.gen(function* () {
    const caller = yield* current(request)
    if (!caller || (saved && caller.turn !== saved.turn)) return denied("stale_turn")
    const home = checkout(request.directory, caller.allowed)
    if (!home.ok) return home
    const projects = [home.project], pins = [home.pin]
    if (!saved) return { ok: true as const, projects }
    const refs = yield* references()
    for (const choice of saved.choices) {
      const live = refs.find(r => r.alias === choice.alias)
      if (!live || live.directory !== choice.directory) return denied("reference_changed")
      const result = checkout(live.directory, caller.allowed, live.alias)
      if (!result.ok) return result
      if (choice.stamp !== result.stamp) return denied("checkout_changed")
      if (projects.some(p => p.directory === result.project.directory)) return denied("duplicate_checkout")
      projects.push(result.project)
      pins.push(result.pin)
    }
    if (saved.pins.some((pin, index) => pins[index] !== pin)) return denied("checkout_changed")
    if (now() >= saved.expiresAt) return denied("expired")
    saved.pins = pins
    return { ok: true as const, projects, expiresAt: saved.expiresAt }
  })
  const resolve = async (request: Request) => {
    if (!active || request.directory !== ctx.location.directory || request.workspaceID !== ctx.location.workspaceID) return
    const saved = selections.get(request.sessionID)
    const result = await Effect.runPromise(validate(request, saved)).catch(() => denied("unavailable"))
    if (!active || saved !== selections.get(request.sessionID)) return denied("stale_turn")
    if (!result.ok) selections.delete(request.sessionID)
    return result
  }
  const preview = (input: unknown, call: Tool.Context) => {
    const attempt = Symbol()
    return Effect.gen(function* () {
      const request = { ...ctx.location, sessionID: call.sessionID, messageID: call.messageID, agent: call.agent }
      pending.set(call.sessionID, attempt)
      for (const [id, selection] of selections) if (selection.expiresAt <= now()) selections.delete(id)
      selections.delete(call.sessionID)
      const caller = yield* current(request)
      if (!caller || call.automation) return denied("primary_turn_required")
      if (!input || typeof input !== "object" || Object.keys(input).some(k => k !== "select")) return denied("invalid_input")
      const home = checkout(ctx.location.directory, caller.allowed)
      if (!home.ok) return home
      if (!("select" in input) || input.select !== true) return { ok: true, projects: [home.project] }
      const live = yield* references()
      if (!live.length || !ctx.session.form) return denied("selection_unavailable")
      const refs: Choice[] = []
      const skipped = new Map<string, string>()
      for (const ref of live) {
        const identity = inspect(ref.directory, caller.allowed)
        if (identity.ok) refs.push({ ...ref, stamp: identity.stamp })
        else skipped.set(ref.alias, identity.reason)
      }
      if (!refs.length) return denied(skipped.values().next().value ?? "invalid_checkout")
      const sessionID = call.sessionID
      const formID = Form.ID.make(`frm_${crypto.randomUUID()}`)
      yield* ctx.session.form.create({ id: formID, sessionID,
        title: "Memory scope · this turn only (no query)", fields: [{ key: "targets", title: "Add up to two repositories",
          description: [...skipped].map(([alias, reason]) => `${alias}: ${reason}`).join("; ").slice(0, 1000) || "Choose only the repositories to include.",
          type: "multiselect", custom: false, maxItems: 2, options: refs.map(r => ({ value: r.alias, label: r.alias, description: r.directory })) }] })
      const detail = yield* Effect.gen(function* () {
        while (active && pending.get(sessionID) === attempt) {
          const form = yield* ctx.session.form.get({ sessionID, formID })
          if (form.sessionID !== sessionID || form.id !== formID) return
          if (form.state.status !== "pending") return form
          yield* Effect.sleep("250 millis")
        }
      }).pipe(Effect.timeout("120 seconds"), Effect.orElseSucceed(() => undefined),
        Effect.ensuring(ctx.session.form.cancel({ sessionID, formID, message: "Selection closed" }).pipe(Effect.ignore)))
      if (!detail) return denied("expired")
      if (detail.state.status !== "answered") return denied("cancelled")
      const targets = detail.state.answer.targets
      if (!Array.isArray(targets)) return denied("invalid_selection")
      if (targets.length > 2) return denied("select_at_most_two")
      const choices: Choice[] = []
      for (const alias of targets) {
        const match = refs.find(r => r.alias === alias)
        if (!match) return denied(skipped.get(alias) ?? "invalid_reference")
        choices.push(match)
      }
      const saved = { turn: caller.turn, expiresAt: now() + 120000, choices, pins: [home.pin] }
      const result = yield* validate(request, saved)
      if (!active || pending.get(sessionID) !== attempt) return denied("superseded")
      if (result.ok) selections.set(sessionID, saved)
      return result
    }).pipe(Effect.ensuring(Effect.sync(() => {
      if (pending.get(call.sessionID) === attempt) pending.delete(call.sessionID)
    })), Effect.catchCause(() => Effect.succeed(denied("unavailable"))), Effect.map(output => ({ output })))
  }
  return Effect.gen(function* () {
    const registry = host[key] ??= new Set()
    if (!(registry instanceof Set)) return
    registry.add(resolve)
    yield* Effect.addFinalizer(() => Effect.sync(() => { active = false; registry.delete(resolve); selections.clear(); pending.clear() }))
    yield* ctx.tool.transform(editor => editor.add({
      name: "memory_scope", options: { namespace: "homerepo", permission: "grep" },
      description: "Preview current checkout only (clears selection), or select:true to ask the user for up to two local references for this turn. No memory requests.",
      input: { type: "object", properties: { select: { type: "boolean" } }, additionalProperties: false },
      output: { type: "object", additionalProperties: true }, execute: preview,
    }))
  })
}
