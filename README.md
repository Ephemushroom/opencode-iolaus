# Iolaus for OpenCode

Iolaus is an independently maintained OpenCode 2 plugin retaining OMO's agent prompts, mode prompts, model-family selection, and a local durable DAG for multi-Agent execution.

Retained upstream modules and Iolaus-authored additions are documented in `NOTICE.md`. The historical OpenCode2 adapter snapshot is not distributed; Iolaus owns its active runtime and integration.

## Usage

Add the package to OpenCode's V2 plugin list:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-iolaus"]
}
```

For the live Flow sidebar, add the TUI entry alongside the main plugin:

```jsonc
{
  "plugins": ["opencode-iolaus", "opencode-iolaus/tui"]
}
```

Iolaus 0.2.0 builds and runs its live QA against OpenCode 2.4.6, with a `@opencode/plugin: ^2.4.3` peer range. It requires the host's `effect: 4.1.0` and `@opentui/core` / `@opentui/solid` `>=0.9.9`. Bundled builds externalize `effect`, `@opencode/plugin`, and `@opentui/core` so the plugin shares the host's runtime instance rather than loading duplicate copies.

The TUI also supports OpenCode 2.5.0 and the `opencode-native` 0.1.0-preview.3 JS compatibility host. Native preview uses the host's Markdown defaults, text icons and flat capsules when no OpenTUI scene exists. Cell widths fall back to `Bun.stringWidth` when the host's `measureEditText` export is inert; dialogs use renderable focus events and the Solid resize hook on both hosts. The TUI imports RPC through `@opencode/plugin/rpc` without loading the Effect-backed plugin barrel. Run `node script/qa-native-compat.mjs <evidence-dir>` with `QA_OPENCODE_BIN` selecting either host for isolated keyboard, mouse, Markdown, scroll and layout QA. The preview still reports its unsupported `nativeScene`, measurement probe and `flexBasis` once; `flexBasis` is retained for correct OpenTUI layouts.

Iolaus registers agents under their plain names (`sisyphus`, `oracle`, `quick`) and commands `/ultrawork`, `/hyperplan`, `/team`, `/goal`, `/start-work`. The host's own `explore` agent is replaced by Iolaus's. It does not replace `build`, `plan`, the default model, or OpenCode's native tools. Configure `{ "enabled": false }` in `IOLAUS_HOME/iolaus.json` to disable it globally.

Model routing follows configuration only. Write `~/.iolaus/iolaus.json` (or `IOLAUS_HOME/iolaus.json`) to pin models per lane:

```json
{
  "models": {
    "agents": { "oracle": "openai/gpt-5.6-sol#xhigh", "sisyphus": { "model": "anthropic/claude-opus-5-5", "variant": "max" } },
    "categories": { "quick": "openai/gpt-6-luna-fast#low", "writing": "anthropic/claude-fable-5-1" }
  }
}
```

A lane may also name an ordered chain, for example `"quick": ["openai/gpt-6-luna-fast#low", "deepseek/deepseek-flash"]`: the first model is the lane's model, and the rest are runtime fallbacks for DAG nodes. Omit the optional node `model` to inherit this chain; an explicit `provider/model[#variant]` override does not inherit provider-error fallbacks. Configure chains in `iolaus.json`, not `fallbackModels` in authoring input.

Plugin options and legacy `models.json` files are ignored. Iolaus is config-first and ships no default model chain: a lane you do not configure is not registered, and a DAG node targeting it is rejected with `model_unavailable`. Use top-level `agents` / `categories` in the global file to select which lanes register.

## Prompt design and Flow efficiency

How the prompts are structured, which rules come from Anthropic's and OpenAI's current guidance, why Flow is described as a capability rather than a todo replacement, and what to check before changing a prompt: [`docs/prompt-design.md`](docs/prompt-design.md). Read it before editing a primary agent's prompt or adding a model lane.

For task-tier routing (L0–L3), on-demand review options, same-session reuse (`sessionFrom`), Delta-only re-review, and 0-token `claim-receipt` verification, see the Chinese usage guide [`docs/flow-efficiency-guide.md`](docs/flow-efficiency-guide.md) and the architecture spec [`docs/flow-efficiency-design.md`](docs/flow-efficiency-design.md).

## Three workflows

Iolaus has three top-level workflows run by four primary agents. You pick the workflow with a command; no primary hands work to another primary.

| Workflow | Primary | Command |
| --- | --- | --- |
| Do anything | Sisyphus | `/ultrawork <task>` |
| Goal loop | Hephaestus | `/goal <task>`, `/goal pause`, `/goal resume`, `/goal clear` |
| Plan, then implement | Prometheus → Atlas | `/hyperplan <request>`, then `/start-work <plan>` |

The slash commands have OMO-style keyword aliases. A leading keyword selects the same mode and hands the session to its owning agent, exactly as the command does:

| You type | Same as | What happens |
| --- | --- | --- |
| `ulw <task>` or `ultrawork <task>` | `/ultrawork <task>` | Sisyphus creates the `ultrawork` Flow and remains available; `wait` is optional |
| `ulw plan <request>`, `ulw-plan <request>` | `/hyperplan <request>` | Prometheus plans; the reviewed plan waits for your `/start-work <plan>` |
| `ulw-execute <plan>` | `/start-work <plan>` | Atlas runs the plan, one fresh session per ticket |
| `/mass-ulw <task>` or `mass-ulw <task>` | mode `mass-ulw` | Sisyphus writes explicit dependency graphs and starts each phase via Code Mode `tools.flow.start` |

`mass-ulw` is a mode, not a template: no built-in graph exists because the task decides the phases. It requires the first run before implementation starts and verification before advancing a phase. The runtime's `inputs` bindings are local to one run and must name upstream nodes; they cannot reference nodes in a previous run. A separate run needs the prior findings supplied in its task context.

Ultrawork keeps **light** as the default. Pin heavy with `ulw heavy <task>`, `ulw --heavy <task>`, or `/ulw --heavy <task>` (also `/ultrawork` and `/ultra`); pin light with `ulw light <task>` or `ulw --light <task>`. `ulw --no-review <task>` explicitly skips review, including when chained after `--heavy`. Leading options are removed from the task passed to the template. Bare `heavy`/`light` count only immediately after the mode prefix with a nonempty task; `ulw heavy` and `ulw fix heavy query` keep those words as task text. Repeated tier flags use the last value. Without explicit options, the existing risk-based classification remains in effect.

Prometheus → Atlas is one workflow with a hand-off only you make: Prometheus writes the plan and stops, and Atlas starts when you run `/start-work <plan>` and the plan validates.

Each primary has one job, and the plugin enforces it in code rather than in prompt text:

- **Sisyphus** does anything. `/ultrawork <task>` belongs to it.
- **Hephaestus** is a goal loop on any model. In a top-level session every request becomes, or updates, the session goal. Iolaus resumes an active goal when the session goes idle, up to 50 times, pausing after three turns in a row without a tool call. Running subagents, image jobs, Code Mode jobs, and video jobs owned by the session get to report back before the loop continues. Hephaestus ends the loop by calling `update_goal` with `complete` (or `paused` when only you can unblock it). `/goal <task>` switches to it. Goals live in `IOLAUS_HOME/iolaus.db`.
- **Prometheus** only plans. It may write `.iolaus/plans/`, `CONTEXT.md`, `CONTEXT-MAP.md`, `GLOSSARY.md`, `GLOSSARY-MAP.md` and `docs/adr/`; glossary files may also live in subdirectories. Every other write, shell, and any template but `hyperplan` is refused, and the subagents and DAG nodes it starts run read-only too. `/hyperplan <request>` belongs to it. A plan is `.iolaus/plans/<plan>/spec.md` plus `tickets/NN-<name>.md`, each with a `**Blocked by:** None` or `**Blocked by:** 01, 02` line.
- **Atlas** only implements a plan. Until `/start-work <plan>` it can read and nothing else. `/start-work` checks the plan, then runs it as a DAG: one fresh Atlas session per ticket in blocking order, so the planning conversation never enters an implementer's context, then Momus reviews the Standards and Spec axes side by side, one fix pass runs if either fails (reusing the ticket's Atlas session via `sessionFrom` on single-ticket plans), and an accept gate waits for you.
  - `--light` skips independent review and `fix` on single-ticket plans (relying on ticket verification and claim receipts), or merges Standards and Spec into one compact Momus `review` node on multi-ticket plans.
  - `--no-review` skips `review-standards`, `review-spec`, and `fix` for any plan, sending finished tickets straight to `accept` (and optional `--make-pr`/`--ship`).
  - `/start-work <plan> --worktree [path]` runs the whole plan in a git worktree on branch `iolaus/<plan>` (default path `<repo>-wt/<plan>`, reused when it already is that branch's worktree); the plan is copied into it. Your own working tree is not touched.
  - `--make-pr` implies `--worktree`; after you approve the accept gate, an Atlas node commits the work, pushes the branch and opens the PR with `gh pr create`. Its show-me body covers what changed and why, actual verification commands/outputs and observable evidence, then review outcomes, risk and rollback. Ticket reports and reviews supply the evidence; unverified claims must be identified, not invented.
  - `--ship` implies `--make-pr`; after the PR opens, an Atlas node watches `gh pr checks`, fixes failures on the branch, merges with a merge commit once the checks pass, and removes the worktree (never with `--force`).

For a **Home Repo plan**, add an optional `**Repo:** repo-a` line to each ticket,
naming one registered local reference. Omitted means the Home Repo. A ticket
targets one repository; split cross-repo work into tickets connected by
`**Blocked by:**`. Unknown aliases and Git-source references are rejected before
worktrees or a run are created.

`/start-work cross-sync --worktree --parallel --make-pr` runs independent
repositories concurrently, while tickets within each repository share one
working tree and serialize in dependency order (ticket number breaks ties).
Forward dependencies remain valid. Without `--parallel`, concurrency stays 1;
`--parallel` requires at least two distinct repositories. For parallel worktrees
inside one repository, use `/team` instead.

With Repo metadata, `--worktree` creates one `<repo>-wt/iolaus-<plan>` delivery
worktree per repository on `iolaus/<plan>`, based on its first-mentioned target's
HEAD. Aliases of the same repository count once; without `--worktree`, aliases
pointing at different working directories of that repository are rejected.
An explicit `--worktree <path>` requires a single target repository.
The plan stays authoritative in Home Repo and is never copied into external
repositories. Foreign workers receive absolute plan paths and scoped external-directory
access to that authorized plan alone; edit permissions remain unchanged. Unrelated
external reads still follow host permissions. Removing or invalidating the Home Repo plan revokes
their write authorization, including nested Atlas workers.

Reviews inspect every target's diff and status, and fixes apply to those exact
directories. A single external target hosts its own reviews and fixes; otherwise
these run from Home Repo. After acceptance, `--make-pr` and `--ship` deliver one
PR per repository, with coordinated-change context and sibling branch links where
helpful. Plans without Repo metadata retain the original single-repo behavior.

Running one of these commands in another agent's top-level session switches the session to the owning agent first; the session keeps its model. Commands act only in top-level sessions: in a subagent or DAG child, `/start-work` or `/goal` is ordinary prompt text.

With Hephaestus enabled, `/goal` controls the Iolaus goal, not OpenCode's native goal store. Resume gives a paused goal a fresh budget; clear deletes it, so resuming cannot bring it back. Without Hephaestus, OpenCode keeps its native command.

### Who may delegate to whom

Everything that is not a primary is a shared lower worker: the specialists (`oracle`, `librarian`, `explore`, `metis`, `momus`, `multimodal-looker`, `sisyphus-junior`) and the category lanes (`quick`, `deep-low`, `deep-high`, ...). The rule is short:

- A primary may delegate to lower workers and to its own primary as an internal worker (Sisyphus to Sisyphus, Hephaestus to Hephaestus). It may not delegate to another primary.
- A lower worker, and anything below it, may not invoke any primary.
- Atlas implements only as a ticket of a `/start-work` run started from a top-level Atlas session on a valid plan. A ticket may use Atlas as its own internal worker; no other Iolaus agent can start Atlas, and an authorized ticket node cannot be amended afterwards.

The same rule covers native `subagent` calls and Flow nodes, including `judge` nodes; a DAG is a way to schedule work, not a way around the rule. Authority comes from native host parentage or a DAG session ID matched to its stored execution and owner, plus the stored `/start-work` authorization, never from prompt text or the model a child runs on. A `subagent` follow-up by `sessionID` checks both the stored agent and any supplied agent. A refused `subagent` call fails with `[iolaus tier] Agent tier boundary: ...`; a refused DAG is not created. Host agents such as `build` outside any Iolaus session are not restricted by this rule, but an Atlas session they start without a `/start-work` ticket stays read-only.

## Durable DAG

Flow runs local multi-Agent DAGs through a clean Cut X surface: native `flow_inspect` and `flow_control` for runtime operations, and the Code Mode `flow` namespace for authoring. All seven tools retain the shared permission name `"iolaus_flow"`; there is no legacy `iolaus_flow` tool or alias. SQLite WAL state lives in
`IOLAUS_HOME/iolaus.db` (default `~/.iolaus/iolaus.db`). Runs are isolated by
project directory, while session roles and goals share the same database.
Project `.iolaus/plans/` is created only when a plan is written. Legacy
`<project>/.iolaus/dag/state.db`, role/goal JSON and `~/.iolaus/state.db` files
are ignored, not migrated or removed. The first runtime slice supports graph validation,
dependency-frontier scheduling, node-level retry, cancellation, restart-safe
completed state, and generation/provenance-aware result envelopes. DAG nodes use
the bare Iolaus agent IDs and native OpenCode sessions. The DAG sidebar
is available through the `opencode-iolaus/tui` entry. Every Iolaus Agent and
category lane (`quick`, `deep-low`, `deep-high`, ...) runs on a
pinned model taken from `IOLAUS_HOME/iolaus.json`; an unconfigured lane is not
registered. A DAG node may omit `model` to inherit the lane's model. Fan-in binds every
upstream result with provenance through `inputs: [{node: "*"}]`, `when`
predicates route conditionally by skipping branches, and `kind: "gate"` nodes
pause the run for a human approve/reject. A named input must be upstream of the
node that binds it. Rejecting a gate blocks everything downstream of it and ends
the run. Retrying a node reruns everything downstream of it, since those results
came from the old one.

### Authoring with Code Mode

The pinned authoring tools are `tools.flow.start(spec)`, `tools.flow.template(input)`, and `tools.flow.amend({run_id, ...spec})`. The non-pinned, read-only `tools.flow.snapshot({run_id, verbose?})` and `tools.flow.node({run_id, node_id})` support batch inspection. Runtime interaction stays native: `flow_control` accepts `reply`, `approve`, `reject`, `steer`, `retry`, `cancel`, and `resume`.

`src/dag/compile.ts` compiles the structured DSL into the existing DAG definition. `stages` run sequentially, arrays within a stage run in parallel, and implicit stage edges bind the previous stage's results (except on gates). `after` adds dependencies and result bindings; explicit `inputs` overrides automatic bindings and `inputs: false` suppresses them. Explicit `after` or `dependsOn` replaces implicit stage ordering; `dependsOn` alone does not bind results.

```javascript
await tools.flow.start({
  name: "update settings validation",
  stages: [
    [
      {id: "read", agent: "explore", prompt: "Map settings validation patterns."},
      {id: "tests", agent: "explore", prompt: "Map settings tests and fixtures."}
    ],
    {id: "implement", agent: "deep-low", prompt: "Implement the requested validation and run the relevant checks."}
  ]
})
```

This review-free fan-in lets the implementer verify its own work. Reviewers cost an extra agent run: earn them with a written plan, heavy/high-risk scope, or an explicit user request. For earned review, append `review: {mode: "agent", maxRounds: 3}`; `mode: "judge"` is text-only and `session: "fresh"` opts out of agent-session reuse. A parallel final stage needs an explicit `review.target` for multi-round fixes. Shorthand `gate: "Accept the result?"` adds human acceptance after a passing review (or the final stage when no review is requested). Raw `nodes` + `loop` is the escape hatch for custom `when` branches and review policy. Supply exactly one of `stages` or `nodes`, and do not combine shorthand `review` with `loop`.

### Nonblocking flows and notifications

Starting a flow with `tools.flow.start` or `tools.flow.template` is nonblocking: it initializes the run and returns immediately while the DAG frontier executes in the background. The caller remains responsive in the primary conversation instead of blocking the session or forcing manual navigation across child tabs. Native `flow_inspect({run_id})` returns a summary snapshot; add `verbose: true` for the full run, events, steering requests and notices, or `node_id` for one node's full record and result. Optional `flow_inspect({run_id, wait: true})` blocks until terminal (`completed`, `failed`, `cancelled`), including across gates and questions; it cannot be combined with `node_id`. Stay available instead when either needs your attention.

Completion, failure, pending approval and child questions queue a durable notice that wakes the owner session. Cancellation and owner-model rescue notices queue without waking it. Gates still require your explicit decision. Observed native subagent runs do not send Flow notices.

While a flow runs, its owner session stays in the working state, so the session list and tabs show that work is in progress. No model call is made while it waits. Anything you type is answered at once and the session returns to working afterwards; it goes idle when the flow finishes or pauses at a gate or a child question, which is when it needs you.

A scheduled child can call `iolaus_ask` instead of the native `question` tool. Its node pauses in `waiting_input` and dependent nodes stay pending. Reply directly from Flow details (`i`) or have the owner relay the answer via `flow_control` with `action: "reply"`, `run_id`, `node_id`, `question_id` and `answer`. The first answer wins and the same child session continues. Pending native permissions and forms appear in Flow details (`p`) without waking the owner. Leave optional numeric or free-text form fields blank to omit them from the reply.

Scheduled Flow children cannot call `session.move`: their working directory is pinned by the scheduler. Use absolute paths or shell `workdir`, or author the node with `directory`/`reference`. Directory drift removes tools and tells the child to stop, not that a question is pending.

Compaction preserves an active Flow turn only if Iolaus previously saw that exact prompt or reply delivered. A verified worktree child can record its question even if the owner location has not loaded yet; the durable notice wakes the owner without replaying the task.

### Live steering (`flow_control` with `action: "steer"`)

Native `subagent({sessionID})` followups require a direct child of the calling session. Iolaus checks actual host parentage before recording any observed call, including old Flow attempts whose authorization lineage is no longer retained. Unverified non-child targets receive a generic refusal; metadata alone never establishes Flow ownership. Verified current Flow targets retain specific guidance: the owner can steer an eligible active task, retry an eligible failed/interrupted task in a fresh session, or start a new Flow/subagent with complete context for additional work after completion.

An owner session can supplement an active child task without switching sessions or opening child dialogs by passing this input to native `flow_control`:

```json
{
  "action": "steer",
  "run_id": "run_01jf8x...",
  "node_id": "visual-engineering",
  "text": "Apply @fontsource/inter instead of linking to external fonts.",
  "request_id": "steer-fontsource-01"
}
```

- **Parameters**: `run_id`, `node_id`, `text`, and a required durable `request_id`. `text` supplements the child task; it never changes the child's agent or model.
- **Idempotency**: Reusing a `request_id` with identical `node_id` and `text` inspects durable delivery state without resending. Reusing the ID with differing node or text fails validation.
- **Node state limits**: Steering is accepted only on active, `running` session-backed agent nodes whose initial prompt has already been admitted. It refuses `pending`, `starting`, or settled nodes, gate nodes, judge nodes, observed subagent runs, and unpinned legacy executions.
- **Identity verification**: Checks verify the child's execution token, agent and directory; model identity is checked only for explicit-model nodes, not lane-inherited models. Initial drift is refused before request creation; during steering admission and settlement, unconfirmed delivery or identity drift marks the request `unresolved`, cancels the child session, interrupts the node, and prevents stale outputs from reaching downstream nodes.
- **Authorization limits**: Steering rechecks the owner's tier, role, and permissions (requiring explicit `allow` on `iolaus_flow` and `subagent` delegation for the child's lane). Planning sessions/children, Atlas sessions, and `/start-work` authorized plans cannot steer or be steered.
- **Lifecycle restrictions**: A model failure after every supplement was delivered falls back in the same child session, so the supplement is kept. Otherwise steered executions are not retried or escalated automatically, and an explicit retry of a steered node is refused; re-running it needs a new flow with the complete requirements. `tools.flow.amend` refuses flows with active executions or unresolved steering, and invalidates cached outputs of steered nodes and their descendants.
- **Owner interruption**: Once handed to the controller, steering admission, receipt finalization, and result tracking survive interruption of the owner's tool call. Interrupting the owner stops waiting; it does not cancel the supplement or child. Delivery ambiguity still fails closed.
- **Delivery guarantees**: Deliveries are tracked conservatively; unconfirmed receipts or delivery ambiguities fail closed as `unresolved` rather than claiming host-spanning exactly-once delivery or atomic identity pinning.

