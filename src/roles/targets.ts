import { homedir } from "node:os"
import { resolve } from "node:path"
import { canonicalProject } from "../shared/paths"
import type { DagReference } from "../dag/directory"
import type { DagDefinition } from "../dag/types"
import { copyInto, defaultWorktreePath, ensureWorktree, repositoryRoot } from "../dag/worktree"
import type { Plan } from "./plan"
import { PLANS_DIR } from "../config/home"
import { compilePlan, gitHead, type Delivery, type StartWorkArgs } from "./startwork"

export interface PlanRepository {
  readonly identity: string
  readonly id: string
  readonly label: string
  readonly reference?: string
  readonly directory: string
  readonly base?: string
  readonly delivery?: Delivery
}

export interface PlanTargets {
  readonly planRoot: string
  readonly parallel: boolean
  readonly repositories: readonly PlanRepository[]
  readonly tickets: ReadonlyMap<string, PlanRepository>
}

export function prepareStartWork(plan: Plan, directory: string, args: StartWorkArgs, references: readonly DagReference[] = []): { readonly definition: DagDefinition; readonly deliveries: readonly Delivery[] } {
  const routed = plan.tickets.some((ticket) => ticket.repo !== undefined)
  const errors = [...new Set(plan.tickets.flatMap((ticket) => {
    if (!ticket.repo) return []
    const reference = references.find((entry) => entry.name === ticket.repo)
    return !reference ? [`Unknown repo alias: ${ticket.repo}`] : reference.source.type !== "local" ? [`Repo alias ${ticket.repo} is a git reference; /start-work requires local references`] : []
  }))]
  if (errors.length) throw new Error(errors.join("\n"))
  const owner = canonicalProject(directory)
  const sources = plan.tickets.map((ticket) => {
    const path = ticket.repo ? references.find((entry) => entry.name === ticket.repo)!.path : directory
    const canonical = canonicalProject(path)
    const root = repositoryRoot(canonical)
    return { ticket, directory: canonical, root, identity: root ?? canonical }
  })
  const unique = sources.filter((source, index) => sources.findIndex((other) => other.identity === source.identity) === index)
  if (args.parallel && unique.length < 2) throw new Error("--parallel runs tickets in different repositories concurrently; single-repo /start-work shares one working tree. Use **Repo:** targets in two repositories, or /team for parallel worktrees in one repo")
  if (args.worktreePath && unique.length > 1) throw new Error("--worktree <path> applies to a single repository; omit the path for multi-repo plans so each repository gets its own default worktree")
  if (!args.worktree && sources.some((source) => unique.find((target) => target.identity === source.identity)!.directory !== source.directory))
    throw new Error("Aliases of the same repository target different working directories; use --worktree to share one delivery worktree, or point those aliases at the same directory")
  if (args.worktree) {
    const missing = unique.filter((source) => !source.root)
    if (missing.length) throw new Error(`--worktree needs a git repository for every target: ${missing.map((source) => source.directory).join(", ")}`)
  }
  const branch = `iolaus/${plan.slug}`
  const used = new Set<string>()
  const repositories: PlanRepository[] = unique.map((source) => {
    const label = source.ticket.repo ?? "home"
    const stem = label.toLowerCase().replace(/[^a-z0-9-]/g, "-")
    let id = stem
    for (let suffix = 2; used.has(id); suffix++) id = `${stem}-${suffix}`
    used.add(id)
    let effective = source.directory
    let delivery: Delivery | undefined
    if (args.worktree) {
      effective = args.worktreePath ? resolve(directory, args.worktreePath.replace(/^~(?=\/|$)/, homedir())) : defaultWorktreePath(source.root!, routed ? `iolaus-${plan.slug}` : plan.slug)
      ensureWorktree(source.directory, effective, branch)
      if (source.directory === owner) copyInto(directory, effective, `${PLANS_DIR}/${plan.slug}`)
      delivery = { directory: effective, branch, root: source.root!, pr: args.makePr, ship: args.ship }
    }
    return { identity: source.identity, id, label, ...(source.ticket.repo ? { reference: source.ticket.repo } : {}), directory: canonicalProject(effective), base: gitHead(effective), ...(delivery ? { delivery } : {}) }
  })
  const deliveries = repositories.flatMap((target) => target.delivery ? [target.delivery] : [])
  if (!routed) return { definition: compilePlan(plan, repositories[0].base, deliveries[0], undefined, args), deliveries }
  const tickets = new Map(sources.map((source) => [source.ticket.id, repositories.find((target) => target.identity === source.identity)!]))
  return { definition: compilePlan(plan, undefined, undefined, { planRoot: owner, parallel: args.parallel ?? false, repositories, tickets }, args), deliveries }
}
