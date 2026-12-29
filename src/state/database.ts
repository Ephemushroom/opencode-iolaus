import { mkdirSync } from "node:fs"
import { dirname } from "node:path"
import { Database } from "bun:sqlite"
import { resolveHome } from "../config/home"

export function databasePath(project: string): string {
  return resolveHome(project).database
}

export function openDatabase(path: string): Database {
  mkdirSync(dirname(path), { recursive: true })
  const db = new Database(path)
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;")
  db.exec(`
    CREATE TABLE IF NOT EXISTS workspace_project_writers (
      directory TEXT PRIMARY KEY, home TEXT NOT NULL, id TEXT NOT NULL,
      session_id TEXT NOT NULL, reference TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS dag_runs (
      run_id TEXT PRIMARY KEY, project TEXT NOT NULL, owner_session_id TEXT NOT NULL, name TEXT NOT NULL,
      definition_json TEXT NOT NULL, fingerprint TEXT NOT NULL, generation INTEGER NOT NULL,
      status TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS dag_nodes (
      run_id TEXT NOT NULL, node_id TEXT NOT NULL, node_json TEXT NOT NULL,
      fingerprint TEXT NOT NULL, status TEXT NOT NULL, attempt INTEGER NOT NULL,
      result_json TEXT, error TEXT, execution_json TEXT,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY (run_id, node_id), FOREIGN KEY (run_id) REFERENCES dag_runs(run_id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS dag_run_revisions (
      run_id TEXT PRIMARY KEY REFERENCES dag_runs(run_id) ON DELETE CASCADE,
      revision INTEGER NOT NULL DEFAULT 0
    );
    INSERT OR IGNORE INTO dag_run_revisions (run_id) SELECT run_id FROM dag_runs;
    CREATE TRIGGER IF NOT EXISTS dag_run_revision_insert AFTER INSERT ON dag_runs
    BEGIN INSERT INTO dag_run_revisions (run_id) VALUES (NEW.run_id); END;
    CREATE TABLE IF NOT EXISTS dag_authorizations (
      run_id TEXT PRIMARY KEY REFERENCES dag_runs(run_id) ON DELETE CASCADE,
      plan TEXT NOT NULL, atlas_nodes_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS dag_node_runtime (
      run_id TEXT NOT NULL REFERENCES dag_runs(run_id) ON DELETE CASCADE,
      node_id TEXT NOT NULL, value_json TEXT NOT NULL, PRIMARY KEY (run_id, node_id)
    );
    CREATE TABLE IF NOT EXISTS dag_turn_deliveries (
      run_id TEXT NOT NULL REFERENCES dag_runs(run_id) ON DELETE CASCADE,
      session_id TEXT NOT NULL, token TEXT NOT NULL, message_id TEXT NOT NULL, delivered_at INTEGER NOT NULL,
      PRIMARY KEY (session_id, token, message_id)
    );
    CREATE TABLE IF NOT EXISTS dag_session_dispatches (
      session_id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES dag_runs(run_id) ON DELETE CASCADE,
      node_id TEXT NOT NULL, token TEXT NOT NULL, review INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS dag_managed_stops (
      run_id TEXT PRIMARY KEY REFERENCES dag_runs(run_id) ON DELETE CASCADE, generation INTEGER NOT NULL,
      phase TEXT NOT NULL CHECK (phase IN ('pending','failed','unconfirmed','stopped')), failed_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS dag_node_recovery (
      run_id TEXT NOT NULL REFERENCES dag_runs(run_id) ON DELETE CASCADE,
      node_id TEXT NOT NULL, value_json TEXT NOT NULL, PRIMARY KEY (run_id, node_id)
    );
    CREATE TABLE IF NOT EXISTS dag_steering (
      run_id TEXT NOT NULL REFERENCES dag_runs(run_id) ON DELETE CASCADE,
      request_id TEXT NOT NULL, value_json TEXT NOT NULL, PRIMARY KEY (run_id, request_id)
    );
    CREATE TABLE IF NOT EXISTS dag_notices (
      event_id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES dag_runs(run_id) ON DELETE CASCADE,
      value_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS dag_questions (
      question_id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES dag_runs(run_id) ON DELETE CASCADE,
      node_id TEXT NOT NULL, generation INTEGER NOT NULL, fingerprint TEXT NOT NULL,
      attempt INTEGER NOT NULL, token TEXT NOT NULL, session_id TEXT NOT NULL,
      agent TEXT NOT NULL, model TEXT NOT NULL, asking_message_id TEXT NOT NULL, call_id TEXT NOT NULL,
      question TEXT NOT NULL, created_at INTEGER NOT NULL, parked_at INTEGER,
      answer TEXT, answered_by TEXT CHECK (answered_by IN ('owner','user')), answered_at INTEGER,
      phase TEXT NOT NULL CHECK (phase IN ('open','reserved','admitted','cancelled','unresolved')),
      continuation_message_id TEXT NOT NULL UNIQUE, error TEXT,
      UNIQUE(session_id, asking_message_id, call_id),
      CHECK ((answer IS NULL AND answered_by IS NULL AND answered_at IS NULL)
        OR (answer IS NOT NULL AND answered_by IS NOT NULL AND answered_at IS NOT NULL))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS dag_questions_one_open ON dag_questions(run_id,node_id) WHERE phase IN ('open','reserved');
    CREATE INDEX IF NOT EXISTS dag_questions_run_node ON dag_questions(run_id,node_id,created_at);
    CREATE TABLE IF NOT EXISTS dag_actions (
      action_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, node_id TEXT,
      kind TEXT NOT NULL, idempotency_key TEXT NOT NULL, payload_json TEXT,
      created_at INTEGER NOT NULL, UNIQUE(run_id, idempotency_key)
    );
    CREATE TABLE IF NOT EXISTS dag_events (
      event_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, sequence INTEGER NOT NULL,
      event_type TEXT NOT NULL, node_id TEXT, generation INTEGER NOT NULL,
      payload_json TEXT, created_at INTEGER NOT NULL, delivered_at INTEGER,
      UNIQUE(run_id, sequence)
    );
    CREATE TABLE IF NOT EXISTS session_state (
      session_id TEXT NOT NULL, kind TEXT NOT NULL, value_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL, PRIMARY KEY (session_id, kind)
    );
    CREATE TABLE IF NOT EXISTS session_receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL, message_id TEXT NOT NULL, call_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('mutation', 'verify', 'command')),
      category TEXT NOT NULL, summary TEXT NOT NULL, ok INTEGER NOT NULL,
      issue_count INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
      UNIQUE(session_id, call_id, kind, category)
    );
    CREATE INDEX IF NOT EXISTS session_receipts_session ON session_receipts(session_id, id DESC);
    CREATE INDEX IF NOT EXISTS dag_runs_project_owner ON dag_runs(project, owner_session_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS dag_nodes_status ON dag_nodes(run_id, status);
    CREATE INDEX IF NOT EXISTS dag_events_run ON dag_events(run_id, sequence);
    CREATE TABLE IF NOT EXISTS home_repos (
      home_root TEXT PRIMARY KEY, first_seen_at INTEGER NOT NULL, refs_seen_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS home_repositories (
      home_root TEXT NOT NULL REFERENCES home_repos(home_root) ON DELETE CASCADE,
      common_dir TEXT NOT NULL, main_root TEXT NOT NULL, detected_default_branch TEXT,
      configured_prod_branch TEXT, integration_branch TEXT, container_dir TEXT NOT NULL,
      observed_at INTEGER NOT NULL, PRIMARY KEY (home_root, common_dir)
    );
    CREATE TABLE IF NOT EXISTS home_references (
      home_root TEXT NOT NULL REFERENCES home_repos(home_root) ON DELETE CASCADE,
      alias TEXT NOT NULL, reference_path TEXT NOT NULL, common_dir TEXT, observed_at INTEGER NOT NULL,
      PRIMARY KEY (home_root, alias),
      FOREIGN KEY (home_root, common_dir) REFERENCES home_repositories(home_root, common_dir) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS home_worktree_bindings (
      home_root TEXT NOT NULL, common_dir TEXT NOT NULL,
      scope_kind TEXT NOT NULL CHECK (scope_kind IN ('task', 'session', 'plan')),
      scope_key TEXT NOT NULL, bound_path TEXT NOT NULL, branch TEXT NOT NULL,
      worktree_git_dir TEXT NOT NULL, bound_by_session TEXT NOT NULL, bound_at INTEGER NOT NULL,
      PRIMARY KEY (home_root, common_dir, scope_kind, scope_key),
      FOREIGN KEY (home_root, common_dir) REFERENCES home_repositories(home_root, common_dir) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS home_worktree_bindings_scope ON home_worktree_bindings(home_root, scope_kind, scope_key);
    CREATE TABLE IF NOT EXISTS baseline_verifications (
      common_dir TEXT NOT NULL, branch TEXT NOT NULL, verified_at INTEGER, remote_oid TEXT,
      error TEXT, rewritten INTEGER NOT NULL DEFAULT 0, local_sync TEXT,
      PRIMARY KEY(common_dir, branch)
    );
    CREATE TABLE IF NOT EXISTS worktree_creations (
      creation_id TEXT PRIMARY KEY, common_dir TEXT NOT NULL, target_path TEXT NOT NULL, branch TEXT NOT NULL,
      owner_kind TEXT NOT NULL CHECK (owner_kind IN ('manual', 'flow', 'plan')), owner_key TEXT NOT NULL,
      requested_base_ref TEXT NOT NULL, base_oid TEXT NOT NULL,
      phase TEXT NOT NULL CHECK (phase IN ('reserved', 'created', 'unresolved', 'retired')),
      worktree_git_dir TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS worktree_creations_active_branch ON worktree_creations(common_dir, branch) WHERE phase != 'retired';
    CREATE UNIQUE INDEX IF NOT EXISTS worktree_creations_active_path ON worktree_creations(target_path) WHERE phase != 'retired';
    CREATE UNIQUE INDEX IF NOT EXISTS worktree_creations_active_flow_owner ON worktree_creations(owner_key) WHERE owner_kind = 'flow' AND phase != 'retired';
    CREATE TABLE IF NOT EXISTS worktree_sets (
      set_id TEXT PRIMARY KEY, home_root TEXT NOT NULL REFERENCES home_repos(home_root) ON DELETE CASCADE,
      task_key TEXT NOT NULL, branch TEXT NOT NULL, created_by_session TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('preparing','active','rolled_back','removed')), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS worktree_sets_active_task ON worktree_sets(home_root,task_key) WHERE status IN ('preparing','active');
    CREATE TABLE IF NOT EXISTS worktree_set_members (
      set_id TEXT NOT NULL REFERENCES worktree_sets(set_id) ON DELETE CASCADE,
      creation_id TEXT NOT NULL REFERENCES worktree_creations(creation_id), common_dir TEXT NOT NULL, PRIMARY KEY(set_id,common_dir)
    );
    CREATE INDEX IF NOT EXISTS worktree_set_members_creation ON worktree_set_members(creation_id);
    CREATE TABLE IF NOT EXISTS dag_plan_targets (
      run_id TEXT NOT NULL REFERENCES dag_runs(run_id) ON DELETE CASCADE,
      common_dir TEXT NOT NULL, target_json TEXT NOT NULL, PRIMARY KEY (run_id, common_dir)
    );
    CREATE TABLE IF NOT EXISTS plan_target_claims (
      claim_id TEXT PRIMARY KEY, home_root TEXT NOT NULL, common_dir TEXT NOT NULL, target_path TEXT NOT NULL,
      run_id TEXT REFERENCES dag_runs(run_id) ON DELETE CASCADE, plan TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('preparing', 'active', 'released')),
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS plan_target_claims_active ON plan_target_claims(common_dir, target_path) WHERE status IN ('preparing', 'active');
    CREATE UNIQUE INDEX IF NOT EXISTS plan_target_claims_path ON plan_target_claims(target_path) WHERE status IN ('preparing', 'active');
    CREATE INDEX IF NOT EXISTS plan_target_claims_run ON plan_target_claims(run_id);
  `)
  if (!db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'dag_worktree_sources'").get()) {
    db.transaction(() => db.exec(`
      CREATE TABLE IF NOT EXISTS dag_worktree_sources (
        run_id TEXT NOT NULL REFERENCES dag_runs(run_id) ON DELETE CASCADE, node_id TEXT NOT NULL,
        directory TEXT NOT NULL, pin_json TEXT, materialized INTEGER NOT NULL, PRIMARY KEY (run_id, node_id)
      );
      INSERT OR IGNORE INTO dag_worktree_sources
        SELECT n.run_id, n.node_id, COALESCE(json_extract(n.node_json,'$.directory'),json_extract(r.definition_json,'$.directory'),r.project),
          json_extract(n.node_json,'$.basePin'), 1 FROM dag_nodes n JOIN dag_runs r ON r.run_id = n.run_id
        WHERE json_extract(n.node_json,'$.worktree') = 1 AND (json_extract(n.execution_json,'$.directory') IS NOT NULL OR n.result_json IS NOT NULL);
    `)).immediate()
  }
  return db
}

export class SessionStateStore {
  private readonly db: Database
  /** Called after every save, so derived session state can follow role and goal changes. */
  onSave?: (sessionID: string) => void
  constructor(path: string) { this.db = openDatabase(path) }
  read(kind: "role" | "goal", sessionID: string): unknown {
    const row = this.db.query("SELECT value_json FROM session_state WHERE session_id = ? AND kind = ?").get(sessionID, kind) as { value_json: string } | null
    if (!row) return undefined
    try { return JSON.parse(row.value_json) as unknown } catch { return undefined }
  }
  save(kind: "role" | "goal", sessionID: string, value: unknown): void {
    this.db.run("INSERT INTO session_state VALUES (?, ?, ?, ?) ON CONFLICT(session_id, kind) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at", [sessionID, kind, JSON.stringify(value), Date.now()])
    this.onSave?.(sessionID)
  }
  close(): void { this.db.close() }
  delete(kind: "role" | "goal", sessionID: string): void {
    this.db.run("DELETE FROM session_state WHERE session_id = ? AND kind = ?", [sessionID, kind])
    this.onSave?.(sessionID)
  }
}
