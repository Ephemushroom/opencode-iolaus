# Iolaus for OpenCode

English | [简体中文](./README.zh-CN.md)

Iolaus is an independently maintained OpenCode 2 plugin providing role-enforced primary agents, explicit workflow modes, model-family prompt routing, a local durable Flow DAG runtime, and a live TUI. Upstream attributions and retained module mappings are documented in [`NOTICE.md`](./NOTICE.md) (historical upstream source snapshots are not distributed).

[Quick start](#1-quick-start) · [Commands and skills](#2-workflows--commands) · [Home Repo](#5-multi-repo-home-repo) · [Engineering workspace](#6-engineering-workspace)

**One feature, end to end:** consult the wiki → clarify requirements → write a spec → split it into tickets → implement and review → update the wiki with verified results.

For work spanning sessions, use `/project new studio Studio model integration`, then `/project focus studio`. Click **Projects → Join** or type `/project join` in another TUI session to pick a project without calling a model. Joined sessions keep their project in verified sibling worktrees without changing delivery branches. See [Workspace Projects](docs/projects.md) for scope, writer claims and verification.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/flow-graph-details-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/flow-graph-details-light.png" />
    <img alt="Iolaus Flow dialog showing a multi-wave fork/join DAG graph, hoisted worktree capsules, LobeHub model icons, fallback chain, verification receipts, and split Markdown node details" src="./docs/assets/flow-graph-details-dark.png" width="100%" />
  </picture>
  <br />
  <sub><em>Flow dialog: multi-wave fork/join DAG graph, hoisted <code>@core-api</code> and <code>⎇ iolaus/settings-validation</code> worktree capsules, LobeHub model icons, fallback model chain, verification receipts, and split Markdown node details (native pixel graphics on Kitty/Sixel terminals, with clean text fallbacks in tmux/plain terminals).</em></sub>
</p>

## 1. Quick Start

### Requirements

- **OpenCode 2**: `@opencode/plugin` `^2.4.3` (development and live QA: `2.7.0`; use 2.7 for the [background settlement and Code Mode permission contract](docs/opencode-270.md))
- **Runtime peer dependencies**: `effect` `4.1.0`, `@opentui/core` `>=0.9.9`, `@opentui/solid` `>=0.9.9`

### Install in OpenCode

Add the package once in the server's `opencode.json` or `opencode.jsonc`. This registers the server plugin and makes the terminal and GUI parts discoverable:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-iolaus"]
}
```

### Desktop and Web (experimental)

The GUI uses contract 1.22 and requests only `server-rpc`. For a local build, configure the package root or the absolute path of its built `dist` directory, not both. Select the intended server in **Settings → Extensions → Plugins** and review the source before enabling Iolaus. Changed files can require renewed approval. Disabling the GUI leaves the server plugin and TUI enabled.

For Web or remote Desktop, use OpenCode 2.6.6 or newer on both ends. Install Iolaus on the server that owns the sessions. A newer CLI alone does not update an already running server. The client downloads the GUI from that server. Switching sessions or losing the connection clears a pending confirmation. If a decision was already in flight, refresh the original Flow to check its status before acting again.

Open Iolaus from the session panel picker. Flows are scheduled runs; Calls are observed native delegations, not replayable tasks. Inspect a node for its task, result, checks and recent events. Detail reads are owner-scoped and bounded (32k task / 64k reply characters and up to 200 recent node events per run generation). Truncated output and missing evidence are not successful checks. Approval is an explicit user decision, not an inference from a review verdict. Worktrees is a read-only view of the Home Repo. The host controls panel placement; no Memory installation is required.

For local development run `bun install --frozen-lockfile`, `bun run typecheck` and `bun run check:package`. After changing terminal model icons or matching rules, regenerate the offline Desktop assets with `bun run script/sync-gui.ts`. Keep the LobeHub license in `NOTICE.md`.

### Configure Model Lanes

Create `~/.iolaus/iolaus.json` (or `$IOLAUS_HOME/iolaus.json`) to assign models to agent and category lanes. Each lane accepts a `"provider/model"` or `"provider/model#variant"` string, a `{ "model", "variant" }` object, or an ordered array where the first entry is the primary model and subsequent entries act as runtime fallbacks for Flow nodes:

```json
{
  "models": {
    "agents": {
      "sisyphus": { "model": "anthropic/claude-opus-5-5", "variant": "max" },
      "oracle": "openai/gpt-5.6-sol#xhigh",
      "momus": "openai/gpt-5.6-sol#high"
    },
    "categories": {
      "quick": ["openai/gpt-6-luna-fast#low", "deepseek/deepseek-flash"],
      "deep-low": "anthropic/claude-sonnet-4-5",
      "writing": "anthropic/claude-fable-5-1"
    }
  }
}
```

- **Config-first, fail-closed**: Iolaus ships no built-in default model chains. Any lane omitted from `iolaus.json` is not registered, and any Flow node targeting an unconfigured lane fails validation with `model_unavailable`.
- **Host isolation**: Iolaus registers agents under bare lane IDs (`sisyphus`, `oracle`, `quick`, etc.) and replaces only the host's `explore` agent. OpenCode's `build`, `plan`, default model, and native tools remain untouched. Set `{ "enabled": false }` in `iolaus.json` to disable the plugin globally.

## 2. Workflows & Commands

| What you want to do | Entry points | Availability |
| --- | --- | --- |
| Coordinate repositories | `@homerepo audit`, `@homerepo init`, `@homerepo upgrade` | Built-in skill |
| Look up or maintain knowledge | `@wiki ask`, `@wiki ingest`, `@wiki lint` | Built-in skill; start with `@wiki init` for a new workspace |
| [Plan and deliver a change](docs/knowledge-workflow.md) | `@i-spec` → `@i-ticket` → `/start-work <plan>` → `@i-wiki` | Built-in skills and workflow command; you decide when to start work |
| Run a task, pursue a goal or coordinate a team | `/ultrawork`, `/goal`, `/team` | Workflow commands; use `/hyperplan` for collaborative planning |
| Track tasks and report progress | `/todo`, `/daily`, `/weekly`, `/retro` | Project commands generated by the [engineering workspace](#6-engineering-workspace) |

### Workflow commands and aliases

Iolaus organizes top-level work into three workflows executed by four primary agents. Running a workflow command in a top-level session switches the session to its owning agent while preserving your current model; inside child or subagent sessions, slash commands are treated as plain prompt text.

Iolaus selects [instructions for each request](docs/prompt-design.md) from the actual model, current execution, role, plan and available tools. A finished ticket does not regain execution instructions from its history. If a mode is unavailable, the owner explains the restriction instead of proposing another workflow. Model guidance and adaptation limits are recorded in the [source index](docs/prompt-sources.md).

| Workflow | Primary Agent | Slash Commands | Keyword Aliases |
| --- | --- | --- | --- |
| General execution | **Sisyphus** | `/ultrawork <task>`, `/mass-ulw <task>` | `ulw <task>`, `ultrawork <task>`, `mass-ulw <task>` |
| Autonomous goal loop | **Hephaestus** | `/goal <task>`, `/goal pause\|resume\|clear` | — |
| Plan, then implement | **Prometheus → Atlas** | `/hyperplan <request>`, then `/start-work <plan>` | `ulw plan <request>`, `ulw-plan <request>`, `ulw-execute <plan>` |
| Shared goal team | *(Current top-level session leads)* | `/team <goal>` | — |

### `/team`: one goal across multiple waves

Try `/team Investigate export latency read-only. Assign query and serialization analysis to two members, share findings and claim a follow-up review.` Choose **Team dashboard** in the command palette’s **Iolaus** group for the latest board, messages and linked Flows in this project and owner session. The sidebar’s **Team** row tracks tasks across waves while the team is active. A managed Flow’s **Team dashboard** button opens its own board with that wave selected, even for older teams.

Ask to share the checkout for read-only work. By default each member gets a fresh Git worktree per wave; verify the base first. Dependencies share reports, not files. Plan integration and final verification explicitly.

One active team per project and owner session. The lead uses `team_lead` to start 2–8 named members and add or assign tasks. Members use `team_member` to claim work, report completion or blockers, and send messages. Member lanes stay fixed even if a reply contains an escalation marker. Limits: 100 tasks, 64 waves and the latest 200 messages.

**Mail and wake:** Active recipients see a hint on their next model request. Mail bodies are data, not instructions. `team_member status` reads personal correspondence. `team_lead status` reads all mail and lists members with `pendingMail`. Opening the dashboard doesn't mark mail as read. After the wave settles, the lead can use `wake` with `team_id`, `to` and the last full `after_run` ID to request a response from just one recipient. Mail alone never starts a wave.

**Session continuity:** In shared checkouts (`worktree: false`), members can resume their own session from the immediately preceding successful wave. Reuse requires matching identity, lane, checkout, verified execution history and sufficient context budget. Unsafe handoffs fall back to fresh sessions before mutation; ambiguous handoffs stop without replay. Independent worktrees keep fresh sessions, sharing only board state and mail.

**Interruptions and cancellation:** Inspect partial changes before reopening interrupted claims, including after an attempt change. Dispatch ready work with the last full `runID` after settlement instead of manually retrying or amending managed Flows. To cancel a team, stop its active Flow first. `stop_pending` and `stop_unconfirmed` block new waves and closure. For `stop_failed`, repeat `flow_control cancel` on the same run to retry only verified failed stops. Only close as complete after all tasks are done and execution has settled. Completion neither grants user approval nor commits or merges changes.

For the original split → parallel branches → integrate → review → accept workflow, request the **`team` Flow template** (`tools.flow.template`) rather than the `/team` command.

### Ultrawork Tier Flags

`/ultrawork` (and `ulw` / `/ulw` / `/ultra`) defaults to **light** mode (no extra reviewer; the implementer runs verification directly). Pin the tier with leading options:

- `ulw heavy <task>` or `ulw --heavy <task>` — enables review, same-session fixes, and Delta-only re-review.
- `ulw light <task>` or `ulw --light <task>` — pins light execution with no extra reviewer.
- `ulw --no-review <task>` — skips review even if `--heavy` appeared earlier.

Bare `heavy` / `light` only apply immediately after the mode prefix when followed by a task; phrases like `ulw fix heavy query` preserve those words as task text.

`/ulw plan <request>` selects Hyperplan, like `ulw plan <request>`. Supply a plan name with bare `ulw-execute`. A mode without a task asks for one. Long goals retain the original and all subsequent updates; if a continuation shows a shortened preview, `get_goal` returns the full objective.

### Role Boundaries (Enforced in Code)

- **Sisyphus**: General coordinator owning `/ultrawork` and `/mass-ulw`. In `/mass-ulw`, Sisyphus authors explicit multi-phase dependency graphs via `tools.flow.start`, starting one phase at a time after prior phases settle.
- **Hephaestus**: Autonomous goal loop on any model. Every top-level request sets or updates the active goal in `iolaus.db`, resuming automatically when the session would go idle (up to `50` continuations, pausing after `3` consecutive tool-less turns). Active owned subagents, image, Code Mode, and video jobs finish before the loop decides. Uses `get_goal`, `create_goal`, and `update_goal` (`complete` / `paused` / `active`).
- **Prometheus**: Planner owning `/hyperplan`. Writes are limited to the selected plan directory, root `CONTEXT-MAP.md`, and root or nested `CONTEXT.md`, `GLOSSARY.md`, `GLOSSARY-MAP.md` and `docs/adr/` in the session project. Shell commands and non-planning templates are blocked. Plans follow `<plan-root>/<slug>/spec.md` plus `tickets/NN-<name>.md` with `**Blocked by:** None` or ticket IDs.
- **Atlas**: Plan executor owning `/start-work <plan>`. Read-only outside an authorized `/start-work` run. Validates the plan, spawns one fresh Atlas session per ticket in `Blocked by` order, runs Momus Standards and Spec reviews in parallel, applies a single `fix` pass on failure (reusing the ticket's session on single-ticket plans), and pauses at an `accept` gate. Flags:
  - `--worktree [path]` — creates an isolated Git worktree on branch `iolaus/<plan>`, unless a ticket selects an existing worktree. An explicit path is single-repository only and conflicts with a ticket's `**Worktree:**` selector.
  - `--base-ref <ref>` — creates from a locally resolved pinned base (implies `--worktree`, single-repository plans only); use per-ticket `**Base ref:** <ref>` for multiple repositories.
  - `--parallel` — executes distinct target repositories concurrently while serializing tickets within each repository.
  - `--light` — skips independent review on single-ticket plans or merges Standards and Spec into one `review` node on multi-ticket plans.
  - `--no-review` — sends finished tickets directly to the `accept` gate.
  - `--make-pr` — implies `--worktree`; commits, pushes, and opens a verification-backed PR via `gh pr create` after `accept`.
  - `--ship` — implies `--make-pr`; watches `gh pr checks`, fixes CI failures on the branch, merges via merge commit, and removes created worktrees while preserving borrowed checkouts.

### Delegation Hierarchy

All non-primary agents—specialists (`oracle`, `librarian`, `explore`, `metis`, `momus`, `multimodal-looker`, `sisyphus-junior`) and category lanes (`visual-engineering`, `ultrabrain`, `deep-low`, `deep-high`, `artistry`, `quick`, `unspecified-low`, `unspecified-high`, `writing`)—are shared lower workers.

- A **primary** may delegate to lower workers or to itself as an internal worker, never to another primary.
- A **lower worker** (or any descendant of one) may not invoke any primary.
- `metis` and `momus` can call native subagents but cannot use Flow. Junior, category lanes and read-only specialists cannot delegate. `multimodal-looker` receives only `read`.
- **Atlas** ticket execution is permitted only inside a `/start-work` run started from a top-level Atlas session on a valid plan.

## 3. Durable Flow Orchestration

Iolaus Flow persists local multi-agent DAGs in SQLite WAL (`IOLAUS_HOME/iolaus.db`), scoped per project directory. It exposes a split two-surface API sharing the `"iolaus_flow"` permission (there is no legacy `iolaus_flow` tool):

1. **Authoring (Code Mode `tools.flow.*`)**:
   - Pinned authoring tools: `tools.flow.start(spec)`, `tools.flow.template(input)` (pass `dryRun: true` to inspect/edit the expanded definition before starting), and `tools.flow.amend({ run_id, ...spec })`.
   - Non-pinned read-only helpers: `tools.flow.snapshot({ run_id, verbose? })` and `tools.flow.node({ run_id, node_id })`.

```javascript
await tools.flow.start({
  name: "update settings validation",
  stages: [
    [
      { id: "read", agent: "explore", prompt: "Map settings validation patterns." },
      { id: "tests", agent: "explore", prompt: "Map settings tests and fixtures." }
    ],
    {
      id: "implement",
      agent: "deep-low",
      prompt: "Implement the requested validation and run relevant checks."
    }
  ],
  review: { mode: "agent", maxRounds: 3 },
  gate: "Accept the validated changes?"
})
```

`stages` execute sequentially while inner arrays run in parallel, automatically binding the previous stage's results (except on `gate` nodes). Use `after` on a node to override stage ordering and bind specific results, `inputs: false` to suppress auto-binding, or supply raw `nodes` + `loop` instead of `stages` for custom `when` branching. Node `model` overrides are optional—omit `model` to inherit the lane's configured model and fallback chain (`fallbackModels` are configured in `iolaus.json`, not authored per node).

#### Built-in Templates

| Template | Flow Structure | Default Review | Key Options |
| --- | --- | --- | --- |
| `ultrawork` | `work` → *(optional review/fix)* → `accept` gate | Off (`tier: "light"` default); `judge` when `heavy` | `tier`, `review`, `reviewKind`, `reviewSessionMode`, `fixSessionReuse`, `iterations`, `gate`, `executor`, `reviewer`, `dryRun` |
| `hyperplan` | `members` (analyze → cross-attack → defend) → `metis` distill → `prometheus` plan → `review` → `approve` gate | `agent` (`same-session`) | `members` (2–8 distinct lanes), `reviewer`, `review`, `reviewKind`, `reviewSessionMode`, `gate`, `dryRun` |
| `team` | `split` (lead) → parallel `member<n>` worktrees → `integrate` worktree → `review` → `accept` gate | `judge` | `members` (2–8 lanes, repeats allowed), `lead`, `reviewer`, `review`, `reviewKind`, `reviewSessionMode`, `gate`, `dryRun` |
| `goal-review` | `work` (default `hephaestus`) → `review` → `accept` gate | `judge` | `executor`, `reviewer`, `review`, `reviewKind`, `reviewSessionMode`, `fixSessionReuse`, `iterations`, `gate`, `dryRun` |
| `plan-review` | `prometheus` plan → `review` → `approve` gate → `execute` | `judge` | `executor`, `reviewer`, `review`, `reviewKind`, `reviewSessionMode`, `fixSessionReuse`, `iterations`, `gate`, `dryRun` |

> **Note**: `plan-review` places both Prometheus and Sisyphus in one graph, so primary agents are blocked from starting it by the delegation tier rule. Use `/hyperplan` followed by `/start-work` for the standard plan-to-implementation flow.

2. **Runtime Operations (Native `flow_inspect` & `flow_control`)**:
   - **Nonblocking execution & notices**: `start` and `template` return immediately with the `runID` while the frontier executes in the background. The owner session stays in a working hold while a flow is active and receives queued durable notices—completion, failure, waiting gates, and child questions wake the owner, while cancellations and rescue notices stay quiet.
   - **`flow_inspect({ run_id, node_id?, wait?, verbose? })`**: Returns a compact summary by default, full run/event/steering details with `verbose: true`, a single node record with `node_id`, or blocks until terminal state with `wait: true` (cannot be combined with `node_id`).
   - **`flow_control({ action, run_id, ... })`**:
     - `reply` — answers a child node's `iolaus_ask` (`node_id`, `answer`, optional `question_id`).
     - `approve` / `reject` — settles a waiting `gate` on the user's explicit decision (also surfaced via native approval forms when the host supports `session.form`).
     - `steer` — sends a live supplement (`node_id`, `text`, durable `request_id`) to a running session-backed agent node without changing its agent or model. Reusing `request_id` with identical `node_id` and `text` is idempotent; differing inputs fail validation. Refused on un-admitted, settled, gate/judge, observed, planning, or Atlas `/start-work` runs.
     - `retry` / `cancel` / `resume` — retries failed/interrupted work fresh (resetting downstream results), cancels active runs and child subtrees, or resumes paused runs.
   - **Pinned child directories**: Scheduled Flow children have scheduler-pinned directories and cannot call `opencode_session_move`; use absolute paths, shell `workdir`, or node-level `directory` / `reference` instead.
   - **Cross-session tools (OpenCode 2.6)**: Iolaus agents and their descendants delegate through `subagent` or Flow, not `tools.opencode.session.create` or `tools.opencode.session.prompt`. To supplement a running Flow node, use `flow_control` with `steer` from the owning session. Independent native sessions can still use the host tools with each other, subject to host permissions.

### Reliability, Reviews & Efficiency

- **Review decisions**: New template, shorthand and `/start-work` reviews require a standalone final `VERDICT: PASS` or `VERDICT: FAIL`. A single text-only formatting pass can confirm an explicit decision. Missing or ambiguous decisions fail the node with `invalid_verdict` instead of advancing to a gate. Historical runs and custom loop tokens retain their existing rules.
- **Review evidence**: Plan reviews check executability. Standards reviews check applicable repository rules; Spec reviews check each requirement against the delivered behavior. A clean diff can establish no Standards violations, but a no-change delivery passes Spec only when evidence shows that existing behavior already meets the request. A combined review needs both. Only the user decides approval gates.
- **Dynamic Review Loops**: Reviewed runs start with one review and dynamically append fix + review rounds on `VERDICT: FAIL` (1–3 rounds via `iterations` / `maxRounds`). Consecutive identical blocker signatures stop early (`same_failure_signature`). After round 2 fails, a lightweight continuation judge must emit `DECISION: CONTINUE` (rather than `DECISION: STOP`) to unlock round 3. Later reviews check prior blockers and regressions in the delta. Only reviewers able to inspect a working tree receive Git inspection instructions.
- **Child session titles**: `↳ᶜᵃ³` marks children of a Flow whose UUID ends in `ca3`. The marker stays the same across steps and retries, even when a narrow screen cuts off the title. Different runs can share a suffix; use the full run ID for Flow commands.
- **Review 2.1**: Native Momus distinguishes formal reviews from advice. A formal review can use the caller's check receipts and flag a changed checkout on delivery, without starting a Flow. A generated Momus implementation review in a Flow rejects a stale PASS. See [review scope and snapshot limitations](docs/review-v2.md). No new limits on agent context, reading or tools.
- **Review routing**: The table gives ordinary defaults. Already-enabled reviews select up to three risk lenses. Security, concurrency, recovery, state and explicit independent review default to a fresh agent; explicit mode/session options win. Ordinary agent reviews may reuse an upstream session. Light and explicit skips gain no reviewers. The shared `/team` board does not start a review automatically.
- **Optional verification**: Request `verify.model` in Code Mode, e.g. check `team-cancellation` and gate `wait-without-stop`. Only declarative models, never submitted code. Deadlock and response properties require explicit `deep` tier. A cutoff is not proof; replay model findings against the implementation. See [verification examples and budgets](docs/review-v2.md) and the [offline benchmark](docs/review-benchmark.md) (`bun run bench:review` in the source checkout).
- **Restart recovery**: Use OpenCode's managed background service for in-flight session recovery. In 2.6.6, plain `opencode serve` can serve the Web UI but does not resume suspended executions after a process crash. Iolaus does not resend a prompt or supplement when delivery is uncertain.
- **Model Fallback, Identity Verification & Rescue**:
  - `verify` always checks agent, execution token, and directory; model identity is checked only when an explicit `model` override is set (pure model drift on an override falls back fresh to the lane's configured chain).
  - Provider failures or empty replies continue the **same child session** along the lane's `iolaus.json` fallback chain via `session.switchModel`, preserving task history, supplements, and tool effects.
  - In OpenCode 2.6.6 a session can make two additional requests on the current model after an empty `stop` (no text or tool calls). Three consecutive empty stops fail the turn. These host continuations do not count as separate Flow attempts.
  - A final standalone `ESCALATE: deep-high` requests a handoff. Only scheduled `deep-low` nodes with a configured `deep-high` model rerun automatically, excluding steered, answered and owner-rescued work. Native children return the request to their caller.
  - Enabling `"rescue": { "ownerModel": true }` (off by default) grants one final same-session continuation on the owner session's current model per node lifetime after chain and retry attempts are exhausted (never used for judges, gates, observed calls, planning runs, or `/start-work`).
- **0-Token `claimReceipt` Verification**: Tracks file mutations and verification commands in SQLite (`session_receipts`, 30-day retention) and checks completion claims at agent node settlement (`"nudge"` by default with `maxNudges: 1` or `2`, `"shadow"` to log unverified claims, or `"off"` / `false`).
- **Live Session State (`iolaus.state`)**: Syncs active/paused goals, session role, and open Flow runs/nodes into a session instruction entry preserved across compaction and revert.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/review-gate-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/review-gate-light.png" />
    <img alt="Iolaus Flow dynamic review loop progressing from round 1 VERDICT: FAIL through a revised plan and round 2 Delta re-review VERDICT: PASS, paused at a human approval gate with Approve and Reject actions" src="./docs/assets/review-gate-dark.png" width="100%" />
  </picture>
  <br />
  <sub><em>Dynamic review loop: round 1 <code>VERDICT: FAIL</code> triggers a revised plan and round 2 Delta-only re-review (<code>VERDICT: PASS</code>), then pauses at the human approval gate with <code>Approve</code> / <code>Reject</code> actions.</em></sub>
</p>

## 4. Flow TUI & Observed Subagent Calls

Install `"opencode-iolaus/tui"` in OpenCode's `plugins` list to enable the Flow sidebar, composer status bar, and interactive dialogs:

- **Flow**: Scheduled DAG runs created via `tools.flow.start`, `tools.flow.template`, or `/start-work`.
- **Calls**: Read-only observation batches of native `subagent` calls, grouped by user request or verified source flow ID. Native follow-ups (`sessionID`) reopen the original node/batch as a new attempt, and parent sessions settle only after their subagent subtree becomes idle. Observed batches cannot be scheduled, retried, resumed, or amended.

### Visual Tour

#### All Flows & Observed Calls

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/all-flows-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/all-flows-light.png" />
    <img alt="All Flows dialog with segmented All / Flows / Calls filter tray, ACTIVE and RECENT groups, native pixel capsules, and deduplicated LobeHub model icons" src="./docs/assets/all-flows-dark.png" width="100%" />
  </picture>
  <br />
  <sub><em>All Flows list: segmented <code>All</code> / <code>Flows</code> / <code>Calls</code> filter tray, <code>ACTIVE</code> / <code>RECENT</code> groups, native pixel capsules, and deduplicated LobeHub model icons.</em></sub>
</p>

#### Flow Sidebar

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/workspace-sidebar-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/workspace-sidebar-light.png" />
    <img alt="OpenCode workspace sidebar showing a nonblocking active Flow card with review badges, recent Flow and Calls history, and the All flows launcher" src="./docs/assets/workspace-sidebar-dark.png" width="100%" />
  </picture>
  <br />
  <sub><em>Flow sidebar: nonblocking active Flow card, review status badges, recent Flow/Calls history, and the <code>All flows</code> launcher.</em></sub>
</p>

#### Composer Status Bar (Hidden Sidebar)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/workspace-composer-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/workspace-composer-light.png" />
    <img alt="Single-row Composer status bar shown when the sidebar is hidden, featuring native pixel capsules and rounded reference/worktree capsules" src="./docs/assets/workspace-composer-dark.png" width="100%" />
  </picture>
  <br />
  <sub><em>Composer status bar (hidden sidebar): single-row status summary with native pixel capsules and rounded Powerline reference/worktree capsules (text badges on tmux/plain terminals).</em></sub>
</p>

### TUI Keyboard & Interaction Quick Reference

`R2` means the second review round. The count on the right (`4/4`) tracks nodes, not a passing verdict. Open the review node for the full result. Footer hints follow focus; narrow views hide secondary hints without disabling their keys. See the [TUI design guide](DESIGN.md) for layout and fallback rules.

| Context | Key / Action | Behavior |
| --- | --- | --- |
| Session | `Ctrl+P` | Open Flow details, All flows, Team dashboard, Projects or Worktrees directly in the **Iolaus** group |
| Global / Sidebar | `<leader>d` | Opens active/actionable Flow details or the **All flows** list |
| Global / Sidebar | `<leader>h` | Opens **Worktrees** (sidebar entry only when local references exist) |
| Managed Flow | `g` or **Team dashboard** | Open the originating board. From a board, use **‹ Team** to return instead. |
| Team dashboard | `m` or click a member, `Esc` | Focus tasks and correspondence for one member. Escape clears focus before closing. The header always counts all team tasks. |
| Team dashboard | `f`, `e`, `[` / `]` | Filter tasks, toggle completed reports, scroll messages. The latest 50 matching messages appear after filtering. |
| Team dashboard | `↑` / `↓`, `Enter` | Select a wave and open its Flow. Wave progress counts members. |
| Home Repo dialog | `j` / `k` (or `↑` / `↓`), `PgUp` / `PgDn`, `d`, `[` / `]`, `f`, `r`, `u`, `?` | Select row, toggle details (`d`), scroll details (`[` / `]`), cycle filter (`All` / `Warnings` / `Bound`), refresh live Git + DB state (`r`), unbind metadata (`u`, files untouched), or open legend (`?`) |
| Sidebar / Composer | Click run or node | Opens Flow dialog (clicking a sidebar node opens directly to its details) |
| All Flows list | `j` / `k` (or `↑` / `↓`), `PgUp` / `PgDn` | Navigate runs / jump half-page |
| All Flows list | `Enter` / `o` | Open selected run |
| All Flows list | `f` | Cycle filter (`All` / `Flows` / `Calls`) |
| All Flows list | `m` (or click last row) | Load next page of older runs |
| Flow dialog | `j` / `k` (or `↑` / `↓`) | Select node card (marks upstream `↑` and downstream `↓` edges) |
| Flow dialog | `Enter` / `Space` / `d` (or click card) | Open/toggle node details (right split drawer on wide terminals, full page on narrow screens) |
| Flow dialog (details) | `t` | Switch between **Result** and **Task** Markdown tabs |
| Flow dialog | `o` (or `Enter` inside details) | Open the selected child session |
| Flow dialog | `a` / `r` | Approve or reject a waiting gate |
| Flow dialog | `i` / `p` | Answer a waiting child question (`i`) or handle a pending host prompt (`p`) |
| Flow dialog | `c` | Cancel an active flow (with confirmation) |
| Flow dialog | `PgUp` / `PgDn` | Scroll details (when open) or graph (when closed) |
| Flow dialog | `Backspace` / `h` | Return from narrow details page to graph, or back to All Flows list |
| Any dialog | `Esc` | Close details back to graph first; second `Esc` closes dialog and restores input draft/cursor |

The **Worktrees** entry sits directly below **All flows**, hides when the sidebar section is collapsed, and remains available before the first Flow. Single-repo workspaces gain no extra sidebar elements. You can browse branches and paths while `checking…` is visible. Counts and unbinding become available when the checks finish. Press `r` to refresh without clearing the list.

The single-line list uses `@root` for the main checkout and bold type for the production branch. They can be on different rows. **Warnings** includes a main checkout on a different branch. Icons distinguish bindings, worktree sets, plan claims and local file changes. Press `?` for the icon legend (`Esc` to return), or see the [glossary](./GLOSSARY.md). Text-only terminals and tmux use compact fallback symbols.

The inspector opens beside the list or below it in narrow terminals. It shows the path, HEAD, commit subject and age when available, assignments and up to 30 uncommitted file entries. `↑` and `↓` count commits unique to HEAD and to the locally known `origin/<production branch>` respectively. **HEAD included** means that reference contains the commit, not that a PR merged or the checkout is clean. Page through details with `[` / `]`. Collapsing the inspector with `d` or the panel button keeps the selected path visible.

The repository header shows `jj` for colocated repositories and a checked stack for Worktrunk readiness. Readiness requires an available Worktrunk binary, an enabled effective mode and `.worktreeinclude`; it does not confirm that files were copied. `Bound` includes claims and active sets even without bindings; `u` only removes bindings, never set membership or files. Flow node details show one `Target` row for plan provenance or one canonical `Base` row, alongside optional `Set`, `VCS` and `Hydrate` metadata.

## 5. Multi-Repo (Home Repo)

Start OpenCode at the **Home Repo root**. For cross-repo changes, keep the spec, tickets and knowledge notes in Home. Use `**Repo:** <alias>` in each external ticket body to select the local reference where code changes belong.

### Knowledge and delivery: where should I start?

| What do you need? | Use this in Home | When can you stop? |
| --- | --- | --- |
| Take over an existing project | `@homerepo audit` checks repository setup; `@wiki init knowledge` previews a knowledge base | Stop after the audit if you only need to check the setup. |
| Understand current behavior | `@wiki ask` for an answer, `@wiki ingest` for a new topic, `@wiki refresh` to revise one | If you only need an answer, stop once you have the evidence. |
| Track a task or make a small fix | `/todo` tracks progress; `/ultrawork` can handle a well-defined fix directly | Neither requires a spec or tickets. |
| Define a change | `@i-spec` when the direction is clear; `/hyperplan` to compare competing designs | Keep just the proposal if you like. Don't split a complete plan twice. |
| Prepare implementation | `@i-ticket` splits an agreed spec into tickets | Review targets, dependencies and acceptance checks before deciding whether to run `/start-work <slug>`. |
| Record what changed | `@i-wiki` updates notes from actual changes and tests | Ask for a diff first to preview only. Use `/retro` and `/weekly report` separately for reflections and reports. |

```text
Plan     @wiki ask → @i-spec → agree on scope → @i-ticket → review tickets
Deliver  /start-work <slug> → verify results → @i-wiki → check updated notes
```

Follow the [Home Repo knowledge and delivery guide](docs/knowledge-workflow.md) to take a bulk template update from research through cross-repo acceptance. `/todo`, `/retro` and `/weekly` require the corresponding [engineering workspace](#6-engineering-workspace) modules.

### Verified production baselines (opt-in)

Local `baseline` is **off by default** in `<home>/iolaus.json`. To verify `origin/<prodBranch>` before creating worktrees for listed repositories:

1. **Request** `"baseline": true` (or a baseline object with `syncLocal`) at the Home or repository-alias level in `<home>/iolaus.json` (`false` disables at that level).
2. **Authorize** it in global `IOLAUS_HOME/iolaus.json` via a scoped root-only grant `homeRepo.homes: [{ "root": "/abs/home-repo", "baseline": ... }]` (preferred, with no `repositories` / repo paths) or global `homeRepo.baseline`.

The global setting acts **only as an explicit authorization ceiling** (covering `syncLocal.production` and `syncLocal.integration` as well): local policy can narrow or disable it, never exceed the global ceiling. Plain Home-local policies without `baseline` need no global `homeRepo.homes[]` entry at all. Homes without `<home>/iolaus.json` retain legacy global inheritance across `homeRepo` → `homes[]` → `repositories[]`. Run `/reload` after editing either file. To also allow fast-forwarding existing long-lived branches, request and authorize this object instead of `true`:

```json
{ "baseline": { "syncLocal": { "production": "ff-only", "integration": "ff-only" } } }
```

- `create`, `create_set`, Flow (including `team`) and `/start-work` verify the exact head before creation, defaulting to production rather than `HEAD`. Without `prodBranch`, Iolaus queries the live origin default. `fetch: false` cannot bypass the policy. Explicit local branches, `HEAD` and commit IDs remain explicit overrides subject to the configured ancestry guard; `origin/...` overrides are fetched and verified. Missing, unreachable or non-fast-forward required heads stop creation. Inspect both OIDs before accepting a rewritten tracking ref manually. Retries and loop fixes keep their pins.
- Both local updates default to `off`. `ff-only` skips dirty or busy target checkouts, linked checkouts, ahead and diverged branches. A skipped update or an unavailable optional integration branch does not invalidate verified production. Existing task worktrees are never automatically merged. The policy runs on creation, not per message or on dialog open.
- `await tools.homerepo.refresh({ repo: { reference: "api" } })` verifies production without moving local branches. `status({ includeHealth: true })`, `resolve`, and Worktrees `r` use local data. Worktrees details show the last verified commit and matching creation receipt. `fresh` means a successful observation less than five minutes old matching the tracking ref, not a live guarantee. Failed or out-of-date observations are stale; no successful observation means unknown.

After a rewrite, an IDE fetch alone cannot replace the last verified commit. Only after human review and backup, update the tracking ref to the approved new commit, then record that exact transition with `git update-ref refs/iolaus/accepted/<old-full-oid>/<branch> <new-full-oid>` and verify again. Without a configured production name, local fast-forward is limited to `main` or `master`. Git backends without the required ref locking support skip local updates.

Automatic synchronization is on demand: only target repositories are fetched, once per branch per creation batch. Five minutes is a freshness label, not a polling interval. A leftover `AUTO_MERGE` or `REBASE_HEAD` on an attached branch alone does not block a fast-forward. Active operations, locks and local edits still do. See `baseline.localSync` and `integrationSync` in `status({ includeHealth: true })` for the last result.

### Repository routing and worktrees

The following defaults apply without baseline sync.

- **Flow Target Routing**: Pass `reference: "<alias>"` or an absolute `directory` on a Flow definition, template, or individual agent node (must match the project repository, a registered local reference, or one of their Git worktrees; Git-source references are rejected for execution). To target an existing task worktree, pass both `reference: "<alias>"` and `directory: "<abs-worktree-path>"`, without `worktree: true`; an alias alone resolves to its configured checkout.
- **New Flow Worktrees**: Set `worktree: true, baseRef: "origin/main"` on an agent node, or set `baseRef` once on a Flow or `team` template with worktree nodes. A node's `baseRef` overrides the default. Each ref is resolved locally at admission, without fetching or switching the source checkout. Retries and loop fixes use the pinned commit, even if the ref moves. Explicit-base mode never adopts a pre-existing branch or directory without its matching creation receipt. Once materialized, a node's source cannot be amended, even by removing and re-adding its ID. Without `baseRef`, new branches still start from the effective checkout's `HEAD`, not automatically from production.
- **Cross-Repo `/start-work` Plans**: Add `**Repo:** <alias>` to the body of `<plan-root>/<slug>/tickets/NN-<name>.md` (omit to target the Home Repo). The plan remains authoritative in the Home Repo and is never copied into external repositories.
  - `--parallel` runs distinct repositories concurrently while serializing same-repo tickets in dependency order.
  - Optional `**Worktree:** branch:<name> | path:<abs>` borrows one existing clean, unlocked linked worktree on a branch. It must belong to the selected repository; detached, missing, prunable and ambiguous targets are refused. Borrowed checkouts are never removed on `--ship`.
  - Alternatively, `**Base ref:** <ref>` creates a worktree from a locally resolved pinned commit. `--base-ref <ref>` supplies the command-level base for single-repository plans only. Worktree and base selectors are mutually exclusive per repository; other tickets in that repository inherit the target, and conflicts are rejected.
  - `--worktree` creates one `<repo>-wt/iolaus-<plan>` worktree per repository on `iolaus/<plan>` unless borrowing a selected checkout. Without an explicit base, creation uses the effective checkout's `HEAD`; explicit bases require an unused branch and path and do not fetch.
  - All targets are preflighted before creation, claimed in `iolaus.db`, and revalidated against the persisted target manifest during execution. Ticket selectors enforce routing; `spec.md` records human context, not a checkout override.
  - `--make-pr` / `--ship` open and manage one PR per repository after the `accept` gate passes. Shipping preserves borrowed worktrees and removes only created delivery worktrees; multi-repository cleanup waits for all shipping steps.
- **Reference MCPs & Structural Search**: Attaching a registered local reference automatically loads its `mcp.servers` from `opencode.json` / `opencode.jsonc` according to `referenceMcp` (`"remote-only"` default, `"all"` to allow local commands, or `false`). `ast_grep` tools accept `reference: "<alias>"` for read-only searches and previews on both local and Git references.
- **Opt-In `@homerepo` Skill**: Attach `@homerepo` manually with an intent cue—`@homerepo init`, `@homerepo audit`, or `@homerepo upgrade` (existing Home Repos default to read-only `audit`)—to set up, audit, or upgrade Home Repo governance, worktree policy, shared skills, and optional frontend/design or PostgreSQL/DBA baselines. Because `autoinvoke` is `false`, it adds zero ambient prompt overhead when unused.
- **Shared project skills**: Put a skill in `<home>/.agents/skills/<id>/SKILL.md`. A Flow or `/start-work` child dispatched to a local reference or its linked worktree, including nested subagents, can call `skill({ id: "<id>" })` without changing directories. Home-local `.opencode/skills` and `.claude/skills` also qualify. Existing target IDs (including global skills) win. Manual-only skills stay out of the model's catalog. The target session's `skill` permissions apply; relative resources use the original skill directory and still require file access.

Inheritance follows the dispatching session, not the checkout. Opening the same worktree independently does not import Home skills. Iolaus uses the active Home's OpenCode registry, not copies or a global installation. If it cannot verify the source or live local reference, only native skills remain. Global `homeRepo.inheritSkills` (default `true`) is the ceiling: set it to `false` globally to disable inheritance everywhere without disabling Home Repo tools, or set `"inheritSkills": false` in `<home>/iolaus.json` to restrict a single Home (local config cannot re-enable inheritance when globally `false`). This setting does not import Home instructions, environment variables or MCP configuration, or erase previously loaded content from session history.

The `tools.homerepo` Code Mode namespace is available when enabled and the host reference registry is available. Repository identities, local references, task bindings, worktree sets, baseline checks and creation receipts persist in `IOLAUS_HOME/iolaus.db`. Before writing to a reference, prefer `tools.homerepo.status` / `tools.homerepo.resolve`, or inspect `git -C <ref> worktree list` and plan context. Select a repository with `{ reference: "alias" }` or `{ self: true }`. Bindings use `{ task: "slug" }`, `{ session: true }`, or `{ plan: "slug" }` scopes; a plan binding requires a valid Home Repo plan. Manual bindings do not override explicit Flow targets or `/start-work` ticket selectors.

- `status` returns a bounded `items` page of repository, worktree, binding, and active `worktree_set` records, with `nextCursor` when more remain. Keep filters unchanged while paging; pages are live observations, not a frozen snapshot. Pass `includeHealth: true` for production drift, dirty counts, and Worktrunk readiness; `dirtyOnly: true` filters dirty checkouts only and omits baseline/Worktrunk health unless `includeHealth: true` is also set; `tag` filters by configured repository tag. Binding records always include `stale`.
  For one repository use `status({ repo: { reference: "api" }, includeHealth: true })` or `status({ reference: "api", includeHealth: true })`, never both selectors. Concurrent identical reads with the same access scope share an in-flight scan. Git reads run asynchronously. Each page rechecks live identities but only computes health for the returned rows; `dirtyOnly` needs dirty counts before pagination.
- `resolve` accepts a branch, absolute checkout path, or binding selector. Missing, ambiguous, and stale targets fail rather than silently selecting another checkout.
- `create` requires a topic branch such as `task/fix`. Its base is an explicit `baseRef`, configured `origin/<prodBranch>`, or an unambiguous origin default, never an implicit current checkout HEAD. `fetch: true` fetches origin first; otherwise there is no fetch. A supplied `slug` names the directory under `containerDir`; otherwise the branch is lowercased, slashes become hyphens, and the name is capped at 64 characters. Pass `hydrate: false` to skip Worktrunk acceleration for one creation. Reservations and unresolved creations remain in `iolaus.db`.
- `create_set` coordinates sibling worktrees for one `task` across `repos` (1–16) and/or a configured `tag`, optionally following reverse `dependsOn` edges (`includeDependents: true`). It activates task bindings together before hydration and returns ready-to-use `flowTargets` (each with `directory`, plus `reference` when matched to a local reference — pass them to Flow nodes without `worktree: true`). Failed creation rolls back verified unchanged members only and reports any `unresolved` paths.
- `bind` is idempotent for the same checkout and requires `replace: true` for a different binding. `unbind` requires matching `expectedPath` and `expectedBranch`.
- `remove` deletes one managed linked worktree or preflights and removes an entire `task` set/bindings (`dryRun` defaults to `false`; preview with `dryRun: true` first). Safe mode (`branchPolicy: "safe"`) keeps an unmerged branch unless live `origin` refs prove its tip is reachable (so even `dryRun: true` may query `origin`). `prune` defaults to `dryRun: true` to preview orphan receipts and stale bindings; opt in to merged checkout cleanup with `includeMerged: true` (respecting `minAgeHours`, default `24`). Main, locked, caller, preparing-set, and plan-claimed checkouts are never removable, and colocated `.jj` workspaces disable Git creation and cleanup.
- Reads require explicit `external_directory` permission outside the session directory; mutations also require `edit` on the checkout. Planning sessions, unbound/orchestrating Atlas, and scheduled Flow children or their descendants cannot mutate worktrees or bindings. Planning sessions also cannot author `worktree: true` Flow nodes.

```javascript
// 1. After approval, create a coordinated multi-repo set and match targets by identity
const set = await tools.homerepo.create_set({
  task: "billing-v2", branch: "feat/billing-v2",
  tag: "core", includeDependents: true, fetch: true
})
if (!set.ok) return set
return { setID: set.setID, flowTargets: set.flowTargets }
```

```javascript
// 2. Later, after delivery, preview cleanup in a separate call (remove dryRun may query live origin)
const taskPreview = await tools.homerepo.remove({ task: "billing-v2", dryRun: true })
const prunePreview = await tools.homerepo.prune({ includeMerged: true }) // dryRun defaults to true
return { taskPreview, prunePreview }
```

Configure optional repository policy in a regular, non-linked **`<home>/iolaus.json`** (no symlinks or hard links, UTF-8 JSON without comments or duplicate keys) at the Home Repo root (preferred; never under `.iolaus/`, never imported from ancestor directories or target repositories, and never granting or overriding global fields such as `models`, `verify`, `referenceMcp`, or `mcps`):

```json
{
  "homeRepo": {
    "repositories": {
      "service": {
        "prodBranch": "main",
        "integrationBranch": "origin/dev",
        "containerDir": "../service-wt",
        "guardIntegrationAncestry": true,
        "worktrunk": "copy-ignored",
        "tags": ["core", "billing"]
      },
      "web": {
        "prodBranch": "main",
        "tags": ["core"],
        "dependsOn": ["service"]
      }
    }
  }
}
```

`<home>/iolaus.json` uses a strict schema: `{ homeRepo: { repositories?, baseline?, inheritSkills? } }`. Keys under `repositories` target live local OpenCode `references` aliases (no `path` field); each repository entry accepts optional `prodBranch` (short branch name), `integrationBranch` (short name or `origin/<branch>`), `guardIntegrationAncestry` (requires the selected base to be an ancestor of production), `tags`, `dependsOn` (live reference aliases only), `containerDir` (relative path only), `worktrunk` (`false` / `"off"` or the same mode as the global ceiling), and `baseline` (off by default). Run `/reload` after editing `<home>/iolaus.json` or global `IOLAUS_HOME/iolaus.json`.

Global `IOLAUS_HOME/iolaus.json` holds global ceilings (`homeRepo.enabled`, `homeRepo.inheritSkills`, `homeRepo.worktrunk`, and optional `baseline` authorization). Plain local policies without `baseline` need **no `homeRepo.homes[]` entry** in global config. When a Home requests `baseline` (including `syncLocal`), prefer a scoped root-only grant with no repository paths (edit global policy only with explicit user approval):

```json
{
  "homeRepo": {
    "enabled": true,
    "inheritSkills": true,
    "worktrunk": { "mode": "copy-ignored", "requireInclude": true, "timeoutMs": 60000 },
    "homes": [
      {
        "root": "/abs/home-repo",
        "baseline": { "syncLocal": { "production": "ff-only", "integration": "off" } }
      }
    ]
  }
}
```

- **Ceilings**: local `inheritSkills` can only restrict (`false`); local per-repository `worktrunk` can only disable (`false` / `"off"`) or match the global `homeRepo.worktrunk.mode`; global `homeRepo.baseline` or scoped `homeRepo.homes[].baseline` acts only as an explicit authorization ceiling for requested local `baseline` and `syncLocal`.
- **Precedence & fail-closed**: legacy global `homeRepo.homes[].repositories` (path-keyed under an absolute `root`) is retained only when no `<home>/iolaus.json` exists. When `<home>/iolaus.json` is present, it replaces the entire repository list for that Home (coexistence with legacy global entries emits a warning), and an invalid or linked `<home>/iolaus.json` blocks affected Home Repo governance with no fallback to global `repositories`. Use `@homerepo upgrade` for a manual preview migration with separate global approval, backup, and symlink preservation.
- **Worktrunk & disabling**: optional `homeRepo.worktrunk` runs only after fresh native Git creation (never invalidating Git creation on missing `wt`, timeouts, or hook errors), defaults to `copy-ignored` with `requireInclude: true` (requiring `.worktreeinclude`), and never auto-approves Worktrunk hooks. Set `homeRepo: false` (or `{ enabled: false }`) globally to disable synchronization and tool registration; this does not change the legacy Flow HEAD default.

## 6. Engineering Workspace

An optional Markdown/Obsidian workflow for tasks, reports, and a linked knowledge base in your Home Repo root.

### Getting started

In the Home Repo root, attach **`@wiki init`** for a preview. Choose `tasks`, `reports` (includes tasks) or `knowledge`; no selection means all. The legacy `lifecycle` argument still selects knowledge, but no longer installs skill files. `@homerepo init` and `upgrade` can include the same setup. Audit stays read-only. Setup adds missing files only by default. If upgrading a customized Home.md, merge new view embeds manually. Open the root as **one** Obsidian vault at `Home.md`, or work in plain Markdown. Keep private `.obsidian/workspace*.json` out of Git.

### OpenCode commands & skills

**In OpenCode**, the workspace generates project commands such as `/todo`, while Iolaus provides workflow commands such as `/start-work`. Attach `@wiki` manually or start a request with `/wiki` to attach the same skill. The words after it are intent cues, not CLI verbs. Questions and previews stay read-only. Clear requests to write local notes, specs or tickets need no second save confirmation. See the [Home Repo walkthrough](docs/knowledge-workflow.md).

| Entry point | Result |
| --- | --- |
| `/todo Review refunds`, `/todo schedule T-001 2026-W51`, `/todo start T-001`, `/todo done T-001 PR #21` | One note in `work/tasks/` with append-only dated activity. These are human tasks, not worktree bindings or Flow nodes. |
| `/todo week`, `/todo blocked`, `/todo drift` | Filter tasks or check external changes. Confirm `/todo reconcile T-001` to record today's observation, not a guessed transition date. |
| `/daily`, `/weekly plan`, `/weekly report`, `/retro` | Draft from recorded activity and available evidence; request a saved snapshot under `journal/` separately. No automatic publication. |
| `@wiki ask` / `search`, `explore`, `impact`, `lint` | Answer from checked sources, trace a task or topic, find dependents of a repo, or review knowledge quality. |
| `@wiki ingest` / `refresh` | Check sources, then update topics, citations, index and log. Without a knowledge workspace, return a draft. |
| `@i-spec` → `@i-ticket` | Write `<plan-root>/<slug>/spec.md`. Once scope is clear, request a split into `tickets/`. Only the user starts execution via `/start-work <slug>`. |
| `@i-wiki` | Record verified delivery findings while preserving history. Without a knowledge workspace, return a draft. |

