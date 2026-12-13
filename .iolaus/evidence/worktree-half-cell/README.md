# Worktrees · half-cell badge spacing

Base `fb54b3c`, Bun 1.4.5, OpenCode 2.5.1. The [light](light/receipt.json) and [dark](dark/receipt.json) receipts identify the final bundles.

- `bun test tests/tui-worktree-strip.test.ts` measures the painted bounds of each badge. At 13×34 pixels per cell, 4/15/5 + merge and link + merge have 7 px gaps. Adding link + claim + 2 makes the widest strip 7 cells; its shared status column occupies 8 cells including separation from ahead. Filtering recomputes that width. Selection does not.
- `bun --preload @opentui/solid/preload tests/fixtures/homerepo-dialog-render.tsx` checks the actual OpenTUI image buffers in Kitty and Sixel modes and confirms a 7 px gap for all four pairs, including on the selected backdrop. It also checks fallback after image failure, fixed drift positions, narrow layouts, theme contrast and listener cleanup.
- `IOLAUS_QA_THEME=light node script/qa-tui-homerepo.mjs <fresh-dir>` and its dark counterpart passed 11 checks each in isolated real OpenCode sessions. tmux uses whole-cell symbols rather than pixel spacing. `node script/qa-tui.mjs <fresh-dir>` and `node script/qa-tui-responsive.mjs <fresh-dir>` also passed. All four runs removed their sandboxes and stopped their QA processes and mock servers.
- Frozen install, typecheck, `bun run check:package`, `bun test` (1,312 passed across 67 files), `bun pm pack --dry-run` and an isolated Node import of `dist/prompts.js` from the unpacked archive passed. The temporary archive and checkout were removed.
