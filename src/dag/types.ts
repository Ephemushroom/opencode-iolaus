import type { NodeRecovery } from "./rescue"
import type { NodeReceiptSummary } from "./receipts"
import type { PlanRoot } from "../config/plan-root"
import type { compareSnapshots, ReviewSnapshot } from "../review/snapshot"

export type JsonPrimitive = string | number | boolean | null
export type JsonValue = JsonPrimitive | JsonValue[] | { readonly [key: string]: JsonValue }

/**
 * `agent` runs a child session; `judge` makes one model call with no session and
 * is the cheap shape for reviews; `gate` waits for a human. There is no separate
 * fan-in kind: a join is an ordinary agent node binding `inputs: [{node: "*"}]`.
 */
export type DagNodeKind = "agent" | "judge" | "gate"
export interface DagBasePin {
  readonly implicit?: true
  readonly ref: string
  readonly oid: string
  readonly commonDir: string
}
export type PlanTargetManifest = {
  readonly planRoot?: PlanRoot
  readonly commonDir: string
  readonly directory: string
  readonly workingDirectory?: string
  readonly branch?: string
  readonly worktreeGitDir?: string
  readonly ownership: "created" | "borrowed" | "current"
  readonly claimID?: string
  readonly creationID?: string
  readonly reviewBaseOid?: string
  readonly baseRef?: string
  readonly prBaseBranch?: string
  readonly prMergeBaseOid?: string
  readonly preExistingCommits?: number
  readonly cleanupEligible: boolean
  readonly ticketIDs: readonly string[]
  readonly selectors: Readonly<Record<string, { readonly repo?: string; readonly worktree?: { readonly kind: "path" | "branch"; readonly value: string }; readonly baseRef?: string }>>
}
export interface DagPlanTargets {
  readonly manifests: readonly PlanTargetManifest[]
  readonly claimIDs: readonly string[]
}
export type DagRunStatus = "running" | "paused" | "completed" | "failed" | "cancelled" | "interrupted"
export type DagNodeStatus =
  | "pending"
  | "ready"
  | "starting"
  | "running"
  | "completed"
  | "reused"
  | "failed"
  | "blocked"
  | "cancel_requested"
  | "cancelled"
  | "interrupted"
  | "needs_retry"
  | "skipped"
  | "waiting_approval"
  | "waiting_input"

/**
 * Deterministic predicate over settled upstream results. `node` must be a
 * dependency. `field` is a dotted path into the upstream payload; omit it to
 * test the whole payload. A skipped or failed upstream resolves to null.
 */
export type DagCondition =
  | {
      readonly node: string
      readonly field?: string
      readonly equals?: JsonValue
      readonly includes?: string
      readonly matches?: string
      readonly exists?: boolean
    }
  | { readonly all: readonly DagCondition[] }
  | { readonly any: readonly DagCondition[] }
  | { readonly not: DagCondition }

/**
 * Binds an upstream node result into this node's prompt. `node: "*"` expands to
 * every entry of `dependsOn`, which is the default fan-in shape: a downstream
 * Agent reads all parallel results with their provenance and synthesises them.
 */
export interface DagInputBinding {
  readonly node: string
  readonly field?: string
}

export interface DagResolvedInput {
  readonly node: string
  readonly field: string
  readonly value: JsonValue
  readonly provenance: {
    readonly agent: string
    readonly model: string
    readonly attempt: number
    readonly status: DagResultEnvelope["status"] | "skipped"
    readonly sessionID: string | null
    readonly inputRevision?: number
    /** Small, machine-recorded evidence for reviews, never command output or raw paths. */
    readonly receipt?: Pick<NodeReceiptSummary, "status" | "checksPassed" | "unverifiedClaims" | "unresolvedVerifyIssues"> & { readonly mutations: number }
  } | null
}

/**
 * `agent` is required for agent nodes; `model` is optional and, when omitted,
 * is filled at create/amend time from the Iolaus models config for that lane.
 * A `gate` node has no execution target: `prompt` is the message shown to the
 * human, and the node waits in `waiting_approval` until approved or rejected.
 */
