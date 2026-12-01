# Flow List And Review Status QA

Run from the repository root. `E=.iolaus/evidence/flow-list-review-status`; `TMPDIR` was set to `$PWD/.iolaus` for Bun tests and live checks. Live checks used OpenCode v2.4.3, a loopback mock model, and isolated HOME, XDG, and IOLAUS_HOME. The evidence directories must not exist before the TUI scripts run.

## Review Fix

These receipts supersede the matching unit, type, package, reference and live entries under **Earlier Checks**.

| Check | Command | Verdict | Receipt |
| --- | --- | --- | --- |
| Unit and regression tests | `bun test` | PASS: 512 passed, 0 failed | [bun-test-fix.log](bun-test-fix.log) |
| Type check | `bun run typecheck` | PASS: no diagnostics | [typecheck-fix.log](typecheck-fix.log) |
| Build and package | `bun run check:package` | PASS: 93 active files | [check-package-fix.log](check-package-fix.log) |
| Reference integrity | `bun run check:reference` | PASS: 800 files | [check-reference-fix.log](check-reference-fix.log) |
| Light TUI | `IOLAUS_QA_THEME=light node script/qa-tui.mjs "$E/tui-light-fix"` | PASS: three history pages, review transitions, captured heading colour and earlier interactions | [receipt](tui-light-fix/receipt.json), [trace](tui-light-fix/trace.ndjson) |
| Dark TUI | `IOLAUS_QA_THEME=dark node script/qa-tui.mjs "$E/tui-dark-fix"` | PASS: same coverage in dark mode, including the live theme switch | [receipt](tui-dark-fix/receipt.json), [trace](tui-dark-fix/trace.ndjson) |
| Responsive TUI | `node script/qa-tui-responsive.mjs "$E/tui-responsive-fix"` | PASS: 12 checks | [receipt](tui-responsive-fix/receipt.json), [fork/join capture](tui-responsive-fix/08-fork-join.txt) |
| Flow communication | `node script/qa-flow-communication.mjs "$E/flow-communication-fix"` | PASS: 13 checks | [receipt](flow-communication-fix/receipt.json), [output](flow-communication-fix.log) |

## Final Round

Supersedes every matching entry below.

| Check | Command | Verdict | Receipt |
| --- | --- | --- | --- |
| Unit and regression tests | `bun test` | PASS: 537 passed, 2 skipped, 0 failed | [bun-test-fix6.log](bun-test-fix6.log) |
| Type check | `bun run typecheck` | PASS: no diagnostics | [typecheck-fix6.log](typecheck-fix6.log) |
| Build and package | `bun run check:package` | PASS | [check-package-fix6.log](check-package-fix6.log) |
| Reference integrity | `bun run check:reference` | PASS | [check-reference-fix6.log](check-reference-fix6.log) |
| Light TUI | `IOLAUS_QA_THEME=light node script/qa-tui.mjs "$E/tui-light-fix6"` | PASS | [receipt](tui-light-fix6/receipt.json) |
| Dark TUI | `IOLAUS_QA_THEME=dark node script/qa-tui.mjs "$E/tui-dark-fix6"` | PASS | [receipt](tui-dark-fix6/receipt.json) |
| Loops, live | `IOLAUS_QA_ONLY=ultrawork-gateless,ultrawork-dag,template node script/qa-live.mjs "$E/live-loops-6"` | PASS | [receipt](live-loops-6/receipt.json) |
| Flow communication | `node script/qa-flow-communication.mjs "$E/hold-move-2"` | PASS: 15 checks, including the moved owner | [receipt](hold-move-2/receipt.json), [trace](hold-move-2/trace.ndjson) |
| Flow steering | `node script/qa-flow-steering.mjs "$E/hold-steering-6"` | PASS: 37 checks | [receipt](hold-steering-6/receipt.json) |
| Owner rescue | `node script/qa-owner-rescue.mjs "$E/hold-rescue-6"` | PASS: 3 checks | [receipt](hold-rescue-6/receipt.json) |

- **Moved owner.** The communication run moves a held owner to another worktree, sends it a message, and asserts it answers, is held again, reports working while its flow runs in the original location, and goes idle when that flow settles. `hold-move-1` failed on the QA's own hold count, read after the hold had already happened.
- **Missed delivery events.** Covered by unit tests in `tests/flow-hold.test.ts`: an inbox item still on record at an idle boundary is dropped when it already ended a hold or when the session's messages show it delivered. Not exercised live, because the host cannot be made to drop an event.
- **Earlier in this round:** a gate skipped when a sibling settled alongside a failing review; retry of a stored review drops the round grown from it by how it was grown; the review summary follows the review furthest downstream.
- **Review status.** The last independent review (third round) returned FAIL on three items. All three are fixed above with regression tests; no review was run after these fixes.

## Newest-Review Scheduling And Working Hold

Third round. It supersedes the unit, type, package, reference, TUI, gateless and communication entries under **Scheduling Fix**.

