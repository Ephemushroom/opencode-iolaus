import { execFile, execFileSync } from "node:child_process"
import { AsyncLocalStorage } from "node:async_hooks"
import { Effect, Semaphore } from "effect"
import { existsSync, lstatSync, mkdirSync, statSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { canonicalTargetPath, inside, realpathStrict } from "../shared/paths"

export interface RepositoryInfo {
  readonly colocatedJj: boolean
  commonDir: string
  mainRoot: string
  topLevel: string
  worktreeGitDir: string
  detectedDefaultBranch?: string
  originCandidates: readonly string[]
  hasCommits: boolean
}

export interface WorktreeInfo {
  path: string
  canonicalPath?: string
  role: "main" | "linked"
  branch?: string
  headOid?: string
  detached: boolean
  locked?: string | true
  prunable?: string | true
  accessible: boolean
  missing: boolean
  worktreeGitDir?: string
  outsideContainer: boolean
  dirtyCount?: number
  mergedInProd?: boolean
}

export interface LiveWorktree {
  readonly colocatedJj: boolean
  commonDir: string
  mainRoot: string
  topLevel: string
  worktreeGitDir: string
  role: "main" | "linked"
  branch?: string
  headOid?: string
  detached: boolean
  dirtyCount?: number
}

export interface CreateBaseOptions {
  baseRef?: string
  prodBranch?: string
  integrationBranch?: string
  guardIntegrationAncestry?: boolean
}

export interface CreateBase {
  requestedBaseRef: string
  baseOid: string
  source: "explicit" | "configured_prod" | "origin_head" | "unique_origin_default"
  integrationAncestor: boolean
}

function git(directory: string, args: readonly string[], timeout = 10000): string {
  return execFileSync("git", [...args], { cwd: directory, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, timeout, killSignal: "SIGKILL", maxBuffer: 16 * 1024 * 1024 })
}

function scalar(directory: string, args: readonly string[]): string {
  return git(directory, args).replace(/\n$/, "")
}

function optional(directory: string, args: readonly string[]): string | undefined {
  try { return scalar(directory, args) } catch { return undefined }
}

export const protectedBranches: ReadonlySet<string> = new Set(["main", "master", "dev", "develop", "prod", "production", "HEAD"])

export function validateBranchName(branch: string, mode: "select" | "create"): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$/.test(branch) || branch.includes("..") || branch.includes("@{") || branch.includes("//")
    || /[./]$|\.lock$/.test(branch) || branch.startsWith("refs/") || branch.split("/").some((part) => part.startsWith(".") || part.endsWith(".lock"))) {
    throw new TypeError(`Invalid branch name: ${branch}`)
  }
  if (mode === "create" && (!branch.includes("/") || protectedBranches.has(branch))) {
    throw new TypeError(`Creation requires an unprotected topic branch: ${branch}`)
  }
}

export function validateBaseRef(ref: string): void {
  if (ref === "HEAD" || /^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/.test(ref)) return
  const branch = ref.startsWith("refs/remotes/origin/") ? ref.slice("refs/remotes/origin/".length)
    : ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length)
    : ref.startsWith("origin/") ? ref.slice("origin/".length) : ref
  try { validateBranchName(branch, "select") } catch { throw new TypeError(`Invalid base ref: ${ref}`) }
}

function exactRef(ref: string): string {
  validateBaseRef(ref)
  if (ref === "HEAD" || /^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/.test(ref) || ref.startsWith("refs/")) return ref
  return ref.startsWith("origin/") ? `refs/remotes/${ref}` : `refs/heads/${ref}`
}

export function resolveBaseRef(repoDir: string, ref: string): string {
  const exact = exactRef(ref)
  try { return scalar(repoDir, ["rev-parse", "--verify", "--end-of-options", `${exact}^{commit}`]) } catch (cause) {
    throw new Error(`Missing commit for base ref ${ref} (${exact})`, { cause })
  }
}

type PorcelainWorktree = { path: string; branch?: string; headOid?: string; detached: boolean; locked?: string | true; prunable?: string | true }

function porcelain(repoDir: string): PorcelainWorktree[] {
  return parseWorktrees(git(repoDir, ["worktree", "list", "--porcelain", "-z"]))
}