### Model fallback and owner-model rescue

If an explicit-model node fails identity verification on the model alone, it retries in a fresh session using its lane's configured model and fallback chain. Agent, token or directory drift still fails closed. This lane fallback never replays steered, answered, rescued or ambiguously admitted work. A pre-prompt verification rejection leaves admission pending because nothing was sent; explicit retry restores the planned override.

A model failure (failed child session or empty reply) continues the **same child session** on the next model: Iolaus switches the session's model (`session.switchModel`), re-stamps its execution token and tells it to continue. The task, delivered supplements and completed tool effects stay in the session's history, so nothing is repeated or lost. The configured `fallbackModels` chain runs first, then any remaining `maxAttempts` on the last model, all in that session. A judge node, a child whose session was never created, or a host without `switchModel` retries in a fresh session instead. An explicit `retry` always starts fresh from the planned chain.

Opt-in owner-model rescue (`"rescue": { "ownerModel": true }` in `IOLAUS_HOME/iolaus.json`, default off, strict schema) adds one last continuation of the same session on the **owner session's current model** once the chain and attempts are spent. The child keeps its agent and permissions. Each node gets one rescue for its lifetime, kept across retry, reload and amend. A rescue is skipped, with a `node.rescue-skipped` reason, when it is spent, when the owner model already failed on the node, or when a planning role owns the run. It never runs for judge, gate or observed nodes, Atlas or `/start-work` flows, Prometheus, or non-model failures. A rescued result records `provenance.rescue: { decisionID, model, from }`. This works on stock OpenCode 2.0.28 and needs no host patch. Verified with `node script/qa-owner-rescue.mjs <evidence-dir>`.

