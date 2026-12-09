# Default Review Reuse and Fenced Directory Handoff

Date: 2026-12-09. Host: `opencode v2.5.0`. Final verdict: PASS.

Latest verification after fixing the three Momus blockers is in [Blocker Fixes](blocker-fixes.md):
937 tests passed and all 16 live Flow QA checks passed. This supersedes the original
test counts and build hashes below. The historical evidence-tree `tmp/` directory
was removed; current test runs use the system `TMPDIR`, outside the repository.

## Decisions

- Persisted inferred edges are cleared before the first validation in `prepareStored`, then authored edges are validated, inference runs and the resolved graph is validated again. This permits amendments to replace dependencies without validating stale inferred edges.
- Scheduler-grown agent reviewers carry `review: true`, keeping loop-only reviewers eligible after inferred metadata is cleared. Explicit `sessionFrom: false` survives growth.
- Reuse inference leaves parallel fan-in and conflicting inferred borrowers fresh. Explicit strings retain priority. Reuse metadata remains outside fingerprints; amend invalidates source changes and descendants separately, and Atlas checks complete reuse chains.
- Handoffs persist `reserved` and `mutated` phases before touching the host. Transition guards block both old and new identities. After mutation begins, failures are nonretryable; recovery never replays moves or prompts. Cancellation of an unpublished reused session requires a successful identity check.
- Standard `/start-work` dual-axis reviewers remain unmarked and fresh, so `src/roles/startwork.ts` required no change. Added coverage confirms combined `--light` reviews infer only a terminal chain ticket.

## Verification Commands and Outputs

All commands exited 0. Test temporary directories stayed inside this worktree. `GIT_CEILING_DIRECTORIES` prevents temporary non-repositories from inheriting this worktree's Git identity.

```text
$ bun run typecheck
$ tsc --noEmit

$ bun run check:package
$ bun run build && bun run script/check-package.ts
$ bun run script/build.ts
Built prompt-only Iolaus plugin and prompt library.
{
  "packageFiles": [
    "dist/index.js",
    "dist/prompts.js",
    "dist/tui.js",
    "README.md",
    "LICENSE.md",
    "NOTICE.md"
  ],
  "entrypoints": {
    ".": "./dist/index.js",
    "./prompts": "./dist/prompts.js",
    "./tui": "./dist/tui.js"
  },
  "promptExports": [
    "AGENT_NAMES",
    "CATEGORY_NAMES",
    "MODE_NAMES",
    "PRIMARY_AGENTS",
    "agentID",
    "agentName",
    "categoryID",
    "categoryName",
    "explicitMode",
    "modeMarker",
    "renderAgent",
    "renderCategory",
    "renderMode",
    "bindNative",
    "resolveVariant"
  ],
  "hostSingletons": [
    "@opencode/plugin",
    "@opentui/core",
    "@opentui/solid",
    "solid-js",
    "effect"
  ],
  "verdict": "PASS"
}

$ TMPDIR="$PWD/.iolaus/evidence/review-session-reuse/tmp" GIT_CEILING_DIRECTORIES="$PWD/.iolaus/evidence/review-session-reuse/tmp" bun test
bun test v1.4.5 (a7733435c)

 934 pass
 0 fail
 96878 expect() calls
Ran 934 tests across 48 files. [60.76s]

$ node --check script/qa-flow-efficiency.mjs
$ node --check script/qa-tui.mjs
$ git diff --check
```

`bun pm pack --dry-run` also exited 0, reran the passing package check, and reported 7 files / 2.10MB unpacked. No tarball was created. There is no separate lint script in this package.

## Real Host QA

Commands used the same worktree-local `TMPDIR` and `GIT_CEILING_DIRECTORIES` environment shown above:

```text
node script/qa-flow-efficiency.mjs .iolaus/evidence/review-session-reuse/live-final
node script/qa-tui.mjs .iolaus/evidence/review-session-reuse/tui
```

