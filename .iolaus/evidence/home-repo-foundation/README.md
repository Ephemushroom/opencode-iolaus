# Home Repo Foundation: Wave 1

## Verification

- `bun run typecheck`: passed.
- `bun test`: 1,119 passed, zero failed across 55 files.
- `bun run check:package`: build and package contract passed.
- `bun pm pack --dry-run`: passed.
- `git diff --check`: passed.
- `bun .iolaus/evidence/home-repo-foundation/driver.ts`: passed. The retained
  `receipt.json` records source/build hashes, runtime versions, positive and
  negative checks, isolation, and cleanup.

The driver imports the actual modules and runs production-base resolution,
creation reservation, real Git worktree creation and verification, binding,
enumeration, conflict refusal, and empty-reference reconciliation end to end.
It uses a temporary HOME/XDG/IOLAUS_HOME and SQLite database, removes its fixtures,
and starts no persistent processes. No user session database is touched.

The sync helper is covered by scoped Effect tests for initial refresh, event
refresh, serialized explicit refreshes, list failure, recovery, disablement, and
subscription cleanup. No live OpenCode registration is claimed: Wave 1
deliberately leaves the helper unwired.

## Foundation Contracts

- `homeRepo` defaults to enabled with no configured repositories. Observation
  remains lazy: an unregistered home with no local references gets no row.
- `integrationAncestor` reports whether the configured integration tip is an
  ancestor of the selected base. The optional guard independently requires the
  selected base to be an ancestor of the production tip.
- Creation lookup methods return only non-retired reservations. Retired records
  remain stored for history but no longer hold the path or branch uniqueness lock.
- Claim reconciliation releases attached claims only when their run is terminal.
  Preparing claims without a run remain reserved until explicitly released; no
  age-based release guesses whether another process is still preparing.
- Git inspection completes before reference synchronization opens its SQLite
  write transaction. Repository rows and bindings survive alias removal or reuse.
- Global configuration already calls `parseOptions`; no change to its loader was
  necessary. Its existing validation path now validates `homeRepo` as well.

## Schema Observation

The requested composite foreign key on `home_references` uses `ON DELETE SET NULL`
for `(home_root, common_dir)`, while `home_root` is NOT NULL. An isolated in-memory
probe confirms that deleting a referenced repository directly fails with
`NOT NULL constraint failed: home_references.home_root`. The supplied DDL is
preserved exactly. Wave 1 never deletes repository rows; future repository deletion
must first detach its aliases or explicitly revise this foreign-key contract.
