# Home Repo

Initialize, audit, or upgrade a standalone Git Home Repo coordinating multiple local repositories via OpenCode `references`, `AGENTS.md`, shared skills, and Iolaus native worktree governance.

## Modes & Guardrails

Attach manually (`@homerepo`) with natural language or an intent cue (`@homerepo init`, `@homerepo audit`, `@homerepo upgrade` — intent cues, not parser subcommands):

- **`audit` (read-only):** Default on an existing Home Repo, and always read-only when explicitly requested even if no Home Repo exists yet. Finish Step 1, present findings and recommendations, then stop — no `init` jump, no file writes, no `git fetch`, no `remove` previews (which may query live `origin`).
- **`init` (new Home Repo):** Run Step 1, confirm numbered rounds with recommended defaults ("yes" accepts), show the full plan (Step 3), wait for explicit approval, then apply and verify (Step 4).
- **`upgrade` (existing Home Repo):** Run Step 1, compute a minimal delta preserving existing conventions, stop if already current, ask only about unresolved choices (skip settled Round 1 basics), wait for approval, then apply and verify.

**Guardrails (all modes):**
- Stay read-only until explicit Step 3 approval; earlier choices are not write approval.
- Obtain **separate explicit approval** for: (1) global config (`IOLAUS_HOME/iolaus.json` per `<iolaus-home>`, `~/.claude-mem/settings.json`, `~/.config/opencode/`), (2) skill installs/moves (especially `~/.agents/skills/`), (3) destructive cleanup (`dryRun: false`, `force: true`, `branchPolicy: "force"`), and (4) commits, pushes, or `--make-pr`/`--ship`.
- Respect caller permissions and role guards: approval never grants `planner`, `planning`, `atlas-unbound`, or `atlas-orchestrator` mutation rights.
- Never read `.env`/secrets, store credentials/connection strings, or silently move/delete/prune worktrees or discard WIP. Redact credentials in remote URLs.
- Use parallel read-only `explore` subagents for wide scans when delegation is available; defer dependent questions.

---

## Step 1: Inspect Facts & Audit

Gather facts without fetching remotes. Skip deep-scanning obvious Excluded dirs (backups, huge data folders, legacy archives, unselected `*-wt/` containers); report uninspected states as unknown, never clean.

### 1.1 Native Health & Fallback
On an existing Home Repo, paginate `tools.homerepo.status` (keep filters identical across cursors; pages are live observations, not frozen snapshots):

```javascript
let cursor
const items = []
do {
  const page = await tools.homerepo.status({ includeHealth: true, limit: 50, ...(cursor ? { cursor } : {}) })
  if (!page.ok) return { complete: false, error: page.error, items }
  items.push(...page.items)
  cursor = page.nextCursor
} while (cursor)
return { complete: true, items }
```

`includeHealth: true` adds production drift, dirty counts, and Worktrunk readiness; `dirtyOnly: true` filters dirty checkouts only and omits baseline/Worktrunk health unless `includeHealth: true` is also set. Inspect `binding` records for `stale: true` and active `worktree_set` records.

If `tools.homerepo` is disabled (`homeRepo: false`), unavailable, or returns `complete: false` (e.g. `REFERENCES_UNAVAILABLE`), fall back to `opencode.json(c)` / `.opencode/opencode.json(c)` plus `git -C <path> worktree list --porcelain` and `git -C <path> status --porcelain`. Report unavailable fields explicitly — never treat unknown as `0`.

