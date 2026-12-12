# Home Repo

Bootstrap or audit an independent Git repository for cross-repo navigation,
`AGENTS.md`, OpenCode local `references`, shared docs, and cross-repo skills.
Stay read-only until the user approves the full plan in Step 3. Gather facts
from disk and Git; bring the user decisions, not discovery chores. For wide
scans, use parallel read-only `explore` subagents when delegation is available.
Present decisions in numbered rounds with a recommended default so "yes"
accepts it. Defer questions whose answers depend on an earlier decision.
Never read `.env` or secret files or collect credentials or connection strings.

## Step 1: Inventory and Choose the Boundary

Inspect candidate directories, sizes, `git status`, `git remote -v`,
`git worktree list`, and existing `AGENTS.md`, `CLAUDE.md`, and `README.md`.
Record each repo's real path, origin, non-origin remotes, worktree layout,
and instruction files. Flag misnamed remotes pointing at another repo and
auth-gated corporate hosts such as Codeup; "clone if missing" is not a
working onboarding plan without verified access. Redact credentials in remote URLs.
For each Core candidate, audit the main checkout's branch and cleanliness:
is it clean on its default release branch (`<prod>`, such as `main`/`master`),
parked on a feature branch, at detached HEAD, or a dirty working tree?
Inventory scattered worktrees outside `*-wt/` containers and flag `prunable`
or stale `detached HEAD` entries. Local `references` resolve directly to their
configured paths; by default `worktree: true` and `/start-work --worktree` cut new
branches from that checkout's `HEAD`, not automatically from `origin/<prod>`.
Dirty changes are not carried into a new worktree. Surface off-baseline or dirty
main checkouts in Round 1: propose normalizing clean base checkouts or isolating
active WIP, without silently moving/deleting worktrees or discarding changes.
Identify frontend/UI repos (web, React, Next, Vue, Vite, Expo, desktop UI).
Record existing `DESIGN.md`, `PRODUCT.md`, and shared design-system repos
so later design setup builds on the project's established direction.
Identify PostgreSQL-backed repos through migration/ORM folders (Prisma,
Drizzle, Alembic, Flyway, Liquibase, SQL migrations), container/infra Postgres
definitions, `DATABASE.md`, `SCHEMA.md`, `docs/database/`, and existing host
or repo-level database MCP configs. Record PostgreSQL versions and non-sensitive
structure only; inspect MCP names and capabilities without exposing secrets.

**Location and anti-pollution.** Keep `AGENTS.md`, `CLAUDE.md`, `opencode.json`,
and `.agents/` out of a multi-repo umbrella such as `Workspace/`. OpenCode
discovers ancestor guidance through `$HOME` (config and skill discovery may
reach the filesystem root), so umbrella instructions contaminate single-repo
sessions below it. A non-Git umbrella also loses `/undo` snapshots, worktree
routing, and clean search boundaries. Choose a standalone Git repo inside a
clean umbrella (`<workspace>/home` or preferably `<workspace>/<domain>-home`)
or beside it. Inspect ancestors through `$HOME` for conflicting guidance,
config (including JSONC and `.opencode` config), and `.agents` before creation.
Distinguish intentional global skills from stray umbrella-level configuration;
surface conflicts for a decision rather than deleting or moving them silently.

**Three tiers and progressive disclosure.** Classify every candidate:

- Core: keep roughly 8-12 active repos at most. Register each in both
  `opencode.json` local `references` and grouped `AGENTS.md` tables. Prefer
  relative paths (`../service`) and concise descriptions saying what to read
  first. Iolaus Flow routing and `/start-work` Repo aliases require local
  references, not Git-source references.
- Secondary: omit from default `references`; inventory in
  `docs/repos-secondary.md`, reached by one pointer line in `AGENTS.md`.
- Excluded: explicitly list legacy/migrated repos, backups, huge data folders,
  and unselected `*-wt/` containers in `AGENTS.md`; searching or modifying
  them requires a specific user request.

