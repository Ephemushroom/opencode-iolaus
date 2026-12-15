import { Effect, type Scope } from "effect"
import { Skill } from "@opencode/plugin/effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import homerepoMd from "./homerepo.md" with { type: "text" }
import wikiMd from "./wiki.md" with { type: "text" }
import iSpec from "./i-spec.md" with { type: "text" }
import iTicket from "./i-ticket.md" with { type: "text" }
import iWiki from "./i-wiki.md" with { type: "text" }
import { fileURLToPath } from "node:url"
import { trace } from "../shared/trace"
import { BODY_AUTHORITY, SPEC_METADATA, TICKET_METADATA } from "../config/plan-format"

const planLocation = `Resolve <plans> anew in the owning project on every invocation. The current iolaus-home contract supersedes examples, previous turns and older workspace guides. Without it, run iolaus-workspace plans. If the CLI is unavailable, check for .iolaus/plan-migration.lock and inspect .iolaus/plan-root: only an absent marker selects the hidden plans subdirectory of .iolaus; a regular marker containing exactly work/plans with Workspace.md selects that visible directory. Stop if the owner or root is unresolved, disabled, locked, unsafe, linked, changed or invalid. Never switch storage as part of planning, guess a fallback or write both roots.`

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
    homerepoMd.replace("<plan-location>", planLocation))
}

export function registerSkills(ctx: { skill: Pick<Context["skill"], "transform"> }): Effect.Effect<void, never, Scope.Scope> {
  return ctx.skill.transform((editor) => {
    const registered: string[] = [], skipped: string[] = []
    for (const skill of [
      homerepoSkill(), wikiSkill(),
      manual("i-spec", "Iolaus Spec", "Synthesize agreed outcomes into a local Iolaus spec.", iSpec.replace("<plan-location>", planLocation).replace("<spec-fields>", SPEC_METADATA)),
      manual("i-ticket", "Iolaus Tickets", "Slice an agreed spec into local Iolaus tickets.", iTicket.replace("<plan-location>", planLocation).replace("<ticket-fields>", `${TICKET_METADATA} ${BODY_AUTHORITY}`)),
      manual("i-wiki", "Iolaus Wiki Sync", "Propose evidence-backed knowledge updates after delivery.", iWiki.replace("<plan-location>", planLocation)),
    ]) {
      if (editor.get(skill.id)) skipped.push(skill.id)
      else { editor.add(skill); registered.push(skill.id) }
    }
    trace("iolaus.skills.registered", { registered, skipped })
  }).pipe(Effect.asVoid)
}
