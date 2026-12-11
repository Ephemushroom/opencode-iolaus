# Home Repo cleanup — M2

`receipt.json` records the isolated OpenCode run, plugin build hashes, session IDs,
RPC result and sandbox cleanup. `node script/qa-homerepo-cleanup.mjs` reproduces it
with real Git, SQLite and OpenCode; only the model provider is simulated. All pushes
in this driver target a disposable local bare repository.

| Check | Observed outcome |
| --- | --- |
| Unpushed work | Preview left the checkout intact; removal kept the branch. |
| Pushed work | Origin advertised the commit on a differently named branch. Removal deleted the local topic branch, retired its receipt and cleared its binding. |
| Prune | The 24-hour floor protected a fresh merged checkout. At zero hours the preview made no changes; apply removed the checkout, retired the orphan receipt, cleared stale bindings and pruned Git metadata. |
| Refusals | Force did not bypass main-checkout, active-plan or ownership guards. A `.jj` marker blocked creation/removal and made prune skip the repo. |
| Flow RPC | An ordinary pinned worktree had no state override. Adding `.jj` projected `jj-colocated`; removing the checkout projected `removed`. |

`render/inline-title-renderer-samples.txt` includes the wide and narrow removed/Jujutsu
detail rows in both themes. The renderer fixture measures actual span foreground and
background contrast against the 4.5:1 threshold.

Final checks: `bun run typecheck`, `bun run check:package`, `bun pm pack --dry-run`
and `git diff --check` passed. `bun test` passed all 1,222 tests (57 files); the
separate `IOLAUS_QA_CHROME_EVIDENCE=.iolaus/evidence/homerepo-cleanup/render bun test tests/tui-dialog-modules.test.ts`
run passed all six renderer fixtures.

Worktrunk hook failure and post-hook HEAD drift are tested using a local executable
fixture, not a production Worktrunk installation. Remote reachability describes the
refs advertised during the check, not a lock on the remote. Plan claims are serialized
with local cleanup; unrelated Git clients must not concurrently rewrite the same checkout
or branch while it is being removed.
