import { Plugin } from "@opencode/plugin/effect"
import { Effect } from "effect"
import { appendFileSync, readFileSync } from "node:fs"

const locations = globalThis[Symbol.for("qa.home-skills.locations")] ??= new Map()
export default Plugin.define({
  id: "qa-home-skills",
  effect: (ctx) => Effect.gen(function* () {
    locations.set(ctx.location.directory, ctx.skill)
    yield* Effect.addFinalizer(() => Effect.sync(() => {
      if (locations.get(ctx.location.directory) === ctx.skill) locations.delete(ctx.location.directory)
    }))
    yield* ctx.tool.transform((editor) => editor.update("skill", (tool) => {
      const native = tool.execute
      tool.execute = (input, context) => Effect.gen(function* () {
        const { sessionID, agent } = context
        const record = (step) => appendFileSync(process.env.QA_EVENTS, JSON.stringify({ sessionID, step }) + "\n")
        record("wrapped")
        if (!readFileSync(process.env.QA_IDS, "utf8").split("\n").includes(sessionID) || input.id === "collision") {
          record("native")
          return yield* native(input, context)
        }
        const list = yield* ctx.skill.list({ location: { directory: process.env.QA_SOURCE } }).pipe(Effect.orDie)
        // v2.5.1 ignores the supplied location and returns the target's own registry.
        record(list.location.directory === ctx.location.directory && !list.data.some((s) => s.id === input.id) ? "location-ignored" : "source-location")
        const owner = locations.get(process.env.QA_SOURCE)
        if (!owner) return yield* native(input, context)
        const source = yield* owner.list().pipe(Effect.orDie)
        const skill = source.data.find((item) => item.id === input.id)
        if (!skill || source.location.directory !== process.env.QA_SOURCE) return yield* native(input, context)
        record("owner-listed")
        yield* ctx.permission.assert({ sessionID, agent, action: "skill", resources: [input.id] })
        record("allowed")
        const directory = `${process.env.QA_SOURCE}/.agents/skills/${input.id}`
        const content = skill.content
        return { output: { directory, content }, content, metadata: { name: input.id, directory } }
      })
    }))
  }),
})
