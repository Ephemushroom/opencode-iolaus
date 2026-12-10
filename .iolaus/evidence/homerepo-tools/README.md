# Home Repo Built-in Tools & Base Pin Verification

- Live driver: `node script/qa-homerepo-tools.mjs .iolaus/evidence/homerepo-tools/final`.
- [final/receipt.json](final/receipt.json): PASS on OpenCode `v2.5.1` against final plugin SHA-256 `dfa0e0e10d2a48f2c9511dd47af38681ea5193be1f7fa5d20c74c7659875212b` (using nested `homeRepo.homes[]` configuration).
- Verified real Code Mode `tools.homerepo.{create,bind,resolve,status,unbind}` lifecycle against `iolaus.db`, production OID resolution, untouched dirty main checkout, mismatched `unbind` rejection, explicit `external_directory` denial, `planner` `worktree: true` denial, scheduled Flow-child mutation denial, Flow `baseRef` rejection without worktree nodes, and Flow `baseRef: "origin/main"` commit pinning + RPC provenance.
- HOME/XDG databases were sandboxed; QA process group, mock server, and sandbox were removed; host config hashes stayed unchanged.
- Limitations: provider responses are mocked locally; no production repository or remote provider was contacted.
