# H2 / C3 Final-Build TUI QA

Verdict: **PASS**. Verified on 2026-12-09 with real OpenCode v2.4.6 standalone
TUI sessions, tmux, and Bun 1.4.5. Model responses were supplied by local mock
HTTP servers; rendering, keyboard/mouse input, plugin reloads and databases were real.
No commits or pushes. No production source changes were needed during this QA pass.

## Build And Checks

The final source was rebuilt by `bun run check:package` (which runs
`bun run build`) and again by the pack preflight. Hashes were recorded before
the live suites and verified unchanged afterward by [audit.mjs](audit.mjs).
Recovery reloads modify a sandbox copy of `dist/index.js`, never this build.

```text
495b10b59d4b78edd7d0c4fcd8e46ad3dc2a58d9941376fbc23013dc7ccf956e  dist/index.js
7e0fc5fbe6a39834e77c53b470da491ce05cc1863c176f07582ec0854962e8eb  dist/tui.js
fc6c62caa93ebc6ad73e9fcb9fd80c30b8746fc4deb13d365a93fbc2f4d2fe77  dist/prompts.js
```

| Command | Result |
| --- | --- |
| `bun run typecheck` | Exit 0 |
| `bun run check:package` | Exit 0; build and package PASS |
| `bun test` | Exit 0; 900 pass, 0 fail, 94,719 assertions |
| `bun pm pack --dry-run` | Exit 0; seven expected package files |
| `node --check script/qa-home-repo.mjs` | Exit 0 |
| `node --check script/qa-dag-recover.mjs` | Exit 0 |
| `node --check .iolaus/evidence/tui-header-composer-polish/audit.mjs` | Exit 0 |
| `git diff --check` | Exit 0 |
| Native `run-chrome-render.tsx` fixture | PASS; light/dark, narrow widths, Calls and title-first activity |
| `node .iolaus/evidence/tui-header-composer-polish/audit.mjs` | PASS; 258 text captures inventoried and checked |

Logs are beside this index. [screen-audit.json](screen-audit.json) records every
capture, H2/C3 excerpts, ANSI color samples and final hashes. Text screens were
visually inspected, including unique frame deltas; live driver assertions cover
layout, interactions, contrast, styled tabs/actions and scroll restoration.

## Live Commands And Receipts

Run from the worktree root; `E=.iolaus/evidence/tui-header-composer-polish` below.
Each driver requires a new destination directory.

| Command | Receipt |
| --- | --- |
| `IOLAUS_QA_THEME=dark node script/qa-tui.mjs "$E/qa-tui-dark"` | [PASS](qa-tui-dark/receipt.json), 106 text captures |
| `IOLAUS_QA_THEME=light node script/qa-tui.mjs "$E/qa-tui-light"` | [PASS](qa-tui-light/receipt.json), 106 text captures |
| `node script/qa-tui-responsive.mjs "$E/qa-tui-responsive"` | [PASS](qa-tui-responsive/receipt.json), 30 text captures |
| `node script/qa-home-repo.mjs "$E/qa-home-repo"` | [PASS](qa-home-repo/receipt.json), 9 text captures |
| `TMPDIR="$PWD/$E" node script/qa-dag-recover.mjs "$E/qa-dag-recover"` | [PASS](qa-dag-recover/receipt.json), 7 text/ANSI captures |

Supplemental renderer command:
`IOLAUS_QA_CHROME_EVIDENCE="$PWD/$E/renderer" bun --preload @opentui/solid/preload tests/fixtures/run-chrome-render.tsx`.

## Screen Findings

