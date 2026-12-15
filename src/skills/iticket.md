# Slice a local spec

Read the single agreed `.iolaus/plans/<slug>/spec.md` and the current code. If the spec is missing, suggest `@ispec` first. Resolve ambiguity before writing. Map every requested outcome to an observable acceptance check. Keep each ticket small enough for one fresh context and independently demonstrable. Prefer a vertical slice; split at repository boundaries and make dependencies explicit.

Write `tickets/NN-<name>.md` beside the spec, preserving existing work. Start with `# NN: <title>`, then `**Blocked by:** None` or `**Blocked by:** 01, 02` using earlier ticket IDs. Name one registered local `**Repo:** alias` per external ticket; omission targets Home. Include modules/paths, relevant patterns, task/topic IDs, what to build, and `- [ ]` acceptance checks including verification. Do not invent branch or worktree selectors.

Check unique numbers, targets, acyclic dependencies and coverage. Report paths and suggest `/start-work <slug>` to the user. Never invoke it or create tracker issues here.
