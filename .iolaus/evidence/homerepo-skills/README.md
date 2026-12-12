# Home Repo skill inheritance

OpenCode v2.5.1, real sessions in isolated HOME/XDG/IOLAUS_HOME directories with a loopback model fixture. The fixture requests tools deterministically and checks the system messages and tool outputs delivered by the host; it does not test a remote model's choice of skill. No Zoombo checkout or installed configuration is required.

- `node script/qa-homerepo-skills.mjs --probe` — [4 checks](probe/receipt.json). The plugin's `skill.list` ignored the requested directory. The Home instance's scoped reader worked; native execution and permission denial remained intact.
- `node script/qa-homerepo-skills.mjs` — [18 checks](live/receipt.json). Two Homes with identical skill IDs dispatched concurrently to one target. The linked-worktree `deep-low` child discovered and loaded its Home-only skill; the target's `/api/skill` and an independent session in that same checkout did not acquire it. Includes native precedence, manual-only loading, permission denial, a new worktree, cross-directory session reuse, `/start-work`, disabled inheritance, server restart, nested native calls, skill deletion and reference revocation between discovery and load.
- `node script/qa-homerepo-skill.mjs .iolaus/evidence/homerepo-skills/builtin` — [8 checks](builtin/receipt.json) for the existing manual `@homerepo` skill and user overrides.
- `node script/qa-prompt-lanes.mjs --compact <new-evidence-directory>` — [314 checks](lanes/receipt.json) for model context and tool visibility.

The initial nested call failed with `Unable to load skill shared`: OpenCode propagated its parent's Flow metadata. The final receipt records both sessions and verifies the child's catalog and body. Only the verified execution at the end of the matching ancestry chain grants access. The owner-movement regression uses persisted dispatch records and simulated session lookup in `tests/homerepo-skill-scope.test.ts`, not a live user session move. Scope replacement, missing files, external symlinks and revocation during permission approval are covered by `tests/homerepo-skill-*.test.ts`.

## Build

`bun install --frozen-lockfile`, `bun run typecheck`, `bun run check:package` and `bun pm pack --dry-run` passed. A real `bun pm pack` tarball contained eight files. Its `dist/index.js` matched the tested build byte-for-byte; Node imported all 15 prompt exports outside the workspace without `node_modules`. The temporary unpack directory and tarball were removed.

| File | SHA-256 |
| --- | --- |
| `dist/index.js` | `4a7e6b0a08a15237fb2b43f7461bc3a03768891d689e7a21f0609deb5d1add41` |
| `dist/prompts.js` | `21d6bff5fb4bb9de759683cb84f22da5871c9f2048c95eecd7fdd8504144e1ca` |
| `dist/tui.js` | `4319e1bb07c4ad88744badda0ddbc6be937198092a02d2f409359edf11698c33` |

`bun test` passed 1,268 tests across 62 files (306,392 assertions, 269.65s). The first invocation exceeded the 120s shell budget and received SIGTERM; the rerun used a 900s budget without changing test timeouts. `git diff --check` passed.

## Regression checks

| Driver | Result |
| --- | --- |
| [qa-live](reg-live/receipt.json) | 29/31 initially. `template: gate was not approved` [passed on isolated rerun](reg-template/receipt.json) with `IOLAUS_QA_ONLY=template`. External `mcps-librarian` remains unverified: Context7 `Monthly quota exceeded` on `resolve-library-id`. |
| [qa-roles](reg-roles/receipt.json) | 49 passed |
| [qa-flow-communication](reg-flow-communication/receipt.json) | 18 passed |
| [qa-flow-steering](reg-flow-steering/receipt.json) | 37 passed |
| [qa-owner-rescue](reg-owner-rescue/receipt.json) | 4 passed |
| [qa-dag-recover](recovery/receipt.json) | 5 passed, including mid-run reload and observed child reattachment |
| [qa-subagent-batches](subagent-batches/receipt.json) | 10 passed |
| [qa-tui](tui/receipt.json), [qa-tui-responsive](tui-responsive/receipt.json) | Both passed |

The initial recovery and batch drivers read `┃` and `▼ Iolaus` outside the dialog. The corrected assertions inspect the dialog itself. The batch driver also checks the actual legacy task title and the current request ID suffix rather than obsolete `Calls · historical aggregate` / `Calls · request` captions. No TUI code changed.