**Memory disambiguation.** If `~/.claude-mem/settings.json` exists, inspect
only the project naming settings. In default `path` mode a generic basename
(`home`, `workspace`, `hub`) can collide with another project. Recommend a
distinctive `<domain>-home` directory, or an approved targeted entry in
`CLAUDE_MEM_PROJECT_ENVIRONMENTS`:

```json
{ "name": "<domain>-home", "patterns": ["~/<relative-path>/**"] }
```

Preserve other entries and settings. Do not flip
`CLAUDE_MEM_PROJECT_NAME_SOURCE` to `"git-remote"` on an existing database
with path-named history: it splits existing project views/sidebars, breaks
on remote renames or organization migrations, and is cached per Worker
process until restart. Iolaus stores no cross-session memory itself.

**Round 1 decisions:** target path/name, personal versus team use, and
Core/Secondary/Excluded membership, plus main-checkout baseline and active WIP
handling. Done when every candidate has a verified identity and tier, Core
baseline/worktree findings and ancestor conflicts are resolved in the proposal,
and the user has chosen these boundaries. No files have changed.

## Step 2: Reusable Guidance, Frontend Design, and PostgreSQL DBA Capabilities

Inspect existing skills, `AGENTS.md`/`CLAUDE.md`, and shared docs in selected
repos and user-level folders. Bucket each artifact as shared, duplicate,
repo-specific, or globally coupled. Keep repo-specific instructions at their
source and link them instead of caching their contents.

Use `.agents/skills/<skill-name>/SKILL.md` for shared cross-repo skills:
OpenCode, Claude Code, and Codex recognize this convention. Use plural
`.agents`, not `.agent` or harness-specific `.opencode/skills/`.
Before any copy or move, inspect the entire skill for relative sibling links
(for example `../lark-shared/SKILL.md`) and duplicate IDs across discovery
roots. Leave globally coupled skills in place and point to them; copying a
single skill can break its links or shadow the global definition.
Verified cross-repo children can load Home skills by ID unless `homeRepo.inheritSkills`
is off. Test from a dispatched child, not a standalone checkout session. Existing
target IDs win, and loading a skill does not grant file access to its scripts.

**Worktree Governance & Tooling.** When Core/Secondary repos have active `*-wt/`
worktrees, prefer Iolaus's native Code Mode `tools.homerepo.status`,
`tools.homerepo.resolve`, `tools.homerepo.create`, `tools.homerepo.bind`, and
`tools.homerepo.unbind` when available. Repository identities, bindings and
creation receipts live in `IOLAUS_HOME/iolaus.db`, replacing ad-hoc local Markdown
ledgers. Optional per-repository policy lives in global `IOLAUS_HOME/iolaus.json`
under `homeRepo.homes[]`; edit it only with explicit user approval. Each home has
an absolute `root` and optional `repositories: [{ path, prodBranch?, integrationBranch?, containerDir?, guardIntegrationAncestry? }]`.
Repository `path` and `containerDir` may be absolute or relative to `root`.
For a cross-repo task, `tools.homerepo.create_set({ task, branch, tag, includeDependents: true })`
selects repositories by configured `tags` and follows reverse `dependsOn` edges (aliases or paths).
Each member stays under its own `containerDir`. Use the returned `flowTargets` as node targets;
Flow cards retain each reference and the header/sidebar identify the shared set.
Audit with `status({ includeHealth: true, tag })`. Preview all members with `remove({ task, dryRun: true })`.
If creation rolls back, inspect any reported `unresolved` paths before retrying.
Optional `homeRepo.worktrunk` defaults to `copy-ignored` with `--require-include`:
only `.worktreeinclude`-selected ignored files copy into freshly created worktrees.
Git and `iolaus.db` remain authoritative; missing `wt` or hydration failures are non-fatal.
Use `false`/`"off"` to disable, or `"hooks"` to also run approval-respecting startup hooks
(never auto-approve). Object settings are `{ mode?, requireInclude?, timeoutMs? }`;
per-repository `worktrunk: false | "off" | "copy-ignored" | "hooks"` overrides the mode.
`homerepo.create({ ..., hydrate: false })` skips acceleration for one creation.
Flow details show pinned `Base` and meaningful `Hydrate` metadata, hiding no-op copies.
For cleanup approval, preview one checkout with `tools.homerepo.remove({ ..., dryRun: true })`
or a batch with `tools.homerepo.prune` (preview by default). Report checkout and branch outcomes
separately: safe removal keeps an unmerged branch unless its tip is reachable on live origin.
Batch removal of merged worktrees is opt-in with a 24-hour age floor by default. Leave colocated
`.jj` workspaces to Jujutsu; Git worktree creation and cleanup are disabled there.
Optionally propose Home Repo `scripts/`, a project-local `<home>/.agents/skills/`
workflow after checking duplicate IDs, or a manual CLI fallback. Tooling should
audit main-checkout baselines and, after fetching `origin`, create task worktrees
from `origin/<prod>` instead of local `HEAD`. Keep human intent in
`.iolaus/plans/<plan>/spec.md`; bindings alone do not override execution targets.
Mutations require a permitted non-Flow implementation session: planning sessions,
unbound/orchestrating Atlas, and scheduled Flow children cannot create or bind.
Propose only here; apply tooling and worktree changes only after Step 3 approval.

