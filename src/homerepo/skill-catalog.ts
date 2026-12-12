import type { Skill } from "@opencode/plugin/effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import { Effect } from "effect"
import { statSync } from "node:fs"
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path"
import { realpathStrict } from "../shared/paths"
import { trace } from "../shared/trace"

type Registry = Pick<Context["skill"], "list">
type Catalog = readonly Skill.Info[]

function projectSkill(home: string, skill: Skill.Info): boolean {
  if (!isAbsolute(skill.path)) return false
  const [source, folder, ...parts] = relative(home, skill.path).split(sep)
  if (![".agents", ".opencode", ".claude"].includes(source) || folder !== "skills" || !parts.length) return false
  if (parts.some((part) => part.startsWith(".") || part === "node_modules")) return false
  if (parts.length === 1 ? parts[0] !== `${skill.id}.md` : parts.at(-1) !== "SKILL.md" || basename(dirname(skill.path)) !== skill.id) return false
  // Check the resolved file too, including symlinks at the source root itself.
  try {
    const path = realpathStrict(skill.path)
    return !!path && path.startsWith(join(home, source, folder) + sep) && statSync(path).isFile()
  } catch { return false }
}

export function createHomeSkillCatalog(registry: (directory: string) => Registry | undefined) {
  // OpenCode owns the location cache and its reload lifecycle. Only coalesce concurrent
  // discovery reads here; a tool call must never reuse an old discovery snapshot.
  const pending = new Map<string, Effect.Effect<Catalog | undefined>>()
  const list = (directory: string) => Effect.gen(function* () {
    const source = registry(directory)
    if (!source) return undefined
    const result = yield* source.list({ location: { directory } })
    if (registry(directory) !== source) return undefined
    if (realpathStrict(result.location.directory) !== directory) return undefined
    return result.data
  }).pipe(Effect.catchCause(() => Effect.succeed(undefined)))

  const discover = (home: string) => Effect.gen(function* () {
    const existing = pending.get(home)
    if (existing) return yield* existing
    const shared = yield* Effect.cached(list(home).pipe(Effect.ensuring(Effect.sync(() => { pending.delete(home) }))))
    pending.set(home, shared)
    return yield* shared
  })

  return (homeRoot: string, targetDirectory: string, fresh = false): Effect.Effect<Catalog> => Effect.gen(function* () {
    const home = realpathStrict(homeRoot), target = realpathStrict(targetDirectory)
    if (!home || !target || home === target) return []
    const [skills, native] = yield* Effect.all([fresh ? list(home) : discover(home), list(target)], { concurrency: 2 })
    if (!skills || !native) return []
    const reserved = new Set(native.map((skill) => skill.id))
    const inherited: Skill.Info[] = [], skipped: string[] = []
    for (const skill of skills) {
      if (!projectSkill(home, skill)) continue
      if (reserved.has(skill.id)) skipped.push(skill.id)
      else inherited.push(skill)
    }
    if (skipped.length) trace("iolaus.home_skills.shadowed", { home, target, skipped })
    return inherited
  }).pipe(Effect.catchCause(() => Effect.succeed([])))
}
