# Recent model strip · continuous frame checks

The reported gap was one terminal column (17 × 44). Its 319 non-background pixels matched the right half of the preceding OpenAI icon. The old renderer made separate placements for the two model icons and the progress badge, leaving the gap unpainted. Its provisional `2/2` badge used four cells, versus five at the reported geometry. This reproduces a one-cell layout change, not the user's terminal compositor.

## Reproduction and checks

- `bun --preload @opentui/solid/preload tests/fixtures/sidebar-placements.tsx` — real OpenTUI CLI renderer with an in-memory Kitty stream. No provisional uploads or placements before the terminal size reply. One 10-column (170 × 44) right-hand placement after the reply. No image traffic on an identical RPC snapshot. A one-column move deletes the old placement before reusing its image and placement IDs.
- `IOLAUS_QA_SIDEBAR_EVIDENCE=.iolaus/evidence/recent-pixel/renderer bun --preload @opentui/solid/preload tests/fixtures/sidebar-render.tsx` — Kitty and Sixel image buffers, 17 ↔ 18 px cells, width changes, active card insertion/removal, hover, data refresh, disposal and fallback. At 17 × 44 both protocols produced identical buffers. The 748 pixels between the second icon and `2/2` were all opaque panel RGB (242, 242, 242). The OpenAI icon, gap and progress matched the normal screenshot at native size. Source screenshots are not tracked.

## Isolated OpenCode v2.7.0

TUI build `c1040436019562ba5f7d5510eba3459e50508803af6f6c3ab2986607b7d5b66c`. Each driver ran with a fresh evidence directory, isolated HOME/XDG state and mock providers. Sandboxes and tracked processes were cleaned up, with host configuration unchanged.

- `node script/qa-tui.mjs` — PASS, including the [native host icon probe](verified-host/model-icons-host.json).
- `node script/qa-tui-responsive.mjs` — PASS, 17 checks.
- `node script/qa-tui-homerepo.mjs` — [PASS, 16 checks](final-worktrees/receipt.json).

Identical snapshots with a review badge initially triggered delete/upload/place for the 85 × 44 badge. Snapshot checks now assert zero Kitty traffic with or without a review and a new image on a changed verdict. `bun test` passed 1830/1830 when run alone. A concurrent run had two 5-second Git test timeouts and missed the list close hover; the isolated reruns passed without changing code or timeouts.

The host probe simulates terminal capabilities. Neither it nor the stream fixture verifies physical WezTerm screen output.
