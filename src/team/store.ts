import type { Database } from "bun:sqlite"
import type { RunEnrollment } from "../dag/store"
import type { DagChildIdentity, DagDefinition } from "../dag/types"
import { canonicalProject } from "../shared/paths"
import { openDatabase } from "../state/database"
import { applyAction, type BoardAction } from "./board"
import type { TeamBoard, TeamView } from "./types"

export type TeamTarget = Pick<DagDefinition, "directory" | "reference" | "baseRef"> & { worktree: boolean }
type TeamRow = { id: string; owner: string; board: string; target: string }
type Actor = { id: string; runID?: string; attempt?: number }
type Action = BoardAction | { action: "status" }
const live = (status: string) => status === "running" || status === "paused"

function owned(db: Database, project: string, owner: string, id?: string) {
  return db.query<TeamRow, [string, string, string | null, string | null]>(`SELECT * FROM teams
    WHERE project = ? AND owner = ? AND (? IS NULL OR id = ?) ORDER BY rowid DESC LIMIT 1`).get(project, owner, id ?? null, id ?? null)
}

// A single durable flag per recipient. Reading the dashboard is not an acknowledgement.
function inbox(db: Database, teamID: string, recipient: string) {
  return !!db.query("SELECT 1 FROM team_inbox WHERE team_id=? AND recipient=?").get(teamID, recipient)
}

function readTeam(db: Database, row: TeamRow) {
  const board: TeamBoard = JSON.parse(row.board)
  const runs: TeamView["runs"] = []
  const internalStop = db.query<{ runID: string; phase: string }, [string]>(`SELECT rt.run_id runID, json_extract(rt.value_json,'$.managedStop') phase
    FROM team_runs t JOIN dag_node_runtime rt ON rt.run_id=t.run_id WHERE t.team_id=? AND json_extract(rt.value_json,'$.managedStop') IS NOT NULL`).all(row.id)
  // A settled execution cannot hold a claim indefinitely. Keep it blocked for explicit
  // reconciliation: blindly reassigning a partly executed write could duplicate effects.
  const nodes = db.query<{ runID: string; status: string; id: string; state: string; attempt: number }, [string]>(`
    SELECT r.run_id runID, CASE WHEN r.status='cancelled' AND s.phase IS NOT 'stopped'
      THEN 'stop_' || COALESCE(s.phase,'unconfirmed') ELSE r.status END status, n.node_id id, n.status state, n.attempt
    FROM team_runs t JOIN dag_runs r ON r.run_id=t.run_id JOIN dag_nodes n ON n.run_id=t.run_id
    LEFT JOIN dag_managed_stops s ON s.run_id=r.run_id AND s.generation=r.generation
    WHERE t.team_id=? ORDER BY t.rowid, n.rowid`).all(row.id)
  for (const node of nodes) {
    if (runs.at(-1)?.runID !== node.runID) runs.push({ runID: node.runID, status: node.status, members: [] })
    runs.at(-1)!.members.push({ id: node.id, status: node.state })
  }
  for (const run of runs) {
    const stop = internalStop.find(s => s.runID === run.runID)
    if (stop && !live(run.status)) run.status = `stop_${stop.phase}`
  }
  for (const task of board.tasks) {
    if (task.status !== "working") continue
    const node = nodes.find(n => n.runID === task.runID && n.id === task.owner && n.attempt === task.attempt)
    if (node && live(node.status) && ["starting", "running", "waiting_input"].includes(node.state)) continue
    task.status = "blocked"
    task.interrupted = true
    task.report = "Claim interrupted. Inspect the previous execution and any partial changes before reopening."
  }
  return { board, runs, target: JSON.parse(row.target) as TeamTarget }
}

function requireSettled(runs: TeamView["runs"]) {
  if (runs.some(run => live(run.status))) throw new Error("A team wave is still active. Let it settle or cancel it with flow_control first.")
  const fenced = runs.find(run => run.status.startsWith("stop_"))
  if (fenced) {
    const next = fenced.status === "stop_failed" ? "Retry the failed stops with flow_control cancel on this run."
      : fenced.status === "stop_pending" ? "Check team_lead status when cancellation finishes. An interrupted stop stays blocked."
      : "Child stops cannot be confirmed. Inspect the affected sessions; this wave cannot be retried automatically."
    throw new Error(`Team wave ${fenced.runID}: ${fenced.status}. ${next}`)
  }
}

/** The controller invokes this only inside its BEGIN IMMEDIATE transaction. No
 * scheduler side effect or asynchronous host call may occur inside enrollment. */
