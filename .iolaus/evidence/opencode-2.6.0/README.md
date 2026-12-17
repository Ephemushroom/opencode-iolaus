# OpenCode 2.6.0 compatibility

Base `a39d605`, macOS arm64, OpenCode `2.6.0`, Bun `1.4.5`. `bun install --frozen-lockfile`, `bun run typecheck`, `bun run check:package`, `bun pm pack --dry-run` (9 files) and `git diff --check` passed. `bun test` in a sandbox HOME: 1,502 passed, 2 skipped (live GitHub), 0 failed across 95 files.

Final bundle SHA-256:

```
6a7b86b1e0fc25ead1bb9ba71db618a7846f149a88417f6cdc1c2ecdbcde59f6  dist/index.js
c82320986e9b5cfa4cc62f7bb9fdebd0151ed377d348c950147ccb71d778ee83  dist/prompts.js
6ec1566b932daf6532e34da8704dbaeff8bac12b0af6cff09f48b60e24af1cde  dist/tui.js
3139f52ee45d8e7b6dd85ce8b402c4c3c5646efbbb7106f3c8054ea046db9633  dist/workspace.js
```

## Host checks

Run `node script/qa-<driver>.mjs .iolaus/evidence/<fresh-directory>` per row. These are isolated real host sessions with local scripted providers, not model quality tests. The results include harness checks and overlap between runs; do not sum them. Sandbox teardown passed, including no surviving tracked TUI processes. Raw transcripts and machine-specific paths are excluded.

| Driver | Result | Options or coverage |
| --- | --- | --- |
| `live` | 16/16 | `IOLAUS_QA_ONLY=cross-session,native,fanin,verify-edit,verify-off` |
| `live` | 28/28 | `IOLAUS_QA_ONLY=native,agent,disabled,mode,dag,fanin,fanin-serial,route,template,template-unavailable,ultrawork-dag,ultrawork-gateless,lanes,momus,astgrep-explore,astgrep-rewrite,astgrep-deny,user-prometheus,planner-adr,mcps-off,explore-shell,verify-edit,verify-off` |
| `roles` | 52/52 | Planning, Atlas, delegation and refused nested calls |
| `flow-steering` | 37/37 | Live steering and refusal paths |
| `prompt-lanes` | 373/373 | `--compact`, including GPT-6.3 Astra owner, goal and worker |
| `tui` | PASS | Real tmux terminal, Flow controls, forms and navigation |
| `tui-responsive` | 17/17 | Responsive dialog and detail layouts |
| `homerepo-skills` | 18/18 | Inheritance, permissions, conflicts, reuse, reload and revocation; separate [host probe](probe/receipt.json) with `--probe` |
| `flow-communication` | 18/18 | Owner wakeups, notices, holds and questions |
| `dag-recover` | 5/5 | Reattachment after reload and cancellation |
| `owner-rescue` | 4/4 | Same-session continuation and exclusions |
| `subagent-batches` | 10/10 | Native subagent observation and grouping |

The cross-session fixture creates an empty native session, checks that Iolaus profiles cannot discover or use the two independent-session tools, and checks that a native `general` child cannot use them through an Iolaus ancestor. Ordinary depth-two `general` delegation still completes. No messages are sent to a real cross-session target. Target ancestry, queued and immediate prompts, and forwarded `sessionOrigin` command handling are covered by hook tests. Live GitHub and external MCP integrations were not exercised.