export interface DagNodeDefinition {
  readonly id: string
  /** One-line summary of what the node does, shown next to its id in the TUI. Not part of the fingerprint. */
  readonly title?: string
  readonly kind?: DagNodeKind
  readonly agent?: string
  readonly model?: string
  readonly modelFromLane?: true
  readonly prompt: string
  readonly dependsOn: readonly string[]
  readonly inputs?: readonly DagInputBinding[]
  readonly when?: DagCondition
  readonly maxAttempts?: number
  /**
   * Models tried in order when a child fails on its model (provider error, failed
   * session, empty reply). Filled from the lane's iolaus.json chain when `model` is
   * omitted. Not part of the fingerprint: a fallback changes the model a node runs
   * on, not what the node is.
   */
  readonly fallbackModels?: readonly string[]
  /**
   * Run the child in its own git worktree on a fresh branch
   * (`iolaus/<run>-<node>`) cut from the pinned base or the effective directory's HEAD. Agent nodes only.
   */
  readonly worktree?: boolean
  readonly baseRef?: string
  readonly basePin?: DagBasePin
  readonly directory?: string
  readonly reference?: string
  /**
   * Marks an agent node as the flow's reviewer: its reply is read for a verdict the
   * way a judge's is. Templates set it when no downstream condition tests the review
   * (a gate that can be turned off), so the flow still shows the verdict it returned.
   * Agent reviewers also default to upstream session reuse unless sessionFrom is false.
   * Not part of the fingerprint.
   */
  readonly review?: true
  readonly sessionFrom?: string | false
  readonly sessionFromInferred?: true
}

/**
 * A review loop the scheduler grows on demand: when `review` settles with FAIL,
 * a new `fix<n>` (executor) and `review<n>` (reviewer) pair is appended via
 * amend, up to `maxRounds`. Nodes are never rewritten, so completed work is
 * reused and the graph stays a DAG.
 */
export interface DagLoop {
  readonly review: string
  readonly fix: string
  readonly executorPrompt: string
  readonly reviewerPrompt: string
  readonly failIncludes: string
  readonly passIncludes: string
  readonly maxRounds: number
  /** Nodes that wait on the latest review (e.g. the accept gate); their dependsOn/when are rewritten to the newest review. */
  readonly tail?: readonly string[]
  readonly reuseSession?: boolean
  readonly fixModel?: string
  readonly deltaReview?: boolean
  readonly stopOnRepeat?: boolean
}

export interface DagDefinition {
  readonly name: string
  /** Internal coordinator owns re-dispatch. Not accepted by public Flow authoring schemas. */
  readonly managed?: true
  /** Previous wave, fenced by the same project, owner and team at enrollment. */
  readonly managedPrevious?: string
  readonly baseRef?: string
  /**
   * An observed run records native subagent calls instead of scheduling them:
   * nodes are ordered by time and nested by parent, have no data-dependency
   * edges, and cannot be retried, resumed or amended.
   */
  readonly observed?: true
  readonly observedBatch?: { readonly kind: "request" | "flow" | "call"; readonly id: string }
  readonly loop?: DagLoop
  readonly nodes: readonly DagNodeDefinition[]
  readonly maxParallel?: number
  /**
   * Absolute directory the run's child sessions work in, e.g. the git worktree
   * /start-work --worktree created. Accepts this project's repository or a local
   * reference and their worktrees; omitted, children work in the project directory.
   */
  readonly directory?: string
  readonly reference?: string
}

/** A native subagent call as it starts: the child session and where it hangs in its owner's observed run. */
export interface DagObservedStart {
  readonly ownerSessionID: string
  readonly directory?: string
  readonly batch?: NonNullable<DagDefinition["observedBatch"]>
  readonly runID?: string
  /** Absent when the call failed before a child session existed. */
  readonly sessionID?: string
  readonly agent: string
  /** Known once the child session exists; set later through a running update. */
  readonly model?: string
  readonly title: string
  readonly prompt: string
  readonly parentNodeID?: string
}