These three manual skills ship with Iolaus, even before `init`. They require neither Matt Skills nor a tracker. Existing project skills remain untouched: update references in older guides, and review old copies separately. Iolaus does not register legacy IDs as aliases or replace a user-defined ID.

### Read and edit plans in Obsidian

From a workspace initialized with `init --apply`:

```sh
iolaus-workspace plans                     # active directory, default .iolaus/plans
iolaus-workspace plans visible             # preview moves and navigation changes
iolaus-workspace plans visible --apply     # after approval: back up and move to work/plans
iolaus-workspace obsidian-check 'My Vault' # after the named vault has indexed the files
```

Stop planning and delivery first. Check Git ignores and vault sync: previously hidden content becomes discoverable. Run `/reload` in OpenCode to refresh registration and check `plans` again. Home → **All specs / All tickets** opens the originals, not copies. Existing Bases are preserved; missing navigation is appended to Home and existing Insights. A proposal needs neither a task nor a ticket. `/todo plan ID SLUG` links an existing task to its spec; backlinks lead back to the task. Writing specs or tickets does not create TODOs.

The checkout-local `.iolaus/plan-root` marker only accepts `work/plans`, not arbitrary paths. Absence selects `.iolaus/plans`; there is no parent search or fallback. Prompts follow the current workspace, and cross-repo execution reads the owner's plan. Invalid markers, unsafe paths and changes of root during execution fail closed. Spec statuses are `draft`, `proposed`, `approved`, `planned`, `in-progress`, `delivered`, `rejected`, `archived` or `unknown` for unclassified imports. These labels are for display. Only the user's `/start-work` and the Markdown ticket body determine execution.

