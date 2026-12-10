# Gemini Sisyphus Prompt Verification

## Scope

Standalone Gemini Sisyphus routing, removal of legacy overlays and forced English intent declarations, and internal scope gates for Gemini Atlas and Ultrawork. Shared identity, delegation metadata, category/skills and Flow sections remain authoritative. The optional shared Oracle section is omitted because it requires a pre-tool announcement; the standalone body covers consultation and dependent-work boundaries.

`AGENTS.md` was inspected and left unchanged: it contained no Gemini fallback or Sisyphus Gemini routing statement requiring correction. The routing baseline test was updated to expect the new builder. No commits, pushes or merges were made.

## Environment And Build

- OpenCode: `v2.5.1`.
- Bun: `1.4.5 (a7733435c)`.
- Final `dist/index.js` SHA-256: `7e937220ee1f5b75d2d025347d10d535575a676a3dd157c67698c5a9b051ac00`.
- Final `dist/prompts.js` SHA-256: `5de464fa74a1a6aae24751f13936b9d0a99934953b1023d8b19e7dc9e05f71ae`.
- Final `dist/tui.js` SHA-256: `f7c5dc1fdc687f6193f396f2d9add94b053c1cc4161fe9ecf3addb3cf94c5188`.
- The live audit receipt's build hash matches the final build after package dry-run.

## Verification

| Command or check | Observed result |
| --- | --- |
| `bun install --frozen-lockfile` | Exit 0; 299 packages installed |
| `bun run typecheck` | Exit 0 |
| `bun run check:package` | Exit 0; build and package contract PASS |
| `bun test tests/prompt-contract.test.ts tests/refactor-baseline.test.ts` | Exit 0; 78 passed, 0 failed |
| `bun test` | Exit 0; 1,175 passed, 0 failed across 56 files |
| `bun pm pack --dry-run` | Exit 0; eight package files, prepack checks PASS |
| `node --check script/qa-prompt-lanes.mjs` | Exit 0 |
| `git diff --check` | Exit 0 |
| Opus 5.5 replacement driver | All nine string replacement anchors matched exactly once, with Oracle advertised |
| Built `dist/prompts.js` import driver | All four Gemini IDs render the same native body; unknown-model fallback remains distinct; dead-tool and pre-tool-text negative checks pass |
| Out-of-repo `bun pm pack` tarball unpack & `dist/prompts.js` import | PASS without `node_modules` or workspace packages; Gemini Sisyphus, Opus 5.5 and Gemini Ultrawork verified; tarball and temp dir removed |

## Live OpenCode Audit

Command: `TMPDIR="$PWD/.iolaus/evidence" node script/qa-prompt-lanes.mjs .iolaus/evidence/gemini-sisyphus-prompt --compact`.

Exit 0: 179 assertions passed, zero failed. See [assertions.json](assertions.json) and [receipt.json](receipt.json).

Real OpenCode sessions used isolated HOME/XDG directories inside this worktree and a loopback mock. The new `audit-neon-owner` scenario delivered the Sisyphus owner prompt with native delegation tools, no retired enforcement overlay, no forced intent template and no dead-tool references. Existing owner, worker, planner, mode and identity scenarios also passed.

The receipt confirms host-state hashes unchanged, sandbox removed and mock server closed. Cleanup targets only QA-owned process groups. Neon uses an OpenAI-compatible Responses transport in this audit, not native Gemini wire. This proves prompt delivery and tool contracts, not Gemini behavior, quality, latency or function-call reliability against a real provider.

## Guidance Consulted

- [Google AI prompt design strategies](https://ai.google.dev/gemini-api/docs/prompting-strategies): concise structured instructions, native internal thinking, risk assessment, hypothesis testing and adaptation.
- [Google Cloud prompt health checklist](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/prompts/prompt-design-strategies): remove manipulation, redundancy and conflicting instructions.
- [Function calling pre-tool text warning](https://ai.google.dev/gemini-api/docs/function-calling#workarounds-for-pre-tool-text-requirements): avoid requiring text before tool calls.
- [Neon developer guide](https://docs.cloud.google.com/gemini/platform/models/guides/gemini-4-neon), [Hydrogen developer guide](https://docs.cloud.google.com/gemini/platform/models/guides/gemini-4-hydrogen), and [Carbon developer guide](https://docs.cloud.google.com/gemini/platform/models/guides/gemini-4-carbon): stable prefixes and orchestration context.
- [Carbon's five practical patterns](https://aistudio.google.com/learn/gemini-4-carbon-developer-guide): scope alignment, observable verification and specialist implementation tracks.

Context7 returned a monthly-quota error; official Google pages and official-domain search results supplied the documentation instead. No new provider API or runtime configuration was introduced.
