import { Effect, type Scope } from "effect"
import { Skill } from "@opencode/plugin/effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import homerepoMd from "./homerepo.md" with { type: "text" }
import wikiMd from "./wiki.md" with { type: "text" }
import ispec from "./ispec.md" with { type: "text" }
import iticket from "./iticket.md" with { type: "text" }
import iwiki from "./iwiki.md" with { type: "text" }
import { fileURLToPath } from "node:url"
import { trace } from "../shared/trace"

export const HOMEREPO_SKILL_ID = "homerepo"

function manual(id: string, name: string, description: string, content: string): Skill.Info {
  return Skill.Info.make({
    id: Skill.ID.make(id), name: Skill.Name.make(name), description,
    autoinvoke: false, path: Skill.Info.fields.path.make(`skill://${id}/SKILL.md`), content: content.trim(),
  })
}

export function wikiSkill(): Skill.Info {
  const cli = fileURLToPath(new URL("./workspace.js", import.meta.url))
  return manual("wiki", "Home Repo Wiki",
    "Initialize an optional Markdown workspace, inspect knowledge paths, or maintain evidence-backed Obsidian notes.",
    wikiMd.replace("<bundled-cli>", () => `'${cli.replaceAll("'", "'\\''")}'`))
}

export function homerepoSkill(): Skill.Info {
  return manual(HOMEREPO_SKILL_ID, "Home Repo",
    "Initialize, audit, or upgrade a multi-repo Home Repo (@homerepo init | audit | upgrade), covering native worktree governance, shared skills, and optional frontend/design or PostgreSQL/DBA setup.",
    homerepoMd)
}

export function registerSkills(ctx: { skill: Pick<Context["skill"], "transform"> }): Effect.Effect<void, never, Scope.Scope> {
  return ctx.skill.transform((editor) => {
    const registered: string[] = [], skipped: string[] = []
    for (const skill of [
      homerepoSkill(), wikiSkill(),
      manual("ispec", "Iolaus Spec", "Synthesize agreed outcomes into a local Iolaus spec.", ispec),
      manual("iticket", "Iolaus Tickets", "Slice an agreed spec into local Iolaus tickets.", iticket),
      manual("iwiki", "Iolaus Wiki Sync", "Propose evidence-backed knowledge updates after delivery.", iwiki),
    ]) {
      if (editor.get(skill.id)) skipped.push(skill.id)
      else { editor.add(skill); registered.push(skill.id) }
    }
    trace("iolaus.skills.registered", { registered, skipped })
  }).pipe(Effect.asVoid)
}
