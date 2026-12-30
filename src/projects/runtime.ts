import { createHash } from "node:crypto"
import { join } from "node:path"
import type { ProjectStore } from "../state/project-store"
import type { HomeRepoStore } from "../state/home-repo-store"
import { ProjectDelivery } from "./delivery"
import { ProjectError } from "./errors"
import { createProjectNote, projectLinks, projectNotes, type ProjectNote } from "./notes"
import { reads, validateProjectAction } from "./command"
import type { ProjectItem, ProjectRequest, ProjectTarget, ProjectView } from "./schema"
import { ProjectScopeError, ProjectTargets } from "./targets"
import { identityWarnings, type TechnicalLocation } from "./identity"

export type Access = { home: string; read: (path: string) => boolean; edit: (path: string) => boolean; writable: boolean; inferred?: string; location?: TechnicalLocation; remoteHome?: string }

// Only an explicit, clean, live inspection produces a verification key. Never treat
// a preview (or a manually supplied receipt) as a successful test or release.
export function deliveryRevision(note: ProjectNote, targets: ProjectTarget[]) {
  const pins = [...targets].sort((a, b) => a.reference.localeCompare(b.reference)).map(t => [t.reference, t.branch, t.directory, t.head])
  return createHash("sha256").update(JSON.stringify([note.id, note.revision, pins])).digest("hex")
}

export class WorkspaceProjects {
  readonly targets: ProjectTargets
  readonly delivery: ProjectDelivery
  constructor(readonly store: ProjectStore, readonly repos: HomeRepoStore, readonly enabled: boolean,
    private readonly pending?: (sessionID: string) => readonly string[]) {
    this.targets = new ProjectTargets(repos)
    this.delivery = new ProjectDelivery(store.db)
  }

  private busy(home: string, id: string) {
    return this.store.hasOpenRuns(home, id) || !!this.pending && this.store.executionSessions(home, id).some(s => this.pending!(s).length > 0)
  }

  private item(access: Access, sessionID: string, note: ProjectNote, live: boolean): ProjectItem {
    const { home, read } = access, { id, title } = note
    const summary = this.store.summary(home, id)
    const targets = this.enabled ? this.targets.list(home, id, read, live) : []
    const blockers: string[] = []
    const closed = this.store.closed(home, id)
    const revision = live ? deliveryRevision(note, targets) : note.revision
    const receipt = live && this.store.evidence(home, id)
    const links = live ? projectLinks(home, id, read) : { tasks: [], plans: [] }
    if (live) {
      if (!targets.length) blockers.push("No delivery target")
      if (this.busy(home, id)) blockers.push("Project execution still open")
      if (this.repos.listBindings(home, { scopeKind: "task", scopeKey: `prj-${id}` }).length !== targets.length)
        blockers.push("Incomplete target coverage")
      for (const t of targets) {
        if (t.stale || !t.head || t.dirty === undefined) blockers.push(`${t.reference}: target unavailable or changed`)
        else if (t.dirty) blockers.push(`${t.reference}: ${t.dirty} local changes`)
        if (t.busy) blockers.push(`${t.reference}: active plan claim`)
        if (this.delivery.busy(t.directory, sessionID)) t.busy = true
      }
      if (this.delivery.held(home, id)) blockers.push("Writer claim still active")
      if (this.enabled) blockers.push(...this.delivery.audit(home, id, targets, this.store.runIDs(home, id), read))
    }
    return { id, title, branch: `feat/${id}`, closed, sessions: summary.sessions, flows: summary.flows,
      targets, revision, ...(live ? { context: note.context, history: summary.history } : {}),
      plans: [...new Set([...summary.plans, ...links.plans])], tasks: links.tasks, blockers,
      verification: !receipt ? "unknown" : receipt.revision === revision && !blockers.length ? "recorded" : "outdated",
      ...(receipt ? { evidence: receipt.evidence } : {}) }
  }