### 1.2 References, Git, Skills & Domain Audit
- **References & policy:** verify every local `reference` alias in `opencode.json(c)` resolves on disk (flag broken paths or Git-source references used for execution); inspect `<home>/iolaus.json` (must be a regular, non-linked JSON file — no symlinks or hard links — at the Home root, never `.iolaus/iolaus.json`, never imported from ancestors or target repos) and confirm every repository alias maps to a live local reference; inspect only `homeRepo`/`referenceMcp` in global `IOLAUS_HOME/iolaus.json` (from `<iolaus-home>`, default `~/.iolaus/iolaus.json`), read-only, noting whether it is a symlink for later backup/preservation. Flag invalid or linked `<home>/iolaus.json` (blocks affected governance with no fallback), coexistence with legacy global `homeRepo.homes[].repositories` (local replaces the whole list and warns), local `baseline`/`syncLocal` requests lacking a global authorization ceiling, misplaced `.iolaus/iolaus.json`, or legacy global `repositories` eligible for migration.
- **Repos & baselines:** for inspected candidates, record real path, size, remotes (sanitize URLs; never print credentials), `git worktree list`, `git status`, and `AGENTS.md`/`CLAUDE.md`/`README.md`. Flag misnamed remotes, auth-gated hosts (e.g. Codeup — no "clone if missing" without verified access), off-`<prod>`/detached/dirty Core `@root`, out-of-container/`prunable`/`locked`/`detached HEAD` worktrees, and colocated `.jj` workspaces.
- **Skills & links:** audit `~/.agents/skills`, `~/.claude/skills`, `~/.config/opencode/skills`, `<home>/.{agents,opencode,claude}/skills`, and inspected repo `.agents/skills` for duplicate/shadowing IDs and broken relative sibling links (e.g. `../lark-shared/SKILL.md`). Respect pre-existing user overrides; report collisions instead of removing them.
- **Domain signals:** detect frontend/UI repos (web, React, Next, Vue, Vite, Expo, desktop UI + `DESIGN.md`/`PRODUCT.md`/design systems) and PostgreSQL repos (Prisma, Drizzle, Alembic, Flyway, Liquibase, SQL migrations, Postgres infra defs, `DATABASE.md`/`SCHEMA.md`/`docs/database/`, existing DB MCPs — versions and non-sensitive structure only).

### 1.3 Anti-Pollution, Tiers & Memory Isolation
- **Clean umbrella:** keep `AGENTS.md`, `CLAUDE.md`, `opencode.json(c)`, `.opencode/`, and `.agents/` out of a shared umbrella (e.g. `Workspace/`), and keep `iolaus.json` at the Home Repo root only (Iolaus never imports `iolaus.json` from ancestors or target repos). OpenCode walks ancestors through `$HOME` for guidance and to filesystem root for config/skills, contaminating standalone single-repo sessions; non-Git umbrellas also lose `/undo` snapshots. Place Home Repo as a standalone Git repo inside a clean umbrella (`<workspace>/<domain>-home`, preferred over generic `home`) or beside it. Audit ancestors through `$HOME`; distinguish intentional global skills from stray umbrella files and surface conflicts.
- **Three tiers:**
  - **Core** (~8–12 active repos max): register in `opencode.json` local `references` (relative `path: "../service"` + concise read-first `description`) and grouped `AGENTS.md` tables. Flow and `/start-work` `**Repo:**` require local references, never Git-source references.
  - **Secondary:** omit from `references`; list in `docs/repos-secondary.md` behind one `AGENTS.md` pointer.
  - **Excluded:** list legacy repos, backups, large data dirs, and unselected `*-wt/` containers in `AGENTS.md`; inspect/edit only on explicit request.
- **Memory (`claude-mem`):** Iolaus owns no cross-session memory. If `~/.claude-mem/settings.json` exists, inspect project-naming settings only. Generic basenames (`home`, `workspace`, `hub`) collide in `path` mode; prefer `<domain>-home` or a separately approved `CLAUDE_MEM_PROJECT_ENVIRONMENTS` entry preserving existing entries: `{ "name": "<domain>-home", "patterns": ["~/<relative-path>/**"] }`. Never flip `CLAUDE_MEM_PROJECT_NAME_SOURCE` to `"git-remote"` on an existing path-named DB (splits views/sidebars, breaks on remote/org renames, cached per Worker until restart).

### 1.4 Optional knowledge workspace
<plan-location>

Report the active root in workspace audits. For an opted-in workspace, preview `iolaus-workspace plans visible` to expose the original specs and tickets in Obsidian or `plans hidden` to return to editor-only plans. Include skipped files, Git/sync exposure, backup and navigation changes in Step 3. Only migrate after explicit approval with active planning and delivery stopped; follow `@wiki` to verify. Do not create tasks to expose specs.

Inspect `Workspace.md`, `Home.md`, `views/*.base`, `.opencode/commands/`, `.agents/skills/` and existing vault boundaries. In an opted-in workspace include read-only `wiki lint`, `todo drift` and `tasknotes-views` findings when available. Check existing `TaskNotes/Views` files even if plugin settings look correct. Report missing or unrecognized views separately. Never initialize, install plugins or repair files during audit.