function parseWorktrees(output: string): PorcelainWorktree[] {
  const entries: PorcelainWorktree[] = []
  let entry: PorcelainWorktree | undefined
  for (const field of output.split("\0")) {
    if (field.startsWith("worktree ")) {
      entry = { path: field.slice(9), detached: false }
      entries.push(entry)
    } else if (entry) {
      if (field.startsWith("HEAD ") && !/^0+$/.test(field.slice(5))) entry.headOid = field.slice(5)
      else if (field.startsWith("branch refs/heads/")) entry.branch = field.slice(18)
      else if (field === "detached") entry.detached = true
      else if (field === "locked" || field.startsWith("locked ")) entry.locked = field.slice(7) || true
      else if (field === "prunable" || field.startsWith("prunable ")) entry.prunable = field.slice(9) || true
    }
  }
  return entries
}

function originDefault(repoDir: string): { ref: string; source: "origin_head" | "unique_origin_default" } {
  const symbolic = optional(repoDir, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"])
  if (symbolic) {
    if (!symbolic.startsWith("refs/remotes/origin/")) throw new Error("origin/HEAD does not name an origin branch")
    resolveBaseRef(repoDir, symbolic)
    return { ref: symbolic, source: "origin_head" }
  }
  const candidates = originCandidates(repoDir)
  if (candidates.length !== 1) throw new Error("No unambiguous origin default; configure prodBranch or supply baseRef")
  return { ref: `refs/remotes/${candidates[0]}`, source: "unique_origin_default" }
}

function originCandidates(repoDir: string): string[] {
  return ["origin/main", "origin/master"].filter((ref) => optional(repoDir, ["rev-parse", "--verify", "--quiet", `${exactRef(ref)}^{commit}`]) !== undefined)
}

function repositoryPaths(directory: string) {
  try {
    const commonDir = realpathStrict(resolve(directory, scalar(directory, ["rev-parse", "--git-common-dir"])))
    const worktreeGitDir = realpathStrict(scalar(directory, ["rev-parse", "--absolute-git-dir"]))
    const first = porcelain(directory)[0]
    if (!commonDir || !worktreeGitDir || !first) return undefined
    const bare = scalar(directory, ["rev-parse", "--is-bare-repository"]) === "true"
    const listedMain = canonicalTargetPath(first.path)
    const topLevel = bare ? listedMain : realpathStrict(scalar(directory, ["rev-parse", "--show-toplevel"]))
    if (!topLevel) return undefined
    const mainRoot = commonDir === worktreeGitDir ? topLevel : listedMain
    return { commonDir, mainRoot, topLevel, worktreeGitDir, colocatedJj: existsSync(join(mainRoot, ".jj")) || existsSync(join(topLevel, ".jj")) }
  } catch { return undefined }
}

export function inspectRepository(directory: string): RepositoryInfo | undefined {
  const paths = repositoryPaths(directory)
  if (!paths) return undefined
  let detectedDefaultBranch: string | undefined
  try { detectedDefaultBranch = originDefault(directory).ref.slice("refs/remotes/origin/".length) } catch {}
  return { ...paths, detectedDefaultBranch, originCandidates: originCandidates(directory), hasCommits: optional(directory, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]) !== undefined }
}

function dirtyCount(directory: string): number | undefined {
  try {
    if (scalar(directory, ["rev-parse", "--is-inside-work-tree"]) !== "true") return undefined
    return countChanges(git(directory, statusArgs))
  } catch { return undefined }
}

const statusArgs = ["--no-optional-locks", "status", "--porcelain=v1", "-z", "--untracked-files=all"]

type ViewChange = { status: string; path: string; from?: string }

function displayText(value: string): string {
  const text = value.length > 512 ? value.slice(0, 511).replace(/[\ud800-\udbff]$/, "") + "…" : value
  return text.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, "�")
}

function countChanges(output: string, changes?: ViewChange[]): number {
  const records = output.split("\0")
  let count = 0
  for (let index = 0; index < records.length; index++) {
    const record = records[index]
    if (!record) continue
    count++
    const status = record.slice(0, 2)
    const from = /[RC]/.test(status) ? records[++index] : undefined
    if (changes && changes.length < 30) {
      changes.push({ status, path: displayText(record.slice(3)), ...(from !== undefined ? { from: displayText(from) } : {}) })
    }
  }
  return count
}

