# All Flows and Composer Redesign

Approved contract: **F2 / K1 / P1 / grouped / H3 / S1 / ED2 / ES1 / C2**.
Host: OpenCode **2.5.0**. Test runner: Bun **1.4.5**. No commit or push.

## ES1 Polish

`AllFlowsEntry` derives its raised idle and hover fills from the actual sidebar
panel, excluding the host's independently resolved `raised.high`. Dark hover now
lifts instead of dimming; light hover deepens. Every ES1 foreground (kind glyph,
title, count, shortcut and chevron) is calibrated against its active fill to
WCAG AA **>=4.5:1**. Only the first nonempty shortcut is shown. Optional list-row
background access no longer uses a non-null assertion.

The native renderer fixture supplies the realistic dark panel `#141414` and
dimmer raised-high `#202020`. Both themes assert directional panel/idle/hover
luminance, adjacent surface contrast **>=1.05:1**, and every text segment's AA
contrast at idle and hover. Multiple shortcut inputs verify first-only display.
Live ANSI assertions repeat the same checks against the final built plugin.

The earlier list listener fix remains covered: 12/200-row refreshes retain
**3** capability listeners, and unmount leaves **0**.

## Verification

Run from the worktree root; `<evidence>` is `.iolaus/evidence/tui-all-flows-redesign`.
Exact commands, results and RGB measurements are in [verification.json](verification.json).

| Command | Result |
| --- | --- |
| `bun run typecheck` | Exit 0 |
| `bun run check:package` | Exit 0; build and package PASS |
| `bun test` | 909 pass, 0 fail, 97,165 expectations, 48 files, 63.35s |
| `bun pm pack --dry-run` | Exit 0; 7 files, 2.10 MB unpacked |
| `IOLAUS_QA_CHROME_EVIDENCE=<evidence>/renderer bun --preload @opentui/solid/preload tests/fixtures/list-chrome-render.tsx` | PASS |
| `IOLAUS_QA_CHROME_EVIDENCE=<evidence>/renderer bun --preload @opentui/solid/preload tests/fixtures/run-chrome-render.tsx` | PASS |
| `IOLAUS_QA_THEME=light node script/qa-tui.mjs <evidence>/qa-tui-light` | PASS; [receipt](qa-tui-light/receipt.json) |
| `IOLAUS_QA_THEME=dark node script/qa-tui.mjs <evidence>/qa-tui-dark` | PASS; [receipt](qa-tui-dark/receipt.json) |
| `node script/qa-tui-responsive.mjs <evidence>/qa-tui-responsive` | PASS; 17 checks; [receipt](qa-tui-responsive/receipt.json) |

Each theme suite switches theme before the history captures: `qa-tui-light` has
**dark** sidebar/list captures, and `qa-tui-dark` has **light** captures. The narrow
composer capture precedes that switch. `receipt.json.sidebarEntry` records the
actual capture mode, RGB colors, surface contrasts and per-segment AA contrasts.

| Actual Theme / State | Panel RGB | Bar RGB | Glyph Contrast | Title Contrast | Count / Shortcut / Chevron Contrast |
| --- | --- | --- | --- | --- | --- |
| Dark idle | 20,20,20 | 39,39,39 | 5.675 | 14.938 | 6.888 |
| Dark hover | 20,20,20 | 61,61,61 | 4.584 | 10.862 | 5.009 |
| Light idle | 242,242,242 | 223,223,223 | 4.916 | 14.279 | 6.051 |
| Light hover | 242,242,242 | 201,201,201 | 4.538 | 11.491 | 4.869 |

Dark idle/panel and hover/idle contrasts are **1.233** and **1.375**; light values
are **1.190** and **1.243**. Both final history runs loaded 200, 400 and 508 rows
without capability-listener warnings. The final cleanup audit found zero survivors
among all six tracked PIDs and zero standalone OpenCode processes.

## Retained Evidence

- `qa-tui-light/` and `qa-tui-dark/`: final live receipts and representative grouped
  list, idle/hover ES1, footer navigation, pagination and draft-restoration frames.
- `qa-tui-responsive/`: final live receipt and representative split, narrow page,
  Markdown and fork/join frames.
- `renderer/`: complete native layout sample matrices, with trailing whitespace
  and redundant blank rows removed; includes numeric ES1 color samples.
- `recovery/`: retained earlier recovery/cancellation receipt and key frames.
- `home-repo/`: retained earlier reference/worktree receipt and wide/narrow C2 frames.
- [build-sha256.txt](build-sha256.txt): final bundle hashes, checked with
  `shasum -a 256 -c <evidence>/build-sha256.txt`.
- [cleanup-audit.json](cleanup-audit.json): receipt and process cleanup audit.

Recovery and Home Repo are historical regression evidence, not reruns of the ES1
polish build. Superseded intermediate runs, transport logs, traces and repetitive
frames were intentionally removed. Receipt screen/log paths describe original
capture activity; only the selected files above are retained.

All live sessions use worktree-local HOME/XDG sandboxes and local mock providers.
The drivers verify host configuration preservation, sandbox-only database access,
and teardown of their own processes. Unrelated user sessions are preserved.
