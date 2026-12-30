import type { Database } from "bun:sqlite"
import { lstatSync } from "node:fs"
import { join } from "node:path"
import { gitWorktreeMeta, nodeWorktree, nodeWorktreeBranch } from "../dag/worktree"
import { inspectWorktreeAt, isAncestor } from "../homerepo/git"
import { canonicalTargetPath, inside } from "../shared/paths"
import type { ProjectTarget } from "./schema"
import { ProjectError } from "./errors"

type Receipt = { owner: string; path: string; branch: string; commonDir: string; gitDir: string | null; phase: string }

export class ProjectDelivery {
  constructor(private readonly db: Database) {}

  reserve(home: string, id: string, sessionID: string, target: ProjectTarget): void {
    if (target.stale) throw new ProjectError("TARGET_STALE", `Stale project worktree: ${target.reference}`)
    const directory = canonicalTargetPath(target.directory)
    const root = canonicalTargetPath(home)
    this.db.transaction(() => {
      const meta = gitWorktreeMeta(directory)
      if (!meta?.worktree || meta.branch !== target.branch || !lstatSync(join(directory, ".git")).isFile())
        throw new ProjectError("TARGET_STALE", `Stale project worktree: ${target.reference}`)
      if (target.busy || this.db.query(`SELECT 1 FROM plan_target_claims WHERE target_path = ?
        AND status IN ('active','preparing')`).get(directory)) throw new ProjectError("TARGET_BUSY", `Project target busy: ${target.reference}`)
      const result = this.db.run(`INSERT INTO workspace_project_writers(directory, home, id, session_id, reference)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(directory) DO NOTHING`, [directory, root, id, sessionID, target.reference])
      if (!result.changes && !this.db.query(`SELECT 1 FROM workspace_project_writers
        WHERE directory = ? AND home = ? AND id = ? AND session_id = ?`).get(directory, root, id, sessionID))
        throw new ProjectError("TARGET_BUSY", `Project writer conflict: ${target.reference} is already reserved`)
    }).immediate()
  }

  release(home: string, id: string, sessionID: string, reference?: string): void {
    this.db.run(`DELETE FROM workspace_project_writers WHERE home = ? AND id = ? AND session_id = ?
      AND (? IS NULL OR reference = ?)`, [canonicalTargetPath(home), id, sessionID, reference ?? null, reference ?? null])
  }

  releaseSession(sessionID: string): void {
    this.db.run("DELETE FROM workspace_project_writers WHERE session_id = ?", [sessionID])
  }

  busy(directory: string, sessionID: string): boolean {
    return !!this.db.query("SELECT 1 FROM workspace_project_writers WHERE directory = ? AND session_id != ?")
      .get(canonicalTargetPath(directory), sessionID)
  }

  held(home: string, id: string): boolean {
    return !!this.db.query("SELECT 1 FROM workspace_project_writers WHERE home = ? AND id = ?").get(canonicalTargetPath(home), id)
  }

  conflicts(paths: string[], sessionID: string): boolean {
    const writers = this.db.query<{ directory: string }, [string]>("SELECT directory FROM workspace_project_writers WHERE session_id != ?").all(sessionID)
    return writers.length > 0 && paths.some(path => {
      const file = canonicalTargetPath(path)
      return writers.some(writer => inside(writer.directory, file))
    })
  }

  audit(_home: string, _id: string, targets: ProjectTarget[], runIDs: string[], allowed: (path: string) => boolean): string[] {
    if (!runIDs.length) return []
    const issues = new Set<string>()
    const heads = new Map<string, Set<string>>()
    const permitted = (path: string) => {
      if (!allowed(path)) throw new ProjectError("ACCESS_DENIED", "Access denied")
      const canonical = canonicalTargetPath(path)
      if (canonical !== path && !allowed(canonical)) throw new ProjectError("ACCESS_DENIED", "Access denied")
      return canonical
    }
    const pending = new Set(targets)
    for (const runID of new Set(runIDs)) {
      const receipts = this.db.query<Receipt, [string]>(`SELECT owner_key AS owner, target_path AS path, branch,
        common_dir AS commonDir, worktree_git_dir AS gitDir, phase FROM worktree_creations
        WHERE owner_kind = 'flow' AND phase != 'retired' AND instr(owner_key, ? || ':') = 1`).all(runID)
      const trees = new Map<string, Receipt | undefined>()
      for (const receipt of receipts) trees.set(receipt.owner.slice(runID.length + 1), receipt)
      const sources = this.db.query<{ node: string; directory: string }, [string]>(`SELECT node_id AS node, directory
        FROM dag_worktree_sources WHERE run_id = ? AND materialized = 1`).all(runID)
      const bases = new Map(sources.map(source => [source.node, source.directory]))
      for (const node of bases.keys()) if (!trees.has(node)) trees.set(node, undefined)
      if (!trees.size) continue
      for (const target of pending) {
        pending.delete(target)
        try {
          const live = !target.stale && inspectWorktreeAt(permitted(target.directory), false)
          if (!live || live.role !== "linked" || !live.headOid || live.branch !== target.branch) throw new ProjectError("TARGET_STALE", "Stale")
          const group = heads.get(live.commonDir) ?? new Set<string>()
          group.add(live.headOid)
          heads.set(live.commonDir, group)
        } catch { issues.add(`Cannot verify project target ${target.reference}`) }
      }
      for (const [node, receipt] of trees) {
        const label = `${runID}:${node}`
        try {
          const path = permitted(receipt?.path ?? nodeWorktree(permitted(bases.get(node)!), runID, node).path)
          if (!lstatSync(path, { throwIfNoEntry: false })) {
            issues.add(`Missing historical Flow worktree ${label}`)
            continue
          }
          const live = inspectWorktreeAt(path)
          if (!live || live.role !== "linked" || !live.headOid || live.dirtyCount === undefined
            || live.branch !== (receipt?.branch ?? nodeWorktreeBranch(runID, node))
            || (receipt && (receipt.phase !== "created" || receipt.commonDir !== live.commonDir || receipt.gitDir !== live.worktreeGitDir)))
            throw new ProjectError("TARGET_STALE", "Unverified worktree")
          if (live.dirtyCount) issues.add(`Dirty Flow worktree ${label}`)
          const group = heads.get(live.commonDir)
          if (!group?.size) issues.add(`Cannot verify integration for Flow worktree ${label}: no verified project target`)
          else if (![...group].every(head => isAncestor(path, live.headOid!, head)))
            issues.add(`Unintegrated Flow worktree ${label}`)
        } catch { issues.add(`Cannot verify Flow worktree ${label}: historical evidence unavailable`) }
      }
    }
    return [...issues]
  }
}
