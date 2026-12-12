import type { Context } from "@opencode/plugin/effect/plugin"
import { Effect } from "effect"
import { canonicalProject } from "../shared/paths"

type Source = { skill: Pick<Context["skill"], "list">; reference: Pick<Context["reference"], "list"> }
const key = Symbol.for("iolaus.home-skill-sources.v1")
const host: typeof globalThis & { [key]?: Map<string, Source> } = globalThis
const sources = host[key] ??= new Map<string, Source>()

// OpenCode 2.5.1 plugin list() methods ignore location overrides. Route reads to
// the owning location, without copying its skills into another location's registry.
export function registerHomeSkillSource(ctx: Source & Pick<Context, "location">, database: string) {
  const db = canonicalProject(database)
  const id = (directory: string) => JSON.stringify([db, directory])
  const own = id(canonicalProject(ctx.location.directory))
  const source: Source = { skill: { list: ctx.skill.list }, reference: { list: ctx.reference.list } }
  return Effect.acquireRelease(
    Effect.sync(() => {
      sources.set(own, source)
      return (directory: string) => sources.get(id(directory))
    }),
    () => Effect.sync(() => { if (sources.get(own) === source) sources.delete(own) }),
  )
}
