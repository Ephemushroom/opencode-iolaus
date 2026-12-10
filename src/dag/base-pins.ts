import { inspectRepository, resolveBaseRef } from "../homerepo/git"
import type { HomeRepoStore } from "../state/home-repo-store"
import { DagValidationError } from "./errors"
import type { DagStore } from "./store"
import type { DagBasePin, DagDefinition, DagRunRecord } from "./types"
import { nodeWorktreeBranch } from "./worktree"

export function resolveBasePins(definition: DagDefinition, project: string, previous?: {
  run: DagRunRecord; sources: ReturnType<DagStore["worktreeSources"]>; store: HomeRepoStore; growth: boolean
}): DagDefinition {
  const oldNodes = new Map(previous?.run.nodes.map((node) => [node.definition.id, node]))
  const pins = new Map<string, DagBasePin>()
  const repositories = new Map<string, string | undefined>()
  const common = (directory: string) => {
    if (!repositories.has(directory)) repositories.set(directory, inspectRepository(directory)?.commonDir)
    return repositories.get(directory)
  }
  const nodes = definition.nodes.map((node) => {
    const directory = node.directory ?? definition.directory ?? project
    const ref = node.worktree ? node.baseRef ?? definition.baseRef : undefined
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
    if (materialized && (!node.worktree || source?.directory !== directory || source.pin?.ref !== ref)) throw changed()
    const commonDir = node.worktree && (ref !== undefined || previous) ? common(directory) : undefined
    if (previous && branch && node.worktree && commonDir) {
      const occupant = commonDir === previousCommon ? previousOccupant : previous.store.getCreationByBranch(commonDir, branch)
      if ((occupant && occupant.creationID !== receipt?.creationID) || (receipt && (receipt.commonDir !== commonDir
        || receipt.branch !== branch || receipt.requestedBaseRef !== ref || receipt.baseOid !== source?.pin?.oid))) throw changed()
    }
    if (ref === undefined) {
      if (!node.basePin) return node
      const { basePin, ...authored } = node
      return authored
    }
    const priorPin = source?.pin
    if (materialized && (commonDir !== priorPin?.commonDir || (node.basePin && node.basePin.oid !== priorPin?.oid))) throw changed()
    if (!commonDir) throw new DagValidationError(`Cannot resolve baseRef ${ref}: not a Git repository: ${directory}`)
    if ((prior?.definition.worktree || materialized) && priorPin?.ref === ref && source?.directory === directory && priorPin.commonDir === commonDir)
      return { ...node, basePin: priorPin }
    if (previous?.growth && node.basePin) {
      if (node.basePin.commonDir !== commonDir || node.basePin.ref !== ref) throw changed()
      return node
    }
    const key = JSON.stringify([directory, ref])
    let pin = pins.get(key)
    if (!pin) {
      pin = { ref, commonDir, oid: resolveBaseRef(directory, ref) }
      pins.set(key, pin)
    }
    return { ...node, basePin: pin }
  })
  return { ...definition, nodes }
}
