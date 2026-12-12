import { expect, test } from "bun:test"
import { Effect } from "effect"
import { Skill, Tool } from "@opencode/plugin/effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { SessionContext } from "@opencode/plugin/effect/session"
import type { ToolEditor } from "@opencode/plugin/effect/tool"
import { createHomeSkillBridge } from "../src/host/home-skills"

function fixture(deny = false) {
  const assertions: unknown[] = [], lookups: unknown[] = [], delegated: unknown[] = []
  const skills = ["public", "manual", "blocked", "private", "unlisted"].map((id) => Skill.Info.make({
    id: Skill.ID.make(id), name: Skill.Name.make(id), description: id === "unlisted" ? undefined : `${id} description`, autoinvoke: id !== "manual",
    path: Skill.Info.fields.path.make(`/home/.agents/skills/${id}/SKILL.md`), content: "secret body",
  }))
  const rules = (resource: string) => [{ action: "skill", resource, effect: "deny" }]
  const ctx = {
    agent: { get: () => Effect.succeed({ data: { permissions: rules("blocked") } }) },
    session: { get: () => Effect.succeed({ agent: "deep-low", location: { directory: "/target" }, permissions: rules("priv*") }) },
    permission: { assert: (input: unknown) => {
      assertions.push(input)
      onAssert?.()
      return deny ? Effect.fail(new Tool.Error({ message: "rejected" })) : Effect.void
    } },
  } as unknown as Context
  let eligible = true, onAssert: (() => void) | undefined
  const bridge = createHomeSkillBridge(ctx, () => Effect.succeed(eligible ? "/home" : undefined), (home, target, fresh) => {
    lookups.push([home, target, fresh])
    return Effect.succeed(skills)
  })
  const tool = { execute: (input: { id: string }) => {
    delegated.push(input)
    return input.id === "error" ? Effect.fail(new Tool.Error({ message: "native error" })) : Effect.succeed({ output: "native" })
  } } as unknown as Tool.Info
  bridge.wrap({ update: (id, update) => { expect(id).toBe("skill"); update(tool) } } as ToolEditor)
  const call = { sessionID: "child", agent: "deep-low", messageID: "message", id: "call" } as Tool.Context
  const execute = (id: string) => Effect.runPromise(tool.execute({ id }, call))
  const discover = async (agent: string, hidden = false) => {
    const event = { sessionID: "child", agent, system: [], tools: hidden ? {} : { skill: tool } } as unknown as SessionContext
    await Effect.runPromise(bridge.supplement(event))
    return JSON.stringify(event.system)
  }
  return { execute, discover, assertions, delegated, lookups, detach: () => { eligible = false }, duringApproval: (fn: () => void) => { onAssert = fn } }
}

test("non-prompting discovery respects both rule sets, tool visibility and manual-only skills", async () => {
  const f = fixture()
  for (const agent of ["deep-low", "sisyphus"]) {
    const catalog = await f.discover(agent)
    expect(catalog).toContain("public description")
    expect(catalog).not.toMatch(/manual|private|blocked|unlisted|secret body/)
  }
  expect(await f.discover("deep-low", true)).toBe("[]")
  expect(f.assertions).toEqual([])
  expect(f.lookups).toHaveLength(2)
})

test("manual load refreshes scope and catalog, asserts exact permission and preserves base directory", async () => {
  const f = fixture()
  await f.discover("deep-low")
  const result = await f.execute("manual")
  expect(result.content).toContain("secret body\n\nBase directory for this skill: /home/.agents/skills/manual")
  expect(result.output).toEqual({ directory: "/home/.agents/skills/manual", content: result.content })
  expect(f.assertions).toEqual([{ sessionID: "child", agent: "deep-low", action: "skill", resources: ["manual"], save: ["manual"], source: { type: "tool", messageID: "message", id: "call" } }])
  expect(f.lookups).toEqual([["/home", "/target", false], ["/home", "/target", true], ["/home", "/target", true]])
  f.detach()
  expect((await f.execute("manual")).output).toBe("native")
  expect(await f.discover("deep-low")).toBe("[]")
})

test("a reference revoked while waiting for approval cannot release the selected body", async () => {
  const f = fixture()
  f.duringApproval(f.detach)
  await expect(f.execute("public")).rejects.toThrow("no longer available")
  expect(f.delegated).toEqual([])
})

test("permission rejection and native failure are terminal", async () => {
  const f = fixture(true)
  await expect(f.execute("public")).rejects.toThrow("rejected")
  expect((await f.execute("collision")).output).toBe("native")
  await expect(f.execute("error")).rejects.toThrow("native error")
  expect(f.delegated).toEqual([{ id: "collision" }, { id: "error" }])
  expect(f.assertions).toHaveLength(1)
})
