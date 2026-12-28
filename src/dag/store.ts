import type { Database } from "bun:sqlite"
import { randomUUID } from "node:crypto"
import { databasePath, openDatabase } from "../state/database"
import { HomeRepoStore } from "../state/home-repo-store"
import { canonicalProject } from "../shared/paths"
import { canonicalJson } from "./canonical-json"
import type { DagAction, DagBasePin, DagDefinition, DagEvent, DagExecutionRef, DagNodeRecord, DagNotice, DagPlanTargets, DagQuestion, DagRunRecord, DagSteerRequest, DagTurnIdentity, JsonValue, PlanTargetManifest } from "./types"
import { noticeFor } from "./notices"
import { isReviewRole } from "./loop"

type RunRow = { run_id: string; owner_session_id: string; name: string; definition_json: string; fingerprint: string; generation: number; status: DagRunRecord["status"]; created_at: number; updated_at: number }
export interface ListRunsOptions {
  /** Only runs that are still going; a finished run can never change again. */
  readonly open?: boolean
  readonly limit?: number
  readonly cursor?: Pick<DagRunRecord, "updatedAt" | "runID">
}
type NodeRow = { run_id: string; node_id: string; node_json: string; fingerprint: string; status: DagNodeRecord["status"]; attempt: number; result_json: string | null; error: string | null; execution_json: string | null; created_at: number; updated_at: number }

/** Runs that can still change; only these are tracked for incremental saves. */
const OPEN = new Set<DagRunRecord["status"]>(["running", "paused"])
const BASE_REVISION = Symbol("dag.baseRevision")
type PersistedRun = DagRunRecord & { [BASE_REVISION]?: number }
export function sameRunRevision(left: PersistedRun, right: PersistedRun): boolean {
  return left[BASE_REVISION] === right[BASE_REVISION]
}
export class DagWriteConflict extends Error {}
export type QuestionMutation = { readonly next: DagQuestion; readonly previous?: DagQuestion }
/** Internal synchronous enrollment in the run creation transaction, before any child can start. */
export type RunEnrollment = (db: Database, run: DagRunRecord, project: string) => void
type QuestionRow = {
  question_id: string; run_id: string; node_id: string; generation: number; fingerprint: string; attempt: number; token: string;
  session_id: string; agent: string; model: string; asking_message_id: string; call_id: string; question: string; created_at: number;
  parked_at: number | null; answer: string | null; answered_by: DagQuestion["answeredBy"] | null; answered_at: number | null;
  phase: DagQuestion["phase"]; continuation_message_id: string; error: string | null
}

function readQuestion(row: QuestionRow): DagQuestion {
  return { questionID: row.question_id, runID: row.run_id, nodeID: row.node_id, generation: row.generation,
    fingerprint: row.fingerprint, attempt: row.attempt, token: row.token, sessionID: row.session_id, agent: row.agent, model: row.model,
    askingMessageID: row.asking_message_id, callID: row.call_id, question: row.question, createdAt: row.created_at,
    phase: row.phase, continuationMessageID: row.continuation_message_id,
    ...(row.parked_at === null ? {} : { parkedAt: row.parked_at }),
    ...(row.answer === null ? {} : { answer: row.answer, answeredBy: row.answered_by!, answeredAt: row.answered_at! }),
    ...(row.error === null ? {} : { error: row.error }) }
}

function readNotice(value: string): DagNotice {
  const notice = parse<DagNotice>(value)
  return { ...notice, resume: notice.resume ?? false }
}

function parse<T>(value: string): T {
  return JSON.parse(value) as T
}

export function resolveDagDatabasePath(directory: string): string {
  return databasePath(directory)
}

export class DagStore {
  readonly path: string
  readonly project: string
  private readonly db: Database
  private readonly home: HomeRepoStore
  /**
   * What this connection knows the database holds for each open run: one stamp per stored row, and the same
   * stamp on the record object that was read from or written to it. A record carrying its row's current stamp is
   * already stored, so a save skips it. Stamps are trusted only while
   * `PRAGMA data_version` is unchanged, which is until another connection commits.
   */
  private readonly rows = new Map<string, { definition?: number; readonly nodes: Map<string, number> }>()
  private readonly stamps = new WeakMap<object, number>()
  private clock = 0
  private version = -1

  constructor(path: string, project: string) {
    this.path = path
    this.project = canonicalProject(project)
    this.db = openDatabase(path)
    this.home = new HomeRepoStore(path, this.db)
  }

  close(): void { this.db.close() }

  planTargets(runID: string): readonly PlanTargetManifest[] {
    return this.home.getPlanTargets(runID).map((row) => row.target as PlanTargetManifest)
  }

  reconcileClaims(): void { this.home.reconcileClaims() }