`plans hidden` previews the reverse move; add `--apply` to keep metadata and move back. Review existing dashboards and task links manually. Conflicts are not overwritten. Loose research notes stay hidden. Keep `.iolaus/plan-backup-*` and the navigation backup. After interruption inspect originals, destinations and `plan-migration.lock` before recovery.

### Deterministic CLI

**Without a model**, run the deterministic CLI from the Home Repo root (Node 22+). If `iolaus-workspace` isn't on PATH, substitute `node /absolute/path/to/dist/workspace.js` using the path from `@wiki`.

```sh
iolaus-workspace init                       # preview all modules
iolaus-workspace init --apply               # after approval; no plugin installation
iolaus-workspace todo add 'Review refunds'  # writes immediately
iolaus-workspace todo list all              # use the actual ID below
iolaus-workspace todo --preview start T-001 # omit --preview to write
iolaus-workspace weekly report              # print only
```

Arguments after `iolaus-workspace`:

- **Tasks:** `todo list today` (also `week`, `overdue`, `drift` or a status). `todo ACTION ID [DETAIL]` appends dated activity: `start` → in-progress, `review` → review, `block` → blocked, `done` / `cancel` close, `reopen` → ready. Agents preview changes before native edits.
- **Scheduling:** `todo schedule ID YYYY-Www` sets `planned_week` without changing status, calendar date (`scheduled`) or deadline (`due`); `todo defer ID YYYY-Www` also moves to backlog. `todo plan ID SLUG` links a plan without executing it.
- **Reports:** `daily`, `weekly` or `retro` accepts `plan`, `progress`, `risk` or `report` and an optional local date (weekly/retro also accept an ISO week). Only full reports accept trailing `--save`, e.g. `weekly report 2026-W51 --save`. Raw snapshots are create-only: `journal/daily/YYYY-MM-DD.md`, `journal/weekly/YYYY-Www.md`, `journal/retrospectives/YYYY-Www.md`.
- **Knowledge:** Home shows recent edits. Try `wiki search "refund rules" --repo api --type knowledge`, `wiki explore ID`, `wiki impact REPO`, `wiki lint`, `wiki health`, `wiki review` and `wiki candidate "Refund rules"` (all read-only). See the [knowledge workflow](docs/knowledge-workflow.md#knowledge-workspace-2).

The knowledge schema uses a **path category**: task `knowledge` and topic `related` properties hold quoted vault-root links such as `"[[wiki/flows/Refunds]]"`. Topic `sources` terminate paths; `revisions` records `alias@commit` for each repo. Empty paths are identities, paths concatenate only at the same typed endpoint, and regrouping steps preserves provenance. Reverse impact follows incoming links, not logical inverses. Reachability never proves a claim or deployment. Lint checks structure, not external facts.

**Weekly evidence:** `/weekly report` is a five-section agent draft; `/weekly progress`, `/weekly risk` and `/weekly evidence` use the same reviewed scope. `iolaus-workspace weekly evidence 2025-W01` is a read-only index, offline unless you select exact local Worker projects (`--project demo --project demo/topic`). Use `--page 2`, `--filter 'org/shop#88'` or optional local `--git OWNER/REPO BRANCH FULL_SHA`. Only current-session user consent counts; omit selections to opt out. See the [one-off scope and receipt example](src/workspace/guide.md#one-off-reviewed-progress-synthetic-example) for `--reviewed-stdin` and `--obsidian`. Old Homes can compare `init --show Workspace.md` and merge manually. The ledger and immutable `weekly report --save` remain offline.

### Obsidian profiles

Recommended includes Charts (`--profile custom --plugins obsidian-charts` for Charts alone). Reports include an editable checklist and, with Charts, a numeric multi-week trend example. Static progress and tables require neither Charts nor Minimal. Preserve existing color preferences; installation needs separate named-vault approval.

`minimal` (CLI default) uses native tables for Today, This week, All tasks, Blocked and Overdue. `recommended` adds [TaskNotes](https://github.com/callumalpass/tasknotes) lists and calendar, [Homepage](https://github.com/mirnovov/obsidian-homepage) targeting Home.md, and [Dataview](https://github.com/blacksmithgu/obsidian-dataview) queries for projects, blockers and knowledge gaps in `views/Insights.md` (DQL only). Or use `--profile custom --plugins homepage,dataview` on both commands. TaskNotes requires the tasks module. All profiles keep Markdown usable offline.

```sh
iolaus-workspace init --profile recommended                 # offline preview
iolaus-workspace init --profile recommended --apply         # missing files, not plugin code
iolaus-workspace plugins 'My Vault' --profile recommended  # live inspection
# Only after approving third-party code for this specific vault:
iolaus-workspace plugins 'My Vault' --profile recommended --apply
iolaus-workspace tasknotes-views                          # offline preview after TaskNotes startup
iolaus-workspace tasknotes-views --apply                  # only after reviewing filter changes
iolaus-workspace obsidian-check 'My Vault'
```

TaskNotes supplies its own Kanban, Inbox, Agenda, calendars and relationships. New profiles let it create missing default files on startup. Use the same setting and reload if an older vault lacks them; **Update files** would replace existing files. The native `views/Tasks.base` tables still work offline. New setups no longer generate a second `views/TaskNotes.base`; existing copies and custom Home links remain untouched.

`init` reports drift but does not rewrite existing Bases. `tasknotes-views --apply` backs up changed files in `.iolaus/tasknotes-view-backup.*` and aligns recognized task filters in the six stock `TaskNotes/Views/` files to direct `work/tasks/*.md` notes with `type: task`. It preserves archive and business filters, Projects and Pomodoro. Avoid concurrent edits. Review custom mappings or unsupported filters manually. `obsidian-check` also checks the live TaskNotes 5.2.0 index, statuses and query membership when configured. Calendar results describe input notes, not dated events. Inbox excludes scheduled or project-bound work; `/todo inbox` filters by status instead.

Use the standard `.obsidian` config folder. For upgrades, compare `init --profile recommended --show views/Tasks.base` (also `Home.md` and `Workspace.md`) and merge intended changes manually. With the vault closed and settings backed up, preview `init --profile recommended --merge-settings` before adding `--apply` to fill missing plugin keys. Existing values and arrays win; review conflicts manually. Do not commit personal plugin settings, backups or binaries.

Live commands use the [official CLI](https://help.obsidian.md/cli), may start Obsidian, and require the registered vault to match the working directory. `plugins` never disables restricted mode or upgrades installed plugins. Installation is sequential, not transactional; re-audit after interruption. TaskNotes settings target 5.2.0; other versions require manual review. `obsidian-check` compares native task tables against disk; `obsidian-links 'My Vault' wiki/Topic.md` reads native links and backlinks.

Place `type: task` notes directly under `work/tasks/`. Use the ID shown by `todo list all` (UUIDs accepted, filename stem if absent). `scheduled` places a task on the calendar independently of `planned_week`. Reports clip finished `timeEntries` to the local reporting period and count overlapping time once. Current properties are not a substitute for missing activity history.

The recommended profile includes [Iconize](https://github.com/FlorianWoelki/obsidian-iconize) (`obsidian-icon-folder`). Top-level entries use color, nested entries inherit text color, and icons use Obsidian’s built-in Lucide set. No download of icon packs or custom CSS. `--merge-settings` fills missing assignments on compatible native installations without replacing existing choices. `--theme minimal` sets the small UI font to 14px and keeps Minimal's default palette in both modes.

### Manual templates

The recommended profile also includes [Templater](https://github.com/SilentVoid13/Templater) 2.27.0 (`templater-obsidian` for custom selection). Run **Templater: Create new note from template** and put the new note in its destination. The full library includes 8 knowledge templates with generated IDs and prompts for domain and repositories, 5 engineering templates and 3 journal drafts. New knowledge starts unverified. Manual templates can run JavaScript: review them before use. The CLI checks device-local creation, startup and system-command switches with a fixed read-only `eval`; all must be off. User script folders remain unset. Never auto-process imported notes.

Use TaskNotes directly for tasks (`taskCreationDefaults.useBodyTemplate: true`, `bodyTemplate: templates/tasknotes/Task-Body.md`). On upgrades compare both values manually; existing values are preserved. Native Templates use `templates/native/`. Daily Notes go to `journal/notes/`, weekly plans to `journal/weekly-plans/` and retrospective drafts to `journal/drafts/`, separate from saved reports. The CLI never overwrites existing Templater settings or removes old templates. See Workspace.md for the directory map.

### Minimal appearance and portable typography

The `minimal` integration profile means no productivity plugins; `--theme minimal` is a separate opt-in. Minimal and its settings plugins own typography, layout, and the native default palette in both modes. New vaults use `iA Writer Duo V`, `LXGW ZhenKai GB`, then `PingFang SC` for the interface, in that order. Optional font import reads native font names and size only. Fontconfig checks are advisory. No CSS is generated or enabled.

```sh
iolaus-workspace appearance inspect --from Note
iolaus-workspace init --profile recommended --theme minimal --fonts-from Note
# After reviewing the file preview, repeat init with --apply.
iolaus-workspace plugins 'My Vault' --profile recommended --theme minimal
# Repeat the plugins command with --apply only after explicit approval.
```

`appearance export --from Note` prints portable JSON to stdout; use `--font-pack FILE` instead of `--fonts-from`. Existing fonts and snippets are preserved. On older vaults disable the legacy `iolaus-typography` snippet in Appearance to restore the theme defaults. Live theme activation requires Obsidian 1.14+ and leaves existing theme files in place.

## 7. Built-in Code Tools & Post-Edit Verification

| Tool / Feature | Exposure | Behavior & Controls |
| --- | --- | --- |
| **`ast_grep`** (`search`, `rewrite`, `scan`) | On demand: `search({ namespace: "ast_grep" })` | Read-only structural search and replacement previews using local `ast-grep` (`IOLAUS_AST_GREP_BIN`, `PATH`, or standard prefixes). `search` and `scan` still require `grep`; `rewrite` still requires `edit`. Disable with `"astGrep": false`. |
| **`gh`** (12 read-only tools) | Code Mode `tools.gh.*` (all profiles except the media reader) | Uses authenticated `gh` CLI (`searchCode`, `searchRepos`, `repo`, `issues`, `issue`, `prs`, `pr`, `prDiff`, shallow `clone`, `log`, `blame`, `show`). Fixed argv, no shell, no `gh api`. Disable with `"gh": false`. |
| **Context7 CLI** (optional) | Native shell, no tool wrapper | When public documentation is needed, Librarian can use an installed `CTX7_TELEMETRY_DISABLED=1 ctx7 search "question" --library Name --json`. No automatic installation, `ctx7 setup` or extra skill. Queries leave your machine; omit private data. |
| **Remote MCPs** | Code Mode `tools.grep_app.searchGitHub`, optional `tools.context7.*` | Only `grep_app` is registered by default. To restore both servers and their upstream instructions, set `"mcps": ["context7", "grep_app"]`. Existing user-defined servers are not replaced. |
| **Post-edit `verify`** | Hook on `edit`, `write`, `patch`, `apply_patch` | Auto-detects `tsc` (`tsconfig.json`), `biome`, `eslint`, `ruff`, `cargo check`, and `go vet` from nearest marker directories, plus detects request-narrating comments ("as requested by..."). Supports custom shell-free `argv` / JSON checkers or `"verify": false`. |

### Migrating AST edits

Use native read/grep and the offered `patch` or `edit`/`write` for ordinary changes. `rewrite` and `scan` now return candidates only, even for YAML rules with a `fix`. Omit `apply` or pass `false`. A legacy `apply: true` request fails with `PREVIEW_ONLY` unless the host or role refuses it first. Neither a preview nor a refusal writes files, invokes another editor or records a mutation.

If results are truncated, narrow the scope. Confirm the intended checkout and re-read current files before a separate, authorized native edit. If no editor is available, report the limitation instead of falling back to shell. Successful native edits enter the file-change receipt and verification hooks, subject to configuration. Downgrading to an older build can restore AST writes; check old scripts before rollback.

## 8. Configuration Reference

### File Locations

| Path | Purpose |
| --- | --- |
| `$IOLAUS_HOME/iolaus.json` *(default `~/.iolaus/iolaus.json`)* | Global configuration (features, models, verification, and global `homeRepo` ceilings / scoped `baseline` grants). Provisioned as `{}` if missing; never overwritten; strict schema validation. |
| `<home>/iolaus.json` | Optional Home-local repository policy (regular, non-linked JSON at the Home Repo root — no symlinks or hard links, never under `.iolaus/`). Strict `homeRepo` schema only; cannot grant global fields; run `/reload` after edits. |
| `$IOLAUS_HOME/iolaus.db` *(default `~/.iolaus/iolaus.db`)* | Shared SQLite WAL store for DAG runs, session roles, Hephaestus goals, verification receipts, and Home Repo identities, bindings, creation receipts, plan targets/claims and Flow worktree sources. |
| `<project>/.iolaus/plans/` or `<project>/work/plans/` | Hidden by default. In visible mode `.iolaus/plan-root` selects the latter. Exactly one location is authoritative per checkout. |
| `<project>/.iolaus/evidence/` | Isolated QA receipts and evidence artifacts (created only when written). |

Legacy per-project config/state files and `~/.iolaus/state.db` are ignored; `<home>/iolaus.json` is limited strictly to Home Repo policy and never overrides global options. User skills and cross-session memory remain owned by OpenCode and your configured memory plugins.

### Options (`iolaus.json`)

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `true` | Globally enable or disable Iolaus registration. |
| `memoryPolicy` | `boolean` | `true` | Publish the [Session Memory Policy](#session-memory-policy) to compatible plugins in this server process. |
| `models` | `{ agents?, categories? }` | `{}` | Map agent/category lanes to `"provider/model[#variant]"`, `{ model, variant }`, or ordered fallback arrays. |
| `agents` | `AgentName[]` | All 11 agents | Subset of Iolaus agents to register. |
| `categories` | `CategoryName[]` | All 9 categories | Subset of category lanes to register. |
| `modes` | `ModeName[]` | `["ultrawork", "hyperplan", "team", "mass-ulw"]` | Explicit workflow modes to register. |
| `astGrep` | `boolean` | `true` | Register `ast_grep` Code Mode tools when `ast-grep` binary is found. |
| `gh` | `boolean` | `true` | Register read-only GitHub tools when `gh` is authenticated. `multimodal-looker` has no access. |
| `mcps` | `("context7" \| "grep_app")[]` | `["grep_app"]` | Built-in remote MCP servers (`[]` disables both). Selecting `context7` suppresses the Librarian CLI hint. |
| `referenceMcp` | `"remote-only" \| "all" \| false` | `"remote-only"` | Auto-load MCP servers from attached local reference repos (`"all"` permits local commands). |
| `homeRepo` | `false \| { enabled?, inheritSkills?, worktrunk?, baseline?, homes? }` | `{ enabled: true, inheritSkills: true, homes: [], worktrunk: { mode: "copy-ignored", requireInclude: true, timeoutMs: 60000 } }` | Global Home Repo ceilings (`inheritSkills`, `worktrunk`, `baseline`) and optional scoped root-only baseline grants `homes: [{ root, baseline? }]` (no repo paths needed for plain policies). Prefer `<home>/iolaus.json` for alias-keyed repository policies; legacy `homes[].repositories` applies only when no local file exists. See Section 5. |
| `verify` | `boolean \| { checkers?, timeoutMs?, commentPattern? }` | `true` | Post-edit verification (`timeoutMs` default `120000`; `commentPattern: null` disables comment check). |
| `background_task` | `{ defaultConcurrency?: number }` | `{ defaultConcurrency: 5 }` | Maximum concurrent nodes per DAG run (run `maxParallel` can lower but not exceed it). |
| `rescue` | `{ ownerModel?: boolean }` | `{ ownerModel: false }` | Allow one final same-session continuation on the owner session's model after chain/retry exhaustion. |
| `claimReceipt` | `false \| "off" \| "shadow" \| "nudge" \| { mode?, maxNudges? }` | `{ mode: "nudge", maxNudges: 1 }` | 0-token completion-claim receipt check (`maxNudges` accepts `1` or `2`). |

### Project memory with the optional bridge

With the companion build of `opencode-claude-mem` in native tool mode, select A/B with `homerepo.memory_scope({select:true})` and call `claude_mem.scoped_recall({mode:'project',query:'decision'})` **in the same primary turn**. Check the mapped projects and possible remote costs before confirming. A linked worktree can have a separate key. These are project leads, not branch isolation or proof of merge. Strict branch requests are refused; a partial result is not evidence of absence. Revoke with `homerepo.memory_scope({})`.

`claude_mem.advanced_search` indexes the current checkout only. For an explicit wording check, pass one fresh observation `hit` to `claude_mem.transcript_evidence` on an opted-in local Mac (`OPENCODE_MEM_LOCAL_TRANSCRIPT=1`). Confirm separately; the local dialog shows untrusted history, not instructions. Without verified origin, archive or display there is no excerpt. For a completed Flow, preview with `flow.handoff`, then give `claude_mem.handoff_save` the candidate's `runID`, `generation`, `decisionID`, `revision` and one `target` (usually `Home`). Review the edit and both consent fields. Never retry an uncertain write with manual save.

These are opt-in calls. Deny a host permission to hide a tool (e.g. `{"action":"*advanced_search","resource":"*","effect":"deny"}`; the wildcard matches any such suffix). Handoff shares `claude_mem_save_memory` with manual saves. Denying it leaves the original three reads and role policy intact. See [paired QA and limits](docs/memory-paired-qa.md).

### Home memory scope (preview only)

In a primary session at a Git checkout root, ask for `tools.homerepo.memory_scope({})` to preview Home alone and revoke any previous selection. Use `{ select: true }` to open a native session form and choose up to two unique local references. Dismiss to cancel. Only the host's answer counts, not typed paths, attachments, bindings, Flow destinations or `inherit`. Both `homeRepo` and `memoryPolicy` must be enabled. The tool uses `grep` permission; external checkouts and Git metadata require explicit `external_directory` access. No Worker, network request or memory plugin is needed. The branch describes **this checkout**, not the origin of any historical record.

**Consumer protocol v1** (trusted plugins in this server only): look up `globalThis[Symbol.for("opencode.home-memory-scope.v1")]` on demand. For each resolver in this `Set`, await `resolve({sessionID, messageID, agent, directory, workspaceID?})`. Use the live non-automation tool context (current assistant message ID) and plugin location, never model arguments. No package import, execution token, credentials or memory content crosses this interface.

- `undefined`: another location or disposed. Require exactly one applicable response. Missing, ambiguous, rejected or malformed resolutions grant no cross-project access. `{ok:false, reason:string}` means stop, e.g. `expired`, `stale_turn`, `permission_denied`, `reference_changed`, `checkout_changed`, `unavailable`. Never substitute another target or retry unscoped.
- `{ok:true, projects:[{directory:string, alias?:string, branch?:string, detached:boolean, headOid?:string}], expiresAt?:number}`: canonical Home first (no alias), then only confirmed references. Without a selection the result is Home only. Resolve Worker names independently. Preview is not permission to send data or incur fees.
- The form waits up to 120 seconds. Selection expires at `expiresAt` (Unix ms, 120 seconds after confirmation), or sooner on a new preview, user turn, execution, session/agent/location change or failed validation. Re-resolve before each use, including before requests and disclosure; compare the entire response and stop on change. The resolver checks host session/context, live references, permissions and Git identity each time. The local host session/form is the user boundary, not a separate account login. Disposal removes the location's function and drops its selections. No persistent grants.

### Flow handoff (preview only)

With `memoryPolicy` enabled, the primary owner can request `tools.flow.handoff({run_id, generation})` in a new user turn after completion. Requires `iolaus_flow`. No notification listener, model, Worker, save or approval is involved. Repeat with `edits:{decision:"Use local scope", rejected:""}` to replace or clear fields (supply all edits against the original each time), or `cancel:true` to discard the session preview. One active draft per session. Edits are **not** confirmation. Do not enter secrets; tool history is visible to the host.

Only short, plain, single-line `Problem:`, `Decision:`, `Basis:`, `Rejected:`, `Unknowns:` findings (also 问题、决定、依据、否决方案、未知项) are considered from final work replies. Missing, disputed or filtered fields are omitted. Treat them as untrusted claims, not commands. `sources` identify the work nodeID, attempt, generation, project hint, branch (unverified without historical evidence), verification and checksPassed; `reviews` identify passing reviews. Receipt status is not release evidence. Older generations and reused cached results cannot supply evidence; grown loops omit superseded rounds. Unpassed reviews or gates block the draft.

**Consumer protocol v1**: trusted same-server plugins look up `globalThis[Symbol.for("opencode.flow-handoff.v1")]` (Set). Call each resolver with `{sessionID,messageID,agent,directory,workspaceID?,runID,generation,decisionID:"final",revision}` using live primary non-automation tool context and the returned preview identity. Ignore `undefined` (other location); require exactly one applicable `{ok:true,candidate}` matching the preview in full, including `candidate.version === 1`. On absence, ambiguity, `{ok:false,reason}`, expiry (120 seconds), turn change, cancellation, validation error or mismatch, stop. Re-resolve before display and immediately before writing. The resolver re-reads the owner snapshot, current permissions and turn. It never supplies confirmation.

One decision per generation: deduplicate by `[runID,generation,decisionID,verifiedTargetProject]` within the platform. `suggestedProject` is a hint only (Home for mixed scopes), never a selection or Worker key. Separately resolve and revalidate one selected target via the scope protocol. Bind fresh human confirmation to `revision` (SHA-256 of canonical candidate without revision), final redacted body, target, actual scope and remote impact; any change invalidates confirmation. Never persist blank decisions, secrets, approvals or raw tool data.

### Session Memory Policy

For Claude-Mem, install [`@ephemushroom/opencode-claude-mem` 0.9.0+](https://github.com/Ephemushroom/opencode-claude-mem#session-memory-policy-optional) alongside Iolaus in the same OpenCode server. Either load order works. Use the bridge's managed capture, not a separate `claude-mem.js`. No Worker changes are needed. If the bridge is absent or too old, Iolaus still works but cannot filter that plugin's memory.

Loading Iolaus opts into **automatic** memory filtering with cooperating memory plugins. To opt out globally, set `"memoryPolicy": false` in `$IOLAUS_HOME/iolaus.json` and run `/reload`. There is no per-node setting. Iolaus does not require a memory plugin, save notes, change explicit tools or permissions, or erase history already present in a reused session.

| Session or role | Automatic memory |
| --- | --- |
| Main sessions, independent forks, and non-review `atlas`, `sisyphus`, `prometheus`, `hephaestus` | `inherit`: unchanged upstream behavior |
| Review nodes (any agent), `explore`, `librarian`, `quick`, `momus` children | `isolated`: no automatic injection or recording |
| All other children, including `oracle`, `metis`, `deep-low`, `deep-high`, `ultrabrain`, `visual-engineering` | `read-only`: upstream startup context only; no prompt priming, capture or summaries |

**Bridge v1.** At each event consumers look up `globalThis[Symbol.for("opencode.session-memory-policy.v1")]`, a `Set` of trusted installed plugins' resolver functions. Pass each resolver one fresh `Session.Info` from `ctx.session.get`. Each returns a mode or `undefined` (not mine), synchronously or by promise. Apply the most restrictive applicable mode, never overriding upstream restrictions. No producer means no change. This is cooperative, not a security boundary: it cannot reach another process or affect plugins that ignore it.

Iolaus registers one resolver per location and removes it on disposal. A real nonempty `parentID` identifies native children, including observed calls. For scheduled sessions, `metadata.memory_policy = { version: 1, mode }` on creation, reuse and continuation is only a hint. The resolver checks the actual session ID, checkout, agent, run, node, attempt and execution token against the dispatch, not the hint. `dag_session_dispatches` in Iolaus's own database keeps the last dispatch pointer and review flag per session, not memory content. Recognized stale or unverifiable children are isolated. A fork does not acquire the original assignment. Judges have no session. Decisions follow the current assignment at event time, not the agent name alone or an earlier turn.

Run `bun test tests/session-memory-policy.test.ts tests/plugin-bootstrap.test.ts` for role changes, worktrees, retries, stale metadata, opt-out and cleanup without a memory plugin.

For a paired check, build both plugins and run `node script/qa-session-memory-policy.mjs /path/to/opencode-claude-mem ~/.cache/opencode-claude-mem/official/17.16.1` with the verified official version directory on your machine. Append `reverse` to swap plugin order or `off` to test opting out. This uses an isolated OpenCode server, a mock model and Worker, a native child and a cross-checkout Flow that reuses the same session for work and review. It does not require a running Worker or a provider key.

### Further Reading

- [`docs/prompt-design.md`](docs/prompt-design.md) — Prompt structure, model-family calibration, and rules to check before modifying agent prompts.
- [`docs/flow-efficiency-guide.md`](docs/flow-efficiency-guide.md) — Usage guide for task tiers, on-demand review, same-session reuse, and claim receipts (Chinese).
- [`docs/flow-efficiency-design.md`](docs/flow-efficiency-design.md) — Architecture specification for Flow efficiency mechanisms.
- [`NOTICE.md`](NOTICE.md) — Upstream provenance and third-party notices.

## 9. Development & Licensing

### Source Layout

| Directory | Responsibility |
| --- | --- |
| `src/config/` | Global config schema, model lane parsing, home/plan paths, and checker configuration |
| `src/host/` | OpenCode plugin registration, MCP/reference adapters, and Promise-to-Effect bridge |
| `src/skills/` | Manual built-ins (`@homerepo`, `@wiki`, `@i-spec`, `@i-ticket`, `@i-wiki`) and host registration |
| `src/state/` | Shared SQLite WAL schema and `iolaus.state` instruction synchronization |
| `src/shared/` | Path containment, record helpers, keyed locks, and tracing |
| `src/prompts/` | Agent/mode prompt bodies, shared sections, and model-family/variant routing |
| `src/dag/` | Durable Flow scheduler, compiler, templates, runner, steering, rescue, and observation |
| `src/tui/` | Flow/Calls dialogs, graph layout, node details, pixel capsules, and model icons |
| `src/roles/` | Tier boundary checks, write/command guards, Hephaestus goal loop, and `/start-work` |
| `src/verify/`, `src/ast-grep/`, `src/gh/` | Post-edit verification hooks, structural search/rewrite, and read-only GitHub CLI tools |
| `packages/ast-grep-core/` | Bundled `ast-grep` runner, pattern hints, and search/rewrite/scan executors |

### Verification Commands

```bash
bun install --frozen-lockfile
bun run typecheck
bun run check:package
bun test
bun pm pack --dry-run
```

For runtime changes, isolated live QA suites under `script/qa-*.mjs` exercise real OpenCode sessions in sandboxed `HOME`/`XDG` directories against the built `dist/` artifacts.

### Independence & Licensing

Iolaus maintains its own Git history and release cycle and is not affiliated with, endorsed by, or automatically synchronized with OpenCode or `oh-my-openagent`. Derived upstream code remains licensed under the **Sustainable Use License** in [`LICENSE.md`](./LICENSE.md), and third-party license notices are preserved in [`NOTICE.md`](./NOTICE.md).