Native `subagent` calls stay native: follow-ups by `sessionID` and the host's idle reports work as before. Since OpenCode 2.3.0 every subagent runs in the background and its parent goes idle while it works, so Iolaus treats a session as finished only when it and the subagents below it are idle: a Flow node that delegated settles with the reply it gives after its subagents reported, cancelling a node stops its subagents too, a recorded call follows its child through later rounds of work, and the Hephaestus goal loop does not continue a session that is waiting on subagents. Iolaus records them in **Calls** batches with independent status, count and elapsed time, rather than one lifetime owner-session aggregate. Direct calls share the delivered user request ID, even across parallel calls and sequential assistant steps. Calls from scheduled nodes share their verified source flow ID. Native descendants inherit their parent's batch and local parent link; scheduled flow definitions are untouched. These are observation records, not schedules: they have no data-dependency edges and cannot be retried, resumed or amended. Use `subagent` for simple delegation and Flow for dependency scheduling, retry/resume, gates or conditional branches. The host allows one level of nesting unless `experimental.subagent_depth` says otherwise.

An explicit native `sessionID` follow-up, including from a later user request or after reload, reopens the original node and batch as another attempt. Its descendants stay there too; the clock therefore includes the gap for this deliberate continuation, not unrelated new work. Old unkeyed records remain labeled **Calls · historical aggregate**, without migration or guessed splits. Request identity comes from the last real user message before the tool's assistant message in delivered `session.context`, not the latest admitted/queued prompt or synthetic notices. If that identity is unavailable (for example, outside the active context after compaction), new root calls get isolated per-call batches instead of being mixed owner-wide. Nodes retain definition/insertion order, including 10 and beyond. Isolated OpenCode 2.3 validation: `node script/qa-subagent-batches.mjs <evidence-dir>`.

