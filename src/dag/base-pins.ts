import type { HomeRepoRepositoryConfig } from "../config/options"
import { type BaselineBatch, baselineConfigs } from "../homerepo/baseline"
import { inspectRepository, resolveBaseRef, type RepositoryInfo } from "../homerepo/git"
import type { HomeRepoStore } from "../state/home-repo-store"
import { DagValidationError } from "./errors"
import type { DagStore } from "./store"
import type { DagBasePin, DagDefinition, DagRunRecord } from "./types"
import { nodeWorktreeBranch } from "./worktree"

export async function resolveBasePins(definition: DagDefinition, project: string, previous?: {
  run: DagRunRecord; sources: ReturnType<DagStore["worktreeSources"]>; store: HomeRepoStore; growth: boolean
}, policy?: { configs: readonly HomeRepoRepositoryConfig[]; batch: BaselineBatch }): Promise<DagDefinition> {
  const oldNodes = new Map(previous?.run.nodes.map((node) => [node.definition.id, node]))
  const pins = new Map<string, DagBasePin>()
  const configs = policy && baselineConfigs(policy.configs)
  const batch = policy?.batch
  const repositories = new Map<string, RepositoryInfo | undefined>()
  const common = (directory: string) => {
    if (!repositories.has(directory)) repositories.set(directory, inspectRepository(directory))
    return repositories.get(directory)?.commonDir
  }
  const nodes = []
  for (const node of definition.nodes) {
    const directory = node.directory ?? definition.directory ?? project
    const authored = node.worktree ? node.baseRef ?? definition.baseRef : undefined
    const prior = oldNodes.get(node.id)
    const source = previous?.sources.get(node.id) ?? (prior?.definition.worktree ? {
      directory: prior.definition.directory ?? previous?.run.definition.directory ?? project,
      pin: prior.definition.basePin, materialized: Boolean(prior.execution?.directory || prior.result),
    } : undefined)
    const receipt = previous?.store.getFlowCreation(previous.run.runID, node.id)
    const changed = () => new DagValidationError(`Cannot change baseRef on an already-materialized worktree node; use a new node ID or start a new Flow: ${node.id}`)
    const branch = previous && nodeWorktreeBranch(previous.run.runID, node.id)
    const previousCommon = source && (source.pin?.commonDir ?? common(source.directory))
    const previousOccupant = previous && previousCommon && branch ? previous.store.getCreationByBranch(previousCommon, branch) : undefined
    const materialized = source?.materialized || Boolean(receipt || previousOccupant)
    const commonDir = node.worktree && (authored !== undefined || previous || policy) ? common(directory) : undefined
    const config = commonDir ? configs?.get(commonDir) : undefined
    const implicit = source?.pin?.implicit && source.directory === directory && source.pin.commonDir === commonDir ? source.pin
      : previous?.growth && node.basePin?.implicit ? node.basePin : undefined
    const ref = authored ?? (node.worktree ? implicit?.ref : undefined)
    if (materialized && (!node.worktree || source?.directory !== directory || source.pin?.ref !== ref)) throw changed()
    if (previous && branch && node.worktree && commonDir) {
      const occupant = commonDir === previousCommon ? previousOccupant : previous.store.getCreationByBranch(commonDir, branch)
      if ((occupant && occupant.creationID !== receipt?.creationID) || (receipt && (receipt.commonDir !== commonDir
        || receipt.branch !== branch || receipt.requestedBaseRef !== ref || receipt.baseOid !== source?.pin?.oid))) throw changed()
    }
    if (ref === undefined && (!config?.baseline || previous?.growth || (materialized && !source?.pin))) {
      const { basePin, ...unPinned } = node
      nodes.push(basePin ? unPinned : node)
      continue
    }
    const priorPin = source?.pin
    if (materialized && (commonDir !== priorPin?.commonDir || (node.basePin && node.basePin.oid !== priorPin?.oid))) throw changed()
    if (!commonDir) throw new DagValidationError(`Cannot resolve baseRef ${ref}: not a Git repository: ${directory}`)
    if ((prior?.definition.worktree || materialized) && priorPin && priorPin.ref === ref && source?.directory === directory && priorPin.commonDir === commonDir) {
      nodes.push({ ...node, basePin: priorPin })
      continue
    }
    if (previous?.growth && node.basePin) {
      if (node.basePin.commonDir !== commonDir || node.basePin.ref !== ref) throw changed()
      nodes.push(node)
      continue
    }
    const key = JSON.stringify([directory, authored])
    let pin = pins.get(key)
    if (!pin) {
      if (config?.baseline && batch && !previous?.growth) {
        const base = await batch.resolve(repositories.get(directory)!, config, authored)
        pin = { ref: base.requestedBaseRef, commonDir, oid: base.baseOid, ...(authored ? {} : { implicit: true }) }
      } else {
        if (!ref) throw changed()
        pin = { ref, commonDir, oid: resolveBaseRef(directory, ref) }
      }
      pins.set(key, pin)
    }
    nodes.push({ ...node, basePin: pin })
  }
  return { ...definition, nodes }
}
