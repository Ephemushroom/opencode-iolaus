# Prompt Architecture V2 · verification receipt

Baseline `cf4ae70438ef5ac259fd932a9a02bd2df743f55e`; candidate `iolaus/prompt-architecture-v2` (working tree). Approved spec SHA-256 `2aee0e55740c8ba26f74f278b717ab9bb582d069323a9fd68dcfc74e5b9426c6`. See [design and reproduction](../../../docs/prompt-design.md) and [source decisions](../../../docs/prompt-sources.md).

## Matched synthetic renders

`bun script/qa-prompt-comparison.ts ../../opencode-iolaus` ran against the clean baseline source tree. [Comparison](comparison.json): 20 lanes × 9 model IDs and 13 targeted contrasts. The same synthetic task, effort, path, grants, catalogs and tool snapshot are used in each pair. Candidate passed 13/13 checks; baseline 7/13. Differences: restricted Team for planner, unbound Atlas, coordinating Atlas and missing tools; inactive Atlas ticket; minimal owner tools.

| Ordinary Sisyphus, JS UTF-16 code units | Baseline | Candidate |
| --- | ---: | ---: |
| GPT-6.3 Astra | 26,507 | 7,629 |
| Claude Opus 5.5 | 54,832 | 7,744 |
| Gemini 4 Neon | 29,933 | 7,701 |

Across the 180 ordinary fixtures, 171 were shorter. All nine unbound Atlas fixtures grew (mean 342 → 1,350 units): the formerly minimal response now includes the common authorization policy and available inspection guidance. No ticket execution section was added. There were 239 → 0 additional copies of identical whitespace-normalized paragraphs within a render. This does not measure semantic repetition. Only Iolaus-rendered system parts are counted; exclude host schemas, project instructions, user messages and actual billing.

Separate offline smoke check against the current configured primary/fallback choices: 54 renders across 20 roles and 10 model IDs. Checked marker resolution, absence of copied task text, goal and delegation boundaries, absence of incorrect Astra/Opus labels, and unchanged model, effort, messages, tools and session inputs. No configuration contents were retained. This deployment-specific check is not the frozen comparison matrix.

## Real host, scripted provider

[Compact receipts](host-checks.json) record builds, unit results, individual drivers, flags, verdicts, isolation and cleanup. Each command is `node <driver> <fresh-evidence-directory> [flags]`; `qa-live` used the recorded `IOLAUS_QA_ONLY` allowlist. OpenCode **2.5.1**, isolated HOME/XDG and Iolaus state. All 16 driver invocations passed, including both plan roots, restart recovery, cross-directory reuse, permission boundaries, native and scheduled children, steering, rescue, approval forms, questions and both TUI matrices. Checks include negative cases; a successful negative case means the forbidden action or instruction was absent or refused. Raw traces, transcripts, screenshots, fixture credentials and disposable sandboxes are not retained.

| Probe | Observed |
| --- | --- |
| T1/T2 · both plan roots | Two live Atlas tickets carried ticket and child markers. Reopening a settled ticket produced a stop, no ticket or child marker, no `iolaus_ask`. Planner and both restricted Atlas profiles got no Team mandate or new run. Switch failure was simulated offline. |
| T3 · long goal | `get_goal` returned the full original. The paused response had no goal operation advice even though goal tools remained available. Switching to Sisyphus removed both; switching back restored the original plus exactly one update. Separate compaction and fork cases checked state retention and isolation. |
| T4/T8 · model and tool changes | Injected a provider failure with GPT-5.5 identity, observed Claude Opus 5.5 identity on fallback. Fresh, reused and compacted contexts, editor restrictions and foreign tool text have separate controls. No live external vendor endpoint was used for model evaluation. |
| T5 · planning | Offline graph and bound-input tests checked distinct default and custom lenses, isolated analyses, targeted objections, original positions and dissent. The live custom Hyperplan exercised planning inheritance. |
| T6 · review | Verified separate and combined evidence criteria, scripted missing work vs proven no-op outcomes, negated/ambiguous verdict rejection and delta handling. A mock verdict tests routing, not whether a model can spot a defect. |
| T7 · guidance | Owner discovery, live question and approval handling, no duplicate mandate after launch or wake, worker-only instructions and compact ordinary prompts. |

Initial probes exposed fixture errors: one assertion included the host tool schema when checking worker instructions, and another expected active goal advice after the mock had paused. Final checks distinguish the injected contract from the host schema and verify both active and paused turns. No guard was relaxed.

## Package checks and limits

`bun run typecheck`, `bun run check:package`, `bun test` (1,472 passed, 0 failed across 88 files), `git diff --check`, `bun pm pack --dry-run` and a real `bun pm pack --destination <temporary-directory>` passed. Extracted outside the repository without `node_modules`, unset `NODE_PATH`, imported `dist/prompts.js` under Node: 15 public exports and 96 successful role/category/mode renders. Removed temporary package and extraction. Packed SHA-256 `d3731f7c608cb95ab0f21f6861334b41c31c7e2fc7a0b91e4d350e693759732f`.

Excluded live network-only MCP and authenticated GitHub scenarios. A [separate authorized paired experiment](../prompt-v2-ab/README.md) subsequently measured outcomes, latency, token usage and estimated costs. The combined revision comparison is not a per-rule ablation or an external product benchmark. No release, deployment or user repository delivery was performed during verification.