  createRun(run: DagRunRecord, events: readonly Omit<DagEvent, "eventID" | "sequence">[] = [], notices = false, planTargets?: DagPlanTargets, enroll?: RunEnrollment): readonly DagEvent[] {
    const committed = this.transaction(() => {
      this.db.run("INSERT INTO dag_runs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [run.runID, this.project, run.ownerSessionID, run.name, canonicalJson(run.definition), run.fingerprint, run.generation, run.status, run.createdAt, run.updatedAt])
      if (run.authorizedPlan && run.authorizedAtlasNodes) this.db.run("INSERT INTO dag_authorizations VALUES (?, ?, ?)", [run.runID, run.authorizedPlan, canonicalJson(run.authorizedAtlasNodes)])
      if (run.authorizedPlan && planTargets?.manifests.length) {
        this.home.savePlanTargets(run.runID, planTargets.manifests.map((target) => ({ commonDir: target.commonDir, target })))
        if (planTargets.claimIDs.length || planTargets.manifests.some((target) => target.claimID)) {
          if (planTargets.manifests.some((target, index) => target.claimID !== planTargets.claimIDs[index])) throw new Error("Plan claim does not match the manifest")
          this.home.activatePlanClaims(planTargets.claimIDs, run.runID, run.createdAt, { homeRoot: this.project, plan: run.authorizedPlan, targets: planTargets.manifests })
        }
      }
      for (const node of run.nodes) this.writeNode(run.runID, node, run.definition.directory ?? this.project)
      enroll?.(this.db, run, this.project)
      return this.writeEvents(run, events, notices)
    })
    ;(run as PersistedRun)[BASE_REVISION] = 0
    this.remember(run, true, run.nodes)
    return committed
  }

  saveRun(run: DagRunRecord, events: readonly Omit<DagEvent, "eventID" | "sequence">[] = [], steering: readonly DagSteerRequest[] = [], notices = false, questions: readonly QuestionMutation[] = [], anyProject = false): readonly DagEvent[] {
    const committed: DagEvent[] = []
    const written: DagNodeRecord[] = []
    let fresh = true
    this.transaction(() => {
      const project = anyProject ? this.ownerProject(run.runID) : this.owns(run.runID) ? this.project : undefined
      if (project === undefined) throw new Error("Unknown DAG run in this project")
      // Inside the write transaction nobody else can commit, so what is known now stays true until this commits.
      this.sync()
      const base = (run as PersistedRun)[BASE_REVISION]
      const changed = base === undefined ? 0 : this.db.run("UPDATE dag_run_revisions SET revision = revision + 1 WHERE run_id = ? AND revision = ?", [run.runID, base]).changes
      if (changed !== 1) throw new DagWriteConflict("Stale DAG run: read the current run before saving")
      if (run.authorizedPlan) {
        if (OPEN.has(run.status)) this.home.reacquireRunClaims(run.runID, run.updatedAt)
        else this.home.releaseClaimsByRun(run.runID, run.updatedAt)
      }
      const known = this.rows.get(run.runID)
      fresh = known?.definition === undefined || this.stamps.get(run.definition) !== known.definition
      if (fresh) {
        this.db.run("UPDATE dag_runs SET definition_json = ?, fingerprint = ?, generation = ?, status = ?, updated_at = ? WHERE run_id = ? AND project = ?", [canonicalJson(run.definition), run.fingerprint, run.generation, run.status, run.updatedAt, run.runID, project])
        // Removing a node is the definition's business; an unchanged definition keeps the same node ids.
        const ids = canonicalJson(run.nodes.map((node) => node.definition.id))
        this.db.run("DELETE FROM dag_nodes WHERE run_id = ? AND node_id NOT IN (SELECT value FROM json_each(?))", [run.runID, ids])
        this.db.run("DELETE FROM dag_node_runtime WHERE run_id = ? AND node_id NOT IN (SELECT value FROM json_each(?))", [run.runID, ids])
      } else {
        this.db.run("UPDATE dag_runs SET fingerprint = ?, generation = ?, status = ?, updated_at = ? WHERE run_id = ? AND project = ?", [run.fingerprint, run.generation, run.status, run.updatedAt, run.runID, project])
      }
      for (const node of run.nodes) {
        const stamp = this.stamps.get(node)
        if (stamp !== undefined && stamp === known?.nodes.get(node.definition.id)) continue
        this.writeNode(run.runID, node, run.definition.directory ?? project)
        written.push(node)
      }
      for (const request of steering) this.saveSteering(request)
      for (const mutation of questions) this.writeQuestion(run.runID, mutation)
      committed.push(...this.writeEvents(run, events, notices, questions.find(({ previous }) => !previous)?.next))
    })
    ;(run as PersistedRun)[BASE_REVISION] = (run as PersistedRun)[BASE_REVISION]! + 1
    this.remember(run, fresh, written)
    return committed
  }

  private writeEvents(run: DagRunRecord, events: readonly Omit<DagEvent, "eventID" | "sequence">[], notices: boolean, question?: DagQuestion): DagEvent[] {
    return events.map((event) => {
      if (event.runID !== run.runID) throw new Error("Event belongs to a different DAG run")
      // Cancellation revokes membership immediately, but is not a receipt for the host interrupts.
      if (event.type === "run.cancelled" && run.definition.managed) {
        this.db.run("INSERT INTO dag_managed_stops (run_id, generation, phase, failed_json) VALUES (?, ?, 'pending', '[]')", [run.runID, run.generation])
      }
      // Keep the latest dispatch, not a policy decision. The previous node can still
      // retain this session after handoff, or disappear on retry before its first turn.
      if (event.type === "node.started" && !run.definition.observed) {
        const node = run.nodes.find(n => n.definition.id === event.nodeID)
        const ref = node?.execution
        if (node && ref?.identity && (node.definition.kind ?? "agent") === "agent") {
          this.db.run("INSERT OR REPLACE INTO dag_session_dispatches (session_id, run_id, node_id, token, review) VALUES (?, ?, ?, ?, ?)",
            [ref.sessionID, run.runID, node.definition.id, ref.identity.token, Number(isReviewRole(node, run.definition))])
        }
      }
      const entry = this.writeEvent(event)
      this.writeAction({ runID: run.runID, nodeID: event.nodeID, kind: event.type,
        idempotencyKey: entry.eventID, payload: event.payload, createdAt: event.createdAt })
      const notice = notices ? noticeFor(entry, run, question) : undefined
      if (notice) this.db.run("INSERT INTO dag_notices VALUES (?, ?, ?)", [notice.eventID, notice.runID, canonicalJson(notice)])
      return entry
    })
  }

  ownerProject(runID: string): string | undefined {
    return this.db.query<{ project: string }, [string]>("SELECT project FROM dag_runs WHERE run_id = ?").get(runID)?.project
  }

  /** Only an explicit failure can be retried. Never steal a pending stop: its caller may still interrupt the session. */
  claimFailedStops(run: DagRunRecord) {
    return this.transaction(() => {
      const row = this.db.query<{ failed_json: string }, [string, number, string, string]>(`
        SELECT s.failed_json FROM dag_managed_stops s JOIN dag_runs r ON r.run_id=s.run_id AND r.generation=s.generation
        WHERE s.run_id=? AND s.generation=? AND s.phase='failed' AND r.project=? AND r.owner_session_id=? AND r.status='cancelled'
      `).get(run.runID, run.generation, this.project, run.ownerSessionID)
      if (!row) return
      const refs = parse<DagExecutionRef[]>(row.failed_json).map(ref => {
        const node = run.nodes.find(n => n.definition.id === ref.nodeID)
        if (node?.status !== "cancelled" || !ref.identity?.token || !ref.directory || ref.attempt !== node.attempt ||
          node.runtime?.identity.token !== ref.identity.token || canonicalJson(node.execution) !== canonicalJson(ref) ||
          !this.db.query("SELECT 1 FROM dag_session_dispatches WHERE session_id=? AND run_id=? AND node_id=? AND token=?")
            .get(ref.sessionID, run.runID, ref.nodeID, ref.identity.token)) throw new Error("Cannot confirm the cancelled team execution for stop recovery")
        return { node, ref }
      })
      if (!refs.length) throw new Error("Missing failed team stop targets")
      this.db.run("UPDATE dag_managed_stops SET phase='pending' WHERE run_id=?", [run.runID])
      return refs
    })
  }

  finishManagedStop(run: DagRunRecord, failed: readonly DagExecutionRef[], unconfirmed: boolean): void {
    const phase = unconfirmed ? "unconfirmed" : failed.length ? "failed" : "stopped"
    const result = this.db.run(`UPDATE dag_managed_stops SET phase=?, failed_json=? WHERE run_id=? AND generation=? AND phase='pending'
      AND EXISTS (SELECT 1 FROM dag_runs r WHERE r.run_id=dag_managed_stops.run_id AND r.generation=dag_managed_stops.generation
        AND r.project=? AND r.owner_session_id=? AND r.status='cancelled')`,
      [phase, canonicalJson(failed), run.runID, run.generation, this.project, run.ownerSessionID])
    if (result.changes !== 1) throw new Error("Team stop reservation changed before confirmation")
  }

  /** A dispatch belongs to the owner or to the session's actual checkout. Never return prompts or results. */
  scheduledSession(sessionID: string, local: boolean, runHint?: string) {
    type Dispatch = { run_id: string; node_id: string; token: string; review: number; execution_json: string | null; attempt: number; agent: string }
    const row = this.db.query<Dispatch, [string, number, string]>(`
      SELECT d.run_id, d.node_id, d.token, d.review, n.execution_json, n.attempt, json_extract(t.value_json, '$.identity.agent') AS agent
      FROM dag_session_dispatches d JOIN dag_runs r ON r.run_id = d.run_id
      LEFT JOIN dag_node_runtime t ON t.run_id = d.run_id AND t.node_id = d.node_id AND json_extract(t.value_json, '$.identity.token') = d.token
      LEFT JOIN dag_nodes n ON n.run_id = t.run_id AND n.node_id = t.node_id
      WHERE d.session_id = ? AND (? OR r.project = ?)
    `).get(sessionID, Number(local), this.project)
    if (!row) return this.legacyDispatch(sessionID, local, runHint)
    const execution = row.execution_json && parse<NonNullable<DagNodeRecord["execution"]>>(row.execution_json)
    if (!execution || execution.sessionID !== sessionID || !execution.directory || !row.agent || execution.identity?.agent !== row.agent
      || execution.identity.token !== row.token || execution.nodeID !== row.node_id || execution.attempt !== row.attempt) return "retired" as const
    return { runID: row.run_id, nodeID: row.node_id, attempt: row.attempt, token: row.token, agent: row.agent, directory: execution.directory, review: !!row.review }
  }

  /** Pre-index sessions: a turn receipt or a hint locates a candidate run, never the role or the winning execution. */
  private legacyDispatch(sessionID: string, local: boolean, runHint?: string) {
    const turn = this.db.query<{ run_id: string }, [string]>("SELECT run_id FROM dag_turn_deliveries WHERE session_id = ? LIMIT 1").get(sessionID)
    const runID = turn?.run_id ?? runHint
    if (!runID || (!local && this.ownerProject(runID) !== this.project)) return undefined
    const run = this.getRun(runID, true)
    if (!run || run.definition.observed) return undefined
    const matches = run.nodes.filter(node => node.execution?.sessionID === sessionID)
    if (!matches.length && !turn) return undefined
    // Without a dispatch pointer an ambiguous handoff must not select a historical primary.
    const node = matches.length === 1 ? matches[0] : undefined
    const ref = node?.execution, identity = ref?.identity
    if (!node || !ref?.directory || !identity || identity.token !== node.runtime?.identity.token || identity.agent !== node.definition.agent
      || ref.attempt !== node.attempt || ref.nodeID !== node.definition.id || (node.definition.kind ?? "agent") !== "agent") return "retired" as const
    return { runID, nodeID: ref.nodeID, attempt: ref.attempt, token: identity.token, agent: identity.agent, directory: ref.directory, review: isReviewRole(node, run.definition) }
  }

  recordTurnDelivery(runID: string, turn: DagTurnIdentity, deliveredAt: number): void {
    this.db.run("INSERT OR IGNORE INTO dag_turn_deliveries VALUES (?, ?, ?, ?, ?)", [runID, turn.sessionID, turn.token, turn.messageID, deliveredAt])
  }

  turnDeliveredAt(turn: DagTurnIdentity): number | undefined {
    return this.db.query<{ delivered_at: number }, [string, string, string]>("SELECT delivered_at FROM dag_turn_deliveries WHERE session_id = ? AND token = ? AND message_id = ?")
      .get(turn.sessionID, turn.token, turn.messageID)?.delivered_at
  }

  questions(runID: string, nodeID?: string, anyProject = false): readonly DagQuestion[] {
    if (!anyProject && !this.owns(runID)) return []
    return this.db.query<QuestionRow, [string, string | null, string | null]>(
      "SELECT * FROM dag_questions WHERE run_id = ? AND (? IS NULL OR node_id = ?) ORDER BY rowid",
    ).all(runID, nodeID ?? null, nodeID ?? null).map(readQuestion)
  }

  private writeQuestion(runID: string, { next, previous }: QuestionMutation): void {
    if (runID !== next.runID) throw new Error("Question belongs to a different DAG run")
    if (!previous) {
      this.db.run("INSERT INTO dag_questions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [next.questionID, runID, next.nodeID, next.generation, next.fingerprint, next.attempt, next.token, next.sessionID,
          next.agent, next.model, next.askingMessageID, next.callID, next.question, next.createdAt, next.parkedAt ?? null,
          next.answer ?? null, next.answeredBy ?? null, next.answeredAt ?? null, next.phase, next.continuationMessageID, next.error ?? null])
      return
    }
    const changed = this.db.run(`UPDATE dag_questions SET parked_at = ?, answer = ?, answered_by = ?, answered_at = ?, phase = ?, error = ?
      WHERE run_id = ? AND question_id = ? AND phase = ? AND parked_at IS ? AND answer IS ?`,
      [next.parkedAt ?? null, next.answer ?? null, next.answeredBy ?? null, next.answeredAt ?? null, next.phase, next.error ?? null,
        runID, previous.questionID, previous.phase, previous.parkedAt ?? null, previous.answer ?? null]).changes
    if (changed !== 1) throw new DagWriteConflict("Question changed before commit")
  }

