# Project tool access · OpenCode v2.7.0

Built with `bun run check:package`. The isolated host drivers used temporary HOME/XDG directories and loopback mock providers. Their plugin hashes match [the Projects receipt](final/receipt.json). Re-run each with a fresh output directory under `.iolaus/evidence/project-tool-access/`.

| Driver | Result |
| --- | --- |
| `node script/qa-projects.mjs` | 25 checks. After real shell and child reports and automatic compaction, inspect and claim succeeded. Closing with a writer returned `TARGET_BUSY`, then escalated on the third identical failure. Release and changes to shared focus still succeeded. Server, mock and sandbox cleaned up. |
| `node script/qa-opencode-270.mjs` | 11 permission and host compatibility cases passed. |
| `node script/qa-join-270.mjs` | Shell, persistent, native child and cancellation cases passed; all cleanup checks passed. |
| `node script/qa-flow-communication.mjs` | 20 checks passed; sandbox, process and mock cleanup verified. |

`bun test tests/project*.test.ts tests/plugin-bootstrap.test.ts` exercises the tool entry points without fetching session history, negative caller and permission cases, text command provenance and deduplication, revision recovery and independent writes after an error. The repeat guard reports an error, not a session interruption.
