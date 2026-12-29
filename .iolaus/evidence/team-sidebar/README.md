# Team navigation and dashboard

OpenCode v2.7.0, Bun 1.5.0, macOS. Base `20f1f16`. The isolated server used a loopback provider. The visual fixture is a synthetic running wave with five members and six tasks, not a user's live session.

- `dist/index.js` SHA-256: `cec909925d100fa2c38dd93ae7bf3fbd641842533224a3780abda6a70e9127ed`
- Initial `dist/tui.js` SHA-256: `e92818c85ceb2566951d42e051ffc01f72bc6f823fdd9a830040ec1ae945d215`. `bun test` passed 1,829 tests across 135 files.
- Final `dist/tui.js` SHA-256: `ce1a6b24e28d9441e1776d8c0b736e6e61d8d312bb9a24870e610d01f7e5db1c`. After moving initial wave reveal to the first rendered frame, `bun test tests/tui*.test.ts tests/team*.test.ts` passed 226 tests across 18 files, including an off-screen wave at 72×24 with 24 waves and a refresh after manual scroll. Re-ran `qa-tui.mjs` (`final`), `qa-tui-responsive.mjs` (`responsive-final`), `bun run typecheck`, `bun pm pack --dry-run` (includes `check:package`) and `git diff --check`: PASS.

Run the commands below with a fresh output path under `.iolaus/evidence/team-sidebar/`. Raw traces, captures and sandbox files are not versioned.

| Command | Output | Result |
| --- | --- | --- |
| `node script/qa-tui.mjs <path>` and `IOLAUS_QA_THEME=dark node script/qa-tui.mjs <path>` | `default`, `dark` | PASS. Both switch theme mid-test. One palette entry, picker cancellation and draft restoration, sidebar 5/6 vs wave 4/5, member focus and reset, long messages, report disclosure, wave round-trip, Flow header click with open details and `g`. See captures `06-*` and `11-*`. |
| `node script/qa-tui-homerepo.mjs <path>` | `home-final` | PASS. Worktrees and Projects from the same picker, direct shortcut and previous sidebar order. |
| `node script/qa-tui-responsive.mjs <path>` | `responsive` | PASS. Flow layout, resizing, keyboard navigation and focus restoration. |
| `node script/qa-team.mjs <path>` | `team-host` | PASS. Owner isolation, concurrent claims, mail, multiple waves, targeted wake and completion. |
| `IOLAUS_QA_CHROME_EVIDENCE=<path> bun test tests/tui-dialog-modules.test.ts tests/tui-team.test.ts tests/team-rpc.test.ts` | `dashboard` | PASS. Text and pixel rendering, narrow screens, scoped queries, older teams and unrelated runs. |

All listed host runs removed their private sandboxes and stopped their processes and mock providers. No changes to the live plugin installation.