// Reserve one of four local slots for scoped reads, even across multiple Home locations.
const localReads = Semaphore.makeUnsafe(4)
const bulkReads = Semaphore.makeUnsafe(3)
const remoteReads = Semaphore.makeUnsafe(2)
const readScope = new AsyncLocalStorage<{ signal: AbortSignal; scoped: boolean }>()

export function withGitReads<T>(signal: AbortSignal, scoped: boolean, run: () => Promise<T>) {
  return readScope.run({ signal, scoped }, run)
}

// Bound outstanding work per caller as well as the number of running processes.
export async function mapGitReads<T, U>(items: readonly T[], fn: (item: T) => Promise<U>): Promise<U[]> {
  const results: U[] = []
  const pending = items.entries()
  async function worker() {
    for (const [index, item] of pending) {
      readScope.getStore()?.signal.throwIfAborted()
      results[index] = await fn(item)
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, items.length) }, worker))
  return results
}

function gitCommand(cwd: string, args: string[], timeout: number) {
  return Effect.tryPromise(signal => new Promise<string>((resolve, reject) => {
    execFile("git", args, { cwd, encoding: "utf8", signal, timeout, killSignal: "SIGKILL", maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1" } }, (error, stdout) => error ? reject(error) : resolve(stdout.replace(/\n$/, "")))
  }))
}

function readGit(cwd: string, args: string[]) {
  const scope = readScope.getStore()
  const read = localReads.withPermit(gitCommand(cwd, args, 10000))
  return Effect.runPromise(scope?.scoped ? read : bulkReads.withPermit(read), { signal: scope?.signal })
}

function remoteGit(cwd: string, args: string[], timeout = 10000) {
  return Effect.runPromise(remoteReads.withPermit(gitCommand(cwd, args, timeout)))
}

export async function productionHead(directory: string, branch: string) {
  try { return await readGit(directory, ["rev-parse", "--verify", "--end-of-options", `${exactRef(`origin/${branch}`)}^{commit}`]) } catch { return undefined }
}

async function observedDefault(directory: string) {
  const head = await readGit(directory, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]).catch(() => undefined)
  if (head) {
    if (!head.startsWith("refs/remotes/origin/")) return undefined
    const branch = head.slice("refs/remotes/origin/".length)
    return await productionHead(directory, branch) ? branch : undefined
  }
  const [main, master] = await Promise.all([productionHead(directory, "main"), productionHead(directory, "master")])
  return main && !master ? "main" : master && !main ? "master" : undefined
}

// Read-only observation for registry sync and status. Mutations still re-probe the full RepositoryInfo.
export async function observeRepository(directory: string) {
  try {
    const commonDir = await viewCommonDir(directory)
    if (!commonDir) return undefined
    const gitDir = realpathStrict(await readGit(directory, ["rev-parse", "--absolute-git-dir"]))
    if (!gitDir) return undefined
    const worktrees = parseWorktrees(await readGit(directory, ["worktree", "list", "--porcelain", "-z"]))
    const listed = worktrees[0]
    if (!listed) return undefined
    const bare = await readGit(directory, ["rev-parse", "--is-bare-repository"]) === "true"
    const topLevel = bare ? canonicalTargetPath(listed.path) : realpathStrict(await readGit(directory, ["rev-parse", "--show-toplevel"]))
    if (!topLevel) return undefined
    const mainRoot = gitDir === commonDir ? topLevel : canonicalTargetPath(listed.path)
    return { commonDir, mainRoot, worktreeRoots: worktrees.map(tree => tree.path), detectedDefaultBranch: await observedDefault(directory),
      colocatedJj: existsSync(join(mainRoot, ".jj")) || existsSync(join(topLevel, ".jj")) }
  } catch { return undefined }
}

export async function viewCommonDir(directory: string) {
  try { return realpathStrict(resolve(directory, await readGit(directory, ["rev-parse", "--git-common-dir"]))) } catch { return undefined }
}

export type ViewWorktree = WorktreeInfo & {
  productionOid?: string
  ahead?: number; behind?: number; changes?: ViewChange[]; commitSubject?: string; commitTime?: number
}

async function addViewCommits(directory: string, trees: ViewWorktree[]) {
  const heads = new Map<string, ViewWorktree[]>()
  for (const tree of trees) {
    const oid = tree.headOid
    if (!tree.accessible || !oid || !oidPattern.test(oid) || /^0+$/.test(oid)) continue
    const rows = heads.get(oid)
    if (rows) rows.push(tree)
    else if (heads.size < 256) heads.set(oid, [tree])
  }
  if (!heads.size) return
  const output = await readGit(directory, ["log", "--no-walk=unsorted", "--no-show-signature", "--no-notes", "-z",
    "--format=%H%x00%ct%x00%s", ...heads.keys(), "--"]).catch(() => undefined)
  if (!output) return
  const fields = output.split("\0", heads.size * 3 + 1)
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const time = Number(fields[i + 1]) * 1000
    if (!fields[i + 1] || !Number.isSafeInteger(time)) continue
    for (const tree of heads.get(fields[i]) ?? []) {
      tree.commitSubject = displayText(fields[i + 2])
      tree.commitTime = time
    }
  }
}