**Step 1 exit:**
- **`audit`:** report reference reachability, health/stale bindings, policy gaps (Section 2.1), skill/link collisions, ancestor conflicts, and baseline/worktree findings — then **stop**.
- **`init`:** confirm Round 1 boundaries (path/name, personal vs team, tiers, `@root`/WIP handling).
- **`upgrade`:** proceed to Step 2 unless a Round 1 boundary is genuinely unresolved.

---

## Step 2: Governance, Skills & Optional Baselines (`init` / `upgrade`)

For existing knowledge workspaces include `wiki health`. Reuse `docs/knowledge-domains.md` for new `wiki/<domain-id>/` topics. Separate reusable `resources/`, `.iolaus/evidence/` and ignored `.iolaus/scratch/` from work and knowledge. Report stray files without moving them.

### 2.1 Native Governance & Policy Matrix
Runtime state lives in `IOLAUS_HOME/iolaus.db`, replacing Markdown ledgers. Put repository governance policy in a regular, non-linked **`<home>/iolaus.json`** (no symlinks or hard links) at the Home Repo root (never under `.iolaus/`, never imported from ancestors or target repos, and never granting global fields such as `models`, `verify`, `referenceMcp`, or `mcps`):

| Observed State | Recommended Policy (`<home>/iolaus.json`) |
| --- | --- |
| No `origin/HEAD`, or both `origin/main` & `origin/master` | Set `prodBranch` (short name, e.g. `"main"`, no `origin/`). |
| Shared integration branch (`dev`); features cut from prod | Set `integrationBranch: "origin/dev"` + `guardIntegrationAncestry: true` (selected base must be a prod ancestor). |
| Worktrees outside `<repo>-wt/` | Normalize to `<repo>-wt` or set a relative `containerDir`. |
| Coupled repos (`web` depends on `api`) | Set `tags` (≤16) + `dependsOn` (≤32 live reference aliases only) for reverse `create_set` expansion. |
| Fresh worktrees need non-secret ignored caches | Add `.worktreeinclude`; global `worktrunk` ceiling defaults to `copy-ignored` (`requireInclude: true`, `timeoutMs: 60000`). Per-repo `worktrunk` allows only `false`/`"off"` or the global mode. Opt into global `"hooks"` only if approved — never auto-approve hooks (`--yes`). |
| Require verified remote production head before worktree creation | Request `baseline` locally (`true` or `{ "syncLocal": { ... } }`) and authorize a global ceiling (prefer a scoped root-only grant in `IOLAUS_HOME/iolaus.json`). |
| Colocated `.jj` workspace | Leave creation/cleanup to Jujutsu (`tools.homerepo` disables both). |
| Markdown worktree ledger | Use `tools.homerepo.*` (backed by `iolaus.db`); keep intent in `<plans>/<plan>/spec.md`. |

**Preferred Home-local `<home>/iolaus.json`** (strict shape; keys under `repositories` target live local OpenCode `references` aliases — no `path` field, `dependsOn` aliases only, relative `containerDir`; local `inheritSkills` can only restrict to `false`; local `baseline` defaults off):

```json
{
  "homeRepo": {
    "repositories": {
      "api": { "prodBranch": "main", "integrationBranch": "origin/dev", "guardIntegrationAncestry": true, "containerDir": "../api-wt", "worktrunk": "copy-ignored", "tags": ["core"] },
      "web": { "prodBranch": "main", "tags": ["core"], "dependsOn": ["api"] }
    }
  }
}
```

**Global ceilings & optional scoped `baseline` grant (`IOLAUS_HOME/iolaus.json`; separate approval required):**
- Global `homeRepo.inheritSkills` and `homeRepo.worktrunk` act as ceilings. Plain local policies without `baseline` need **no `homeRepo.homes[]` entry** in global `IOLAUS_HOME/iolaus.json`.
- Global `homeRepo.baseline` or a **scoped root-only grant** `homeRepo.homes: [{ "root": "<abs>", "baseline": ... }]` (preferred, with no `repositories` / repo paths) acts **only as an explicit authorization ceiling** for requested local `baseline` (including `syncLocal.production` / `syncLocal.integration`):

