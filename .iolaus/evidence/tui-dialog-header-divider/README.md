# Flow/Calls Dialog Header QA

Verdict: PASS. Implemented and verified on 2026-12-10 in
`/Users/Bryan/Programme/Project/AI/opencode-iolaus-wt/tui-dialog-header-divider`,
branch `iolaus/tui-dialog-header-divider`. Host: `/opt/homebrew/bin/opencode`,
`opencode v2.5.1`; Bun: `1.4.5 (a7733435c)`.

## Change

- `src/tui/dialog.tsx`: one full-content-width, nonshrinking divider row immediately below navigation/close and above the header (including the fallback heading); border token with muted-text fallback; chrome base increased from 8 to 9. Existing body `marginTop={1}` is unchanged.
- `src/tui/run-header.tsx`: status glyph, K1 PixelCapsule, meaningful Markdown title and muted batch suffix, followed by the unchanged six-cell progress/clock/review metadata and shared worktree capsules. Measurement includes the actual kind width and suffix; DagDialog tracks pixel support and image fallback.
- `src/tui/view.ts`, `src/tui/list-chrome.tsx`: share `runObservedSuffix`; add the suffix only for observed batches at content widths >=100, without duplicating an ID already in the title. `runLabel`, sidebar rendering and `runDialogHeaderLayout` remain unchanged.
- `tests/tui-view.test.ts`, `tests/fixtures/run-chrome-render.tsx`: titled/untitled/multi-node/historical Calls, wide/narrow suffix, divider, text and pixel layout, three images with widths `[6, 6, 5]`, full-width text fallback (8/9), and recovery after theme change. Exact title width and two-cell metadata gap pass in text, pixel, and image-error modes.
- `script/qa-tui-header.mjs`, `script/qa-tui.mjs`, `script/qa-tui-responsive.mjs`, `script/qa-home-repo.mjs`: assert navigation, divider, then kind/title on consecutive rows. Main TUI QA now opens an observed Calls dialog in both wide and narrow modes.
- `AGENTS.md`: synchronized only the divider, RunHeader K1 badge, meaningful Calls title and suffix behavior.

## Commands And Results

The final commands below ran from the worktree above and all exited 0.

| Command | Result |
| --- | --- |
| `bun run typecheck` | PASS, no diagnostics |
| `bun run check:package` | PASS, build and package/entrypoint/singleton validation; completed before live QA |
| `bun test tests/tui-view.test.ts tests/tui-dialog-modules.test.ts tests/subagent-batches.test.ts tests/tui-layout.test.ts` | 83 pass, 0 fail, 4147 expectations, 4 files |
| `bun test` | 1169 pass, 0 fail, 281885 expectations, 56 files, 165.21s |
| `node --check script/qa-tui-header.mjs` | PASS |
| `node --check script/qa-tui.mjs` | PASS |
| `node --check script/qa-tui-responsive.mjs` | PASS |
| `node --check script/qa-home-repo.mjs` | PASS |
| `node script/qa-tui.mjs .iolaus/evidence/tui-dialog-header-divider/qa-tui` | PASS, light theme with live theme switch; observed Calls dialog checked wide/narrow after switching to dark |
| `IOLAUS_QA_THEME=dark node script/qa-tui-responsive.mjs .iolaus/evidence/tui-dialog-header-divider/qa-tui-responsive-dark` | PASS, 17 recorded checks including resize, scrolling, navigation, breathing room and isolation |
| `IOLAUS_QA_CHROME_EVIDENCE=.iolaus/evidence/tui-dialog-header-divider/renderer bun --preload @opentui/solid/preload tests/fixtures/run-chrome-render.tsx` | `RUN_CHROME_RENDER_PASS`, light/dark, rounded/flat, Flow/Calls, widths 40-180 |
| `bun pm pack --dry-run` | PASS; its prepack rebuild produced identical dist hashes |
| `git diff --check` | PASS |
| `shasum -a 256 dist/index.js dist/prompts.js dist/tui.js` | Identical before live QA and after the packaging dry run; values below |

The four syntax checks were launched by a Node driver using `execFileSync`.
A separate Node audit checked all 45 main-run and 26 responsive-run dialog captures:
every navigation row was followed by the divider and then a K1 Flow/Calls badge,
without legacy plain-text prefixes in the header. The audit exited 0 and also
confirmed cleanup and process exit independently of the drivers' receipts.

