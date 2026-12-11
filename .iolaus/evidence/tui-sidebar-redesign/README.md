# Scheme C Sidebar Verification

Verdict: **PASS**. Implemented and re-verified after merging latest `dev` (`cc5e891`) in the `tui-sidebar-redesign` worktree.
Host: **OpenCode v2.5.1**, macOS arm64. Bun: **1.4.5**.

## Final Build

SHA-256 of the post-merge artifacts used by the final live QA runs:

| Artifact | SHA-256 |
| --- | --- |
| `dist/index.js` | `7e937220ee1f5b75d2d025347d10d535575a676a3dd157c67698c5a9b051ac00` |
| `dist/prompts.js` | `5de464fa74a1a6aae24751f13936b9d0a99934953b1023d8b19e7dc9e05f71ae` |
| `dist/tui.js` | `b764e7560461e09b0d5ecdb8603bc0b6bedd7bb52ca85e640b22b4ce44b063b5` |

## Commands And Verdicts

All commands ran from the worktree root after merging `dev` and exited zero.

| Command | Result | Receipt |
| --- | --- | --- |
| `bun install --frozen-lockfile` | PASS, first task command; 299 packages installed | Tool execution |
| `bun run typecheck` | PASS | Tool execution |
| `bun run check:package` | PASS, build and export/singleton integrity | Tool execution |
| `bun test` | **1180 pass, 0 fail**, 295342 expectations across 56 files | Tool execution |
| `bun pm pack --dry-run` | PASS, 8 packaged files (2.35 MB unpacked) | Tool execution |
| `node script/qa-tui.mjs .iolaus/evidence/tui-sidebar-redesign/qa-tui` | PASS | [receipt](qa-tui/receipt.json) |
| `node script/qa-tui-responsive.mjs .iolaus/evidence/tui-sidebar-redesign/qa-tui-responsive` | PASS, 17 recorded checks | [receipt](qa-tui-responsive/receipt.json) |
| `node script/qa-flow-session-fixes.mjs .iolaus/evidence/tui-sidebar-redesign/qa-flow-session-fixes` | PASS, 21 checks | [receipt](qa-flow-session-fixes/receipt.json) |
| `node script/qa-home-repo.mjs .iolaus/evidence/tui-sidebar-redesign/qa-home-repo` | PASS, 14 checks | [receipt](qa-home-repo/receipt.json) |
| `IOLAUS_QA_SIDEBAR_EVIDENCE=.iolaus/evidence/tui-sidebar-redesign/renderer bun --preload @opentui/solid/preload tests/fixtures/sidebar-render.tsx` | PASS, 24 theme/width/protocol combinations plus interaction/error cases | [samples](renderer/renderer-samples.txt) |
| `git diff --check` | PASS | Tool execution |

## Visual And Interaction Evidence

- [Running](qa-tui/02-running.txt): neutral rounded border, raised K1/P1/title/clock header, model icons and actionable node rows. ANSI assertions distinguish the neutral border from amber status and blue approval borders.
- [Collapsed](qa-tui/03-sidebar-folded.txt) and [expanded](qa-tui/03-sidebar-expanded.txt): full-row local toggle, waiting summary, all child content hidden when collapsed, six-node run capped at four rows plus `+2 more`.
- [Overflow navigation](qa-tui/03-sidebar-overflow-graph.txt) and [node navigation](qa-tui/03-clicked-node.txt): overflow opens the complete graph; node clicks open the exact node details. Existing approval, question, draft/cursor, child-session and list-pagination coverage passes.
- [Shared worktree](qa-home-repo/tui-sidebar-shared.txt): branch and reference capsules, non-pending review status, four-node cap, ES1 footer.
- [Recent completion](qa-tui/06-returned-owner.txt): two-row raised card, full `review passed 2/3`, compact fixed duration. The live driver compares its clock with a later capture before pruning intermediates.
- [Calls history](qa-tui/09-sidebar-history.txt): meaningful `Check TUI call history` title, Calls/progress pills, family icon, exactly three Recent cards and one ES1 shortcut.
- [Recent hover](qa-tui/09-sidebar-recent-hover.ansi): idle/hover background separation exceeds 1.05; title contrast is 15.63:1 idle and 11.48:1 hover.
- [Live theme switch](qa-tui/05-theme-switched.ansi): header contrast is 17.00:1 before and 18.42:1 after switching from light to dark. ES1 text, count, glyph and shortcut remain AA on idle/hover surfaces.
- Native matrix: dark/light, 34/38/44 columns, plain/tmux text fallback and Kitty/Sixel native images; zero horizontal overflow, two-row Recent height, opaque exact-surface image composition, review pass/fail, attention borders, right-click refusal, left-click navigation, long CJK titles and simulated image failures. Pixel output is verified through native image properties and pixel buffers; text captures show terminal image placeholders rather than the raster artwork.
- At narrow widths, review text takes priority over optional family icons. Worktree and review occupy separate header rows when both exist, preserving the complete non-pending review summary.

## Isolation, Cleanup And Negative Cases

All live runs used isolated HOME/XDG configurations and sandbox OpenCode/Iolaus databases with local mock models.
TUI and session-navigation drivers inspect open database paths; none escape the sandbox. Home Repo verifies unchanged
host configuration and absence of sandbox session IDs in host databases. The final TUI run observed an unrelated host
database digest change while existing host users remained active; its direct open-file checks establish QA isolation.
The QA did not modify or stop those unrelated sessions.

Every final receipt records sandbox removal and process cleanup. [cleanup.json](cleanup.json) independently rechecks
the final tracked PIDs and sandbox command paths: **zero remaining QA processes**. Mock servers and QA tmux sessions
were closed. Negative tests retain refusal of scheduler-owned continuation, stale-attempt continuation and unavailable
session actions, plus unknown/outside repository targets and planner source writes.

During implementation, initial live QA caught an actionable hint rendered as `[object Object]`; the component now uses
the helper's `label`, and the native fixture asserts the actual `a/r` and `p prompt` text. Old dashed-frame/label assertions
were updated to assert Capsule Cards, with additional collapse, overflow, contrast and hover checks. All final runs pass.
Bulky logs, repetitive captures, sandbox contents and superseded runs were pruned; final receipts, representative TXT/ANSI
captures, native samples and verification logs remain.
