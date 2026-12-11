import type { Database } from "bun:sqlite"
import { basename, dirname, join } from "node:path"
import type { HomeRepoRepositoryConfig } from "../config/options"
import { canonicalTargetPath } from "../shared/paths"
import { openDatabase } from "./database"

export interface RepositoryObservation {
  commonDir: string
  mainRoot: string
  detectedDefaultBranch?: string
}

export interface HomeRepository extends RepositoryObservation {
  homeRoot: string
  configuredProdBranch?: string
  integrationBranch?: string
  containerDir: string
  observedAt: number
}

export interface HomeReference {
  homeRoot: string
  alias: string
  referencePath: string
  commonDir?: string
  observedAt: number
}

export interface ReferenceObservation {
  readonly name: string
  readonly path: string
  readonly source: { readonly type: "local" | "git" }
}

export interface BindingScope {
  homeRoot: string
  commonDir: string
  scopeKind: "task" | "session" | "plan"
  scopeKey: string
}

export interface WorktreeBinding extends BindingScope {
  boundPath: string
  branch: string
  worktreeGitDir: string
  boundBySession: string
  boundAt: number
}

export interface WorktreeCreation {
  creationID: string
  commonDir: string
  targetPath: string
  branch: string
  ownerKind: "manual" | "flow" | "plan"
  ownerKey: string
  requestedBaseRef: string
  baseOid: string
  phase: "reserved" | "created" | "unresolved" | "retired"
  worktreeGitDir?: string
  createdAt: number
  updatedAt: number
}

export type HomeJsonValue = null | boolean | number | string | readonly HomeJsonValue[] | { readonly [key: string]: HomeJsonValue }
export interface HomePlanTarget { commonDir: string; target: HomeJsonValue }

export interface PlanTargetClaim {
  claimID: string
  homeRoot: string
  commonDir: string
  targetPath: string
  runID?: string
  plan: string
  status: "preparing" | "active" | "released"
  createdAt: number
  updatedAt: number
}

type RepositoryRow = Omit<HomeRepository, "detectedDefaultBranch" | "configuredProdBranch" | "integrationBranch"> & {
  detectedDefaultBranch: string | null; configuredProdBranch: string | null; integrationBranch: string | null
}
const REPOSITORY_COLUMNS = `home_root AS homeRoot, common_dir AS commonDir, main_root AS mainRoot,
  detected_default_branch AS detectedDefaultBranch, configured_prod_branch AS configuredProdBranch,
  integration_branch AS integrationBranch, container_dir AS containerDir, observed_at AS observedAt`
const BINDING_COLUMNS = `home_root AS homeRoot, common_dir AS commonDir, scope_kind AS scopeKind, scope_key AS scopeKey,
  bound_path AS boundPath, branch, worktree_git_dir AS worktreeGitDir, bound_by_session AS boundBySession, bound_at AS boundAt`
const CREATION_COLUMNS = `creation_id AS creationID, common_dir AS commonDir, target_path AS targetPath, branch,
  owner_kind AS ownerKind, owner_key AS ownerKey, requested_base_ref AS requestedBaseRef, base_oid AS baseOid,
  phase, worktree_git_dir AS worktreeGitDir, created_at AS createdAt, updated_at AS updatedAt`

function repository(row: RepositoryRow): HomeRepository {
  return { ...row, detectedDefaultBranch: row.detectedDefaultBranch ?? undefined, configuredProdBranch: row.configuredProdBranch ?? undefined,
    integrationBranch: row.integrationBranch ?? undefined }
}

function scopeValues(scope: BindingScope): [string, string, string, string] {
  return [canonicalTargetPath(scope.homeRoot), canonicalTargetPath(scope.commonDir), scope.scopeKind, scope.scopeKey]
}

export class HomeRepoStore {
  private readonly db: Database
  constructor(readonly path: string, connection = openDatabase(path)) { this.db = connection }
  close(): void { this.db.close() }

  syncReferences(homeRoot: string, refs: readonly ReferenceObservation[], configRepos: readonly HomeRepoRepositoryConfig[],
    inspectFn: (directory: string) => RepositoryObservation | undefined, now = Date.now()): void {
    const home = canonicalTargetPath(homeRoot)
    const observations = refs.filter((ref) => ref.source.type === "local").map((ref) => ({
      alias: ref.name, path: canonicalTargetPath(ref.path), info: inspectFn(ref.path),
    }))
    const configurations = new Map<string, HomeRepoRepositoryConfig>()
    for (const config of configRepos) {
      if (canonicalTargetPath(config.homeRoot) !== home) continue
      const info = inspectFn(config.repoRoot)
      if (!info) continue
      const common = canonicalTargetPath(info.commonDir)
      if (configurations.has(common)) throw new Error(`Multiple configurations for repository ${common}`)
      configurations.set(common, config)
    }
    this.db.transaction(() => {
      if (!observations.length && !this.db.query("SELECT 1 FROM home_repos WHERE home_root = ?").get(home)) return
      this.writeHome(home, now)
      this.db.run("DELETE FROM home_references WHERE home_root = ?", [home])
      for (const observation of observations) {
        const common = observation.info ? canonicalTargetPath(observation.info.commonDir) : undefined
        if (observation.info) this.writeRepository(home, observation.info, configurations.get(common!), now)
        this.db.run("INSERT INTO home_references VALUES (?, ?, ?, ?, ?)", [home, observation.alias, observation.path, common ?? null, now])
      }
    }).immediate()
  }

