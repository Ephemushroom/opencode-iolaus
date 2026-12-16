# Prompt correctness, context and execution profiles

Base: `dev@27e27e7`. OpenCode 2.5.1, Bun 1.4.5. The final build was tested in isolated HOME/XDG sandboxes with scripted providers. These checks establish what the host sends, how the scheduler routes responses and which tools are available. They do not measure external model quality or token billing. No real PR, push or deployment was exercised.

Final SHA-256:

- `dist/index.js`: `8a26bed3e45a54e04fb195f6ac7e633bf2dd0f5cf81fb09128f3828f2f6a8a18`
- `dist/prompts.js`: `04c6e5c72b02d447e17c0d2289ef9d86b0126f2627a97878c601ffb22ea1c8eb`
- `dist/tui.js`: `6ec1566b932daf6532e34da8704dbaeff8bac12b0af6cff09f48b60e24af1cde`

`bun install --frozen-lockfile`, `bun run typecheck`, `bun run check:package`, `bun test` (1,440 passed across 85 files), `bun pm pack --dry-run` and `git diff --check` passed.

## OpenCode checks

Commands below use `d=.iolaus/evidence/prompt-correctness/final` (use a new directory when repeating). Each output directory contains its local `receipt.json`, with assertions and cleanup or isolation details. Only this summary is tracked. All listed runs passed.

```sh
node script/qa-ulw-tier-flags.mjs "$d/flags"
node script/qa-prompt-lanes.mjs --compact "$d/lanes"
node script/qa-roles.mjs "$d/roles" --visible-plans
node script/qa-start-work-home-repo.mjs "$d/startwork" --visible-plans
for spec in borrows dynamic-loop flow-efficiency flow-communication flow-steering owner-rescue subagent-batches dag-recover tui-responsive tui; do
  node "script/qa-$spec.mjs" "$d/$spec"
done
IOLAUS_QA_ONLY=native,agent,disabled,mode,dag,fanin,fanin-serial,route,template,template-unavailable,ultrawork-dag,ultrawork-gateless,lanes,momus,astgrep-explore,astgrep-rewrite,astgrep-deny,user-prometheus,planner-adr,mcps-off,gh-librarian,gh-explore,gh-off,explore-shell,looker-read-only,verify-edit,verify-off node script/qa-live.mjs "$d/live"
```

Exception: the initial unfiltered `node script/qa-live.mjs` run had one failure, `mcps-librarian`: Context7 returned `Monthly quota exceeded` (local `initial-live.json`). The final live run explicitly selected all other scenarios and passed 32 checks. No quota retry or configuration change. Initial test fixtures also assumed a tier for Hyperplan and dispatched reused reviews by the first message; corrected fixtures check the actual mode and current task.

The 52 role checks cover full long-goal retrieval, a same-session plan review with a single tools-free format correction, and a negated verdict that stays invalid even when the formatter responds PASS. The 19 flag checks cover `/ultra`, `/ulw plan`, missing tasks, task text isolation and child mode suppression. The model-lane matrix passed all 384 checks. The sandbox processes and mock servers were stopped; no real host configuration was changed.

## Matched rendering sample

`composeContext`, `proxy-codex/gpt-6.3-astra`, empty agent and skill catalogs, `read` and `flow_inspect` present, no extra host/home system parts. Measured JS string lengths of joined Iolaus system text, not tokens. Compared the base and task checkout with the same fixture.

| Role | Base | Final |
| --- | ---: | ---: |
| Sisyphus owner | 24,199 | 23,707 |
| Sisyphus scheduled worker | 22,949 | 4,201 |
| Hephaestus goal owner | 17,910 | 6,397 |
| Prometheus owner | 17,347 | 7,295 |
| Atlas unbound | 20,012 | 342 |
| Atlas orchestrator | 20,012 | 2,970 |
| Atlas ticket | 20,622 | 5,095 |