A scheduled run is labeled **Flow**, while observed batches are labeled **Calls** with their request, source flow or isolated call suffix. The sidebar shows active runs and recent history. Its single **All flows** shortcut line shows the session total and opens the list, also available as **Iolaus Flow: all flows** in the palette. `<leader>d` (normally `Ctrl+X`, then `D`) or **Iolaus Flow: show details** opens the actionable or active run first, otherwise the list. The list shows loaded out of total; press `m` or click **Load older runs** at the end to add the next page without losing your place. `f` filters by kind and `Enter` opens the selected run. You can also click a sidebar run or node for details. `Backspace`, `h`, or **‹ All flows** returns to the list with its filter, loaded pages and selection. `Esc` closes either dialog and restores the input draft and cursor. Updates never open a dialog automatically; a waiting gate raises a desktop notification.

The Flow dialog opens in a spacious graph-only view with adaptive card widths and top/bottom breathing room. Its header shows the run's status, progress, review state, current activity or outcome, and models. Node cards show their agent, model, and actionable shortcut badges (`a/r`, `i reply`, `p prompt`) and connect in dependency order; the selected card marks its inputs (`↑`) and dependents (`↓`). The sidebar, list and graph show when a review is pending, running, passed or failed, with the round when known. Press `Enter`, `Space`, or `d` — or click any card (or click a specific node directly in the sidebar) — to open node details in a side-by-side right drawer on wide screens or a full-width page on narrow screens. The detail panel renders task prompts, replies, agent questions, and approval requests as Markdown, with `t` (or clicking the tab bar) switching between **Result** and **Task** when both exist, alongside compact model chain, dependencies, attempts, and clickable actions. Press `j`/`k` or arrow keys to select nodes, `o` to open the selected child session, `a`/`r` to approve or reject a waiting gate, `i`/`p` to answer questions or host prompts, `c` to cancel after confirmation, and `PageUp`/`PageDown` to scroll details when open or the graph when closed. `Esc` closes details first back to the graph, and a second `Esc` closes the dialog and restores your draft and cursor.

