# Project turn continuity · OpenCode v2.7.0

Built with `bun run check:package`. All three isolated host runs used the `dist/index.js` hash in [host/receipt.json](host/receipt.json), temporary HOME/XDG directories and a loopback mock provider. Invoke each driver with a fresh output directory under `.iolaus/evidence/project-turn-continuity/`.

| Driver | Result |
| --- | --- |
| `node script/qa-projects.mjs` | 25 checks passed. Real shell and subagent results and an automatic compaction each permitted status and claim, rejected close and surfaced a stop instruction even when Code Mode dropped the denial. Host and mock stopped; sandbox removed. |
| `node script/qa-opencode-270.mjs` | 11 permission and host compatibility cases passed. |
| `node script/qa-join-270.mjs` | Shell, persistent, native child and cancellation cases passed; all cleanup checks passed. |

`bun test tests/projects.test.ts tests/plugin-bootstrap.test.ts` covers the combined checkpoint + pending child sequence, unmatched or repeated notifications, stale commands, repeated denials, fresh direct input and hook lifetime. The live compaction check covers an observed automatic checkpoint, not a plugin restart or an unobserved background summary. Without proof of the original turn, inspection stays available and writes require fresh user input.
