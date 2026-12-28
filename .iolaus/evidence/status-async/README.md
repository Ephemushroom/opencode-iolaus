# Home Repo status responsiveness

Base `52602ee`, macOS, Bun 1.5.0, OpenCode 2.6.7. Use a fresh output directory for each probe.

```sh
bun install --frozen-lockfile
bun run typecheck
bun run check:package
bun test
bun pm pack --dry-run
node script/qa-homerepo-tools.mjs .iolaus/evidence/status-async/live-06 --status-async
node script/qa-homerepo-tools.mjs .iolaus/evidence/status-async/tools-03
node script/qa-baseline-sync.mjs .iolaus/evidence/status-async/baseline-01 --local-policy
node script/qa-homerepo-sets.mjs .iolaus/evidence/status-async/sets-01
```

The two initial regression tests failed on the original implementation: `reference` was absent from the host input schema, and a timer did not run during three concurrent health checks. Both passed after the change. Other targeted checks cover live page updates, stale bindings, failed refresh, permission separation and Git identity parity.

The stress driver uses real Code Mode, local mock model responses, temporary repositories, isolated HOME/XDG/IOLAUS_HOME and a foreground `opencode serve` on loopback. It delays individual Git status reads by five seconds, not the server or monitor. Three equivalent calls must produce one dirty check per checkout, not three. The measured window must exceed the 45-second client idle threshold while `/api/info` and `/api/event` remain responsive. This tests the service, not a TUI watchdog or automatic restart. Raw driver logs stay local.

Build `dist/index.js` SHA-256 `96e3ebfac2f697cbb062d66b41dccc7a7d01908cf8f3a23e9fc7af26a88aeb1e`:

- `live-06`: PASS. 50,638 ms, 199 probes, p95 4 ms, max 19 ms, 3 heartbeats, unchanged PID 35735. One status read per checkout (31 across three repositories), plus a separate scoped query that completed in 256 ms during the load. The shorthand probe invoked Git only in the selected repository among the registered references. The `live-04` and `live-05` probes had counted host initialization in the query; `live-06` waits for the initial three-reference sync before sending the tool call.
- `tools-03`, `baseline-01`, `sets-01`: PASS. 10 tool checks, 13 local-policy/baseline checks and 7 set checks. Servers stopped, mocks closed, sandboxes removed. Stress, tools and set probes also checked that host configuration was unchanged.
- `bun test`: 1,624 passed, 0 failed across 110 files. `bun test tests/homerepo-tools.test.ts tests/home-repo-git.test.ts tests/home-repo-sync.test.ts tests/homerepo-rpc.test.ts` passed 75/75, including the additional test for cancelling active and queued Git reads. Typecheck, package check, pack dry-run (34 files) and `git diff --check` passed.
