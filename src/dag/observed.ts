import { randomUUID } from "node:crypto"
import { Cause, Effect, Exit, type Scope } from "effect"
import { errorMessage } from "./errors"
import { graphFingerprint, nodeFingerprint } from "./fingerprint"
import { sameExecution, terminal } from "./execution-state"
import { deriveObservedStatus } from "./frontier"
import type { RunCommit, RunEvent } from "./commit"
import type { DagRunner } from "./runner"
import type { DagStore } from "./store"
import type { DagDefinition, DagNodeDefinition, DagNodeRecord, DagObservedStart, DagObservedUpdate, DagResultEnvelope, DagRunRecord } from "./types"

export function createObservedBatches(
  store: Pick<DagStore, "getRun" | "observedRun" | "observedNode">,
  commits: Pick<RunCommit, "recompute" | "commitEvents" | "createWithEvents" | "event" | "save" | "notify">,
  lifetime: { readonly now: () => number; readonly scope: Scope.Scope; readonly reattach: DagRunner["reattach"]; readonly trace: (event: string, data: Record<string, unknown>) => void },
) {
  const { now, scope, reattach, trace } = lifetime
  const { recompute: retryConflict, commitEvents, createWithEvents, event, save, notify } = commits
  const slug = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "subagent"
  const stranded = (runID: string, node: DagNodeRecord): boolean => {
    const run = store.getRun(runID)
    if (!run || terminal(run.status)) return false
    const live = run.nodes.find((candidate) => candidate.definition.id === node.definition.id)
    return live !== undefined && live.status === node.status && sameExecution(live, node)
  }
  function observed(runID: string, nodeID: string, update: DagObservedUpdate, expected?: DagNodeRecord): void {
    retryConflict(() => {
      const run = store.getRun(runID)
      const node = run?.nodes.find((candidate) => candidate.definition.id === nodeID)
      if (!run || !node || !run.definition.observed) return
      if (expected && (node.status !== expected.status || !sameExecution(node, expected))) return
      if (update.status === "running" && update.woke && (node.status !== "completed" || run.status === "cancelled")) return
      const at = now()
      // A child's settle can arrive twice (its idle event and the tool result); the first one wins, a later one only fills a missing model.
      if (update.status !== "running" && node.status !== "running") {
        if (update.status !== "completed" || !update.model || node.definition.model) return
        const definition = { ...node.definition, model: update.model }
        const patched: DagRunRecord = { ...run, definition: { ...run.definition, nodes: run.definition.nodes.map((candidate) => candidate.id === nodeID ? definition : candidate) },
          nodes: run.nodes.map((candidate) => candidate.definition.id === nodeID ? { ...candidate, definition, updatedAt: at } : candidate), updatedAt: at }
        save(patched)
        return
      }
      let next: DagNodeRecord
      if (update.status === "running") {
        const sessionID = update.sessionID ?? node.execution?.sessionID
        const execution = sessionID && (update.sessionID || update.directory)
          ? { ...node.execution, nodeID, attempt: node.attempt, sessionID, ...(update.directory ? { directory: update.directory } : {}) }
          : node.execution
        const definition = update.model && !node.definition.model ? { ...node.definition, model: update.model } : node.definition
        if (node.status === "running") {
          if (execution === node.execution && definition === node.definition) return
          next = { ...node, definition, ...(execution ? { execution } : {}), updatedAt: at }
        } else {
          const attempt = node.attempt + 1
          next = { ...node, definition, status: "running", attempt, error: undefined, ...(execution ? { execution: { ...execution, attempt } } : {}), updatedAt: at }
        }
      } else if (update.status === "completed") {
        const model = node.definition.model ?? update.model
        const result: DagResultEnvelope = { runID, nodeID, generation: run.generation, attempt: node.attempt, status: "completed", payload: { text: update.text }, provenance: { parentNodeIDs: node.definition.dependsOn, ...(node.execution ? { execution: node.execution } : {}), agent: node.definition.agent ?? "", model: model ?? "" }, createdAt: at }
        next = { ...node, ...(model && !node.definition.model ? { definition: { ...node.definition, model } } : {}), status: "completed", result, error: undefined, updatedAt: at }
      } else next = { ...node, status: update.status, error: update.error, updatedAt: at }
      const nodes = run.nodes.map((candidate) => candidate.definition.id === nodeID ? next : candidate)
      const definitionNodes = next.definition === node.definition ? run.definition.nodes : run.definition.nodes.map((candidate) => candidate.id === nodeID ? next.definition : candidate)
      const status = deriveObservedStatus({ ...run, nodes })
      const definition = definitionNodes === run.definition.nodes ? run.definition : { ...run.definition, nodes: definitionNodes }
      const updated: DagRunRecord = { ...run, definition, nodes, status, updatedAt: at }
      const events: RunEvent[] = [{ type: update.status === "running" ? "node.started" : update.status === "completed" ? "node.completed" : "node.failed", nodeID,
        payload: update.status === "completed" ? { text: update.text } : update.status === "running" ? undefined : { message: update.error, status: update.status } }]
      if (status !== run.status && (status === "completed" || status === "failed")) events.push({ type: `run.${status}` })
      commitEvents(updated, events, [])
      notify(updated)
    })
  }
  const recoverObserved = (run: DagRunRecord): Effect.Effect<void> => Effect.gen(function* () {
    for (const node of run.nodes) {
      if (node.status !== "running" || !stranded(run.runID, node)) continue
      // The live observer may follow the call up while recovery waits; its newer state wins over the stranded one.
      const settle = (update: DagObservedUpdate) => Effect.sync(() => observed(run.runID, node.definition.id, update, node))
      const ref = node.execution
      if (!ref) {
        trace("iolaus.dag.recovered", { runID: run.runID, nodeID: node.definition.id, outcome: "interrupted" })
        yield* settle({ status: "interrupted", error: "The controller stopped before the subagent session was known" })
        continue
      }
      trace("iolaus.dag.recovered", { runID: run.runID, nodeID: node.definition.id, outcome: "reattached", sessionID: ref.sessionID })
      yield* Effect.forkIn(Effect.gen(function* () {
        const outcome = yield* Effect.exit(reattach(ref))
        if (!Exit.isSuccess(outcome)) return yield* settle({ status: "failed", error: errorMessage(Cause.squash(outcome.cause)) })
        if (outcome.value === undefined) return yield* settle({ status: "interrupted", error: "The controller stopped before the subagent session received its prompt" })
        const payload = outcome.value.payload
        const text = payload !== null && typeof payload === "object" && !Array.isArray(payload) && typeof payload.text === "string" ? payload.text : ""
        yield* settle({ status: "completed", text })
      }), scope)
    }
  })
  return {
    observe: (input: DagObservedStart) => Effect.sync(() => retryConflict(() => {
      const at = now()
      const batch = input.batch ?? { kind: "call" as const, id: randomUUID() }
      const run = input.runID ? store.getRun(input.runID) : store.observedRun(input.ownerSessionID, batch)
      if (input.runID && (!run?.definition.observed || run.ownerSessionID !== input.ownerSessionID)) throw new Error("Unknown observed batch")
      if (input.parentNodeID && !run?.nodes.some((node) => node.definition.id === input.parentNodeID)) throw new Error("Parent must belong to the observed batch")
      const nodeID = `${(run?.nodes.length ?? 0) + 1}-${slug(input.title)}`
      const definition: DagNodeDefinition = { id: nodeID, title: input.title, agent: input.agent, ...(input.model ? { model: input.model } : {}), prompt: input.prompt, dependsOn: input.parentNodeID ? [input.parentNodeID] : [] }
      const record: DagNodeRecord = { definition, fingerprint: nodeFingerprint(definition), status: "running", attempt: 1, ...(input.sessionID ? { execution: { nodeID, attempt: 1, sessionID: input.sessionID, ...(input.directory ? { directory: input.directory } : {}) } } : {}), createdAt: at, updatedAt: at }
      if (!run) {
        const created: DagDefinition = { name: "Subagent calls", observed: true, observedBatch: batch, nodes: [definition] }
        const next: DagRunRecord = { runID: randomUUID(), ownerSessionID: input.ownerSessionID, name: created.name, definition: created, fingerprint: graphFingerprint(created), generation: 1, status: "running", nodes: [record], createdAt: at, updatedAt: at }
        createWithEvents(next, [{ type: "run.started" }, { type: "node.started", nodeID }])
        return { runID: next.runID, nodeID }
      }
      const grown: DagDefinition = { ...run.definition, nodes: [...run.definition.nodes, definition] }
      const next: DagRunRecord = { ...run, definition: grown, fingerprint: graphFingerprint(grown), status: "running", nodes: [...run.nodes, record], updatedAt: at }
      event(next, "node.started", nodeID)
      return { runID: run.runID, nodeID }
    })),
    observed: (runID: string, nodeID: string, update: DagObservedUpdate) => Effect.sync(() => observed(runID, nodeID, update)),
    observedChild: (sessionID: string) => Effect.sync(() => {
      const found = store.observedNode(sessionID)
      return found ? { runID: found.runID, nodeID: found.nodeID, owner: found.ownerSessionID } : undefined
    }),
    recover: recoverObserved,
  }
}
