# Slim Pixel Capsules Verification

Option C implemented and refined in the task worktree; no commits or pushes. All commands below were rerun after the snug-width, stroke-weight and default-only entrypoint refinements.

## Result

- Kind and dynamic progress badges use opaque, anti-aliased 68%-row pills on Kitty/Sixel.
- Offline Arial Bold 64px alpha masks cover 14 entries: ten digits, slash, question mark, Flow and Calls. Ratios compose at runtime; geometric icons are SDF strokes.
- Pixel columns use glyph metrics plus balanced padding; text fallbacks retain their full widths. Composer layout follows actual fallback state, including image failure and recovery, preventing overlap at 40 columns.
- Wide-cell and fixed-width canvases cap pill width and center it on an opaque surface. Icon strokes are 0.13, with a 0.12 diamond ring, outer radius 0.82 and inner radius 0.26 to preserve its hollow gap.
- `DagComposerStatus` lives in `composer-line.tsx`; source and built TUI entrypoints expose only `default`.
- Arbitrary branch/reference/navigation capsules remain text.
- Shared capability detection returns immediately without unsupported renderer reads on JS-native hosts. One added listener per event, independent of badge count.
- The actual Composer status container is one row in pixel mode and two rows in text mode. Live light/dark captures show the empty row between the status and input border.

## Verification

| Command | Result |
| --- | --- |
| `bun run typecheck` | Exit 0 |
| `bun run check:package` | PASS, singleton/export checks and build |
| `bun test` | 970 pass, 0 fail, 251125 assertions, 50 files, 63.59s |
| `bun pm pack --dry-run` | Exit 0, 7 files, 2.14 MB unpacked |
| `git diff --check` | Exit 0 |
| `bun -e` dynamic import of `dist/tui.js` | `["default"]`, 440630 bytes |

Full live commands and exact summaries are in `verification.json`.
OpenCode 2.5.0: light/dark `qa-tui`, responsive layout, native-compat driver all PASS.
Installed alternate binary: `opencode-native v0.1.0-preview.3`, native-compat driver PASS.
The literal `0p3nc0d3-native` command was absent; the installed `opencode-native` was exercised instead.

## Snug Columns At 20x44

| Badge | Text columns | Pixel columns |
| --- | ---: | ---: |
| Flow with diamond | 8 | 6 |
| Calls with arrow | 9 | 6 |
| 0/3 with play | 7 | 5 |
| 3/3 | 5 | 4 |
| 0/0 | 5 | 4 |
| 12/40 | 7 | 5 |

Calls is 6 rather than the illustrative 7: the requested formula uses the actual atlas advance 154 and cap height 46, giving a 112px target including insets. No extra column was introduced to override those metrics.

## Native Renderer Coverage

- Kitty and Sixel, light/dark, selected/unselected list surfaces, 20x44, 16x44, 24x48, 12x24 and wide 30x44 cell pixels.
- Exact canvas dimensions, fully opaque RGBA and exact-surface top/bottom margins; separate foreground/icon ink and visible pill interiors.
- Arbitrary ratios including 0/0, 0/3, 4/5, 5/5, 12/40, 100/120 and 999/999, plus every digit. Unit tests also cover extreme 4x48 cells and fractional cell geometry.
- Image-error, tmux, plain-terminal and unresolved-Sixel text fallbacks. Native-host proxy throws on every unsupported renderer property.
- Surface/theme changes, resize/frame geometry changes, owner-scoped cache identity, reference-counted leases, missing-idle cleanup and unmount disposal. 259 observed sources retired.
- 12/200-row refreshes: list capability listeners remain 4 total; isolated capsule fixture remains [2 capabilities, 1 resize, 1 frame], including its Composer's existing rounded-text listener. Return to baseline/zero on unmount.
- Existing text capsule/worktree fixture and all navigation, typing, selection, paging and responsive tests remain green.

`renderer/pixel-capsule-native-samples.png` contains actual NativeImage pixel buffers from the renderer fixture, not a design mockup. Its three columns compare 20x44, 12x24 and 30x44 in light/dark. Visual inspection confirmed snug padding, stronger arrows/crosses and the diamond's visible hollow gap at both normal and small sizes. Live tmux QA deliberately exercises text fallback; Kitty/Sixel pixels are verified through native OpenTUI renderer fixtures, not a physical terminal screenshot.

## Size And Isolation

- `dist/tui.js`: 415503 -> 440630 bytes; delta +25127 bytes (+6.05%). Refinements add 2581 bytes over the previous Option C build.
- Generated atlas: 10412 bytes, included in that delta; no added runtime packages.
- Font input SHA and all final build hashes: `build-sha256.txt`.
- QA uses isolated HOME/XDG directories and local mock providers. Receipts confirm sandbox-only database access, unchanged host configuration and no surviving QA-owned processes.
- `cleanup-audit.json` records final sandbox/socket/process checks. Only task-owned artifacts were removed.
- Evidence is compacted: raw tmux logs, traces, repeated frames and sandbox directories are omitted; receipts retain the original full run manifest.

## Changed Files

- `script/sync-capsule-glyphs.mjs`
- `src/tui/capsule-glyphs.generated.ts`, `src/tui/capsule-raster.ts`, `src/tui/pixel-capsule.tsx`
- `src/tui.tsx`, `src/tui/composer-line.tsx`, `src/tui/list-chrome.tsx`
- `tests/pixel-capsule.test.ts`, `tests/fixtures/pixel-capsule-render.tsx`
- `tests/fixtures/list-chrome-render.tsx`, `tests/fixtures/run-chrome-render.tsx`, `tests/fixtures/native-compat.tsx`, `tests/release-integrity.test.ts`
- `AGENTS.md`, `NOTICE.md`, and this evidence directory

The refinements use existing repository APIs; no new library API or runtime dependency was introduced. The unchanged offline atlas retains its original generation hash.
