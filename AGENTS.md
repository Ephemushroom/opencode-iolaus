# Iolaus

Iolaus is an OpenCode 2 plugin with OMO-derived Agent prompts, explicit modes,
model-family selection, a local durable DAG runtime, and structural code tools.
Native OpenCode remains the owner of general tools, permissions, sessions, and
skill discovery; Iolaus owns native `flow_inspect` / `flow_control`, the Code Mode `flow` namespace and child-session
runner, the `homerepo`, `ast_grep` and `gh` Code Mode namespaces, and the built-in
`context7` and `grep_app` remote MCP registrations.

## Boundaries

- `src/config/` owns global configuration, model assignments, plan format and checker configuration;
  `src/host/` owns OpenCode registration and context adapters; `src/state/` owns SQLite and session-state sync;
  `src/skills/` owns opt-in built-in skill bodies and their host registration, not user skill discovery or storage;
  `src/homerepo/` owns Git inspection/creation (`git.ts`), strict tool schemas (`schema.ts`),
  Code Mode tools (`tools.ts`), reference synchronization (`sync.ts`) and mutation ancestry guards (`ancestry.ts`).
  `src/state/home-repo-store.ts` owns Home Repo persistence; `src/dag/base-pins.ts` resolves Flow bases.
  `src/shared/` owns path/record primitives, tracing and keyed locks. Import implementations directly, without pass-through barrels.
  Configuration stays below host/runtime; DAG role and verification policy arrives through injected capabilities, not domain imports.
  Path containment permits in-root `..notes` names; ast-grep, clone and planner policy keep their stricter checks at the caller.
  `src/plugin.ts` wires Flow events before exposing tools, awaits explicit RPC readiness rather than dropping early events,
  and releases recovery only after all registrations. Preserve its hook order and LIFO finalizer comments.
- `src/prompts/` owns prompt rendering: `agents/` and `modes/` contain live bodies, `sections/` shared composition,
  and `routing/` model identification, lanes and the public variant resolver. Preserve source attribution in `NOTICE.md`.
  Model-family detectors are inlined locally; Iolaus is config-first with no requirement tables or default chains.
  `src/host/context.ts` adapts the host snapshot; `src/host/execution-profile.ts` resolves current duties and
  available actions. An inactive execution overrides historical metadata. Profiles narrow guidance, never grant tools.
  `composer.ts` joins role, policy, calibration, capabilities and workflow. `native-bindings.ts` selects runtime
  instructions on demand; `sections/iolaus-flow-section.ts` keeps authoring and worker completion separate.
  Before changing a model calibration, check `docs/prompt-sources.md` and the applicable official guidance.
  Use `docs/prompt-design.md` for the baseline comparison and isolated host matrix. Paid comparisons require approval.
  Keep mode dispatch at the top level and user task text out of the system instructions.
  Shorthand Kimi K2/K3 IDs identify as Moonshot and borrow the Anthropic idiom; Metis retains its K2-code variant.
- `packages/ast-grep-core/` (`@iolaus/ast-grep-core`) is the locally owned copy of OMO's `ast-grep-mcp` runner,
  pattern hints and search/rewrite/scan executors, without the MCP protocol layer. Its upstream commit
  and package path are recorded in `NOTICE.md`.
- `NOTICE.md` maps retained modules to upstream packages and identifies Iolaus-authored additions.
  Historical upstream snapshots are not distributed. Keep archived upstream code out of active imports,
  tests, builds, published files and install scripts. Live Home Repo reference support is independent of that archive.