  ensureRepository(homeRoot: string, info: RepositoryObservation, config?: HomeRepoRepositoryConfig, now = Date.now()): HomeRepository {
    const home = canonicalTargetPath(homeRoot)
    return this.db.transaction(() => {
      this.writeHome(home, now)
      this.writeRepository(home, info, config, now)
      return this.getRepository(home, info.commonDir)!
    }).immediate()
  }

  private writeHome(home: string, now: number): void {
    this.db.run(`INSERT INTO home_repos VALUES (?, ?, ?) ON CONFLICT(home_root) DO UPDATE SET refs_seen_at = excluded.refs_seen_at`, [home, now, now])
  }

  private writeRepository(home: string, info: RepositoryObservation, config: HomeRepoRepositoryConfig | undefined, now: number): void {
    const main = canonicalTargetPath(info.mainRoot)
    this.db.run(`INSERT INTO home_repositories VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(home_root, common_dir) DO UPDATE SET main_root = excluded.main_root,
      detected_default_branch = excluded.detected_default_branch, configured_prod_branch = excluded.configured_prod_branch,
      integration_branch = excluded.integration_branch, container_dir = excluded.container_dir, observed_at = excluded.observed_at`,
    [home, canonicalTargetPath(info.commonDir), main, info.detectedDefaultBranch ?? null, config?.prodBranch ?? null,
      config?.integrationBranch ?? null, canonicalTargetPath(config?.containerDir ?? join(dirname(main), `${basename(main)}-wt`)), now])
  }

  listReferences(homeRoot: string): readonly HomeReference[] {
    return this.db.query<Omit<HomeReference, "commonDir"> & { commonDir: string | null }, [string]>(
      "SELECT home_root AS homeRoot, alias, reference_path AS referencePath, common_dir AS commonDir, observed_at AS observedAt FROM home_references WHERE home_root = ? ORDER BY alias",
    ).all(canonicalTargetPath(homeRoot)).map((row) => ({ ...row, commonDir: row.commonDir ?? undefined }))
  }

  listRepositories(homeRoot: string): readonly HomeRepository[] {
    return this.db.query<RepositoryRow, [string]>(`SELECT ${REPOSITORY_COLUMNS} FROM home_repositories WHERE home_root = ? ORDER BY common_dir`)
      .all(canonicalTargetPath(homeRoot)).map(repository)
  }

  getRepository(homeRoot: string, commonDir: string): HomeRepository | undefined {
    const row = this.db.query<RepositoryRow, [string, string]>(`SELECT ${REPOSITORY_COLUMNS} FROM home_repositories WHERE home_root = ? AND common_dir = ?`)
      .get(canonicalTargetPath(homeRoot), canonicalTargetPath(commonDir))
    return row ? repository(row) : undefined
  }

  upsertBinding(binding: WorktreeBinding): void {
    this.db.run(`INSERT INTO home_worktree_bindings VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(home_root, common_dir, scope_kind, scope_key) DO UPDATE SET bound_path = excluded.bound_path, branch = excluded.branch,
      worktree_git_dir = excluded.worktree_git_dir, bound_by_session = excluded.bound_by_session, bound_at = excluded.bound_at`,
    [...scopeValues(binding), canonicalTargetPath(binding.boundPath), binding.branch, canonicalTargetPath(binding.worktreeGitDir), binding.boundBySession, binding.boundAt])
  }

  listBindings(homeRoot: string, scope?: { scopeKind: BindingScope["scopeKind"]; scopeKey: string }): readonly WorktreeBinding[] {
    return this.db.query<WorktreeBinding, (string | null)[]>(`SELECT ${BINDING_COLUMNS} FROM home_worktree_bindings
      WHERE home_root = ? AND (? IS NULL OR (scope_kind = ? AND scope_key = ?)) ORDER BY common_dir, scope_kind, scope_key`)
      .all(canonicalTargetPath(homeRoot), scope?.scopeKind ?? null, scope?.scopeKind ?? null, scope?.scopeKey ?? null)
  }

