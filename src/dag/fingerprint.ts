import { createHash } from "node:crypto"
import { canonicalJson } from "./canonical-json"
import type { DagDefinition, DagNodeDefinition } from "./types"

// Persisted digests used 4 before runtime defaultConcurrency became 5; changing this invalidates stored authorizations and reuse.
const LEGACY_DEFAULT_MAX_PARALLEL = 4

function normalizedNode(node: DagNodeDefinition): Record<string, unknown> {
  return {
    id: node.id,
    kind: node.kind ?? "agent",
    agent: node.agent ?? null,
    model: node.model ?? null,
    prompt: node.prompt,
    when: node.when ?? null,
    dependsOn: [...node.dependsOn].sort(),
    inputs: [...(node.inputs ?? [])]
      .map((input) => ({ node: input.node, field: input.field ?? "payload" }))
      .sort((left, right) => `${left.node}:${left.field}`.localeCompare(`${right.node}:${right.field}`)),
    maxAttempts: node.maxAttempts ?? 1,
    // Added only when set, so fingerprints of nodes without it (and stored Atlas authorizations) are unchanged.
    ...(node.worktree ? { worktree: true } : {}),
    ...(node.baseRef === undefined ? {} : { baseRef: node.baseRef }),
    ...(node.basePin === undefined ? {} : { basePin: node.basePin }),
    ...(node.directory === undefined ? {} : { directory: node.directory }),
    ...(node.reference === undefined ? {} : { reference: node.reference }),
  }
}

export function normalizedDefinition(definition: DagDefinition): unknown {
  return {
    name: definition.name,
    maxParallel: definition.maxParallel ?? LEGACY_DEFAULT_MAX_PARALLEL,
    ...(definition.baseRef === undefined ? {} : { baseRef: definition.baseRef }),
    ...(definition.directory === undefined ? {} : { directory: definition.directory }),
    ...(definition.reference === undefined ? {} : { reference: definition.reference }),
    nodes: [...definition.nodes].sort((left, right) => left.id.localeCompare(right.id)).map(normalizedNode),
  }
}

export function fingerprint(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex")
}

export function graphFingerprint(definition: DagDefinition): string {
  return fingerprint(normalizedDefinition(definition))
}

export function nodeFingerprint(node: DagNodeDefinition, upstream: readonly string[] = [], inheritedBaseRef?: string): string {
  return fingerprint({ node: normalizedNode(node), upstream: [...upstream].sort(),
    ...(node.worktree && node.baseRef === undefined && inheritedBaseRef !== undefined ? { inheritedBaseRef } : {}) })
}

export function fingerprintNodes(definition: DagDefinition): Map<string, string> {
  const nodes = new Map(definition.nodes.map((node) => [node.id, node]))
  const fingerprints = new Map<string, string>()
  const of = (id: string): string => {
    const known = fingerprints.get(id)
    if (known !== undefined) return known
    const node = nodes.get(id)!
    const computed = nodeFingerprint(node, node.dependsOn.map(of), definition.baseRef)
    fingerprints.set(id, computed)
    return computed
  }
  for (const node of definition.nodes) of(node.id)
  return fingerprints
}
