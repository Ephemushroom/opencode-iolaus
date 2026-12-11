import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { cpSync, existsSync, lstatSync, readFileSync, statSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { canonicalProject, canonicalTargetPath } from "../shared/paths"
import { createWorktreeFromOid, inspectRepository, inspectWorktreeAt, isAncestor, localBranchExists } from "../homerepo/git"
import type { HomeRepoStore, WorktreeCreation } from "../state/home-repo-store"
import type { DagBasePin } from "./types"
import type { WorktreeHydrationResult, WorktreeHydrator } from "../homerepo/worktrunk"

/** Iolaus-made branches: `iolaus/<slug>`, no traversal, no leading dash. */
const BRANCH = /^iolaus\/[a-z0-9][a-z0-9._-]{0,80}$/

export function gitWorktreeMeta(directory: string): { readonly worktree: boolean; readonly branch?: string; readonly colocatedJj?: true } | undefined {
  try {
    let current = resolve(directory)
    while (true) {
      const marker = join(current, ".git")
      if (existsSync(marker)) {
        const linked = statSync(marker).isFile()
        const target = linked ? /^gitdir: (.+)$/m.exec(readFileSync(marker, "utf8"))?.[1]?.trim() : undefined
        if (linked && !target) return undefined
        const gitdir = target ? resolve(current, target) : marker
        const branch = /^ref: refs\/heads\/(.+)$/m.exec(readFileSync(join(gitdir, "HEAD"), "utf8"))?.[1]?.trim()
        return { worktree: linked && existsSync(join(gitdir, "commondir")), ...(branch ? { branch } : {}), ...(existsSync(join(current, ".jj")) ? { colocatedJj: true } : {}) }
      }
      const parent = dirname(current)
      if (parent === current) return undefined
      current = parent
    }
  } catch {
    return undefined
  }
}

function git(cwd: string, args: readonly string[]): string {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30000 }).trim()
  } catch (error) {
    const stderr = (error as { stderr?: unknown }).stderr
    throw new Error(`git ${args[0]} failed: ${String(stderr || (error as Error).message).trim()}`)
  }
}

/** The main worktree's root, or undefined outside a git repository. */
export function repositoryRoot(directory: string): string | undefined {
  try {
    const common = canonicalProject(resolve(directory, git(directory, ["rev-parse", "--git-common-dir"])))
    return basename(common) === ".git" ? dirname(common) : git(directory, ["rev-parse", "--show-toplevel"])
  } catch {
    return undefined
  }
}

/** Whether `directory` is a worktree of the repository that contains `project`. */
export function sameRepository(project: string, directory: string): boolean {
  if (!existsSync(directory)) return false
  const common = (dir: string) => { try { return canonicalProject(resolve(dir, git(dir, ["rev-parse", "--git-common-dir"]))) } catch { return undefined } }
  const expected = common(project)
  return expected !== undefined && expected === common(directory)
}

/** `<repo>-wt/<name>` beside the main worktree, the convention AGENTS.md uses for task-owned worktrees. */
export function defaultWorktreePath(root: string, name: string): string {
  return join(dirname(root), `${basename(root)}-wt`, name)
}

/** Branch and path of a worktree node: one per run and node, reused by its retries. */
export function nodeWorktree(directory: string, runID: string, nodeID: string): { readonly branch: string; readonly path: string } {
  const root = repositoryRoot(directory)
  if (!root) throw new Error(`Node ${nodeID} asks for a worktree, but ${directory} is not a git repository`)
  const branch = nodeWorktreeBranch(runID, nodeID)
  return { branch, path: defaultWorktreePath(root, branch.replace("/", "-")) }
}

export function nodeWorktreeBranch(runID: string, nodeID: string): string {
  return `iolaus/${runID.slice(0, 8)}-${nodeID.toLowerCase().replace(/[^a-z0-9._-]+/g, "-")}`
}

export interface EnsuredWorktree {
  path: string
  branch: string
  worktreeGitDir: string
  outcome: "created" | "reused" | "attached_legacy"
  creationID?: string
  baseRef?: string
  baseOid?: string
  hydration?: WorktreeHydrationResult
}

export interface WorktreeOptions {
  hydrate?: WorktreeHydrator
  basePin?: DagBasePin
  store?: HomeRepoStore
  ownerKind?: WorktreeCreation["ownerKind"]
  ownerKey?: string
  existingOnly?: boolean
}