export type DagObservedUpdate =
  /** A follow-up to the node, or the child session and model becoming known. */
  | { readonly status: "running"; readonly sessionID?: string; readonly model?: string; readonly directory?: string
      /** The child ran again by itself; only a completed node of a live run is reopened. */
      readonly woke?: boolean }
  | { readonly status: "completed"; readonly text: string; readonly model?: string }
  | { readonly status: "failed" | "interrupted"; readonly error: string }

export type SessionReuseFallback = "missing_source" | "context_budget_exceeded" | "host_unsupported" | "session_unavailable" | "different_directory"

export interface SessionReusedFrom {
  readonly nodeID: string
  readonly sessionID: string
  readonly switchedModel?: { readonly from: string; readonly to: string }
  readonly switchedAgent?: { readonly from: string; readonly to: string }
  readonly movedDirectory?: { readonly from: string; readonly to: string }
}

export type { WorktreeHydrationSummary } from "../homerepo/worktrunk"

export interface DagExecutionRef {
  readonly worktreeHydration?: import("../homerepo/worktrunk").WorktreeHydrationSummary
  readonly nodeID: string
  readonly createdFromRef?: string
  readonly createdFromOid?: string
  readonly attempt: number
  readonly sessionID: string
  readonly identity?: DagExecutionIdentity
  readonly directory?: string
  readonly turnMessageID?: string
  readonly questionID?: string
  readonly claimNudge?: true
  readonly reusedFrom?: SessionReusedFrom
  readonly reuseFallback?: SessionReuseFallback
}

export interface DagExecutionIdentity {
  readonly token: string
  readonly agent: string
  readonly model: string
  readonly laneOnly?: true
}

export interface DagTurnIdentity {
  readonly sessionID: string
  readonly token: string
  readonly messageID: string
}

export interface DagExecutionState {
  /** Internal shutdown must be confirmed before another managed wave may start. */
  readonly managedStop?: "pending" | "unconfirmed"
  readonly identity: DagExecutionIdentity
  readonly initial: "pending" | "admitted" | "unresolved"
  readonly inputRevision: number
  readonly turnMessageID?: string
  readonly receiptWatermark?: number
  readonly claimNudges?: number
  readonly verdictCorrectionReserved?: true
  readonly claimNudge?: { readonly messageID: string; readonly phase: "reserved" | "admitted" | "unresolved" }
  readonly handoff?: {
    readonly sourceNodeID: string
    readonly sourceSessionID: string
    readonly sourceToken?: string
    readonly sourceDirectory?: string
    readonly targetDirectory: string
    readonly phase: "reserved" | "mutated"
  }
}

export interface DagQuestion {
  readonly questionID: string
  readonly runID: string
  readonly nodeID: string
  readonly generation: number
  readonly fingerprint: string
  readonly attempt: number
  readonly token: string
  readonly sessionID: string
  readonly agent: string
  readonly model: string
  readonly askingMessageID: string
  readonly callID: string
  readonly question: string
  readonly createdAt: number
  readonly parkedAt?: number
  readonly answer?: string
  readonly answeredBy?: "owner" | "user"
  readonly answeredAt?: number
  readonly phase: "open" | "reserved" | "admitted" | "cancelled" | "unresolved"
  readonly continuationMessageID: string
  readonly error?: string
}

export interface DagChildIdentity {
  readonly runID: string
  readonly nodeID: string
  readonly sessionID: string
  readonly token: string
  readonly directory: string
}

export interface DagAsk extends DagChildIdentity {
  readonly messageID: string
  readonly callID: string
  readonly question: string
}

export interface DagReply {
  readonly question_id: string
  readonly status: "accepted" | "already_answered"
  readonly answered_by: "owner" | "user"
}

export interface DagSteerRequest {
  readonly runID: string
  readonly nodeID: string
  readonly requestID: string
  readonly text: string
  readonly execution: DagExecutionRef
  readonly generation: number
  readonly revision: number
  readonly messageID: string
  readonly receipt?: { readonly messageID: string }
  readonly state: "reserved" | "admitted" | "delivered" | "unresolved"
  readonly error?: string
  readonly createdAt: number
}

