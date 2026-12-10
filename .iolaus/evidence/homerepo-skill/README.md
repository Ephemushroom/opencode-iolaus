# Home Repo Skill Verification

Verified on OpenCode `v2.5.1` (`/opt/homebrew/bin/opencode`) against plugin SHA-256
`1399fc75f31e34f0daff5f592ae8d4c80bc2b8fc7cc246255f59d2b972c7276c`.

This run covers the Home Repo baseline/worktree routing guidance update across
`src/skills/homerepo.md` (SHA-256 `8a31aa943e80bf6d5d248d6244d0b1f52ee0bcb84f101f7aecec97625c1347c4`),
ambient Flow and native-contract Home Repo routing instructions (`src/prompts/sections/iolaus-flow-section.ts`,
`src/prompts/native-bindings.ts`), Atlas role contract (`src/roles/contract.ts`),
and `README.md` / `README.zh-CN.md`.

| Command | Result |
| --- | --- |
| `bun install --frozen-lockfile` | PASS |
| `bun run typecheck` | PASS |
| `bun run check:package` | PASS, build and `dist/{index,prompts,tui}.js` + docs allowlist intact |
| `bun test` | PASS, 1,091 tests across 52 files (280,830 assertions), 0 failures |
| `bun pm pack --dry-run` | PASS, 8 release files including `package.json` |
| Unpacked tarball `dist/prompts.js` import outside repo (no `node_modules`) | PASS (`UNPACK_IMPORT_PASS 15`), tarball & temp dir removed |
| `git diff --check` | PASS |
| `node script/qa-homerepo-skill.mjs .iolaus/evidence/homerepo-skill` | PASS, 8 checks, 0 errors, all 5 cleanup/isolation flags true; [receipt](receipt.json) |
| `node script/qa-prompt-lanes.mjs --compact .iolaus/evidence/homerepo-skill/prompt-lanes` | PASS, [174 assertions](prompt-lanes/assertions.json), 0 failures; host state unchanged, sandbox removed, mock closed |

The live skill driver verifies registry metadata (`autoinvoke: false`), complete
bundled content, absence from Sisyphus/Hephaestus ambient catalogs, automatic user
skill visibility, explicit attachment, project user override precedence, and
registration traces. Both live receipts match the final `dist/index.js` SHA-256.
Contract tests cover Step 1–4 baseline/WIP auditing, worktree tooling/tracking
proposals, `reference` + `directory` pairing, `HEAD` verification before `worktree: true`,
and ambient Flow/native-binding routing paragraphs.

HOME, XDG paths and `IOLAUS_HOME` were sandboxed. The skill receipt verifies database
paths, unchanged host configuration, terminated process groups and descendants,
closed mock server and deleted sandbox. Server passwords are redacted. Prompt-lane
evidence retains only its compact receipt and assertions.

These are real host sessions with a local mock provider, not a claim that an external
model followed the interactive bootstrap workflow. No external skills were installed.
The host applies project skill definitions after plugin transforms, so live QA proves
the later user override wins; unit tests separately cover skipping pre-existing IDs.