**Frontend & Design Bootstrap.** Only when Core/Secondary includes frontend/UI
repos, audit installed frontend/design skills in `~/.agents/skills`,
`~/.claude/skills`, `~/.config/opencode/skills`, and repo `.agents/skills`.
Check duplicate IDs before proposing this opt-in setup; reuse installed equivalents.

- **Design baseline:** keep project-specific visual rules in the Home Repo's
  `DESIGN.md` or `docs/design/DESIGN.md`, linked from `AGENTS.md`. Extract the
  baseline from an existing frontend repo, or seed it from a design reference
  such as a `DESIGN.md` template. Customize for the project's brand, product,
  and existing design system rather than copying a template verbatim.
- **External skills:** recommend a curated subset of `emilkowalski/skills`:
  `emil-design-eng`, `animate`, `prototype`, `mobile-native`, `break-ui`,
  `fix-layout-shift`, and `learn-taste`, selecting only capabilities needed.
  Example core command: `npx skills@latest add emilkowalski/skills --skill emil-design-eng animate break-ui --agent opencode`.
- **Personal Home Repo (default):** recommend general frontend skills globally
  in `~/.agents/skills/`; add `--global` to the selected install command.
  They then work in Home Repo sessions, standalone single-repo sessions, and
  cross-repo Flow runs targeting sibling `reference` repos. A sibling
  Home Repo's `.agents/skills/` is not discovered from sibling repos.
- **Team-shared Home Repo:** offer versioned `<home>/.agents/skills/`; run the
  selected command from `<home>` without `--global`. Single-repo sessions
  outside the Home Repo do not inherit sibling `.agents/skills/` unless those
  skills are also installed globally or in the frontend repo. Record this limit.

**PostgreSQL & DBA Bootstrap.** Only when Core/Secondary includes PostgreSQL-backed
repos, audit installed PostgreSQL/DBA skills in `~/.agents/skills`,
`~/.claude/skills`, `~/.config/opencode/skills`, and repo `.agents/skills`.
Check duplicate IDs before proposing this opt-in setup; reuse installed equivalents.

- **DBA baseline:** keep project-specific PostgreSQL rules in the Home Repo's
  `DATABASE.md` or `docs/database/DATABASE.md`, linked from `AGENTS.md`.
  Record target PostgreSQL versions, migration tool, zero-downtime DDL rules,
  lock/never-generate guardrails, environment boundaries (local/staging/prod),
  and any configured read-only database MCP name. Keep credentials and
  connection strings out of the Home Repo.
