# Momus Blocker Fixes

Date: 2026-12-09. All three blocking findings addressed in the existing worktree.

## Changes

- `src/dag/loop.ts`: grown agent reviewers only reuse agent executors. Judge executors leave reuse unset and clear inferred metadata; explicit `false` remains an opt-out.
- `src/dag/frontier.ts`: growth refreshes `sessionFrom` and `sessionFromInferred` on pending/retry records even when fingerprints are unchanged. Other execution fields and already-started/completed records are preserved.
- `tests/flow-efficiency.test.ts`: added three controller-level cases covering judge executor growth with default/fresh review modes and concurrent side-review/fix launches after inference suppression.
- Removed `.iolaus/evidence/review-session-reuse/tmp/`, including the stray dylib, SQLite files and compile cache (8.3 MB on disk).

## Regression Signal

Before the fixes, `bun test tests/flow-efficiency.test.ts --test-name-pattern 'loop growth'`
exited 1: 1 pass, 2 fail, 85 filtered out. The default judge-work loop failed
instead of completing, and the side-review record retained `sessionFrom: "review"`
after the planned graph suppressed it. Both paths now pass in the full suite.

## Requested Verification

Commands were run from the worktree root. Each exited 0. Test commands inherited
the system `TMPDIR=/var/folders/cy/qc1d9pgd1hq599hhhw_z2l2w0000gn/T/`, outside the
repository; no evidence-tree temporary directory was used for Bun tests.

| Command | Exact Result |
| --- | --- |
| `bun run typecheck` | `$ tsc --noEmit`; no diagnostics |
| `bun run check:package` | `Built prompt-only Iolaus plugin and prompt library.`; `"verdict": "PASS"` |
| `bun test` | `937 pass`, `0 fail`, `96901 expect() calls`; `Ran 937 tests across 48 files. [60.81s]` |
| `node script/qa-flow-efficiency.mjs .iolaus/evidence/review-session-reuse/flow-efficiency` | `"verdict": "PASS"`; OpenCode v2.5.0; 16 passing checks, 96 requests, `"errors": []` |

`git diff --check` also exited 0. This package has no separate lint script.

Final `dist/index.js` SHA-256, recorded by the live driver:
`a060375a56f562584a62298cab71357ab808f72a9cffe34e7fdf32e026927bfb`.

## Live QA and Isolation

[Live receipt](flow-efficiency/receipt.json) verifies same-session defaults and fresh
opt-outs, budget fallback, loop growth, model switching, directory moves with real
`pwd` and Bun test calls, planning isolation, repeated-blocker stopping and claim receipts.
The driver uses real OpenCode sessions/tools with a local mock provider; it does not
verify external model availability or interactive TUI rendering.

All cleanup flags are true: `processGone`, `descendantsGone`, `mockClosed`,
`sandboxRemoved`, `hostConfigUnchanged`. Start/end checks found only sandbox-local
databases opened by QA processes. Read-only before/after hashes observed changes
to the active user's two WAL files; main databases and configuration hashes were
unchanged. See [host state](flow-efficiency/host-state.json); no claim of globally
unchanged WAL state is made.

No commits or pushes were made. Nonblocking review observations were left outside
this targeted fix.