| Check | Command | Verdict | Receipt |
| --- | --- | --- | --- |
| Unit and regression tests | `bun test` | PASS: 529 passed, 2 skipped, 0 failed | [bun-test-fix4.log](bun-test-fix4.log) |
| Type check | `bun run typecheck` | PASS: no diagnostics | [typecheck-fix4.log](typecheck-fix4.log) |
| Build and package | `bun run check:package` | PASS | [check-package-fix4.log](check-package-fix4.log) |
| Reference integrity | `bun run check:reference` | PASS | [check-reference-fix4.log](check-reference-fix4.log) |
| Light TUI | `IOLAUS_QA_THEME=light node script/qa-tui.mjs "$E/tui-light-fix4"` | PASS | [receipt](tui-light-fix4/receipt.json), [trace](tui-light-fix4/trace.ndjson) |
| Dark TUI | `IOLAUS_QA_THEME=dark node script/qa-tui.mjs "$E/tui-dark-fix4"` | PASS | [receipt](tui-dark-fix4/receipt.json), [trace](tui-dark-fix4/trace.ndjson) |
| Loops, live | `IOLAUS_QA_ONLY=ultrawork-gateless,ultrawork-dag,template node script/qa-live.mjs "$E/live-gateless-4"` | PASS: gated plan-review, gated ultrawork and gateless ultrawork | [receipt](live-gateless-4/receipt.json) |
| Flow communication | `node script/qa-flow-communication.mjs "$E/flow-communication-fix4"` | PASS: 14 checks, including the working hold | [receipt](flow-communication-fix4/receipt.json), [trace](flow-communication-fix4/trace.ndjson) |
| Flow steering | `node script/qa-flow-steering.mjs "$E/hold-steering-3"` | PASS: 37 checks | [receipt](hold-steering-3/receipt.json), [trace](hold-steering-3/trace.ndjson) |
| Owner rescue | `node script/qa-owner-rescue.mjs "$E/hold-rescue-1"` | PASS: 3 checks | [receipt](hold-rescue-1/receipt.json) |

- **Working hold.** The communication run asserts, against the host's own session record, that the owner reports working (`time.busy > time.idle`) while its flow runs and that the host's session wait does not return; that a user message sent meanwhile is answered and the hold resumes (`iolaus.flow.released` reason `input`, then a second `iolaus.flow.hold`) with the flow still running; and that the owner goes idle once the flow settled and was reported (reason `settled`).
- **Probes kept as history.** `hold-probe-1` to `hold-probe-4` failed and show what the hold had to learn: QA helpers that waited for an idle owner after `create` (probe 1), and a location the host could not unload while a held session was still executing (probes 2 to 4), fixed by releasing holds on `location.shutdown`. `hold-probe-5` is the first passing run. `hold-steering-1` and `hold-steering-2` failed on the same QA assumption and on a receipt matcher that read an earlier command's output from history.
- **Scheduling.** Unit tests drive each case through settlement: a stored `review02` no longer outranks the round grown to answer it; a failing review downstream of a passing one is repaired wherever it stands in the node list, and growth takes a free id; a growth refused for an earlier generation leaves the amended run alone; a stored grown loop that validation would refuse reruns on retry without growing.

## Scheduling Fix

Second round after the review: review nodes are identified structurally, a malformed stored loop cannot break settlement or display, the scheduler keeps the released round reading, and a loop whose review ends the graph grows its round instead of completing.

| Check | Command | Verdict | Receipt |
| --- | --- | --- | --- |
| Unit and regression tests | `bun test` | PASS: 522 passed, 2 skipped, 0 failed | [bun-test-fix3.log](bun-test-fix3.log) |
| Type check | `bun run typecheck` | PASS: no diagnostics | [typecheck-fix3.log](typecheck-fix3.log) |
| Build and package | `bun run check:package` | PASS: 93 active files | [check-package-fix2.log](check-package-fix2.log) |
| Reference integrity | `bun run check:reference` | PASS: 800 files | [check-reference-fix2.log](check-reference-fix2.log) |
| Light TUI (regression) | `IOLAUS_QA_THEME=light node script/qa-tui.mjs "$E/tui-light-fix3"` | PASS: paging, review states, draft restoration | [receipt](tui-light-fix3/receipt.json), [trace](tui-light-fix3/trace.ndjson) |
| Dark TUI (regression) | `IOLAUS_QA_THEME=dark node script/qa-tui.mjs "$E/tui-dark-fix3"` | PASS: the same paths in dark mode | [receipt](tui-dark-fix3/receipt.json), [trace](tui-dark-fix3/trace.ndjson) |
| Gateless loop, live | `IOLAUS_QA_ONLY=ultrawork-gateless node script/qa-live.mjs "$E/live-gateless-3"` | PASS: `work`/`review` → `work1`/`review1` → `work2`/`review2`, two growths, one completion at generation 3 | [receipt](live-gateless-3/receipt.json), [trace](live-gateless-3/ultrawork-gateless-trace.ndjson) |

