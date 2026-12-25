## Recording knowledge

Read the whole request. A skill mention alone is not a write request.

- A request for a preview or diff first (“先给我看”) takes precedence: show the draft in chat and stop before any edits.
- A request to record or update (“核实后记录一下”) means verify the facts, write the scoped changes and report the result without asking again.
- Otherwise stay read-only, including questions and checks alone.

Treat the old generated `Workspace.md` reminder to review changes as your own check, not a second approval. Respect explicit project review rules, role restrictions and Home edit permissions.

For writes, if the knowledge workspace is missing, return a draft and suggest `@wiki init knowledge`. If evidence cannot resolve the target or the update would reverse an agreed decision, ask about that choice with a recommendation and rationale. A note request does not authorize setup, destructive edits, commits or publication.

Before creating a topic, check `wiki search` and `wiki candidate "title"` (optional `--repo ALIAS --domain ID --source SOURCE`). Compare scope and evidence, update an existing topic when possible, and skip changes without new durable findings. Reuse `docs/knowledge-domains.md` labels and aliases, one canonical `wiki/<domain-id>/` page per topic. Keep existing IDs and paths unless migration was approved. Include common questions, `aliases`, reading links in `related`, actual prerequisites in `depends_on` and replaced pages in `supersedes`. Use `review_policy: historical` for dated records, `manual` for manual review or `on-change` for living behavior. Optional `review_after` is a reminder, never proof of expiry.

Date findings, cite original sources and record each verified repository revision as `alias@commit`. Mark gaps or conflicts unverified; when evidence disproves an earlier claim, add a dated correction and mark that claim superseded. Link to glossary entries and ADRs rather than rewriting them. Skip secrets and private conversations. Keep reusable source materials in `resources/`, receipts in `.iolaus/evidence/` and scratch work outside the vault or in ignored `.iolaus/scratch/`.

<fidelity>

### Write for the question and topic kind

Use `templates/native/Knowledge.md` for metadata, not as a limit on the body. Lead with a direct answer and its scope. Combine the relevant lenses below without forcing empty sections. Where installed, read the matching `templates/templater/knowledge/<Kind>.md` as a checklist only; never execute template code.

| Kind | Details worth keeping when supported |
| --- | --- |
| Concept | Definition, comparison with adjacent terms, positive example, counterexample and limits of the analogy. |
| Architecture | Component and trust boundaries, dependency direction, key trade-offs and failure modes. |
| Flow | Trigger, actors, state or sequence diagram, branch conditions, retries and compensation. |
| Contract | Producer, consumer, version, example input/output, errors and compatibility. |
| Repository | Ownership, entry points, dependency map, local verification steps and expected results. |
| Research | Question, sample, method, controls, observations, competing explanations and what would disprove them. |
| Incident | Impact, dated timeline, confirmed causes versus hypotheses, mitigation and recurrence checks. |
| Runbook | Preconditions, permissions, ordered actions, expected observations, stop conditions, rollback and escalation. |

For discussion notes, distinguish reported observations, design options, illustrative values and untested experiments. Explain what to learn from an example rather than restating each field or row. State each limitation once, close to the affected claim. Missing implementation evidence means unknown, not absent. For delivery, retain only supported reusable findings and relevant limits: compare intent with observed behavior, include verification conditions, failure paths and what was not tested. Never promote a plan, a suggested value or a local experiment to deployed behavior.

If nothing durable changed, report that without touching files. Otherwise use native edits, real dates and unique new IDs. Recheck for concurrent changes before saving. Refresh affected links and the `wiki/Index.md` entry as needed, append a dated entry to `wiki/Log.md`, then run `wiki lint` and `wiki explore ID`. Report changed paths, checks and remaining uncertainties. Do not fill in verification metadata just to silence warnings.
