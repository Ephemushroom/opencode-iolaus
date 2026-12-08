# Modular Refactor Sign-Off

Milestone 6, 2026-12-08, branch `iolaus/modular-refactor`, starting at `92ceebdb378b212bb27866f72c404e2d531750e3`.
Host: OpenCode 2.4.6 (`/opt/homebrew/bin/opencode`), Bun 1.4.5, Node 24.20.0, macOS.

## Scope

Synchronized README source ownership, workflow/template descriptions and verification instructions; tightened AGENTS paths and boundaries without expanding its length. No production source or dependency changes in M6. Repaired the seven stale `qa-live.mjs` assumptions recorded in M3, then reran the complete driver, including network probes.

## Standard Checks

| Command | Result |
| --- | --- |
| `bun install --frozen-lockfile` | PASS; 302 installs across 315 packages, no changes |
| `bun run typecheck` | PASS; exit 0 |
| `bun run check:package` | PASS; three entrypoints, 15 prompt exports, five host-singleton externals |
| `bun test` | PASS; 853 tests, 0 failures, 91,205 assertions across 46 files |
| `bun pm pack --dry-run` | PASS; seven files, 2.0 MB unpacked |
| `bun pm pack` and isolated tarball smoke | PASS; 120 renderings, all 15 exports, empty-variant rejection |
| `node --check script/qa-live.mjs` | PASS |
| `git diff --check` | PASS |

The package payload is `package.json`, `README.md`, `LICENSE.md`, `NOTICE.md`, and `dist/{index,prompts,tui}.js`. The package checker reports `verdict: PASS` for all three entrypoints and the host singletons `@opencode/plugin`, `@opentui/core`, `@opentui/solid`, `solid-js`, and `effect`.

The [package smoke receipt](m6/package-smoke.json) retains exact pack output, archive SHA-256 and the executable driver. It unpacked into `/private/var/folders/cy/qc1d9pgd1hq599hhhw_z2l2w0000gn/T/opencode/pack-smoke-*`, checked that neither the package nor any ancestor had `node_modules`, and imported `dist/prompts.js` in a fresh Node process with empty `NODE_PATH`/`NODE_OPTIONS`. No workspace package was present. The tarball and temporary directory were removed in `finally`.

## Final Live QA

Each command below was run as `node script/<driver> .iolaus/evidence/modular-refactor/m6/raw/<directory>`; prompt lanes additionally used `--compact`. Every driver exercised real isolated OpenCode sessions against the final `dist/`, with local mock models. `qa-live` also made real read-only remote MCP and GitHub calls.

| Driver | Directory | Final Verdict | Compact Receipt |
| --- | --- | --- | --- |
| `qa-live.mjs` | `live-final` | PASS, 31 checks | [live.json](m6/live.json) |
| `qa-prompt-lanes.mjs --compact` | `prompts` | PASS, 173 checks | [prompts.json](m6/prompts.json) |
| `qa-roles.mjs` | `roles` | PASS, 47 checks | [roles.json](m6/roles.json) |
| `qa-tui.mjs` | `tui` | PASS, 65 named captures | [tui.json](m6/tui.json) |
| `qa-tui-responsive.mjs` | `responsive` | PASS, 15 checks, 28 captures | [responsive.json](m6/responsive.json) |
| `qa-flow-communication.mjs` | `communication` | PASS, 15 checks | [communication.json](m6/communication.json) |
| `qa-flow-steering.mjs` | `steering` | PASS, 37 checks | [steering.json](m6/steering.json) |
| `qa-dag-recover.mjs` | `recover` | PASS, 4 checks | [recover.json](m6/recover.json) |
| `qa-owner-rescue.mjs` | `rescue` | PASS, 3 checks | [rescue.json](m6/rescue.json) |
| `qa-subagent-batches.mjs` | `batches` | PASS, 10 checks | [batches.json](m6/batches.json) |

Coverage includes positive and refused tool/role/tier paths, dependency inputs and provenance, concurrency, conditional skips, dynamically grown reviews, native batches, same-session rescue, admission races, cancellation, reload recovery, owner wake/reply, and real tmux keyboard/mouse navigation. TUI checks cover narrow and wide layouts, Markdown, scrolling, draft restoration, forms, gates and history pagination. Two inspected captures are retained: [graph](m6/wide-graph.txt) and [details](m6/wide-details.txt).

Large raw logs, traces and captures were moved out of the worktree after completion to `/private/var/folders/cy/qc1d9pgd1hq599hhhw_z2l2w0000gn/T/opencode/qa-m6-20261208-raw/`. Original absolute paths in receipts identify their capture location; append the driver's directory to this archive to find the raw files now. Committed receipts are self-contained; the temporary archive is not a release dependency.

## Failures And Corrections

- The [initial live run](m6/live-initial.json) had 24 passes and seven failures, matching the previously recorded harness mismatches. Assertions now read the latest `iolaus.dag.inputs` instruction entry alongside session history. The mock classifies the latest user task, opts into review, and returns distinct first/second blockers so the continuation-judge probe is reached rather than intentionally stopped by repeated-blocker detection. The read-only catalog assertion accepts the host's partial-display suffix while still requiring two tools and forbidding rewrite. No probe was deleted; all 31 passed on the full rerun.
- The [initial package driver](m6/package-smoke-initial.json) imported successfully but called `renderCategory` with an object instead of its string model argument. Correcting the driver to the existing public signature produced the final PASS; no library change was needed. Both attempts removed their tarball and smoke directory.
- The automatic comment checker flags the pre-existing intentionally invalid comment string in the verification-error QA fixture. It is test input, not a newly introduced explanatory comment. Syntax, type checking and the live positive/negative verification probes pass.

## Isolation, Cleanup And Build Identity

[Cleanup](m6/cleanup.json) checks 68 recorded PIDs: none remain. There are no new OpenCode processes or QA working directories. All eight pre-existing user OpenCode processes were preserved; zero stray QA processes does not mean terminating unrelated user sessions. Every driver reports sandbox cleanup.

Host config/auth hashes are unchanged. Real TUI file-descriptor checks show only sandbox databases. The real host database hash changed during the TUI run while the same pre-existing user processes remained attached; this is recorded in `tui.json`, not hidden or presented as byte-for-byte host database stability. QA did not write that database. Local mock tests verify runtime contracts, not external-model compliance or reliability.

The [summary](m6/summary.json) and cleanup receipt confirm identical bundle hashes before live QA and after the final pack rebuild:

| Bundle | SHA-256 |
| --- | --- |
| `dist/index.js` | `182fef86a6e50af4c16c5f48fd7148f1b017a96f6d3e3b997c64bb9e20468200` |
| `dist/prompts.js` | `86f8cdeb6c83eba083ef97f227db31ffcc24f2af5c75b15b6ad52406a5f2116b` |
| `dist/tui.js` | `eadb0be0b988d88c71484dc301d83adf755b0f51ada48bc28cb5d339d006315d` |

Earlier milestones: [M2A](../modular-refactor-m2a-live/README.md), [M2B](M2B.md), [M3](M3.md), [M4](M4.md), [M5](M5.md). M1 verification is recorded in commit `81313f5`. No push or merge is part of M6; the branch remains for review and user sign-off.