- Preserve native agents and the user's default agent/model. Iolaus agent ids are the bare lane names (`sisyphus`,
  `oracle`, `quick`, `deep-high`) with title-cased display names; the only host agent Iolaus replaces is `explore`
  (keep the host's restricted list including `execute`, then append Iolaus denials). Any other id that already exists is left alone.
  Commands include `/ultrawork`, `/hyperplan`, `/team`, `/goal`, `/start-work`, `/project` and `/wiki`.
- Global config lives in `IOLAUS_HOME/iolaus.json` (default `~/.iolaus/iolaus.json`); project files never grant
  or override global fields, and legacy user/project config files and inline plugin options are ignored. Project layer `<project>/.iolaus`
  owns QA `evidence/` and default hidden plans. `src/config/plan-root.ts` selects the only active plan root:
  absent marker → `.iolaus/plans`, `.iolaus/plan-root` containing `work/plans` with a regular `Workspace.md` → visible plans.
  Never infer from folder existence, inherit a parent marker, or expand arbitrary paths. Render per session;
  enforce through planner guards, native permissions and `/start-work` manifests (missing pin means legacy hidden).
  The workspace CLI `plans visible|hidden` previews a switch; `--apply` backs up and moves originals. Frontmatter is
  for display, never routing or execution authority. Run `qa-roles.mjs` and `qa-start-work-home-repo.mjs` with
  an evidence directory and `--visible-plans` to exercise the opt-in path. Shared SQLite WAL state is
  `IOLAUS_HOME/iolaus.db` (default `~/.iolaus/iolaus.db`), with DAG runs scoped to
  canonical project directories and session roles/goals global by session ID. Home Repo state uses additive
  tables `home_repos`, `home_repositories`, `home_references`, `home_worktree_bindings`,
  `worktree_creations`, `dag_plan_targets`, `plan_target_claims` and `dag_worktree_sources` in the same database,
  not local Markdown ledgers. Preferred Home Repo policy lives in a regular, unlinked `<home>/iolaus.json`
  at the Home root (`src/config/home-policy.ts`, `resolveHomePolicy`: regular UTF-8 JSON ≤256 KiB with no symlinks,
  hard links, comments, or duplicate keys; never `.iolaus/`, never imported from ancestors or target repos), with strict shape
  `{ homeRepo: { repositories?: { [alias]: { prodBranch?, integrationBranch?, guardIntegrationAncestry?, tags?, dependsOn?, containerDir?, worktrunk?, baseline? } }, baseline?, inheritSkills? } }`
  targeting unique live local OpenCode `references` (no `path`; `dependsOn` aliases only; relative `containerDir`).
  Legacy global `homeRepo.homes[].repositories` (path-keyed under absolute `root`) applies only when no `<home>/iolaus.json`
  exists; when present, the local file replaces the whole repository list (warning via `iolaus.home_repo.legacy_shadowed` on coexistence),
  and an invalid or linked local file (`iolaus.home_repo.invalid_policy`) blocks affected governance with no fallback to global `repositories`.
  Global `homeRepo.inheritSkills` and `homeRepo.worktrunk` act as ceilings: local `inheritSkills` can only restrict (`false`),
  and local per-repo `worktrunk` allows only `false`/`"off"` or the global mode. Local `baseline` defaults off;
  global `homeRepo.baseline` or scoped root-only `homeRepo.homes: [{ root, baseline }]` (preferred, no repo paths;
  omitted for plain policies) acts only as an explicit authorization ceiling for requested local `baseline` including `syncLocal`.
  Edits to `<home>/iolaus.json` or global `IOLAUS_HOME/iolaus.json` require `/reload`. Global policy edits require
  explicit user approval (back up and preserve symlinks on migration).
  Legacy per-project DAG/role/goal files and `~/.iolaus/state.db` are ignored,
  not migrated or deleted.
  `provisionHome` creates only the user directory, README and missing global config at setup and never overwrites; every rendered prompt ends with
  `<iolaus-home>` naming both paths. User skills and cross-session memory come from the host and its plugins;
  Iolaus owns no skills directory or memory store. Host-discovered user skills (including `~/.agents/skills`)
  remain separate from bundled opt-in skills. Never modify the host's session database outside an isolated QA sandbox.
- No automatic upstream synchronization or dependency on published OMO packages.

## Runtime

- `src/skills/index.ts` registers opt-in built-in skills through `ctx.skill.transform`, preserving pre-existing
  user-defined IDs and tracing registered/skipped IDs. `homerepo` uses `autoinvoke: false` and is explicitly
  attached with `@homerepo` (`@homerepo init`, `@homerepo audit`, or `@homerepo upgrade` intent cues; defaults to
  read-only `audit` on existing Home Repos) to initialize, audit, or upgrade Home Repo governance, shared skills,
  and optional frontend/design or PostgreSQL/DBA setup.
  `composeContext` filters `autoinvoke === false` skills from ambient catalogs: no ambient context load.
  The Markdown body is bundled into `dist/index.js`, not written to a skills directory or exported by `dist/prompts.js`.
  Live QA: `node script/qa-homerepo-skill.mjs .iolaus/evidence/homerepo-skill` checks registration, attachment,
  user override precedence, ambient filtering, host isolation and cleanup.

- `src/workspace/` owns the optional Markdown vault and standalone `dist/workspace.js` CLI, not runtime state.
  `@wiki`, `@i-spec`, `@i-ticket` and `@i-wiki` are manual like `@homerepo`. Lifecycle skills ship only in
  the plugin. `init lifecycle` preserves the knowledge selector without creating or modifying skill files.
  `/wiki` uses the top-level prompt hook to attach the host-resolved `wiki` skill once, without agent switching or new write authority. `src/skills/fidelity.md` is shared by the spec and both knowledge writers. Keep project overrides and the child/forwarded-message guards intact.
  `init` previews missing project commands and views;
  TaskNotes owns `TaskNotes/Views/`; `tasknotes-views` previews default filter alignment and only
  `tasknotes-views --apply` backs up and edits those files. Do not overwrite plugin defaults or task notes.
  `obsidian-check` verifies the live index and Base queries in a pinned vault; `views/Tasks.base` stays independent.
  `init --apply` creates only absent files unless `--merge-settings` adds missing plugin keys. Live plugin
  installation requires separate approval and a verified named vault. Keep task history distinct from external status, snapshots immutable,
  typed links distinct from evidence of truth, and planning permissions unchanged. Live QA:
  `node script/qa-homerepo-skill.mjs .iolaus/evidence/knowledge-workspace` after `bun run check:package`.

- `homeRepo.inheritSkills` defaults on as a global ceiling (local `<home>/iolaus.json` may only restrict it to `false`)
  for verified dispatches to local references and linked worktrees.
  Keep `homerepo/skill-scope.ts` (execution, ancestry and live reference checks) separate from `skill-catalog.ts`
  (Home-local sources, target-native IDs win). OpenCode 2.5.1 and 2.6.0 ignore plugin skill/reference list location overrides;
  `host/home-skill-sources.ts` shares scoped readers, not grants. `host/home-skills.ts` supplements session context
  and wraps native `skill` with permission checks. Never register inherited IDs location-wide or retry a denied native call.
  Live QA: `node script/qa-homerepo-skills.mjs --probe` and `node script/qa-homerepo-skills.mjs`.

- Reference MCP reattachment fingerprints `opencode.json`/`opencode.jsonc` by mtime and size,
  reconciles reference-owned servers, and reloads only changed server maps. `reference.updated`
  removes retired roots and invalidates signatures; traces include `updated` and `removed`.

- Optional Worktrunk acceleration (`src/homerepo/worktrunk.ts`) runs only after fresh native Git creation
  and receipt settlement, never on reused/borrowed/legacy-attached worktrees. `homeRepo.worktrunk`
  defaults to `{ mode: "copy-ignored", requireInclude: true, timeoutMs: 60000 }`: `--require-include`
  copies nothing without `.worktreeinclude`. Modes are `off`, `copy-ignored`, `hooks`; `false` disables.
  Per-repository `worktrunk` in `<home>/iolaus.json` allows only `false`/`"off"` or the global ceiling mode (legacy global
  `repositories[].worktrunk` accepts `false | <mode>`). Opt-in hooks retain Worktrunk approval
  (no `--yes`, ignored stdin; post-start runs foreground). Missing/incompatible `wt`, timeouts and hook
  failures never invalidate Git creation. `IOLAUS_WT_BIN`, PATH and standard prefixes are probed once
  per plugin setup; traces report availability and hydration. TUI detail metadata shows `Base` for
  pinned worktrees and `Hydrate` only for work performed or warnings; no-op hydration stays hidden.
  Live QA: `node script/qa-homerepo-worktrunk.mjs`, receipts in `.iolaus/evidence/homerepo-worktrunk/`.

- Home Repo support: Prometheus and planning children may write root or nested
  `GLOSSARY.md` / `GLOSSARY-MAP.md`. Attaching a registered local reference loads
  its JSON/JSONC MCP servers with `referenceMcp: "remote-only"` by default (`"all"`
  allows local commands, `false` disables); existing names and explicit disables win.
  External edits verify at the nearest checker root within local references or their
  Git worktrees. Flow definitions and agent nodes accept a local `reference` alias
  or absolute `directory`; create/amend/growth resolve and validate targets, retaining
  aliases beside canonical directories. Retries/recovery retain pinned paths. A node's
  `worktree: true` branches from `node.directory ?? definition.directory ?? project`
  in that repository, using an explicit `baseRef` pin or that checkout's HEAD.
  Git-source references and unrelated directories are refused.
  Live QA: `node script/qa-home-repo.mjs`, evidence in timestamped `*-home-repo/` folders.

- `homerepo/baseline.ts` overrides the local defaults below for listed repositories whose effective `baseline` is enabled (local `<home>/iolaus.json` requests `baseline` within an explicit global `homeRepo.baseline` or scoped root-only `homeRepo.homes: [{ root, baseline }]` ceiling including `syncLocal`; legacy global `repositories` still applies when no local file exists). New worktrees use verified production by default. Preserve explicit local overrides, remote rewrite refusal, deduplication per admission, and durable implicit pins across growth, retry and recovery. `local-sync.ts` fast-forwards only opt-in eligible long-lived branches. `tools.homerepo.refresh` verifies production without syncing local branches; reads and the Worktrees dialog stay offline. QA: `node script/qa-baseline-sync.mjs <fresh-evidence-dir>`.
- `tools.homerepo.status` / `resolve` inspect live repositories, worktrees and bindings before writes;
  `create` / `bind` / `unbind` create topic worktrees and manage task/session/valid-plan bindings in `iolaus.db`.
  Manual bindings do not override Flow directories or ticket selectors. `status` is paginated and checks dirtiness
  only with `dirtyOnly` or `includeHealth`; `resolve` fails on stale or ambiguous targets. `create` uses explicit `baseRef`, configured
  production or the unambiguous origin default, never implicit HEAD; only `fetch: true` fetches.
  `sync.ts` refreshes local references on startup and `reference.updated`; unavailable registries fail closed.
  `homeRepo: false` disables synchronization and registration. Reads carry `grep`, mutations `edit`; external
  paths require explicit `external_directory` allows. Guards refuse mutations from planning sessions,
  unbound/orchestrating Atlas, scheduled Flow children and their descendants; planning also refuses Flow worktrees.
  Live QA: `node script/qa-homerepo-tools.mjs <evidence-dir>`, receipts in `.iolaus/evidence/homerepo-tools/`.

- `tools.homerepo.remove` removes a linked checkout, not necessarily its branch. Safe mode keeps unmerged
  branches unless a live origin head or tag proves reachability. Preview with `dryRun: true`.
  `tools.homerepo.prune` previews orphan receipts and stale bindings by default; merged checkout removal
  requires `includeMerged` and a minimum age (default 24h). Main, locked, caller and claimed checkouts
  are never removable. Colocated `.jj` disables creation and cleanup. Flow details distinguish removed
  directories and colocated Jujutsu. QA: `node script/qa-homerepo-cleanup.mjs`.

- `tools.homerepo.create_set` reserves `worktree_sets`, `worktree_set_members` and all creation receipts together.
  `sets.ts` expands `tags` and reverse `dependsOn` edges within the home, creates each checkout in its repo's container,
  and activates task bindings together before hydration. Failed creation rolls back verified unchanged members only;
  inspect `unresolved` receipts. Use returned `flowTargets` without `worktree: true`. `remove({ task })` preflights every
  member (or task binding) before cleanup. `status({ tag, includeHealth: true })` includes production drift and Worktrunk health.
  Multi-repo Flow headers and sidebar summarize shared worktree sets per [DESIGN.md](DESIGN.md), preserving each node's repository. QA: `node script/qa-homerepo-sets.mjs`.

- Iolaus uses `@opencode/plugin/effect`. `package.json` distinguishes the supported host peer range
  from the SDK/schema/theme versions pinned for development and live QA. The entry is
  `Plugin.define({ id, effect })`; every registration (`agent.transform`,
  `command.transform`, `skill.transform`, `mcp.transform`, `tool.transform`, `session.hook`,
  `tool.hook`, `rpc.register`) is an Effect in the plugin's `Scope`, and the
  DAG controller's `close` runs as a scope finalizer. Failures are typed:
  `DagValidationError` for caller mistakes, `DagRunnerError` for child
  execution, which the scheduler turns into node retry/failure and never lets
  escape. Per-run mutual exclusion is a one-permit `Semaphore` held in a keyed lock
  (`src/shared/keyed-lock.ts`) that drops a key once nothing holds or waits on it; `wait` is a
  `Deferred` whose waiter is removed when the caller stops waiting; launch fibers are
  forked into the controller scope so `close` interrupts them. `src/dag/promise.ts` is a Promise view for tests and QA;
  `src/host/effect-bridge.ts` lifts the Promise-authored ast_grep and gh tools into
  the Effect editor. `effect@4.1.0` is an exact peer and dependency pinned to the
  host's version and client peer contract, with
  `@opentui/core` and `@opentui/solid` `>=0.9.9` (the host's OpenTUI 0.9 line). `Tool` is imported from
  `@opencode/plugin/effect` (exported since 2.3.0), so `Tool.Error` is the host's class, not a bundled copy. Bundled builds externalize
  `effect`, `effect/*`, `@opencode/plugin`, and `@opentui/core` so runtime execution
  consumes the host's singleton instances and avoids symbol/type mismatches across packages.

- `src/dag/` is the active Iolaus durable DAG module. It uses shared SQLite WAL state,
  graph/node fingerprints, dependency-frontier admission, node-level retry,
  cancellation and JSON-safe result envelopes.
- `controller.ts` owns public commands, locks, scope, waiters and attempt I/O. Its deep modules are
  `registry.ts` (process sharing and cross-project lookup), `commit.ts` (revision retries and post-commit
  publication), `frontier.ts` (pure scheduling/status/growth decisions), `settlement.ts` (pure fenced
  outcomes and owner-rescue lookup requests), `observed.ts` (unscheduled native batches),
  `steering-controller.ts` (reservation/dispatch/reconciliation), and `recovery.ts` (captured startup
  executions). Conflict callbacks recompute synchronous state only; admission and runner calls stay
  outside them. Copy persisted runs with object spreads to retain their revision symbol. Publish only
  after the write succeeds and outside the conflict catch. Recovery receives the construction-time
  open-run snapshot and waits for readiness; it never reads a fresh startup set or resends prompts.
- OpenCode 2.6 exposes `opencode_session_create` and `opencode_session_prompt` separately from `subagent`.
  Guard these tool calls by caller ancestry and protect scheduled targets; keep the scheduler's internal
  `ctx.session` calls distinct. Messages marked `sessionOrigin` are forwarded instructions, not user-issued
  Iolaus commands. Use `subagent` for native delegation and `flow_control` for live Flow work.
- `opencode_session_interrupt` (`tools.opencode.session.interrupt` in Code Mode) is denied to
  read-only specialists, Prometheus, Sisyphus Junior and category lanes. Role guards also refuse
  planning sessions and unbound/orchestrating Atlas. `registerFlowContinuationGuard` refuses
  verified scheduler-owned Flow targets: owners cancel through `flow_control` with `action: "cancel"`,
  others ask the owning session. Permitted callers may interrupt only their own native subagent
  descendants (up to 8 parent edges); unavailable targets or ancestry fail closed. A Flow worker
  with permission may interrupt its own native subagent, not a scheduler-owned Flow child.
- Graph and state rules the controller enforces. An explicit `inputs: [{node}]` must name
  a node upstream of its consumer (in `dependsOn`, or above a node that is), checked in
  `validateDefinition`. A node's fingerprint covers everything upstream of it whatever the
  node order, and `amend` reuses a result only while that fingerprint and the run
  `directory` are unchanged. Rejecting a gate blocks every node downstream of it, so the
  run ends `failed` instead of staying open. `retry` refuses an unknown `node_id` and
  resets everything downstream of a retried node, completed results and approvals
  included, because they were produced from the old result. `cancel` always cancels the
  run; a child session that could not be stopped is recorded on its node (`error`, a
  `node.failed` event with `status: "cancelled"`, trace `iolaus.dag.cancel-failed`).
- `DagStore.saveRun` checks the snapshot's per-run revision inside the write transaction.
  A conflicting save, even within one generation, writes no nodes, events or notices:
  reload the run and reconsider the transition instead of replaying the stale snapshot.
  Write stamps skip unchanged rows; keep node records and definitions immutable.
  `listRuns(owner, {open, limit, cursor})` filters in SQL; session state reads open runs only.
- `src/dag/quiesce.ts` is the one place that knows a host subagent always runs in the
  background (2.3.0: no `background` input, no inline result, the parent idles and is woken
  by the child's report). `session.wait` only means "no active execution", so `settle`
  waits on the session, then on every subagent session below it (`session.list({parentID})`,
  per generation), then on the session again, until `time.busy`/`time.idle` of the subtree
  stop changing; `busy` reads the same subtree without waiting; `stop` interrupts each
  generation deepest first and the session last, because the host leaves children running
  when their parent is interrupted. The native runner's `finish` and `cancel` and the
  subagent observer use it. On 2.7, wait for tracked non-persistent work and report delivery outside the idle hook.
  For lifecycle, Code Mode access or project ID changes read `docs/opencode-270.md` and exercise both 2.7 QA drivers.
- `src/dag/observe.ts` records native `subagent` calls without changing them. The
  `execute.before` hook (registered after the role guard, so refused calls are not
  recorded) appends a node to an owner-scoped observed batch
  (`definition.observed: true`, name "Subagent calls") via `controller.observe`; the
  child session comes from `session.created` (`parentID`) or the tool result
  (`{output: {sessionID, status, output}}`, the `<subagent …>` text or the background
  notice). The 2.3.0 tool always returns `running`, so a node settles from its child
  session: on `session.execution.succeeded` once the child and the subagents below it
  are idle (`quiescence.settle`), or on `failed|interrupted`; a settled child that runs
  again (`session.execution.started`: its own background work woke it) reopens the
  completed node as a new attempt (`woke`), so the final answer replaces the interim one. A call
  inside a child hangs under the child's node (`dependsOn` is the parent link, not
  a data edge); a follow-up by `sessionID` reopens the same node as a new attempt; a
  call the host refuses before running it fails when its caller's turn ends.
  Correlation is cached in memory and read back from the store
  (`controller.observedChild`) after a reload. A call made inside a scheduled
  Flow node's session (found through its `iolaus_dag_run`/`iolaus_dag_node`
  metadata and `controller.lineage`) joins a batch keyed by that source flow ID, titled
  `<node> › <description>`; the scheduled run's definition is not touched. A
  reopened node keeps its last result, which the view labels with its attempt
  (`resultAttempt`). Observed runs are never scheduled: `retry`, `resume`
  and `amend` reject them. The native binding tells agents to call `subagent`
  directly for simple delegation and to author Flow graphs through Code Mode `tools.flow.start` only for data
  dependencies, retry/resume, gates or conditional branches.
  `definition.observedBatch` stores `{kind: "request" | "flow" | "call", id}`.
  Direct roots use the last real user ID preceding the tool hook's assistant
  `messageID` in delivered `session.context`; prompt admission and synthetic
  messages do not define batches. Missing context/identity isolates each call.
  Native descendants pass the exact observed `runID` and local parent; explicit
  followups keep the original node/batch even in later requests and after reload,
  so deliberate continuations retain the original clock. New roots never reuse
  unkeyed legacy aggregates, labeled `Calls · historical aggregate` without migration.
  Stored nodes follow definition order, not lexicographic IDs. TUI observed labels
  are `Calls` plus source kind/ID suffix; scheduled labels remain `Flow`.
  Live QA: `node script/qa-subagent-batches.mjs <evidence-dir>`; evidence under
  `.iolaus/evidence/subagent-batch-grouping/`.
- Cut X (`createFlowTools` in `src/dag/tool.ts`) exposes seven owner-scoped, schema-validated tools,
  all sharing `FLOW_PERMISSION = "iolaus_flow"`. There is no legacy `iolaus_flow` tool or alias.
  Native `flow_inspect({run_id, node_id?, wait?, verbose?})` returns a summary snapshot by default,
  a full node with `node_id`, a full snapshot with `verbose: true`, or a blocking wait with `wait: true`.
  `wait: true` and `node_id` cannot be combined. Native `flow_control` handles only runtime actions:
  `reply`, `approve`, `reject`, `steer`, `retry`, `cancel`, `resume`.
  Code Mode `tools.flow.start(spec)`, `tools.flow.template(input)` and `tools.flow.amend({run_id, ...spec})`
  are pinned authoring tools. `tools.flow.snapshot({run_id, verbose?})` and `tools.flow.node({run_id, node_id})`
  are non-pinned read-only batch helpers. `src/dag/flow-schema.ts` owns their shared strict schemas;
  `src/dag/compile.ts` compiles `stages` (sequential; inner arrays parallel), `after` (order plus bindings),
  shorthand `review` (agent by default, dynamic rounds) and `gate` into ordinary definitions.
  Implicit stage edges bind the previous stage except on gates; explicit `after`/`dependsOn` overrides
  stage ordering, explicit `inputs` overrides auto-binding, and `inputs: false` suppresses it.
  Supply exactly one of `stages` or raw `nodes`; raw `nodes` + `loop` is the custom conditional escape hatch.
  Shorthand `review` cannot accompany `loop`; multi-round review of a parallel final stage needs `target`.
  `tools.flow.template` starts by default; `dryRun: true` returns the expanded definition without starting.
  Starting is nonblocking: it initializes the run and returns immediately while frontier
  scheduling executes in the background, keeping the owner session available for user
  interaction without forcing session switching. Calling `flow_inspect` with `wait: true` is optional and
  blocks until terminal state (`completed`, `failed`, `cancelled`), including across
  human gates and child questions; ordinary `flow_inspect` reads execution state and results without blocking.
- Committed Flow notices (`src/dag/notices.ts`) use `session.synthetic` with
  `delivery: "queue"`. Completion, failure, gates and child questions wake the
  owner (`resume: true`); cancellation and owner-model rescue stay queued without
  waking. Durable IDs prevent duplicate wakeups on reload. Observed native calls
  send no Flow notice; only the user decides gates.
- `src/dag/gate-forms.ts` bridges waiting gates to native owner-session approval forms,
  keyed by run/node/generation/attempt. Per-owner locks reconcile tagged forms on events
  and after recovery readiness; reload rebinds pending forms and external resolution cancels
  stale ones. Form replies call generation-fenced approve/reject; dismissal leaves the gate
  waiting without immediately reopening its card. Hosts without `session.form` keep the
  existing chat/TUI path. Noninteractive `opencode run --auto` cancels native input forms and
  exits 1; the gate remains waiting for an explicit decision through an interactive client.
  The waking gate notice asks the owner to summarize upstream results,
  not ask a duplicate question or decide. For child questions the owner answers from established
  context, or prefers native `question` when user input is needed, then relays via Flow `reply`.
- An owner stays working while a flow it owns runs (`src/dag/hold.ts`, wired in
  `src/plugin.ts`). The host has no call that marks a session busy: busy is an
  execution that has not ended, and `experimental.idle` is its last step. The
  hook waits while a scheduled run of that top-level session is `running`, and
  returns when input reaches the session's inbox (`session.inbox.enqueued`: the
  user typed, or a waking notice arrived) or no run of its is running any more
  (finished, or paused at a gate or question, which is the user's turn). No
  timer and no model call: inbox events and controller run events re-check it.
  A quiet notice (`iolaus_flow_quiet` metadata: cancellation, rescue) does not
  end the hold. `location.shutdown` and the scope finalizer release every hold,
  since the host cannot unload a location whose session is still executing.
  Flow children and subagents are never held; the goal hook is registered
  first, so a goal continuation is admitted before the wait. Hold state
  (pending inbox items, waiters) is shared by every plugin instance of the
  process, and `controller.ownerRunning` counts a running flow of the owner in
  any project whose controller is still live, so an owner moved to another
  worktree keeps its hold; it learns only that a flow runs, never its content.
  A closed controller makes the other instances' holds check again. Inbox items
  still on record at an idle boundary are reconciled: one that already ended a
  hold was read, and the rest are checked against the session's messages, so a
  missed delivery event cannot stop later holds. Traces: `iolaus.flow.hold`,
  `iolaus.flow.released` (`input` | `settled` | `closed` | `interrupted`).
- Scheduled Flow children receive `iolaus_ask`, not native `question` or the
  owner's mode body. A recorded question parks the child in `waiting_input`
  without settling its dependents. The owner can call `flow_control` with `action: "reply"`, or
  the user can reply in the TUI (`i`); the first answer wins, identical repeats
  are idempotent, and recovery continues the same child session.
  Scheduled children cannot call `opencode_session_move`: the scheduler pins their directory.
  Use absolute paths, shell `workdir`, or authored node `directory`/`reference` instead.
  Directory drift clears tools and renders its own stop contract, never a pending-question message.
- Host permission and form prompts on verified Flow children or descendants (`src/dag/host-prompts.ts`)
  appear in the RPC view without waking the owner. Use `p` in the TUI; permissions
  offer Allow once or Reject. Flow colors are calibrated against the active theme
  surface; settled cards use neutral borders and only the success glyph is tinted.
- Live steering (`flow_control` with `action: "steer"`, implementation in `src/dag/controller.ts`, schema in `src/dag/flow-schema.ts`,
  runner dispatch in `src/dag/runner.ts`, authorization in `src/roles/steering.ts`):
  allows the owner session to supplement an active child task without switching sessions
  or opening child dialogs. Takes `run_id`, `node_id`, `text`, and a required durable `request_id`.
  - Execution tokens and fencing: Each execution allocates a `DagExecutionIdentity`
    (`token`, `agent`, `model`, optional `laneOnly`) on `DagExecutionRef` used to detect and refuse drift,
    without assuming immutable host identity or atomic pinning. Initial drift is refused
    before request creation; initial prompts are fenced until admission
    (`DagExecutionState.initial: "admitted"`). `steer` advances `inputRevision`, records a
    `DagSteerRequest` in SQLite (`state: "reserved"`), and dispatches via `runner.steer` using
    synthetic prompt delivery and verification.
  - Idempotency: `request_id` is a durable unique identifier. Reusing `request_id` with
    identical `node_id` and `text` returns the stored request without duplicate dispatch.
    Reusing the ID with differing node or text fails validation.
  - V1 limits and refusals: Targets must be active, `running` session-backed agent nodes with
    admitted initial prompts. Refuses `pending`, `starting`, `settled`, `gate`, `judge`,
    `observed` native subagent runs, planning owners, and Atlas / authorized-plan flows. Rechecks
    owner tier, role, `iolaus_flow` permission, and child `subagent` delegation permission. Child
    agent and model cannot be altered mid-flight.
  - Concurrency and failure semantics: Serialized under per-run lock and operating mutex.
    If identity drifts or delivery fails, the request is marked `unresolved`, the child session
    is cancelled, the node is interrupted, and stale results are blocked from reaching downstream
    nodes. A model failure after every supplement was delivered falls back in the same child session (see
    same-session continuation); otherwise steered executions are not retried or escalated automatically, and an
    explicit retry of a steered node is refused: re-running it needs a new flow with the complete task. Action
    `amend` refuses flows with active executions or unresolved steering, and invalidates cached outputs of steered
    nodes and their descendants.
  - Guarantees: Neither atomic identity pinning nor host-spanning exactly-once delivery is
    claimed; unconfirmed receipts or delivery ambiguities fail closed as `unresolved` rather
    than silently replaying.
- Node kinds: `agent` runs a child session; `judge` makes one `experimental.generate.text`
  call on the node's agent lane model with no session (its execution ref is
  `judge:<node>:<attempt>:<ts>`, the reply is returned by `wait`); `gate`
  waits for a human. Template `reviewKind: "judge" | "agent"` selects text-only
  review or a tool-using child (`review: true`, kind omitted); ordinary defaults are judge
  except hyperplan's agent. Already-enabled risk-routed reviews default to fresh agents.
  For native Momus, review routing, snapshot drift or finite models read `docs/review-v2.md`; never run a model checker automatically.
  `host/reviews.ts` verifies native evidence against the dispatch and both sessions. Keep native delivery advisory;
  `dag/review-snapshot.ts` fences scheduled PASS on drift or lost coverage, never a synthetic defect or fix round.
  Exercise both paths with `qa-native-review.mjs` and `qa-flow-efficiency.mjs` in fresh evidence directories.
  Agent reviewers inspect actual files/diffs and run checks,
  and grown rounds preserve their kind and review flag. The view identifies reviews by kind, loop membership, or
  downstream verdict conditions.
