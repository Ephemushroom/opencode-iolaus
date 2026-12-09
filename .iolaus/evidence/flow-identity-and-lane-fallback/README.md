# Flow Identity And Lane Fallback

Final verdict: PASS. Implemented on `iolaus/flow-identity-and-lane-fallback`; no commit or push.

## Verification

| Command | Result |
| --- | --- |
| `bun run typecheck` | PASS |
| `bun run check:package` | PASS, including build and singleton/package checks |
| `bun test` | 1,064 passed, zero failures, 280,651 assertions across 52 files |
| `bun pm pack --dry-run` | PASS, seven package files |
| `node --check script/qa-borrows.mjs` | PASS |
| `node --check script/qa-tui.mjs` | PASS |
| `git diff -- src/dag/fingerprint.ts` | Empty; fingerprint implementation unchanged |
| `git diff --check` | PASS |

## Runtime Evidence

All drivers ran the final build on OpenCode **2.5.0** with isolated HOME/XDG/IOLAUS_HOME, local mock providers and QA-owned sessions. User configuration hashes and sandbox cleanup are recorded in the receipts. Final build hashes match `borrows-final/receipt.json`.

- `node script/qa-borrows.mjs .iolaus/evidence/flow-identity-and-lane-fallback/borrows-final`: 17 checks passed. Real host model changes demonstrate explicit-model drift retrying in a different session with `modelFromLane`/`laneOnly`, and lane-only drift completing in the original session. A real child Code Mode `session.move` call is refused without changing its directory. Existing pinned-provider-error, fallback, escalation, worktree, state, compaction and delivery checks pass.
- `node script/qa-flow-steering.mjs .iolaus/evidence/flow-identity-and-lane-fallback/steering`: all 37 checks passed, including identity drift, admission/receipt fences, retries, cancellation and recovery. Receipt confirms sandbox removed, process gone and mock closed.
- `node script/qa-tui.mjs .iolaus/evidence/flow-identity-and-lane-fallback/tui`: PASS. Native TUI loaded, history flows authored using the quick lane's configured fallback chain, and sandbox removed.
- `node script/qa-flow-communication.mjs .iolaus/evidence/flow-identity-and-lane-fallback/communication`: 18/18 checks passed.
- `node script/qa-flow-efficiency.mjs .iolaus/evidence/flow-identity-and-lane-fallback/efficiency`: 16/16 checks passed.
- `node script/qa-owner-rescue.mjs .iolaus/evidence/flow-identity-and-lane-fallback/rescue`: 4/4 checks passed.

Pre-prompt model drift is tested deterministically through the real runner/controller with an in-memory host fixture. Both pre-prompt and finish-time drift complete on a fresh lane session; agent/token/directory drift, ambiguous admission and cancellation failure do not replay. Additional unit coverage preserves steering, answered-question and rescue exclusions, explicit retry restoration, loop fix-model identity, schema rejection, dry-run round-trip and the directory-drift stop contract.

## Host Boundary Observation

OpenCode 2.5.0 normalizes Code Mode input by discarding unknown node fields before plugin dispatch. Consequently an authored `fallbackModels` does not reach the strict Iolaus parser in this host. Unit tests prove raw schema/start/amend/compiler rejection; the live test proves a supplied `openai/unauthorized` fallback cannot override the configured lane chain. It is not a supported authoring field.

The initial `borrows/receipt.json` and assertions retain the first QA expectation failure: the test expected the host to forward the unknown field for rejection. Its shared `QA_NEVER` marker also tripped the later outside-directory assertion. The corrected driver uses an independent marker and verifies configured-chain integrity at the host boundary; the final run passes all checks. No production code was relaxed to accommodate that observation.

## Build Hashes (SHA-256)

```text
a05b992f45226316b5ef66ded1ae54b7eeacbc4ee79e41361dc4d62152f4bcb9  dist/index.js
23231f48e2d37160e7a5c5d1b4fba3e63139e961d89dc19646f1de36c9f03e60  dist/prompts.js
25c4fc63958379f270b825e1f85ba08d9e15abb535aa05c5602290e583c1ae54  dist/tui.js
```

Large steering request transcripts, the TUI tmux transport log and redundant first-run traces were removed after inspection. Compact receipts, targeted before/after identity records, final traces and TUI captures remain.