Five templates come built in: `plan-review`, `goal-review`, `ultrawork`, `hyperplan`, and `team`. `await tools.flow.template({template: "plan-review", task: "..."})` has Prometheus plan, Momus review, a human approve, and the executor implement; `goal-review` reviews Hephaestus's work before acceptance. Reviews default to text-only judges except in `hyperplan`, whose reviewer is an agent. Use `review: "agent"` or `reviewKind: "agent"` for file/tool-based review. All templates accept `review: false`, `tier: "light" | "heavy"`, `fixSessionReuse` (default `true`), and `reviewSessionMode: "fresh" | "same-session"`. All template agent reviews default to `"same-session"`, including explicit `tier: "heavy"`, `hyperplan`, and `team`; `"fresh"` explicitly opts out. `tools.flow.template` starts the run unless `dryRun: true` requests only the expanded definition, which can be edited and passed to `tools.flow.start`. Unconfigured lanes fail closed with `model_unavailable`.

Reviewed `plan-review`, `goal-review`, and `ultrawork` start with one review and grow fixes dynamically, up to `iterations` rounds (`1–3`, default 3). Fixes reuse the prior work session by default (`loop.reuseSession`, optional `loop.fixModel`); later reviews inspect prior blockers and git deltas (`loop.deltaReview`). Identical blocker signatures stop early (`loop.stopOnRepeat`, `same_failure_signature`). Otherwise, after round 2 FAIL a continuation judge must end with `DECISION: CONTINUE` to allow round 3; STOP, missing or ambiguous decisions fail closed. Only the last nonempty verdict line counts. Exhaustion emits `loop.exhausted` then `run.failed` and wakes the owner to diagnose rather than start another fix loop. `iterations: 1` performs no auto-fix.

