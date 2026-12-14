import { Effect, type Scope } from "effect"
import { Skill } from "@opencode/plugin/effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import homerepoMd from "./homerepo.md" with { type: "text" }
import wikiMd from "./wiki.md" with { type: "text" }
import { fileURLToPath } from "node:url"
import { trace } from "../shared/trace"

export const HOMEREPO_SKILL_ID = "homerepo"

export function wikiSkill(): Skill.Info {
  const cli = fileURLToPath(new URL("./workspace.js", import.meta.url))
  return Skill.Info.make({
    id: Skill.ID.make("wiki"), name: Skill.Name.make("Home Repo Wiki"),
    description: "Initialize an optional Markdown workspace, inspect knowledge paths, or maintain evidence-backed Obsidian notes.",
    autoinvoke: false, path: Skill.Info.fields.path.make("skill://wiki/SKILL.md"),
    content: wikiMd.trim().replace("<bundled-cli>", () => `'${cli.replaceAll("'", "'\\''")}'`),
  })
}

export function homerepoSkill(): Skill.Info {
  return Skill.Info.make({
    id: Skill.ID.make(HOMEREPO_SKILL_ID),
    name: Skill.Name.make("Home Repo"),
    description: "Initialize, audit, or upgrade a multi-repo Home Repo (@homerepo init | audit | upgrade), covering native worktree governance, shared skills, and optional frontend/design or PostgreSQL/DBA setup.",
    autoinvoke: false,
    path: Skill.Info.fields.path.make("skill://homerepo/SKILL.md"),
    content: homerepoMd.trim(),
  })
}

export function registerSkills(ctx: { skill: Pick<Context["skill"], "transform"> }): Effect.Effect<void, never, Scope.Scope> {
  return ctx.skill.transform((editor) => {
    const registered: string[] = [], skipped: string[] = []
    for (const skill of [homerepoSkill(), wikiSkill()]) {
      if (editor.get(skill.id)) skipped.push(skill.id)
      else { editor.add(skill); registered.push(skill.id) }
    }
    trace("iolaus.skills.registered", { registered, skipped })
  }).pipe(Effect.asVoid)
}
