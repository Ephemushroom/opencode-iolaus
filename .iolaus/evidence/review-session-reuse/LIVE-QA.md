# Review Session Reuse: Expanded Live QA

Historical pre-review report. See [Blocker Fixes](blocker-fixes.md) for the final
runtime fixes, current build hash and verification results. `flow-efficiency/`
has been refreshed against that build; other receipts below remain historical.
Do not reuse the evidence-tree `TMPDIR` setting below; that directory was removed.

All 204 final live assertions passed against `/opt/homebrew/bin/opencode`
(`opencode v2.5.0`) and freshly built `dist/`. The provider is a local deterministic
mock; sessions, Flow scheduling, RPC, SQLite state, tools, directory moves and TUI
rendering execute on the real host. No external model availability is claimed.

## Commands and Results

Run from this worktree. The three live commands and both test commands used:

```sh
export TMPDIR="$PWD/.iolaus/evidence/review-session-reuse/tmp"
export GIT_CEILING_DIRECTORIES="$PWD/.iolaus/evidence/review-session-reuse"
```

| Command | Result | Evidence |
| --- | --- | --- |
| `bun run check:package` | PASS, exit 0; built before live QA and rebuilt afterward with identical hash | `qa-package.log` |
| `bun run typecheck` | PASS, exit 0 | `qa-typecheck.log` |
| `node --check script/qa-flow-efficiency.mjs` | PASS, exit 0 | Syntax check |
| `bun test tests/flow-efficiency.test.ts` | 85 pass, 0 fail | Focused test output |
| `node script/qa-flow-efficiency.mjs .iolaus/evidence/review-session-reuse/flow-efficiency` | 16 PASS, 96 mock requests, no mock errors | `flow-efficiency/receipt.json` |
| `node script/qa-home-repo.mjs .iolaus/evidence/review-session-reuse/home-repo` | 14 PASS, including actual wide/narrow TUI | `home-repo/receipt.json` |
| `node script/qa-prompt-lanes.mjs --compact .iolaus/evidence/review-session-reuse/prompt-lanes` | 174 pass, 0 fail | `prompt-lanes/receipt.json`, `prompt-lanes/assertions.json` |
| `bun test` | 934 pass, 0 fail, 96,878 assertions across 48 files | `qa-full-tests.log` |
| `node --check .iolaus/evidence/review-session-reuse/audit-live-qa.mjs` | PASS, exit 0 | Syntax check |
| `node .iolaus/evidence/review-session-reuse/audit-live-qa.mjs` | PASS | `live-qa-audit.json` |
| `git diff --check` | PASS, exit 0 | Whitespace check |

Final `dist/index.js` SHA-256:
`cce03b4d8cbc515ce553eaaa156117d97ad46b841244e613474191a03e5de62c`.
The flow copy and prompt-lane receipt match the final build.

## Cross-Directory Evidence

Flow `67fe41f2-fe81-461f-93fd-fcce9ae183f3` executed:

```text
work-a@repoA -> work-b@repoB -> review@Home -> work-b1@repoB -> review1@Home
```

- The sandbox Home Repo is named `project`, separate from its isolated OS `home`.
- The submitted reviewer has `review: true`, both workers as dependencies,
  wildcard inputs and no authored `sessionFrom`.
- The stored reviewer inferred `sessionFrom: "work-b"`, the maximal chained worker.
- `work-b`, `review`, `work-b1` and `review1` all used session
  `ses_da672ac92ffeh6wjUUa09pBgoi`. `work-a` had a distinct session.
- The three handoffs recorded `repoB -> project -> repoB -> project` moves.
- Five real `pwd` calls matched the exact target directories. Five real Bun tests
  asserted those directories and produced successful command receipts.
- The first review's delivered `<iolaus-dag-inputs>` retained `work-a`'s payload
  and producer provenance, while omitting the reused source's redundant payload.
- Review round 1 failed; the scheduler grew one fix/review round; round 2 passed
  with delta-review instructions.
- All five turns had distinct execution tokens and matching prompt IDs/metadata.
  Every session permission list was exactly `question: deny`; each reused turn's
  receipt watermark excluded the previous turn's test receipt.

See `flow-efficiency/directory-moves.json`, `directory-moves-context.json` and
`directory-moves-handoffs.json` for the stored graph, transcript, live turn
snapshots, permissions and receipt boundaries.

The driver also verifies light-without-review, routine/heavy template reuse,
template and custom fresh opt-outs, custom inferred reuse, the 138K-token budget,
same-session model switching, repeated-blocker early termination, planning-role
isolation and the claim-receipt nudge.

## Isolation and Cleanup

- All QA sandbox writes stayed under this worktree, with isolated HOME, XDG,
  IOLAUS_HOME and TMPDIR. No host configuration was edited.
- Host configuration hashes matched before/after. Home Repo QA found zero sandbox
  sessions in both host session tables before and after.
- Flow start/end `lsof` checks found every QA database inside its sandbox.
- The final audit found zero QA sandbox processes, zero open evidence files,
  zero remaining sandbox directories and zero sessions under this evidence root
  in either user-host session table.
- The active user host's `opencode.db-wal` hash changed during the passing flow run.
  Thus bytewise immutability of all host DB files is **not** established. The
  base database and configuration hashes matched; sandbox-local open databases
  and zero sandbox sessions establish the QA isolation evidence. No unrelated
  host process was stopped to force WAL hashes to match.
- No commits or pushes were made.

## Harness Correction

The first expanded flow run failed because its input-block regex matched a
documentation mention rather than a JSON instruction entry. Narrowing the regex
to the actual JSON array fixed the harness. Its failed receipt and successful
cleanup remain in `flow-efficiency-parser-failure/`; the final passing run is in
`flow-efficiency/`. No runtime implementation changes were needed for this QA task.
