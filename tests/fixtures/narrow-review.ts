import type { DagViewRun } from "../../src/tui/view"

export function failedReviewGate(run: DagViewRun): DagViewRun {
  const done = { ...run.nodes[0], status: "completed" }
  return { ...run, status: "paused", nodes: [
    ...Array.from({ length: 8 }, (_, i) => ({ ...done, id: `task-${i}` })),
    { ...done, id: "standards", review: { verdict: "fail" } },
    { ...done, id: "spec", review: { verdict: "pass" } },
    { ...done, id: "fix", dependsOn: ["standards", "spec"] },
    { ...done, id: "accept", kind: "gate", status: "waiting_approval", dependsOn: ["fix"] },
  ] }
}
