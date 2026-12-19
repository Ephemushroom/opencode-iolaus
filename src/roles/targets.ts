import { randomUUID } from "node:crypto"
import { lstatSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { resolve } from "node:path"
import { assertPlanPath, planRoot, planSlug, VISIBLE_PLANS } from "../config/plan-root"
import type { HomeRepoRepositoryConfig } from "../config/options"
import type { DagReference } from "../dag/directory"
import type { DagBasePin, DagDefinition, DagPlanTargets, PlanTargetManifest } from "../dag/types"
import { copyInto, defaultWorktreePath, ensureWorktree, repositoryRoot } from "../dag/worktree"
import { BaselineBatch, baselineConfigs } from "../homerepo/baseline"
import { inspectRepository, inspectWorktreeAt, isAncestor, listWorktrees, localBranchExists, proposedPrHistory, resolveBaseRef, validateBranchName, type RepositoryInfo } from "../homerepo/git"
import { canonicalProject, canonicalTargetPath } from "../shared/paths"
import type { HomeRepoStore } from "../state/home-repo-store"
import type { WorktreeHydrationResult, WorktreeHydrator } from "../homerepo/worktrunk"
import type { Plan, PlanTicket } from "./plan"
import { compilePlan, gitHead, type Delivery, type StartWorkArgs } from "./startwork"

export interface PlanRepository {
  readonly identity: string
  readonly id: string
  readonly label: string
  readonly reference?: string
  readonly directory: string
  readonly base?: string
  readonly branch?: string
  readonly delivery?: Delivery
}

export interface PlanTargets {
  readonly planRoot: string
  readonly parallel: boolean
  readonly repositories: readonly PlanRepository[]
  readonly tickets: ReadonlyMap<string, PlanRepository>
}

export interface PreparationOptions {
  readonly baselineAccess?: (path: string) => boolean
  readonly signal?: AbortSignal
  readonly hydrateWorktree?: WorktreeHydrator
  readonly store?: HomeRepoStore
  readonly repositories?: readonly HomeRepoRepositoryConfig[]
  readonly claimID?: string
  readonly now?: () => number
}

interface Group {
  identity: string
  directory: string
  info?: RepositoryInfo
  tickets: PlanTicket[]
  directories: Set<string>
}

function groupTickets(plan: Plan, owner: string, references: readonly DagReference[]): Group[] {
  const errors = new Set<string>(), groups = new Map<string, Group>(), observed = new Map<string, RepositoryInfo | undefined>()
  for (const ticket of plan.tickets) {
    const reference = references.find((entry) => entry.name === ticket.repo)
    if (ticket.repo && !reference) { errors.add(`Unknown repo alias: ${ticket.repo}`); continue }
    if (reference && reference.source.type !== "local") { errors.add(`Repo alias ${ticket.repo} is a git reference; /start-work requires local references`); continue }
    const directory = canonicalProject(reference?.path ?? owner)
    if (!statSync(directory, { throwIfNoEntry: false })?.isDirectory()) { errors.add(`Missing target directory: ${directory}`); continue }
    if (!observed.has(directory)) observed.set(directory, inspectRepository(directory))
    const info = observed.get(directory), identity = info?.commonDir ?? repositoryRoot(directory) ?? directory
    const group = groups.get(identity) ?? { identity, directory, info, tickets: [], directories: new Set<string>() }
    group.tickets.push(ticket); group.directories.add(directory); groups.set(identity, group)
  }
  if (errors.size) throw new Error([...errors].join("\n"))
  return [...groups.values()]
}

function selectBorrowed(group: Group) {
  const trees = listWorktrees(group.directory)
  const selected = group.tickets.flatMap(({ id, worktree }) => {
    if (!worktree) return []
    const matches = trees.filter((tree) => worktree.kind === "branch" ? tree.branch === worktree.value : tree.canonicalPath === canonicalTargetPath(worktree.value))
    const tree = matches[0]
    if (matches.length !== 1 || !tree.accessible || !tree.canonicalPath || tree.role !== "linked" || tree.detached || tree.locked || tree.prunable || tree.missing || !tree.branch)
      throw new Error(`Ticket ${id}: ${worktree.kind}:${worktree.value} must select one live, accessible, unlocked linked worktree on a branch in ${group.directory}`)
    return [{ id, tree }]
  })
  const first = selected[0]
  for (const { id, tree } of selected.slice(1)) if (tree.canonicalPath !== first.tree.canonicalPath || tree.branch !== first.tree.branch || tree.worktreeGitDir !== first.tree.worktreeGitDir)
    throw new Error(`Tickets ${first.id} and ${id} select different worktrees of the same repository`)
  const live = inspectWorktreeAt(first.tree.canonicalPath!, true)
  if (!live || live.role !== "linked" || live.detached || !live.branch || !live.headOid || live.commonDir !== group.identity || live.topLevel !== first.tree.canonicalPath
    || live.branch !== first.tree.branch || live.worktreeGitDir !== first.tree.worktreeGitDir) throw new Error(`Selected checkout changed: ${first.tree.path}`)
  if (live.dirtyCount !== 0) throw new Error(`Borrowed worktree must be clean: ${live.topLevel}`)
  return { ...live, branch: live.branch, headOid: live.headOid }
}

interface Target {
  directory: string
  checkout: string
  branch?: string
  basePin?: DagBasePin
  delivery?: Delivery
  worktreeGitDir?: string
}

function preflight(group: Group, plan: Plan, owner: string, args: StartWorkArgs, targetAware: boolean, config?: HomeRepoRepositoryConfig, store?: HomeRepoStore, verified?: Awaited<ReturnType<BaselineBatch["resolve"]>>): Target {
  const { info, directory, tickets } = group
  const selected = tickets.some((ticket) => ticket.worktree)
  const bases = new Set(tickets.flatMap((ticket) => ticket.baseRef ? [ticket.baseRef] : []))
  if (args.baseRef) bases.add(args.baseRef)
  if (selected && bases.size) throw new Error(`**Worktree:** and **Base ref:** or --base-ref cannot be combined in ${directory}`)
  if (bases.size > 1) throw new Error(`Conflicting base refs in ${directory}: ${[...bases].join(", ")}`)
  const [baseRef] = bases
  if (!selected && !args.worktree && !baseRef) {
    if (group.directories.size > 1) throw new Error("Aliases of the same repository target different working directories; use --worktree or select one linked worktree")
    const checkout = info?.topLevel ?? directory, live = info && inspectWorktreeAt(checkout, false)
    if (info && !live) throw new Error(`Cannot inspect checkout identity at ${checkout}`)
    return { directory, checkout, branch: live?.branch, worktreeGitDir: live?.worktreeGitDir }
  }
  if (!info) throw new Error(`--worktree needs a git repository for every target: ${directory}`)
  const pr = args.makePr || args.ship, prod = verified?.production ?? config?.prodBranch ?? info.detectedDefaultBranch ?? (info.originCandidates.length === 1 ? info.originCandidates[0].slice(7) : undefined)
  const prBaseBranch = pr ? prod : undefined
  if (prBaseBranch) resolveBaseRef(directory, `refs/remotes/origin/${prBaseBranch}`)
  const delivery = { root: info.mainRoot, pr, ship: args.ship, ...(prBaseBranch ? { prBaseBranch } : {}) }
  if (selected) {
    const live = selectBorrowed(group)
    if (pr && ["main", "master", "dev", "develop", prod, config?.integrationBranch?.replace(/^origin\//, "")].includes(live.branch)) throw new Error(`Cannot deliver from protected branch ${live.branch}`)
    if (pr && !prBaseBranch) throw new Error(`Cannot determine PR base branch for borrowed worktree ${live.topLevel}`)
    return { directory: live.topLevel, checkout: live.topLevel, branch: live.branch, worktreeGitDir: live.worktreeGitDir,
      delivery: { ...delivery, directory: live.topLevel, branch: live.branch, ownership: "borrowed", cleanupEligible: false, reviewBaseOid: live.headOid,
        ...(prBaseBranch ? proposedPrHistory(directory, live.headOid, prBaseBranch) : {}) } }
  }
  const branch = `iolaus/${plan.slug}`
  validateBranchName(branch, "create")
  const path = args.worktreePath ? resolve(owner, args.worktreePath.replace(/^~(?=\/|$)/, homedir())) : defaultWorktreePath(info.mainRoot, targetAware ? `iolaus-${plan.slug}` : plan.slug)
  const effective = canonicalTargetPath(path), exists = lstatSync(path, { throwIfNoEntry: false }), hasBranch = localBranchExists(directory, branch)
  if (config?.baseline && !verified) throw new Error("Verified baseline required for /start-work")
  const basePin = verified ? { ref: verified.requestedBaseRef, oid: verified.baseOid, commonDir: info.commonDir }
    : baseRef ? { ref: baseRef, oid: resolveBaseRef(directory, baseRef), commonDir: info.commonDir } : undefined
  if (basePin) {
    if (exists || hasBranch) throw new Error(`Explicit base ref requires an absent worktree path and branch: ${effective}, ${branch}`)
    if (store?.getCreationByPath(effective) || store?.getCreationByBranch(info.commonDir, branch)) throw new Error(`An existing creation receipt reserves ${effective} or ${branch}`)
    if (config?.guardIntegrationAncestry && (!prod || !isAncestor(directory, basePin.oid, resolveBaseRef(directory, `refs/remotes/origin/${prod}`)))) throw new Error(`Base ${baseRef} is not a verified ancestor of production`)
  } else if (exists) {
    const live = inspectWorktreeAt(effective, false)
    if (!live || live.role !== "linked" || live.commonDir !== info.commonDir || live.branch !== branch) throw new Error(`${effective} is not a linked worktree on ${branch} in ${directory}`)
  } else if (hasBranch) {
    if (listWorktrees(directory).some((tree) => tree.branch === branch)) throw new Error(`Branch ${branch} already checked out elsewhere`)
  } else if (!info.hasCommits) throw new Error(`No HEAD commit in ${directory}`)
  if (pr && branch === prBaseBranch) throw new Error(`PR head and base both name ${branch}`)
  return { directory: effective, checkout: effective, branch, basePin, delivery: { ...delivery, directory: effective, branch, ownership: "created", cleanupEligible: true } }
}

function planWork(plan: Plan, directory: string, args: StartWorkArgs, references: readonly DagReference[], options: PreparationOptions) {
  const owner = canonicalProject(directory), root = planRoot(owner)
  if (!planSlug(plan.slug) || plan.spec !== `${root}/${plan.slug}/spec.md`) throw new Error("Plan root changed before /start-work")
  assertPlanPath(owner, plan.spec)
  for (const ticket of plan.tickets) assertPlanPath(owner, ticket.path)
  const groups = groupTickets(plan, owner, references)
  const targetAware = (root === VISIBLE_PLANS && args.worktree) || Boolean(args.baseRef) || plan.tickets.some((ticket) => ticket.repo !== undefined || ticket.worktree !== undefined || ticket.baseRef !== undefined)
  if (args.parallel && groups.length < 2) throw new Error("--parallel runs tickets in different repositories concurrently; single-repo /start-work shares one working tree. Use **Repo:** targets in two repositories, or /team for parallel worktrees in one repo")
  if (args.worktreePath && groups.length > 1) throw new Error("--worktree <path> applies to a single repository; omit the path for multi-repo plans")
  if (args.worktreePath && plan.tickets.some((ticket) => ticket.worktree)) throw new Error("--worktree <path> conflicts with **Worktree:**")
  if (args.baseRef && groups.length > 1) throw new Error("--base-ref applies to a single repository")
  const configs = baselineConfigs((options.repositories ?? []).filter(config => canonicalProject(config.homeRoot) === owner))
  return { plan, args, options, owner, root, groups, configs, targetAware }
}

export function prepareStartWork(plan: Plan, directory: string, args: StartWorkArgs, references: readonly DagReference[] = [], options: PreparationOptions = {}) {
  return materialize(planWork(plan, directory, args, references, options))
}

type VerifiedBases = Map<string, Awaited<ReturnType<BaselineBatch["resolve"]>>>

export async function prepareStartWorkWithBaselines(plan: Plan, directory: string, args: StartWorkArgs, references: readonly DagReference[], options: PreparationOptions) {
  const work = planWork(plan, directory, args, references, options)
  const verified: VerifiedBases = new Map()
  const batch = options.store && new BaselineBatch(options.store, options.baselineAccess)
  for (const group of work.groups) {
    options.signal?.throwIfAborted()
    const config = work.configs.get(group.identity)
    if (!config?.baseline || group.tickets.some(ticket => ticket.worktree)) continue
    const refs = new Set(group.tickets.flatMap(ticket => ticket.baseRef ? [ticket.baseRef] : []))
    if (args.baseRef) refs.add(args.baseRef)
    if (!args.worktree && !refs.size) continue
    if (refs.size > 1) throw new Error(`Conflicting base refs in ${group.directory}`)
    if (!batch || !group.info) throw new Error(`Cannot verify baseline for ${group.directory}`)
    verified.set(group.identity, await batch.resolve(group.info, config, [...refs][0]))
  }
  options.signal?.throwIfAborted()
  const result = materialize(work, verified)
  try {
    await batch?.syncLocal()
    options.signal?.throwIfAborted()
    return result
  } catch (error) { result.releaseClaims(); throw error }
}

function materialize(work: ReturnType<typeof planWork>, verified?: VerifiedBases): DagPlanTargets & {
  readonly definition: DagDefinition; readonly deliveries: readonly Delivery[]; readonly releaseClaims: () => void
  readonly hydrations: ReadonlyMap<string, WorktreeHydrationResult>
} {
  const { plan, args, options, owner, root, groups, configs, targetAware } = work
  const batchID = options.claimID ?? randomUUID()
  const targets = groups.map((group, index) => ({ group, target: preflight(group, plan, owner, args, targetAware, configs.get(group.identity), options.store, verified?.get(group.identity)), claimID: index ? `${batchID}:${index}` : batchID }))
  if (new Set(targets.map(({ target }) => target.checkout)).size !== targets.length) throw new Error("Multiple repositories target the same checkout path")
  const { store } = options, now = options.now ?? Date.now
  const claims = targets.map(({ group, target, claimID }) => ({ claimID, homeRoot: owner, plan: plan.slug, commonDir: group.identity, targetPath: target.checkout }))
  try { store?.reservePlanClaims(claims, now()) } catch (error) {
    if ((error as { code?: string }).code === "SQLITE_CONSTRAINT_UNIQUE") throw new Error(`A checkout is already claimed by another plan: ${claims.map((claim) => claim.targetPath).join(", ")}`, { cause: error })
    throw error
  }
  const claimIDs = store ? claims.map((claim) => claim.claimID) : []
  const releaseClaims = () => store?.releasePreparingClaims(claimIDs, now())
  try {
    if (store) for (const { group, target } of targets) {
      if (target.delivery?.ownership !== "borrowed") continue
      const claimed = selectBorrowed(group)
      if (claimed.topLevel !== target.directory || claimed.branch !== target.branch || claimed.worktreeGitDir !== target.worktreeGitDir || claimed.headOid !== target.delivery.reviewBaseOid)
        throw new Error(`Borrowed checkout changed before reservation: ${target.directory}`)
    }
    const manifests: PlanTargetManifest[] = [], repositories: PlanRepository[] = [], tickets = new Map<string, PlanRepository>()
    const hydrations = new Map<string, WorktreeHydrationResult>()
    for (const { group, target, claimID } of targets) {
      let { delivery, worktreeGitDir } = target
      if (delivery?.ownership === "created") {
        const ensured = ensureWorktree(group.directory, target.directory, delivery.branch, { hydrate: options.hydrateWorktree,
          ...(target.basePin ? { basePin: target.basePin, store, ownerKind: "plan" as const, ownerKey: claimID } : {}) })
        if (ensured.hydration) hydrations.set(target.directory, ensured.hydration)
        const live = inspectWorktreeAt(target.directory, false)
        if (!live || live.role !== "linked" || live.commonDir !== group.identity || live.topLevel !== target.directory || live.branch !== delivery.branch || !live.headOid
          || live.worktreeGitDir !== ensured.worktreeGitDir || (target.basePin && live.headOid !== target.basePin.oid)) throw new Error(`Created worktree changed: ${target.directory}`)
        worktreeGitDir = live.worktreeGitDir
        if (!targetAware && group.directory === owner) {
          if (planRoot(target.directory) !== root) throw new Error("Worktree uses a different plan root")
          assertPlanPath(target.directory, `${root}/${plan.slug}`)
          copyInto(owner, target.directory, `${root}/${plan.slug}`)
        }
        delivery = { ...delivery, branch: live.branch, reviewBaseOid: live.headOid, ...(ensured.creationID ? { creationID: ensured.creationID } : {}) }
      }
      const reference = group.tickets[0].repo, label = reference ?? "home", stem = label.toLowerCase().replace(/[^a-z0-9-]/g, "-")
      let id = stem
      for (let suffix = 2; repositories.some((entry) => entry.id === id); suffix++) id = `${stem}-${suffix}`
      const base = delivery?.reviewBaseOid ?? gitHead(target.directory)
      const repository = { identity: group.identity, id, label, reference, directory: target.directory, base, branch: target.branch, delivery }
      repositories.push(repository)
      for (const ticket of group.tickets) tickets.set(ticket.id, repository)
      manifests.push({ planRoot: root, commonDir: group.identity, directory: target.checkout, ...(target.branch ? { branch: target.branch } : {}), ...(worktreeGitDir ? { worktreeGitDir } : {}),
        ...(store ? { claimID } : {}),
        ...(target.directory !== target.checkout ? { workingDirectory: target.directory } : {}),
        ownership: delivery?.ownership ?? "current", cleanupEligible: delivery?.cleanupEligible ?? false, ...(base ? { reviewBaseOid: base } : {}),
        ...(target.basePin ? { baseRef: target.basePin.ref } : {}), ...(delivery?.creationID ? { creationID: delivery.creationID } : {}),
        ...(delivery?.prBaseBranch ? { prBaseBranch: delivery.prBaseBranch } : {}), ...(delivery?.prMergeBaseOid ? { prMergeBaseOid: delivery.prMergeBaseOid, preExistingCommits: delivery.preExistingCommits! } : {}),
        ticketIDs: group.tickets.map(({ id }) => id), selectors: Object.fromEntries(group.tickets.flatMap(({ id, repo, worktree, baseRef }) => repo || worktree || baseRef
          ? [[id, { ...(repo ? { repo } : {}), ...(worktree ? { worktree } : {}), ...(baseRef ? { baseRef } : {}) }]] : [])) })
    }
    const deliveries = repositories.flatMap((target) => target.delivery ? [target.delivery] : [])
    const definition = targetAware ? compilePlan(plan, undefined, undefined, { planRoot: owner, parallel: args.parallel ?? false, repositories, tickets }, args)
      : compilePlan(plan, repositories[0].base, deliveries[0], undefined, args)
    return { definition, deliveries, manifests, claimIDs, releaseClaims, hydrations }
  } catch (error) { releaseClaims(); throw error }
}
