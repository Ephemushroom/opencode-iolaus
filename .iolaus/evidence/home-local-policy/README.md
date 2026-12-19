# Home-local policy verification

Base: `dev` at `82203e6`. The host drivers use isolated HOME/XDG directories, disposable databases and a loopback model provider. Git remotes in the baseline drivers are local fixtures. See each receipt for host version, plugin SHA-256, assertions and cleanup.

| Driver (from the repository root) | Evidence |
| --- | --- |
| `node script/qa-baseline-sync.mjs .iolaus/evidence/home-local-policy/expanded --local-policy` | [Local aliases, RPC, denied policy, create/set, Flow, start-work](expanded/receipt.json) |
| `node script/qa-baseline-sync.mjs .iolaus/evidence/home-local-policy/legacy` | [Legacy fallback and verified production](legacy/receipt.json) |
| `node script/qa-homerepo-skill.mjs .iolaus/evidence/home-local-policy/skill` | [Manual skill, commands and overrides](skill/receipt.json) |
| `node script/qa-homerepo-skills.mjs .iolaus/evidence/home-local-policy/inheritance` | [Dispatched skills, owner separation and revocation](inheritance/receipt.json) |

Use fresh evidence directories for reruns. Checkout and temporary sandbox prefixes in the baseline receipts have been redacted.

The separate offline migration check supplied local reference paths to the sync service and ran the paginated `status` tool against an in-memory store. Effective repository configurations matched the pre-migration records. This does not verify live remote heads, existing bindings or active sets in the user's persistent database. No personal configuration is included here.
