# Optical Capsule Centering

Verified in the `tui-capsule-centering` worktree on 2026-12-09. No commits or pushes.

## Result

- `capsuleVerticalBounds` retains the 68% pill height, snaps the 46.5% optical target to integer edges, and is shared by rasterization and all three native-renderer fixtures.
- Icon and glyph ink bounds determine horizontal centering and column budgets. The icon/text gap is now `iconSize * 0.30` (5.04px at 44px row height before any width fitting).
- Numeric ratios use digit bounds for their baseline, rather than letting the slash move the digits. Icons use the same pill center. The Chalkboard glyph atlas is unchanged.
- At 24px: pill height 16, top 3, bottom edge 19, center 11, clear bottom margin 5.
- At 44px: pill height 30, top 5, bottom edge 35, center 20, clear bottom margin 9.
- At 48px: pill height 33, top 6, bottom edge 39, center 22.5, clear bottom margin 9.
- Tiny-height constraint: at height 4, the required rounded pill height is 3, so a top margin of 1 and a bottom margin at least as large cannot coexist. The helper prioritizes the larger bottom margin (top 0, bottom 1); heights 5 through 128 are tested with at least one clear top row and bottom >= top.

## Pixel Measurements

Measured from actual raster output at 20x44 cell geometry. The diagnostic palette is surface 0, pill 64, ink 255, with visible ink defined as a channel value >96 (about 17% ink coverage). Bounds are inclusive pixel indices; centers use pixel-center coordinates. Full bounds are in `pixel-capsule-measurements.json`. Every pill center is 20px, and every measured horizontal pad pair is equal.

| Badge | Left Pad | Right Pad | Ink Center Y |
| --- | ---: | ---: | ---: |
| Flow | 14 | 14 | 20.5 |
| Calls | 14 | 14 | 20.5 |
| 0/3, running | 15 | 15 | 19 |
| 2/3, running | 14 | 14 | 19.5 |
| 3/3 | 14 | 14 | 19 |
| 0/0 | 15 | 15 | 20 |
| 4/5, paused | 14 | 14 | 19 |
| 0/1, question | 15 | 15 | 20 |
| 1/3, failed | 14 | 14 | 20 |
| 12/40 | 14 | 14 | 19 |
| 999/999 | 14 | 14 | 19 |

All vertical ink centers are within 1px of the pill center, including slash extents. `12/40` now uses 5 pixel columns rather than 6; text fallback budgets are unchanged.

## Verification

- Regression reproduced before the fix: `bun test tests/pixel-capsule.test.ts --test-name-pattern 'optically centered'` failed with top margin 7 equal to bottom margin 7.
- `bun run typecheck`: PASS.
- `bun run check:package`: PASS, including build.
- `bun test`: 1,036 passed, 0 failed, 280,499 assertions across 51 files.
- `bun pm pack --dry-run`: PASS.
- `git diff --check`: PASS.
- All three native fixtures ran with `IOLAUS_QA_CHROME_EVIDENCE=.iolaus/evidence/tui-capsule-centering bun --preload @opentui/solid/preload tests/fixtures/<fixture>.tsx`: `pixel-capsule-render`, `list-chrome-render`, and `run-chrome-render` PASS. Kitty/Sixel light/dark images, exact clear margins, image-error/text/tmux fallbacks, list selection backgrounds, resource retirement, and Composer height were exercised. All 282 observed pixel image sources retired.
- `node script/qa-tui-responsive.mjs .iolaus/evidence/tui-capsule-centering/tui-responsive`: PASS on OpenCode v2.5.0 against the final build. All 17 checks passed; sandbox removed, mock closed, tmux stopped, no surviving QA processes. Isolation is recorded in `tui-responsive/receipt.json`; final build hashes are below.
- Supplemental explicit TypeScript checking of the normally excluded TSX fixtures reports two pre-existing diagnostics: TS2352 in `list-chrome-render.tsx` and TS2769 in `pixel-capsule-render.tsx`. Rechecking the HEAD versions in memory produced identical diagnostics; no new errors (`fixture-typecheck.json`). These unrelated fixture typing issues were not changed.

## Visual Evidence

`pixel-capsule-native-samples.png` contains native image captures at 20x44, 12x24 and 30x44 in light and dark themes, plus inline reference strips for Flow, Calls, 0/3, 2/3, 3/3, 4/5, 0/1 and 1/3. The cyan guideline marks 45.5% of a 44px cell. Monaco `I5` text is deliberately calibrated to that guideline; this is a reference strip, not a fresh Ghostty screenshot. The sheet was opened and visually inspected: pills sit above the geometric row center, with balanced side padding and compact icon/text gaps.

The live OpenCode QA runs through tmux and therefore verifies the text fallback and surrounding interaction/layout. Pixel geometry is verified through the native renderer captures, not by claiming tmux displayed Kitty images. Context7's monthly quota was exhausted; the Pillow font API was checked against its official documentation instead.

## Final Build SHA-256

```text
0d0baa1a38def365290468bde938de9b75b244bb4b1e2141a6d6dfeb0c0d53ce  dist/index.js
4227a2c58c235d0417b973df3bbf2d0403b49735d1c0575b76f1957318ac4296  dist/prompts.js
25c4fc63958379f270b825e1f85ba08d9e15abb535aa05c5602290e583c1ae54  dist/tui.js
```
