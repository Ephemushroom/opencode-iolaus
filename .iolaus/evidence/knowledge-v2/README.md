# Knowledge Workspace 2 — local validation

2026-12-23, Bun 1.5.0, Node 24.20.0, OpenCode 2.6.7. Base `1db1255`.

- `bun run typecheck`, `bun run check:package`, `bun test`, `bun pm pack --dry-run`. The full suite passed 1,616 tests, including 114 workspace tests.
- `node script/qa-flow-knowledge.mjs .iolaus/evidence/knowledge-v2/flow-local` and `node script/qa-homerepo-skill.mjs .iolaus/evidence/knowledge-v2/skills-local`. See the receipts for build hashes, isolated HOME/XDG, mock-provider boundaries, refusal scenarios and process cleanup.
- Organizing the two local vaults was a one-off operation. The shipped CLI does not move topics. Original backups stay in the respective Homes, not in this repo.
- `views.json`: pinned both open vaults by path, compared default and all seven `base:query` results to files, verified backlinks, zero `unresolved` and the actual Dataview query totals. `obsidian-check` matched task and plan indices. This tests the live index, not visual styling or external bookmarks. Neither a successful lint nor zero missing fields validates a note's current claims.