- Runtime model fallback: a lane configured as an array in `iolaus.json` `models`
  (`laneFallbacks` in `src/config/models.ts`) fills `fallbackModels` on agent and judge
  nodes that omit optional `model`, marking `modelFromLane: true` (outside fingerprints).
  Public authoring accepts `model` overrides, not `fallbackModels`; the latter stays in internal/output IR.
  `verify` checks agent, token and directory, plus model only without `identity.laneOnly`.
  Model-only drift on an explicit-model node retries fresh on its configured lane and chain (`node.fallback`,
  `reason: lane_fallback`), never for steered, answered, rescued or unresolved-admission work.
  Pre-prompt rejection retains `initial: pending`; attempted/ambiguous prompt delivery remains unresolved.
  Pinned provider errors do not enter this lane fallback. The runner marks a failed child session, failed
  `session.create` or failed judge call as `DagRunnerError({model: true})`; that,
  or an empty reply, moves the node to the next fallback (`node.fallback`,
  `needs_retry`) until the chain is exhausted, then ordinary `maxAttempts` applies.
  `fallbackModels` and the effective model
  live on the node record; Atlas authorization is checked against the planned
  node in `run.definition`, and `retry` restores the planned model.
- A scheduled `deep-low` node whose last nonempty line is `ESCALATE: deep-high` is rewritten
  in place to `deep-high` (lane model and fallbacks), its findings appended in
  `<iolaus-escalation>`, and rerun (`node.escalated`). Only when deep-high
  resolves to a model and the node was not steered, answered or running an owner rescue;
  admission re-checks the new agent at launch. Native children return the request to their caller instead.
