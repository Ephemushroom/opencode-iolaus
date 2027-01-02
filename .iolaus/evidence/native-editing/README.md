# Native editing · 01–02

Base: `origin/dev` `02eb046`. OpenCode 2.7.0 · macOS arm64 · Bun 1.5.0 · ast-grep 0.51.4. Only the task checkout was built. The existing `dev` installation and the user's config were not replaced. The proposed preview-only switch is **not** part of this change: authorized `rewrite` and `scan` fixes remain supported.

| Final artifact | SHA-256 |
| --- | --- |
| `dist/index.js` | `a210a751a39a61b07b89fe6322d7155dac9d4eef16b331c6cdcf6a13ef629cc0` |
| `dist/prompts.js` | `d1b26d9e9409a1882b6b07560d66731774593db1c0f3431dae2c2b993bf50000` |
| `dist/tui.js` | `6285891138bf499c1e90f959d5d41e7d03a203e145b12c85bcea4e7d2e31e935` |

`bun install --frozen-lockfile`, `bun run typecheck`, `bun run check:package`, `bun test` (1,862 passed, 0 failed, 137 files), `bun pm pack --dry-run` (35 files) and `git diff --check` passed. Bundle hashes were unchanged after the pack check. The tracked diff passes `git apply --check` against local `dev` `b991f25`; the two new evidence files do not collide. This is a preflight, not a merged checkout test. The standard unit suite includes read-only public GitHub cases when locally authenticated. The host matrix below excludes unrelated external-service probes.

## Before and after

Compared `01-red` (new probes on the original `2443fe4` server bundle) with `final-native` on the same host and model, matched isolated project layout, roles and permissions. Counts are UTF-16 code units of the emitted `tools.ast_grep.*` signature blocks including their descriptions, measured from each bullet to the next tool/namespace. The one-time discovery column is the returned JSON for the permitted paths plus **one** requested signature, not an estimate of inference cost.

| Scenario | Baseline → final, initial and subsequent instructions | Discovery result |
| --- | ---: | ---: |
| `astgrep-rewrite` (writer) | 6,889 → 0 | 3,049 characters, one extra scripted `execute` |
| `astgrep-explore` (reader) | 3,300 → 0 | 2,784 characters, one extra scripted `execute` |
| `verify-edit` (ordinary GPT patch) | 6,889 → 0 | No AST call |

The namespace introduction shrank from 390 to 103 characters. The writer discovered all three tools, Explore only search/scan. Disabled registration, missing binary and no `execute` still allowed native editing without assuming an AST tool. These are scripted loopback requests, not paid inference, measurements of user traffic, or predictions of model choices.

## Regression evidence

- The initial registration and prompt tests failed on pinned signatures and the unconditional search preference. The production fix changes discovery, not permissions. The Home Repo scenario discovers a signature before searching a registered reference.
- Native edits were refused by the planner name check for a user-owned `prometheus`. The fixture now exercises allow and host denial alongside the built-in planner's allowed ADR and denied source. Unit cases cover inherited planning, stale or unavailable identity, fork, claims and non-edit tools.
- OpenCode accepted an indented top-level patch header, but before the fix the recorded path list was empty. The paired `native-indented` and `native-context` scenarios distinguish a real header from header-like context inside an update. An unidentifiable edit cannot pass writer preflight.
- Matching truncated prefixes and a clean checker for just one root both used to support false passes. Regressions cover clipping inside a bracketed filename, partial and combined root coverage, full command evidence, and native review coverage gaps.
- A pre-existing Home Repo TUI assertion timed out despite a visible worktree. The probe now checks the current review pill, title, progress, clock and branch at their actual positions, reads text and color from one frame, and distinguishes metadata from cards. At 80 columns the two-row header can show the full branch. No TUI implementation changed.

## Host matrix

Use `node script/qa-<driver>.mjs <fresh-dir>` below this directory, plus `--compact` for `prompt-lanes`. Real sessions ran under isolated HOME/XDG with a scripted local model. Driver receipts verified cleanup; raw logs and prompts stay out of Git.

- `live` (`final-native`, 31/31): `IOLAUS_QA_ONLY=native,agent,disabled,astgrep-explore,astgrep-rewrite,astgrep-deny,user-prometheus,planner-adr,verify-edit,verify-off,verify-non-gpt,verify-without-receipts,native-user-prometheus,native-user-denied,native-indented,native-context,native-no-editor,native-planner,native-edit-write,native-multi,native-delete,native-edit-error,native-move-denied,astgrep-disabled,astgrep-missing,astgrep-no-execute`. The Responses mock used `gpt-5.5` (patch) and `claude-opus-4-8` (edit/write) model IDs. The host supplied the editors. Checked file contents, mock inputs, diagnostics and sandbox SQLite mutation/checker receipts, including deletion and disabled checks.
- `live` (`final-local`, 26/26): `IOLAUS_QA_ONLY=cross-session,mode,dag,fanin,fanin-serial,route,template,template-unavailable,ultrawork-dag,ultrawork-gateless,lanes,momus,mcps-off,gh-off,explore-shell`. No live remote MCP or authenticated GH scenarios in this driver.
- `home-repo` (15 checks): reference access, linked checkout diagnostics with a dirty root preserved, short/wide TUI views. `projects` (28): another session's claim on either move endpoint blocked the real patch, then the identical operation succeeded after release without changing the root files or unrelated draft.
- `prompt-lanes` (417), `roles` (52), `opencode-270`, `join-270`, `native-review`, `flow-efficiency` (18), `flow-communication` (20), `flow-steering` (37), `dag-recover` (5), `owner-rescue` (6), `tui`, `tui-responsive` (17), `subagent-batches` (10): passed. No Desktop or release changes; packaging sign-off is separate.
