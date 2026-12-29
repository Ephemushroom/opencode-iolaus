# OpenCode v2.7.0 — runtime alignment

Base `fc86bec`, macOS, Bun 1.5.0. Real isolated OpenCode v2.7.0 hosts with temporary HOME/XDG and local provider stubs. No paid model benchmark. Only compact receipts are tracked. Individual sandbox and process cleanup is checked by the drivers.

| Final build | SHA-256 |
| --- | --- |
| index.js | `46da5f2f0466bc08d1e6de77ee429203ef5f1503606c92b07ebfa2367508326b` |
| tui.js | `1222409a33a069012af1a9a2b06244bb38168988ab833d917bae904aacb20ec3` |
| prompts.js | `50fd47623fde4b661b191fafc7d47a621589f538ef5e241004d05bb741fed9e9` |
| workspace.js | `d7c0c2c7d0a1bb7f54fbf3a0b073f30da9cd5774e7b2228bf1d0616f5cf95e7d` |

`bun install --frozen-lockfile`, `bun run typecheck`, `bun run check:package`, `bun pm pack --dry-run`, `git diff --check`: passed. `bun test`: 1,823 passed, 0 failed across 135 files.

Use `node script/qa-<driver>.mjs .iolaus/evidence/opencode-270/<fresh-case>` for each driver. The two direct entry points are `qa-opencode-270.mjs` and `qa-join-270.mjs`. Permission matrix: 11 cases including loopback fetch, rejected URL, explicitly denied execute, inherited API allow suppressed, missing session namespace. The job probe gates real bounded shell commands and a native subagent. During ordinary job settlement, RPC returns `running` with `settling: ["shell"]` and the dependent is pending. The nonpersistent command completes before the dependent sees WORKER_FINAL. Explicit persistent work does not block. Cancelling a settling node never launched its dependent.

`IOLAUS_QA_PACKAGE_ROOT=<base checkout> node script/qa-join-270.mjs .iolaus/evidence/opencode-270/<fresh-control> --baseline` reproduced a premature transition on the old build: WORKER_INTERIM reached the dependent before release. Baseline PASS means the regression was reproduced, not that its behavior was correct. The native case used 8 provider requests on each build; timing is not comparable because launch order and cold-start cost differ. A deterministic 10-idle-child unit test needs 2 waits instead of 12. This does not measure provider throughput.

Additional passing drivers: `roles --visible-plans` (52), `start-work-home-repo --targets --visible-plans` (8), `projects` (14), `team` (8), `borrows` (17), `subagent-batches` (10), `flow-efficiency`, `native-review`, `flow-communication` (20), `flow-steering` (37), `owner-rescue` (6), `prompt-lanes --compact` (417), `live` (40), `tui`, `tui-responsive` (17), `dag-recover` (5), `tui-homerepo` (14). Live QA uses its existing external read-only integrations. Native form dismissal precedes draft restoration assertions; the Code Mode probe also handles a wholly hidden session namespace.

Recovery coverage includes plugin reload, cancellation, compound report boundaries, synthetic checkpoint evidence and missing-report refusal. It does not establish complete reconstruction of all jobs after a process crash. Media cases use simulated SDK events, not actual media generation. Project identity cases exercise temporary Git repositories and simulated old/new technical IDs, not a migration of the user database.