// Read-only: use the listed HEAD snapshot and verify checkout identity before reading status or joining bindings.
export async function listObservedWorktrees(repo: { mainRoot: string; commonDir: string; containerDir: string },
  options: { preview?: boolean; canInspect?: (path: string) => boolean }): Promise<ViewWorktree[]> {
  const { mainRoot, commonDir } = repo
  const output = await readGit(mainRoot, ["worktree", "list", "--porcelain", "-z"]).catch(() => undefined)
  if (!output) throw new Error(`Not a Git repository: ${mainRoot}`)
  const container = canonicalTargetPath(repo.containerDir)
  const trees = parseWorktrees(output).map((entry, index): ViewWorktree => {
    const canonicalPath = realpathStrict(entry.path)
    let missing = false
    if (!canonicalPath) {
      try { statSync(entry.path) } catch (error) { missing = ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "") }
    }
    return { ...entry, canonicalPath, role: index === 0 ? "main" : "linked", missing, accessible: false,
      outsideContainer: !inside(container, canonicalPath ?? resolve(entry.path)) }
  })
  // Git walks up to a parent repository if a cached checkout loses its .git entry.
  // Submodules and separate Git directories can list the common directory first.
  const first = trees[0]?.canonicalPath
  if (first !== mainRoot && first !== commonDir) throw new Error(`Not a Git repository: ${mainRoot}`)
  if (options.preview) return trees
  await mapGitReads(trees, async tree => {
    const path = tree.canonicalPath
    if (!path || options.canInspect?.(path) === false) return
    const identity = await readGit(path, ["rev-parse", "--path-format=absolute", "--git-common-dir", "--absolute-git-dir", "--show-toplevel"]).catch(() => undefined)
    if (!identity?.startsWith(`${commonDir}\n`) || !identity.endsWith(`\n${path}`)) return
    const gitDir = realpathStrict(identity.slice(commonDir.length + 1, -path.length - 1))
    if (!gitDir) return
    tree.accessible = true
    tree.worktreeGitDir = gitDir
  })
  return trees
}

export async function readDirtyCount(path: string, changes?: ViewChange[]) {
  const status = await readGit(path, statusArgs).catch(() => undefined)
  return status === undefined ? undefined : countChanges(status, changes)
}

export async function readDrift(mainRoot: string, base?: string, head?: string) {
  if (!base || !head || !oidPattern.test(base) || !oidPattern.test(head)) return undefined
  const counts = base === head ? "0 0" : await readGit(mainRoot, ["rev-list", "--left-right", "--count", `${base}...${head}`, "--"]).catch(() => "")
  const match = counts.match(/^(\d+)\s+(\d+)$/)
  if (!match) return undefined
  return { behind: Number(match[1]), ahead: Number(match[2]), mergedInProd: Number(match[2]) === 0 }
}

