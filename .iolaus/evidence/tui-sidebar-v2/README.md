# Sidebar v2 Terminal-True Evidence

Date: 2026-12-11. Host: `opencode v2.5.1`; Bun: `1.4.5`.
All five final live runs passed against the build identified below. No commit or push was made.

## Changes

- Sidebar content uses the full host-provided width and aligns with Context. Recent and Active headers use the exact panel background; only ES1 remains a solid raised bar.
- RECENT is a single nonwrapping row, immediately followed by the first two-row card. Later cards retain one blank separating row.
- Capsule fills move only darker in light mode and lighter in dark mode. Sidebar success text uses hue-preserving contrast adjustment rather than the host's darkest palette step.
- Pixel K1/P1 pills align left with internal breathing margins; the active-count pill aligns right. Text fallback retains a one-cell inter-pill gap.

## Commands And Verdicts

Commands ran from the task worktree. The evidence root below is `.iolaus/evidence/tui-sidebar-v2`.

| Command | Verdict / Receipt |
| --- | --- |
| `bun install --frozen-lockfile` | PASS; 299 packages installed; lockfile unchanged |
| `bun run typecheck` | PASS; `typecheck.log` |
| `bun run check:package` | PASS, including build; `check-package.log` |
| `bun pm pack --dry-run` | PASS; 8 files, 2.36 MB unpacked; `package.log` |
| `bun test` | PASS; 1,182 tests across 56 files, 295,921 assertions, 0 failures; `unit-tests.log` |
| `node script/qa-tui.mjs .iolaus/evidence/tui-sidebar-v2/qa-tui` | PASS; default light, then live dark switch; `qa-tui/receipt.json` |
| `IOLAUS_QA_THEME=dark node script/qa-tui.mjs .iolaus/evidence/tui-sidebar-v2/qa-tui-dark` | PASS; explicit dark, then live light switch; `qa-tui-dark/receipt.json` |
| `node script/qa-tui-responsive.mjs .iolaus/evidence/tui-sidebar-v2/qa-tui-responsive` | PASS; 17 checks; `qa-tui-responsive/receipt.json` |
| `node script/qa-flow-session-fixes.mjs .iolaus/evidence/tui-sidebar-v2/qa-flow-session-fixes` | PASS; 21 checks; `qa-flow-session-fixes/receipt.json` |
| `node script/qa-home-repo.mjs .iolaus/evidence/tui-sidebar-v2/qa-home-repo` | PASS; 14 checks; `qa-home-repo/receipt.json` |
| `IOLAUS_QA_SIDEBAR_EVIDENCE=.iolaus/evidence/tui-sidebar-v2/renderer bun --preload @opentui/solid/preload tests/fixtures/sidebar-render.tsx` | PASS; 24 cases; `renderer/measurements.json`, `renderer/renderer-samples.txt` |

The list-chrome, run-chrome and capsule renderer fixtures also passed independently. Capsule rendering covered 1,440 card layouts, 32 text layouts and 10 compact layouts. Changed JavaScript QA drivers passed `node --check`; `git diff --check` passed.

## Live Measurements

Ratios below are measured from live ANSI cells, not inferred from design tokens. Both glyph `✓` and `review passed` share the listed success color.

| Measurement | Light | Dark |
| --- | --- | --- |
| Context / Iolaus column, zero-based | 120 / 120 | 120 / 120 |
| Panel, Recent idle and Active header RGB | 242,242,242 | 20,20,20 |
| Recent hover RGB | 223,223,223 | 35,35,41 |
| Recent hover / idle contrast | 1.1904 | 1.1790 |
| Success idle RGB | 52,125,52 | 158,231,122 |
| Success idle contrast | 4.5431 | 12.4266 |
| Success hover RGB | 46,109,46 | 158,231,122 |
| Success hover contrast | 4.7137 | 10.5404 |
| ES1 idle / panel contrast | 1.1904 | 1.2332 |
| ES1 hover / idle contrast | 1.2426 | 1.3753 |

Light green has G-R and G-B margins of 73 at idle and 63 on hover. The live assertion also requires green >=90 and a chromatic margin >=30, preventing a merely technical green near-black from passing.

Running and waiting captures are `02-running.*` and `03-gate-waiting.*` in each theme run. Recent captures are `06-returned-owner.*`, `06-recent-hover.*` and `09-sidebar-history.*`. The light-start run switches to dark before Recent; the dark-start run switches to light. Together they cover running, waiting and recent history in both themes. Files with `.ansi` retain colors; `.txt` retain the terminal grid.

## Renderer Measurements

The matrix covers 34/38/44 columns in both themes across plain, tmux, Kitty and Sixel. All 24 cases have zero horizontal overflow, exact panel-backed idle cards/headers, single-line RECENT, immediate first-card placement and AA text. Collapse, attention borders, node/overflow/list navigation, long CJK titles and image-error text fallback also pass.

At 20x44 pixels per terminal cell, both Kitty and Sixel native pixel buffers show left pill inset exactly 2 px, with 20-22 px of actual panel pixels separating adjacent K1/P1 pills. Their image boxes abut with zero cell gap. The active count canvas ends at the sidebar right edge and its pill ends within 1 px of the prescribed right inset. Center/default, left and right raster tests cover 24/44/48-pixel row heights, and cache tests prove alignment-specific leases.

All eight capsule tones have the required light/dark luminance polarity on idle and hover surfaces and contrast >=1.08 (neutral >=1.10). Unit palettes pair mode with physically compatible surfaces; demanding a lighter-than-white dark-mode fill is impossible.

## Isolation, Cleanup And Earlier Attempts

Live drivers used standalone OpenCode processes, separate HOME/XDG roots, local fake model endpoints and QA-owned tmux sockets. Database-open-file checks confirmed sandbox-only databases. Host configuration hashes were unchanged. Every final receipt confirms sandbox removal and no surviving QA-owned processes; `cleanup.json` records the final process audit. The temporary baseline archive was removed. Unrelated user sessions were not stopped.

`attempts.json` retains earlier verdicts and cleanup outcomes. The first pair of live runs was invalidated by a concurrent rebuild causing plugin reload; final runs used a stable build. Home Repo's initial right-edge/deduplication assertions counted a newly flush sidebar border outside the modal. QA now scopes those checks to the modal while retaining the full-screen overflow assertion. The unchanged baseline passed, confirming the capture geometry difference; its compact receipt is retained. An initial success-color check admitted near-black green and was strengthened before the final build and reruns.

Bulky tmux streams, raw mock request payloads and intermediate TUI captures were pruned; `pruned.json` lists removed final-run files. Final receipts, traces, representative ANSI/TXT captures, renderer measurements and static check logs remain.

## Build SHA-256

These hashes were checked again after the final package check; they match the live-tested build.

```text
dist/index.js   7e937220ee1f5b75d2d025347d10d535575a676a3dd157c67698c5a9b051ac00
dist/prompts.js 5de464fa74a1a6aae24751f13936b9d0a99934953b1023d8b19e7dc9e05f71ae
dist/tui.js     fed3163426f4ca2ebc6a5f4ddc00d7cb51c0de3d611bc79c136c56c91d8f8752
```
