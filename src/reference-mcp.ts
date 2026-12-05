import { existsSync, readFileSync, realpathSync } from "node:fs"
import { isAbsolute, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Schema, Semaphore, type Scope } from "effect"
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
  ctx: ReferenceHost & { mcp: Pick<Context["mcp"], "transform" | "reload">; session: Pick<Context["session"], "hook"> },
  policy: Options["referenceMcp"],
  log: typeof trace = trace,
): Effect.Effect<void, never, Scope.Scope> {
  if (policy === false || !ctx.reference) return Effect.void
  const emit: typeof trace = (event, data) => { try { log(event, data) } catch {} }
  return Effect.gen(function* () {
    const servers = new Map<string, Mcp.ServerConfig>()
    const loaded = new Set<string>()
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
    yield* ctx.session.hook("prompt", (event) => mutex.withPermit(Effect.gen(function* () {
      const files = event.prompt.files ?? []
      if (!files.length) return
      const roots = (yield* localReferenceRoots(ctx)).flatMap((path) => {
        try { return [realpathSync(path)] } catch { return [] }
      }).sort((left, right) => right.length - left.length)
      const attached = new Set<string>()
      for (const file of files) {
        try {
          const path = realpathSync(fileURLToPath(file.uri))
          const root = roots.find((root) => contains(root, path))
          if (root && !loaded.has(root)) attached.add(root)
        } catch { emit("iolaus.reference_mcp.skipped", { reason: "invalid_attachment" }) }
      }
      const added: string[] = [], processed: string[] = []
      for (const directory of attached) {
        let candidates: Record<string, unknown> | undefined
        try { candidates = readServers(directory) } catch {
          emit("iolaus.reference_mcp.skipped", { directory, reason: "invalid_config" })
          continue
        }
        if (!candidates) {
          emit("iolaus.reference_mcp.skipped", { directory, reason: "missing_config" })
          continue
        }
        processed.push(directory)
        for (const [name, value] of Object.entries(candidates)) {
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
            if (existing.has(name) || servers.has(name)) {
              emit("iolaus.reference_mcp.deferred", { directory, name, reason: "name_exists" })
              continue
            }
            servers.set(name, { ...config, disabled: false, ...(config.type === "local" ? { cwd: resolve(directory, config.cwd ?? ".") } : {}) })
            added.push(name)
          } catch { emit("iolaus.reference_mcp.skipped", { directory, name, reason: "invalid_server" }) }
        }
      }
      if (added.length) {
        yield* ctx.mcp.reload().pipe(Effect.catchCause((cause) => {
          for (const name of added) servers.delete(name)
          return Effect.failCause(cause)
        }))
        emit("iolaus.reference_mcp.activated", { references: processed, registered: added.filter((name) => registered.has(name)), deferred: added.filter((name) => !registered.has(name)) })
      }
      for (const directory of processed) loaded.add(directory)
    })).pipe(Effect.catchCause(() => Effect.sync(() => emit("iolaus.reference_mcp.failed", { reason: "host_error" })))))
  })
}