```json
{
  "homeRepo": {
    "homes": [{
      "root": "/abs/path/to/<domain>-home",
      "baseline": { "syncLocal": { "production": "ff-only", "integration": "off" } }
    }]
  }
}
```

**Precedence, invalid files & legacy migration:**
- **Precedence:** when `<home>/iolaus.json` exists, it replaces the entire repository list for that Home (coexistence with legacy global `homeRepo.homes[].repositories` emits a warning). Invalid or linked `<home>/iolaus.json` blocks affected Home Repo governance with **no fallback** to legacy global `repositories`.
- **Legacy global fallback (deprecated; retained only when no `<home>/iolaus.json` exists):**

```json
{
  "homeRepo": {
    "enabled": true, "inheritSkills": true,
    "worktrunk": { "mode": "copy-ignored", "requireInclude": true, "timeoutMs": 60000 },
    "homes": [{
      "root": "/abs/path/to/<domain>-home",
      "repositories": [
        { "path": "../api", "prodBranch": "main", "integrationBranch": "origin/dev", "guardIntegrationAncestry": true, "containerDir": "../api-wt", "worktrunk": "copy-ignored", "tags": ["core"] },
        { "path": "../web", "prodBranch": "main", "tags": ["core"], "dependsOn": ["api"] }
      ]
    }]
  }
}
```

- **Manual migration (`@homerepo upgrade`):** when migrating legacy global `homeRepo.homes[].repositories` into `<home>/iolaus.json`, preview both diffs in Step 3: (1) the new `<home>/iolaus.json` mapping paths to live local `references` aliases (relative `containerDir`, alias-only `dependsOn`, no `path`, explicit `baseline` only if wanted) and (2) the global `IOLAUS_HOME/iolaus.json` cleanup removing migrated `repositories` (keeping only a scoped root-only `baseline` grant if needed, or dropping the `homes[]` entry for plain policies). Require **separate explicit approval** before editing global `IOLAUS_HOME/iolaus.json`, create a backup first, and if `IOLAUS_HOME/iolaus.json` is a symlink, edit its resolved target in place to preserve the symlink. Run `/reload` after edits.

### 2.2 Skill Placement, Inheritance & Reference MCP
Bucket audited skills as shared, duplicate, repo-specific, or globally coupled:
- **Global (`~/.agents/skills/<id>/SKILL.md`):** discovered in Home Repo, standalone repos, and worktrees. Best for personal general skills.
- **Home Repo (`<home>/.agents/skills/<id>/SKILL.md`, plural `.agents`; `.opencode/skills` and `.claude/skills` also qualify):** discovered in Home Repo and inherited by verified Flow / `/start-work` children (and nested subagents) dispatched to local references or linked worktrees when global `homeRepo.inheritSkills` is on and not restricted to `false` in `<home>/iolaus.json` (local can only restrict, never re-enable). Standalone single-repo sessions do **not** inherit Home skills. Target-native/global IDs win; `autoinvoke: false` stays out of the model catalog; target `skill` permissions apply; inheritance never imports Home `AGENTS.md`, env vars, or MCPs, nor grants script file access. Test from a dispatched child, not a standalone checkout.
- **Repo-local (`<repo>/.agents/skills/<id>/SKILL.md`):** keep at source; discovered only in checkouts whose branch contains that file, not worktrees lacking it.
- **Coupled skills:** leave skills with relative sibling links in place and point to them.
- **Reference MCP:** defaults to `referenceMcp: "remote-only"` in `IOLAUS_HOME/iolaus.json` (`"all"` allows local commands; `false` disables; existing names win). Separate approval required to change.

### 2.3 Optional Baselines (only when matching repos exist)
For TaskNotes upgrades, include the `tasknotes-views` preview in Step 3. After approval only, run `tasknotes-views --apply` for recognized filter changes, retain the backup path and rerun the preview. Follow `@wiki` for named-vault `obsidian-check` verification. Never regenerate all defaults, add task tags or set dates to force visibility.

For workspace appearance offer Minimal with its native default palette in both modes (`--theme minimal`), and optional typography from an explicitly named vault (`--fonts-from NAME`). Follow `@wiki` for font checks, theme installation, backup and separate activation approval. Keep appearance independent of the `minimal` plugin profile.

