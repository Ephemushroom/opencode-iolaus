# Home Repo Skill Verification

Verified on OpenCode `v2.5.1` (`/opt/homebrew/bin/opencode`) against final plugin SHA-256
`dfa0e0e10d2a48f2c9511dd47af38681ea5193be1f7fa5d20c74c7659875212b`.

This run covers the `@homerepo` skill updates (`src/skills/homerepo.md`, SHA-256
`b723d92329a2e856c51ef153b7278e81a45f900194cbd5c6c3a0f6e353f9cefe`) alongside
`tools.homerepo.*`, `iolaus.db` Home Repo persistence, nested `homeRepo.homes[]`
configuration, Flow `baseRef`, and `/start-work` `**Worktree:**` / `**Base ref:**` guidance.

| Command | Result |
| --- | --- |
| `bun install --frozen-lockfile` | PASS |
| `bun run typecheck` | PASS |
| `bun run check:package` | PASS (`dist/{index,prompts,tui}.js` + docs allowlist intact) |
| `bun test` | PASS, 1,169 tests across 56 files (281,854 assertions), 0 failures |
| `bun pm pack --dry-run` & unpacked `dist/prompts.js` import outside repo | PASS (`UNPACK_IMPORT_PASS 15`), temp tarball/dir removed |
| `git diff --check` | PASS |
| `node script/qa-homerepo-skill.mjs .iolaus/evidence/homerepo-skill` | PASS, 8 checks, 0 errors, all cleanup/isolation flags true; [receipt](receipt.json) |
| `node script/qa-prompt-lanes.mjs --compact .iolaus/evidence/homerepo-skill/prompt-lanes` | PASS, [174 assertions](prompt-lanes/assertions.json), 0 failures; host state unchanged |

Notice `tests/registration.test.ts` and `script/qa-homerepo-skill.mjs` allow literal
`tools.homerepo.*` tool references while still asserting that the opt-in `homerepo`
skill ID, description, and body stay absent from host `<available_skills>` and
ambient skill catalogs.