export async function listViewWorktrees(repo: { mainRoot: string; commonDir: string; containerDir: string },
  options: { preview?: boolean; prodBranch?: string; includeDirty?: boolean }): Promise<ViewWorktree[]> {
  const { mainRoot } = repo
  const trees = await listObservedWorktrees(repo, options)
  if (options.preview) return trees
  const base = options.prodBranch ? await productionHead(mainRoot, options.prodBranch) : undefined
  if (base && trees[0]) trees[0].productionOid = base
  await mapGitReads(trees, async tree => {
    if (!tree.accessible || !tree.canonicalPath) return
    if (options.includeDirty !== false) {
      const changes: ViewChange[] = []
      tree.dirtyCount = await readDirtyCount(tree.canonicalPath, changes)
      if (tree.dirtyCount !== undefined) tree.changes = changes
    }
    Object.assign(tree, await readDrift(mainRoot, base, tree.headOid))
  })
  await addViewCommits(mainRoot, trees)
  return trees
}

export function isAncestor(repoDir: string, before: string, after: string): boolean {
  try { git(repoDir, ["merge-base", "--is-ancestor", before, after]); return true } catch (error) {
    if ((error as { status?: number }).status === 1) return false
    throw new Error("Unable to check commit ancestry", { cause: error })
  }
}

export function proposedPrHistory(directory: string, headOid: string, prBaseBranch: string) {
  const base = resolveBaseRef(directory, `refs/remotes/origin/${prBaseBranch}`)
  const prMergeBaseOid = optional(directory, ["merge-base", headOid, base])
  if (!prMergeBaseOid) throw new Error(`No merge base with origin/${prBaseBranch}; cannot review unrelated histories`)
  return { prMergeBaseOid, preExistingCommits: Number(scalar(directory, ["rev-list", "--count", `${prMergeBaseOid}..${headOid}`])) }
}

export function inspectWorktreeAt(directory: string, includeDirty = true): LiveWorktree | undefined {
  return inspectCheckout(directory, includeDirty)
}

function inspectCheckout(directory: string, includeDirty: boolean): LiveWorktree | undefined {
  const path = realpathStrict(directory)
  if (!path || optional(path, ["rev-parse", "--is-inside-work-tree"]) !== "true") return undefined
  const info = repositoryPaths(path)
  if (!info || path !== info.topLevel) return undefined
  const branchRef = optional(path, ["symbolic-ref", "--quiet", "HEAD"])
  const branch = branchRef?.startsWith("refs/heads/") ? branchRef.slice(11) : undefined
  const headOid = optional(path, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])
  return { ...info,
    role: path === info.mainRoot ? "main" : "linked", branch, headOid, detached: branch === undefined,
    ...(includeDirty ? { dirtyCount: dirtyCount(path) } : {}) }
}

export function listWorktrees(repoDir: string, options: { prodRef?: string; containerDir?: string; includeDirty?: boolean; canInspect?: (path: string) => boolean } = {}): WorktreeInfo[] {
  const repository = inspectRepository(repoDir)
  if (!repository) throw new Error(`Not a Git repository: ${repoDir}`)
  const container = options.containerDir === undefined ? undefined : canonicalTargetPath(options.containerDir)
  const prodOid = options.prodRef === undefined ? undefined : resolveBaseRef(repoDir, options.prodRef)
  return porcelain(repoDir).map((entry, index) => {
    const canonicalPath = realpathStrict(entry.path)
    let missing = false
    try { statSync(entry.path) } catch (error) { missing = ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "") }
    const live = canonicalPath === undefined || options.canInspect?.(canonicalPath) === false ? undefined : inspectCheckout(canonicalPath, options.includeDirty === true)
    const accessible = live !== undefined && live.commonDir === repository.commonDir
    return { ...entry, canonicalPath, role: index === 0 ? "main" : "linked", accessible, missing,
      outsideContainer: container !== undefined && !inside(container, canonicalPath ?? resolve(entry.path)),
      ...(accessible ? { worktreeGitDir: live.worktreeGitDir,
        ...(options.includeDirty ? { dirtyCount: live.dirtyCount } : {}),
        ...(prodOid && live.headOid ? { mergedInProd: isAncestor(repoDir, live.headOid, prodOid) } : {}) } : {}) }
  })
}

