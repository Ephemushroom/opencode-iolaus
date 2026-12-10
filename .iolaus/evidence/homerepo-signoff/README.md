# Home Repo DB, Worktree Tools, Flow `baseRef`, and `/start-work` Targets — Final Sign-Off

Verified on **OpenCode `v2.5.1`** (`/opt/homebrew/bin/opencode`) in isolated `HOME` / `XDG_*` / `IOLAUS_HOME` sandboxes against the final build:

- `dist/index.js` SHA-256: `dfa0e0e10d2a48f2c9511dd47af38681ea5193be1f7fa5d20c74c7659875212b` (previous sweep before nested `homeRepo.homes[]` refactor: `f6226a0471977ddb7ccaef85dc12422ddaa8c378b09f1862bcf69887770966ad`; `qa-homerepo-skill`, `qa-homerepo-tools`, and `qa-prompt-lanes` were rerun on `dfa0e0e1...`)
- `dist/prompts.js` SHA-256: `b20a6a03b37fbf4b07c4f5972fcea281e4cfff0a54330b6ad8cdf33d42f46433`
- `dist/tui.js` SHA-256: `26044ca505e591bf385948af05ec36072e39409a9748e8f7db8fb206ee3a669f`

## Build, Package & Unit Checks

| Check | Verdict | Details |
| --- | --- | --- |
| `bun install --frozen-lockfile` | PASS | 302 installs checked cleanly |
| `bun run typecheck` | PASS | `tsc --noEmit` exit 0 |
| `bun run check:package` | PASS | Package files, entrypoints, exports, host singletons verified |
| `bun test` | PASS | 1,169 pass, 0 fail across 56 files (281,854 expect calls) |
| `bun pm pack --dry-run` & external tarball `dist/prompts.js` import | PASS | 8 release files (2.34 MB unpacked); `UNPACK_IMPORT_PASS 15`; temp tarball/dir removed |

## Live OpenCode `v2.5.1` QA Suite

| Driver | Evidence | Verdict | Notes |
| --- | --- | --- | --- |
| `qa-homerepo-skill.mjs` | [../homerepo-skill/receipt.json](../homerepo-skill/receipt.json) | PASS | 8 checks; skill `autoinvoke: false`, ambient filtering, explicit attach, user override |
| `qa-homerepo-tools.mjs` | [../homerepo-tools/final/receipt.json](../homerepo-tools/final/receipt.json) | PASS | `tools.homerepo` lifecycle, `external_directory` & role/Flow-child denials, Flow `baseRef` pin |
| `qa-prompt-lanes.mjs --compact` | [../homerepo-skill/prompt-lanes/receipt.json](../homerepo-skill/prompt-lanes/receipt.json) | PASS | 174 assertions, 0 failures across vendor/agent/mode lanes |
| `qa-start-work-home-repo.mjs` (legacy) | [../start-work-targets/final-legacy/receipt.json](../start-work-targets/final-legacy/receipt.json) | PASS | Cross-repo serialization/parallelism, reviews, gate, mocked PR |
| `qa-start-work-home-repo.mjs --targets` | [../start-work-targets/final-targets/receipt.json](../start-work-targets/final-targets/receipt.json) | PASS | Borrowed `**Worktree:**` + pinned `**Base ref:**`, claims released, only created checkout removed |
| `qa-home-repo.mjs` | [../flow-base-ref/qa-home-repo/receipt.json](../flow-base-ref/qa-home-repo/receipt.json) | PASS | 14 checks including reference MCPs, nested checker, and real TUI cards |
| `qa-roles.mjs` | [../homerepo-roles/receipt.json](../homerepo-roles/receipt.json) | PASS | 49 checks across roles, goals, tier boundaries, and Cut X guards |
| `qa-live.mjs` | [../homerepo-live/receipt.json](../homerepo-live/receipt.json) / [../homerepo-live-template/receipt.json](../homerepo-live-template/receipt.json) | PARTIAL (2 external/script items resolved below) | `template` passed on rerun ([receipt](../homerepo-live-template/receipt.json)) after tightening `qa-live.mjs` line 106 mock matcher; `mcps-librarian` hit external public `mcp.context7.com` anonymous monthly quota (`Monthly quota exceeded`) |
| `qa-tui.mjs` | [tui/receipt.json](tui/receipt.json) | PASS | Native TUI loaded, navigation, dialogs, cleanup |
| `qa-tui-responsive.mjs` | [tui-responsive/receipt.json](tui-responsive/receipt.json) | PASS | 17 responsive layout, Scheme A, Markdown, and resize checks |
| `qa-dag-recover.mjs` | [dag-recover/receipt.json](dag-recover/receipt.json) | PASS | 5 checks: mid-run plugin reload recovery, C2, cancel keybind |
| `qa-flow-communication.mjs` | [communication/receipt.json](communication/receipt.json) | PASS | 18 checks, 92 requests: questions, gates, holds, notices |
| `qa-flow-steering.mjs` | [steering/receipt.json](steering/receipt.json) | PASS | 37 checks: steer idempotency, identity fencing, refusal rules |
| `qa-owner-rescue.mjs` | [owner-rescue/receipt.json](owner-rescue/receipt.json) | PASS | Fallback + owner-model rescue + steered fallback |
| `qa-subagent-batches.mjs` | [subagent-batches/receipt.json](subagent-batches/receipt.json) | PASS | 10 checks: request/flow/follow-up batch grouping |

All QA sandboxes, mock servers, tmux sockets, and child process groups were cleaned up, and host `~/.config/opencode` / `~/.iolaus` files stayed untouched.