Offer one Markdown/Obsidian vault at the Home root. Attach `@wiki init` (or load `wiki` by ID if allowed). Include its preview, command and skill collisions, and `.obsidian/workspace*.json` exclusions in Step 3. Choose `knowledge`, `tasks`, `reports` (includes tasks); `lifecycle` remains an alias for knowledge. Profiles: `minimal`, `recommended` (TaskNotes, Homepage, Dataview, manual Templater, Iconize) or `custom`. Let the theme own presentation. Follow the wiki workflow for named-vault diagnostics, template review and separate third-party code approval. Never change restricted mode. Apply only approved changes in Step 4; preserve user definitions. Verify `Workspace.md`, views, local commands and lint/drift checks. In approved Home guidance, point to built-in `@i-spec` and `@i-ticket` for local plans and `@i-wiki` for verified delivery notes. Don't install project copies. Markdown needs no desktop app.

Reuse installed equivalents and verify additions introduce no unintended collisions:
- **Frontend & Design:** baseline `<home>/DESIGN.md` (or `docs/design/DESIGN.md`), customized from existing design systems and linked from `AGENTS.md` (resolvable from sibling repos). Curated `emilkowalski/skills` subset (`emil-design-eng`, `animate`, `prototype`, `mobile-native`, `break-ui`, `fix-layout-shift`, `learn-taste`):
  `npx skills@latest add emilkowalski/skills --skill emil-design-eng animate break-ui --agent opencode`
  Personal default: `--global` (`~/.agents/skills/`). Team: run in `<home>` without `--global` (note standalone-session limit).
- **PostgreSQL & DBA:** baseline `<home>/DATABASE.md` (or `docs/database/DATABASE.md`), linked from `AGENTS.md` (resolvable from sibling repos): versions, migration tool, zero-downtime DDL/lock guardrails, env boundaries, read-only MCP name (no credentials). Curated `postgres-ai/postgresai` subset (`postgres-migrations`, `postgres-query-tuning`, `postgres-schema-design`, `postgres-operations`; `postgres-testing` only for clone/test-DB checks; exclude `postgresai`, `postgres-hacking`, and `npx pgai skills`):
  `npx skills@latest add postgres-ai/postgresai --skill postgres-migrations postgres-query-tuning postgres-schema-design postgres-operations --agent opencode`
  Default: run in `<home>` without `--global` (global only if asked). Reuse existing read-only DB MCP or propose `bytebase/dbhub` with DB-side least-privilege read-only user, timeouts, and row limits; never auto-approve writes.

---

## Step 3: Present Plan / Delta and Wait (`init` / `upgrade`)

- **`init`:** show file tree, local `references`, optional `<home>/iolaus.json`, `AGENTS.md` outline, skill table, optional global `IOLAUS_HOME/iolaus.json` scoped `baseline` grant (omit for plain policies) / `claude-mem` snippets, and install commands/destinations.
- **`upgrade`:** show minimal delta preserving conventions, plus any manual preview migration from legacy global `homeRepo.homes[].repositories` to `<home>/iolaus.json` with a separate global `IOLAUS_HOME/iolaus.json` diff (noting backup and symlink preservation) and install commands/destinations; stop if current.

Keep generated `AGENTS.md` lean and project-specific:
1. **Tiers & exclusions:** Core alias/path/read-first table, Secondary pointer, Excluded list.
2. **Domain pointers:** `GLOSSARY.md`/`GLOSSARY-MAP.md` (Prometheus/planning writable) and optional `DESIGN.md`/`DATABASE.md` resolvable from sibling repos (note live-DB limits).
3. **Dual-track workflow:** Home Repo for cross-repo `/hyperplan`, `/start-work`, Flows, `create_set`, cross-service debugging; single repo/worktree for local work.
4. **Worktree rules:** keep `@root` clean on `<prod>`, prefer `tools.homerepo.*`, pass `flowTargets` without `worktree: true`, approve before cleanup.

Wait for explicit full approval (plus separate approvals for global edits, installs, or cleanup).

---

## Step 4: Apply and Verify (`init` / `upgrade`)