- Same-session continuation (`src/dag/rescue.ts`, `continueFrom` in `src/dag/runner.ts`): a session-backed
  agent node's model failure (failed child session or empty reply after its prompt was admitted) records the child
  session as `recovery.continueFrom` (SQLite `dag_node_recovery`). The next attempt, on the next fallback model or a
  remaining `maxAttempts` attempt on the last model, does not create a session: the runner waits for the child to
  stop, checks its agent and execution token, calls `session.switchModel`, re-stamps `iolaus_execution_token` and
  `iolaus_dag_attempt` with `session.update`, and queues an `<iolaus-continuation>` prompt with id
  `msg_<token>`. The task, delivered supplements and completed tool effects stay in the host's history; the host
  converts it across providers. `reattach` counts only the execution's own `msg_<token>` as its prompt. A failed
  model turn that already received every supplement is reported with `deliveredRequests`, so a steered node falls
  back in its session with the supplement delivered once. Without a continuable session (judge, failed
  `session.create`, a host without `switchModel`/`update`) a retry is a fresh session and is refused for a node
  that was ever steered. Explicit `retry`, `amend` and `cancel` drop `continueFrom`: a manual retry is a fresh
  session from the planned chain. Stock OpenCode 2.0.28 supports this; no host patch is needed.
- Owner-model rescue (`rescue: { ownerModel: boolean }` in `src/config/options.ts`, default off): after a node's fallback
  chain and attempts are spent on model failures, one more same-session continuation runs on the owner session's
  current model (`runner.ownerModel`), keeping the child's agent and permissions (`node.rescued`, a queued
  non-waking notice). One per node lifetime: `recovery.rescue` survives retry, reload, amend and removal/re-addition,
  and a spent, excluded or unavailable rescue emits `node.rescue-skipped` (`owner_rescue_spent`,
  `owner_model_already_failed`, `rescue_role_excluded`, `owner_model_unavailable`). Never for judge, gate or observed
  nodes, Atlas or `/start-work` flows, `prometheus`, planning-role owners or children, or non-model failures. A
  rescued reply is the result (no escalation rerun); provenance records `rescue: { decisionID, model, from }`; retry
  of a rescued escalated node restores `preRescueDefinition`. Live QA: `node script/qa-owner-rescue.mjs <dir>`
  (`.iolaus/evidence/owner-rescue/same-session-live`); host contract probe:
  `.iolaus/evidence/owner-rescue/same-session-probe/run3` (OpenAI→Anthropic switch on a failed session). The earlier
  fresh-session handoff design and its `session.inbox.list` host patch are superseded; their evidence directories
  are historical only.
- Cross-node same-session reuse (`sessionFrom` in `types.ts`, `graph.ts`, `startReuse` in `runner.ts`): an `agent`
  node may name a settled upstream `agent` node (`dependsOn`-ordered; concurrent consumers sharing one root session
  are refused at validation) to reuse its child session on `attempt === 1` (unless `continueFrom` is set). The graph
  infers an unambiguous source for agent `review: true` or `loop.review` nodes unless `sessionFrom: false` opts out.
  Loop reviewers prefer `loop.fix`; otherwise use the unique maximal direct agent dependency. Parallel fan-in stays
  fresh; conflicting inferred edges are suppressed across whole session-root groups, with authored strings taking
  priority. Persisted `sessionFromInferred` edges are cleared before authored validation and recomputed on amend;
  grown agent reviewers carry `review: true`. Reuse fields stay outside fingerprints, but source changes invalidate
  cached nodes and descendants, and Atlas authorization checks the entire reuse chain.
  The runner switches agent (`session.switchAgent`) and model (`session.switchModel`) if needed, re-stamps `iolaus_dag_run`,
  `iolaus_dag_node`, `iolaus_dag_attempt`, and `iolaus_execution_token` via `session.update`, replaces `iolaus.dag.inputs`
  (omitting only source whole-payload bindings before any completed compaction, retaining field bindings and other
  producers), prepends `<iolaus-session-reuse>`, and isolates the new reply via `turnBoundary`.
  Cross-directory reuse uses `session.move` after source identity/canonical-cwd, target existence, role, permission
  baseline and budget checks. `worktree: true` targets remain isolated. Strip source-only plan grants before moving,
  then install exact target permissions and verify the new identity/cwd. Durable `runtime.handoff` reservations block
  child tools during transition; mutation failures are nonretryable and recovery never replays moves or prompts.
  Planning roles cannot leak into non-planning workers; ticket roles require the same authorized plan.
  Safety valves (`host_unsupported`, `session_unavailable`, `different_directory`, `context_budget_exceeded`,
  `missing_source`) fall back to a fresh session only before mutation. Context budgets use latest assistant input + cache read/write tokens
  against `min(floor(target limit.context * 0.5), 240_000)`; model lookup defaults to a 200K window. Without token stats,
  measure stripped content (no native/provider blobs) against 480K characters; explicit `maxContextChars` also applies
  with tokens. `maxContextTokens` and `maxContextMessages` override token/message limits; >120 messages or >=2 completed
  compactions trip the guard. Records
  `provenance.sessionReusedFrom` (including `movedDirectory: {from, to}`) / `sessionReuseFallback` and `node.session_reused` / `node.session_reuse_fallback`;
  `cancel` deduplicates `sessionID` before stopping children.
- Worktrees (`src/dag/worktree.ts`): run/node `directory` admission follows the
  Home Repo rules above, checked at create/amend/growth. The node directory
  overrides the run directory as the child's base; a node's
  `worktree: true` makes the runner create `<repo>-wt/iolaus-<run8>-<node>` on
  branch `iolaus/<run8>-<node>`. Without `baseRef`, new branches use the effective checkout's HEAD.
  `src/dag/base-pins.ts` resolves `node.baseRef ?? definition.baseRef` locally at admission without fetching,
  storing internal `basePin: { ref, commonDir, oid }`; authored input accepts `baseRef`, never `basePin`.
  Flow defaults (including `team` templates) apply to worktree nodes; retries and grown fixes keep the pin.
  In explicit-base mode reuse requires a matching `worktree_creations` receipt and live checkout with the pin
  in its ancestry. `dag_worktree_sources` retains materialized node identity across removal; neither the base ref
  nor the source directory can then be amended on that ID.
  Runtime evidence is retained under `.iolaus/evidence/flow-base-ref/`.
  Branches outside `iolaus/<slug>` are refused. `lineage` also finds a run owned
  by another project when that run's `directory` is this project, since the
  worktree's own plugin instance serves those children.
- `/start-work <plan> [--worktree [path]] [--base-ref <ref>] [--parallel] [--light] [--no-review] [--make-pr] [--ship]`
  (`roles/plan.ts`, `targets.ts`, `startwork.ts`): tickets may name one local
  reference with `**Repo:** <alias>`; omission targets the owner directory.
  Optional `**Worktree:** branch:<name> | path:<abs>` borrows one clean, unlocked linked worktree on a branch.
  Alternatively, `**Base ref:** <ref>` or single-repository `--base-ref <ref>` creates from a locally resolved
  pinned base (no fetch); explicit-base creation requires an unused path and branch. Worktree and base selectors
  are mutually exclusive per repository; its other tickets inherit the target, conflicting selectors fail.
  `--base-ref` implies `--worktree`; explicit `--worktree <path>` conflicts with a ticket Worktree selector.
  Preflight rejects all unknown/git aliases, multi-repo explicit worktree paths
  and non-git worktree targets before creating worktrees. `--parallel` requires
  two distinct repositories, not aliases, and adds same-repo edges in stable
  topological order (ticket number breaks ties), preserving forward dependencies.
  Default concurrency stays 1. Aliases of one repository share a delivery; without
  `--worktree` or a shared selector, differing working directories of that repository are refused.
  When creating, routed/selector-aware plans get one `<repo>-wt/iolaus-<plan>` worktree per repository on
  `iolaus/<plan>`, based on its first-mentioned target's HEAD unless explicitly pinned. Plans are never copied
  into external repositories. Visible plans stay in the owner checkout. Legacy hidden plans without Repo or target selectors retain `<repo>-wt/<plan>`
  and their copied plan. Routed runs keep the owner as their default directory;
  targets live on nodes. Verified `lineage` exposes `atlasPlanDirectory` as the
  run directory or owner project, never an existence-based fallback. `tierSource`
  propagates it to nested Atlas; tools and replies revalidate there, so deleting
  or invalidating the authoritative plan revokes writes. Authorized run directories
  cannot be amended. Foreign ticket prompts use absolute Home Repo plan paths;
  foreign children receive exact-directory and descendant external-directory allows for that
  authorized plan only. Edit permissions and Atlas plan revalidation remain unchanged.
  `prepareStartWork` preflights all repositories before atomically reserving `plan_target_claims`, then
  materializes targets; failure releases preparing claims and marks partial creations unresolved, without deletion.
  Run creation saves `dag_plan_targets` manifests and activates claims transactionally. Terminal/interrupted runs
  release claims, including startup reconciliation; retry reacquires them. `verifyPlanTargets` revalidates ticket
  selectors, canonical checkout/Git identity, branch and creation receipts at admission, tool use and replies.
  Borrowed cleanliness and HEAD are rechecked before launch, not during edits. Changed selectors or checkout
  identity revoke authorization. `spec.md` is human context, not a routing override; manual bindings do not select targets.
  Reviews/fix inspect all targets from Home Repo, or run in the sole target.
  Review prompts enforce a <=400-word blocker-first boundary. No changes can mean no Standards violations;
  Spec and combined reviews require evidence for every requirement even on a clean checkout. `--no-review` skips all
  reviews and `fix`; `--light` skips independent review on single-ticket plans or
  merges Standards and Spec into one `review` node (`review: true`) on multi-ticket
  plans. Single-ticket `fix` nodes set `sessionFrom` to reuse that ticket's Atlas session.
  After `accept`, `--make-pr` adds one authorized `pr-<repo>` per repository and
  `--ship` adds its `ship-<repo>` (single-target IDs stay `pr`/`ship`). PR tasks use
  a show-me body: summary, actual verification/evidence, review/risk/rollback;
  ticket reports and both reviews are bound inputs. Borrowed targets retain their branch/history and are never
  removed on `--ship`; reviews cover both plan delta and full proposed PR. Only created delivery worktrees are
  cleanup-eligible; multi-repository shipping defers their removal to `cleanup` after all ships finish. Live QA:
  `node script/qa-start-work-home-repo.mjs`, receipts in timestamped
  `*-start-work-home-repo/` folders and `.iolaus/evidence/start-work-targets/` (real host, mocked remote delivery).