export function enrollTeam(board: TeamBoard, target: TeamTarget, previous?: string, wake?: string): RunEnrollment {
  return (db, run, project) => {
    const owner = run.ownerSessionID
    const roster = board.members.filter(m => !wake || m.id === wake)
    if (!roster.length || (wake && !previous) || !run.definition.managed || run.definition.managedPrevious !== previous || run.nodes.length !== roster.length || roster.some(m =>
      !run.nodes.some(n => n.definition.id === m.id && n.definition.agent === m.agent))) throw new Error("Invalid team wave")
    if (previous) {
      const row = owned(db, project, owner, board.id)
      if (!row) throw new Error("Unknown team")
      const current = readTeam(db, row)
      requireSettled(current.runs)
      const work = wake ? inbox(db, row.id, wake) : current.board.tasks.some(t => t.status === "ready")
      if (current.board.status !== "active" || current.runs.at(-1)?.runID !== previous || !work)
        throw new Error("Stale wave or no ready work. Inspect the team board.")
      if (current.runs.length >= 64) throw new Error("Team wave limit reached")
    } else {
      if (db.query("SELECT 1 FROM teams WHERE project=? AND owner=? AND active=1").get(project, owner)) throw new Error("An active team already exists. Use team_lead status.")
      db.run("INSERT INTO teams (id,project,owner,active,board,target) VALUES (?,?,?,1,?,?)",
        [board.id, project, owner, JSON.stringify(board), JSON.stringify(target)])
    }
    db.run("INSERT INTO team_runs (team_id,run_id) VALUES (?,?)", [board.id, run.runID])
  }
}

export class TeamStore {
  private readonly db: Database
  private readonly project: string

  constructor(path: string, directory: string) {
    this.project = canonicalProject(directory)
    this.db = openDatabase(path)
    this.db.exec(`CREATE TABLE IF NOT EXISTS teams (
      id TEXT PRIMARY KEY, project TEXT NOT NULL, owner TEXT NOT NULL, active INTEGER NOT NULL,
      board TEXT NOT NULL, target TEXT NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS teams_active ON teams(project,owner) WHERE active=1;
      CREATE INDEX IF NOT EXISTS teams_owner ON teams(project,owner);
      CREATE TABLE IF NOT EXISTS team_runs (
        team_id TEXT NOT NULL REFERENCES teams(id), run_id TEXT PRIMARY KEY REFERENCES dag_runs(run_id));
      CREATE INDEX IF NOT EXISTS team_runs_team ON team_runs(team_id);
      CREATE TABLE IF NOT EXISTS team_inbox (
        team_id TEXT NOT NULL REFERENCES teams(id), recipient TEXT NOT NULL, PRIMARY KEY(team_id,recipient));`)
  }

  close() { this.db.close() }

  pending(owner: string, member?: DagChildIdentity) {
    if (!member) return !!this.db.query(`SELECT 1 FROM teams t JOIN team_inbox i ON i.team_id=t.id
      WHERE t.project=? AND t.owner=? AND t.active=1 AND i.recipient='lead'`).get(this.project, owner)
    return !!this.db.query(`SELECT 1 FROM team_inbox i JOIN team_runs w ON w.team_id=i.team_id
      JOIN dag_session_dispatches d ON d.run_id=w.run_id AND d.node_id=i.recipient
      WHERE d.session_id=? AND d.run_id=? AND d.node_id=? AND d.token=?`)
      .get(member.sessionID, member.runID, member.nodeID, member.token)
  }

  leadStatus(owner: string, id?: string) {
    return this.transaction(() => {
      const row = owned(this.db, this.project, owner, id)
      if (!row) return { team: null, pendingMail: [] }
      const { board, runs } = readTeam(this.db, row)
      const pendingMail = board.members.filter(m => inbox(this.db, row.id, m.id)).map(m => m.id)
      this.db.run("DELETE FROM team_inbox WHERE team_id=? AND recipient='lead'", [row.id])
      return { team: { ...board, runs }, pendingMail }
    })
  }

  dashboard(owner: string, runID?: string): TeamView | undefined {
    if (runID === undefined) return this.latest(owner)
    const wave = this.db.query<{ team_id: string }, [string]>("SELECT team_id FROM team_runs WHERE run_id=?").get(runID)
    // Never fall back to the newest team for an unrelated or unavailable wave.
    return wave ? this.latest(owner, wave.team_id) : undefined
  }

  latest(owner: string, id?: string): TeamView | undefined {
    return this.db.transaction(() => {
      const row = owned(this.db, this.project, owner, id)
      if (!row) return undefined
      const { board, runs } = readTeam(this.db, row)
      return { ...board, runs }
    })()
  }

