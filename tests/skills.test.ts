import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { Skill } from "@opencode/plugin/effect"
import type { SkillEditor } from "@opencode/plugin/effect/skill"
import { HOMEREPO_SKILL_ID, homerepoSkill, registerSkills } from "../src/skills"
import { scaffold } from "../src/workspace/scaffold"

const builtins = ["homerepo", "wiki", "i-spec", "i-ticket", "i-wiki"]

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
  expect([...fixture.skills.keys()]).toEqual(builtins)
  for (const id of builtins) {
    expect(fixture.skills.get(id)).toMatchObject({ autoinvoke: false, path: `skill://${id}/SKILL.md` })
    expect(fixture.skills.get(id)?.content.trim()).toBeTruthy()
  }
  expect(fixture.additions).toBe(builtins.length)
})

test("only knowledge skills receive the shared wiki update instructions", async () => {
  const fixture = registry()
  await Effect.runPromise(Effect.scoped(registerSkills(fixture.ctx)))
  const fidelity = readFileSync(new URL("../src/skills/fidelity.md", import.meta.url), "utf8").trim()
  const update = readFileSync(new URL("../src/skills/wiki-update.md", import.meta.url), "utf8").trim().replace("<fidelity>", () => fidelity)
  expect(update).toBeTruthy()
  for (const [id, skill] of fixture.skills) {
    expect(skill.content).not.toContain("<wiki-update>")
    expect(skill.content).not.toContain("<fidelity>")
    expect(skill.content.split(fidelity).length - 1).toBe(["wiki", "i-wiki", "i-spec"].includes(id) ? 1 : 0)
    expect(skill.content.includes(update)).toBe(id === "wiki" || id === "i-wiki")
  }
})

test.each(builtins)("built-in skill registration preserves user-owned %s unchanged", async (id) => {
  const user = Skill.Info.make({ ...homerepoSkill(), id: Skill.ID.make(id), name: Skill.Name.make("User Home"),
    path: Skill.Info.fields.path.make(`/user/.agents/skills/${id}/SKILL.md`),
    autoinvoke: true, description: "User definition", content: "User workflow" })
  const fixture = registry([user])
  await Effect.runPromise(Effect.scoped(registerSkills(fixture.ctx)))
  expect(fixture.skills.get(id)).toEqual(user)
  expect(fixture.additions).toBe(builtins.length - 1)
})

test("legacy lifecycle init selects knowledge without generating project skills", () => {
  expect(scaffold(["lifecycle"])).toEqual(scaffold(["knowledge"]))
  for (const args of [[], ["lifecycle"], ["reports", "lifecycle"]]) {
    const files = scaffold(args)
    expect(files["wiki/Index.md"]).toBeDefined()
    expect(Object.keys(files).filter(path => path.includes("/skills/"))).toEqual([])
  }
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
      { event: "iolaus.skills.registered", registered: builtins, skipped: [] },
      { event: "iolaus.skills.registered", registered: [], skipped: builtins },
    ])
  } finally {
    if (previous === undefined) delete process.env.IOLAUS_TRACE
    else process.env.IOLAUS_TRACE = previous
    rmSync(directory, { recursive: true, force: true })
  }
})