function ensurePinned(base: string, path: string, branch: string, pin: DagBasePin, options: WorktreeOptions): EnsuredWorktree {
  if (inspectRepository(base)?.commonDir !== pin.commonDir) throw new Error(`Pinned repository differs from ${base}`)
  const { store, ownerKey, ownerKind } = options
  const target = canonicalTargetPath(path)
  const byPath = store?.getCreationByPath(target), byBranch = store?.getCreationByBranch(pin.commonDir, branch)
  const receipt = byPath ?? byBranch
  const provenance = { baseRef: pin.ref, baseOid: pin.oid }
  if (receipt) {
    if (receipt.phase !== "created") throw new Error(`Worktree creation is ${receipt.phase}: ${target}; nothing was replayed`)
    if (byPath?.creationID !== byBranch?.creationID || receipt.ownerKey !== ownerKey || receipt.ownerKind !== ownerKind
      || receipt.baseOid !== pin.oid || receipt.requestedBaseRef !== pin.ref) throw new Error(`Worktree creation ownership or base mismatch: ${target}`)
    const live = inspectWorktreeAt(target, false)
    if (!live || live.commonDir !== pin.commonDir || live.branch !== branch || live.worktreeGitDir !== receipt.worktreeGitDir
      || !live.headOid || !isAncestor(base, pin.oid, live.headOid)) throw new Error(`Created worktree no longer matches its receipt: ${target}`)
    return { path: target, branch, worktreeGitDir: live.worktreeGitDir, outcome: "reused", creationID: receipt.creationID, ...provenance }
  }
  if (options.existingOnly || lstatSync(target, { throwIfNoEntry: false }) || localBranchExists(base, branch))
    throw new Error(`No matching creation receipt for ${branch} at ${target}; use existing-worktree selection (directory without worktree: true)`)
  let creationID: string | undefined
  if (store) {
    if (!ownerKey || !ownerKind) throw new Error("Recording a worktree creation requires an owner")
    creationID = store.reserveCreation({ creationID: randomUUID(), commonDir: pin.commonDir, targetPath: target, branch,
      ownerKind, ownerKey, requestedBaseRef: pin.ref, baseOid: pin.oid }).creationID
  }
  try {
    const created = createWorktreeFromOid(base, target, branch, pin.oid, pin.commonDir)
    if (creationID && !store!.markCreationCreated(creationID, created.worktreeGitDir)) throw new Error(`Worktree creation reservation changed: ${target}`)
    return { path: target, branch, worktreeGitDir: created.worktreeGitDir, outcome: "created", ...(creationID ? { creationID } : {}), ...provenance }
  } catch (error) {
    if (creationID) store!.markCreationUnresolved(creationID)
    throw error
  }
}

export function ensureWorktree(base: string, path: string, branch: string, options: WorktreeOptions = {}): EnsuredWorktree {
  const tree = ensureGitWorktree(base, path, branch, options)
  if (tree.outcome === "created" && options.hydrate) {
    try {
      const root = repositoryRoot(base)
      const hydration = root ? options.hydrate(tree.path, root) : undefined
      if (hydration) tree.hydration = hydration
    } catch {}
  }
  return tree
}

function ensureGitWorktree(base: string, path: string, branch: string, options: WorktreeOptions): EnsuredWorktree {
  if (!BRANCH.test(branch)) throw new Error(`Refusing worktree branch "${branch}": Iolaus branches are iolaus/<lowercase slug>`)
  if (options.basePin) return ensurePinned(base, path, branch, options.basePin, options)
  let outcome: EnsuredWorktree["outcome"] = "reused"
  if (existsSync(path)) {
    if (!sameRepository(base, path)) throw new Error(`${path} exists and is not a worktree of this repository`)
    const current = git(path, ["branch", "--show-current"])
    if (current !== branch) throw new Error(`${path} is a worktree on ${current || "a detached HEAD"}, not ${branch}`)
  } else {
    if (options.existingOnly) throw new Error(`Continuation worktree is missing: ${path}`)
    const exists = localBranchExists(base, branch)
    git(base, exists ? ["worktree", "add", path, branch] : ["worktree", "add", "-b", branch, path, "HEAD"])
    outcome = exists ? "attached_legacy" : "created"
  }
  return { path, branch, outcome, worktreeGitDir: canonicalProject(git(path, ["rev-parse", "--absolute-git-dir"])) }
}

/** Copies an untracked path (plans live under a git-ignored directory) into the worktree when it is missing there. */
export function copyInto(base: string, worktree: string, relative: string): void {
  const target = join(worktree, relative)
  if (!existsSync(target) && existsSync(join(base, relative))) cpSync(join(base, relative), target, { recursive: true })
}
