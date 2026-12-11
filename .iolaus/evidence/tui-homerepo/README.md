# Home Repo TUI Support (Option B) — Integrated QA Evidence

Merge commit `52cd759` joins Scheme B (`40baf28`) with `dev` (`fb929ae`: `tui-sidebar-v2`, prompt modernization, and M1–M3 Home Repo PRs #64/#65/#66).

## Build Hashes (SHA-256)

| File | SHA-256 |
| --- | --- |
| `dist/index.js` | `b484a6a75c9dc6da084b6299f5b37d5972cad4b6da61ebb41428cdd6430fbc3b` |
| `dist/tui.js` | `4319e1bb07c4ad88744badda0ddbc6be937198092a02d2f409359edf11698c33` |
| `dist/prompts.js` | `21d6bff5fb4bb9de759683cb84f22da5871c9f2048c95eecd7fdd8504144e1ca` |

- **Host:** `opencode v2.5.1`
- **Worktrunk:** real upstream `wt v0.84.0` (`/opt/homebrew/bin/wt`)
- **Verdict:** `PASS` across all unit, renderer, and isolated live sandbox QA checks.

## Verification Matrix

| Check | Verdict | Receipt / Artifact |
| --- | --- | --- |
| `bun run typecheck` | PASS | `receipt.json` |
| `bun run check:package` | PASS | `receipt.json` |
| `bun test` | PASS (1,252 pass, 0 fail, 59 files) | `full-tests.log` |
| `bun test tests/tui-dialog-modules.test.ts` | PASS (7/7 OpenTUI fixtures, AA ≥ 4.5, zero overflow) | `integrated-render/homerepo-renderer-samples.txt` |
| `bun pm pack --dry-run` + isolated tarball import | PASS (8 files, 15 `dist/prompts.js` exports) | `receipt.json` |
| `script/qa-tui-homerepo.mjs` (Dark & Light) | PASS (7/7 each: sidebar-v2 entry, 0-Flow Home Repo entry, single-repo omission, `set:live`, `jj`, real `wt`, `↑/↓`, filters, metadata-only `u` unbind, unified `Base`) | `integrated-dark/`, `integrated-light/receipt.json` |
| `script/qa-tui.mjs` & `script/qa-tui-responsive.mjs` | PASS (17/17 responsive) | `integrated-tui/receipt.json`, `integrated-responsive/receipt.json` |
| `script/qa-home-repo.mjs` | PASS (14/14) | `integrated-home-repo/receipt.json` |
| M1–M3 live regression (`qa-homerepo-worktrunk`, `qa-homerepo-cleanup`, `qa-homerepo-sets`) | PASS (3/3, 12/12, 7/7) | `review-m1-worktrunk/receipt.json`, `review-m2-cleanup/receipt.json`, `review-m3-sets/receipt.json` |
| `git diff --check` | PASS | — |

## Isolation & Cleanup

- Every live QA run used isolated temporary `HOME`, `XDG_*`, and `IOLAUS_HOME` sandboxes; host config hashes were verified unchanged and all QA processes/sandboxes were cleanly removed.
