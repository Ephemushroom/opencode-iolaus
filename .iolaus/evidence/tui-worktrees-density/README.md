# Sidebar density and Worktrees QA

OpenCode v2.5.1, Bun 1.4.5, base `fc5a9a2`. Run from the repository root with `E=.iolaus/evidence/tui-worktrees-density`. Use new subdirectories for live reruns. Receipts include build hashes, isolation and teardown. The retained screenshots are terminal text; tmux deliberately uses flat caps. See `render/homerepo-renderer-samples.txt` for supported terminal round caps and narrow layout.

## Cold open benchmark

`bun $E/bench.mjs` uses a temporary Home Repo with 10 synthetic Git repositories, 52 worktrees and 20 untracked changes, with startup sync already complete. `--baseline` runs only the old request. Timings below are one local sample, not an end-to-end SLA. They exclude setup, RPC transport and terminal painting.

| Build / pass | Elapsed | First event-loop timer | Rows | Dirty rows |
| --- | ---: | ---: | ---: | ---: |
| `fc5a9a2` via git archive, `--baseline` | 13,235 ms | not run before completion | 52 | 20 |
| Preview | 33 ms | 8 ms | 52 | not checked |
| Automatic health after preview | 319 ms | 2 ms | 52 | 20 |

Manual `r` requests registry resynchronization as well as Git checks. On an early build that also did this on open, the health pass took 2,530 ms and the first timer fired after 2,155 ms. A populated, available registry is now reused on open only.

## Verification

- `bun install --frozen-lockfile`, `bun run typecheck`, `bun run check:package`, `bun test` (1,259 passed, zero failed, 60 files), `bun pm pack --dry-run`, actual pack and external Node import of `dist/prompts.js` (15 exports) passed. The renderer fixtures accept `IOLAUS_QA_CHROME_EVIDENCE=$PWD/$E/render` and `IOLAUS_QA_SIDEBAR_EVIDENCE=$PWD/$E/render`. Three two-line Recent entries and both actions fit in 11 rows including title and separator, previously 15.
- `IOLAUS_QA_THEME=dark node script/qa-tui-homerepo.mjs $E/dark` and the equivalent light run: 9/9 each. A sandbox Git wrapper holds one checkout's `status` until the real TUI displays the branches and accepts `j`. First observed preview: 118 / 122 ms respectively (two repositories; sampled at 100 ms intervals). Initial selection changes survive scan completion; `r` retains existing rows and updates the dirty count. Both runs check metadata-only unbinding, filtering, contrast, primary vs prod and single-repo behavior.
- `node script/qa-tui-responsive.mjs $E/responsive`: 17 checks passed. The first general TUI run misread the sidebar's `╮` outside the dialog as a secondary header row. The assertion now uses the dialog divider bounds; a replay also rejected deliberately injected content inside the same row.
- `node script/qa-tui.mjs $E/tui-final`: passed with the native TUI loaded, isolated databases and no surviving QA processes. All live runs used the same dist files identified by `dark/receipt.json` and `light/receipt.json`.

## Integration with dev (`bb2428a`)

On `6bb1f9d`, after merging PR #68 and reconciling the dialog-boundary assertion, the same commands passed again: frozen install, typecheck, package checks, 1,275 tests across 63 files (zero failures) and dry-run pack. The four `integrated-*/receipt.json` files cover this build: Worktrees dark/light (9 checks each, first observed preview 121/118 ms), TUI and responsive (17 checks). The server bundle changed with #68; TUI and prompts hashes are unchanged.