export function resolveCreateBase(repoDir: string, options: CreateBaseOptions = {}): CreateBase {
  if (options.prodBranch !== undefined) validateBranchName(options.prodBranch, "select")
  const production = () => options.prodBranch === undefined ? originDefault(repoDir).ref : `refs/remotes/origin/${options.prodBranch}`
  const selected = options.baseRef !== undefined ? { ref: options.baseRef, source: "explicit" as const }
    : options.prodBranch !== undefined ? { ref: production(), source: "configured_prod" as const } : originDefault(repoDir)
  const baseOid = resolveBaseRef(repoDir, selected.ref)
  let integrationAncestor = false
  if (options.integrationBranch !== undefined) {
    const integrationOid = resolveBaseRef(repoDir, options.integrationBranch)
    integrationAncestor = isAncestor(repoDir, integrationOid, baseOid)
  }
  if (options.guardIntegrationAncestry && !isAncestor(repoDir, baseOid, resolveBaseRef(repoDir, production()))) {
    throw new Error(`Base ${selected.ref} is not an ancestor of production`)
  }
  return { requestedBaseRef: selected.ref, baseOid, source: selected.source, integrationAncestor }
}

export function fetchOrigin(repoDir: string): void {
  try { git(repoDir, ["fetch", "origin"], 30000) } catch (cause) { throw new Error("git fetch origin failed", { cause }) }
}

export async function remoteDefaultBranch(directory: string): Promise<string> {
  const output = await remoteGit(directory, ["ls-remote", "--symref", "origin", "HEAD"]).catch(() => "")
  const branch = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(output)?.[1]
  if (!branch) throw new Error("Cannot verify origin default branch; configure prodBranch")
  validateBranchName(branch, "select")
  return branch
}

export class RemoteRewrite extends Error {}

// Fetch only the requested head. Never let a configured refspec, prune, or a
// rejected rewrite change the caller's tracking refs before validation.
export async function fetchVerifiedHead(info: RepositoryInfo, branch: string, verified?: string): Promise<string> {
  validateBranchName(branch, "select")
  if (branch === "HEAD") throw new Error("Expected a concrete origin branch")
  const directory = info.mainRoot, tracking = `refs/remotes/origin/${branch}`
  const scratch = `refs/iolaus/verify/${crypto.randomUUID()}`
  const prior = optional(directory, ["rev-parse", "--verify", "--quiet", tracking])
  try {
    await remoteGit(directory, ["-c", "core.hooksPath=/dev/null", "fetch", "--no-tags", "--no-prune", "--no-recurse-submodules", "--no-write-fetch-head", "--refmap=",
      "origin", `refs/heads/${branch}:${scratch}`], 30000)
  } catch { throw new Error(`git fetch origin failed: cannot verify refs/heads/${branch}`) }
  if (inspectRepository(directory)?.commonDir !== info.commonDir) throw new Error("Repository identity changed during fetch")
  const oid = scalar(directory, ["rev-parse", "--verify", `${scratch}^{commit}`])
  try {
    if (optional(directory, ["symbolic-ref", "-q", tracking])) throw new Error(`Refusing symbolic tracking ref ${tracking}`)
    for (const old of new Set([verified, prior])) {
      if (!old || old === oid) continue
      const acknowledgement = `refs/iolaus/accepted/${old}/${branch}`
      if (prior === oid && optional(directory, ["rev-parse", "--verify", "--quiet", acknowledgement]) === oid) continue
      if (optional(directory, ["--no-replace-objects", "merge-base", "--is-ancestor", old, oid]) === undefined)
        throw new RemoteRewrite(`origin/${branch} history rewritten or ancestry unknown (${old} -> ${oid}); inspect both commits before accepting`)
    }
    const current = optional(directory, ["rev-parse", "--verify", "--quiet", tracking])
    if (current !== oid) {
      if (current !== prior) throw new Error(`Concurrent change to ${tracking}`)
      git(directory, ["-c", "core.hooksPath=/dev/null", "update-ref", "--no-deref", "-m", "Iolaus verified fetch", tracking, oid, prior ?? "0".repeat(oid.length)])
    }
    return oid
  } finally { git(directory, ["-c", "core.hooksPath=/dev/null", "update-ref", "--no-deref", "-d", scratch, oid]) }
}

const oidPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

export function lsRemoteRefs(repoDir: string, remote = "origin", timeout = 10_000): { ok: true; refs: ReadonlyMap<string, string> } | { ok: false; error: string } {
  try {
    const refs = new Map<string, string>()
    for (const line of git(repoDir, ["ls-remote", "--heads", "--tags", "--", remote], timeout).split("\n")) {
      const [oid, ref] = line.split("\t")
      if (oidPattern.test(oid) && ref) refs.set(ref, oid)
    }
    return { ok: true, refs }
  } catch { return { ok: false, error: "Unable to list live remote refs" } }
}

export function isCommitReachableOnRemote(repoDir: string, headOid: string, remoteRefs: ReadonlyMap<string, string>): boolean {
  if (!oidPattern.test(headOid)) return false
  const tips = new Set(remoteRefs.values())
  if (tips.has(headOid)) return true
  for (const oid of tips) {
    if (!oidPattern.test(oid)) continue
    const commit = optional(repoDir, ["rev-parse", "--verify", "--quiet", `${oid}^{commit}`])
    try { if (commit && isAncestor(repoDir, headOid, commit)) return true } catch {}
  }
  return false
}

export function removeWorktree(repoDir: string, targetPath: string, force = false): void {
  git(repoDir, ["worktree", "remove", ...(force ? ["--force"] : []), "--", targetPath], 30_000)
}

export function deleteLocalBranch(repoDir: string, branch: string, force = false): void {
  validateBranchName(branch, "select")
  if (protectedBranches.has(branch)) throw new Error(`Protected branch: ${branch}`)
  git(repoDir, ["branch", force ? "-D" : "-d", "--", branch], 15_000)
}

export function pruneWorktreeMetadata(repoDir: string): void {
  git(repoDir, ["worktree", "prune"], 15_000)
}

export function aheadBehind(repoDir: string, baseRef: string, headRef = "HEAD"): { ahead: number; behind: number } | undefined {
  try {
    const counts = scalar(repoDir, ["rev-list", "--left-right", "--count", `${resolveBaseRef(repoDir, baseRef)}...${resolveBaseRef(repoDir, headRef)}`, "--"]).match(/^(\d+)\s+(\d+)$/)
    return counts ? { ahead: Number(counts[2]), behind: Number(counts[1]) } : undefined
  } catch { return undefined }
}

export function localBranchExists(repoDir: string, branch: string): boolean {
  try { git(repoDir, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]); return true } catch (error) {
    if ((error as { status?: number }).status === 1) return false
    throw error
  }
}

export function createWorktreeFromOid(repoDir: string, targetPath: string, branch: string, oid: string, expectedCommonDir?: string): { targetPath: string; branch: string; worktreeGitDir: string; headOid: string } {
  validateBranchName(branch, "create")
  if (!/^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/.test(oid)) throw new TypeError("Worktree creation requires a full commit OID")
  const headOid = resolveBaseRef(repoDir, oid)
  try { lstatSync(targetPath); throw new Error(`Worktree target already exists: ${targetPath}`) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
  const target = canonicalTargetPath(targetPath)
  if (expectedCommonDir !== undefined && (target !== targetPath || inspectRepository(repoDir)?.commonDir !== expectedCommonDir)) throw new Error("Worktree path or repository changed before creation")
  if (localBranchExists(repoDir, branch)) throw new Error(`Branch already exists: ${branch}`)
  mkdirSync(dirname(target), { recursive: true })
  git(repoDir, ["worktree", "add", "-b", branch, target, headOid], 30000)
  const created = inspectWorktreeAt(target, false)
  const repository = inspectRepository(repoDir)
  if (!created || !repository || created.commonDir !== repository.commonDir || (expectedCommonDir !== undefined && created.commonDir !== expectedCommonDir)
    || created.topLevel !== target || created.branch !== branch || created.headOid !== headOid) {
    throw new Error(`Worktree creation could not be verified: ${target}`)
  }
  return { targetPath: target, branch, worktreeGitDir: created.worktreeGitDir, headOid }
}
