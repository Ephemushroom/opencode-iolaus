# Home Repo Worktrunk Acceleration & TUI Provenance QA (PR #1 / M1)

- **Host:** `opencode v2.5.1` (`/opt/homebrew/bin/opencode`)
- **Build SHA-256:**
  - `dist/index.js`: `e38c0edfe6c41aa4761474581f7e4c517516aefaa9bcb18b15d73960f9915d91`
  - `dist/tui.js`: `49b8145b71977ece24fd298336dcdcf3b7819846b208db3478df0207d10aaed3`
  - `dist/prompts.js`: `35e1afb772349a11b3138888161073c2561a26a9e0a678e9c3c08a94b52e35c5`
- **Verdict:** `PASS` across all 3 live isolated sandbox modes (`absent`, `stub`, `timeout`) + all 6 OpenTUI render fixtures (`render/`).

## Commands Verified

- `bun run typecheck` — PASS
- `bun run check:package` — PASS
- `bun test` — 1210 pass, 0 fail (57 files)
- `bun pm pack --dry-run` — PASS (8 files, 2.36 MB)
- `node script/qa-homerepo-worktrunk.mjs .iolaus/evidence/homerepo-worktrunk` — PASS (`receipt.json`)
- `IOLAUS_QA_CHROME_EVIDENCE=.iolaus/evidence/homerepo-worktrunk/render bun test tests/tui-dialog-modules.test.ts` — 6 pass, 0 fail (including dark/light AA contrast checks for `Base` and `Hydrate` rows in `NodeDetails`)

## Isolation & Cleanup

- All three live sandbox runs confirmed `processGone: true`, `sandboxRemoved: true`, `hostConfigUnchanged: true`, `mockClosed: true`.
- Limitation: upstream `wt` binary is not installed on this machine, so `stub` and `timeout` modes exercise the exact `execFileSync` / `--require-include` / `--format=json` / `SIGKILL` timeout boundaries using executable stubs (`cp -c` clone requested, not forced or independently verified).
