# Wave 3: Flow worktree bases

[Final live receipt](final/receipt.json): OpenCode v2.5.1 loaded the built plugin in an isolated HOME/XDG sandbox. A local mock provider drove the real Flow tools, child sessions, Git and SQLite.

- A template with `baseRef` but no worktree nodes was refused. A Flow targeting the local `repo` reference created `work` from `origin/main`, although the source checkout was on a different commit with an uncommitted edit.
- The new checkout's HEAD, the RPC `createdFromOid` and the `created` SQLite receipt all matched `46bb0cd9c77bc94431a3872e7b9321f8af6b1fa5`. The source stayed on `feature/current` and its file retained the unfinished edit.
- The host and mock server stopped, the sandbox was removed, and the user's host configuration was unchanged. The plugin hash in the receipt matches the final `dist/index.js`.

`bun run typecheck`, `bun run check:package`, `bun pm pack --dry-run` and `git diff --check` passed. The six targeted suites passed all 137 tests, including the unchanged legacy digest in `refactor-baseline.test.ts`. The final full `bun test` ran 1,152 tests: 1,150 passed, two optional tests skipped, none failed. Rerunning the conditional GitHub CLI, ast-grep and receipts suites passed all 85 with no skips.