Custom definitions can also set `sessionFrom: "<upstream-agent-node>"` on an agent node (ordered via `dependsOn`) to reuse a settled upstream child session, switching agent/model in-session and re-stamping execution metadata. Safety valves (`context_budget_exceeded`, `different_directory`, `session_unavailable`, `host_unsupported`, `missing_source`) fall back to a fresh session automatically and record `provenance.sessionReusedFrom` or `provenance.sessionReuseFallback`.

Templates get no exemption from the delegation rule: the expanded definition, with its `executor`, `reviewer` and `members` overrides applied, is checked like any other. So `ultrawork` runs from Sisyphus, `goal-review` from Hephaestus and `hyperplan` from Prometheus, each with its own primary plus lower workers. `plan-review` puts Prometheus and Sisyphus in one graph, so every Iolaus primary is refused it; the Iolaus path from plan to implementation is `/hyperplan` followed by your `/start-work`.

`/ultrawork <task>` and `/hyperplan <request>` now run as DAGs. `ultrawork` defaults to `tier: "light"` (no review or loop, keeping the optional `accept` gate) for routine work; pass `tier: "heavy"`, `review: true | "judge" | "agent"`, or `reviewKind` to opt into review and the dynamic work → review → fix loop (up to `iterations`, default three). Reviews default to `judge` nodes (a single model call on Momus's lane, no child session). Hyperplan runs four category lanes through independent analysis, cross-attack and defence in parallel, has Metis distill the surviving positions, Prometheus write the plan and Momus review it. Both are also available as templates (`"template": "ultrawork"` with `tier`/`review`/`iterations`, `"template": "hyperplan"` with `members`).

`/team <task>` runs the `team` template. A lead (default `unspecified-high`, override with `lead`) splits the task into one assignment per member (`members`, two to eight lanes, repeats allowed, default two `deep-low`). The members build in parallel, each in its own git worktree on branch `iolaus/<run>-member<n>`. The lead then merges their branches in an integration worktree and runs the checks, Momus reviews the result, and a gate waits for you. Your working tree and branch are never touched: the integration branch is yours to merge.

For Home Repo orchestration, a Flow definition or individual agent node can set `reference: "repo-alias"` or an absolute `directory`. Targets must be in this project's repository or a registered local reference, including their Git worktrees. Git-source aliases and unrelated directories are refused. References resolve at create/amend/loop growth to canonical directories, stored alongside the alias; retries and recovery retain those paths. If both fields are present, the directory must match the reference or its worktree. Any agent node can set `worktree: true`: its branch is cut from `node.directory ?? definition.directory ?? project` at HEAD, in that target repository, not the Home Repo. Node cards show the reference label and details include its directory.

Built-in templates accept the same `reference` and `directory` defaults, for example `await tools.flow.template({template: "ultrawork", task: "Implement the change", reference: "repo-a"})`. A routed `team` cuts member and integration worktrees from the reference repository. Graph content remeasurement does not restart selected-card reveal, so live updates preserve manual scrolling.

A `deep-low` node that cannot settle its central decision from evidence ends its reply with the line `ESCALATE: deep-high`. Iolaus then reruns the node on `deep-high` with the findings so far appended to its prompt; the deep-low lane prompt states this contract.

Iolaus keeps each session's live state as a session context entry (`iolaus.state`): an active or paused goal, the session's role, and every unfinished DAG run it owns with its open nodes and waiting gates. The entry updates as that state changes; the model sees the change at its next step without an extra turn or a system-prompt change, and OpenCode keeps it across compaction and revert.

When the `ast-grep` CLI is installed, Iolaus adds an `ast_grep` namespace to OpenCode's Code Mode: `search` (structural search with metavariable captures), `rewrite` (codemods, dry-run unless `apply: true`) and `scan` (YAML rules). Results are structured JSON with match limits and truncation reported, so an agent can filter them inside one `execute` call. Writes follow the calling agent's `edit` permission file by file; read-only specialists see only `search` and `scan`. Set `IOLAUS_AST_GREP_BIN` to pick a binary, or set `{ "astGrep": false }` in the global `iolaus.json` to turn the tools off.

Iolaus also registers two remote MCP servers from upstream OMO: `context7` (official library documentation, `https://mcp.context7.com/mcp`; set `CONTEXT7_API_KEY` for higher rate limits) and `grep_app` (regex code search across public GitHub repositories, `https://mcp.grep.app`, no account). Queries sent to those tools leave your machine. Their tools appear in Code Mode as `tools.context7[...]` and `tools.grep_app.searchGitHub`, and read-only specialists such as the librarian may call them. A server you define yourself under the same name is left untouched. Set `{ "mcps": [] }` in the global `iolaus.json` to register neither, or `{ "mcps": ["context7"] }` to pick one.

All three `ast_grep` tools accept `reference: "repo-a"`; paths then resolve from its canonical root without a broad external-directory grant. Paths outside that root still require explicit external-directory permission. Git references allow searches and dry runs, not applied rewrites or fixes. Edit rules remain relative to the calling session (absolute for foreign files), so a reference cannot borrow the planner's local plan-write allowance.

Attaching a registered local reference directory (or a file within it) also loads that reference's `mcp.servers` from `opencode.json` and `opencode.jsonc`, with JSONC settings overriding matching JSON settings. The global `"referenceMcp"` option defaults to `"remote-only"`; `false` disables this behavior, and `"all"` also allows local MCP commands to execute. Only use `"all"` for trusted references. Omitted or relative local `cwd` values resolve against the reference directory. Explicitly disabled servers stay disabled, and existing host or built-in server names always win. Reattachment checks config mtime/size signatures and reconciles only that reference's servers; unchanged effective configs do not reload MCPs. Reference updates remove retired roots and invalidate signatures. Git-source references are not loaded by this feature.

After every `edit`, `write` or `patch`, Iolaus verifies the changed files and appends the findings to the tool result the agent sees: type or lint errors located in those files, and comments that narrate the request instead of the code ("as requested by the user"). Without configuration, checkers are detected from marker files: `tsc` for `tsconfig.json`, `biome lint` or `eslint` for their configs, `ruff check` for Python projects, `cargo check` for `Cargo.toml`, `go vet` for `go.mod`; every detected command is read-only. Checkers that print JSON can declare `"format": "json"`. Put a `"verify"` section in `IOLAUS_HOME/iolaus.json` to choose checkers, for example `{ "verify": { "checkers": [{ "name": "biome", "argv": ["bunx", "biome", "check", "."], "extensions": [".ts", ".tsx"] }], "timeoutMs": 60000 } }`. Commands run without a shell. Set global `"verify": false` to turn it off.

Auto-detected local checks use each file's nearest checker-marker directory within the session root. Nested packages find local or hoisted `node_modules/.bin` tools up to that root, and diagnostics show package context with repo-relative paths. Explicit global checker configuration keeps local checks at the session root. External edits are checked only within registered local reference directories or Git worktrees of those references. Each external file uses its nearest checker-marker directory, bounded by the reference or worktree root; files sharing that root are checked together. External diagnostics include the repository path. These checks are independent of `referenceMcp` and do not expand edit permissions.

If the GitHub CLI is installed and logged in, the librarian gets a read-only `gh` namespace in Code Mode: `tools.gh.searchCode`, `searchRepos`, `repo`, `issues`, `issue`, `prs`, `pr`, `prDiff`, and `clone` (shallow, into a temporary directory) followed by `log`, `blame` and `show` on the clone. Calls run the `gh` binary directly with fixed arguments; there is no shell and no `gh api`, so nothing can write to GitHub. Set `"gh": false` in the global `iolaus.json` to leave it out.

A DAG run starts at most `background_task.defaultConcurrency` nodes at once (default 5), for example `{ "background_task": { "defaultConcurrency": 7 } }` in the global `iolaus.json`. A run's own `maxParallel` can lower that limit but not raise it.

Iolaus records 0-token `mutation`, `verify`, and `command` (`test`, `typecheck`, `build`, `lint`) receipts in SQLite `session_receipts` (`iolaus.db`, 30-day retention) and checks reported verification claims at scheduled agent node settlement (`provenance.receipt`). Configure `"claimReceipt"` in `IOLAUS_HOME/iolaus.json`: default `{ "mode": "nudge", "maxNudges": 1 }` (nudges unverified claims at most once, configurable `maxNudges: 1 | 2`), `"shadow"` (records `unverified` without nudging), or `"off"` / `false` (disables hooks and checks).

Iolaus reads only `~/.iolaus/iolaus.json` (or `IOLAUS_HOME/iolaus.json`) for settings, models and verification. It provisions `{}` if missing and never overwrites an existing file; malformed or unknown settings reject plugin setup. `<project>/.iolaus` holds plans and QA evidence in `plans/` and `evidence/`, created only when written, not configuration overrides or runtime state. DAG and session state remain in `IOLAUS_HOME/iolaus.db` (default `~/.iolaus/iolaus.db`). User skill discovery stays with the host, and your memory plugin keeps cross-session memory; Iolaus owns no skills directory or memory store.

Iolaus ships opt-in manual built-in skills through the host registry. Explicitly attach `@homerepo` to bootstrap or audit a multi-repo Home Repo, with optional frontend/design and PostgreSQL/DBA setup. PostgreSQL skills default to Home-Repo-local installation, with a shared `DATABASE.md` baseline and read-only MCP guardrails. It inventories repositories and reusable guidance, proposes a complete plan, and waits for explicit approval before applying changes or installing skills. Built-ins never overwrite user-defined skill IDs. `homerepo` has `autoinvoke: false`, so its description and body add no ambient prompt load; the host delivers its body only when explicitly attached.

## Development

### Source layout

| Directory | Ownership |
| --- | --- |
| `src/config/` | Global config, model assignments, home/plan paths, plan format and checker configuration |
| `src/host/` | OpenCode registration, prompt context, MCP/reference adapters and the Promise-to-Effect bridge |
| `src/skills/` | Opt-in bundled skill bodies and host registration, preserving user-defined IDs |
| `src/state/` | Shared SQLite schema and session instruction synchronization |
| `src/shared/` | Path/record primitives, keyed locks and tracing |
| `src/prompts/` | Live `agents/` and `modes/`, shared `sections/`, model-family and variant `routing/` |
| `src/dag/` | Durable Flow scheduling, persistence, child execution, observation and RPC |
| `src/tui/` | Flow/Calls dialogs, actions, graph, details, layout, data and rendering helpers |
| `src/roles/` | Tier and write authorization, commands, goal loop and plan execution |
| `src/verify/`, `src/ast-grep/`, `src/gh/` | Verification hooks and structural/GitHub tool adapters |
| `packages/ast-grep-core/` | Locally owned structural search/rewrite/scan executors, bundled into the plugin |

`src/plugin.ts` is the composition root: event listeners are wired before tools are exposed, RPC readiness is explicit, and recovery starts after registration. Internal imports target implementations directly, without compatibility barrels. Configuration does not depend on host adapters or the DAG; the DAG receives role/verification capabilities rather than importing those domains.

Within `src/dag/`, `controller.ts` retains public commands, locks, scope, waiters and attempt I/O. `registry.ts` handles process sharing; `commit.ts` owns revision retries and post-commit publication; `frontier.ts` and `settlement.ts` make pure scheduling/outcome decisions; `observed.ts`, `steering-controller.ts` and `recovery.ts` own native batches, supplements and startup reattachment. Conflict retries recompute state without runner side effects; recovery never replays prompts.

Within `src/tui/`, `dialog.tsx` coordinates selection, focus, tabs and navigation; `dialog-actions.ts` captures RPC targets and restores nested dialogs; `flow-graph.tsx` measures and reveals the graph; `node-details.tsx` renders details and retires Markdown resources; `progress.tsx` is shared by the dialog and sidebar. Reactive accessors and intent callbacks preserve these boundaries.

### Verification

Run `bun install --frozen-lockfile`, `bun run typecheck`, `bun run check:package`, and `bun test`. The package check builds all three public entrypoints and verifies prompt exports, release boundaries and host-singleton externals. Inspect the seven-file release payload with `bun pm pack --dry-run`; for release sign-off, also run `bun pm pack`, unpack the tarball outside the repository, and import `dist/prompts.js` without workspace packages or `node_modules`. Remove the tarball and smoke-test directory afterwards.

Live QA uses isolated HOME/XDG sandboxes and local mock models against `dist/`. Run `node script/qa-flow-communication.mjs <evidence-dir>` for wake/reply checks, `qa-flow-steering.mjs` for admission races, and `qa-tui.mjs` / `qa-tui-responsive.mjs` for real terminal interaction. `qa-live.mjs` additionally probes remote MCP and read-only GitHub services. Final refactor commands, host version, verdicts, isolation and cleanup receipts are indexed in [`.iolaus/evidence/modular-refactor/README.md`](.iolaus/evidence/modular-refactor/README.md). Historical receipts retain their original host versions and limitations.

Run `node script/qa-start-work-home-repo.mjs` for cross-repo `/start-work` QA on a real sandboxed OpenCode host with a local mock model. Timestamped `*-start-work-home-repo/` receipts under `.iolaus/evidence/` cover concurrent ticket edits, same-repo serialization, external plan reads, acceptance and per-repo show-me PR tasks, rejection cases, host-state isolation and process cleanup. Remote PR delivery is mocked: the QA does not push or contact GitHub.

Run `node script/qa-flow-session-fixes.mjs <evidence-dir>` for selected settled/running child navigation with tabs on/off, unavailable-session explanations, refused scheduler continuation, native followup and cleanup. The refactor's OpenCode 2.4.6 receipt is in `.iolaus/evidence/modular-refactor/m5/session.json`; `.iolaus/evidence/flow-session-fixes/revision-running-stale/` records earlier OpenCode 2.2.0 behavior. `Enter`/`o` use direct session routing rather than tab focus; navigation errors are shown as toasts.

## Independence and licensing

This repository has its own Git history and releases. It does not synchronize with, depend on published packages from, or act as an official edition of oh-my-openagent. Source attribution and upstream-to-retained-module mappings are retained in `NOTICE.md`.

Derived OMO code remains subject to the Sustainable Use License in `LICENSE.md`. Bundled third-party license notices are preserved in `NOTICE.md`. This project is not affiliated with the OpenCode or oh-my-openagent maintainers.
