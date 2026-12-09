# Home Repo Skill Verification

Verified on OpenCode v2.4.6 (`/opt/homebrew/bin/opencode`) against plugin SHA-256
`a897ae5f1c5a6df216f94663baa9b058008b44bae89486b2c2fc9983685a3a2b`.

This run covers the opt-in PostgreSQL DBA bootstrap addition. Frontend bootstrap
content remains byte-for-byte unchanged; generic agent/category prompts are untouched.

| Command | Result |
| --- | --- |
| `bun install --frozen-lockfile` | PASS |
| `bun run typecheck` | PASS |
| `bun run check:package` | PASS, build and six-file allowlist unchanged |
| `bun test tests/prompt-contract.test.ts tests/skills.test.ts tests/registration.test.ts` | PASS, 71 tests, 0 failures |
| `bun test` | PASS, 902 tests across 48 files, 0 failures |
| `bun pm pack --dry-run` | PASS, seven release files including package.json |
| `node --check script/qa-homerepo-skill.mjs` | PASS |
| `git diff --check` | PASS |
| `node script/qa-homerepo-skill.mjs .iolaus/evidence/homerepo-skill` | PASS, 8 checks, 0 errors, all 5 cleanup/isolation flags true; [receipt](receipt.json) |
| `node script/qa-prompt-lanes.mjs --compact .iolaus/evidence/homerepo-skill/prompt-lanes` | PASS, [174 assertions](prompt-lanes/assertions.json), 0 failures; host state unchanged, sandbox removed, mock closed |

The live skill driver verifies registry metadata, complete bundled content,
absence from Sisyphus/Hephaestus ambient catalogs, automatic user skill visibility,
explicit attachment, project user override precedence, and registration traces.
Both live receipts match the final build hash. Bundle isolation: PASS. Evaluating
the bundled `homerepo_default` string matched the complete source body; Home Repo
and PostgreSQL bootstrap markers are absent from `dist/prompts.js`. An initial
JSON-string comparison was replaced because the bundler uses single-quoted strings.
Contract tests cover PostgreSQL scope/approval gates, curated skills and exclusions,
Home-Repo-local installation, read-only MCP safeguards, and credential-free output.

HOME, XDG paths and IOLAUS_HOME were sandboxed. The skill receipt verifies database
paths, unchanged host configuration, terminated process groups and descendants,
closed mock server and deleted sandbox. Server passwords are redacted. Prompt-lane
evidence retains only its compact receipt and assertions; no duplicate run directory.

These are real host sessions with a local mock provider, not a claim that an external
model followed the interactive bootstrap workflow. No external skills were installed.
The host applies project skill definitions after plugin transforms, so live QA proves
the later user override wins; unit tests separately cover skipping pre-existing IDs.
