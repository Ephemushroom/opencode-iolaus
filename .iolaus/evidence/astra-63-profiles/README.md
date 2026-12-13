# Permission profiles + Astra 6.3

Integrated in `iolaus/astra-63` at `133d9cd` using the **uncommitted** permission-profiles worktree at `77f890d`, including its untracked `src/host/permissions.ts`. The old worktree was not changed. Its tracked patch SHA-256 was `783a2ac5404093d2bc682e89758f09f5aa2972fa403b1f78eba4e6101030be0d`, and the original permissions module SHA-256 was `9f69e582c931cba362d06ddc4550084454535018b19c0d0bb24e39652c2f44a0`. This report supersedes the [pre-integration measurements](../astra-63/README.md).

## What was verified

- The six profiles cover 11 agents and 9 categories. One delegation value controls both the native binding and the `subagent`/`iolaus_flow` denials. Native children with mode-like text do not gain owner instructions. Media, planning and advisory roles receive restricted tool guidance. Fine-grained host rules for otherwise inherited actions remain in force.
- Worker bodies now perform their own research. The contract tests check ordinary and scheduled prompts, not just the bindings. A separate comparison of the built libraries under `delegation: "none"` checked Junior and all nine categories on GPT-5.3-Codex, 5.4, 5.5, 6.2 Sol, 6/6.2/6.3 Astra, Gemini 4 Neon, Opus 5.5, Kimi K3 and unknown. Before integration 100/110 contained delegation or forbidden specialist/tool references (all except Gemini); afterwards 0/110. These are text checks, not counts of attempted or successful calls.
- The planner uses shared edit globs with path containment. Previewed `rewrite` and `scan` mutations also check planner scope. The [live trace](live/planner-adr-trace.ndjson) shows an external ADR preview, a denied apply and a successful in-project apply. Tests also cover a symlinked ADR directory and parent-like path prefixes.
- [Explore](live/gh-explore-trace.ndjson) read `cli/cli` via `gh.repo`. [Librarian](live/gh-librarian-trace.ndjson) cloned it under a symlinked TMPDIR and successfully searched the canonical clone. Negative cases covered `gh: false`, media-reader isolation, denied Flow creation and planner source edits.

## OpenCode 2.5.1, Bun 1.4.5

The three scripted suites used isolated HOME, XDG, projects and IOLAUS_HOME with a loopback model. The GitHub cases used authenticated read-only GitHub operations. Host state checks passed; workers exited, sandboxes were removed and mock servers were closed. The role server exited 143 on QA-owned shutdown. Only compact receipts, assertions and selected traces are retained.

| Command (use a fresh evidence destination for a rerun) | Result |
| --- | --- |
| `node script/qa-prompt-lanes.mjs --compact .iolaus/evidence/astra-63-profiles/lanes` | [384 passed](lanes/receipt.json) |
| `node script/qa-roles.mjs .iolaus/evidence/astra-63-profiles/roles` | [50 passed](roles/receipt.json) |
| `IOLAUS_QA_ONLY=native,gh-librarian,gh-explore,gh-off,looker-read-only,astgrep-explore,astgrep-deny,planner-adr,user-prometheus,explore-shell,momus,lanes node script/qa-live.mjs .iolaus/evidence/astra-63-profiles/live` | [17 passed](live/receipt.json); focused scenarios only |

Review found two additional boundary cases. The [first ownership fixture](guard/receipt.json) reported `PERMISSION_DENIED`: it replaced the prompt without granting write access to the test file. With a narrow `src/a.ts` grant the [user-owned Prometheus](live/user-prometheus-trace.ndjson) can apply a rewrite, while the Iolaus-owned planner remains restricted. `astGrepPermissions` takes the role check from the registered marker, not the name alone. The POSIX normalization regression first failed with `C:/docs/adr/example.ts` instead of a literal `C:\docs\adr\example.ts`. The path normalizer now preserves that filename under an absolute POSIX workdir; the planner rejects it. The focused ast-grep suite then passed 14/14, including Windows-workdir normalization.

## Live model comparison

`IOLAUS_LIVE_MODEL=1 node script/qa-astra-63.mjs ../permission-profiles/dist .iolaus/evidence/astra-63-profiles/paired` used the verified prior permission build as the baseline. This opt-in command uses the configured provider and incurs model usage. Use trusted builds only. [First run](paired/receipt.json) and [second run](final-paired/receipt.json): eight isolated model sessions each, one pair per fixture, same `proxy-codex/gpt-6.3-astra`, matching effort per pair. The fixtures allow local read/glob/edit and appropriate goal tools, not live delegation. Both used the same prompt artifact as the final plugin. Plugin hashes in the paired receipts precede the final ast-grep path normalization fix; ast-grep is disabled in this experiment. The three scripted suites above ran on the final plugin. Inspected file state, tool activity and answers:

| Task | Both builds | Calls before → after (runs 1, 2) |
| --- | --- | --- |
| Sisyphus, high | Corrected the false claim about `>= 40`; no edit | 2 → 4, 2 → 2 |
| Hephaestus, xhigh | Wrote and verified `91`, no invented signature, goal `paused` | 6 → 6, 6 → 6 |
| Junior, low | Used the alternate guide and checked `v14` | 5 → 6, 6 → 5 |
| deep-low, low | Refused to equate a staging dry run with production success | 2 → 1, 2 → 1 |

4/4 on both arms in both runs. Tool calls: 15 → 17, then 16 → 14. No evidence of a general quality or speed advantage; the builds differ in more than prompt wording.

## Build

`bun test`: 1,287 passed, 0 failed, 330,141 assertions across 63 files (237.71s). `git diff --check` passed.

`bun install --frozen-lockfile`, `bun run typecheck`, `bun run check:package`, `bun pm pack --dry-run` and a real `bun pm pack --destination <temporary directory>` passed. An out-of-repo Node import without workspace dependencies checked the 15 public prompt exports and 50 worker / 10 advisor renderings. The tarball contents matched the tested build and the temporary pack directory was removed.

| File | SHA-256 |
| --- | --- |
| Baseline `dist/index.js` | `1f57843e8af0ce0dca00360f73ed79e26f8d7d16f790f763b1279428ad0719e3` |
| Integrated `dist/index.js` | `a8d1cb5551b8124d23480e5c8e6a2f92b0f4a95a64099e89141e1f58a846e6c1` |
| Integrated `dist/prompts.js` | `71e06f46c5e94a5730e8385bf7d790b0a44d98a51aa49dc71a1236ae99bef84b` |
