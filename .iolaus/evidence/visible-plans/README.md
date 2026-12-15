# Workspace plan roots · 2026-12-15

OpenCode 2.5.1, local mock providers, isolated HOME/XDG and database paths. The checks exercise actual host sessions, tool boundaries and delivered prompts, not an external model's judgment. Only the sanitized summary is tracked; local driver outputs may contain host paths, transcripts and process identifiers.

| Check | Result |
| --- | --- |
| `bun run typecheck`, `bun run check:package`, `bun test` | PASS; 1,396 tests in 82 files, 0 failures |
| `node script/qa-homerepo-skill.mjs .iolaus/evidence/visible-plans/skills` | 29 checks passed. New manual IDs, no old aliases, user override, hidden → visible without switching the session, and owner, planner and reviewer prompts. Processes gone, mock closed, sandbox removed, host config unchanged. |
| `node script/qa-roles.mjs .iolaus/evidence/visible-plans/roles --visible-plans` and `node script/qa-roles.mjs .iolaus/evidence/visible-plans/legacy` | 50 checks passed each. Planner writes the selected plan, not code. Unbound Atlas, bad plan and forged ticket denied; valid tickets reach review and the acceptance gate. Isolation and cleanup passed. |
| `node script/qa-start-work-home-repo.mjs .iolaus/evidence/visible-plans/routed --targets --visible-plans` | 8 checks passed. Migrated three fixture plans, routed to two repos, verified absolute owner paths in the prompt, no copies or unrelated external access, selectors, parallelism, review, simulated delivery and claim release. No remote Git operation. Host unchanged; sandbox, server and mock removed. |
| `node script/qa-prompt-lanes.mjs --compact .iolaus/evidence/visible-plans/lanes` | 384 passed, 0 failed. Host state and mock protocol checks passed. |
| `bun pm pack --dry-run` and real archive outside checkout | PASS. Imported `dist/prompts.js` with no node_modules; both planner and reviewer roots worked. Packaged CLI initialized a workspace, migrated a spec with a ticket, linked a task and moved back. Temporary archive and workspace removed. |

Desktop: Obsidian 1.15.1 / TaskNotes 5.2.0. Explicitly approved migration on a pinned vault after preview, Git ignore check and backup. `obsidian-check` matched 3 specs, 0 tickets and the 3 original tasks. The proposed view returned the single pending proposal with clickable title. Verified the five Insights queries and no unresolved links in Home, guide, Insights or the linked proposal. All 3 document bodies matched their pre-move hashes, as did the original tasks, TaskNotes Bases and unrelated research note. No live ticket was fabricated; nonempty ticket coverage uses fixtures. Reverse preview left the vault unchanged.

SHA-256:

```text
d4cdd8586bcc027b6adf2c23d113ee8d54ae4fa31012baadbad00dae9b08eccb  dist/index.js
8ed3268d5dd4871dd49935bb1609d2a60dc10fe0e5b57397907e0495fe1fcb6d  dist/prompts.js
3835c56d846a0378ba0352c4097a9be8de5590310d324fd8e89ab1a7ce15cc22  dist/workspace.js
```
