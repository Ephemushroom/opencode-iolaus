// Minimized regression scenarios from tests/team-runtime.test.ts at 61eb121.
export const corpus = [
  {
    id: "internal-stop", severity: "critical", source: "src/team/store.ts", test: "internal steering shutdown fences subsequent waves and team closure",
    scenario: "Steering admission fails. The node is interrupted but its child stop fails. The lead dispatches a new wave in the shared checkout.",
    fault: "Check only run.cancelled stop receipts and open runs before dispatch or closure.",
    fixed: "Also reject dispatch and closure on pending or failed runtime.managedStop across prior waves; allow confirmed stops.",
  },
  {
    id: "stale-revision", severity: "high", source: "src/team/store.ts", test: "steering cannot release dependent tasks",
    scenario: "A member proves its turn at revision 0. A supplement advances inputRevision before the done transaction. A dependent waits on this claim.",
    fault: "Inside the transaction match live identity and admitted execution only. Accept done from the old turn.",
    fixed: "Inside the same transaction also require runtime.inputRevision to equal the proved revision. Reject stale done before releasing dependencies.",
  },
  {
    id: "seat-escalation", severity: "critical", source: "src/dag/settlement.ts", test: "fixed team seats cannot escalate",
    scenario: "A managed deep-low seat returns ESCALATE: deep-high. The higher lane is configured but absent from the roster.",
    fault: "Apply ordinary deep-low escalation to every matching reply, replacing the seat's lane and rerunning it.",
    fixed: "Require !current.definition.managed before ordinary escalation. Keep the managed seat on its authorized lane.",
  },
] as const
