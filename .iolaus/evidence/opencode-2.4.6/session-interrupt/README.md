# OpenCode 2.4.6 Session Interrupt QA

`receipt.json` records 11 passing checks through real Code Mode calls in an
isolated OpenCode v2.4.6 server with a local mock model. `qa.mjs` is the driver;
`requests.json` retains commands and tool outputs, and `server.log` is redacted.
HOME, XDG directories, temporary files and databases stay inside a system
`tmpdir()` sandbox (`iolaus-interrupt-qa-*`).
The server process exited, its sandbox was removed, and host config hashes stayed
unchanged. No real provider was called.

## Checks

- An owner interrupts its direct native child and a nested native descendant.
- Unrelated and unavailable targets fail closed.
- Restricted lanes (`oracle`, `quick`) and `prometheus` cannot invoke `opencode.session.interrupt`.
- Owner and non-owner attempts to interrupt a verified Flow child are refused.
- A Flow worker interrupts its own native child.
- The owner cancels the Flow through `iolaus_flow`.

The native workers use a sandbox-only `qa-worker` agent with mode `all` and
`experimental.subagent_depth: 4`. Unit tests additionally cover all lane permissions,
planning and Atlas role policies, unavailable intermediate ancestors, forged
metadata, self-targets, cycles, invalid input, and the eight-edge ancestry limit.
The live native targets had completed their mock replies before interruption;
this checks authorization and dispatch, not active-process termination timing.

## Commands

Run from the worktree root:

```sh
TMPDIR="$PWD/.iolaus/tmp" BUN_INSTALL_CACHE_DIR="$PWD/.iolaus/bun-cache" bun install
bun run typecheck
TMPDIR="$PWD/.iolaus/tmp" bun test tests/registration.test.ts tests/roles.test.ts tests/flow-session.test.ts tests/prompt-contract.test.ts
TMPDIR="$PWD/.iolaus/tmp" GIT_CEILING_DIRECTORIES="$PWD/.iolaus/tmp" bun test
bun run check:package
bun run check:reference
node .iolaus/evidence/opencode-2.4.6/session-interrupt/qa.mjs
git diff --check
```

Results: typecheck passed; focused suite 62 passed; full suite 780 passed;
package build and 93 active hashes passed; 800 immutable reference files passed;
live QA eight checks passed; whitespace check passed. Effect remains 4.1.0 and
all OpenTUI lock entries are unchanged. Only active hashes were updated.

The first full test run without `GIT_CEILING_DIRECTORIES` had two unrelated
fixture failures because in-checkout temporary directories inherited the outer
Git repository, plus one 50ms gate timing failure. Bounding Git discovery at
the temporary directory made the complete rerun pass without code changes.
Initial live-driver runs needed a native-capable QA agent, a nested-subagent
depth setting, and completion-notice-aware output collection. A transient
nonzero `lsof` status was handled by validating its actual database-path output.

The driver uses `QA_OPENCODE_BIN ?? "/opt/homebrew/bin/opencode"`. Rebuild `dist`
before rerunning the driver.