- `/team` keeps the owner as lead across waves. `src/team/board.ts` owns claim and dependency rules;
  `store.ts` enrolls waves inside the Flow creation transaction and checks live member identity under the claim lock.
  Managed runs use `team_lead` dispatch or targeted wake after settlement, not retry/amend. Mail is data, never authority.
  Only the immediate prior successful shared-checkout wave may supply a member session (`dag/managed-reuse.ts`).
  Check turn proof and input revision before mutating a claim. A cancelled run alone is not a stop receipt:
  `dag_managed_stops` fences new work and closure until the member sessions have stopped.
  `node script/qa-team.mjs .iolaus/evidence/team-coordination/<fresh-case> [--worktrees]` exercises the host.
  The separate `team` DAG template retains split → parallel member branches → integrate → review → accept.
- `src/state/session-state.ts` keeps one session instruction entry, key `iolaus.state`
  (`session.instructions.entry.put/remove`): goal, role and unfinished owned runs
  with open nodes. It refreshes on every role/goal save (`SessionStateStore.onSave`)
  and every controller event for the run's owner, removes the entry when nothing is
  left, and traces host failures (`iolaus.state.failed`) without raising. The host
  renders it as `<context key="iolaus.state">`, announces changes at the next step
  without an extra turn or a system-prompt change, and keeps it across compaction
  and revert, so there is no compaction hook. A fork copies the parent's instruction
  entries but none of the goal, role or runs they describe (those are keyed by session
  ID), so the `fork` session hook recomputes the fork's entry and normally removes it.
  Event subscriptions name their `types`. `script/qa-borrows.mjs` is the live QA for fallback, escalation, team,
  run directories, /start-work delivery and session state across compaction.
- `src/ast-grep/` registers `ast_grep.search`, `ast_grep.rewrite` and
  `ast_grep.scan` as Code Mode tools when an `ast-grep` binary answers
  `--version` (`IOLAUS_AST_GREP_BIN`, then PATH, then common prefixes); the
  `astGrep: false` option disables them. Use native inspection and the offered `patch`
  or `edit`/`write` for routine changes. For syntax-aware work, discover the permitted
  tools with `search({ namespace: "ast_grep" })`; none is pinned. `search` and `scan` carry `grep`
  permission and `rewrite` carries `edit`, so the host hides them per agent.
  All three are read-only. Omit `apply` or pass `false` for previews. Legacy `true` is rejected
  (`PREVIEW_ONLY` unless the host or role blocks it first); do not retry it or use shell to write.
  Narrow truncated results. Re-read current files in the intended checkout and edit only with
  an authorized native editor; report the limitation if none is available. There is no automatic
  handoff. A registered `reference` names its canonical root, not necessarily the task worktree.
  Paths outside the chosen root require explicit `external_directory` allow. Downgrading to a
  writable build re-enables the legacy path; recheck callers before rolling back.
- `src/host/mcp.ts` registers the remote MCP servers `context7`
  (`mcp.context7.com`, `CONTEXT7_API_KEY` optional) and `grep_app`
  (`mcp.grep.app`, anonymous) through `ctx.mcp.transform`, skipping any name
  the user already defines. The `mcps` option selects them; `[]` disables both.
  Their tools enter Code Mode as `tools.context7["resolve-library-id"]`,
  `tools.context7["query-docs"]` and `tools.grep_app.searchGitHub`; read-only
  specialists may call them. Upstream's
  `websearch` (host has native websearch) and `lsp` are not registered; the
  live prompts use the project's typechecker, linter and tests for diagnostics,
  with caller inspection before structural changes and compile checks for renames.
  Remote servers connect after startup, so the
  system-prompt catalog rendered for the first turn may lag; the runtime
  `search()` catalog is the authority.
- `src/host/permissions.ts` owns six capability profiles and their native delegation contracts:
  orchestrator (sisyphus/hephaestus/atlas), planner (prometheus), worker (junior and all categories),
  delegating-advisor (metis/momus), readonly-specialist (oracle/explore/librarian), media-reader (multimodal-looker).
  Workers deny both `subagent` and `iolaus_flow`; advisors allow native subagents only, with no Flow tools or
  Flow guidance. Readonly specialists deny edit and all delegation; media-reader allows only `read`.
  Shell remains allowed except for planner/media-reader, so read-only shell use remains a prompt contract.
  Host `edit` covers edit/write/patch. All non-media profiles allow read-only `gh` and clone-root access;
  no profile adds a blanket external-directory ask. Plugin tools require an explicit `allow`.
- `src/gh/` registers a read-only `gh` Code Mode namespace when a `gh` binary
  answers `--version` and `gh auth status` shows a login (`IOLAUS_GH_BIN`, then
  PATH, then common prefixes; `gh: false` disables). Twelve tools: searchCode,
  searchRepos, repo, issues, issue, prs, pr, prDiff, clone, log, blame, show.
  Every call is `execFile` with fixed argv and validated inputs (OWNER/REPO,
  ref, hex sha, relative in-repo path), no shell and no `gh api`, so no write
  subcommand is reachable. `clone` is depth-limited into `$TMPDIR/iolaus-gh-*`;
  log/blame/show accept only paths under that root. All tools carry permission
  `gh`; all non-media profiles allow it, plus `external_directory` on raw and realpath
  temp clone roots from `ghCloneDirectoryPatterns()` so native read/grep can read clones on macOS too. gh is for known repositories,
  issues, PRs and history; grep_app remains the wide regex code search.
- `src/verify/` hooks `tool.hook("execute.after")` for `edit`, `write` and
  `patch`. After a completed mutation it runs the project's checkers on the
  changed files and appends only their diagnostics, plus request-narrating
  comments, to the tool result. Checkers come from the global `iolaus.json` `verify`
  section (`checkers[].argv` run via execFile, no shell; `timeoutMs`; `commentPattern`
  or `null`), or, when absent, from project marker files: `tsconfig.json` → `tsc --noEmit`,
  `biome.json` → `biome lint --reporter=github` (else an eslint config →
  `eslint --format json` with `format: "json"`), `pyproject.toml`/`ruff.toml` → `ruff check
  --output-format concise --no-fix`, `Cargo.toml` → `cargo check
  --message-format=short`, `go.mod` → `go vet ./...`. Output is parsed as
  `file(line,col)`, `file:line:col`, `./file:line:col` or GitHub-reporter
  `::error file=…,line=…::msg`; a checker with `format: "json"` is parsed as a
  JSON array (flat, `diagnostics`/`results`, or ESLint per-file groups). `verify: false`
  or `{checkers: [], commentPattern: null}` disables it. A checker that did not get as
  far as locating a problem checked nothing and is reported as `<name>: check failed
  (...)`: it could not start, was killed, printed non-JSON under `format: "json"`, or
  exited non-zero with no located diagnostic. A non-zero exit whose diagnostics are all
  in other files is still a pass for this edit. Hook failures never
  fail the edit. GPT model IDs get `patch` instead of `edit`/`write`; paths are
  taken from `*** Update/Add File:` headers as well as `filePath`/`path`.
  Auto-detected local checks use the nearest checker root within the session and find hoisted
  binaries up to the session root; nested diagnostics use repo-relative paths and package labels.
  Explicit global checker configuration retains the session-root working directory.
- SQLite `session_receipts` and 0-token `claim-receipt` (`src/state/database.ts`,
  `src/dag/receipts.ts`, `src/config/options.ts` `claimReceipt` default `{ mode: "nudge", maxNudges: 1 }`,
  shorthands `false` / `"off"` / `"shadow"` / `"nudge"`, `maxNudges: 1 | 2`):
  prunes rows older than 30 days on open. When not `"off"`, `verify/hook.ts`
  (`edit`/`write`/`patch`/`apply_patch`) and `registerCommandReceiptHook` (`shell`/`bash` single commands
  classified into `test` | `typecheck` | `build` | `lint`) record `mutation`, `verify`,
  and `command` receipts. AST previews and refusals produce no mutation or verify receipts.
  Scheduled `agent` nodes record `receiptWatermark` at start
  (preserved across `continueFrom`) and evaluate receipts at `finish()`: clean if no
  mutations, else checks `unresolvedVerifyIssues` and conservative `detectPassedClaims`
  against `ok = 1` records after `lastMutationID`. `"nudge"` issues `<iolaus-claim-receipt>`
  (`node.claim_nudged`) up to `maxNudges`; `"shadow"` or exhausted budget settles with
  `provenance.receipt` (`status: "unverified"`, `node.claim_unverified`).
- DAG nodes execute through native OpenCode child sessions using the registered
  Iolaus Agent IDs: `sisyphus`, `hephaestus`, `prometheus`,
  `atlas`, the specialists, or a category lane named after the category
  (`quick`, `deep-low`, `deep-high`, `ultrabrain`, `visual-engineering`,
  `artistry`, `writing`, `unspecified-low`, `unspecified-high`), subject to the
  tier rule below. Child sessions do not rely on the host honouring `parentID`
  on creation: the runner stores the child execution ref before prompting it
  and records metadata `iolaus_dag_node`, `iolaus_dag_attempt`,
  `iolaus_dag_run`, so recovery and tier checks work on any host that keeps
  session creation usable. Fresh, reused and continued Flow sessions also stamp tool-agnostic `owner_session_id` for observers, not authorization.
