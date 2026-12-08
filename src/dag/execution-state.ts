import type { DagNodeRecord, DagQuestion, DagRunRecord } from "./types"

export function terminal(status: DagRunRecord["status"]): status is "completed" | "failed" | "cancelled" {
  return status === "completed" || status === "failed" || status === "cancelled"
}

export function activeQuestion(question: DagQuestion): boolean {
  return question.phase === "open" || question.phase === "reserved"
}

export function matchesQuestion(node: DagNodeRecord, question: DagQuestion): boolean {
  return node.definition.id === question.nodeID && node.fingerprint === question.fingerprint && node.attempt === question.attempt
    && node.runtime?.identity.token === question.token && node.execution?.sessionID === question.sessionID
}

export function sameExecution(node: DagNodeRecord, expected: DagNodeRecord): boolean {
  return node.fingerprint === expected.fingerprint && node.attempt === expected.attempt && node.execution?.sessionID === expected.execution?.sessionID
    && node.runtime?.identity.token === expected.runtime?.identity.token && node.runtime?.turnMessageID === expected.runtime?.turnMessageID
    && node.runtime?.inputRevision === expected.runtime?.inputRevision
}

export function activeExecution(run: DagRunRecord | undefined, expected: DagNodeRecord): DagNodeRecord | undefined {
  const node = run?.nodes.find((candidate) => candidate.definition.id === expected.definition.id)
  return run && !terminal(run.status) && node && (node.status === "starting" || node.status === "running") && sameExecution(node, expected) ? node : undefined
}

export function updateNode(run: DagRunRecord, nodeID: string, at: number, update: (node: DagNodeRecord) => DagNodeRecord): DagRunRecord {
  return { ...run, updatedAt: at, nodes: run.nodes.map((node) => node.definition.id === nodeID ? update(node) : node) }
}

export function resumeQuestionNode(run: DagRunRecord, nodeID: string, at: number): DagRunRecord {
  return updateNode(run, nodeID, at, (value) => ({ ...value, status: "running", updatedAt: at,
    ...(value.recovery?.continueFrom ? { recovery: { ...value.recovery, continueFrom: undefined } } : {}) }))
}
