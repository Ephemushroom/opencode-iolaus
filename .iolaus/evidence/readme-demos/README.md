# Native README Capture Evidence

Captured on macOS with OpenCode v2.5.1, Ghostty 1.4.0, and Bun 1.4.5.

The final full `bun run script/capture-readme-demos.ts` invocation completed
all ten PNGs with exit code 0. `receipts.json` records this positive run, including
build hashes, image hashes, dimensions, byte sizes, native Kitty emission, real
terminal pixel-size replies, and sandbox-only database handles for every scene.
All ten PNG hashes were independently checked against the receipt after the run.

The synthetic history and mock replies are demonstration data, not actual
implementation or verification results for a settings feature. No real provider
was used. HOME, XDG paths, Iolaus state, the repository, and the linked worktree
were isolated. The final sandbox was confirmed absent, with no process command
referencing it. No unrelated process was terminated.

## Final Visual Inspection

Every final dark and light PNG was opened with the image reader.

- Hero: all six cards and their full titles fit; fork/join connectors, selected
  implementation, fallback chain, verification receipt, model logos, pixel open
  and collapse controls, rounded worktree badges, and Markdown are visible.
- All Flows: two Active plus four Recent entries, filter counts 6 / 5 / 1,
  native Flow/Calls/progress pills, and colorful logos. Natural line spacing
  separates the PostgreSQL descender from the Kimi icon on the following row.
- Sidebar: exactly one active Flow, three Recent entries including Calls, and
  the raised All flows 4 launcher with ctrl+x d are visible together.
- Composer: one C2 row, native pills, full approval text ending in Accept changes,
  full @core-api and iolaus/settings-validation badges, and Sisyphus footer.
- Review gate: all six waves from plan through pending execute fit completely;
  failed review #1, passed review #2, selected approve gate, a/r hint, and the
  theme-calibrated Approve/Reject chips are visible without scrolling.
- Both themes have readable contrast, natural glyph spacing, and no tofu,
  overlapping text, clipped target fields, or QA placeholder strings. Narrow
  sidebar history labels retain the product's normal responsive ellipses.

## Capture Geometry

No cell-width or cell-height adjustments are applied. Hero, All Flows, and
Sidebar request 160x45 at 14pt. Review gate requests 160x56 at 12pt and fits
without negative spacing. Composer requests 150x34 at 14pt: the tested 140-column
layout still truncated the branch, so ten columns were added rather than changing
product code or shortening the run title. Ghostty exposes one extra column due
to its padding/window rounding; measured sizes are recorded in the receipt.

| Asset under docs/assets/ | Pixels | Bytes |
| --- | --- | ---: |
| flow-graph-details-dark.png | 2768x1698 | 538078 |
| flow-graph-details-light.png | 2768x1698 | 539486 |
| all-flows-dark.png | 2768x1698 | 464138 |
| all-flows-light.png | 2768x1698 | 463795 |
| workspace-sidebar-dark.png | 2768x1698 | 402699 |
| workspace-sidebar-light.png | 2768x1698 | 402180 |
| workspace-composer-dark.png | 2598x1290 | 262321 |
| workspace-composer-light.png | 2598x1290 | 259962 |
| review-gate-dark.png | 2288x1824 | 399776 |
| review-gate-light.png | 2288x1824 | 400927 |

Total: 4,133,362 bytes. Images remain lossless native-resolution PNGs.

An intermediate run exposed a partial JSON read during a PTY resize. The proxy
now publishes dimensions with an atomic rename; the subsequent full run passed.
Earlier lock-screen failures are superseded by this unlocked positive capture.
The lock-screen preflight and owned-process cleanup remain in the script.

## Checks

- `bun run typecheck`: passed after the final script change.
- Embedded Python PTY proxy: syntax compilation passed.
- `bun test tests/tui-view.test.ts tests/dag-view.test.ts`: 77 passed, zero failed,
  3,752 assertions.
- `bun run script/capture-readme-demos.ts`: all ten captures, exit code 0.
- `--help`: printed updated usage.
- `git diff --check`: passed.
- Previous implementation baseline: build, package check, and all 1,064 tests
  passed; this polish pass did not modify runtime source or built artifacts.

No source, README, package manifest, or package-checker files were edited.
No commits were made. No remaining capture blockers.
