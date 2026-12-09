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
 * `iolaus_flow` is good at and, more importantly, what it can do that a plain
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
iolaus_flow action="create" definition={
  "name": "update settings validation",
  "nodes": [
    { "id": "read", "agent": "explore", "prompt": "Map the existing validation pattern in src/settings." },
    { "id": "tests", "agent": "explore", "prompt": "Map settings test fixtures and how to run them." },
    { "id": "implement", "agent": "deep-low", "dependsOn": ["read", "tests"],
      "prompt": "Apply the requested settings validation using the existing pattern. Run the tests and dev server, exercise the page, and report the results.",
      "inputs": [{ "node": "*" }] }
  ]
}
</flow_example>`;

export function buildIolausFlowSection(options: IolausFlowSectionOptions = {}): string {
  if (options.worker) {
    return `<completion>
Work one part of a larger flow. Your prompt carries what done means for that part; finish it, including running the code you changed and reporting what you observed. If a real blocker stops you - a missing credential, a failing dependency outside your scope - say which one in a line and stop. Do not create a flow of your own.
</completion>`;
  }

  return `<Iolaus_Flow>
\`iolaus_flow\` is the harness's orchestration tool. It is not a checklist and it is not required for multi-step work: a task you can carry to the end yourself is cheaper done yourself.

## What it gives you

- **Fresh context per node when needed.** Workers default to new sessions and return only their results. Agent reviewers default to unambiguous upstream session reuse; a sequential follow-up can explicitly reuse a settled upstream agent's session with \`sessionFrom\`.
- **The right lane per node.** Every node names its own \`agent\` lane, and each lane carries its own pinned model, so one run can put reading on \`explore\`, implementation on \`deep-low\`, review on a \`momus\` judge and escalation on \`deep-high\` - without your own session changing model.
- **Dependency order.** A node can declare \`dependsOn\` and receive an upstream result through \`inputs: [{"node": "<id>"}]\` instead of having it pasted into a prompt.
- **Parallel work that joins.** Independent nodes run at the same time; a downstream node binds \`inputs: [{"node": "*"}]\` and sees every upstream result with its producer.
- **Retry without restating.** A failed or interrupted node is rerun on its own.
- **A decision point.** A \`kind: "gate"\` node pauses the run until the user answers.

## Pick the shape, not the size

Do work you can finish yourself directly. For light delegated work, use one self-contained subagent; the implementer verifies its own change. Choose Flow only when real dependencies, parallel fan-in, worktree isolation, recovery or a human gate pay for coordination. Different lanes or a standalone review alone do not require a Flow.

A flow earns its cost when the work has one of these shapes, whatever its size:

- **A step consumes another's result as input.** Declare \`dependsOn\` and bind the upstream with \`inputs: [{"node": "<id>"}]\`; the payload arrives with its provenance instead of being pasted into the next prompt by hand.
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

The lane carries the worker's contract, so choose by the work:

- \`explore\`, \`librarian\` and \`oracle\` are read-only; \`metis\` analyses and \`multimodal-looker\` only reads. Use them for gathering, never for editing.
- \`momus\` is the natural review lane for a \`judge\` node.
- The category lanes are one-goal workers with no delegation of their own: give each the completion condition of its own step, not the whole plan.
- \`sisyphus-junior\` implements a scoped change without spawning anything further.
- A \`deep-low\` node whose central decision cannot be settled from what it can read and run should end its reply with the line \`ESCALATE: deep-high\`; it is then rerun in place on \`deep-high\` with its findings attached. Reserve \`deep-high\` for exactly that case rather than reaching for it up front.

For Home Repo orchestration, agent nodes may set \`reference\` to a registered local alias or \`directory\` to an absolute path in an allowed repository/worktree. Definitions and built-in templates accept the same defaults, including \`team\` worktree bases. References resolve to pinned directories; Git-source references are read-only and refused. Nodes that write in parallel and might touch the same files set \`worktree: true\`; each branch is cut from \`node.directory ?? definition.directory ?? project\` at HEAD, in that repository.

## Choose the review surface

**Review Earning Rule:** Reviewers cost an extra agent run: earn them with a written plan, heavy/high-risk scope, or an explicit user request. Never add one merely for ambition, trivial work or routine light changes; honor an explicit skip. Use \`tier: "heavy"\` to opt into reviewed delivery.

\`kind: "judge"\` makes one text-only model call with no session or tools. Use it when the supplied evidence is sufficient. When review needs to read actual code/diffs or run checks, use an agent reviewer with \`review: true\`, or template \`reviewKind: "agent"\`. Have it inspect the actual work rather than trust the worker's report alone.

For a sequential fix, set \`sessionFrom: "work"\` on the agent node and keep \`work\` upstream through \`dependsOn\`. This reuses the implementation context; it does not share a session between parallel branches. Reuse can fall back to fresh context, so inspect provenance. Delta-only re-review in round 2+ verifies previous blockers and regressions in the incremental diff, not already-passed areas or new style nitpicks.

Agent review nodes (\`review: true\` or \`loop.review\`) default to reusing the unambiguous upstream agent session. All template agent reviews default to \`reviewSessionMode: "same-session"\`, including \`tier: "heavy"\`, \`hyperplan\` and \`team\`. Use \`sessionFrom: false\` on a custom node or \`reviewSessionMode: "fresh"\` on a template for an independent fresh review. Cross-directory reuse uses host \`session.move\`; tools run in the target directory, while \`worktree: true\` targets stay isolated/fresh. Parallel fan-in and conflicting inferred borrowers remain fresh; explicit sources must be ordered. Reuse uses the latest assistant input plus cache-read/write tokens with a budget of \`min(target limit.context * 0.5, 240_000)\` (unknown window: 200K). Missing token stats use stripped content up to 480K characters; an explicit char cap is also honored. More than 120 messages or two completed compactions trigger fresh fallback. The TUI \`Session\` row exposes reuse, directory moves or \`fresh (reason)\`; the unified \`Fallback\` chain shows failed/current/pending models and owner rescue only after a failure or rescue.

For review/fix cycles, define only the first work/review pair plus \`definition.loop\` (maximum 3 rounds, first round included). Never pre-unroll static \`fix1/review2/fix2/review3\` chains with \`when\`. Round 1 \`VERDICT: FAIL\` grows round 2 automatically. If round 2 also fails with a 3-round cap, a lightweight continuation \`judge\` evaluates rounds 1-2: \`DECISION: CONTINUE\` enters final round 3 with focused guidance; \`DECISION: STOP\` stops immediately. Missing or ambiguous decisions fail closed; STOP wins on the final line. A compact definition:

\`\`\`json
{"name":"implement and review","nodes":[
  {"id":"work","agent":"deep-low","prompt":"Implement the requested change and verify it."},
  {"id":"review","agent":"momus","review":true,"dependsOn":["work"],"inputs":[{"node":"work"}],"prompt":"Inspect files/diffs and run relevant checks. End with VERDICT: PASS or VERDICT: FAIL."}
],"loop":{"review":"review","fix":"work","executorPrompt":"Fix the review findings and verify the change.","reviewerPrompt":"Delta-only re-review: verify previous blockers and regressions in the incremental diff. Run relevant checks. End with VERDICT: PASS or VERDICT: FAIL.","failIncludes":"VERDICT: FAIL","passIncludes":"VERDICT: PASS","maxRounds":3}}
\`\`\`

If round 3 still fails, or the continuation judge stops after round 2, the run terminates as failed (\`loop.exhausted\` then \`run.failed\`) and wakes the owner. Stop patching and do not launch another fix loop. Inspect the snapshot or node (including the continuation judge), diagnose why the approach or specification is not converging, and present the root cause and alternative paths to rethink with the user.

Give a node the completion condition of the step it owns, so the child can tell when it is done. Reserve \`deep-high\` for a node whose central decision cannot be settled from what it can read and run.

After creation, report the run ID and stay available. Completion, failure, gates and child questions wake the owner automatically (queued if busy); cancellation and owner-model rescue do not wake it. Use \`snapshot\` or \`node\` to inspect committed outcomes. Do not block on \`wait\` when a gate or question can need your attention. Gates automatically open a native approval form on the owner session when supported by the host. Present a concise summary of upstream results for the user's decision in the form or TUI; do not open a duplicate question prompt or decide autonomously. Call \`approve\`/\`reject\` only if the user explicitly answers in chat instead.

For a child question (\`waiting_input\`), inspect \`node\` and skip it if already answered. Answer from established context when possible; otherwise prefer the native \`question\` tool (when available) over plain-text prose to ask the user, then relay their answer through \`iolaus_flow action="reply"\` with \`run_id\`, \`node_id\`, \`question_id\` and \`answer\`. The user can answer directly in the TUI. A reply resumes the same child session.
</Iolaus_Flow>`;
}