  findBinding(scope: BindingScope): WorktreeBinding | undefined {
    return this.db.query<WorktreeBinding, string[]>(`SELECT ${BINDING_COLUMNS} FROM home_worktree_bindings
      WHERE home_root = ? AND common_dir = ? AND scope_kind = ? AND scope_key = ?`).get(...scopeValues(scope)) ?? undefined
  }

  deleteMatchingBinding(binding: WorktreeBinding): boolean {
    return this.db.run(`DELETE FROM home_worktree_bindings WHERE home_root = ? AND common_dir = ? AND scope_kind = ? AND scope_key = ?
      AND bound_path = ? AND branch = ? AND worktree_git_dir = ? AND bound_by_session = ? AND bound_at = ?`,
    [...scopeValues(binding), canonicalTargetPath(binding.boundPath), binding.branch, canonicalTargetPath(binding.worktreeGitDir), binding.boundBySession, binding.boundAt]).changes === 1
  }

  deleteBindingsForPath(homeRoot: string, commonDir: string, boundPath: string): number {
    return this.db.run("DELETE FROM home_worktree_bindings WHERE home_root = ? AND common_dir = ? AND bound_path = ?",
      [canonicalTargetPath(homeRoot), canonicalTargetPath(commonDir), canonicalTargetPath(boundPath)]).changes
  }

  listActiveCreations(commonDir?: string): readonly WorktreeCreation[] {
    const path = commonDir === undefined ? null : canonicalTargetPath(commonDir)
    return this.db.query<Omit<WorktreeCreation, "worktreeGitDir"> & { worktreeGitDir: string | null }, (string | null)[]>(
      `SELECT ${CREATION_COLUMNS} FROM worktree_creations WHERE phase != 'retired' AND (? IS NULL OR common_dir = ?) ORDER BY created_at ASC`,
    ).all(path, path).map((row) => ({ ...row, worktreeGitDir: row.worktreeGitDir ?? undefined }))
  }

  hasActivePlanClaim(commonDir: string, targetPath: string): boolean {
    const path = canonicalTargetPath(targetPath)
    return !!this.db.query("SELECT 1 FROM plan_target_claims WHERE status IN ('preparing','active') AND ((common_dir = ? AND target_path = ?) OR target_path = ?) LIMIT 1")
      .get(canonicalTargetPath(commonDir), path, path)
  }

  /** Serialize the final claim check and local cleanup with reservePlanClaims across host processes. */
  withCleanupFence<T>(operation: () => T): T { return this.db.transaction(operation).immediate() }

