# Flow TUI Redesign QA

Run from `/Users/Bryan/Programme/Project/AI/opencode-iolaus-wt/iolaus-flow-tui-redesign` (branch `iolaus/flow-tui-redesign`). Live TUI checks used OpenCode `v2.4.3`, a loopback mock model, and isolated `HOME`, `XDG_*`, and `IOLAUS_HOME` sandboxes.

## Summary

| Check | Command | Verdict | Receipt |
| --- | --- | --- | --- |
| Unit and regression tests | `bun test` | PASS: 540 passed, 0 failed (4,092 assertions across 32 files) | — |
| Type check | `bun run typecheck` | PASS: 0 diagnostics | — |
| Build and package | `bun run check:package` | PASS: 93 active files, 6 package files | — |
| Reference integrity | `bun run check:reference` | PASS: 800 verified files | — |
| Whitespace check | `git diff --check` | PASS: clean | — |
| Light TUI | `IOLAUS_QA_THEME=light node script/qa-tui.mjs .iolaus/evidence/flow-tui-redesign/tui-light` | PASS: 64 captured states, breathing margins, graph-only entry, on-demand split/page details, Markdown tasks & questions, `t` tab switching, `×` & two-stage `Esc`, `o` session open, paging, live theme switch | [receipt](tui-light/receipt.json), [trace](tui-light/trace.ndjson) |
| Dark TUI | `IOLAUS_QA_THEME=dark node script/qa-tui.mjs .iolaus/evidence/flow-tui-redesign/tui-dark` | PASS: same 64 states in dark mode with live dark→light switch | [receipt](tui-dark/receipt.json), [trace](tui-dark/trace.ndjson) |
| Responsive TUI (dark) | `IOLAUS_QA_THEME=dark node script/qa-tui-responsive.mjs .iolaus/evidence/flow-tui-redesign/responsive-dark` | PASS: 14 checks (7-parallel wave, split vs 80-col page resize, Result & Task Markdown theme styling, PgDn/PgUp scroll, two-stage `Esc`, aligned 3-way fork/join) | [receipt](responsive-dark/receipt.json), [trace](responsive-dark/trace.ndjson) |

## Visual Screen Review

- **Top & bottom breathing room**: Both `DagDialog` ([02-dialog-while-running](tui-dark/02-dialog-while-running.txt), [03-dag-dialog](tui-dark/03-dag-dialog.txt), [03-dialog-narrow](tui-dark/03-dialog-narrow.txt)) and `DagListDialog` ([10-history-page-1](tui-light/10-history-page-1.txt)) cap height around ~80% of terminal rows, leaving 4–7 clear rows above and below the centered modal on 30- and 45-row terminals.
- **On-demand closable details**: Generic entry (`<leader>d`, list open, composer status click) opens a clean graph-only view with 44-col cards for single-column flows ([02-dialog-while-running](tui-dark/02-dialog-while-running.txt), [03-dag-dialog-graph](tui-dark/03-dag-dialog-graph.txt), [08-fork-join](responsive-dark/08-fork-join.txt)). Clicking a card or pressing `Enter` opens the side-by-side right split drawer at `>= 92` cols ([03-dag-dialog](tui-dark/03-dag-dialog.txt), [03-dag-dialog light](tui-light/03-dag-dialog.txt), [03-wide-short-details-last-selected](responsive-dark/03-wide-short-details-last-selected.txt)) and switches to a full-width page with `‹ Graph` on 80-col screens ([03-dialog-narrow](tui-dark/03-dialog-narrow.txt), [04-resize-narrow-short](responsive-dark/04-resize-narrow-short.txt)). Clicking a specific sidebar node opens directly to its details ([03-clicked-first-review](tui-dark/03-clicked-first-review.txt)). Clicking `× close`, pressing `d`, or the first `Esc` returns to the graph; the second `Esc` closes the dialog and restores the composer draft and cursor.
- **Markdown everywhere & Result/Task switching**: Task prompts ([02-dialog-while-running-details](tui-dark/02-dialog-while-running-details.txt), [05-task-markdown-tab](responsive-dark/05-task-markdown-tab.txt)), agent replies ([05-long-result-top](responsive-dark/05-long-result-top.txt)), agent questions ([07-question-dialog](tui-dark/07-question-dialog.txt)), and approval requests render through `<markdown>` with syntax markers concealed and identical theme-derived styles ([markdown-styles](responsive-dark/markdown-styles.json), [task-markdown-styles](responsive-dark/task-markdown-styles.json)). Pressing `t` toggles `[Result]` / `[Task]` in place while keeping the pinned metadata/action header visible ([03-clicked-first-review](tui-dark/03-clicked-first-review.txt) ↔ [03-clicked-first-review-task](tui-dark/03-clicked-first-review-task.txt)).
- **Actionability & fork/join**: Waiting gates and questions surface `a/r` and `i reply` right on the graph card and clickable action buttons in the detail drawer. Fork/join connectors align cleanly to every card centre ([08-fork-join](responsive-dark/08-fork-join.txt)).

## Isolation & Cleanup

- Every live receipt records `hostUnchanged: true`, `realDatabaseDigestChanged: false`, sandbox-only open DB files, `sandboxRemoved: true`, `mockClosed: true`, `tmuxStopped: true`, and zero surviving tracked processes.
- Post-run `ps` check confirmed no leftover `iolaus-tui-*` or `iolaus-responsive-*` processes or tmux sockets.