- **External skills:** recommend a curated subset of `postgres-ai/postgresai`:
  `postgres-migrations`, `postgres-query-tuning`, `postgres-schema-design`,
  and `postgres-operations`. Add `postgres-testing` only for pre-deploy lock/plan
  verification on clones or test DBs. Exclude the `postgresai` platform skill
  and `postgres-hacking`; avoid `npx pgai skills`, which bundles `postgresai`.
- **Home Repo only (default):** install into `<home>/.agents/skills/` by running
  this command from `<home>` without `--global`:
  `npx skills@latest add postgres-ai/postgresai --skill postgres-migrations postgres-query-tuning postgres-schema-design postgres-operations --agent opencode`.
  Record in the proposal that standalone single-repo sessions outside the Home
  Repo do not automatically discover a sibling Home Repo's `.agents/skills/`.
  Install globally only if the user explicitly asks.
- **Read-only MCP:** reuse an existing host/user database MCP with read-only
  access. If none exists and live schema/`EXPLAIN` inspection is needed, propose
  a read-only MCP such as `bytebase/dbhub`, with database-side least-privilege
  read-only credentials, statement timeouts, and row limits. Never auto-approve
  write tools or store credentials in the Home Repo. Iolaus's `referenceMcp`
  defaults to `"remote-only"`: local MCP servers in sibling references are not
  auto-executed.

Done when every proposed reuse has a source, destination or retained-global
pointer, dependency/link check, and duplicate-ID decision. Ask a later numbered
round only for unresolved choices that affect the plan.

## Step 3: Present the Complete Plan and Wait

Show the proposed file tree, local `references` entries, `AGENTS.md` outline,
skill migration table, and optional memory-scoping snippet. For an audit,
show the minimal delta and preserve existing user-owned content.
If frontend repos were found and the user opted into design setup, include
the `DESIGN.md` target path, exact skill install commands and destinations,
and an `AGENTS.md` frontend pointer: read the Home Repo design baseline and
use the installed design, motion, and QA skills. Make the path resolvable
from each intended working directory, including sibling reference repos.
Never install global skills or modify `~/.agents/skills/` without explicit
approval in this step; opting into the proposal alone is not install approval.
If PostgreSQL repos were found and the user opted into DBA setup, include the
`DATABASE.md` target path, exact skill install command and `<home>/.agents/skills/`
destination, and read-only MCP choice/guardrails without altering global
`referenceMcp` or writing credentials. Include an `AGENTS.md` PostgreSQL pointer:
read the Home Repo `DATABASE.md` baseline, apply installed `postgres-*` skills
for migrations/queries/schema/ops, and inspect live schemas/`EXPLAIN` via read-only
MCP before proposing changes. Keep the baseline path resolvable from each intended
working directory; if live inspection is unavailable, report that boundary.

The `AGENTS.md` outline must include the tiers/exclusions and a dual-track
workflow: start in Home Repo for cross-repo planning (Prometheus `/hyperplan`),
multi-repo `/start-work` tickets with `**Repo:** <alias>`, cross-repo
Flow authoring via Code Mode `tools.flow.start` / `tools.flow.template` / `tools.flow.amend`,
runtime inspection and operations via native `flow_inspect` / `flow_control`,
protocol alignment, multi-repo PR/release checks, and
cross-service debugging. Start in an individual repo or feature worktree
for single-repo features and tests.

Include these worktree rules in the `AGENTS.md` outline:

- **Clean-Reference Rule:** keep `references` main checkouts on clean default
  release branches as read-only base anchors. Route implementation into `*-wt/`
  task worktrees rather than editing a shared/dirty main checkout.