  execute(access: Access, input: ProjectRequest): ProjectView {
    try { validateProjectAction(input) }
    catch (error) {
      if (error instanceof Error) throw new ProjectError("INVALID_REQUEST", error.message)
      throw error
    }
    const { home, read, edit, writable, inferred } = access
    const { action, sessionID, reference } = input
    const before = this.store.selection(home, sessionID)
    const current = before.joined ?? (!before.left ? inferred : undefined)
    const id = input.id ?? current
    const notes = projectNotes(home, read)
    if (access.remoteHome && !notes.length && (before.joined || before.focus || inferred) && reads.has(action))
      throw new ProjectScopeError("Project notes unavailable. Check access and refresh Projects in the owning Home.")
    let note = notes.find(n => n.id === id)
    if (input.id && !note && action !== "new" && action !== "release") throw new ProjectError("PROJECT_NOT_FOUND", "Project missing, invalid or inaccessible")
    if (!reads.has(action)) {
      if (action !== "release" && action !== "leave" && (!writable || id && !edit(join(home, "work/projects", `${id}.md`)))) throw new ProjectError("ACCESS_DENIED", "Project changes require a permitted top-level session")
      if (id && this.store.closed(home, id) && !["reopen", "release", "leave"].includes(action)) throw new ProjectError("PROJECT_CLOSED", "Project is closed")
      if ((action === "close" || action === "reopen") && note && input.revision && input.revision !== note.revision &&
          input.revision !== this.item(access, sessionID, note, true).revision) throw new ProjectError("STALE_REVISION", "Project changed; refresh before confirming")
      if (inferred && input.id && input.id !== inferred) throw new ProjectError("HOME_REQUIRED", "Use the owning Home to work on another project")
      if (action === "new") {
        if (note) throw new ProjectError("PROJECT_EXISTS", "Project already exists")
        note = createProjectNote(home, id!, input.title ?? id!, path => read(path) && edit(path))
        notes.unshift(note)
      }
      if (action === "exclude" || action === "include") {
        this.store.scopeRun(home, id!, input.runID!, input.evidence)
      } else if (action === "adopt") {
        if (input.sourceSession) this.store.adoptSession(home, id!, input.sourceSession)
        else {
          if (!this.enabled) throw new ProjectError("HOME_REQUIRED", "Home Repo is disabled")
          this.targets.adopt(home, id!, reference!, input.branch ?? `feat/${id}`, sessionID, p => read(p) && edit(p))
        }
      } else if (action === "claim") {
        if (current !== id || !this.enabled) throw new ProjectError(current !== id ? "NOT_JOINED" : "HOME_REQUIRED", "Join this project before claiming a target")
        const target = this.targets.list(home, id!, p => read(p) && edit(p), true).find(t => t.reference === reference)
        if (!target || target.stale || !target.head) throw new ProjectError("TARGET_STALE", "No live delivery target; adopt it first")
        this.store.db.transaction(() => {
          if (this.store.closed(home, id!)) throw new ProjectError("PROJECT_CLOSED", "Project selection changed")
          if (this.store.selection(home, sessionID).joined !== id) throw new ProjectError("NOT_JOINED", "Project selection changed")
          const current = this.targets.list(home, id!, p => read(p) && edit(p), false).find(t => t.reference === reference)
          if (!current || current.stale || target.branch !== current.branch || target.directory !== current.directory) throw new ProjectError("TARGET_STALE", "Target changed")
          this.delivery.reserve(home, id!, sessionID, target)
        }).immediate()
      } else if (action === "release") this.delivery.release(home, id!, sessionID, reference)
      else if (action === "verify") {
        const item = this.item(access, sessionID, note!, true)
        if (item.blockers.length || item.revision !== input.revision) throw new ProjectError(item.blockers.length ? "DELIVERY_BLOCKED" : "STALE_REVISION", "Blocked or stale verification; refresh delivery")
        this.store.verify(home, id!, item.revision, input.evidence!)
      } else if (action === "new" || action === "join" || action === "leave" || action === "focus" || action === "unfocus" || action === "close" || action === "reopen") {
        this.store.db.transaction(() => {
          if (action === "close" && this.delivery.held(home, id!)) throw new ProjectError("TARGET_BUSY", "Release all writer claims first")
          if (action === "close" && this.busy(home, id!)) throw new ProjectError("ACTIVE_EXECUTION", "Settle active project runs before closing")
          this.store.select(home, sessionID, action === "new" ? "join" : action, input.id)
          if (current && (action === "leave" || (action === "join" || action === "new") && current !== id))
            this.delivery.release(home, current, sessionID)
        }).immediate()
      }
    }
    const after = this.store.selection(home, sessionID)
    const available = (key?: string) => key && notes.some(n => n.id === key) && !this.store.closed(home, key)
    const detailed = action !== "list" && reads.has(action)
    return { writable, ...(access.remoteHome ? { remoteHome: access.remoteHome } : {}), ...(available(inferred) ? {linked: inferred} : {}), ...(available(after.joined) ? { joined: after.joined } : {}), ...(available(after.focus) ? { focus: after.focus } : {}),
      ...(!after.joined && !after.left && available(inferred) ? { inferred } : {}),
      items: notes.map(n => {
        const live = detailed && n.id === id
        const item = this.item(access, sessionID, n, live)
        if (live) {
          const warnings = identityWarnings(this.store, home, n.id, item.targets, read, access.location)
          if (warnings.length) item.identityWarnings = warnings
        }
        return item
      }) }
  }
}
