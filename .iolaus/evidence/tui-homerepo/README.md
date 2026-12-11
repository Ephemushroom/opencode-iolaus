# Home Repo TUI Support (Option B) QA Evidence

- **Host**: `opencode v2.5.1`
- **Branch / Worktree**: `iolaus/tui-homerepo` (`/Users/Bryan/Programme/Project/AI/opencode-iolaus-wt/tui-homerepo`)
- **Final Build Hashes (SHA-256)**:
  - `dist/index.js`: `eac144de30518f9a020bef360578d1182b30361f640948e54c04e9ecf59a3292`
  - `dist/prompts.js`: `b20a6a03b37fbf4b07c4f5972fcea281e4cfff0a54330b6ad8cdf33d42f46433`
  - `dist/tui.js`: `ac6f00761d663b9b355d8bf58a585a54af03d28b93ef47a7e006012ca0cf976e`

## Commands & Verdicts

| Check | Command | Verdict |
| --- | --- | --- |
| Typecheck | `bun run typecheck` | PASS |
| Build & Package Contract | `bun run check:package` | PASS |
| Full Unit & Integration Suite | `bun test` | PASS (1186 pass, 0 fail across 58 files) |
| Pack Dry-Run & Isolated Unpack | `bun pm pack --dry-run` + external tarball import of `dist/prompts.js` | PASS (15 exports, tarball & temp dir removed) |
| Native OpenTUI Render Fixture | `IOLAUS_QA_CHROME_EVIDENCE=.iolaus/evidence/tui-homerepo bun --preload @opentui/solid/preload tests/fixtures/homerepo-dialog-render.tsx` | PASS (dark/light 150/94/70/40 zero-overflow, AA contrast, F2 filters, HomeRepoEntry, NodeDetails provenance) |
| Live TUI Home Repo QA (Dark) | `IOLAUS_QA_THEME=dark node script/qa-tui-homerepo.mjs .iolaus/evidence/tui-homerepo/live-dark` | PASS (6/6 checks) |
| Live TUI Home Repo QA (Light) | `IOLAUS_QA_THEME=light node script/qa-tui-homerepo.mjs .iolaus/evidence/tui-homerepo/live-light` | PASS (6/6 checks) |
| Live TUI Regression | `node script/qa-tui.mjs .iolaus/evidence/tui-homerepo/qa-tui` | PASS |
| Live TUI Responsive Regression | `node script/qa-tui-responsive.mjs .iolaus/evidence/tui-homerepo/qa-tui-responsive` | PASS (17/17 checks) |
| Live Home Repo Integration Regression | `node script/qa-home-repo.mjs .iolaus/evidence/tui-homerepo/qa-home-repo` | PASS (14/14 checks) |
| Diff Hygiene | `git diff --check` | PASS |

## Key Positive & Negative Assertions

- Home Repo sidebar renders `⎇ Worktrees <n>` symmetrically with `◈ All flows <n>` with zero truncation in a 34-column sidebar, refreshed immediately via `homeRepoChanged` RPC events when local references finish loading.
- Single-repo workspaces omit the sidebar `Worktrees` entry completely and show a calm empty state (`No local references configured in this workspace.`) on `<leader>h`.
- `HomeRepoDialog` (`<leader>h` / palette `Iolaus Home Repo: worktrees`) displays the H3 segmented tray (`All`, `Warnings`, `Bound`), AA-contrast active tab, repo dividers with main-checkout warning summaries, non-default semantic tags only (no `clean`/`linked`, no false `outside` warning on main checkouts), live filter cycling (`f`), live Git refresh (`r`), and metadata-only unbinding (`u`, worktree files untouched on disk).
- `NodeDetails` renders a single compact `Base` row (`origin/main (<short-oid>)`) for pinned Flow worktrees and `Target` provenance for authorized `/start-work` borrowed/pinned/PR nodes, omitted on ordinary nodes.

## Isolation & Cleanup

- All live sessions ran in isolated temporary `HOME` / `XDG_*` / `IOLAUS_HOME` sandboxes.
- Host `~/.iolaus/iolaus.json`, `~/.config/opencode/opencode.json`, and `~/.config/opencode/cli.json` hashes were verified unchanged before and after every live run.
- All QA tmux servers, mock HTTP servers, sandbox directories, and child processes were stopped and removed (`survivors: []`, `sandboxRemoved: true`).

## Retained Artifacts

- `live-dark/receipt.json`, `live-dark/01-sidebar.txt`, `live-dark/02-homerepo-dialog.txt`, `live-dark/05-node-details-base.txt`, `live-dark/06-single-repo-empty.txt`
- `live-light/receipt.json`
- `homerepo-renderer-samples.txt`
- `qa-tui-receipt.json`, `qa-tui-responsive-receipt.json`, `qa-home-repo-receipt.json`
