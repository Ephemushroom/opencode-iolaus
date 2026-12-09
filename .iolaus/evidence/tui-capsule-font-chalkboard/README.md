# Chalkboard SE Bold Capsule Verification

The offline atlas now uses Chalkboard SE Bold, 64px, from
`/System/Library/Fonts/Supplemental/ChalkboardSE.ttc`, TTC face index 2.
The generator asserts `font.getname() == ("Chalkboard SE", "Bold")` and
records `fontIndex: 2`. A negative probe with index 0 failed as expected:
`AssertionError: Unexpected font face: ('Chalkboard SE', 'Light')`.

All ten digit advances are 39px, with each digit centered within that advance.
The cap height is 45px. Consumers retain their existing metrics/bitmap schema;
no rasterizer or runtime dependency change was needed.

## Sizes And Determinism

- Generated atlas: 11,937 bytes, below 15,000 bytes.
- Two consecutive generator runs produced identical SHA-256:
  `0d30935150ddce5fd740687851c492b98740ed73723987d0542f7d253af1bcc7`.
- `dist/tui.js`: 442,155 bytes, SHA-256
  `43c1a5fb4689134389fe443e38bd17c1141a80bad3b90a66b2fc169c03d76f47`.
- Source font and all build hashes are recorded in `build-sha256.txt`.

## Pixel Columns At 20x44

| Badge | Icon | Text columns | Pixel columns |
| --- | --- | ---: | ---: |
| Flow | diamond | 8 | 6 |
| Calls | arrow | 9 | 6 |
| 0/3 | play | 7 | 5 |
| 3/3 | none | 5 | 4 |
| 0/0 | none | 5 | 4 |
| 4/5 | pause | 7 | 5 |
| 0/1 | question | 7 | 5 |
| 1/3 | cross | 7 | 5 |
| 5/5 | none | 5 | 4 |
| 12/40 | none | 7 | 6 |
| 999/999 | none | 9 | 7 |
| 100/120 | play | 11 | 8 |

Only the existing `12/40` test expectation changed: 5 to 6 columns, measured
from the new metrics. No layout formula was changed to force a target width.

## Verification

| Command | Result |
| --- | --- |
| `node script/sync-capsule-glyphs.mjs` | PASS, 14 entries; deterministic rerun |
| `bun run typecheck` | Exit 0 |
| `bun run check:package` | PASS, including build and singleton/export checks |
| `bun test` | 970 pass, 0 fail, 265158 assertions, 50 files, 63.80s |
| `bun pm pack --dry-run` | Exit 0, 7 files, 2.14 MB unpacked |
| `git diff --check` | Exit 0 |
| `IOLAUS_QA_CHROME_EVIDENCE=.iolaus/evidence/tui-capsule-font-chalkboard bun --preload @opentui/solid/preload tests/fixtures/pixel-capsule-render.tsx` | PASS |
| `node script/qa-tui-responsive.mjs .iolaus/evidence/tui-capsule-font-chalkboard/qa-tui-responsive` | PASS, OpenCode v2.5.0 |

The initial focused test correctly failed on the old `12/40` width expectation;
the full suite above passed after correcting it to the measured value.

## Native Samples And Live QA

`pixel-capsule-native-samples.png` contains actual NativeImage buffers from the
native renderer fixture. Visual inspection confirmed rounded Chalkboard glyphs,
readable ratios, and unclipped centered pills in light/dark at 20x44, 12x24 and
30x44. These are native raster samples, not physical terminal screenshots.
The fixture also tests 16x44 and 24x48, Kitty/Sixel protocols, image-error,
tmux/plain/unresolved-Sixel fallbacks, and one-row pixel/two-row text Composer.
All 259 observed image sources retired; listener counts stayed [2,1,1] for
12/200-badge refreshes and returned to baseline on unmount.

The live responsive driver exercised the final build in an isolated HOME/XDG
standalone OpenCode session via tmux. It verified list/dialog navigation,
split/page layouts and resizes, Markdown scrolling/tabs, selection, keyboard and
mouse controls, draft entry, and fork/join connectors. This live tmux path uses
text fallbacks; the native renderer fixture verifies the pixel path.
`qa-tui-responsive/receipt.json` records all checks and isolation evidence.
Host configuration stayed unchanged; all opened databases were sandbox-only.
The sandbox, mock server and tmux server were removed/stopped, with no forced
cleanup and zero surviving QA processes. Raw logs and repetitive frames were
removed; the original receipt remains intact.

Context7's Pillow documentation lookup was unavailable due to monthly quota;
the installed Python/Pillow generator and positive/negative face probes verified
the API usage directly. No commits or pushes were made.
