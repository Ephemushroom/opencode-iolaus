# TUI design verification · 2026-12-14

Base `6da3d75` (dev). Bun 1.4.5, Node 24.20.0, OpenCode 2.5.1 on macOS.
The final plugin build used by both theme runs, responsive and Home Repo drivers and recovery:

```text
956e2f5411f711b16e8d9db5f859e81e214e734c96a8b4082ea5b0bd38fa4bf9  dist/index.js
71e06f46c5e94a5730e8385bf7d790b0a44d98a51aa49dc71a1236ae99bef84b  dist/prompts.js
ba62fb08baa79c2b4437c778d999871d861b2320e7e695219889be276ea99f64  dist/tui.js
```

`bun install --frozen-lockfile`, `bun run typecheck`, `bun run check:package`, `bun test` (1,318 passed, 0 failed across 68 files) and `bun pm pack --dry-run` passed. A real tarball unpacked outside the checkout contained the same TUI bundle and imported `dist/prompts.js` with 15 exports without `node_modules`. Removed the temporary archive and extracted files.

## Real host

Run `IOLAUS_QA_THEME=<light|dark> node script/qa-<driver>.mjs .iolaus/evidence/<fresh-directory>` for each theme. The drivers used isolated HOME/XDG and local model fixtures. The host and Home Repo config guards passed in the final runs. Sandboxes were removed; mock servers and tmux sessions stopped, no tracked TUI survivors. Raw captures and logs are intentionally excluded.

| Driver | Light | Dark | Observations |
| --- | --- | --- | --- |
| `tui` | PASS | PASS | 65 recorded screens each. R1 reviewing → R2 pass; waiting 4/6 → completed 6/6. Mouse and keyboard navigation, contextual keycaps, tab switches, draft/cursor restoration, approval, reply, and 508-run pagination. Review text contrast 5.82:1 light, 7.47:1 dark. |
| `tui-responsive` | PASS | PASS | 17 checks each. 80–160 columns, 24–45 rows; no-verdict review, graph/split/page transitions, Markdown, hover, scrolling and two-level Escape. |
| `tui-homerepo` | PASS | PASS | 11 checks each. Adjacent entries, keyboard legend and details, long wrapped path, refresh, metadata-only unbind, no Flow and single-repository cases. |

`node script/qa-native-compat.mjs` passed on `opencode-native v0.1.0-preview.6` with the same TUI hash, only sandbox databases and no surviving processes. [Shield samples](review-shields.png) were drawn by the production rasterizer on light/dark sample surfaces, not captured from tmux. The renderer fixtures cover 34-column failed-review gates and 40-column Composer title, progress and review retention after image failure.

## Additional regression drivers

`node script/qa-<driver>.mjs` passed for `dag-recover` (5), `subagent-batches` (10), `flow-communication` (18), `flow-steering` (37), `owner-rescue` (4), `prompt-lanes --compact` (384) and `roles` (50 on rerun after a reload interrupted the first planning case). The server and prompts hashes are unchanged from the dev baseline.

`qa-live.mjs` **32/33**: the external `mcps-librarian` integration did not complete. Context7 returned “Monthly quota exceeded” during library resolution. No change to the external check, MCP configuration, or plugin backend.

Earlier probes caught a green-chromaticity failure, stale layout assertions and a Worktrees path split across terminal lines. The final TUI passes use a dedicated review tint and check the full path across display rows. An earlier host-config hash mismatch was not reproduced on either final theme run.
