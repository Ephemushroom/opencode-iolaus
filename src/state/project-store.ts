import type { Database } from "bun:sqlite"
import type { Observation } from "../projects/identity"
import { projectID } from "../projects/schema"
import { ProjectError } from "../projects/errors"
import { openDatabase } from "./database"

type Selection = { joined?: string; focus?: string; left: boolean }
type Action = "join" | "leave" | "focus" | "unfocus" | "close" | "reopen"
type Link = { home: string; id: string; revision: string }

export class ProjectStore {
  readonly db: Database

  constructor(path: string) {
    this.db = openDatabase(path)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS workspace_project_observations (
        home TEXT NOT NULL, id TEXT NOT NULL, slot TEXT NOT NULL, directory TEXT NOT NULL,
        file TEXT NOT NULL, common TEXT NOT NULL, admin TEXT NOT NULL, host TEXT NOT NULL,
        PRIMARY KEY(home,id,slot,directory,file,common,admin,host)
      );
      CREATE INDEX IF NOT EXISTS project_observation_path ON workspace_project_observations(directory);
      CREATE INDEX IF NOT EXISTS project_observation_file ON workspace_project_observations(file);
      CREATE INDEX IF NOT EXISTS project_observation_common ON workspace_project_observations(common);
      CREATE INDEX IF NOT EXISTS project_observation_host ON workspace_project_observations(host);
      CREATE TABLE IF NOT EXISTS workspace_project_sessions (
        home TEXT NOT NULL, session_id TEXT NOT NULL, joined TEXT,
        opted_out INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (home, session_id)
      );
      CREATE INDEX IF NOT EXISTS workspace_project_members ON workspace_project_sessions(home, joined);
      CREATE TABLE IF NOT EXISTS workspace_project_focus (home TEXT PRIMARY KEY, id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS workspace_project_commands (session_id TEXT NOT NULL, message_id TEXT NOT NULL,
        PRIMARY KEY(session_id, message_id));
      CREATE TABLE IF NOT EXISTS workspace_project_results (session_id TEXT NOT NULL, message_id TEXT NOT NULL,
        error TEXT, PRIMARY KEY(session_id, message_id));
      CREATE TABLE IF NOT EXISTS workspace_project_adoptions (
        home TEXT NOT NULL, id TEXT NOT NULL, session_id TEXT NOT NULL,
        PRIMARY KEY (home, id, session_id)
      );
      CREATE TABLE IF NOT EXISTS workspace_projects (
        home TEXT NOT NULL, id TEXT NOT NULL, closed INTEGER NOT NULL DEFAULT 0,
        revision TEXT, evidence TEXT, PRIMARY KEY (home, id)
      );
      CREATE TABLE IF NOT EXISTS workspace_project_runs (
        run_id TEXT PRIMARY KEY REFERENCES dag_runs(run_id) ON DELETE CASCADE,
        home TEXT NOT NULL, id TEXT NOT NULL, revision TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS workspace_project_links ON workspace_project_runs(home, id);
      CREATE TABLE IF NOT EXISTS workspace_project_exclusions (
        run_id TEXT PRIMARY KEY REFERENCES workspace_project_runs(run_id) ON DELETE CASCADE,
        generation INTEGER NOT NULL, reason TEXT NOT NULL
      );
    `)
  }

  close(): void { this.db.close() }

  observeIdentity(row: Observation) {
    const { home, id, slot, directory, file, common, admin, host } = row
    return this.db.transaction(() => {
      this.db.query(`INSERT OR IGNORE INTO workspace_project_observations
        (home,id,slot,directory,file,common,admin,host) VALUES (?,?,?,?,?,?,?,?)`)
        .run(home, id, slot, directory, file, common, admin, host)
      return this.db.query<Observation, string[]>(`SELECT * FROM workspace_project_observations
        WHERE (home=? AND id=? AND slot=?) OR directory=? OR file=? OR common=NULLIF(?,'') OR host=NULLIF(?,'')`)
        .all(home, id, slot, directory, file, common, host)
    }).immediate()
  }

  selection(home: string, sessionID: string): Selection {
    const row = this.db.query(`SELECT joined, opted_out FROM workspace_project_sessions
      WHERE home = ? AND session_id = ?`).get(home, sessionID) as { joined: string | null; opted_out: number } | null
    const focus = this.db.query<{id:string},[string]>("SELECT id FROM workspace_project_focus WHERE home = ?").get(home)?.id
    return { ...(row?.joined && { joined: row.joined }), ...(focus && { focus }), left: !!row?.opted_out }
  }

  reserveCommand(sessionID: string, messageID: string) {
    return this.db.run("INSERT OR IGNORE INTO workspace_project_commands VALUES (?, ?)", [sessionID, messageID]).changes === 1
  }

  finishCommand(sessionID: string, messageID: string, error?: string) {
    this.db.run("INSERT OR IGNORE INTO workspace_project_results VALUES (?, ?, ?)", [sessionID, messageID, error ?? null])
  }

  commandResult(sessionID: string, messageID: string) {
    return this.db.query<{error:string|null},[string,string]>("SELECT error FROM workspace_project_results WHERE session_id=? AND message_id=?").get(sessionID, messageID)
  }

  detach(sessionID: string) {
    this.db.run("DELETE FROM workspace_project_sessions WHERE session_id=?", [sessionID])
  }

  select(home: string, sessionID: string, action: Action, id?: string): void {
    this.db.transaction(() => {
      if (action === "close" || action === "reopen") {
        const target = projectID.parse(id)
        this.db.run(`INSERT INTO workspace_projects(home, id, closed) VALUES (?, ?, ?)
          ON CONFLICT(home, id) DO UPDATE SET closed = excluded.closed`, [home, target, Number(action === "close")])
        if (action === "close") {
          this.db.run("DELETE FROM workspace_project_focus WHERE home = ? AND id = ?", [home, target])
          this.db.run("UPDATE workspace_project_sessions SET opted_out = 1, joined = NULL WHERE home = ? AND joined = ?", [home, target])
        }
        return
      }
      if (action === "unfocus") {
        this.db.run("DELETE FROM workspace_project_focus WHERE home = ?", [home])
        return
      }
      const target = action === "leave" ? null : projectID.parse(id)
      if (target && this.closed(home, target)) throw new ProjectError("PROJECT_CLOSED", `Project ${target} is closed`)
      if (action === "focus") {
        this.db.run("INSERT OR REPLACE INTO workspace_project_focus VALUES (?, ?)", [home, target])
        return
      }
      if (target) this.adoptSession(home, target, sessionID)
      this.db.run(`INSERT INTO workspace_project_sessions(home, session_id, joined, opted_out)
        VALUES (?, ?, ?, ?) ON CONFLICT(home, session_id) DO UPDATE SET
        joined = excluded.joined, opted_out = excluded.opted_out`, [home, sessionID, target, Number(!target)])
    }).immediate()
  }

  closed(home: string, id: string): boolean {
    return !!this.db.query("SELECT 1 FROM workspace_projects WHERE home = ? AND id = ? AND closed = 1").get(home, id)
  }

  evidence(home: string, id: string): { revision: string; evidence: string } | undefined {
    const row = this.db.query(`SELECT revision, evidence FROM workspace_projects
      WHERE home = ? AND id = ? AND evidence IS NOT NULL`).get(home, id) as { revision: string; evidence: string } | null
    return row ?? undefined
  }

  verify(home: string, id: string, revision: string, evidence: string): void {
    this.db.run(`INSERT INTO workspace_projects(home, id, revision, evidence) VALUES (?, ?, ?, ?)
      ON CONFLICT(home, id) DO UPDATE SET revision = excluded.revision, evidence = excluded.evidence`,
    [home, projectID.parse(id), revision, evidence])
  }

  adoptSession(home: string, id: string, sessionID: string): void {
    this.db.run(`INSERT INTO workspace_project_adoptions(home, id, session_id) VALUES (?, ?, ?)
      ON CONFLICT DO NOTHING`, [home, projectID.parse(id), sessionID])
  }

  runIDs(home: string, id: string): string[] {
    const rows = this.db.query(`SELECT run_id FROM workspace_project_runs JOIN dag_runs r USING(run_id)
      LEFT JOIN workspace_project_exclusions e USING(run_id)
      WHERE home = ? AND id = ? AND (e.reason IS NULL OR e.generation != r.generation OR r.status NOT IN ('completed','failed','cancelled')) ORDER BY run_id`).all(home, id) as { run_id: string }[]
    return rows.map(row => row.run_id)
  }

  executionSessions(home: string, id: string): string[] {
    return this.db.query<{ sid: string }, string[]>(`SELECT session_id AS sid FROM workspace_project_sessions WHERE home=? AND joined=?
      UNION SELECT json_extract(n.execution_json,'$.sessionID') AS sid FROM workspace_project_runs p JOIN dag_nodes n USING(run_id)
      WHERE p.home=? AND p.id=? AND n.execution_json IS NOT NULL AND json_type(n.execution_json,'$.sessionID')='text'`)
      .all(home, id, home, id).map(row => row.sid)
  }

  hasOpenRuns(home: string, id: string): boolean {
    return !!this.db.query(`SELECT 1 FROM workspace_project_runs JOIN dag_runs USING(run_id)
      WHERE home=? AND id=? AND status NOT IN ('completed','failed','cancelled','interrupted') LIMIT 1`).get(home, id)
  }

  scopeRun(home: string, id: string, runID: string, reason?: string) {
    this.db.transaction(() => {
      const row = this.db.query<{generation:number},string[]>(`SELECT generation FROM workspace_project_runs JOIN dag_runs USING(run_id)
        WHERE home=? AND id=? AND run_id=? AND status IN ('completed','failed','cancelled')`).get(home, id, runID)
      if (!row) throw new ProjectError("INVALID_REQUEST", "Expected a settled run of this project")
      if (reason) this.db.run("INSERT OR REPLACE INTO workspace_project_exclusions VALUES (?, ?, ?)", [runID, row.generation, reason])
      else this.db.run("DELETE FROM workspace_project_exclusions WHERE run_id=?", [runID])
      this.db.run("UPDATE workspace_projects SET revision=NULL, evidence=NULL WHERE home=? AND id=?", [home, id])
    }).immediate()
  }

  run(runID: string): Link | undefined {
    return (this.db.query("SELECT home, id, revision FROM workspace_project_runs WHERE run_id = ?").get(runID) as Link | null) ?? undefined
  }

  track(home: string, sessionID: string, runID: string, id: string, revision: string): void {
    this.db.run(`INSERT INTO workspace_project_runs(run_id, home, id, revision)
      SELECT run_id, ?, ?, ? FROM dag_runs WHERE run_id = ? AND owner_session_id = ?
      ON CONFLICT(run_id) DO NOTHING`, [home, projectID.parse(id), revision, runID, sessionID])
  }

  summary(home: string, id: string): { sessions: number; flows: number; plans: string[]; history: string[] } {
    const { sessions } = this.db.query(`SELECT count(*) AS sessions FROM workspace_project_sessions
      WHERE home = ? AND joined = ?`).get(home, id) as { sessions: number }
    const rows = this.db.query(`SELECT r.run_id, r.status, json_extract(r.definition_json, '$.observed') AS observed, a.plan, e.reason
      FROM workspace_project_runs l JOIN dag_runs r USING(run_id) LEFT JOIN dag_authorizations a USING(run_id)
      LEFT JOIN workspace_project_exclusions e ON e.run_id=r.run_id AND e.generation=r.generation AND r.status IN ('completed','failed','cancelled')
      WHERE l.home = ? AND l.id = ? ORDER BY r.updated_at DESC, r.run_id DESC`).all(home, id) as
      { run_id: string; status: string; observed: number | null; plan: string | null; reason: string | null }[]
    const scheduled = rows.filter(row => !row.observed)
    const adopted = this.db.query(`SELECT session_id FROM workspace_project_adoptions
      WHERE home = ? AND id = ? ORDER BY session_id`).all(home, id) as { session_id: string }[]
    return {
      sessions, flows: scheduled.length,
      plans: [...new Set(scheduled.flatMap(row => row.plan ? [row.plan] : []))],
      history: [
        ...rows.map(row => `${row.observed ? "Calls" : "Flow"} ${row.run_id} · ${row.status}${row.reason ? ` · excluded: ${row.reason}` : ""}`),
        ...adopted.map(row => `Session ${row.session_id}`),
      ],
    }
  }
}