  /** Foreign reads are for verified child lineage and active child operations. */
  getRun(runID: string, anyProject = false): DagRunRecord | undefined {
    return this.db.transaction(() => this.readRun(runID, anyProject))()
  }

  private readRun(runID: string, anyProject: boolean): PersistedRun | undefined {
    const version = this.dataVersion()
    const row = (anyProject ? this.db.query("SELECT * FROM dag_runs WHERE run_id = ?").get(runID) : this.db.query("SELECT * FROM dag_runs WHERE run_id = ? AND project = ?").get(runID, this.project)) as RunRow | null
    if (!row) return undefined
    const revision = this.db.query("SELECT revision FROM dag_run_revisions WHERE run_id = ?").get(runID) as { revision: number }
    const nodeRows = this.db.query("SELECT * FROM dag_nodes WHERE run_id = ? ORDER BY node_id").all(runID) as NodeRow[]
    const definition = parse<DagDefinition>(row.definition_json)
    const positions = new Map(definition.nodes.map((node, index) => [node.id, index]))
    nodeRows.sort((left, right) => (positions.get(left.node_id) ?? Infinity) - (positions.get(right.node_id) ?? Infinity))
    const runtimeRows = this.db.query("SELECT node_id, value_json FROM dag_node_runtime WHERE run_id = ?").all(runID) as Array<{ node_id: string; value_json: string }>
    const runtime = new Map(runtimeRows.map((row) => [row.node_id, parse<NonNullable<DagNodeRecord["runtime"]>>(row.value_json)]))
    const recoveryRows = this.db.query("SELECT node_id, value_json FROM dag_node_recovery WHERE run_id = ?").all(runID) as Array<{ node_id: string; value_json: string }>
    const recovery = new Map(recoveryRows.map((row) => [row.node_id, parse<NonNullable<DagNodeRecord["recovery"]>>(row.value_json)]))
    const authorization = this.db.query("SELECT plan, atlas_nodes_json FROM dag_authorizations WHERE run_id = ?").get(runID) as { plan: string; atlas_nodes_json: string } | null
    const nodes = nodeRows.map((node) => ({
      definition: parse<DagNodeRecord["definition"]>(node.node_json), fingerprint: node.fingerprint,
      status: node.status, attempt: node.attempt,
      ...(runtime.has(node.node_id) ? { runtime: runtime.get(node.node_id)! } : {}),
      ...(recovery.has(node.node_id) ? { recovery: recovery.get(node.node_id)! } : {}),
      ...(node.result_json ? { result: parse<NonNullable<DagNodeRecord["result"]>>(node.result_json) } : {}),
      ...(node.error ? { error: node.error } : {}),
      ...(node.execution_json ? { execution: parse<NonNullable<DagNodeRecord["execution"]>>(node.execution_json) } : {}),
      createdAt: node.created_at, updatedAt: node.updated_at,
    }))
    // These records are what the database holds, unless another connection committed while the rows were read.
    if (!anyProject && OPEN.has(row.status) && this.dataVersion() === version) {
      this.sync()
      const known = this.rows.get(runID) ?? { nodes: new Map<string, number>() }
      this.rows.set(runID, known)
      this.stamps.set(definition, known.definition ??= ++this.clock)
      for (const node of nodes) {
        const stamp = known.nodes.get(node.definition.id) ?? ++this.clock
        known.nodes.set(node.definition.id, stamp)
        this.stamps.set(node, stamp)
      }
    }
    return {
      [BASE_REVISION]: revision.revision,
      runID: row.run_id, ownerSessionID: row.owner_session_id, name: row.name,
      ...(authorization ? { authorizedPlan: authorization.plan, authorizedAtlasNodes: parse<Record<string, string>>(authorization.atlas_nodes_json) } : {}),
      definition, fingerprint: row.fingerprint,
      generation: row.generation, status: row.status, createdAt: row.created_at, updatedAt: row.updated_at,
      nodes,
    }
  }

