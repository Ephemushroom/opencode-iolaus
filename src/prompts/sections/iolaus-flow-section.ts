export interface IolausFlowSectionOptions {
  readonly worker?: boolean
  readonly example?: boolean
}

export function buildIolausFlowSection({ worker, example = true }: IolausFlowSectionOptions = {}): string {
  if (worker) return `<completion>
Do not create a flow of your own. Finish the assignment within scope. For changes, exercise the real surface and report results for each applicable criterion; identify unverified work and concrete blockers.
</completion>`

  return `<Iolaus_Flow>
Use Code Mode tools.flow.start for dependencies, parallel integration, isolation, recovery or human gates. Fresh context per node is available; use sessionFrom only for ordered follow-ups. Prefer a single direct action for trivial tasks.
${example ? `<flow_example>
await tools.flow.start({
  "name": "check settings validation",
  "stages": [
    [
      {"id":"read","title":"Map settings","agent":"explore","prompt":"Identify the settings validation contract and callers."},
      {"id":"tests","title":"Locate tests","agent":"explore","prompt":"Find the settings fixtures and test commands."}
    ],
    {"id":"implement","title":"Fix settings","agent":"deep-low","prompt":"Reject empty settings keys without changing valid inputs. Run the affected tests and exercise both cases."}
  ]
})
</flow_example>\n` : ""}Stages run sequentially; arrays run in parallel. Use after for order and results, dependsOn for order alone, inputs for explicit upstream bindings (* means direct dependencies). Use stages or nodes, not both.
Review only when earned by a written plan, high risk or an explicit request. Prefer an agent for file inspection; a judge sees supplied evidence only. Review the integrated result, not every branch. For a fix loop, author one round plus review or a custom loop, not both; Delta-only re-review checks prior blockers and new regressions.
</Iolaus_Flow>`
}