  dispatch(owner: string, id: string) {
    const row = owned(this.db, this.project, owner, id)
    if (!row) throw new Error("Unknown team")
    const current = readTeam(this.db, row)
    requireSettled(current.runs)
    return current
  }

  active(owner: string) {
    return !!this.db.query("SELECT 1 FROM teams WHERE project=? AND owner=? AND active=1").get(this.project, owner)
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE")
    try { const result = fn(); this.db.exec("COMMIT"); return result }
    catch (error) { this.db.exec("ROLLBACK"); throw error }
  }

  lead(owner: string, id: string, action: BoardAction) {
    return this.transaction(() => {
      const row = owned(this.db, this.project, owner, id)
      if (!row) throw new Error("Unknown team")
      return this.apply(row, { id: "lead" }, action)
    })
  }

  member(identity: DagChildIdentity, agent: string, action: Action, inputRevision = 0) {
    return this.transaction(() => {
      // Recheck the exact live dispatch under the same write lock as the claim.
      // A copied prompt, session metadata, or a retired execution is insufficient.
      const row = this.db.query<TeamRow & { attempt: number }, (string | number)[]>(`SELECT t.*, n.attempt FROM teams t
        JOIN team_runs w ON w.team_id=t.id JOIN dag_runs r ON r.run_id=w.run_id AND r.project=t.project AND r.owner_session_id=t.owner
        JOIN dag_nodes n ON n.run_id=w.run_id JOIN dag_session_dispatches d ON d.run_id=n.run_id AND d.node_id=n.node_id
        JOIN dag_node_runtime rt ON rt.run_id=n.run_id AND rt.node_id=n.node_id AND json_extract(rt.value_json,'$.identity.token')=d.token
        WHERE t.active=1 AND r.status IN ('running','paused') AND n.status='running' AND w.run_id=? AND n.node_id=?
        AND d.session_id=? AND d.token=? AND json_extract(n.execution_json,'$.sessionID')=d.session_id
        AND json_extract(n.execution_json,'$.identity.token')=d.token AND json_extract(n.execution_json,'$.identity.agent')=?
        AND json_extract(n.execution_json,'$.attempt')=n.attempt AND json_extract(n.execution_json,'$.directory')=?
        AND json_extract(rt.value_json,'$.inputRevision')=? AND json_extract(rt.value_json,'$.initial')='admitted'
        AND NOT EXISTS (SELECT 1 FROM dag_questions q WHERE q.run_id=n.run_id AND q.node_id=n.node_id
          AND q.token=d.token AND q.phase IN ('open','reserved','unresolved'))`)
        .get(identity.runID, identity.nodeID, identity.sessionID, identity.token, agent, identity.directory, inputRevision)
      if (!row) throw new Error("No live team membership")
      const team = this.apply(row, { id: identity.nodeID, runID: identity.runID, attempt: row.attempt }, action)
      if (!team.members.some(m => m.id === identity.nodeID && m.agent === agent)) throw new Error("Team member lane changed")
      if (action.action === "status") this.db.run("DELETE FROM team_inbox WHERE team_id=? AND recipient=?", [row.id, identity.nodeID])
      return { owner: row.owner, team: { ...team, messages: team.messages.filter(m => m.to === identity.nodeID || m.from === identity.nodeID) } }
    })
  }

  private apply(row: TeamRow, actor: Actor, action: Action): TeamView {
    const { board, runs } = readTeam(this.db, row)
    if (action.action === "status") return { ...board, runs }
    if (action.action === "complete" || action.action === "cancel") requireSettled(runs)
    if (action.action === "reopen" && board.tasks.some(t => t.id === action.task && t.interrupted)) requireSettled(runs)
    const next = applyAction(board, actor, action)
    if (action.action === "send" && action.to !== actor.id) {
      this.db.run("INSERT OR IGNORE INTO team_inbox(team_id,recipient) VALUES (?,?)", [row.id, action.to])
      // Eviction from the bounded mailbox must not leave a wakeable empty inbox.
      this.db.run("DELETE FROM team_inbox WHERE team_id=? AND recipient NOT IN (SELECT value FROM json_each(?))",
        [row.id, JSON.stringify(next.messages.filter(m => m.from !== m.to).map(m => m.to))])
    }
    if (next.status !== "active") this.db.run("DELETE FROM team_inbox WHERE team_id=?", [row.id])
    this.db.run("UPDATE teams SET active=?, board=? WHERE id=?", [Number(next.status === "active"), JSON.stringify(next), row.id])
    return { ...next, runs }
  }
}
