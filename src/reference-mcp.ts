import { existsSync, readFileSync, realpathSync, statSync } from "node:fs"
import { isAbsolute, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { isDeepStrictEqual } from "node:util"
import { Effect, Schema, Semaphore, Stream, type Scope } from "effect"
import { Mcp } from "@opencode/plugin/effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { Options } from "./options"
import { trace } from "./trace"

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

export function parseJsonc(text: string): unknown {
  let stripped = "", quoted = false, escaped = false
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (quoted) {
      stripped += char
      if (escaped) escaped = false
      else if (char === "\\") escaped = true
      else if (char === '"') quoted = false
    } else if (char === '"') {
      quoted = true
      stripped += char
    } else if (char === "/" && text[index + 1] === "/") {
      while (index + 1 < text.length && !/[\r\n]/.test(text[index + 1])) index++
      stripped += " "
    } else if (char === "/" && text[index + 1] === "*") {
      const end = text.indexOf("*/", index + 2)
      if (end < 0) throw new SyntaxError("Unterminated JSONC comment")
      stripped += " "
      index = end + 1
    } else stripped += char
  }
  let result = ""
  quoted = false
  escaped = false
  for (let index = 0; index < stripped.length; index++) {
    const char = stripped[index]
    if (quoted) {
      if (escaped) escaped = false
      else if (char === "\\") escaped = true
      else if (char === '"') quoted = false
    } else if (char === '"') quoted = true
    else if (char === ",") {
      let next = index + 1
      while (next < stripped.length && /\s/.test(stripped[next])) next++
      let previous = index - 1
      while (previous >= 0 && /\s/.test(stripped[previous])) previous--
      if ((stripped[next] === "}" || stripped[next] === "]") && previous >= 0 && !"[{,:".includes(stripped[previous])) continue
    }
    result += char
  }
  return JSON.parse(result)
}

function merge(base: unknown, overlay: unknown): unknown {
  const left = record(base), right = record(overlay)
  if (!left || !right) return overlay
  return Object.fromEntries([...new Set([...Object.keys(left), ...Object.keys(right)])]
    .map((key) => [key, Object.hasOwn(right, key) ? merge(left[key], right[key]) : left[key]]))
}

function readServers(directory: string): Record<string, unknown> | undefined {
  let config: unknown = {}
  let found = false
  for (const name of ["opencode.json", "opencode.jsonc"]) {
    const path = join(directory, name)
    if (!existsSync(path)) continue
    found = true
    config = merge(config, parseJsonc(readFileSync(path, "utf8")))
  }
  return found ? record(record(record(config)?.mcp)?.servers) ?? {} : undefined
}

type ReferenceHost = { reference?: Pick<Context["reference"], "list"> }

function configSignature(directory: string): string {
  return ["opencode.json", "opencode.jsonc"].map((name) => {
    const path = join(directory, name)
    if (!existsSync(path)) return "absent"
    const stat = statSync(path)
    return `${stat.mtimeMs}:${stat.size}`
  }).join("|")
}

export function localReferenceRoots(ctx: ReferenceHost): Effect.Effect<readonly string[], unknown> {
  return Effect.gen(function* () {
    if (!ctx.reference) return []
    const result = yield* ctx.reference.list()
    return result.data.filter((entry) => entry.source.type === "local").map((entry) => String(entry.path))
  })
}

