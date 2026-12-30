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

type NewCreation = Omit<WorktreeCreation, "phase" | "worktreeGitDir" | "createdAt" | "updatedAt">
export interface ActiveSetMatch { setID: string; taskKey: string; branch: string }
export type WorktreeSetMember = WorktreeCreation & { setID: string }
export interface WorktreeSet extends ActiveSetMatch {
  homeRoot: string; createdBySession: string; status: "preparing" | "active" | "rolled_back" | "removed"
  createdAt: number; updatedAt: number; members: readonly WorktreeSetMember[]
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

export function observedHomeRepository(homeRoot: string, info: RepositoryObservation, config?: HomeRepoRepositoryConfig, observedAt = Date.now()): HomeRepository {
  const mainRoot = canonicalTargetPath(info.mainRoot)
  return { homeRoot, mainRoot, commonDir: canonicalTargetPath(info.commonDir), detectedDefaultBranch: info.detectedDefaultBranch,
    configuredProdBranch: config?.prodBranch, integrationBranch: config?.integrationBranch, observedAt,
    containerDir: canonicalTargetPath(config?.containerDir ?? join(dirname(mainRoot), `${basename(mainRoot)}-wt`)) }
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
    const configuredInfos: RepositoryObservation[] = []
    for (const config of configRepos) {
      if (canonicalTargetPath(config.homeRoot) !== home) continue
      const info = inspectFn(config.repoRoot)
      if (!info) continue
      const common = canonicalTargetPath(info.commonDir)
      if (configurations.has(common)) throw new Error(`Multiple configurations for repository ${common}`)
      configurations.set(common, config)
      if (config.tags || config.dependsOn) configuredInfos.push(info)
    }
    this.db.transaction(() => {
      if (!observations.length && !configuredInfos.length && !this.db.query("SELECT 1 FROM home_repos WHERE home_root = ?").get(home)) return
      this.writeHome(home, now)
      this.db.run("DELETE FROM home_references WHERE home_root = ?", [home])
      for (const info of configuredInfos) this.writeRepository(home, info, configurations.get(canonicalTargetPath(info.commonDir)), now)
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
    const row = observedHomeRepository(home, info, config, now)
    this.db.run(`INSERT INTO home_repositories VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(home_root, common_dir) DO UPDATE SET main_root = excluded.main_root,
      detected_default_branch = excluded.detected_default_branch, configured_prod_branch = excluded.configured_prod_branch,
      integration_branch = excluded.integration_branch, container_dir = excluded.container_dir, observed_at = excluded.observed_at`,
    [home, row.commonDir, row.mainRoot, row.detectedDefaultBranch ?? null, row.configuredProdBranch ?? null,
      row.integrationBranch ?? null, row.containerDir, now])
  }

  listReferences(homeRoot: string): readonly HomeReference[] {
    return this.db.query<Omit<HomeReference, "commonDir"> & { commonDir: string | null }, [string]>(
      "SELECT home_root AS homeRoot, alias, reference_path AS referencePath, common_dir AS commonDir, observed_at AS observedAt FROM home_references WHERE home_root = ? ORDER BY alias",
    ).all(canonicalTargetPath(homeRoot)).map((row) => ({ ...row, commonDir: row.commonDir ?? undefined }))
  }

  // A reverse lookup is only a hint. Callers must verify the live reference,
  // checkout identity and permissions before reading anything from its Home.
  referencesForCheckout(commonDir: string): readonly HomeReference[] {
    return this.db.query<HomeReference, [string]>(`SELECT home_root AS homeRoot, alias,
      reference_path AS referencePath, common_dir AS commonDir, observed_at AS observedAt
      FROM home_references WHERE common_dir = ? LIMIT 2`).all(commonDir)
  }

  listRepositories(homeRoot: string): readonly HomeRepository[] {
    return this.db.query<RepositoryRow, [string]>(`SELECT ${REPOSITORY_COLUMNS} FROM home_repositories WHERE home_root = ? ORDER BY common_dir`)
      .all(canonicalTargetPath(homeRoot)).map(repository)
  }

  homeSummary(homeRoot: string): { references: number; bindings: number } | undefined {
    const home = canonicalTargetPath(homeRoot)
    const summary = this.db.query<{ references: number; bindings: number }, [string, string]>(`SELECT
      (SELECT COUNT(*) FROM home_references WHERE home_root = ?) AS "references",
      (SELECT COUNT(*) FROM home_worktree_bindings WHERE home_root = ?) AS bindings`).get(home, home)!
    return summary.references ? summary : undefined
  }

  getRepository(homeRoot: string, commonDir: string): HomeRepository | undefined {
    const row = this.db.query<RepositoryRow, [string, string]>(`SELECT ${REPOSITORY_COLUMNS} FROM home_repositories WHERE home_root = ? AND common_dir = ?`)
      .get(canonicalTargetPath(homeRoot), canonicalTargetPath(commonDir))
    return row ? repository(row) : undefined
  }

  baseline(commonDir: string, branch: string) {
    return this.db.query<{ verifiedAt: number | null; remoteOid: string | null; error: string | null; rewritten: number; localSync: string | null }, [string, string]>(
      `SELECT verified_at AS verifiedAt, remote_oid AS remoteOid, error, rewritten, local_sync AS localSync
       FROM baseline_verifications WHERE common_dir = ? AND branch = ?`).get(commonDir, branch)
  }

  recordBaseline(commonDir: string, branch: string, result: { oid: string; verifiedAt: number } | { error: string; rewritten: boolean }) {
    this.db.run(`INSERT INTO baseline_verifications(common_dir,branch,verified_at,remote_oid,error,rewritten) VALUES(?,?,?,?,?,?)
      ON CONFLICT(common_dir,branch) DO UPDATE SET verified_at=coalesce(excluded.verified_at,verified_at),
      remote_oid=coalesce(excluded.remote_oid,remote_oid), error=excluded.error, rewritten=excluded.rewritten, local_sync=NULL`,
    [commonDir, branch, 'oid' in result ? result.verifiedAt : null, 'oid' in result ? result.oid : null,
      'error' in result ? result.error : null, Number('error' in result && result.rewritten)])
  }

  recordLocalSync(commonDir: string, branch: string, oid: string, status: string) {
    this.db.run(`UPDATE baseline_verifications SET local_sync=? WHERE common_dir=? AND branch=? AND remote_oid=? AND error IS NULL`,
      [status, commonDir, branch, oid])
  }

  upsertBinding(binding: WorktreeBinding): void {
    this.withCleanupFence(() => {
      const old = this.findBinding(binding)
      if (this.hasProjectWriter(binding.boundPath) || (old && this.hasProjectWriter(old.boundPath)))
        throw new Error("A Project writer claims this checkout")
      this.db.run(`INSERT INTO home_worktree_bindings VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(home_root, common_dir, scope_kind, scope_key) DO UPDATE SET bound_path = excluded.bound_path, branch = excluded.branch,
        worktree_git_dir = excluded.worktree_git_dir, bound_by_session = excluded.bound_by_session, bound_at = excluded.bound_at`,
      [...scopeValues(binding), canonicalTargetPath(binding.boundPath), binding.branch, canonicalTargetPath(binding.worktreeGitDir), binding.boundBySession, binding.boundAt])
    })
  }

  listBindings(homeRoot: string, scope?: { scopeKind: BindingScope["scopeKind"]; scopeKey: string }): readonly WorktreeBinding[] {
    return this.db.query<WorktreeBinding, (string | null)[]>(`SELECT ${BINDING_COLUMNS} FROM home_worktree_bindings
      WHERE home_root = ? AND (? IS NULL OR (scope_kind = ? AND scope_key = ?)) ORDER BY common_dir, scope_kind, scope_key`)
      .all(canonicalTargetPath(homeRoot), scope?.scopeKind ?? null, scope?.scopeKind ?? null, scope?.scopeKey ?? null)
  }

  taskBindingsAt(directory: string): readonly WorktreeBinding[] {
    return this.db.query<WorktreeBinding, [string]>(`SELECT ${BINDING_COLUMNS} FROM home_worktree_bindings
      WHERE scope_kind = 'task' AND bound_path = ?`).all(canonicalTargetPath(directory))
  }

  findBinding(scope: BindingScope): WorktreeBinding | undefined {
    return this.db.query<WorktreeBinding, string[]>(`SELECT ${BINDING_COLUMNS} FROM home_worktree_bindings
      WHERE home_root = ? AND common_dir = ? AND scope_kind = ? AND scope_key = ?`).get(...scopeValues(scope)) ?? undefined
  }

  deleteMatchingBinding(binding: WorktreeBinding): boolean {
    return this.withCleanupFence(() => {
      if (this.hasProjectWriter(binding.boundPath)) throw new Error("A Project writer claims this checkout")
      return this.db.run(`DELETE FROM home_worktree_bindings WHERE home_root = ? AND common_dir = ? AND scope_kind = ? AND scope_key = ?
        AND bound_path = ? AND branch = ? AND worktree_git_dir = ? AND bound_by_session = ? AND bound_at = ?`,
      [...scopeValues(binding), canonicalTargetPath(binding.boundPath), binding.branch, canonicalTargetPath(binding.worktreeGitDir), binding.boundBySession, binding.boundAt]).changes === 1
    })
  }

  deleteBindingsForPath(homeRoot: string, commonDir: string, boundPath: string): number {
    return this.withCleanupFence(() => {
      if (this.hasProjectWriter(boundPath)) throw new Error("A Project writer claims this checkout")
      return this.db.run("DELETE FROM home_worktree_bindings WHERE home_root = ? AND common_dir = ? AND bound_path = ?",
        [canonicalTargetPath(homeRoot), canonicalTargetPath(commonDir), canonicalTargetPath(boundPath)]).changes
    })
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

  hasProjectWriter(targetPath: string): boolean {
    return !!this.db.query("SELECT 1 FROM workspace_project_writers WHERE directory = ?").get(canonicalTargetPath(targetPath))
  }

  hasLocalSyncAssignment(commonDir: string, root: string, branch: string, checkedOut: boolean): boolean {
    const target = checkedOut ? root : null
    return !!this.db.query(`SELECT 1 FROM home_worktree_bindings WHERE bound_path=? OR (common_dir=? AND branch=?)
      UNION ALL SELECT 1 FROM worktree_creations c JOIN worktree_set_members m USING(creation_id)
        JOIN worktree_sets s USING(set_id) WHERE s.status IN ('preparing','active')
        AND (c.target_path=? OR (c.common_dir=? AND c.branch=?)) LIMIT 1`)
      .get(target, commonDir, branch, target, commonDir, branch)
      || (checkedOut && (this.hasActivePlanClaim(commonDir, root) || !!this.db.query(`SELECT 1 FROM dag_nodes n JOIN dag_runs r USING(run_id)
        WHERE n.status IN ('starting','running','waiting_input','waiting_approval') AND
        instr(COALESCE(json_extract(n.execution_json,'$.directory'),json_extract(n.node_json,'$.directory'),
          json_extract(r.definition_json,'$.directory'),r.project) || '/', ? || '/') = 1 LIMIT 1`).get(root)))
  }

  /** Serialize the final claim check and local cleanup with reservePlanClaims across host processes. */
  withCleanupFence<T>(operation: () => T): T { return this.db.transaction(operation).immediate() }

  reserveCreation(creation: NewCreation, now = Date.now()): WorktreeCreation {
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

  hasOpenSetTask(homeRoot: string, taskKey: string): boolean {
    return !!this.db.query("SELECT 1 FROM worktree_sets WHERE home_root=? AND task_key=? AND status IN ('preparing','active')").get(canonicalTargetPath(homeRoot), taskKey)
  }

  reserveWorktreeSet(set: Omit<WorktreeSet, "members" | "status" | "createdAt" | "updatedAt">,
    creations: readonly (NewCreation & { repository?: RepositoryObservation; config?: HomeRepoRepositoryConfig })[], now = Date.now()): void {
    const home = canonicalTargetPath(set.homeRoot)
    this.db.transaction(() => {
      this.writeHome(home, now)
      this.db.run("INSERT INTO worktree_sets VALUES (?,?,?,?,?,'preparing',?,?)", [set.setID, home, set.taskKey, set.branch, set.createdBySession, now, now])
      for (const { repository, config, ...creation } of creations) {
        if (this.hasActivePlanClaim(creation.commonDir, creation.targetPath)) throw new Error("A plan claims the requested worktree")
        if (repository) this.writeRepository(home, repository, config, now)
        const member = this.reserveCreation(creation, now)
        this.db.run("INSERT INTO worktree_set_members VALUES (?,?,?)", [set.setID, member.creationID, member.commonDir])
      }
    }).immediate()
  }

  activateWorktreeSet(setID: string, bindings: readonly WorktreeBinding[], now = Date.now(), replaceBindings = true): void {
    this.db.transaction(() => {
      if (this.db.run("UPDATE worktree_sets SET status='active', updated_at=? WHERE set_id=? AND status='preparing'", [now, setID]).changes !== 1) throw new Error("Set is not preparing")
      for (const member of this.setMembers(setID)) {
        if (member.phase !== "created" || this.hasActivePlanClaim(member.commonDir, member.targetPath)) throw new Error("Set member reservation changed")
      }
      for (const binding of bindings) {
        if (!replaceBindings && this.findBinding(binding)) throw new Error("Task binding already exists")
        this.upsertBinding(binding)
      }
    }).immediate()
  }

  markWorktreeSetStatus(setID: string, status: "rolled_back" | "removed", now = Date.now()): void {
    if (this.db.run("UPDATE worktree_sets SET status=?, updated_at=? WHERE set_id=? AND status=?", [status, now, setID, status === "removed" ? "active" : "preparing"]).changes !== 1) throw new Error("Set status changed")
  }

  private setMembers(setID: string): WorktreeSetMember[] {
    return this.db.query<Omit<WorktreeCreation, "worktreeGitDir"> & { worktreeGitDir: string | null }, [string]>(`SELECT ${CREATION_COLUMNS} FROM worktree_creations
      WHERE creation_id IN (SELECT creation_id FROM worktree_set_members WHERE set_id=?) ORDER BY rowid`).all(setID)
      .map(row => ({ ...row, setID, worktreeGitDir: row.worktreeGitDir ?? undefined }))
  }

  private activeSets(homeRoot: string, taskKey?: string): WorktreeSet[] {
    return this.db.query<Omit<WorktreeSet, "members">, string[]>(`SELECT set_id AS setID, home_root AS homeRoot, task_key AS taskKey, branch,
      created_by_session AS createdBySession, status, created_at AS createdAt, updated_at AS updatedAt FROM worktree_sets
      WHERE home_root=? AND status='active' ${taskKey === undefined ? '' : 'AND task_key=?'} ORDER BY task_key`)
      .all(canonicalTargetPath(homeRoot), ...(taskKey === undefined ? [] : [taskKey])).map(row => ({ ...row, members: this.setMembers(row.setID) }))
  }
  getActiveWorktreeSet(homeRoot: string, taskKey: string): WorktreeSet | undefined { return this.activeSets(homeRoot, taskKey)[0] }
  listActiveWorktreeSets(homeRoot: string): readonly WorktreeSet[] { return this.activeSets(homeRoot) }

  private setForPath(targetPath: string, status: "active" | "preparing"): ActiveSetMatch | undefined {
    return this.db.query<ActiveSetMatch, [string, string]>(`SELECT s.set_id AS setID,s.task_key AS taskKey,s.branch FROM worktree_creations c
      JOIN worktree_set_members m ON m.creation_id=c.creation_id JOIN worktree_sets s ON s.set_id=m.set_id
      WHERE c.target_path=? AND c.phase!='retired' AND s.status=?`).get(canonicalTargetPath(targetPath), status) ?? undefined
  }
  findActiveSetForPath(targetPath: string) { return this.setForPath(targetPath, "active") }
  isPreparingSetPath(targetPath: string) { return !!this.setForPath(targetPath, "preparing") }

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
      for (const record of records) {
        if (this.hasProjectWriter(record.targetPath)) throw new Error("A Project writer claims this checkout")
        if (this.isPreparingSetPath(record.targetPath)) throw new Error("A worktree set is preparing this checkout")
        this.db.run("INSERT INTO plan_target_claims VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
          [record.claimID, record.homeRoot, record.commonDir, record.targetPath, null, record.plan, record.status, now, now])
      }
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
    this.db.transaction(() => {
      const released = this.db.query<{ path: string }, [string]>("SELECT target_path AS path FROM plan_target_claims WHERE run_id=? AND status='released'").all(runID)
      if (released.some(c => this.isPreparingSetPath(c.path))) throw new Error("A worktree set is preparing this checkout")
      if (released.some(c => this.hasProjectWriter(c.path))) throw new Error("A Project writer claims this checkout")
      this.db.run("UPDATE plan_target_claims SET status = 'active', updated_at = ? WHERE run_id = ? AND status = 'released'", [now, runID])
    }).immediate()
  }

  releaseClaimsByRun(runID: string, now = Date.now()): number {
    return this.db.run("UPDATE plan_target_claims SET status = 'released', updated_at = ? WHERE run_id = ? AND status != 'released'", [now, runID]).changes
  }

  reconcileClaims(now = Date.now()): number {
    return this.db.run(`UPDATE plan_target_claims SET status = 'released', updated_at = ? WHERE status != 'released'
      AND run_id IN (SELECT run_id FROM dag_runs WHERE status IN ('completed', 'failed', 'cancelled', 'interrupted'))`, [now]).changes
  }

  listActiveClaims(commonDirs?: readonly string[]): readonly PlanTargetClaim[] {
    if (commonDirs?.length === 0) return []
    const directories = commonDirs?.map(canonicalTargetPath)
    return this.db.query<Omit<PlanTargetClaim, "runID"> & { runID: string | null }, string[]>(`SELECT
      claim_id AS claimID, home_root AS homeRoot, common_dir AS commonDir, target_path AS targetPath,
      run_id AS runID, plan, status, created_at AS createdAt, updated_at AS updatedAt FROM plan_target_claims
      WHERE status IN ('preparing', 'active') ${directories ? `AND common_dir IN (${directories.map(() => "?").join(",")})` : ""}
      ORDER BY created_at DESC`).all(...directories ?? []).map((row) => ({ ...row, runID: row.runID ?? undefined }))
  }
}