- Agent tiers (`src/roles/tier.ts`). Three top-level workflows, four primaries
  (`PRIMARY_AGENTS`): Sisyphus, Hephaestus, Prometheus → Atlas. Every other
  Iolaus agent and category lane is a shared lower worker. Rule: a primary may
  target lower workers and its own primary (same-primary internal worker), never
  another primary; a session with a lower or foreign-primary Iolaus ancestor may
  target no primary; Atlas is a target only for a top-level Atlas `/start-work`
  create (`authorizedPlan`) or an Atlas session descended from that run's Atlas
  node. `tierSource` derives this from native host session ancestry (`parentID`)
  and DAG metadata matched to a stored execution session ID and run owner, never
  from prompt markers or models; sessions with
  no Iolaus agent in their chain are `native` and unrestricted. One check,
  `tierDenial`, gates both paths: the `execute.before` hook on `subagent` (a
  `sessionID` follow-up checks the stored and supplied agents;
  refusals are `[iolaus tier] ...`), and the controller's `admit` on the
  expanded definition at create, amend, retry, loop growth and every launch
  (owner drift after a gate fails the node; refused growth fails the run). Gates
  are exempt; `judge` nodes are not. The DAG is scheduling, not privilege.
  `/start-work` runs persist `authorizedPlan` and Atlas node fingerprints in
  `dag_authorizations`; `checkAtlas` rejects amended Atlas nodes.
- Lane models come only from global `IOLAUS_HOME/iolaus.json`; unconfigured lanes are not registered.
  Iolaus does not probe provider connectivity or subscriptions. Nodes may inherit their lane model.
- Restart recovery never replays a prompt. It starts once the plugin has finished
  registering (`recoveryReady`, resolved at the end of setup, so settled and launched
  nodes see every hook, tool and RPC). A replacement host scope takes over the canonical
  controller even when the old scope is still finalizing. Recovery uses runs open when the controller was
  built. When a controller starts (plugin
  reload or restart) it reattaches every starting/running node whose child
  session already received its prompt (`runner.reattach`, no new prompt) and
  settles it with that child's own outcome, even one that finished while no
  controller listened, then continues the frontier. A node whose prompt never
  reached a child becomes `interrupted` and needs an explicit retry, which also
  returns blocked dependents to pending. `settle` is once per attempt.
  Observed (native `subagent`) runs recover the same way: a `running` node is
  waited on through its recorded session and settled with that session's
  outcome, so a reload no longer leaves "Subagent calls" running forever.
  `script/qa-dag-recover.mjs` reloads the plugin mid-run in a real TUI.
- Fan-in is an ordinary Agent node binding `inputs: [{node: "*"}]`; every
  upstream result arrives with producer provenance. A session-backed child gets its
  `<iolaus-dag-inputs>` block as session instruction entry `iolaus.dag.inputs`
  (`INPUTS_ENTRY_KEY`), written just before its prompt, so the child's transcript shows
  only the task and the entry survives compaction and same-session continuation. A judge,
  a host without `session.instructions`, or inputs over the host's 256 KiB entry limit
  get the block appended to the prompt instead (`composePrompt`). Conditional routing uses a
  deterministic `when` predicate over settled upstream payloads; a false
  condition marks the node `skipped` without blocking dependents. Human gates
  are `kind: "gate"` nodes that pause the run in `waiting_approval` until
  `approve`/`reject`; only the user decides a gate.
- Routing is fail-closed. `applyDefaultModels` rejects a definition at
  create/amend with `model_unavailable: no configured model for <node> (<lane>)`
  when an agent node names no `model` and its lane resolves to none; no run is
  stored. The scheduler re-scans the frontier after a skip or block settles in
  the same pass, so a node behind a skipped branch is not left pending.
