import type { DagNodeRecord, DagResolvedInput, DagRunRecord, JsonValue } from "./types"

export function resolveInputs(node: DagNodeRecord, run: DagRunRecord): DagResolvedInput[] {
  const bindings = (node.definition.inputs ?? []).flatMap((binding) =>
    binding.node === "*" ? node.definition.dependsOn.map((id) => ({ node: id, ...(binding.field === undefined ? {} : { field: binding.field }) })) : [binding])
  return bindings.map((binding) => {
    const source = run.nodes.find((candidate) => candidate.definition.id === binding.node)
    const result = source?.result
    if (source?.status === "skipped") {
      return { node: binding.node, field: binding.field ?? "payload", value: null, provenance: { agent: source.definition.agent ?? "", model: source.definition.model ?? "", attempt: source.attempt, status: "skipped", sessionID: null } }
    }
    const payload = result?.payload ?? null
    const value = binding.field !== undefined && payload !== null && typeof payload === "object" && !Array.isArray(payload)
      ? payload[binding.field] ?? null : payload
    return {
      node: binding.node,
      field: binding.field ?? "payload",
      value,
      provenance: result ? { agent: result.provenance.agent, model: result.provenance.model, attempt: result.attempt, status: result.status, sessionID: result.provenance.execution?.sessionID ?? null, ...(result.inputRevision ? { inputRevision: result.inputRevision } : {}) } : null,
    }
  })
}

export function conditionSource(run: DagRunRecord): Map<string, JsonValue | null> {
  return new Map(run.nodes.map((node) => [node.definition.id, node.status === "skipped" ? null : node.result?.payload ?? null]))
}

export function buildInputs(node: DagNodeRecord, run: DagRunRecord): string | undefined {
  const inputs = resolveInputs(node, run)
  return inputs.length === 0 ? undefined : `<iolaus-dag-inputs>${JSON.stringify(inputs).replaceAll("<", "\\u003c")}</iolaus-dag-inputs>`
}
