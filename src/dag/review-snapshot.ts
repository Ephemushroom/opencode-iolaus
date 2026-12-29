import { join, resolve } from "node:path"
import { Effect } from "effect"
import { compareSnapshots, type ReviewSnapshot } from "../review/snapshot"
import { inside } from "../shared/paths"
import { resolveInputs } from "./inputs"
import { classifyReview } from "./loop"
import type { DagNodeRecord, DagResultEnvelope, DagRunRecord } from "./types"
import { STRICT_REVIEW_CONTRACT } from "./verdict"

export type ReviewSnapshotReader = (owner: string, reviewerID: string, directory: string, paths: readonly string[], reviewedRoots?: readonly string[], kind?: "plan") => Effect.Effect<ReviewSnapshot>

const header = `${STRICT_REVIEW_CONTRACT}\nReview intent: `

export function isSnapshotReview(run: DagRunRecord, node: DagNodeRecord) {
  const { agent, kind = "agent", prompt } = node.definition
  return !run.definition.observed && kind === "agent" && agent === "momus" && prompt.startsWith(header)
    && /^(?:implementation(?: \((?:Standards only|Spec only|Standards and Spec)\))?|general work)\n/.test(prompt.slice(header.length))
    && !prompt.includes("<iolaus-planning>") && !!classifyReview(node, run.definition)
}

function capture(read: ReviewSnapshotReader, owner: string, node: DagNodeRecord, directory: string, paths: readonly string[], roots?: readonly string[], kind?: "plan"): Effect.Effect<ReviewSnapshot> {
  if (!node.execution) return Effect.succeed({ root: directory, files: {}, complete: false, reason: "missing_reviewer" })
  const { sessionID } = node.execution
  return Effect.suspend(() => read(owner, sessionID, directory, paths, roots, kind)).pipe(
    Effect.map(snapshot => kind ? { ...snapshot, kind } : snapshot),
    Effect.catchCause(() => Effect.succeed({ ...(kind ? { kind } : {}), root: directory, files: {}, complete: false, reason: "snapshot_unavailable" })))
}

export function captureReviewBaseline(read: ReviewSnapshotReader, run: DagRunRecord, node: DagNodeRecord, directory: string, project: string, planDirectory?: string) {
  const targets = new Map<string, string[]>([[directory, []]])
  const sources = new Set(resolveInputs(node, run).map(input => input.node))
  const hints = new Set<string>()
  let gap: string | undefined
  for (const source of run.nodes) {
    if (!sources.has(source.definition.id) || !source.result || (source.definition.kind ?? "agent") !== "agent") continue
    const provenance = source.result.provenance
    const executionDir = provenance.execution?.directory ?? source.execution?.directory
    if (!executionDir && source.definition.worktree) { gap = "missing_worktree"; continue }
    const dir = executionDir ?? source.definition.directory ?? run.definition.directory ?? project
    if (!targets.has(dir)) targets.set(dir, [])
    for (const path of provenance.receipt?.mutatedFiles ?? []) hints.add(resolve(dir, path))
  }
  // A receipt is a hint, never authority to inspect an additional checkout.
  const roots = [...targets.keys()].sort((a, b) => b.length - a.length)
  for (const path of hints) {
    const root = roots.find(dir => inside(dir, path))
    if (root) targets.get(root)!.push(path)
    else gap ??= "unbound_receipt"
  }
  if (planDirectory) targets.set(planDirectory, [])
  return Effect.forEach(targets, ([dir, paths]) => capture(read, run.ownerSessionID, node, dir, paths, undefined, dir === planDirectory ? "plan" : undefined).pipe(
    Effect.map(snapshot => ({ directory: dir, paths, snapshot })),
  )).pipe(Effect.map(targets => ({ targets, gap })))
}

export function checkReviewSnapshot(read: ReviewSnapshotReader | undefined, owner: string, node: DagNodeRecord): Effect.Effect<NonNullable<DagResultEnvelope["provenance"]["reviewSnapshot"]>> {
  return Effect.gen(function* () {
    const baseline = node.recovery?.reviewBaseline
    if (!read || !baseline?.targets.length) return { status: "unknown", changed: [], reason: read ? "missing_baseline" : "snapshot_unavailable" }
    let status: ReturnType<typeof compareSnapshots>["status"] = baseline.gap ? "unknown" : "current"
    const changed = new Set<string>(), reasons = new Set(baseline.gap ? [baseline.gap] : [])
    const multiple = baseline.targets.length > 1
    const roots = baseline.targets.map(target => target.directory)
    let lost = false
    for (const { directory, paths, snapshot } of baseline.targets) {
      const after = yield* capture(read, owner, node, directory, paths, roots, snapshot.kind)
      const delta = compareSnapshots(snapshot, after)
      if (snapshot.complete && delta.status === "unknown") lost = true
      if (delta.status === "current") continue
      // A gap in one checkout cannot erase proven drift in another.
      if (status !== "stale") status = delta.status
      for (const path of delta.changed) changed.add(multiple ? join(snapshot.root, path) : path)
      const reason = snapshot.reason ?? after.reason ?? delta.reason
      if (reason) reasons.add(multiple ? `${directory}: ${reason}` : reason)
    }
    return { status, changed: [...changed].sort(), ...(lost ? { lostCoverage: true } : {}), ...(reasons.size ? { reason: [...reasons].join("; ") } : {}) }
  })
}