- `src/dag/templates.ts` expands Code Mode `tools.flow.template(input)` into ordinary definitions
  and starts them unless `dryRun: true` requests expansion only. `plan-review`:
  `plan` (prometheus) → `review` (momus judge) → `approve` gate → `execute`
  (default sisyphus). `goal-review`: `work` (default hephaestus) → `review`
  → `accept` gate. `ultrawork` defaults to `tier: "light"` (no `review` or `loop`,
  preserving the optional `accept` gate) and enables review when given `tier: "heavy"`,
  `review: true | "judge" | "agent"`, or `reviewKind`. All templates accept `review: false`
  to omit review and loops (conflicting `review` and `reviewKind` values are rejected),
  `fixSessionReuse` (default `true`), and `reviewSessionMode: "fresh" | "same-session"`
  (default `"same-session"` for ordinary agent reviews, `"fresh"` for high-risk or explicit independent review;
  `"fresh"` sets `sessionFrom: false`). Team reviewers inspect the integration branch/worktree named in the result,
  not assumed project-root diffs. Standard `/start-work` dual-axis reviews remain fresh; combined `--light` reviews
  may infer the terminal ticket of a chain, but not parallel fan-in. Reviewed `plan-review`,
  `goal-review`, and `ultrawork` runs start with one review and carry a `loop` spec
  (`reuseSession: true`, `deltaReview: true`, `stopOnRepeat: true` by default): a FAIL
  appends `plan<n>`/`work<n>` (reusing `previousWork` via `sessionFrom` when `reuseSession !== false`,
  with optional `loop.fixModel`) and a fresh `review<n>` (appending Delta-only re-review
  instructions and `provenance.git` `{ head, dirtyHash }` anchors when `deltaReview !== false`),
  and rewires the tail (gate, executor) to it, up to `iterations` rounds. `MAX_LOOP_ROUNDS = 3`
  caps new/amended loops and template iterations (`iterations: 1` disables auto-growth);
  stored higher caps still grow and retry under their original limit.
  `tools.flow.start` and `tools.flow.amend` expose a typed top-level `loop` schema (compiled `definition.loop`): define round 1 plus the loop,
  never statically pre-unroll review/fix chains with `when`. Round 1 FAIL grows round 2
  automatically. When `stopOnRepeat !== false`, consecutive identical normalized blocker
  signatures (`failureSignature`) stop early as `stopReason: "same_failure_signature"`
  without growing round 3 or invoking a continuation judge (and blanket `retry` without
  `node_id` is refused). Otherwise after round 2 FAIL with rounds left, a lightweight `kind: "judge"`
  (`<review>-judge`, then first free canonical suffix starting at 2) reads upstream
  work/review history and inherits the reviewer's lane/model/fallbacks/attempt cap.
  The tail waits on both the failed review and this judge, with its condition unchanged.
  Only `DECISION: CONTINUE` on the last non-empty line permits the next round; STOP
  wins over CONTINUE and missing/ambiguous tokens fail closed. The next fix receives
  the previous work, review and judge guidance; the tail then follows the new review.
  Continuation judges are not review rounds in the view. If round 3 still fails,
  the judge stops after round 2, or blockers repeat identically, and all nodes
  completed/reused/skipped, `loop.exhausted` then `run.failed` terminate the run with
  `stopReason: max_rounds | judge_stopped | same_failure_signature`.
  Stored higher caps retain their limit, with a continuation judge before each round
  after round 2. One waking failure notice
  tells the owner to stop patching, diagnose non-convergence and rethink with the user,
  not launch another fix loop. Implicit retry refuses exhaustion; explicit node retry
  shrinks stale grown rounds and judges. Retrying a judge keeps it and drops later
  rounds, restoring the tail's dependencies on both the prior review and that judge.
  Actual node failures do not emit `loop.exhausted`.
  Generated reviews (templates, shorthand review and `/start-work`) start with the strict verdict contract.
  Require one standalone final verdict; at most one tools-free formatting call may confirm an explicit
  decision, never choose a missing or ambiguous verdict. `invalid_verdict` fails the node before routing.
  Historical and custom token conditions still match literal tokens on the last nonempty reply line;
  PASS wins if both match there. A loop that could not grow (an empty token or prompt) is refused
  at create/amend, and a loop stored before that check neither throws nor grows.
  The scheduler keeps the released round reading (`review01` counts as a round);
  only the view's round numbers are canonical. The newest review is the one
  furthest downstream in the graph, not the highest suffix or the last in the
  list, so a grown round always supersedes the review it answers; reviews at
  the same depth fall back to the higher round. A grown pair takes the first
  free suffix, never an id a stored node already uses, and `maxRounds` counts
  rounds, not names. `schedule` grows an owed round before advancing the
  frontier and fails the run when that growth is refused, but only for the
  generation the refusal was decided for. Retry of a stored loop that
  validation would now refuse reruns its nodes without shrinking. An agent reviewer that no
  downstream condition tests (hyperplan's, with `gate: false`) carries
  `review: true`, so its verdict still shows without changing how it runs.
  Stored `includes` conditions keep their original meaning.
  `reviewer`, `executor`, `gate: false`, `iterations`
  and `maxAttempts` are overrides. All templates accept `reference`/`directory` run defaults and `baseRef`,
  preserved by planning inheritance; team worktrees branch from that target and retain explicit base pins.
  Templates have no tier exemption: admission
  checks the expanded nodes, overrides included. `ultrawork` fits Sisyphus,
  `goal-review` Hephaestus, `hyperplan` Prometheus; `plan-review` mixes
  Prometheus and Sisyphus, so every Iolaus primary is refused it.
- `src/roles/` owns the four primaries' roles, enforced in code. `tool.hook("execute.before")`
  resolves a policy per call (`guard.ts`): Prometheus is `planner` (writes only
  paths in `guard.ts`'s `plannerWriteGlobs`, shared with native edit rules: active plans, root context/map,
  nested CONTEXT.md, root/nested glossary/map and docs/adr; no shell; only the
  `hyperplan` template), a session a planner started is `planning` (same, plus an early
  veto on legacy codemod write requests; recorded from the `<iolaus-planning>` notice the guard appends
  to its subagent and DAG node prompts), Atlas is `atlas-unbound` (read only) until
  `/start-work` makes it `atlas-orchestrator` (operates the run, changes nothing) or it
  descends from an authorized `/start-work` Atlas node (`atlasPlan`) whose plan still
  validates, which makes it a `worker`; the `<iolaus-plan-ticket>` marker is
  informational only. Other Iolaus lanes are `worker`; the independent-session guard still applies.
  A user-defined `prometheus` may use host-authorized native edits outside planner globs only
  when the local top-level, non-fork session and its distinct agent prompt are confirmed.
  Planning inheritance and writer claims still apply. A native edit without identifiable
  file paths is refused before checking writer claims.
  Refusals are `Tool.Error`s prefixed `[iolaus <policy>]`. Session roles persist in
  `IOLAUS_HOME/iolaus.db`. `session.hook("prompt")` acts on commands only in
  top-level sessions (no `parentID`, no DAG node metadata); in a child, command text is
  plain prompt text. It switches a command's session
  to its owner (`COMMAND_OWNERS`: ultrawork → sisyphus, hyperplan → prometheus,
  goal → hephaestus, start-work → atlas; the model is kept), validates and compiles
  `/start-work <plan>` (`plan.ts`, `startwork.ts`: one Atlas node per ticket in
  `Blocked by` order, `review-standards` and `review-spec` on Momus, `fix` when
  either ends with a FAIL verdict, `accept` gate) and sets Hephaestus goals. The goal loop
  (`goal.ts`, after OMO's goal hook) continues a top-level Hephaestus session from the
  host's `experimental.idle` hook via `session.synthetic`, until `update_goal` complete,
  pausing after 3 tool-less turns or 50 continuations; DAG nodes and subagents never
  loop. No timer drives continuation: the hook runs when the host would
  let the session go idle with nothing pending, and input it admits continues the same
  execution. The loop waits for the session's own running subagent, image, Code Mode,
  and video jobs, plus known non-persistent shells (`iolaus.goal.waiting`), not for descendant jobs.
  The job's live report wakes the owner and the tool calls from before the wait still count. `/goal` takes the
  host's `pause`/`resume`/`clear` words as well as an objective (a resume starts a fresh
  continuation budget). Iolaus's `/goal` replaces the host's `opencode.goal` command of the
  same name (the later registration wins). It operates on Iolaus state, not the host's
  goal store; without Hephaestus in `agents` the host's command is untouched. Clear
  deletes the goal. Only a paused goal can resume. Failed continuation admission pauses
  the goal without spending a round. Keep the full objective and user updates; bound only the previews
  in the state entry and continuation. `get_goal` provides the unabridged goal when a preview omits data.
  `get_goal`/`create_goal`/`update_goal` are denied by name to every Iolaus lane but Hephaestus.
  Keep state and objective previews tool-neutral. Only the capable top-level goal owner gets goal operations;
  Hephaestus, Junior and Atlas share scoped worker calibrations. `script/qa-roles.mjs` is the live QA.
- `ultrawork` and `hyperplan` are DAG modes (`src/prompts/modes/mode-dag.ts`). The
  permitted owner that received `/ultrawork` or `/hyperplan` gets a coordination-only
  mode prompt plus an initial `<iolaus-mode-dag>` block telling it to call Code Mode `tools.flow.template` with the
  matching template and remain available for user interaction (native `flow_inspect` with `wait: true`
  is optional and blocks until terminal state, including across gates); a
  paused gate is the user's decision. The
  `ultrawork` template defaults to `tier: "light"` (`work` + optional `accept` gate, no review/loop);
  passing `tier: "heavy"`, `review`, or `reviewKind` adds a review/fix loop (`work` → `review` → `accept`), and
  worker prompts carry the ultrawork marker plus
  `<iolaus-dag-child>`, which suppresses the DAG block so a child does the work
  instead of spawning another run. The loop is dynamic (`src/dag/loop.ts`): the
  template creates `work` → `review` → `accept` plus a `loop` spec, and when the
  newest review settles with `VERDICT: FAIL` and rounds remain the scheduler
  appends `work<n>` / `review<n>` (event `loop.grown`, generation +1) and
  rewires the tail gate to the newest review. `iterations` is the round cap.
  A loop whose review ends the graph (no tail, e.g. `gate: false`) keeps the run
  open until that round grows, so a rejected review is repaired instead of
  completing the flow. `hyperplan` fans `members` (default the
  four category lanes) through analyse → cross-attack → defend, then Metis
  distills, Prometheus plans, Momus reviews, gate. `opencode run "/<mode> ..."` resolves the command client-side, so
  the command's `execute` (and `iolaus.mode.dispatched`) is not involved; the
  context hook is what makes the mode a DAG.
  `parseUltraworkDirective` in `mode-dag.ts` parses leading options for that hook:
  `ulw heavy <task>` / `ulw --heavy <task>` / `/ulw --heavy <task>` pin heavy;
  `ulw light <task>` / `ulw --light <task>` pin light; `ulw --no-review <task>`
  passes `review: false` even with heavy. `/ultrawork`, `/ultra` and dispatched
  mode markers share the parser. Bare tier words count only first after the prefix
  with remaining task text; repeated tier flags use the last value. Cleaned task
  text is passed verbatim. No flags preserves the existing light-default risk
  classification; scheduled children skip mode injection. `iolaus.mode.rendered`
  records the explicit tier or null. `parseCommand` shares `parseMode` with the rendered request;
  `/ulw plan` selects Hyperplan and bare `ulw-execute` requires a named plan. Missing tasks prompt for input.
- Read [DESIGN.md](DESIGN.md) before changing TUI layouts, review/clock/progress displays, keyboard hints or renderer fallbacks.
  The DAG TUI (`src/tui.tsx`, dialogs in `src/tui/list.tsx` and `src/tui/dialog.tsx`, layout helpers in `src/tui/layout.ts`, shared hooks in
  `src/tui/hooks.ts`) distinguishes scheduled `Flow · <name>` from observed `Calls` batches.
  `dialog.tsx` owns selection, tabs, focus, keymaps and navigation; `dialog-actions.ts` owns action eligibility,
  captured RPC targets and nested-dialog restoration; `flow-graph.tsx` owns graph measurement and reveal;
  `node-details.tsx` owns detail rendering, scroll reset and Markdown resource retirement. Pass reactive accessors and intent callbacks across these modules.
  Group panel commands under native `Iolaus` in the session palette; keep direct command IDs for keybindings. Scheduled child sessions
  use `↳ᶜᵃ³ <title> (<node>)`, or `↳ᶜᵃ³ <run> · <node>` for generic/untitled nodes (just the node after the prefix without a run name).
  `formatFlowSessionTitle` uses the last three hex digits of the run UUID as a visual cue on creation and reuse;
  missing or non-UUID IDs retain `↳ `. Never use the short code for lookup or authorization. Titles have a 72-code-point hard cap: shorten the description before the step, and shorten the ID only if the bare prefix plus ID cannot fit. The shared permission (`iolaus_flow`), RPC id, command ids,
  metadata keys (`iolaus_dag_run/node/attempt`),
  notice metadata (`iolaus_flow_notice`, `iolaus_flow_quiet`), prompt markers (`<iolaus-dag-child>`, `<iolaus-dag-inputs>`), trace events and
  tables keep their `dag` names. Both dialogs cap height via `dialogBodyHeight`
  (~88% of terminal height, at least 3 rows above and below). The host fixes its widest dialog preset at
  116 columns and sets only `width`/`maxWidth` on its dialog box, so `useWideDialog` sets that box's `minWidth`
  to `dialogWidth` (terminal width − 8, up to 200) on mount and clears it on cleanup. The split gives the graph
  ~34% (34–56 columns); a pane too narrow for two cards side by side stacks full-width cards. The graph and sidebar show review state
  and round when known. Node cards scale width via `adaptiveCardWidth`, carry their status in the border title,
  show a model-family icon beside the agent and actionable shortcut badge (`a/r`, `i reply`, `p prompt`), and are joined row to row by fork/join
  connectors (`connector` in `src/tui/view.ts`); task prompts, agent replies, questions and approval requests render through
  the host's `<markdown>` with a `SyntaxStyle` built from the theme, so
  `@opentui/core` is external in the build and resolves to the host's copy.
  The TUI keeps `sidebar.content` and `sidebar.footer` read-only.
  `sidebar.tsx` owns host-flush cards, a full-row local collapse toggle with active-count pill or compact
  running/waiting/history summary, neutral rounded active frames and shared worktree capsules.
  Only intervention/failure borders carry semantic color. Node bodies
  show the first four `orderNodes` entries with surface-composited model icons and a clickable `+N more` remainder.
  A single-line `RECENT` rule leads directly into at most three two-line cards with meaningful Calls titles and fixed compact durations.
  Keep the review next to the kind. Key Recent cards by run ID; `recent-tail.tsx` paints family icons, the opaque spacer and right-aligned progress as a single image. Only hover lifts Recent cards and navigation rows.
  Capsule fills calibrate monotonically darker in light mode and lighter in dark mode. Collapse hides cards and entries without mutating runs. `tests/fixtures/sidebar-render.tsx` covers both themes,
  34/38/44-column plain/tmux/Kitty/Sixel rendering, attention, worktrees, overflow, collapse and navigation.
  Active Team leads the run section, All flows closes it; separate it from Projects and Worktrees per [DESIGN.md](DESIGN.md). `navigation-row.tsx` composites H1 hover, icon,
  label, count, actual host shortcut and chevron together. `keycap-raster.ts` measures the same strips for navigation
  and `keycaps.tsx` hints. Verify pixel geometry separately from tmux fallback and reflow on image errors.
  `run-clock.tsx` keeps the same two cells for the pixel clock and its text fallback.
  ED2 is the neutral hoverable `‹ All flows` capsule in the Flow dialog. `list-chrome.tsx` owns these entries and list leaf views.
  H3 leads the All flows dialog with the F2 raised segmented tray (`All`, `Flows`, `Calls`, each with loaded counts)
  and outer close, followed by a one-row rule. Only partial history shows `loaded/total loaded` beside the tray.
  K1 kind capsules distinguish lavender `◈ Flow` and sage-slate `↳ Calls`; Calls titles summarize the first meaningful task.
  P1 semantic progress capsules use amber for running/host prompts, blue for waiting, soft red for failures and neutral for completion;
  clocks precede progress. Mixed lists show `ACTIVE`/`RECENT` group rows, excluded from keyboard selection.
  Selected rows use a raised background and left accent. S1 subrows show only model-family icons and agent names,
  deduplicated by agent/family, with bounded overflow. Composite icons and capsule caps against the exact selected/unselected row surface.
  Kind/progress badges in the list, sidebar and Composer, and the RunHeader K1 kind badge, use `pixel-capsule.tsx`: opaque 68%-row SDF pills,
  area-sampled offline alpha glyphs and vector icons on resolution-ready Kitty/Sixel, optically centered vertically with integer pill edges and horizontally by ink bounds. Pixel column budgets follow snug glyph
  metrics; image-error fallbacks retain full text widths. Wide-cell pills stay centered and width-capped.
  Capability listeners are renderer-shared; images are resource-context-scoped and retire at idle.
  tmux/plain/JS-native hosts retain text badges; the Composer adds one bottom padding row only without pixel support.
  Arbitrary-text capsules stay text. Regenerate the <15 KB capsule atlas with `script/sync-capsule-glyphs.mjs`.
  The separate shortcut and navigation label masks come from `script/sync-keycap-glyphs.py` and
  `script/sync-navigation-glyphs.py` (offline only; see NOTICE.md for attribution).
  `composer-line.tsx` owns both Composer components; the published `tui` entrypoint exports only `default`.
  `m` or the list's
  last row loads the next older page in place. `<leader>d` opens active or actionable
  details first and otherwise opens the list; the palette can open either.
  Opening a flow without a node starts in graph-only mode; clicking a sidebar node opens directly to its details.
  In the Flow dialog, clicking a card or pressing `Enter`/`Space`/`d` opens node details on demand (`detailLayout`:
  side-by-side right split drawer when `contentWidth >= 92`, full-width detail page with `‹ Graph` below 92); `d`, the `»` icon button,
  or the first `Esc` closes details back to the graph, and a second `Esc` closes the dialog and restores the input
  draft/cursor. `Backspace` or `h` returns from the narrow detail page to the graph, or otherwise back to the list with its
  filter, loaded depth and selection. Target-scoped keymaps own single-letter actions only while focused (`o` opens the
  selected child session, as does `Enter` while details are open; `Space` only opens details. `t` switches between `Result`
  and `Task` tabs, `c` cancels a run after confirmation, `PgUp`/`PgDn`
  scrolls details when open or the graph when closed). Keep the launcher in the `app` slot so it remains mounted when
  the host hides the sidebar. Register reactive keymap layers inside rendered
  components, not plugin setup. Nodes use dependency order in the dialog and
  gates-first ordering in the overview. The Flow dialog top control bar is followed by a one-row full-width rule.
  H2 (`run-header.tsx`) groups kind, non-pending review and title on the left; optional shared location, clock and total progress on the right.
  Narrow headers move metadata below the title. Dialog Calls titles use the first meaningful task,
  with a muted batch-ID suffix at widths >=100 unless already in the title; the sidebar uses meaningful titles and K1/P1 capsules as well.
  Only intervention, failure or abnormal completed-review outcomes get a semantic alert row, without model summaries.
  C2 (`composer-line.tsx`) appears only with active runs and hidden sidebar: status glyph, kind, optional review, bold neutral title,
  optional nonduplicate activity, clock and progress. Calls use meaningful task titles. Running clocks
  omit `running`; waiting/terminal wording remains. Clicking still opens details; no composer shortcut hint.
  C2 shows an unambiguous shared/active agent worktree only at widths >=88 with >=10 spare cells;
  below 60 cells it hides activity and prioritizes glyph, kind, title, progress and clock. Budgets include capsule edges and gaps.
  Calls cards and detail headings
  collapse title-derived slug IDs to `#N Title`. Scheme A pins only the detail title/close row and optional tabs/actions row;
  active tabs use inverted pills and actions use contrast-calibrated tinted chips. Contextual keycaps group hints by action;
  reserve the right edge for the current Escape action and keep gate decisions paired.
  `icon-button.tsx` renders 3x1 anti-aliased rounded SDF pixel buttons: ExternalLink opens the session beside
  PanelRightClose in the Node details title row; Close X dismisses outer Flow/All flows dialogs. Open/collapse hover
  stays neutral; close hover uses the error tint. Once terminal pixel geometry is known, Kitty and Sixel use opaque surface-composited native images,
  pre-acquiring idle/hover leases and retiring them at renderer idle. Until then, in tmux/plain terminals or on image errors,
  use padded `→`/`»`/`✕` text, with a one-cell control gap.
  The tabs/actions row is omitted when neither tabs nor pending actions exist; session navigation stays in the title row
  and the `Enter/o session` footer. All flows filters use inverted active pills with stable padding.
  Idle icon buttons use the raised surface. Indistinguishable raised/dialog tokens get a subtle tint.
  The raised, aligned Key-Value metadata card scrolls with
  Markdown and resets on node/tab changes. Status retains the full execution model; the unified Fallback chain uses short
  model labels with full-ID icons: struck-through failed attempts, active/completed current model (tagged for rescue),
  then pending models. It appears only after model failure/rescue; starting a retry clears stale errors. Session shows
  reuse switches or `fresh (reason)` when reuse falls back. Checks show grouped semantic capsules (soft green passed checks, soft amber checker-named failures/issues or missing claims, with muted `rechecked` only when unverified) using surface-composited pixel icons and tmux fallbacks. Dependencies (`Deps` / `Calls`) hide in split mode and show all nonempty edges on narrow pages, never empty endpoints. Metadata icons composite onto the exact
  raised card backdrop; graph icons retain the dialog backdrop. `model-icon.tsx` shares renderer-owned native images,
  retiring the last cache lease at idle. Pixel icons center a bounded square on an opaque dialog-surface canvas matching
  the resolved 2x1 cell pixel geometry, preventing transparent background holes and aspect distortion.
  Cache keys include family, mode, backdrop and dimensions; capability, resize and frame events refresh geometry.
  Kitty/Sixel capability probes upgrade icons only with finite positive pixel and cell dimensions; unresolved, tmux and text terminals
  use contrast-calibrated one-cell glyphs, never image blocks. Embedded LobeHub MIT PNGs are generated offline with
  `node script/sync-model-icons.mjs`; header summaries remain text-only. Details show the actual execution
  directory (then configured target, run directory, owner directory), with home paths shortened to `~`. Observed children
  capture their session location. Worktree/branch labels come from filesystem Git metadata without subprocesses; cards
  show softened reference capsules, A1-lite worktree capsules (`⎇ branch`) with low-chroma neutral fills and gray text
  (only the branch glyph is slate blue), or muted non-default paths. Text and icons meet AA contrast;
  capsule fills separate from the dialog by at least 1.08:1 (neutral detail capsules: 1.10:1 against the metadata card).
  Two or more agent nodes all marked worktree with identical reference and branch hoist their shared capsules to the
  H2 metadata row, removing the card location row. Gates and judges do not participate; mixed locations
  and single agents retain card capsules. Header capsules truncate to remaining display cells or hide below eight cells
  (also below 72 content cells),
  preserving status/progress and the narrow detail Worktree row. Known modern terminals use
  rounded Powerline caps, updated on capability detection; tmux, screen and unknown terminals use flat padded capsules.
  `CapsuleRow` budgets measured display cells within the card's inner width, preserving short labels and sharing space
  between longer labels; the native renderer matrix in `tests/fixtures/capsule-render.tsx` guards both borders and text.
  Detail Dir stays path-only (with `@repo:` when routed). Wide details omit duplicate worktree rows; narrow pages show
  a neutral Worktree/Branch capsule on the raised metadata surface. Default agent kind, first attempt and empty relationships are hidden.
  `nodeWorktreeProvenance` renders one `Target` row for meaningful `/start-work` plan provenance, otherwise one `Base`
  via `nodeWorktreeBaseLabel` (`ref @ shortOID`), alongside optional `Set`, `VCS`, `Hydrate` rows; ordinary nodes omit them.
  `src/tui/homerepo.tsx` and `src/tui/homerepo-view.ts` provide the on-demand Home Repo Worktrees dialog (`<leader>h` /
  `iolaus.homerepo.show` / `openHomeRepoDialog`) backed by `homeRepo` and `homeRepoUnbind` RPC methods: F2 filter tray
  (`All`, `Warnings`, `Bound`), non-selectable repo dividers, compact worktree and stale-binding rows,
  `r` live refresh, and metadata-only `u` unbinding (never mutating Git or files).
  The Worktrees entry in `list-chrome.tsx` mounts in `sidebar.tsx` only when `state().homeRepo.references > 0`,
  even with zero Flows; both entries hide on local collapse. Single-repo workspaces remain unchanged.
  The on-demand `homerepo/view.ts` projects active sets, positive production drift, home-scoped repo tags, colocated `jj`
  and `wt` readiness (binary + effective mode + `.worktreeinclude`). Normal snapshot/list stay free of Git subprocesses.
  Worktrees uses single-line rows (`@root`, bold production branch) and a fixed right rail: status, ahead and behind
  each start at a shared left edge. `worktreeColumns` budgets the rail, not a separate directory column.
  `worktree-icon.tsx` renders square marks. `worktree-strip.ts` packs status icons and FileDiff pills by ink bounds
  with a half-cell gap. Size the shared rail from the widest filtered group, not the selected row or viewport;
  fall back to individual marks and `±` counts without moving the commit columns.
  Wide controls label the legend and inspector toggle; narrow toolbars use icons. The checked stack means
  Worktrunk readiness, not completed hydration. `worktree-details.tsx` owns the responsive inspector and `?` legend;
  `worktree-detail-view.ts` and `GLOSSARY.md` distinguish local changes, HEAD inclusion, bindings, sets and claims.
  `d` toggles details, `[`/`]` page them, collapsed selection retains the path. Preserve unknown vs zero and preview vs
  verified states. Reuse the status scan for up to 30 file entries and one bounded commit lookup per repo, never in preview.
  `mainOffProd` feeds Warnings even when the root is filtered out. Active sets count as Bound; unbinding does not retire membership.
  `homeRepoChanged` follows sync, RPC unbind and tool mutations (including partial failures), not dry-run cleanup.
  `tests/fixtures/homerepo-dialog-render.tsx` and `script/qa-tui-homerepo.mjs` verify dark/light rendering, contrast,
  overflow, keymaps, unbinding and provenance.
  RPC updates refresh the view and notify waiting gates without
  opening dialogs or stealing input. `script/qa-tui.mjs` and `script/qa-tui-responsive.mjs` drive real TUI typing,
  cursor restoration, mouse/keyboard/palette entry, breathing margins, on-demand split/page details, Markdown rendering, narrow layout and actions.
  The `snapshot` RPC reads the newest 50 runs plus an optional owned `runID`.
  The lightweight `list` RPC reads 200 at a time, newest first, with a keyset
  cursor `{updatedAt, runID}` returned as `nextCursor` when an older page exists.
  Both return the session's full project-scoped `total`. RPC output omits
  undefined fields (host validates JSON before the schema).
  Graph reveal tracks only selection, content width, measured graph width, terminal height and detail visibility.
  Content-height remeasurement does not restart it; manual scrolling is retained. Keep `FlowGraph` mounted while
  its narrow-page scrollbox is hidden. `tests/tui-dialog-modules.test.ts` exercises these triggers and action capture/restoration.
  Do not claim a feature as
  implemented until its runtime QA evidence exists under `.iolaus/evidence/`.

## Verification

For GUI changes, run `node script/qa-desktop.mjs --web` after building (OpenCode 2.6.6+, Desktop, agent-browser and an English Web UI). It checks inline file delivery and revision caching, renders those files via Desktop `--plugin-dir`, then tests actual package discovery in an isolated Web session. The Desktop driver alone does not verify remote discovery. Keep RPC, event, cached detail and approval targets scoped by server, directory and session.

For host updates, `qa-flow-communication.mjs` restarts only its own isolated service to check quiet notices and pending gates. `qa-owner-rescue.mjs` checks the host's two empty-stop continuations before lane fallback. Pass each script a fresh `.iolaus/evidence/<topic>/<case>` directory with the topic directory already created.

Use Bun: `bun install --frozen-lockfile`, `bun run typecheck`, `bun run check:package`, `bun test`, then `bun pm pack --dry-run`. Verify routing, registration, native contracts and release integrity, not authored prose wording/order/length. For release sign-off, unpack a real `bun pm pack` tarball outside the repository and import `dist/prompts.js` without workspace packages or `node_modules`; remove the tarball and temporary directory afterwards.

Runtime changes require real OpenCode sessions in isolated HOME/XDG sandboxes against the final build. Retain compact receipts under `.iolaus/evidence/`: host version, build hashes, commands, positive/negative verdicts, isolation and process cleanup. The final refactor index is `.iolaus/evidence/modular-refactor/README.md`; older directories retain historical host behavior. Use `qa-live.mjs`, `qa-prompt-lanes.mjs --compact`, `qa-roles.mjs`, both TUI drivers, and the communication, steering, recovery, rescue and subagent-batch drivers for full sign-off. Report failures explicitly; stop only QA-owned processes and preserve unrelated user sessions.

Deliver changes through task-owned worktrees and pull requests. Preserve user changes and merge using merge commits after the relevant checks pass.