  listRuns(ownerSessionID?: string, options: ListRunsOptions = {}): readonly DagRunRecord[] {
    const conditions = ["project = ?", ...(ownerSessionID === undefined ? [] : ["owner_session_id = ?"]), ...(options.open ? ["status IN ('running', 'paused')"] : [])]
    const params: Array<string | number> = [this.project, ...(ownerSessionID === undefined ? [] : [ownerSessionID])]
    if (options.cursor) {
      conditions.push("(updated_at, run_id) < (?, ?)")
      params.push(options.cursor.updatedAt, options.cursor.runID)
    }
    const limit = options.limit === undefined ? "" : " LIMIT ?"
    if (options.limit !== undefined) params.push(options.limit)
    return this.db.transaction(() => {
      const rows = this.db.query<{ run_id: string }, (string | number)[]>(
        `SELECT run_id FROM dag_runs WHERE ${conditions.join(" AND ")} ORDER BY updated_at DESC, run_id DESC${limit}`,
      ).all(...params)
      return rows.map((row) => this.readRun(row.run_id, false)!)
    })()
  }

  countRuns(ownerSessionID: string): number {
    return this.db.query<{ total: number }, [string, string]>(
      "SELECT COUNT(*) AS total FROM dag_runs WHERE project = ? AND owner_session_id = ?",
    ).get(this.project, ownerSessionID)!.total
  }

