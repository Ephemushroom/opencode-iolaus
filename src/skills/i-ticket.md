# Slice a local spec

<plan-location>

Read the requested `<plans>/<slug>/spec.md` and the current code. If the spec is missing, suggest `@i-spec` and stop. For questions, review or a preview first, respond in chat and stop without changing tickets or spec metadata.

When asked to split a spec with clear outcomes, write local tickets directly without a second approval of the spec or breakdown. Stay within role and file permissions; get explicit approval before discarding existing work. Resolve facts from the spec, conversation and code. Ask only about consequential choices they leave open, such as conflicting scope, repository ownership or dependencies. Recommend a choice and explain its impact.

Map every requested outcome to an observable acceptance check. Keep each ticket small enough for one fresh context and independently demonstrable. Prefer a vertical slice; split at repository boundaries and make dependencies explicit.

Write `tickets/NN-<name>.md` beside the spec, preserving existing work. Only for visible plans, prepend YAML between `---` lines, one field per line. <ticket-fields>

Start the body with `# NN: <title>`, then `**Blocked by:** None` or `**Blocked by:** 01, 02` using earlier ticket IDs. Name one registered local `**Repo:** alias` per external ticket; omission targets Home. Include modules/paths, relevant patterns, task/topic IDs, what to build, and `- [ ]` acceptance checks including verification. Do not invent branch or worktree selectors.

Check unique numbers, targets, acyclic dependencies and coverage. For visible plans check that metadata reflects the body; once the agreed spec has been fully sliced, record `planned` and the revision date unless this would regress a later status. Report the full paths, Home → All tickets when visible, and suggest `/start-work <slug>` to the user. Never invoke it or create tracker issues here.