function contains(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

export function registerReferenceMcps(
  ctx: ReferenceHost & { mcp: Pick<Context["mcp"], "transform" | "reload">; session: Pick<Context["session"], "hook">; event?: Pick<Context["event"], "subscribe"> },
  policy: Options["referenceMcp"],
  log: typeof trace = trace,
): Effect.Effect<void, never, Scope.Scope> {
  if (policy === false || !ctx.reference) return Effect.void
  const emit: typeof trace = (event, data) => { try { log(event, data) } catch {} }
  return Effect.gen(function* () {
    const servers = new Map<string, Mcp.ServerConfig>()
    const loaded = new Map<string, string>()
    const byReference = new Map<string, Set<string>>()
    const existing = new Set<string>()
    const registered = new Set<string>()
    const mutex = yield* Semaphore.make(1)
    yield* ctx.mcp.transform((editor) => {
      existing.clear()
      registered.clear()
      for (const [name] of editor.list()) existing.add(name)
      for (const [name, config] of servers) {
        if (editor.get(name) !== undefined) {
          emit("iolaus.reference_mcp.deferred", { name, reason: "name_exists" })
          continue
        }
        editor.set(name, config)
        registered.add(name)
      }
    })
    const roots = () => localReferenceRoots(ctx).pipe(Effect.map((paths) => paths.flatMap((path) => {
      try { return [realpathSync(path)] } catch { return [] }
    }).sort((left, right) => right.length - left.length)))
    const safely = <A>(effect: Effect.Effect<A, unknown>) => effect.pipe(Effect.catchCause(() => Effect.sync(() => emit("iolaus.reference_mcp.failed", { reason: "host_error" }))))
    const changed = (before: Map<string, Mcp.ServerConfig>) => {
      const effective = (configs: Map<string, Mcp.ServerConfig>) => new Map([...configs].filter(([name]) => !existing.has(name)))
      return !isDeepStrictEqual(effective(before), effective(servers))
    }
    const reload = (before: Map<string, Mcp.ServerConfig>) => ctx.mcp.reload().pipe(Effect.catchCause((cause) => {
      servers.clear()
      for (const [name, config] of before) servers.set(name, config)
      return Effect.failCause(cause)
    }))
    if (ctx.event?.subscribe) yield* Effect.forkScoped(safely(Stream.runForEach(ctx.event.subscribe({ types: ["reference.updated"] }), () => safely(mutex.withPermit(Effect.gen(function* () {
      const current = new Set(yield* roots())
      const removed = [...byReference.keys()].filter((root) => !current.has(root))
      const before = new Map(servers), names: string[] = []
      for (const root of removed) for (const name of byReference.get(root) ?? []) {
        servers.delete(name)
        names.push(name)
      }
      if (changed(before)) yield* reload(before)
      for (const root of removed) byReference.delete(root)
      loaded.clear()
      if (names.length) emit("iolaus.reference_mcp.removed", { references: removed, names })
    }))))))
    yield* ctx.session.hook("prompt", (event) => safely(mutex.withPermit(Effect.gen(function* () {
      const files = event.prompt.files ?? []
      if (!files.length) return
      const current = yield* roots()
      const attached = new Set<string>()
      for (const file of files) {
        try {
          const path = realpathSync(fileURLToPath(file.uri))
          const root = current.find((root) => contains(root, path))
          if (root && loaded.get(root) !== configSignature(root)) attached.add(root)
        } catch { emit("iolaus.reference_mcp.skipped", { reason: "invalid_attachment" }) }
      }
      const added: string[] = [], updated: string[] = [], removed: string[] = [], processed = new Map<string, string>()
      const before = new Map(servers), ownership = new Map(byReference)
      for (const directory of attached) {
        let candidates: Record<string, unknown> | undefined
        let signature: string
        try { signature = configSignature(directory); candidates = readServers(directory) } catch {
          emit("iolaus.reference_mcp.skipped", { directory, reason: "invalid_config" })
          continue
        }
        if (!candidates) {
          emit("iolaus.reference_mcp.skipped", { directory, reason: "missing_config" })
        }
        processed.set(directory, signature)
        const owned = byReference.get(directory) ?? new Set<string>()
        const next = new Set<string>()
        for (const [name, value] of Object.entries(candidates ?? {})) {
          const candidate = record(value)
          if (candidate?.disabled === true) continue
          if (candidate?.type === "local" && policy !== "all") {
            emit("iolaus.reference_mcp.skipped", { directory, name, reason: "local_disallowed" })
            continue
          }
          try {
            const config = Schema.decodeUnknownSync(Mcp.ServerConfig)(value)
            if (config.type === "remote" && !config.url.trim()) throw new TypeError("Empty MCP URL")
            if (config.type === "local" && (!config.command.length || !config.command[0].trim())) throw new TypeError("Empty MCP command")
            if (existing.has(name) || (servers.has(name) && !owned.has(name))) {
              emit("iolaus.reference_mcp.deferred", { directory, name, reason: "name_exists" })
              continue
            }
            const nextConfig = { ...config, disabled: false, ...(config.type === "local" ? { cwd: resolve(directory, config.cwd ?? ".") } : {}) }
            next.add(name)
            if (isDeepStrictEqual(servers.get(name), nextConfig)) continue
            if (servers.has(name)) updated.push(name)
            else added.push(name)
            servers.set(name, nextConfig)
          } catch { emit("iolaus.reference_mcp.skipped", { directory, name, reason: "invalid_server" }) }
        }
        for (const name of owned) if (!next.has(name)) {
          servers.delete(name)
          removed.push(name)
        }
        byReference.set(directory, next)
      }
      if (changed(before)) {
        yield* reload(before).pipe(Effect.catchCause((cause) => {
          byReference.clear()
          for (const [root, names] of ownership) byReference.set(root, names)
          return Effect.failCause(cause)
        }))
        if (added.length) emit("iolaus.reference_mcp.activated", { references: [...processed.keys()], registered: added.filter((name) => registered.has(name)), deferred: added.filter((name) => !registered.has(name)) })
        if (updated.length) emit("iolaus.reference_mcp.updated", { references: [...processed.keys()], names: updated })
        if (removed.length) emit("iolaus.reference_mcp.removed", { references: [...processed.keys()], names: removed })
      }
      for (const [directory, signature] of processed) loaded.set(directory, signature)
    }))))
  })
}