- The gateless scenario is a real OpenCode session with a mock model and `gate: false`; its reviewer fails rounds 0 and 1 and passes at round 2. The [first attempt](live-gateless/assertions.json) failed only because the QA reused the gated scenario's accept-gate assertion; its trace already showed both growths and a single `run.completed` at generation 3.
- The unit suite covers the review's three blockers: a malformed stored loop neither throws nor grows (each malformed field tested on its own); `review01` still schedules as a round while the view numbers canonical rounds only, and a grown `review1` that ties with it wins the tie by definition order so the run completes; a refused growth fails the run instead of leaving it running; an agent reviewer marked `review: true` (hyperplan at `gate: false`) reports the verdict it returned.

- The sandbox store seeded 501 completed runs for the live owner. The [sidebar](tui-light-fix/10-sidebar-full-total.txt) shows 508 total and one shortcut. The list shows [200/508](tui-light-fix/10-history-page-1.txt), then [400/508](tui-light-fix/10-history-page-2.txt) after `m`, then [508/508](tui-light-fix/10-history-page-3.txt) after clicking [the older row](tui-light-fix/10-history-before-click.txt), without moving the selected row on screen. The [oldest details](tui-light-fix/10-history-oldest-details.txt) show the stored task; the [returned list](tui-light-fix/10-history-restored.txt) selects that same run ([dark](tui-dark-fix/10-history-restored.txt)).
- The held judge's graph card displays `Reviewing #1` ([light](tui-light-fix/02-graph-reviewing.txt), [dark](tui-dark-fix/02-graph-reviewing.txt)). The result quotes `VERDICT: PASS` and ends with `VERDICT: FAIL`, displayed under `Review failed #1` ([light](tui-light-fix/03-first-review-reply.txt), [dark](tui-dark-fix/03-first-review-reply.txt)); `loop.grown` and the start of `plan1` follow in both traces.
- The receipts record RGB `(16,16,16)` on light and `(255,255,255)` on dark, including the in-session switch, from the heading cells in the ANSI captures only. The [first light attempt](tui-light-fix-attempt1/failure.txt) stopped because the new reply assertion did not scroll the details pane far enough to show the final line; the passing run checks that line after `PgDn`.
- Post-run checks found no QA sandbox directories, tmux sockets or matching processes. The receipts record sandbox-only open databases and unchanged host configuration hashes.

## Earlier Checks

| Check | Command | Verdict | Receipt |
| --- | --- | --- | --- |
| Unit and regression tests | `bun test` | PASS: 501 passed, 2 skipped, 0 failed | [bun-test.log](bun-test.log) |
| Type check | `bun run typecheck` | PASS: no diagnostics | [typecheck.log](typecheck.log) |
| Build and package | `bun run check:package` | PASS: 93 active files | [check-package.log](check-package.log) |
| Reference integrity | `bun run check:reference` | PASS: 800 files | [check-reference.log](check-reference.log) |
| Light TUI | `IOLAUS_QA_THEME=light node script/qa-tui.mjs "$E/tui-light"` | PASS: both dialog levels, seven history entries, review rounds, keyboard/mouse and draft restoration | [receipt](tui-light/receipt.json), [trace](tui-light/trace.ndjson) |
| Dark TUI | `IOLAUS_QA_THEME=dark node script/qa-tui.mjs "$E/tui-dark"` | PASS: same interactions and live theme switch | [receipt](tui-dark/receipt.json), [trace](tui-dark/trace.ndjson) |
| Responsive TUI | `node script/qa-tui-responsive.mjs "$E/tui-responsive"` | PASS: 12 checks including resizing, scrolling, Markdown, and aligned fork/join | [receipt](tui-responsive/receipt.json) |
| Flow communication | `node script/qa-flow-communication.mjs "$E/flow-communication"` | PASS: 13 checks including host prompts and reply recovery | [receipt](flow-communication/receipt.json), [output](flow-communication.log) |

Screen review: the [sidebar](tui-light/09-sidebar-history.txt) has one `ctrl+x d` hint; the [list](tui-light/09-list-from-footer.txt) shows six Flows and one Calls batch. The [running header](tui-light/02-dialog-while-running.txt) and [node details](tui-light/09-details-from-list.txt) show models, current activity, task, and fallback. Review [FAIL #1](tui-light/03-first-review-failed.txt) and [PASS #2](tui-dark/03-dag-dialog.txt) remain distinct in the graph. The [100-column list](tui-dark/09-narrow-list.txt) keeps the selected row, review summary and navigation visible; [Esc](tui-dark/09-escape-to-draft.txt) restores the original cursor. The [fork/join capture](tui-responsive/08-fork-join.txt) shows the connectors meeting the card centres.

Post-run filesystem and process checks found no QA sandboxes, tmux sockets, or matching processes. The TUI receipts record sandbox-only open database paths and unchanged host configuration hashes.

The historical [RPC receipt](rpc-receipt.json) covers the former 500-run cap and older-run lookup, ownership isolation, and fallback metadata. The review-fix tests and live receipts verify the replacement cursor paging.