export interface DagResultEnvelope {
  readonly runID: string
  readonly nodeID: string
  readonly generation: number
  readonly attempt: number
  readonly inputRevision?: number
  readonly status: "completed" | "failed" | "cancelled"
  readonly payload: JsonValue
  readonly provenance: {
    readonly parentNodeIDs: readonly string[]
    readonly execution?: DagExecutionRef
    readonly agent: string
    readonly model: string
    /** Set when the owner-model rescue produced this result: `from` is the model it took over from. */
    readonly rescue?: { readonly decisionID: string; readonly model: string; readonly from: string }
    readonly sessionReusedFrom?: SessionReusedFrom
    readonly sessionReuseFallback?: SessionReuseFallback
    readonly git?: { readonly head?: string; readonly dirtyHash?: string }
    readonly reviewSnapshot?: ReturnType<typeof compareSnapshots> & { lostCoverage?: boolean }
    readonly receipt?: NodeReceiptSummary
  }
  readonly createdAt: number
}

export interface DagNodeRecord {
  readonly definition: DagNodeDefinition
  readonly fingerprint: string
  readonly status: DagNodeStatus
  readonly attempt: number
  readonly result?: DagResultEnvelope
  readonly error?: string
  readonly execution?: DagExecutionRef
  readonly runtime?: DagExecutionState
  readonly recovery?: NodeRecovery & {
    /** The original review inputs survive reattachment and same-session continuation, not a fresh attempt. */
    readonly reviewBaseline?: {
      readonly targets: readonly { readonly directory: string; readonly paths: readonly string[]; readonly snapshot: ReviewSnapshot }[]
      readonly gap?: string
    }
  }
  readonly question?: DagQuestion
  readonly createdAt?: number
  readonly updatedAt?: number
}

export interface DagRunRecord {
  readonly runID: string
  readonly ownerSessionID: string
  readonly authorizedPlan?: string
  readonly authorizedAtlasNodes?: Readonly<Record<string, string>>
  readonly name: string
  readonly definition: DagDefinition
  readonly fingerprint: string
  readonly generation: number
  readonly status: DagRunStatus
  readonly nodes: readonly DagNodeRecord[]
  readonly createdAt: number
  readonly updatedAt: number
}

export interface DagEvent {
  readonly eventID: string
  readonly sequence: number
  readonly runID: string
  readonly nodeID?: string
  readonly generation: number
  readonly type:
    | "run.started"
    | "run.completed"
    | "run.failed"
    | "run.cancelled"
    | "node.ready"
    | "node.started"
    | "node.completed"
    | "node.failed"
    | "node.blocked"
    | "node.retrying"
    | "node.reused"
    | "node.skipped"
    | "node.waiting"
    | "node.waiting_input"
    | "node.input_parked"
    | "node.input_replied"
    | "node.input_resumed"
    | "node.approved"
    | "node.rejected"
    | "loop.grown"
    | "loop.exhausted"
    | "node.fallback"
    | "node.escalated"
    | "run.paused"
    | "node.steering"
    | "node.rescued"
    | "node.rescue-skipped"
    | "node.session_reused"
    | "node.session_reuse_fallback"
    | "node.claim_nudged"
    | "node.claim_unverified"
  readonly payload?: JsonValue
  readonly createdAt: number
}

export interface DagAction {
  readonly actionID: string
  readonly runID: string
  readonly nodeID?: string
  readonly kind: string
  readonly idempotencyKey: string
  readonly payload?: JsonValue
  readonly createdAt: number
}

export interface DagSnapshot {
  readonly run: DagRunRecord
  readonly events: readonly DagEvent[]
  readonly steering?: readonly DagSteerRequest[]
  readonly notices?: readonly DagNotice[]
  readonly questions?: readonly DagQuestion[]
}

export interface DagNotice {
  readonly eventID: string
  readonly runID: string
  /** Only completion notices can carry a delivery-time hint. Older notices have no generation fence. */
  readonly completionGeneration?: number
  readonly ownerSessionID: string
  readonly messageID: string
  readonly text: string
  readonly resume: boolean
  readonly state: "pending" | "reserved" | "admitted" | "unresolved"
  readonly receipt?: { readonly messageID: string }
  readonly error?: string
}
