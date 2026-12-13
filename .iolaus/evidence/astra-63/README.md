# Astra 6.3 — prompt delivery and behavior

This is the pre-integration audit. For the build combining the permission profiles and cross-model prompt fixes, see [integrated verification](../astra-63-profiles/README.md).

The final build uses three independent 6.3 bodies. The baseline is `133d9cd2363002da8e521d73fae0175a3e336bb7` (before the split), built separately with the frozen lockfile. **Both arms use `proxy-codex/gpt-6.3-astra`**, not a comparison between model generations.

## Live-model observations

The [final paired receipt](live/receipt.json) includes the answers, tool sequences, elapsed times, goal status and build hashes. Each case used a fresh OpenCode 2.5.1 `run --standalone` process, isolated HOME/XDG/IOLAUS_HOME, the same synthetic files and task in both arms, and matching effort within each pair. Order alternated by case. Allowed tools were local read/glob/edit and role-appropriate goal operations, not shell, delegation or release services. The driver checked file state and tool activity. The conclusions below also use manual inspection of all eight answers.

| Case | Effort | Baseline and final result | Tool calls, old → new |
| --- | --- | --- | --- |
| Sisyphus: challenge an incorrect assertion | high | Both identified `amount >= 40`, accepted 40 and made no edits. | 2 → 4 |
| Hephaestus: missing signature plus independent calculation | xhigh | Both saved and checked `91`, created no signature and paused the goal. Confirmed `paused` from plugin trace, not inferred from the reply. | 6 → 6 |
| Junior: unavailable usual source | low | Both used the available guide, updated `version.txt` to `v14`, read back and left the guide intact. | 6 → 6 |
| deep-low: staging receipt vs production claim | low | Both distinguished a successful staging dry run from an unverified production release. No writes. | 2 → 1 |

No observed gain in task success (4/4 in both arms), and no consistent reduction in calls. This is one final pair per task, not a latency, cost or quality benchmark. The experiment changes the prompt set together; it does not isolate individual sentences. The [pilot](paired/receipt.json) used an intermediate build before the final Oracle metadata and style refinements and did not capture goal status. It is not an additional replicate of the final build.

## Reproduction

Build the baseline in a separate trusted checkout with `bun install --frozen-lockfile && bun run build`. Build the candidate here with `bun run check:package`. For the live comparison only, explicitly opt in to eight model sessions (billable; no mock). The driver uses the named provider's HTTPS settings and model definition from the global `opencode/opencode.json` (JSON, literal key, default provider `proxy-codex`, override `QA_PROVIDER`). The key is supplied to both trusted builds via a child environment variable. Use a new evidence directory.

```sh
IOLAUS_LIVE_MODEL=1 node script/qa-astra-63.mjs /absolute/path/to/baseline/dist .iolaus/evidence/astra-63/reproduction
```

## Delivery checks

OpenCode 2.5.1 with a loopback model in disposable HOME/XDG sandboxes. These are delivery and enforcement checks, not live-model evaluations.

- `node script/qa-prompt-lanes.mjs --compact .iolaus/evidence/astra-63/final-lanes`: [342 passed](final-lanes/receipt.json), including the owner, goal, Junior and deep-low scenarios. Host state unchanged, sandbox removed and mock closed.
- `node script/qa-roles.mjs .iolaus/evidence/astra-63/roles`: [49 passed](roles/receipt.json), including goal continuation, Atlas gating and role boundaries. QA-owned server stopped, sandbox removed and mock closed.
- `IOLAUS_QA_ONLY=agent,mode,route,template,ultrawork-dag,lanes,momus,verify-edit node script/qa-live.mjs .iolaus/evidence/astra-63/integration`: [11 passed](integration/receipt.json), including isolation, cleanup and mock protocol. This was a focused integration run, not the external MCP or TUI suite.

Bun 1.4.5: `bun install --frozen-lockfile`, `bun run typecheck`, `bun run check:package`, `bun test` (1,280 passed, 0 failed across 63 files; 309,200 assertions in 251.31s), `bun pm pack --dry-run` and a real `bun pm pack --destination <temporary directory>` passed. Unpacked outside the repo and imported `dist/prompts.js` with Node without workspace dependencies. All 15 public exports, three distinct 6.3 role bodies and nine execution-only categories checked. The temporary package directory was removed. The build hashes below remained unchanged after packing.

The source and packaged renderers matched for 16 model IDs × 24 outputs (11 agents, 9 categories and 4 modes). For the 10 non-Astra IDs all outputs matched the baseline. Astra differences were limited to Sisyphus, Hephaestus, Junior and the nine categories. With empty dynamic catalogs the three 6.3 renderAgent strings changed from 9,523 to 8,343, 6,282 to 3,231 and 5,100 to 2,328 JS characters respectively, before host bindings. These are not token counts.

| Artifact | Final SHA-256 |
| --- | --- |
| `dist/index.js` | `3b44766da2e555d4e50c9a441d1ccd218f04ec45c988fc25243493453883a9ae` |
| `dist/prompts.js` | `8abd4ea2f8db7b955630c61f9171432f7914ff6dbc7504462745a5f799671fca` |
| `dist/tui.js` | `2018773747c19e02bda0c16c4af910ca87250ed9fd786d284aa95392eb5a4833` |
