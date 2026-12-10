/**
 * Orchestration capability, not a progress ledger.
 *
 * OpenCode 2 has no todo tool. The retained OMO guidance pointed at
 * `todowrite` / `TaskCreate` and at a `[SYSTEM REMINDER - TODO CONTINUATION]`
 * hook this harness never registers; that guidance was removed because a
 * bookkeeping list does not add capability and costs context on every turn.
 *
 * Replacing it with an equivalent "the flow is your checklist" rule would be the
 * same mistake under a new name. This section therefore describes what
 * Flow is good at and, more importantly, what it can do that a plain
 * `subagent` call cannot. Size alone is not the discriminator: several
 * independent children that the orchestrator merges itself are cheaper as
 * subagents, because a flow would only add a join node that does the
 * orchestrator's own job. The discriminator is shape - work that is ordered by
 * quality rather than by time: a verdict that sends work back, a step that
 * consumes another's result as input, a human gate, or a step that may need
 * re-running on its own.
 */

export interface IolausFlowSectionOptions {
  /**
   * A long-running worker (Hephaestus, a category lane) owns one part of the
   * work; it gets the completion contract and does not orchestrate.
   */
  readonly worker?: boolean;
}

const FLOW_EXAMPLE = `<flow_example>
await tools.flow.start({
  "name": "update settings validation",
  "stages": [
    [
    { "id": "read", "title": "Map settings validation", "agent": "explore", "prompt": "Map the existing validation pattern in src/settings." },
    { "id": "tests", "title": "Find settings test fixtures", "agent": "explore", "prompt": "Map settings test fixtures and how to run them." }
    ],
    { "id": "implement", "title": "Update settings validation", "agent": "deep-low",
      "prompt": "Apply the requested settings validation using the existing pattern. Run the tests and dev server, exercise the page, and report the results." }
  ]
})
</flow_example>`;

