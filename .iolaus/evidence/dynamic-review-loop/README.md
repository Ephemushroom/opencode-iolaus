# Dynamic Review Loop Verification

Verified on OpenCode 2.4.3 against this worktree's rebuilt `dist/`. All commands
below exited 0. No changes were made to the main checkout; no task commits or
pushes were performed.

## Checks

| Command | Result |
| --- | --- |
| `bun test tests/dag-templates.test.ts tests/dag-communication.test.ts tests/dag-view.test.ts tests/tui-view.test.ts` | 138 passed, 0 failed, 1088 assertions |
| `bun test` (final rerun) | 578 passed, 0 skipped, 0 failed; 32 files, 4382 assertions |
| `bun run typecheck` | Passed |
| `bun run check:package` | Build passed; 93 active-source hashes and 6 package files verified |
| `bun run check:reference` | 800 immutable reference files verified |
| `node --check script/qa-dynamic-loop.mjs` | Passed |
| `node --check script/qa-live.mjs` | Passed |
| `git diff --check` | Passed |

Unit coverage includes gate and gateless exhaustion, ordered exhaustion/failure
events, create/amend/template caps, SQLite recovery and retry with a legacy
four-round cap, explicit work/review retries that shrink stale rounds, sibling
execution failure without exhaustion, a single waking rethink notice and its
legacy fallback, all five templates' reviewer kinds, grown agent/judge reviews,
typed tool schemas, and failed versus historical-completed TUI summaries.
Continuation coverage includes held gates, inherited reviewer routing, upstream-only
history, ID collisions, last-line decisions (STOP wins, missing tokens fail closed),
round-three guidance, PASS and hard FAIL, identical-definition amend, and explicit
work/review/round-two/judge retries after either judge STOP or final-round exhaustion.
Judges are excluded from review classification and the TUI reports failed review 2/3.

## Real Host QA

| Command | Receipt |
| --- | --- |
| `node script/qa-dynamic-loop.mjs .iolaus/evidence/dynamic-review-loop/live` | [PASS: 8 checks, 58 mock requests](live/receipt.json) |
| `node script/qa-live.mjs .iolaus/evidence/dynamic-review-loop/continuation-live` | [PASS: all 31 checks](continuation-live/receipt.json) |
| `IOLAUS_QA_ONLY=ultrawork-dag,ultrawork-gateless node script/qa-live.mjs .iolaus/evidence/dynamic-review-loop/continuation-final` | [PASS: final rebuild, 5 checks, 26 mock requests](continuation-final/receipt.json) |
| `node script/qa-tui.mjs .iolaus/evidence/dynamic-review-loop/continuation-tui` | [PASS: native TUI loaded, 56 screens, 46 mock requests](continuation-tui/receipt.json) |

Prior implementation receipts are retained in `flow-communication/` (15 checks)
and `tui/` (56 recorded screens); they are not substituted for the continuation QA.

The dynamic-loop driver created a hand-authored two-node loop, observed exactly
one growth after FAIL, and completed after the second review passed. Both agent
reviews actually called the host `read` tool on a fixture. The `goal-review`
template with `reviewKind: "agent"` created a real `ses_` reviewer child with
verified Flow metadata, not a `judge:` execution.

Four-round definitions and template iterations were rejected before a run was
stored. The host's typed-schema error is `Expected a value less than or equal
to 3`; controller/template unit tests verify the `integer from 1 to 3` errors.

The two-round all-FAIL run ended `failed` even though every node completed.
Its trace records `iolaus.dag.loop.exhausted` followed by
`iolaus.dag.run.failed`, without `run.completed`. Exactly one terminal notice
was delivered and consumed by the owner model. It names `review1`, the two-round
limit, and tells the owner to stop patching, avoid another fix loop, diagnose
non-convergence, and present root cause and alternatives to the user.

The three-round STOP scenario completed `review-judge` as a `judge:` execution,
not a child session or a review round. It failed at 2/3 without growing `work2`
or `review2`. The CONTINUE scenario delivered both prior rounds to the judge and
its focused guidance to `work2`; final `review2` FAIL terminated at 3/3 without
a fourth round or second judge. Both produced exactly one waking rethink notice.
Committed database event payloads verify `stopReason`, review/judge IDs and round
counts; traces verify `loop.exhausted` followed by `run.failed`.

The full live harness passed, and the two affected ultrawork scenarios passed
again against the final rebuild. Both observed `review-judge` before `work2`,
judge guidance in the final fix, and a final PASS (gate approval or gateless
completion). The first dynamic QA attempt found a harness-only mistake: trace
records omit event payloads. The driver now reads those from the sandbox SQLite
database in read-only mode; the rerun passed all eight checks.

The communication regression covers working hold, user interruption, normal
completion/failure wakes, quiet cancellation, gates, questions/replies, reload,
compaction, permissions and cross-worktree ownership. The TUI run uses its
default light mode and switches to dark during the test. It checks real tmux
keyboard/mouse interactions, review displays, input restoration, questions,
forms and paginated history. The exact new exhaustion summary is covered by
unit tests; the TUI regression is not a new exhaustion screenshot scenario.

All runs used isolated HOME/XDG/IOLAUS_HOME directories and local mock models.
Receipts verify that opened host/plugin databases were sandbox-local and real
host configuration was unchanged. Server process groups were gone, tmux was
stopped, mock servers were closed and sandbox directories were removed.
The final process-table check found zero leftover sandbox processes.
The new TUI receipt records a changed real database digest while the existing
host remained active; its database-user PID was unchanged and every QA database
handle was sandbox-local. Real configuration hashes were unchanged. No sandbox
OpenCode process opened the live host database; the QA drivers only read host
state for their isolation checks.

Detailed artifacts: [run snapshots](live/runs.json), [committed events](live/events.json), [delivered notices](live/notices.json),
[model/tool observations](live/requests.json), [dynamic trace](live/trace.ndjson),
[communication trace](flow-communication/trace.ndjson), and final TUI `.txt`/`.ansi`
captures under `continuation-tui/`.
