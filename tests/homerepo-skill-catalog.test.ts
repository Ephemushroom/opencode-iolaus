import { afterEach, expect, test } from "bun:test"
import { Skill } from "@opencode/plugin/effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import { Effect, Exit, Scope } from "effect"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { createHomeSkillCatalog } from "../src/homerepo/skill-catalog"
import { registerHomeSkillSource } from "../src/host/home-skill-sources"

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "iolaus-skill-catalog-")))
  roots.push(root)
  const home = join(root, "home"), target = join(root, "target")
  mkdirSync(home); mkdirSync(target)
  const data = new Map<string, Skill.Info[]>([[home, []], [target, []]])
  const calls: string[] = []
  const state = { fail: "", redirect: "" }
  const registry: Pick<Context["skill"], "list"> = { list: (input) => Effect.gen(function* () {
    const directory = input!.location!.directory!
    calls.push(directory)
    yield* Effect.yieldNow
    if (state.fail === directory) return yield* Effect.fail(new Error("unavailable"))
    return { location: { directory: Skill.Info.fields.path.make(state.redirect || directory) }, data: data.get(directory)! }
  }) }
  const catalog = createHomeSkillCatalog(() => registry)
  const add = (id: string, path = join(home, ".agents/skills", id, "SKILL.md"), location = home) => {
    const skill = Skill.Info.make({ id: Skill.ID.make(id), name: Skill.Name.make(id), content: `body ${id}`, path: Skill.Info.fields.path.make(path), autoinvoke: false })
    data.get(location)!.push(skill)
    if (path.startsWith(root)) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, skill.content) }
    return skill
  }
  return { home, root, target, catalog, calls, state, add }
}

test("only the Home's three project sources transfer, preserving host metadata and native precedence", async () => {
  const { root, home, target, add, catalog } = fixture()
  const local = add("local"), grouped = add("grouped", join(home, ".opencode/skills/team/grouped/SKILL.md"))
  const flat = add("flat", join(home, ".claude/skills/flat.md"))
  add("homerepo", "skill://homerepo/SKILL.md")
  add("user", join(root, ".agents/skills/user/SKILL.md"))
  add("remote", join(home, ".cache/skills/remote/SKILL.md"))
  add("plugin", join(home, ".agents/skills/node_modules/plugin/SKILL.md"))
  add("shadowed"); add("shadowed", "skill://shadowed/SKILL.md", target)
  expect(await Effect.runPromise(catalog(home, target))).toEqual([local, grouped, flat])
  expect(await Effect.runPromise(catalog(home, home))).toEqual([])
})

test("discovery shares pending home reads only; loading rechecks both registries and the live file", async () => {
  const { home, target, add, calls, catalog } = fixture()
  const file = add("local")
  const first = await Effect.runPromise(Effect.all([catalog(home, target), catalog(home, target)], { concurrency: 2 }))
  expect(first).toEqual([[file], [file]])
  expect(calls.filter((directory) => directory === home)).toHaveLength(1)
  unlinkSync(file.path)
  const second = add("new")
  expect(await Effect.runPromise(catalog(home, target, true))).toEqual([second])
  add("new", join(target, ".agents/skills/new/SKILL.md"), target)
  expect(await Effect.runPromise(catalog(home, target))).toEqual([])
  expect(calls.filter((directory) => directory === home)).toHaveLength(3)
})

test("rejects symlink escapes through files and project source directories", async () => {
  const { home, target, add, root, catalog } = fixture()
  const linked = add("linked")
  const outside = join(root, "outside")
  mkdirSync(outside)
  symlinkSync(outside, join(home, ".claude"))
  const external = add("external", join(home, ".claude/skills/external/SKILL.md"))
  unlinkSync(linked.path); symlinkSync(external.path, linked.path)
  expect(await Effect.runPromise(catalog(home, target, true))).toEqual([])
})

test("unavailable or mismatched registries cannot grant skills or mask native collisions", async () => {
  const { home, target, add, catalog, state } = fixture()
  const file = add("local")
  for (const directory of [home, target]) {
    state.fail = directory
    expect(await Effect.runPromise(catalog(home, target))).toEqual([])
    state.fail = ""; state.redirect = directory
    expect(await Effect.runPromise(catalog(home, target, true))).toEqual([])
    state.redirect = ""
  }
  expect(await Effect.runPromise(catalog(home, target))).toEqual([file])
})

test("location reads follow replacement scopes and never cross Iolaus databases", async () => {
  const { root, home, target } = fixture()
  const db = join(root, "state.db")
  const host = (directory: string, label: string) => ({
    location: { directory }, reference: { list: () => Effect.die("unused") },
    skill: { list: () => Effect.succeed({ location: { directory }, data: [{ id: label }] }) },
  }) as unknown as Context
  await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    const lookup = yield* registerHomeSkillSource(host(target, "native"), db)
    const old = yield* Scope.make()
    yield* registerHomeSkillSource(host(home, "old"), db).pipe(Scope.provide(old))
    const foreign = yield* registerHomeSkillSource(host(target, "other"), join(root, "other.db"))
    expect(foreign(home)).toBeUndefined()
    expect(String((yield* lookup(home)!.skill.list().pipe(Effect.orDie)).data[0].id)).toBe("old")
    yield* Effect.scoped(Effect.gen(function* () {
      yield* registerHomeSkillSource(host(home, "new"), db)
      yield* Scope.close(old, Exit.void)
      expect(String((yield* lookup(home)!.skill.list().pipe(Effect.orDie)).data[0].id)).toBe("new")
      expect(String((yield* lookup(target)!.skill.list().pipe(Effect.orDie)).data[0].id)).toBe("native")
    }))
    expect(lookup(home)).toBeUndefined()
  })))
})