- **Worktree Resolution Order:** first use `tools.homerepo.status` and
  `tools.homerepo.resolve` when available to resolve live worktrees and bindings,
  alongside plan context; otherwise use `git -C <ref-path> worktree list`.
  If none exists, fetch `origin` and use `tools.homerepo.create` with the intended
  `baseRef` (or manual CLI fallback) to branch from `origin/<prod>` or an explicitly
  approved integration line into `<repo>-wt/<topic>`. Use `tools.homerepo.bind`
  to record the task's checkout in `iolaus.db`; preserve active WIP and leave
  cleanup for approval. Explicit Flow targets and ticket selectors still govern routing.

Include Iolaus entry points: for an existing task worktree, pass BOTH
`reference: "<alias>"` and `directory: "<abs-worktree-path>"` on the Flow target,
omitting `worktree: true`. For a fresh branch with `worktree: true` (including
`team`), set `baseRef` to the intended local ref, such as `origin/main`, or,
if omitted, verify the effective base directory's `HEAD` matches the intended
base branch. Include Prometheus `GLOSSARY.md`/`GLOSSARY-MAP.md`; for `/start-work`,
document target worktrees and base branches in `.iolaus/plans/<plan>/spec.md`.
The spec records intent, not a routing override: ticket selectors enforce checkout
routing. Optional `**Worktree:** branch:<name> | path:<abs>` borrows an existing
clean linked worktree, never removed on `--ship`. Alternatively, `**Base ref:** <ref>`
or `--base-ref <ref>` (single-repository plans only) creates a worktree from a
locally resolved pinned base. Worktree and base selectors are mutually exclusive
per repository; its other tickets inherit the target. Without a selector,
`/start-work --worktree` cuts from each reference checkout's `HEAD`, so verify
those bases before launch. For external `**Repo:**` deliveries needing isolation, pass `--worktree` (or
`--make-pr`/`--ship`, which imply it); keep these flags and `--parallel` as
explicit user choices. `--ship` removes created worktrees only and preserves
borrowed checkouts. Reference MCP attachment defaults to
`referenceMcp: "remote-only"` in `~/.iolaus/iolaus.json`; any change to this
global setting needs separate approval.

Done only when the user explicitly approves the full plan, before installing
skills, modifying `opencode.json`/MCP config, or writing files, including any
global settings edits or skill moves. Earlier choices are not write approval.
Respect the current agent's permissions; approval does not grant a planner
implementation privileges.

## Step 4: Apply and Verify

Apply only the approved delta. For a new Home Repo, run `git init -b main`
inside the chosen directory, then write `.gitignore`, `opencode.json`,
`AGENTS.md`, `docs/README.md`, optional `docs/repos-secondary.md`, and
`.agents/skills/.gitkeep`. Add approved shared skills and, only if separately
approved, the targeted claude-mem settings entry. Keep secrets, generated
artifacts, and local runtime state out of Git; retain shared docs and skills.
Apply only approved design additions: create or link `DESIGN.md`, run the
approved skill installs, and add the `AGENTS.md` design baseline pointer.
Verify the baseline and skill paths resolve from the intended sessions and
that no duplicate skill IDs were introduced across the audited roots.
Apply only approved DBA additions: create or link `DATABASE.md`, run the
approved skill install inside `<home>` without modifying global skill roots,
and add the `AGENTS.md` PostgreSQL pointer. Verify baseline and skill paths
resolve, no duplicate skill IDs exist across the audited roots, and no `.env`,
credentials, or database connection strings were introduced into the Home Repo.

Validate JSON with `jq .`, verify every local reference path exists relative
to the Home Repo, and recheck skill links and duplicate IDs. Confirm the
umbrella parent remains clean of newly introduced guidance/config/skills,
and inspect `git status` in every touched repo. Report created/changed files,
validation results, retained-global skills, exclusions, and how to enter
each workflow. Alongside `git status`, report baseline/worktree audit findings:
flag every Core `reference` main checkout still dirty, detached, or off its
default release branch, plus `prunable`, `detached HEAD`, or out-of-container
worktrees left for user cleanup. Do not silently move, delete, or prune them.
Done when the approved tree and routing resolve on disk and
all checks pass. Leave changes uncommitted; commit or push only when asked.
