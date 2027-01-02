# Native editing · P2: preview-only structural tools

OpenCode 2.7.0 · macOS arm64 · Bun 1.5.0 · ast-grep 0.51.4. Branch `iolaus/native-editing` from `02eb046`, continuing the [01/02 build](../native-editing/README.md). The earlier receipt describes the pre-migration behavior. Model responses here are scripted over loopback in isolated HOME/XDG directories. No paid inference or live session changes.

| Tested artifact | SHA-256 |
| --- | --- |
| `dist/index.js` | `7b6fd5db675ef77d56ebf516650d02ce845767f54334fff14164be62adf339f2` |
| `dist/prompts.js` | `d1b26d9e9409a1882b6b07560d66731774593db1c0f3431dae2c2b993bf50000` |
| `dist/tui.js` | `6285891138bf499c1e90f959d5d41e7d03a203e145b12c85bcea4e7d2e31e935` |

## Observed behavior

- Final `bun test` on Bun 1.5.0: 1,863 passed, 0 failed across 137 files (408,565 assertions). The full suite is separate from the isolated host scenarios below.
- Red: before P2 an empty preview on `apply: true` returned success; live writer requests could still apply changes. The direct rejection probe and the CLI argument probe both failed on that build. An additional regression reproduced an unknown reference lookup before rejecting an unsupported `apply` on search.
- `IOLAUS_AST_GREP_BIN=/not-installed/ast-grep bun test tests/ast-grep.test.ts -t 'legacy apply|one JSON pass|preview scope|discoverable'`: 4 tests passed, no dependency on a real binary. The instrumented executable was not started for rejected writes. Valid previews used a single JSON process apiece with a path separator. The built server contains `PREVIEW_ONLY` but no `--update-all`, apply argument builders or mutation-pass hooks.
- `bun test tests/{ast-grep,receipts,roles,verify,registration,prompt-contract,plugin-bootstrap}.test.ts`: 254 passed. Real-binary coverage includes zero matches, truncated results, inline and file YAML with fixes, preview text and byte-for-byte source checks. The host retains the `edit` visibility requirement for rewrite; scan and search still use `grep`. No broadening of reference access.
- `final-native`: the model sees an 80-character namespace line and no pinned AST signatures. Ordinary and user-defined writers, planner ADR paths and fix-bearing scans all returned `PREVIEW_ONLY` at preflight when the tool received `true`; no successful mutation, checker receipts or implicit edits. Earlier host and role refusals remain independent. The mock sends the old client input shape; no existing live session is replayed.
- Both handoff cases showed `execute` (discover), `execute` (preview two replacements), `read`, then a separate `patch`. One case changed the second nested argument from `4` to `40` between preview and read. The native patch preserved `40`. Only the patch recorded a mutation; the fixture deliberately triggered two TS2345 diagnostics, returned to the model and recorded by one failed checker. This demonstrates the handoff, not automatic replay or an atomic edit guarantee.

## Reproduction

Use a fresh evidence subdirectory for each `node script/qa-live.mjs <dir>` run. Raw prompts, traces and temporary fixtures are excluded from Git.

- `final-native` (35 checks): `IOLAUS_QA_ONLY=native,agent,disabled,astgrep-explore,astgrep-rewrite,astgrep-deny,user-prometheus,planner-adr,astgrep-scan,astgrep-scan-file,astgrep-native,astgrep-native-drift,verify-edit,verify-off,verify-non-gpt,verify-without-receipts,native-user-prometheus,native-user-denied,native-indented,native-context,native-no-editor,native-planner,native-edit-write,native-multi,native-delete,native-edit-error,native-move-denied,astgrep-disabled,astgrep-missing,astgrep-no-execute`.
- `final-local` (26 checks): `IOLAUS_QA_ONLY=cross-session,mode,dag,fanin,fanin-serial,route,template,template-unavailable,ultrawork-dag,ultrawork-gateless,lanes,momus,mcps-off,gh-off,explore-shell`. Both groups passed, including state isolation, mock protocol and process cleanup. Unrelated external MCP and authenticated GitHub driver scenarios were not requested.
- With `node script/qa-<driver>.mjs <fresh-dir>`: `baseline-sync` (8) and `baseline-sync --local-policy` (13) passed using file-only Git fixtures. `home-repo` (15), `projects` (28), `roles` (52), `prompt-lanes --compact` (417), `opencode-270` (11), `join-270`, `native-review` and `flow-efficiency` (18) passed. These include reference access, worktree routing, writer claims, role denials and receipt behavior.
- `flow-communication` (20), `flow-steering` (37), `dag-recover` (5) and `owner-rescue` (6) passed with cleanup. Local `dev` `b991f25` retains its separate commits. The combined tracked diff passes a read-only `git apply --check`; the new files do not collide. This is not a merged build or an update of the installed plugin.
- `tui`, `tui-responsive` (17) and `subagent-batches` (10) passed, with sandboxes removed and no surviving TUI processes. `bun run typecheck`, `bun run check:package`, `bun pm pack --dry-run` (35 files, unchanged hashes) and `git diff --check` passed. No Desktop code changed; no Desktop or release QA was run.