During development, one focused fixture run failed because a repeated long-title
fixture ended in a space, which counted as an extra gap; its generated test title
was trimmed to match the existing exact-gap cases. One responsive QA run failed
because its old assertion demanded the full prefix `Responsive seven` at 94 columns;
the new badge correctly leaves `Responsive seve...`. The assertion now checks
`Responsive` plus the existing truncation, badge, metadata, gap and breathing-room
requirements. Both final reruns passed. A mistyped shell workdir was rejected
before a QA command started; the corrected command ran only in this worktree.

## Visual Inspection

Read the complete captured TXT screens, not just the assertions. In both themes,
the single divider fills the content width without wrapping or clipping; the
title and close control remain visible and the existing gap before the body is
preserved. Wide layouts retain one-row H2 metadata; narrow layouts retain the
two-row fallback when needed. The 80x30 Flow detail views retain four captured rows
above navigation and four below the footer. No new horizontal overflow was observed.
The actual observed Calls task displays its batch suffix wide and omits it narrow.
Live tmux validates text capsules; Kitty/Sixel native image behavior is exercised
by the native renderer fixture, not claimed as a live graphics-terminal capture.

- [Light wide split, 160x45](qa-tui/03-dag-dialog.txt)
- [Light narrow detail page, 80x30](qa-tui/03-dialog-narrow.txt)
- [Light narrow graph](qa-tui/03-dialog-narrow-graph.txt)
- [Observed Calls wide, 160x45](qa-tui/09-calls-header-wide.txt)
- [Observed Calls narrow, 80x30](qa-tui/09-calls-header-narrow.txt)
- [Dark wide graph, 160x45](qa-tui-responsive-dark/03-wide-graph-only-last-selected.txt)
- [Dark narrow detail page, 80x30](qa-tui-responsive-dark/04-resize-narrow-short.txt)
- [Dark short terminal, 160x24](qa-tui-responsive-dark/04-resize-wide-short.txt)
- [Native renderer matrix](renderer/renderer-samples.txt)

Captured header excerpts (wide whitespace and rule lengths shortened here; full
screens above retain their original dimensions):

```text
Light Flow, 160x45:
‹ All flows                                                        ✕
────────────────────────────────────────────────────────────────────
⏸  ◈ Flow  plan-review: IOLAUS_TUI_TASK  ━━━━━━ 4/6 · gen 2 · waiting approval · 6s · Review passed 2/3

Observed Calls, 160x45:
‹ All flows                                                        ✕
────────────────────────────────────────────────────────────────────
✓  ↳ Calls  Check TUI call history · Kzbp9CLz  ━━━━━━ 1/1 · done in 0s

Observed Calls, 80x30:
 ‹ All flows                                                              ✕
────────────────────────────────────────────────────────────────────────────
✓  ↳ Calls  Check TUI call history  ━━━━━━ 1/1 · done in 0s
```

## Build Hashes (SHA-256)

```text
dfa0e0e10d2a48f2c9511dd47af38681ea5193be1f7fa5d20c74c7659875212b  dist/index.js
b20a6a03b37fbf4b07c4f5972fcea281e4cfff0a54330b6ad8cdf33d42f46433  dist/prompts.js
f7c5dc1fdc687f6193f396f2d9add94b053c1cc4161fe9ecf3addb3cf94c5188  dist/tui.js
```

## Isolation And Cleanup

Both drivers used standalone hosts, local mock providers, separate tmux sockets,
and sandbox HOME/IOLAUS_HOME/XDG config/data/cache/state directories entirely
inside this evidence directory. Both receipts show only sandbox database files
opened by the QA processes, unchanged real host configuration, removed sandboxes,
closed mock servers, stopped tmux servers, and zero surviving tracked processes.
The post-run audit independently confirmed all tracked PIDs were gone.

Both final runs also recorded unchanged real host database digests. The QA
process-tree open-file checks at start/end independently establish database isolation.
No real host configuration/database was written and no unrelated process was stopped.

Retained the original PASS receipts, compact traces/style probes, renderer samples,
and seven main-run plus six responsive-run TXT/ANSI screen pairs. Removed generated raw tmux logs,
redundant screen captures and the mock fixture JSON after the audits; receipt
screen lists and raw-log paths describe the original run, not the retained subset.
The old divider-only evidence was removed before rerunning; retained captures are
only from the final combined build. No raw sandbox remains.
No commits, merges, rebases or pushes were made. The separate home-repo and DAG
recovery live drivers were not run; their shared header assertion is covered by
both required live drivers, and home-repo's edited regex passed syntax validation.
