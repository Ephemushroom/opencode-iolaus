# Baseline sync — OpenCode v2.6.4

Verified with a loopback model provider, isolated HOME/XDG and disposable Git repositories. No production remotes were used by the fixtures. The drivers reported successful cleanup. Private sandbox logs, host snapshots and intermediate builds are not included.

| Driver (`node script/<driver>.mjs <fresh evidence directory>`) | Result |
| --- | --- |
| `qa-baseline-sync` | [7 passed](final/receipt.json): tracking-only refresh, automatic creation and fast-forward, Flow pin with dirty source, set, `/start-work`, deleted head rejection and DB isolation |
| `qa-tui-homerepo` | [12 dark](dark/receipt.json) and [12 light](light/receipt.json) passed (`IOLAUS_QA_THEME=light`); stale baseline distinguished from matching local comparison |
| `qa-homerepo-sets` | [7 passed](sets/receipt.json), including rollback and routing |
| `qa-homerepo-tools` | 6 passed, including permission and child mutation denials |
| `qa-start-work-home-repo` | 5 passed; PR delivery simulated |
| `qa-homerepo-skill` | 33 passed after distinguishing the host's tool namespace line from the manual skill catalog |

The primary driver uses `GIT_ALLOW_PROTOCOL=file`. See `final/receipt.json` for the host and build identity and `dark/receipt.json` for TUI and prompts hashes. These checks establish behavior in the sandbox, not activation in any user's global policy.
