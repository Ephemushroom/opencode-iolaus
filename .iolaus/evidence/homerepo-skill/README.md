# Home Repo Skill Verification

Verified on OpenCode v2.4.6 (`/opt/homebrew/bin/opencode`) against plugin SHA-256
`495b10b59d4b78edd7d0c4fcd8e46ad3dc2a58d9941376fbc23013dc7ccf956e`.

| Command | Result |
| --- | --- |
| `bun install --frozen-lockfile` | PASS |
| `bun run typecheck` | PASS |
| `bun run check:package` | PASS, build and six-file allowlist unchanged |
| `bun test` | PASS, 894 tests across 48 files |
| `bun pm pack --dry-run` | PASS, seven release files including package.json |
| `node --check script/qa-homerepo-skill.mjs` | PASS |
| `git diff --check` | PASS |
| `node script/qa-homerepo-skill.mjs .iolaus/evidence/homerepo-skill` | PASS, [receipt](receipt.json) |
| `node script/qa-prompt-lanes.mjs --compact .iolaus/evidence/homerepo-skill/prompt-lanes` | PASS, [174 assertions](prompt-lanes/assertions.json) |

The live skill driver verifies registry metadata, complete bundled content,
absence from Sisyphus/Hephaestus ambient catalogs, automatic user skill visibility,
explicit attachment, project user override precedence, and registration traces.
Both live receipts match the final build hash. A separate bundle inspection
confirmed the Home Repo body is in `dist/index.js`, not `dist/prompts.js`.

The initial full unit run exposed the bootstrap fixture's missing skill transform;
the fixture and registration-order expectation were updated, then all tests passed.
No production context filtering change was needed.

HOME, XDG paths and IOLAUS_HOME were sandboxed. The skill receipt verifies database
paths, unchanged host configuration, terminated process groups and descendants,
closed mock server and deleted sandbox. Server passwords are redacted. Prompt-lane
evidence retains only its compact receipt and assertions; no duplicate run directory.

These are real host sessions with a local mock provider, not a claim that an external
model followed the interactive bootstrap workflow. No external skills were installed.
The host applies project skill definitions after plugin transforms, so live QA proves
the later user override wins; unit tests separately cover skipping pre-existing IDs.
