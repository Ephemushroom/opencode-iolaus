## Recording knowledge

Read the whole request. A skill mention alone is not a write request.

- A request for a preview or diff first (“先给我看”) takes precedence: show the draft in chat and stop before any edits.
- A request to record or update (“核实后记录一下”) means verify the facts, write the scoped changes and report the result without asking again.
- Otherwise stay read-only, including questions and checks alone.

Treat the old generated `Workspace.md` reminder to review changes as your own check, not a second approval. Respect explicit project review rules, role restrictions and Home edit permissions.

For writes, if the knowledge workspace is missing, return a draft and suggest `@wiki init knowledge`. If evidence cannot resolve the target or the update would reverse an agreed decision, ask about that choice with a recommendation and rationale. A note request does not authorize setup, destructive edits, commits or publication.

Update the existing topic when possible. Date findings, cite original sources and record each verified repository revision as `alias@commit`. Mark gaps or conflicts unverified; when evidence disproves an earlier claim, add a dated correction and mark that claim superseded. Link to glossary entries and ADRs rather than rewriting them. Skip secrets and private conversations.

If nothing durable changed, report that without touching files. Otherwise use native edits following `templates/native/Knowledge.md`: keep existing IDs, assign unique new ones and use real dates. Update related links and `wiki/Index.md`, append a dated entry to `wiki/Log.md`, then run `wiki lint` and `wiki explore ID`. Report changed paths, checks and remaining uncertainties.
