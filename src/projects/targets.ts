import { lstatSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { inspectWorktreeAt, listWorktrees, protectedBranches, validateBranchName } from "../homerepo/git"
import { checkoutMetadata } from "../homerepo/skill-scope"
import { realpathStrict } from "../shared/paths"
import type { HomeRepoStore, WorktreeBinding } from "../state/home-repo-store"
import { projectID, type ProjectTarget } from "./schema"

type Access = (path: string) => boolean
const alias = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/
const task = (id: string) => `prj-${projectID.parse(id)}`

function accessible(path: string, allowed: Access) {
  return allowed(path) && realpathStrict(path) === path
}

function linked(binding: WorktreeBinding, allowed: Access) {
  const { boundPath, commonDir, worktreeGitDir, branch } = binding
  try {
    validateBranchName(branch, "select")
    if (protectedBranches.has(branch) || !accessible(boundPath, allowed) || !accessible(worktreeGitDir, allowed)) return false
    const metadata = checkoutMetadata(boundPath)
    if (!metadata || metadata.common !== commonDir || metadata.admin !== worktreeGitDir || commonDir === worktreeGitDir) return false
    const head = join(worktreeGitDir, "HEAD")
    return !lstatSync(join(worktreeGitDir, "locked"), { throwIfNoEntry: false }) && lstatSync(head).isFile() &&
      readFileSync(head, "utf8").trimEnd() === `ref: refs/heads/${branch}`
  } catch { return false }
}

export class ProjectTargets {
  constructor(private readonly store: HomeRepoStore) {}

  private reference(binding: WorktreeBinding, allowed: Access) {
    if (!accessible(binding.commonDir, allowed)) return
    const refs = this.store.listReferences(binding.homeRoot).filter(ref => ref.commonDir === binding.commonDir)
    if (refs.length !== 1 || !alias.test(refs[0].alias)) return
    const ref = refs[0]
    if (!accessible(ref.referencePath, allowed) || checkoutMetadata(ref.referencePath, true)?.common !== binding.commonDir) return
    const repo = this.store.getRepository(binding.homeRoot, binding.commonDir)
    if (!repo || [repo.configuredProdBranch, repo.integrationBranch, repo.detectedDefaultBranch].some(b => b?.replace(/^origin\//, "") === binding.branch)) return
    return ref
  }

  list(home: string, id: string, allowed: Access, live: boolean): ProjectTarget[] {
    const scopeKey = task(id)
    if (!accessible(home, allowed)) return []
    const targets: ProjectTarget[] = []
    for (const binding of this.store.listBindings(home, { scopeKind: "task", scopeKey })) {
      const { boundPath: directory, branch, commonDir, worktreeGitDir } = binding
      if (!allowed(directory)) continue
      const ref = this.reference(binding, allowed)
      const target: ProjectTarget = { directory, branch, reference: ref?.alias ?? "unknown", stale: true }
      targets.push(target)
      if (live) target.busy = this.store.hasActivePlanClaim(commonDir, directory)
      if (!ref || !linked(binding, allowed) || this.projectBindings(directory).length !== 1) continue
      if (live) {
        const current = inspectWorktreeAt(directory)
        if (!current || current.role !== "linked" || current.colocatedJj || current.commonDir !== commonDir ||
          current.worktreeGitDir !== worktreeGitDir || current.branch !== branch || !current.headOid) continue
        target.head = current.headOid
        if (current.dirtyCount !== undefined) target.dirty = current.dirtyCount
      }
      target.stale = false
    }
    return targets
  }

  adopt(home: string, id: string, reference: string, branch: string, sessionID: string, allowed: Access): void {
    const scopeKey = task(id)
    validateBranchName(branch, "select")
    if (!accessible(home, allowed) || !alias.test(reference) || !sessionID.trim() || sessionID.length > 256) throw new Error("Invalid project adoption request")
    const ref = this.store.listReferences(home).find(item => item.alias === reference)
    if (!ref?.commonDir || !accessible(ref.referencePath, allowed) || !accessible(ref.commonDir, allowed) ||
      checkoutMetadata(ref.referencePath, true)?.common !== ref.commonDir) throw new Error("Unavailable project reference")
    const commonDir = ref.commonDir
    const matches = listWorktrees(ref.referencePath, { canInspect: allowed }).filter(tree => tree.branch === branch)
    const tree = matches[0]
    if (matches.length !== 1 || tree.role !== "linked" || tree.locked || tree.prunable || !tree.accessible ||
      !tree.canonicalPath || !tree.worktreeGitDir || !tree.headOid) throw new Error("Expected one accessible, unlocked linked worktree")
    const binding: WorktreeBinding = { homeRoot: home, commonDir, scopeKind: "task", scopeKey, boundPath: tree.canonicalPath,
      branch, worktreeGitDir: tree.worktreeGitDir, boundBySession: sessionID, boundAt: Date.now() }
    if (!linked(binding, allowed)) throw new Error("Unsafe or stale project target")
    const current = inspectWorktreeAt(binding.boundPath, false)
    if (!current || current.colocatedJj || current.role !== "linked" || current.commonDir !== commonDir || current.branch !== branch ||
      current.worktreeGitDir !== binding.worktreeGitDir || !current.headOid) throw new Error("Worktree identity changed")
    this.store.withCleanupFence(() => {
      if (this.reference(binding, allowed)?.alias !== reference || !linked(binding, allowed)) throw new Error("Unsafe or stale project target")
      if (this.store.hasActivePlanClaim(commonDir, binding.boundPath) || this.store.isPreparingSetPath(binding.boundPath)) throw new Error("Worktree is claimed")
      const old = this.store.findBinding(binding)
      const bindings = this.projectBindings(binding.boundPath)
      if (old && old.boundPath === binding.boundPath && old.branch === branch && old.worktreeGitDir === binding.worktreeGitDir && bindings.length === 1) return
      if (old || bindings.length || this.store.hasOpenSetTask(home, scopeKey)) throw new Error("Conflicting worktree binding")
      this.store.upsertBinding(binding)
    })
  }

  // Ordinary task bindings and set membership survive adoption. They are not
  // project identities, and must not cause a second checkout to be created.
  private projectBindings(directory: string) {
    return this.store.taskBindingsAt(directory).filter(binding => binding.scopeKey.startsWith("prj-"))
  }

  infer(directory: string, allowed: Access): { home: string; id: string } | undefined {
    if (!accessible(directory, allowed)) return
    const bindings = this.projectBindings(directory)
    if (bindings.length !== 1) return
    const binding = bindings[0]
    const home = binding.homeRoot
    if (!binding.scopeKey.startsWith("prj-") || !accessible(home, allowed)) return
    const id = projectID.safeParse(binding.scopeKey.slice(4))
    if (id.success && this.reference(binding, allowed) && linked(binding, allowed)) return { home, id: id.data }
  }
}