  /** Projects in which this owner has a scheduled run that is running, whichever location serves it. */
  runningProjects(ownerSessionID: string): readonly string[] {
    const rows = this.db.query(`SELECT DISTINCT project FROM dag_runs WHERE owner_session_id = ? AND status = 'running'
      AND COALESCE(json_extract(definition_json, '$.observed'), 0) <> 1`).all(ownerSessionID) as Array<{ project: string }>
    return rows.map((row) => row.project)
  }

  /** The observed run an owner already records for an observed batch, if one exists. */
  observedRun(ownerSessionID: string, batch: { readonly kind: string; readonly id: string }): DagRunRecord | undefined {
    const row = this.db.query(`SELECT run_id FROM dag_runs WHERE project = ? AND owner_session_id = ? AND json_extract(definition_json, '$.observed') = 1
      AND json_extract(definition_json, '$.observedBatch.kind') = ? AND json_extract(definition_json, '$.observedBatch.id') = ?
      ORDER BY updated_at DESC LIMIT 1`).get(this.project, ownerSessionID, batch.kind, batch.id) as { run_id: string } | null
    return row ? this.getRun(row.run_id) : undefined
  }

  recovery(runID: string, nodeID: string): DagNodeRecord["recovery"] {
    if (!this.owns(runID)) return undefined
    const row = this.db.query("SELECT value_json FROM dag_node_recovery WHERE run_id = ? AND node_id = ?").get(runID, nodeID) as { value_json: string } | null
    return row ? parse<NonNullable<DagNodeRecord["recovery"]>>(row.value_json) : undefined
  }