Apply only the approved delta. For `init`, run `git init -b main` in `<home>`, then create `.gitignore` (no secrets/runtime state/build artifacts), `opencode.json` (`"$schema": "https://opencode.ai/config.json"` + relative local `references`), optional regular non-linked `<home>/iolaus.json`, `AGENTS.md`, `docs/README.md`, optional `docs/repos-secondary.md`, and `.agents/skills/.gitkeep`. Before applying an approved global `IOLAUS_HOME/iolaus.json` edit or migration, back it up and preserve symlinks (edit the resolved target in place rather than replacing a symlink). OpenCode reloads `opencode.json(c)` on save (or `/reload`); run `/reload` after any `<home>/iolaus.json` or global `IOLAUS_HOME/iolaus.json` edit.

**Verify and report every item (flag anything unverifiable):**
1. Validate `opencode.json` and `<home>/iolaus.json` if present (`jq empty`, regular non-linked `<home>/iolaus.json`, no secret output) and verify every local `reference` and policy alias resolves from `<home>`.
2. After `/reload`, re-run `tools.homerepo.status({ includeHealth: true })` (if available) to verify live routing, effective policy, and absence of coexistence warnings or invalid-policy blocks.
3. Verify `AGENTS.md` pointers resolve from intended working directories.
4. Recheck skill sibling links, confirm no unintended new collisions, and report pre-existing shadowing.
5. Confirm umbrella parent stayed clean and no `.env`, credentials, or connection strings entered `<home>`.
6. Run `git status` in touched repos (leave uncommitted unless asked) and report remaining `@root`/worktree findings.

---

## Reference: Eight Tools, Routing & Worktrees TUI

### `tools.homerepo.*` Tools (Code Mode)
Repo: `{ reference: "<alias>" }` or `{ self: true }`. Scope: `{ task: "<slug>" }`, `{ session: true }`, or `{ plan: "<slug>" }`.

- **`status`** (`grep`): `{ repo?, query?, dirtyOnly?, includeHealth?, tag?, limit?, cursor? }` — live paginated view (1–200, default 50).
- **`resolve`** (`grep`): `{ repo, selector: { branch } | { path } | { binding: scope } }` — fails closed on missing, stale, detached (branch), prunable, or ambiguous targets.
- **`refresh`** (`edit`): `{ repo }` — verify the live production head without moving local branches. Never run in a read-only audit.
- **`create`** (`edit`): `{ repo, branch, slug?, baseRef?, fetch?, hydrate? }` — unprotected topic branch with `/`; `hydrate: false` skips Worktrunk.
- **`create_set`** (`edit`): `{ task, branch, repos?, tag?, includeDependents?, baseRef?, fetch?, bind?, replaceBindings?, hydrate? }` — 1–16 repos via `repos`/`tag`, reverse `dependsOn` if `includeDependents: true`; binds task atomically before hydration; returns `items` + `flowTargets` (`directory`, optional `reference`).
- **`bind`** (`edit`): `{ repo, scope, selector: { branch } | { path }, replace? }` — idempotent on same target; `replace: true` to switch; plan scope needs a valid Home Repo plan; metadata only.
- **`unbind`** (`edit`): `{ repo, scope, expectedPath, expectedBranch }` — metadata-only; files untouched.
- **`remove`** (`edit`): `{ repo, selector, ... }` or `{ task, ... }` — **`dryRun` defaults `false`** (preview with `dryRun: true` first); `deleteBranch` (default `true`); `branchPolicy`: `"safe"` (keeps unmerged branch unless live `origin` reaches tip — even `dryRun: true` may query `origin`) | `"merged-only"` | `"force"` (needs `force: true`); `allowUnmanaged`; `force` (dirty checkouts). Reports checkout and `branchAction` separately.
- **`prune`** (`edit`): `{ repo?, dryRun? (default true), includeMerged? (default false), minAgeHours? (default 24), retireOrphanReceipts?, cleanStaleBindings? }` — merged cleanup needs `includeMerged: true` and `dryRun: false`.

```javascript
// After approval: create a multi-repo set and match returned flowTargets by identity
const set = await tools.homerepo.create_set({
  task: "billing-v2", branch: "feat/billing-v2", tag: "core", includeDependents: true, fetch: true
})
if (!set.ok) return set
const apiTarget = set.flowTargets.find(t => t.reference === "api") ?? null // reference omitted if unmatched
return { setID: set.setID, apiTarget, flowTargets: set.flowTargets }
```

