export interface IolausFlowSectionOptions {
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
Flow is orchestration, not a checklist. Author through Code Mode \`tools.flow.start\`, \`tools.flow.template\`, or \`tools.flow.amend\`; use native \`flow_inspect\` and \`flow_control\` for existing runs.

## What it gives you

- **Fresh context per node when needed**, or sequential session reuse for follow-up work.
- **A lane per step**, keeping research, implementation and earned review on appropriate models without changing your own session.
- **Dependencies and result bindings**, so each consumer receives its producers' results with provenance.
- **Parallel branches and integration**, with isolated worktrees when writes overlap.
- **Recovery and human gates**, without restating unaffected work.

## Pick the shape, not the size

Finish work directly when you can carry it to completion. Use native \`subagent\` for a self-contained task or independent lookups whose results return to you. Different lanes, multiple files or a standalone review alone do not require Flow.

Choose Flow when one step consumes another's result, parallel branches need integration or isolation, a failed step needs recovery, a human decides mid-way, or an earned review needs a fix loop. Give each node its own scope, constraints, completion condition and evidence to return, not the whole plan.

## Review-free dependency and parallel example

These lookups run in parallel and feed one implementation node, which verifies its own work. No reviewer is needed. Templates accept \`review: false\`; ultrawork defaults to \`tier: "light"\`.

${FLOW_EXAMPLE}

Use \`stages\` for sequential work and nested arrays for parallel work. Use \`after\` for explicit order plus result binding, or \`dependsOn\` with \`inputs\` for separate control of order and data. Supply either \`stages\` or raw \`nodes\`, not both. See the native contract for conditional branches and custom loops.

## Choose the lane

Use an advertised category lane such as \`quick\`, \`deep-low\`, \`deep-high\`, \`ultrabrain\`, \`visual-engineering\`, \`writing\` or \`artistry\`, or a specialist appropriate to the step. Omit \`model\` to inherit the lane's configured model and fallback chain from \`IOLAUS_HOME/iolaus.json\`; an unconfigured lane is refused. An explicit \`provider/model[#variant]\` is an override, not a way to author fallback chains.

- \`explore\` gathers repository facts; \`librarian\` gathers external references; \`oracle\` advises. These are read-only, not implementers.
- \`metis\` analyses planning risks; \`momus\` reviews; \`multimodal-looker\` only reads.
- Category lanes and \`sisyphus-junior\` own scoped deliverables. Their prompts should specify what done means for that step.
- Start with \`deep-low\` when the decision can be settled from files and execution. If its central decision cannot be settled from what it can read and run, it ends with \`ESCALATE: deep-high\`; the runtime reruns that node on \`deep-high\` with the findings attached. Reserve \`deep-high\` for that case.

## Choose the review surface

**Review Earning Rule:** Reviewers cost an extra agent run: earn them with a written plan, heavy/high-risk scope, or an explicit user request. Routine light changes need implementation evidence, not an extra reviewer. Honor an explicit skip; \`tier: "heavy"\` opts ultrawork into reviewed delivery.

A \`kind: "judge"\` node makes one text-only call without tools. Use an agent reviewer when it must inspect files, diffs or running behavior rather than rely on supplied evidence. Shorthand \`review\` appends an agent review and dynamic fix loop; \`gate\` appends human acceptance:

\`\`\`javascript
await tools.flow.start({
  name: "implement and review",
  stages: [{id: "work", title: "Implement and verify the change", agent: "deep-low", prompt: "Implement the requested change and verify it."}],
  review: {title: "Check the change and test evidence", mode: "agent", maxRounds: 3},
  gate: "Accept the verified change?"
})
\`\`\`

Use \`mode: "judge"\` for text-only evidence, \`session: "fresh"\` for independent review, or \`maxRounds: 1\` for no fixes. A parallel final stage needs an explicit \`target\` for multi-round fixes. Shorthand \`review\` cannot accompany a custom \`loop\`; author only the first round, not a static chain of fixes.

Sequential follow-ups can set \`sessionFrom: "work"\` with the source upstream. Agent reviews default to unambiguous upstream reuse; opt out when independence matters. Delta-only re-review in round 2+ checks prior blockers and regressions in the incremental diff, not already-passed areas or new style preferences.

## Operate the run

Follow the \`iolaus-native-contract\` section for the complete runtime contract: Home Repo targets and worktrees, session reuse and fallbacks, nonblocking starts, waking and quiet notices, approval forms, child questions, steering, retries, cancellation, amendments and owner-model rescue. Those rules apply equally to this cookbook and to agents that receive no cookbook.
</Iolaus_Flow>`;
}
