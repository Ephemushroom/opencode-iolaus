# Milestone 2B Verification

Verified on 2026-12-08 in `iolaus/modular-refactor` with Bun 1.4.5 and OpenCode 2.4.6.

## Scope

- Rewrote the four legacy Atlas bodies around ticket execution, run ownership, human gates and authorized delivery, retaining GPT, Gemini and Opus 4.7 calibration.
- Rewrote GPT/Gemini Ultrawork around native Flow doctrine and retained their calibration tags. Corrected the default body's outdated claim that every run gets a review.
- Replaced dead tool names and workflow concepts in reachable prompt builders; removed runtime translation prose without changing routing or role enforcement.
- Expanded contract coverage to 18 model IDs across all 11 agents, 9 categories and 4 modes, both directly rendered and composed through host context: 432 raw plus 432 composed cases.
- Kept the public tool-category type unchanged; tool categorization no longer infers legacy prefixes or invents wildcard tool names.

## Automated and Library Checks

| Check | Observed result |
| --- | --- |
| `bun run typecheck` | Exit 0 |
| `bun run check:package` | PASS, all 15 public prompt exports and host-singleton external checks |
| `bun test` | 836 passed, 0 failed, 91,093 assertions across 42 files |
| Built prompt-library driver | Imported `dist/prompts.js`; rendered and native-bound all 432 model/surface combinations, with no forbidden references |
| `node --check` on both modified QA scripts | Exit 0 |
| `git diff --check` | Exit 0 |

The new absence checks failed on the old prompts before implementation. An initial overly broad `task`-call pattern also matched ordinary English with parentheses; it was narrowed to call syntax and an ordinary-English regression case was added. Hephaestus's live goal contract remains permitted only in its composed context.

Source sweeps found no forbidden references in `src/prompts/`. The remaining legacy MCP spellings in `tests/mcp.test.ts` are permission-resource checks, not dependencies on translation prose. Conditional browser-skill guidance remains conditional on an installed skill; no missing browser skill is mandated.

## Isolated Host QA

| Command | Result | Receipt |
| --- | --- | --- |
| `node script/qa-prompt-lanes.mjs .iolaus/evidence/modular-refactor/m2b-prompt-lanes-final --compact` | 173 checks passed | [Prompt receipt](m2b-prompt-lanes-final/receipt.json) |
| `node script/qa-ulw-tier-flags.mjs .iolaus/evidence/modular-refactor/m2b-ulw-tier-flags` | 16 checks passed | [Tier receipt](m2b-ulw-tier-flags/receipt.json) |
| `node script/qa-roles.mjs .iolaus/evidence/modular-refactor/m2b-roles-final` | 47 checks passed | [Role receipt](m2b-roles-final/receipt.json) |

The prompt matrix now includes all five Atlas bodies and GPT/Gemini Ultrawork. Roles QA exercised unbound Atlas refusal, authorized ticket edits, fresh ticket sessions, review and acceptance stages, goal continuation and tier denials. Tier QA includes explicit heavy/light/no-review options, false-positive task words and scheduled-child suppression.

All scripts used isolated HOME/XDG directories and loopback mock models against built `dist/`. Receipts confirm host-state isolation, sandbox removal and mock closure; role QA records server exit and cleanup, and tier QA confirms descendant processes exited. Prompt delivery is verified, not an external model's compliance or quality; Gemini-named cases use an OpenAI-compatible transport rather than native Gemini wire.

Two pre-existing QA assumptions were repaired after the first run: prompt QA expected an obsolete first-tool sentence, and role QA requested a reviewer without enabling review on the light-default template. Final reruns passed without runtime changes. Intermediate reports and verbose logs were moved outside the checkout; only compact final receipts are retained here.

## Build Identity and Boundaries

- `dist/index.js` SHA-256: `658d199e55cc8753fd4ddd995add0fa05c8f518bc177aeeca4e4f5437f25a5b1`
- `dist/prompts.js` SHA-256: `86f8cdeb6c83eba083ef97f227db31ffcc24f2af5c75b15b6ad52406a5f2116b`
- Prompt selection, `src/prompts/routing/`, `src/prompts/render.ts`, `src/plugin.ts`, `src/dag/controller.ts` and `src/tui/dialog.tsx` were unchanged.
- No push, merge, publishing or host database mutation was performed.
