import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { Skill } from "@opencode/plugin/effect"
import type { SkillEditor } from "@opencode/plugin/effect/skill"
import { HOMEREPO_SKILL_ID, homerepoSkill, registerSkills } from "../src/skills"

function registry(initial: Skill.Info[] = []) {
  const skills = new Map(initial.map((skill) => [String(skill.id), { ...skill }]))
  let additions = 0
  const editor: SkillEditor = {
    list: () => [...skills.values()], get: (id) => skills.get(id),
    add: (skill) => { skills.set(skill.id, { ...skill }); additions++ },
    update: (id, update) => { const skill = skills.get(id); if (skill) update(skill) },
    remove: (id) => { skills.delete(id) },
  }
  return { skills, get additions() { return additions }, ctx: {
    skill: { transform: (run: (editor: SkillEditor) => void) => Effect.sync(() => { run(editor); return { dispose: Effect.void } }) },
  } }
}

test("built-in skill registration is opt-in, bundled, and repeatable", async () => {
  const fixture = registry()
  await Effect.runPromise(Effect.scoped(registerSkills(fixture.ctx)))
  const skill = fixture.skills.get(HOMEREPO_SKILL_ID)!
  expect(String(skill.id)).toBe("homerepo")
  expect(skill.autoinvoke).toBe(false)
  expect(String(skill.path)).toBe("skill://homerepo/SKILL.md")
  expect(skill.description?.trim()).toBeTruthy()
  expect(skill.content.trim()).toBeTruthy()
  expect(skill.content).toBe(homerepoSkill().content)
  await Effect.runPromise(Effect.scoped(registerSkills(fixture.ctx)))
  expect(fixture.skills.get("wiki")).toMatchObject({ autoinvoke: false, path: "skill://wiki/SKILL.md" })
  expect(fixture.skills.size).toBe(2)
  expect(fixture.additions).toBe(2)
})

test("built-in skill registration preserves a user-owned ID unchanged", async () => {
  const user = Skill.Info.make({ ...homerepoSkill(), name: Skill.Name.make("User Home"),
    path: Skill.Info.fields.path.make("/user/.agents/skills/homerepo/SKILL.md"),
    autoinvoke: true, description: "User definition", content: "User workflow" })
  const fixture = registry([user])
  await Effect.runPromise(Effect.scoped(registerSkills(fixture.ctx)))
  expect(fixture.skills.get(HOMEREPO_SKILL_ID)).toEqual(user)
  expect(fixture.additions).toBe(1)
})

test("skill registration traces distinguish added and skipped IDs on each replay", async () => {
  const directory = mkdtempSync(join(tmpdir(), "iolaus-skills-test-"))
  const previous = process.env.IOLAUS_TRACE
  const path = join(directory, "trace.ndjson")
  try {
    process.env.IOLAUS_TRACE = path
    const fixture = registry()
    await Effect.runPromise(Effect.scoped(registerSkills(fixture.ctx)))
    await Effect.runPromise(Effect.scoped(registerSkills(fixture.ctx)))
    expect(readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line))).toEqual([
      { event: "iolaus.skills.registered", registered: ["homerepo", "wiki"], skipped: [] },
      { event: "iolaus.skills.registered", registered: [], skipped: ["homerepo", "wiki"] },
    ])
  } finally {
    if (previous === undefined) delete process.env.IOLAUS_TRACE
    else process.env.IOLAUS_TRACE = previous
    rmSync(directory, { recursive: true, force: true })
  }
})