- Running H2: [dark](qa-tui-dark/02-dialog-while-running.txt) and [light](qa-tui-light/02-dialog-while-running.txt) show `plan-review: IOLAUS_TUI_TASK` and `━━━━━━ 0/4 · 2s` on one wide row. No `Flow ·`, `running ·`, pending-review summary or model summary in the header. Pending review labels remain correctly on graph cards.
- Reviewing H2: [reviewing screen](qa-tui-dark/02-graph-reviewing.txt) shows `━━━━━━ 1/4 · 6s · Reviewing 1/3`; no secondary alert row.
- Gate H2: [gate screen](qa-tui-dark/03-dag-dialog-graph.txt) shows `━━━━━━ 4/6 · gen 2 · waiting approval · 6s · Review passed 2/3`, then only `Awaiting approval: approve · Approve the plan`.
- Shared worktree: [180 columns](qa-home-repo/tui-shared-header.txt) keeps title, metadata and full capsules on one row; [80 columns](qa-home-repo/tui-shared-narrow.txt) uses two rows and truncates the branch; [72 columns](qa-home-repo/tui-shared-tight.txt) hides capsules while preserving `4/5`, review, clock and close. Shared cards have no duplicate locations. [Narrow details](qa-home-repo/tui-shared-narrow-details.txt) retain the Worktree field.
- C3 waiting: [narrow](qa-tui-light/03-narrow-composer-status.txt) shows `plan-review: IOLAUS_TUI_TASK · 4/6 · awaiting approval: Approve the plan` with right-aligned `waiting 2s`; [manually hidden sidebar](qa-tui-dark/03-manual-hidden-sidebar.txt) preserves the same hierarchy. No bar, `Flow ·`, `running`, ID/title repetition or `ctrl+x d` hint. Click-through and draft/cursor restoration pass.
- C3 running: [live running screen](qa-dag-recover/01-composer-running.txt) shows `QA cancel · 0/1 · Implement scoped change`, an eligible wide branch capsule, and bare `2s` at the right. The node ID `hang` is absent. ANSI checks confirm bold title and equally muted activity/count/clock.
- C3 worktree: [wide](qa-home-repo/tui-composer-shared-wide.txt) includes `@repo-a` and branch; [80 columns](qa-home-repo/tui-composer-shared-narrow.txt) hides both and preserves the clock. Restoring the sidebar removes C3.
- ANSI hierarchy: dark title RGB `255,255,255`, light title `16,16,16`, both bold; count/clock RGB `128,128,128`. Blocking-action emphasis differs from muted metadata. Color assertions ran in both themes, not only against stripped text.
- Responsive long-title matrix: 160/118/100/94/80 columns and 24/30/45 rows pass. Header fits one row at 94+ for this fixture and falls back at 80. Graph/detail selection, pinned controls, Markdown and scrolling remain usable.
- [Cancelled H2](qa-dag-recover/05-cancelled-header.txt) is calm: `━━━━━━ 0/1 · cancelled in 6s`, no stale alert row. Mid-run scheduled-node and observed-subagent reload recovery both pass.

## QA Driver Corrections

- Home Repo's final 72-to-80 resize originally captured details before the host finished repainting, leaving stale cells. Added a wait for the restored navigation width and capsule before opening details. The rerun is clean; no production layout change was necessary.
- Added running C3 and ANSI coverage to recovery QA. Its first new assertion incorrectly disallowed an eligible wide branch capsule; corrected that expectation and matched the redundant node ID as a whole word. The complete rerun passes. Superseded evidence directories were removed, with only final PASS runs retained here.

## Isolation And Cleanup

Every session used sandbox HOME, XDG config/data/cache/state, IOLAUS_HOME and
standalone host execution. Drivers verified sandbox-only open databases at
start/end, unchanged real host configuration, and removed their sandboxes,
mock servers and tmux sessions. No provider credentials were required.

[cleanup-audit.json](cleanup-audit.json) supplements driver receipts with a
post-run process/open-file census: zero tracked process survivors, zero QA files
open by any OpenCode/tmux process, and zero sandbox sessions in either real-host
`session` or `session_v2` table (read-only queries). Real host DB/config files
were not modified by QA. Task-local extracted Bun libraries and the empty
temporary `opencode/` directory were removed. Unrelated user processes and prior
implementation evidence outside this directory were preserved.