  steering(runID: string, anyProject = false): readonly DagSteerRequest[] {
    if (!anyProject && !this.owns(runID)) return []
    const rows = this.db.query("SELECT value_json FROM dag_steering WHERE run_id = ? ORDER BY rowid").all(runID) as Array<{ value_json: string }>
    return rows.map((row) => parse<DagSteerRequest>(row.value_json))
  }

  saveSteering(request: DagSteerRequest): void {
    if (!this.owns(request.runID)) throw new Error("Unknown DAG run in this project")
    this.db.run("INSERT INTO dag_steering VALUES (?, ?, ?) ON CONFLICT(run_id, request_id) DO UPDATE SET value_json = excluded.value_json", [request.runID, request.requestID, canonicalJson(request)])
  }

  notices(runID?: string): readonly DagNotice[] {
    const rows = this.db.query(`SELECT n.value_json FROM dag_notices n JOIN dag_runs r ON r.run_id = n.run_id
      WHERE r.project = ? AND (? IS NULL OR n.run_id = ?) ORDER BY n.rowid`).all(this.project, runID ?? null, runID ?? null) as Array<{ value_json: string }>
    return rows.map((row) => readNotice(row.value_json))
  }

  notice(eventID: string, foreignRunID?: string): DagNotice | undefined {
    const row = this.db.query(`SELECT n.value_json FROM dag_notices n JOIN dag_runs r ON r.run_id = n.run_id
      WHERE n.event_id = ? AND (r.project = ? OR n.run_id = ?)`).get(eventID, this.project, foreignRunID ?? null) as { value_json: string } | null
    return row ? readNotice(row.value_json) : undefined
  }

  /** Notices a restart still has to deliver or reconcile. */
  undeliveredNotices(): readonly DagNotice[] {
    const rows = this.db.query(`SELECT n.value_json FROM dag_notices n JOIN dag_runs r ON r.run_id = n.run_id
      WHERE r.project = ? AND json_extract(n.value_json, '$.state') <> 'admitted' ORDER BY n.rowid`).all(this.project) as Array<{ value_json: string }>
    return rows.map((row) => readNotice(row.value_json))
  }

