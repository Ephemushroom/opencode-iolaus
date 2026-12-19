import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs"
import { join, resolve, win32 } from "node:path"
import { canonicalTargetPath } from "../shared/paths"
import { parseHomeRepo, type HomeRepoBaselineConfig, type HomeRepoConfig } from "./options"

const limit = 256 * 1024
type Reference = { name: string; path: string; source: { type: string } }

function readPolicy(file: string): string | undefined {
  const invalid = `${file}: expected a readable regular file without links, at most 256 KiB, encoded as UTF-8`
  try {
    const before = lstatSync(file, { throwIfNoEntry: false })
    if (!before) return undefined
    if (!before.isFile() || before.nlink !== 1 || before.size > limit) throw new Error()
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.nlink !== 1 || stat.dev !== before.dev || stat.ino !== before.ino || stat.size > limit) throw new Error()
      const data = Buffer.alloc(stat.size + 1)
      let n = 0
      while (n < data.length) {
        const count = readSync(fd, data, n, data.length - n, null)
        if (!count) break
        n += count
      }
      if (n !== stat.size) throw new Error()
      return new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(0, n))
    } finally { closeSync(fd) }
  } catch { throw new Error(invalid) }
}

function parseDocument(text: string): unknown {
  let doc: unknown
  try { doc = JSON.parse(text) } catch { throw new TypeError("Invalid JSON; check syntax and remove comments or trailing commas") }
  // JSON.parse discards earlier duplicate keys. Inspect only tokens in already valid JSON.
  const stack: Set<string>[] = []
  for (const [token, key] of text.matchAll(/("(?:[^"\\]|\\.)*")(?:\s*:)?|[{}]/g)) {
    if (token === "{") stack.push(new Set())
    else if (token === "}") stack.pop()
    else if (token.endsWith(":")) {
      const keys = stack[stack.length - 1]!
      const name = JSON.parse(key!) as string
      if (keys.has(name)) throw new TypeError("Duplicate JSON field or repository alias")
      keys.add(name)
    }
  }
  return doc
}

function object(value: unknown, field: string, allowed?: string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError(`${field} must be an object`)
  if (allowed && Object.keys(value).some(k => !allowed.includes(k))) throw new TypeError(`Unknown field in ${field}; expected only ${allowed.join(", ")}`)
  return value as Record<string, unknown>
}

function aliasResolver(root: string, refs: readonly Reference[]) {
  const aliases = new Map<string, string | undefined>()
  const paths = new Set<string>()
  const ambiguous = new Set<string>()
  for (const ref of refs) {
    const path = ref.path && canonicalTargetPath(resolve(root, ref.path))
    if (paths.has(path)) ambiguous.add(path)
    paths.add(path)
    aliases.set(ref.name, aliases.has(ref.name) || ref.source.type !== "local" ? undefined : path)
  }
  return (alias: string) => {
    const path = aliases.get(alias)
    if (!path || !alias.trim() || /[\\/\x00-\x1f\x7f]/.test(alias) || alias === "." || alias === "..") {
      throw new TypeError("repositories and dependsOn must name unique live local reference aliases; check for missing, duplicate or remote references")
    }
    if (ambiguous.has(path)) throw new TypeError("Ambiguous repository path; keep only one reference per canonical directory")
    return path
  }
}

export function resolveHomePolicy(homeRoot: string, config: HomeRepoConfig, refs: readonly Reference[]): { config: HomeRepoConfig; local: boolean; shadowed: boolean } {
  const root = canonicalTargetPath(homeRoot)
  const grants = config.baselineGrants
  const grant = grants?.byHome.has(root) ? grants.byHome.get(root) : grants?.default
  const legacy = config.repositories.filter(repo => repo.homeRoot === root)
  const file = join(root, "iolaus.json")
  const text = config.enabled ? readPolicy(file) : undefined
  if (text === undefined) return { config: { ...config, repositories: legacy }, local: false, shadowed: false }

  function checkBaseline(request?: HomeRepoBaselineConfig) {
    if (!request) return
    if (!grant) throw new TypeError("Local baseline requires a global or matching Home baseline grant")
    for (const branch of ["production", "integration"] as const) {
      if (request.syncLocal[branch] === "ff-only" && grant.syncLocal[branch] !== "ff-only") {
        throw new TypeError(`Local baseline.syncLocal.${branch} exceeds the global grant; disable ff-only`)
      }
    }
  }
  try {
    const doc = object(parseDocument(text), "root", ["homeRepo"])
    const home = object(doc.homeRepo, "homeRepo", ["repositories", "baseline", "inheritSkills"])
    const aliasPath = aliasResolver(root, refs)
    const repositories = Object.entries(object(home.repositories === undefined ? {} : home.repositories, "homeRepo.repositories")).map(([alias, value]) => {
      const repo = object(value, "repository")
      if (Object.hasOwn(repo, "path")) throw new TypeError("Repository path is not allowed; use a local reference alias")
      if (typeof repo.containerDir === "string" && win32.isAbsolute(repo.containerDir)) throw new TypeError("containerDir must be relative to the Home root")
      return { ...repo, path: aliasPath(alias) }
    })
    const local = parseHomeRepo({ inheritSkills: home.inheritSkills, homes: [{ root, baseline: home.baseline, repositories }] })
    checkBaseline(local.baselineGrants?.byHome.get(root))
    for (const repo of local.repositories) {
      checkBaseline(repo.baseline)
      repo.dependsOn?.forEach(aliasPath)
      if (repo.worktrunk && repo.worktrunk !== "off" && repo.worktrunk !== config.worktrunk.mode) {
        throw new TypeError("Repository worktrunk must be off or match the global mode")
      }
    }
    return { config: { ...config, inheritSkills: config.inheritSkills && local.inheritSkills, repositories: local.repositories }, local: true, shadowed: legacy.length > 0 }
  } catch (error) {
    const message = error instanceof TypeError && !("code" in error) ? error.message : "Cannot resolve paths; check Home and reference directories"
    throw new TypeError(`${file}: ${message}`)
  }
}
