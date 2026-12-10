import { basename, dirname, join } from "node:path"
import { Effect } from "effect"
import { canonicalProject } from "../shared/paths"
import { resolveDagDatabasePath, type DagStore } from "./store"
import type { DagController, DagLineage } from "./controller"
import type { DagChildIdentity } from "./types"
import { terminal } from "./execution-state"
import { nodeWorktree } from "./worktree"

type SharedController = { readonly controller: DagController; refs: number }
const registryKey = Symbol.for("iolaus.dag.controllers.v1")
const processRegistry: typeof globalThis & { [registryKey]?: Map<string, SharedController> } = globalThis
const sharedControllers = processRegistry[registryKey] ??= new Map()

export function controllerRegistry(directory: string, path = resolveDagDatabasePath(directory)) {
  const databasePath = canonicalProject(join(canonicalProject(dirname(path)), basename(path)))
  const project = canonicalProject(directory)
  const key = JSON.stringify([databasePath, project])
  const release = (shared: SharedController) => Effect.sync(() => {
    shared.refs -= 1
    if (shared.refs > 0) return
    if (sharedControllers.get(key) === shared) sharedControllers.delete(key)
    Effect.runSync(shared.controller.close)
  })
  return {
    databasePath,
    project,
    acquire(replaceExisting = false): DagController | undefined {
      const existing = sharedControllers.get(key)
      if (!existing) return undefined
      if (replaceExisting) {
        Effect.runSync(existing.controller.close)
        return undefined
      }
      existing.refs += 1
      return { ...existing.controller, close: release(existing) }
    },
    register(controller: DagController): DagController {
      const shared: SharedController = { controller, refs: 1 }
      sharedControllers.set(key, shared)
      return { ...controller, close: release(shared) }
    },
    ownerController(owner: string | undefined): DagController | undefined {
      return sharedControllers.get(JSON.stringify([databasePath, owner]))?.controller
    },
    ownerRunning(store: Pick<DagStore, "runningProjects">, ownerSessionID: string): boolean {
      return store.runningProjects(ownerSessionID).some((owner) => owner === project || sharedControllers.has(JSON.stringify([databasePath, owner])))
    },
    findRun(store: Pick<DagStore, "getRun" | "ownerProject">, identity: DagChildIdentity) {
      const run = store.getRun(identity.runID, true)
      const transition = run && !terminal(run.status) && !run.definition.observed ? run.nodes.find((node) => node.status === "starting"
        && node.runtime?.handoff?.sourceSessionID === identity.sessionID
        && (identity.token === node.runtime.handoff.sourceToken || identity.token === node.runtime.identity.token)) : undefined
      if (transition) return { run: run!, node: transition, ownerProject: store.ownerProject(identity.runID)!,
        directoryDrift: `Session handoff in progress for ${transition.definition.id}. Stop this turn.` }
      const node = run?.nodes.find((value) => value.definition.id === identity.nodeID)
      if (!run || terminal(run.status) || run.definition.observed || !node || (node.definition.kind ?? "agent") !== "agent"
        || !["running", "starting", "waiting_input"].includes(node.status) || node.execution?.sessionID !== identity.sessionID
        || node.runtime?.identity.token !== identity.token || node.execution.identity?.token !== identity.token) return undefined
      const ownerProject = store.ownerProject(identity.runID)!
      const base = node.definition.directory ?? run.definition.directory ?? ownerProject
      const expected = node.execution.directory ?? (node.definition.worktree ? nodeWorktree(base, run.runID, node.definition.id).path : base)
      const directoryDrift = canonicalProject(expected) !== canonicalProject(identity.directory)
        ? `Execution directory drift for ${identity.nodeID}; expected ${expected}, got ${identity.directory}. Stop this turn.` : undefined
      return { run, node, ownerProject, directoryDrift }
    },
    lineage(store: Pick<DagStore, "getRun" | "ownerProject" | "planTargets">, runID: string, nodeID: string, sessionID: string): DagLineage | undefined {
      const foreign = store.getRun(runID) ? undefined : store.getRun(runID, true)
      const candidate = foreign?.nodes.find((node) => node.definition.id === nodeID)
      const directory = candidate?.execution?.directory ?? candidate?.result?.provenance.execution?.directory ?? candidate?.definition.directory ?? foreign?.definition.directory
      const run = foreign ? (directory !== undefined && canonicalProject(directory) === project ? foreign : undefined) : store.getRun(runID)
      if (!run || run.definition.observed) return undefined
      const node = run.nodes.find((candidate) => candidate.definition.id === nodeID)
      if (node?.execution?.sessionID !== sessionID && node?.result?.provenance.execution?.sessionID !== sessionID) return undefined
      if (!run.authorizedPlan) return run
      const authorizedTargets = store.planTargets(runID)
      return { ...run, atlasPlanDirectory: run.definition.directory ?? store.ownerProject(runID), atlasNodeID: nodeID, ...(authorizedTargets.length ? { authorizedTargets } : {}) }
    },
  }
}