  transitionNotice(notice: DagNotice, foreignRunID?: string): boolean {
    let changed = false
    this.transaction(() => {
      if ((notice.runID !== foreignRunID && !this.owns(notice.runID)) || notice.state === "pending") return
      const previous = notice.state === "reserved" ? ["pending"] : notice.state === "admitted" ? ["reserved", "unresolved"] : ["reserved"]
      changed = this.db.run(`UPDATE dag_notices SET value_json = ? WHERE event_id = ? AND run_id = ?
        AND json_extract(value_json, '$.state') IN (SELECT value FROM json_each(?))`,
        [canonicalJson(notice), notice.eventID, notice.runID, JSON.stringify(previous)]).changes === 1
      if (changed && notice.state === "admitted") this.db.run("UPDATE dag_events SET delivered_at = ? WHERE event_id = ? AND run_id = ?", [Date.now(), notice.eventID, notice.runID])
    })
    return changed
  }

  /** A native dispatch belongs to its original project, not the owner's current location. */
  observedProject(owner: string, child: string): string | undefined {
    const rows = this.db.query(`SELECT DISTINCT r.project FROM dag_runs r JOIN dag_nodes n ON n.run_id = r.run_id
      WHERE r.owner_session_id = ? AND json_extract(r.definition_json, '$.observed') = 1
      AND json_extract(n.execution_json, '$.sessionID') = ? LIMIT 2`).all(owner, child) as { project: string }[]
    return rows.length === 1 ? rows[0].project : undefined
  }

  /** The observed-run node whose child is this session, newest first. */
  observedNode(sessionID: string): { readonly runID: string; readonly nodeID: string; readonly ownerSessionID: string } | undefined {
    const row = this.db.query(`SELECT n.run_id, n.node_id, r.owner_session_id FROM dag_nodes n JOIN dag_runs r ON r.run_id = n.run_id
      WHERE r.project = ? AND json_extract(r.definition_json, '$.observed') = 1 AND json_extract(n.execution_json, '$.sessionID') = ?
      ORDER BY n.updated_at DESC LIMIT 1`).get(this.project, sessionID) as { run_id: string; node_id: string; owner_session_id: string } | null
    return row ? { runID: row.run_id, nodeID: row.node_id, ownerSessionID: row.owner_session_id } : undefined
  }

  private writeAction(action: Omit<DagAction, "actionID">): boolean {
    const result = this.db.run("INSERT OR IGNORE INTO dag_actions VALUES (?, ?, ?, ?, ?, ?, ?)", [randomUUID(), action.runID, action.nodeID ?? null, action.kind, action.idempotencyKey, action.payload === undefined ? null : canonicalJson(action.payload), action.createdAt])
    return result.changes > 0
  }

  private writeEvent(event: Omit<DagEvent, "eventID" | "sequence">): DagEvent {
    const row = this.db.query("SELECT COALESCE(MAX(sequence), 0) AS sequence FROM dag_events WHERE run_id = ?").get(event.runID) as { sequence: number }
    const full = { ...event, eventID: randomUUID(), sequence: row.sequence + 1 }
    this.db.run("INSERT INTO dag_events VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)", [full.eventID, full.runID, full.sequence, full.type, full.nodeID ?? null, full.generation, full.payload === undefined ? null : canonicalJson(full.payload), full.createdAt])
    return full
  }

  events(runID: string, after = 0): readonly DagEvent[] {
    if (!this.owns(runID)) return []
    const rows = this.db.query("SELECT * FROM dag_events WHERE run_id = ? AND sequence > ? ORDER BY sequence").all(runID, after) as Array<{ event_id: string; run_id: string; sequence: number; event_type: DagEvent["type"]; node_id: string | null; generation: number; payload_json: string | null; created_at: number }>
    return rows.map((row) => ({ eventID: row.event_id, runID: row.run_id, sequence: row.sequence, type: row.event_type, generation: row.generation, createdAt: row.created_at, ...(row.node_id ? { nodeID: row.node_id } : {}), ...(row.payload_json ? { payload: parse<JsonValue>(row.payload_json) } : {}) }))
  }

  /** Detail readers need ordering and times, never event payloads (e.g. a private reply). */
  recentNodeEvents(run: DagRunRecord) {
    type Row = Pick<DagEvent, "type" | "createdAt"> & { nodeID: string }
    const rows = this.db.query<Row, [string, string, string, number]>(`
      SELECT e.node_id AS nodeID, e.event_type AS type, e.created_at AS createdAt
      FROM dag_events e JOIN dag_runs r ON r.run_id = e.run_id AND r.generation = e.generation
      WHERE r.project = ? AND r.owner_session_id = ? AND e.run_id = ? AND e.generation = ? AND e.node_id IS NOT NULL
      ORDER BY e.sequence DESC LIMIT 200`).all(this.project, run.ownerSessionID, run.runID, run.generation)
    return rows.reverse()
  }