```javascript
// Separate call after delivery for cleanup approval (remove dryRun may query live origin):
const taskPreview = await tools.homerepo.remove({ task: "billing-v2", dryRun: true })
const prunePreview = await tools.homerepo.prune({ includeMerged: true }) // dryRun defaults true
return { taskPreview, prunePreview }
```

**Guards & recovery:** External paths need explicit `external_directory` allows; mutations need `edit` and are blocked for `planner`, `planning`, `atlas-unbound`, `atlas-orchestrator`, and scheduled Flow children/descendants. Main, locked, **caller**, preparing-set, and plan-claimed checkouts are never removable; colocated `.jj` disables creation and cleanup (`JJ_COLOCATED_UNSUPPORTED`). `BRANCH_EXISTS` → `resolve`; `STALE_BINDING` → `status` then `unbind`/`prune`; `CREATION_UNRESOLVED` / `SET_CREATE_FAILED` (rolls back verified unchanged members only) → inspect `unresolved` paths/branches before retrying, then retire orphan receipts with `prune`.

### Verified baselines
Local `baseline` defaults off in `<home>/iolaus.json`. For listed repos whose local `baseline` request (Home → repo alias, `false` disables) is authorized by an explicit global `homeRepo.baseline` or scoped root-only `homeRepo.homes: [{ root, baseline }]` ceiling (including `syncLocal`), or legacy global `homeRepo.homes[].repositories` when no local file exists, all new worktrees below default to verified production, including Flow, `/team` and `/start-work`. Origin refs are fetched and pinned even with `fetch: false`. Preserve explicit local overrides; stop on missing or rewritten required heads. `syncLocal.production` and `syncLocal.integration` default to `off`; `ff-only` advances eligible long-lived branches only when both requested locally and permitted by the global ceiling. Report skipped sync and drift; keep existing topic worktrees intact. Changing global policy requires separate explicit user approval and `/reload`.

### Base & Routing Semantics (without baseline sync)
- **`homerepo.create` / `create_set`:** base = explicit `baseRef` → `origin/<prodBranch>` → unambiguous origin default; never implicit `HEAD`; fetches only with `fetch: true`. Manual bindings never override Flow or `/start-work`.
- **Flow (`tools.flow.start` / `template`):** for an existing worktree or `flowTargets`, pass returned `{ reference?, directory }` (both when an alias exists; targets must stay within registered Home, local reference, or worktree scope) and **omit `worktree: true`**. With `worktree: true` (including `/team`), set `baseRef` (pinned locally, no fetch); without it, branches cut from effective `HEAD` (verify first). Planners cannot author `worktree: true`.
- **`/hyperplan` → `/start-work <plan>`:** `**Repo:** <alias>` (local reference; omit for Home Repo). `**Worktree:** branch:<name> | path:<abs>` borrows one clean, unlocked linked checkout on a symbolic branch (preserved on `--ship`). `**Base ref:** <ref>` (or single-repo `--base-ref <ref>`) pins a local ref (mutually exclusive with `**Worktree:**` per repo; sibling tickets inherit). Without a selector, `--worktree` cuts from each reference's `HEAD`. `spec.md` is context, not a routing override. `--parallel` runs ≥2 distinct repos concurrently while serializing same-repo tickets. `--make-pr`/`--ship` imply `--worktree` and run after `accept`; `--ship` removes only created worktrees.

### Worktrees TUI (`<leader>h`)
Open via `<leader>h`, the `Worktrees` command in the `Iolaus` palette group, or sidebar `Worktrees` (only when local references exist).
- **Keys:** `j`/`k`/`↑`/`↓` select (or scroll legend), `PgUp`/`PgDn` page, `d` toggle details (collapsed keeps path), `[`/`]` scroll details, `f` filter (`All`/`Warnings`/`Bound`), `r` refresh, `u` unbind metadata only (`iolaus.db`; files/sets untouched), `?` legend, `Esc` close legend then dialog.
- **Do not misread:** `checking…`, `unverified`, `?`, and `Unknown` ≠ `0`. `@root` = main checkout regardless of branch; bold = production branch. `HEAD included` = local `origin/<prod>` contains HEAD (no fetch), not PR merged or clean. Checked Worktrunk stack = ready (`wt` + enabled mode + `.worktreeinclude`), not copied. `Bound` includes bindings, active sets, plan claims, and stale bindings.