export function buildIolausFlowSection(options: IolausFlowSectionOptions = {}): string {
  if (options.worker) {
    return `<completion>
Work one part of a larger flow. Your prompt carries what done means for that part; finish it, including running the code you changed and reporting what you observed. If a real blocker stops you - a missing credential, a failing dependency outside your scope - say which one in a line and stop. Do not create a flow of your own.
</completion>`;
  }

  return `<Iolaus_Flow>
Flow is the harness's orchestration capability. Author graphs in Code Mode with \`tools.flow.start(spec)\`, \`tools.flow.template(input)\`, or \`tools.flow.amend({run_id, ...spec})\`. Inspect and operate existing runs with native \`flow_inspect\` and \`flow_control\`. It is not a checklist and it is not required for multi-step work: a task you can carry to the end yourself is cheaper done yourself.

## What it gives you

- **Fresh context per node when needed.** Workers default to new sessions and return only their results. Agent reviewers default to unambiguous upstream session reuse; a sequential follow-up can explicitly reuse a settled upstream agent's session with \`sessionFrom\`.
- **The right lane per node.** Every node names its own \`agent\` lane, and each lane carries its own pinned model, so one run can put reading on \`explore\`, implementation on \`deep-low\`, review on a \`momus\` judge and escalation on \`deep-high\` - without your own session changing model.
- **Dependency order.** \`stages\` run in order; an array within a stage runs in parallel. Unless a node sets \`after\` or \`dependsOn\`, it depends on the preceding stage and binds its results (except gates). \`after: "<id>"\` or an ID array adds dependencies and binds those results. Explicit \`inputs\` overrides auto-binding; \`inputs: false\` suppresses it. Raw \`dependsOn\` sets order only; bind results with \`inputs: [{"node": "<id>"}]\`.
- **Parallel work that joins.** Independent nodes run at the same time; a downstream node binds \`inputs: [{"node": "*"}]\` and sees every upstream result with its producer.
- **Retry without restating.** A failed or interrupted node is rerun on its own.
- **A decision point.** Shorthand \`gate: "Approve this result?"\` appends a human checkpoint; a raw \`kind: "gate"\` node can place it within the graph. The run pauses until the user answers.

## Pick the shape, not the size

Do work you can finish yourself directly. For light delegated work, use one self-contained subagent; the implementer verifies its own change. Choose Flow only when real dependencies, parallel fan-in, worktree isolation, recovery or a human gate pay for coordination. Different lanes or a standalone review alone do not require a Flow.

A flow earns its cost when the work has one of these shapes, whatever its size:

- **A step consumes another's result as input.** Use \`stages\` or \`after\` for order and result binding, or declare \`dependsOn\` with explicit \`inputs\`; the payload arrives with its provenance instead of being pasted into the next prompt by hand.
- **Parallel branches need integration or isolation.** Use a fan-in node for a shared result and worktrees for overlapping writes.
- **A human decides mid-way.** A \`kind: "gate"\` node enters \`waiting_approval\` until the user decides.
- **A step needs recovery.** Retry resets the node and its dependents, preserving unaffected branches. Native calls are observed, not scheduled: their records cannot be retried, resumed, amended or rescued by Flow.
- **An earned review needs a fix loop.** A \`loop\` grows a fix/review round when review settles FAIL; include it only when review is warranted.

For an isolated change or independent lookups in the same repository whose answers go straight to you, use \`subagent\`. Sharing a checkout alone does not make read-only lookups dependent.

## Review-free dependency and parallel example

The two lookups run in parallel and feed one implementation node, which verifies its own work. No reviewer or loop is needed. For built-in templates, use \`review: false\` or \`tier: "light"\` for review-free work.

${FLOW_EXAMPLE}

## Each node runs on the lane you choose

A node's \`agent\` is a lane: a category lane (\`deep-low\`, \`deep-high\`, \`ultrabrain\`, \`quick\`, \`visual-engineering\`, \`writing\`, \`artistry\`, \`unspecified-low\`, \`unspecified-high\`) or a specialist (\`explore\`, \`librarian\`, \`oracle\`, \`metis\`, \`momus\`, \`sisyphus-junior\`, \`multimodal-looker\`). Each lane is pinned to its own model in \`IOLAUS_HOME/iolaus.json\`; omit \`model\` on the node and it runs on that lane's configured model. A lane with no configured model is refused at create time rather than discovered when the child fails to start.

\`model\` is an optional \`provider/model[#variant]\` override. Omit it to inherit the lane's configured model and fallback chain; configure fallbacks in \`iolaus.json\`, not an authored \`fallbackModels\` field. Identity verification always checks agent, execution token and directory, and checks model only for explicit overrides. Model-only drift may retry fresh in lane-only mode; steered, answered, rescued or ambiguously admitted work is never replayed this way.

The lane carries the worker's contract, so choose by the work:

- \`explore\`, \`librarian\` and \`oracle\` are read-only; \`metis\` analyses and \`multimodal-looker\` only reads. Use them for gathering, never for editing.
- \`momus\` is the natural review lane for a \`judge\` node.
- The category lanes are one-goal workers with no delegation of their own: give each the completion condition of its own step, not the whole plan.
- \`sisyphus-junior\` implements a scoped change without spawning anything further.
- A \`deep-low\` node whose central decision cannot be settled from what it can read and run should end its reply with the line \`ESCALATE: deep-high\`; it is then rerun in place on \`deep-high\` with its findings attached. Reserve \`deep-high\` for exactly that case rather than reaching for it up front.

For Home Repo orchestration, agent nodes may set \`reference\` to a registered local alias or \`directory\` to an absolute path in an allowed repository/worktree. Definitions and built-in templates accept the same defaults, including \`team\` worktree bases. References resolve to pinned directories; Git-source references are read-only and refused. Before writing to a referenced repository, prefer \`tools.homerepo.resolve\` / \`tools.homerepo.status\` when \`tools.homerepo\` is available in Code Mode; otherwise check \`git -C <ref> worktree list\` or task/plan context rather than assuming its main checkout is the active task branch. Use \`tools.homerepo.create\` / \`tools.homerepo.bind\` to isolate or bind task worktrees in \`iolaus.db\` from a permitted non-Flow implementation session; bindings do not override Flow targets. To target an existing task worktree, pass \`directory: "<abs-worktree-path>"\` (optionally paired with \`reference: "<alias>"\`) and omit \`worktree: true\`. Nodes that write in parallel and might touch the same files set \`worktree: true\`. Set \`baseRef\` on the node or Flow (including a team template) to pin a commit from \`node.directory ?? definition.directory ?? project\`. Before setting \`worktree: true\` or using \`team\`, verify the effective directory's \`HEAD\` matches the intended base branch if omitting \`baseRef\`: by default \`worktree: true\` cuts from \`HEAD\`, not automatically from the default release branch.

Scheduled Flow children cannot call \`session.move\`: the scheduler pins their working directory. Use absolute paths or shell \`workdir\`, or set \`directory\`/\`reference\` on the node before launch.

## Choose the review surface

**Review Earning Rule:** Reviewers cost an extra agent run: earn them with a written plan, heavy/high-risk scope, or an explicit user request. Never add one merely for ambition, trivial work or routine light changes; honor an explicit skip. Use \`tier: "heavy"\` to opt into reviewed delivery.

\`kind: "judge"\` makes one text-only model call with no session or tools. Use it when the supplied evidence is sufficient. When review needs to read actual code/diffs or run checks, use an agent reviewer with \`review: true\`, or template \`reviewKind: "agent"\`. Have it inspect the actual work rather than trust the worker's report alone.

For a sequential fix, set \`sessionFrom: "work"\` on the agent node and keep \`work\` upstream through \`dependsOn\`. This reuses the implementation context; it does not share a session between parallel branches. Reuse can fall back to fresh context, so inspect provenance. Delta-only re-review in round 2+ verifies previous blockers and regressions in the incremental diff, not already-passed areas or new style nitpicks.

Agent review nodes (\`review: true\` or \`loop.review\`) default to reusing the unambiguous upstream agent session. All template agent reviews default to \`reviewSessionMode: "same-session"\`, including \`tier: "heavy"\`, \`hyperplan\` and \`team\`. Use \`sessionFrom: false\` on a custom node or \`reviewSessionMode: "fresh"\` on a template for an independent fresh review. Cross-directory reuse uses host \`session.move\`; tools run in the target directory, while \`worktree: true\` targets stay isolated/fresh. Parallel fan-in and conflicting inferred borrowers remain fresh; explicit sources must be ordered. Reuse uses the latest assistant input plus cache-read/write tokens with a budget of \`min(target limit.context * 0.5, 240_000)\` (unknown window: 200K). Missing token stats use stripped content up to 480K characters; an explicit char cap is also honored. More than 120 messages or two completed compactions trigger fresh fallback. The TUI \`Session\` row exposes reuse, directory moves or \`fresh (reason)\`; the unified \`Fallback\` chain shows failed/current/pending models and owner rescue only after a failure or rescue.

For review/fix cycles, prefer shorthand \`review\`: it appends an agent review and dynamic loop, with at most 3 rounds including the first. Use \`mode: "judge"\` for text-only evidence, \`session: "fresh"\` for an independent agent review, or \`maxRounds: 1\` for no fixes. If the final stage has multiple nodes, name \`target\` for multi-round fixes. \`review\` and a custom \`loop\` cannot be combined. Never pre-unroll static \`fix1/review2/fix2/review3\` chains with \`when\`. Round 1 \`VERDICT: FAIL\` grows round 2 automatically. If round 2 also fails with a 3-round cap, a lightweight continuation \`judge\` evaluates rounds 1-2: \`DECISION: CONTINUE\` enters final round 3 with focused guidance; \`DECISION: STOP\` stops immediately. Missing or ambiguous decisions fail closed; STOP wins on the final line. An earned review with human acceptance:

\`\`\`javascript
await tools.flow.start({
  name: "implement and review",
  stages: [{id: "work", title: "Implement and verify the change", agent: "deep-low", prompt: "Implement the requested change and verify it."}],
  review: {title: "Check the change and test evidence", mode: "agent", maxRounds: 3},
  gate: "Accept the verified change?"
})
\`\`\`

For custom conditional branches, use the raw \`nodes\` + \`loop\` escape hatch in \`tools.flow.start\`: \`when\` tests settled upstream payloads; a false condition skips the node without blocking its dependents. Define only round 1 plus \`loop\` (the compiled \`definition.loop\`), naming its \`review\`, \`fix\`, prompts, verdict tokens and \`maxRounds\`. Supply exactly one of \`stages\` or \`nodes\`. Built-in \`tools.flow.template\` starts a run by default; \`dryRun: true\` returns its expanded definition for editing and passing to \`tools.flow.start\` instead.

If round 3 still fails, the continuation judge stops after round 2, or consecutive blocker signatures repeat, the run terminates as failed (\`loop.exhausted\` then \`run.failed\`) and wakes the owner. Stop patching and do not launch another fix loop. Inspect with \`flow_inspect\` (including the continuation judge's \`node_id\`), diagnose why the approach or specification is not converging, and present the root cause and alternative paths to rethink with the user.

Give a node the completion condition of the step it owns, so the child can tell when it is done. Reserve \`deep-high\` for a node whose central decision cannot be settled from what it can read and run.

After creation, report the run ID and stay available. Completion, failure, gates and child questions wake the owner automatically (queued if busy); cancellation and owner-model rescue are quiet notices and do not wake it. Native \`flow_inspect({run_id})\` returns a summary; add \`node_id\` for one node's full result/provenance, or \`verbose: true\` for the full snapshot. Optional \`wait: true\` blocks until terminal, including across gates and questions, and cannot be combined with \`node_id\`. Do not block when either can need your attention. Code Mode \`tools.flow.snapshot\` and \`tools.flow.node\` are non-pinned read-only batch helpers; \`start\`, \`template\` and \`amend\` are pinned authoring tools.

Native \`flow_control\` operates an existing \`run_id\` with \`action: "reply" | "approve" | "reject" | "steer" | "retry" | "cancel" | "resume"\`. Gates automatically open a native approval form on the owner session when supported by the host. Present a concise summary of upstream results for the user's decision in the form or TUI; do not open a duplicate question prompt or decide autonomously. Use \`flow_control\` with \`approve\`/\`reject\` only if the user explicitly answers in chat instead.

For a child question (\`waiting_input\`), inspect it with \`flow_inspect({run_id, node_id})\` and skip it if already answered. Answer from established context when possible; otherwise prefer the native \`question\` tool (when available) over plain-text prose to ask the user, then relay their answer through \`flow_control\` with \`action: "reply"\`, \`run_id\`, \`node_id\`, \`question_id\` and \`answer\`. The user can answer directly in the TUI. A reply resumes the same child session.
</Iolaus_Flow>`;
}