  private owns(runID: string): boolean {
    return this.db.query("SELECT 1 FROM dag_runs WHERE run_id = ? AND project = ?").get(runID, this.project) !== null
  }

  worktreeSources(runID: string) {
    const rows = this.db.query<{ node_id: string; directory: string; pin_json: string | null; materialized: number }, [string]>(
      "SELECT node_id, directory, pin_json, materialized FROM dag_worktree_sources WHERE run_id = ?").all(runID)
    return new Map(rows.map((row) => [row.node_id, { directory: row.directory, pin: row.pin_json ? parse<DagBasePin>(row.pin_json) : undefined, materialized: Boolean(row.materialized) }]))
  }

  markWorktreeMaterialized(runID: string, nodeID: string, directory: string, pin?: DagBasePin): void {
    const updated = this.db.run(`UPDATE dag_worktree_sources SET materialized = 1
      WHERE run_id = ? AND node_id = ? AND directory = ? AND pin_json IS ?`, [runID, nodeID, directory, pin ? canonicalJson(pin) : null])
    if (!updated.changes) throw new Error(`Worktree source changed during creation: ${nodeID}`)
  }

  private writeNode(runID: string, node: DagNodeRecord, runDirectory: string): void {
    if (node.definition.worktree) this.db.run(`INSERT INTO dag_worktree_sources VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(run_id,node_id) DO UPDATE SET directory=excluded.directory, pin_json=excluded.pin_json, materialized=excluded.materialized
      WHERE dag_worktree_sources.materialized = 0`, [runID, node.definition.id, node.definition.directory ?? runDirectory,
      node.definition.basePin ? canonicalJson(node.definition.basePin) : null, Number(Boolean(node.execution?.directory || node.result))])
    if (node.recovery) this.db.run("INSERT INTO dag_node_recovery VALUES (?, ?, ?) ON CONFLICT(run_id, node_id) DO UPDATE SET value_json = excluded.value_json", [runID, node.definition.id, canonicalJson(node.recovery)])
    if (node.runtime) this.db.run("INSERT INTO dag_node_runtime VALUES (?, ?, ?) ON CONFLICT(run_id, node_id) DO UPDATE SET value_json = excluded.value_json", [runID, node.definition.id, canonicalJson(node.runtime)])
    else this.db.run("DELETE FROM dag_node_runtime WHERE run_id = ? AND node_id = ?", [runID, node.definition.id])
    this.db.run("INSERT INTO dag_nodes VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(run_id, node_id) DO UPDATE SET node_json = excluded.node_json, fingerprint = excluded.fingerprint, status = excluded.status, attempt = excluded.attempt, result_json = excluded.result_json, error = excluded.error, execution_json = excluded.execution_json, updated_at = excluded.updated_at",
      [runID, node.definition.id, canonicalJson(node.definition), node.fingerprint, node.status, node.attempt, node.result ? canonicalJson(node.result) : null, node.error ?? null, node.execution ? canonicalJson(node.execution) : null, node.createdAt ?? Date.now(), node.updatedAt ?? Date.now()])
  }

  private dataVersion(): number {
    return (this.db.query("PRAGMA data_version").get() as { data_version: number }).data_version
  }

  /** Forgets every stamp once another connection has committed: its rows are no longer what this one wrote. */
  private sync(): void {
    const version = this.dataVersion()
    if (version === this.version) return
    this.version = version
    this.rows.clear()
  }

  /** Stamps what a committed write stored. A finished run is forgotten: its next save, if any, writes it whole. */
  private remember(run: DagRunRecord, definition: boolean, written: readonly DagNodeRecord[]): void {
    if (!OPEN.has(run.status)) { this.rows.delete(run.runID); return }
    const known = this.rows.get(run.runID) ?? { nodes: new Map<string, number>() }
    this.rows.set(run.runID, known)
    if (definition) {
      this.stamps.set(run.definition, known.definition = ++this.clock)
      const kept = new Set(run.nodes.map((node) => node.definition.id))
      for (const id of known.nodes.keys()) if (!kept.has(id)) known.nodes.delete(id)
    }
    for (const node of written) {
      const stamp = ++this.clock
      known.nodes.set(node.definition.id, stamp)
      this.stamps.set(node, stamp)
    }
  }

  private transaction<Value>(fn: () => Value): Value {
    this.db.exec("BEGIN IMMEDIATE")
    try { const value = fn(); this.db.exec("COMMIT"); return value } catch (error) { this.db.exec("ROLLBACK"); throw error }
  }
}