  reserveCreation(creation: Omit<WorktreeCreation, "phase" | "worktreeGitDir" | "createdAt" | "updatedAt">, now = Date.now()): WorktreeCreation {
    const record: WorktreeCreation = { ...creation, commonDir: canonicalTargetPath(creation.commonDir), targetPath: canonicalTargetPath(creation.targetPath), phase: "reserved", createdAt: now, updatedAt: now }
    this.db.run("INSERT INTO worktree_creations VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [record.creationID, record.commonDir, record.targetPath, record.branch, record.ownerKind, record.ownerKey, record.requestedBaseRef, record.baseOid, record.phase, null, now, now])
    return record
  }

  markCreationCreated(creationID: string, worktreeGitDir: string, now = Date.now()): boolean {
    return this.db.run("UPDATE worktree_creations SET phase = 'created', worktree_git_dir = ?, updated_at = ? WHERE creation_id = ? AND phase IN ('reserved', 'unresolved')",
      [canonicalTargetPath(worktreeGitDir), now, creationID]).changes === 1
  }

  markCreationUnresolved(creationID: string, now = Date.now()): boolean {
    return this.db.run("UPDATE worktree_creations SET phase = 'unresolved', updated_at = ? WHERE creation_id = ? AND phase IN ('reserved', 'created')", [now, creationID]).changes === 1
  }

  retireCreation(creationID: string, now = Date.now()): boolean {
    return this.db.run("UPDATE worktree_creations SET phase = 'retired', updated_at = ? WHERE creation_id = ? AND phase != 'retired'", [now, creationID]).changes === 1
  }

  getCreationByPath(targetPath: string): WorktreeCreation | undefined {
    return this.readCreation("target_path = ?", [canonicalTargetPath(targetPath)])
  }

  getCreationByBranch(commonDir: string, branch: string): WorktreeCreation | undefined {
    return this.readCreation("common_dir = ? AND branch = ?", [canonicalTargetPath(commonDir), branch])
  }

  getFlowCreation(runID: string, nodeID: string): WorktreeCreation | undefined {
    return this.readCreation("owner_kind = 'flow' AND owner_key = ?", [`${runID}:${nodeID}`])
  }

  private readCreation(condition: string, values: string[]): WorktreeCreation | undefined {
    const row = this.db.query<Omit<WorktreeCreation, "worktreeGitDir"> & { worktreeGitDir: string | null }, string[]>(
      `SELECT ${CREATION_COLUMNS} FROM worktree_creations WHERE ${condition} AND phase != 'retired'`,
    ).get(...values)
    return row ? { ...row, worktreeGitDir: row.worktreeGitDir ?? undefined } : undefined
  }

  savePlanTargets(runID: string, targets: readonly HomePlanTarget[]): void {
    this.db.transaction(() => {
      this.db.run("DELETE FROM dag_plan_targets WHERE run_id = ?", [runID])
      for (const target of targets) this.db.run("INSERT INTO dag_plan_targets VALUES (?, ?, ?)", [runID, canonicalTargetPath(target.commonDir), JSON.stringify(target.target)])
    }).immediate()
  }

  getPlanTargets(runID: string): readonly HomePlanTarget[] {
    return this.db.query<{ commonDir: string; target: string }, [string]>("SELECT common_dir AS commonDir, target_json AS target FROM dag_plan_targets WHERE run_id = ? ORDER BY common_dir")
      .all(runID).map((row) => ({ commonDir: row.commonDir, target: JSON.parse(row.target) as HomeJsonValue }))
  }

  reservePlanClaims(claims: readonly Omit<PlanTargetClaim, "status" | "runID" | "createdAt" | "updatedAt">[], now = Date.now()): readonly PlanTargetClaim[] {
    const records: PlanTargetClaim[] = claims.map((claim) => ({ ...claim, homeRoot: canonicalTargetPath(claim.homeRoot), commonDir: canonicalTargetPath(claim.commonDir),
      targetPath: canonicalTargetPath(claim.targetPath), status: "preparing", createdAt: now, updatedAt: now }))
    this.db.transaction(() => {
      for (const record of records) this.db.run("INSERT INTO plan_target_claims VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [record.claimID, record.homeRoot, record.commonDir, record.targetPath, null, record.plan, record.status, now, now])
    }).immediate()
    return records
  }

  activatePlanClaims(claimIDs: readonly string[], runID: string, now = Date.now(), expected?: { homeRoot: string; plan: string; targets: readonly { commonDir: string; directory: string }[] }): void {
    this.db.transaction(() => {
      if (expected && expected.targets.length !== claimIDs.length) throw new Error("Plan claim count does not match the manifest")
      for (const [index, claimID] of claimIDs.entries()) {
        const target = expected?.targets[index]
        const changed = this.db.run(`UPDATE plan_target_claims SET status = 'active', run_id = ?, updated_at = ? WHERE claim_id = ? AND status = 'preparing' AND run_id IS NULL
          ${expected && target ? "AND home_root = ? AND plan = ? AND common_dir = ? AND target_path = ?" : ""}`, [runID, now, claimID, ...(expected && target ? [expected.homeRoot, expected.plan, target.commonDir, target.directory] : [])]).changes
        if (changed !== 1) throw new Error(`Plan claim is not preparing: ${claimID}`)
      }
    }).immediate()
  }

  releaseClaimsByClaim(claimID: string, now = Date.now()): number {
    return this.db.run("UPDATE plan_target_claims SET status = 'released', updated_at = ? WHERE claim_id = ? AND status != 'released'", [now, claimID]).changes
  }

  releasePreparingClaims(claimIDs: readonly string[], now = Date.now()): void {
    this.db.transaction(() => {
      for (const id of claimIDs) {
        const released = this.db.run("UPDATE plan_target_claims SET status = 'released', updated_at = ? WHERE claim_id = ? AND status = 'preparing' AND run_id IS NULL", [now, id]).changes
        if (released) this.db.run("UPDATE worktree_creations SET phase = 'unresolved', updated_at = ? WHERE owner_kind = 'plan' AND owner_key = ? AND phase IN ('reserved','created')", [now, id])
      }
    }).immediate()
  }

  reacquireRunClaims(runID: string, now = Date.now()): void {
    this.db.run("UPDATE plan_target_claims SET status = 'active', updated_at = ? WHERE run_id = ? AND status = 'released'", [now, runID])
  }

  releaseClaimsByRun(runID: string, now = Date.now()): number {
    return this.db.run("UPDATE plan_target_claims SET status = 'released', updated_at = ? WHERE run_id = ? AND status != 'released'", [now, runID]).changes
  }

  reconcileClaims(now = Date.now()): number {
    return this.db.run(`UPDATE plan_target_claims SET status = 'released', updated_at = ? WHERE status != 'released'
      AND run_id IN (SELECT run_id FROM dag_runs WHERE status IN ('completed', 'failed', 'cancelled', 'interrupted'))`, [now]).changes
  }
}
