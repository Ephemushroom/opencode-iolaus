# Node details checks · 2026-12-16

OpenCode 2.5.1, isolated HOME/XDG and local mock providers. Both real-host runs below used the same build. Host configuration was unchanged, database paths were sandbox-local, and both drivers removed their sandboxes, closed the mocks and stopped tmux with no surviving tracked processes.

| Check | Result |
| --- | --- |
| `IOLAUS_QA_THEME=dark node script/qa-tui.mjs .iolaus/evidence/node-details-checks-tui-dark` | PASS on rerun after a timing-sensitive Composer clock assertion. The narrow gate showed `Deps  After: review1 · Next: execute`; split details omitted dependency text. |
| `node script/qa-tui-responsive.mjs .iolaus/evidence/node-details-checks-final-responsive` | PASS (light). Resizing between split and page layouts retained selection. Verified scrolling, tab switches, fork/join navigation and draft restoration. |
| `bun test tests/verify.test.ts tests/receipts.test.ts tests/dag-view.test.ts tests/tui-worktree-icon.test.ts tests/tui-view.test.ts tests/tui-dialog-modules.test.ts` | 220 passed. Includes simulated ESLint JSON success, diagnostics and tool failure, receipt grouping and RPC projection. Renderer fixtures cover both themes, icon fallback, capsule contrast, fan-in and hiding recheck hints after success. |

SHA-256:

```text
7e576e1d1d0976545e81dfe6eb387c33cc30423877bf5519d5f4a155873a856b  dist/index.js
6ec1566b932daf6532e34da8704dbaeff8bac12b0af6cff09f48b60e24af1cde  dist/tui.js
8ed3268d5dd4871dd49935bb1609d2a60dc10fe0e5b57397907e0495fe1fcb6d  dist/prompts.js
```