- [API receipt](live-final/receipt.json): PASS, 13 assertions, 75 mock-provider requests, no errors. All QA processes and descendants stopped, mock server closed, sandbox removed, host configuration unchanged. Open database checks confirmed only sandbox-local host/plugin databases.
- [Directory move results](live-final/directory-moves.json) and [context](live-final/directory-moves-context.json): work, review and fix share `ses_da67aed1dffeHd50kt51HFLHXl`; move provenance records `repo-a -> project -> repo-a`. Three actual shell `pwd` calls report the corresponding working directories. The final session retains the expected question-denial permissions.
- [Planning isolation](live-final/planning-isolation.json): the non-planning reviewer receives a fresh session with `session_unavailable`, rather than inheriting the source's sticky planning role.
- Heavy and routine template agent reviews reuse; explicit fresh opts out. Custom loop work/review/fix/re-review uses one session, model switching and delta review. Budget fallback, repeated-blocker stop and claim-receipt nudge also pass.
- [TUI receipt](tui/receipt.json): PASS, real native TUI loaded and sandbox removed. [Captured details](tui/10-history-oldest-details.txt) line 16 displays `Session   reused from work · moved /repo-a → /home`. The driver also verified navigation, input restoration, native forms, theme switching and paged history.
- TUI evidence was compacted after verification: the final receipt, relevant text/ANSI capture, trace and icon receipt are retained; other screenshots and the raw tmux log were removed. API evidence retains its complete compact receipts.

## Build Hashes

```text
cce03b4d8cbc515ce553eaaa156117d97ad46b841244e613474191a03e5de62c  dist/index.js
396ec54524a376292b0039c65054b5fdc75d6ceb481925f923076d59c5aa774e  dist/prompts.js
a443e855fe8b5e520cac0331f53c828af9f982d81c3b7d8ebd90e3d6beb2c362  dist/tui.js
```

## Limitations and Earlier Diagnostics

The live driver uses a local mock OpenAI SSE provider with real OpenCode sessions and tools; it does not test external provider availability or cross-provider conversion. Context7 was quota-limited; official OpenCode server-plugin documentation and installed type definitions supplied the API contract.

An initial focused run found one existing prompt heading assertion; its wording was preserved. Early full runs exposed temporary-directory Git ancestry contamination and premature worktree resolution for non-reuse launches. Git discovery was fenced for the test environment, and target worktree resolution was restricted to actual handoffs. One early run also hit the existing 50ms gate timing assumption; no unrelated test was changed. The final full suite has zero failures.

No commits or pushes were made. No host database was modified by QA; only isolated sandbox databases were used. All task-owned temporary directories and QA processes were cleaned up.

## Changed File Manifest

Tracked source, tests, docs and drivers:

```text
AGENTS.md
docs/flow-efficiency-guide.md
script/qa-flow-efficiency.mjs
script/qa-tui.mjs
src/dag/controller.ts
src/dag/graph.ts
src/dag/loop.ts
src/dag/recovery.ts
src/dag/register-rpc.ts
src/dag/registry.ts
src/dag/rpc.ts
src/dag/runner.ts
src/dag/templates.ts
src/dag/tool.ts
src/dag/types.ts
src/plugin.ts
src/prompts/native-bindings.ts
src/prompts/sections/iolaus-flow-section.ts
src/tui/view.ts
tests/dag-view.test.ts
tests/flow-efficiency.test.ts
tests/prompt-contract.test.ts
tests/tui-view.test.ts
```

New evidence files, relative to this directory:

```text
README.md
live-final/assertions.json
live-final/budget-large.json
live-final/budget-small.json
live-final/directory-moves-context.json
live-final/directory-moves.json
live-final/fresh.json
live-final/heavy.json
live-final/host-state.json
live-final/light.json
live-final/planning-isolation.json
live-final/receipt-context.json
live-final/receipt.json
live-final/repeat.json
live-final/requests.ndjson
live-final/reuse-session.json
live-final/reuse.json
live-final/routine.json
live-final/server.log
live-final/session-receipts.json
live-final/trace.ndjson
tui/10-history-oldest-details.ansi
tui/10-history-oldest-details.txt
tui/model-icons-host.json
tui/receipt.json
tui/trace.ndjson
```
