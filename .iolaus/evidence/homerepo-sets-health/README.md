# Home Repo sets and health — M3

`node script/qa-homerepo-sets.mjs` runs the built plugin in an isolated OpenCode server. `receipt.json` identifies the host, build hashes, sessions, per-node RPC targets and cleanup results. Git and SQLite are real; the model provider and Worktrunk executable are local fixtures.

- Starting at the `seed` tag selected `shared`, then its dependents `api` and `web`. All three linked checkouts landed in their respective `*-wt/release` directories, received the ignored cache file, and acquired task bindings. The returned targets drove a three-node Flow whose snapshot identified every member as `release`.
- A real Git ref-name conflict blocked the second `worktree add`. The first checkout and branch were removed, all three receipts were retired, and the set was recorded as `rolled_back`. Unit tests separately exercise dirty or unverifiable rollback targets and a binding conflict at activation.
- Health reported local production tracking, ahead/behind counts, baseline cleanliness, tag/dependency policy, and Worktrunk availability. Cleanup preview preserved every member; apply removed all three checkouts and branches, cleared bindings and retired receipts.
- `render/` contains native renderer samples. The header, sidebar and detail fixtures check rendered text contrast against the actual background in both themes (minimum 4.5:1).

SQLite reservation and activation are transactional; Git operations are sequential. A process crash is not a Git transaction rollback. On a reported creation failure, inspect any `unresolved` member rather than assuming it was deleted. Set removal preflights all members and rechecks each at removal; external changes during removal can still stop it after earlier members were removed.
