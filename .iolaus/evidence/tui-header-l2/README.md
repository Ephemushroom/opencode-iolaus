# L2 Flow Header QA

Verdict: **PASS**. Verified on 2026-12-09 using Bun 1.4.5 and real OpenCode v2.4.6 standalone
sessions in tmux. Local mock HTTP servers supply model responses; rendering,
input, resize, navigation, reload and databases are real.

## Build And Static Checks

[verification.json](verification.json) records successful typecheck, build/package
validation, all 900 tests (96,605 assertions), pack dry-run (seven package files),
JavaScript syntax checking, renderer QA and diff checks. No linter is configured.
The pack preflight rebuilt the final source before live QA began.

```text
495b10b59d4b78edd7d0c4fcd8e46ad3dc2a58d9941376fbc23013dc7ccf956e  dist/index.js
dfc89788120d409948ad621fe0c031ccd36d8fbd15dae11064ea0300b48fbba6  dist/tui.js
fc6c62caa93ebc6ad73e9fcb9fd80c30b8746fc4deb13d365a93fbc2f4d2fe77  dist/prompts.js
```

See [build-sha256.txt](build-sha256.txt). Recovery rewrites a sandbox copy of the
build, not the worktree artifacts. C3, sidebar, list and default 12-cell Progress
source files are unchanged.

## Commands And Receipts

Run from the worktree root with `E=.iolaus/evidence/tui-header-l2`.
Each live driver requires a new evidence destination.

| Command | Receipt |
| --- | --- |
| `IOLAUS_QA_THEME=dark node script/qa-tui.mjs "$E/qa-tui-dark"` | [Dark PASS](qa-tui-dark/receipt.json) |
| `IOLAUS_QA_THEME=light node script/qa-tui.mjs "$E/qa-tui-light"` | [Light PASS](qa-tui-light/receipt.json) |
| `node script/qa-tui-responsive.mjs "$E/qa-tui-responsive"` | [Responsive PASS](qa-tui-responsive/receipt.json) |
| `node script/qa-home-repo.mjs "$E/qa-home-repo"` | [Home Repo PASS](qa-home-repo/receipt.json) |
| `TMPDIR="$PWD/$E" node script/qa-dag-recover.mjs "$E/qa-dag-recover"` | [Recovery PASS](qa-dag-recover/receipt.json) |

Renderer command:
`IOLAUS_QA_CHROME_EVIDENCE="$PWD/$E/renderer" bun --preload @opentui/solid/preload tests/fixtures/run-chrome-render.tsx`.

## Inspected Screens

- Running: [dark](qa-tui-dark/02-dialog-while-running.txt) and [light](qa-tui-light/02-dialog-while-running.txt) show the title immediately followed by two spaces and the six-cell progress bar.
- Approval: [dark](qa-tui-dark/03-dag-dialog-graph.txt) and [light](qa-tui-light/03-dag-dialog-graph.txt) keep progress, clock, generation and review beside the title; only the approval alert occupies the next row.
- Shared worktree: [180 columns](qa-home-repo/tui-shared-header.txt) keeps title/metadata compact on the left, with reference and branch at the far right. [80 columns](qa-home-repo/tui-shared-narrow.txt) puts metadata and a truncated branch on row two. [72 columns](qa-home-repo/tui-shared-tight.txt) preserves the metadata and omits capsules.
- Long titles: [80-column fallback](qa-tui-responsive/04-resize-narrow-short.txt) truncates the title on row one without crowding metadata on row two.
- [Native renderer samples](renderer/renderer-samples.txt) cover dark/light, 180/170/74/66/62 content-cell widths, Calls, wide characters and long truncated titles. Assertions measure exact two-cell spacing and right-edge capsule placement.
- Negative regression checks reject the previous right-anchored captures both with and without shared worktrees.

The initial expanded renderer test used a title with a literal trailing space,
making its visible gap three cells. Trimming that fixture's input corrected the
test assumption; no production workaround or whitespace normalization was added.

## Isolation And Cleanup

All five live suites exited 0. Each used isolated HOME, XDG directories and
IOLAUS_HOME with standalone host execution. Driver receipts confirm sandbox-only
open databases, unchanged host configuration, removed sandboxes, stopped tmux
sessions and closed mock servers. No credentials were required.

[cleanup-audit.json](cleanup-audit.json) confirms zero tracked process survivors,
zero QA OpenCode/0p3nc0d3/tmux processes or open QA files, zero sandbox sessions in
either real-host session table, and unchanged final build hashes. The real host
database digest changed during the longer suites while unrelated host sessions
remained active; it is not claimed byte-identical. Sandbox-only open-file checks
and read-only session queries establish QA isolation rather than attributing
those unrelated host writes to this test. Host DB/config files were not edited.

The suites produced 258 text captures. Evidence is compacted to this index,
receipts, build hashes and selected text screens. Raw ANSI, logs, request dumps,
temporary Bun libraries and the temporary opencode directory were removed.
Unrelated user processes and existing evidence were preserved. No commit or push.
