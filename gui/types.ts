// Pure TypeScript types for the Iolaus Desktop GUI plugin (contract 1.22).

export interface WorktreeHydrationSummary {
  readonly provider: "worktrunk"
  readonly status: "ok" | "partial" | "failed"
  readonly files?: number
  readonly reflinked?: number
  readonly hooks?: "ok" | "partial" | "failed"
  readonly error?: string
}

export interface HostPermissionPrompt {
  readonly kind: "permission"
  readonly id: string
  readonly sessionID: string
  readonly directory: string
  readonly action: string
  readonly resources: readonly string[]
  readonly message?: string
}

export interface HostFormPrompt {
  readonly kind: "form"
  readonly id: string
  readonly sessionID: string
  readonly directory: string
  readonly title: string
}

export type HostPrompt = HostPermissionPrompt | HostFormPrompt

export interface DagQuestionSummary {
  readonly id: string
  readonly text: string
  readonly phase: "awaiting_answer" | "answer_received" | "resuming" | "unresolved"
  readonly createdAt: number
  readonly answeredBy?: "owner" | "user"
}

export interface DagTimelineEvent {
  readonly type: string
  readonly createdAt: number
}

export interface DagReceiptVerifyDetail {
  readonly checker: string
  readonly kind: "failed" | "issues"
  readonly count: number
}

export interface DagNodeReceipt {
  readonly status: "clean" | "verified" | "unverified"
  readonly checksPassed: readonly string[]
  readonly unverifiedClaims?: readonly string[]
  readonly unresolvedVerifyIssues?: number
  readonly unresolvedVerifyDetails?: readonly DagReceiptVerifyDetail[]
  readonly nudges?: number
}

export interface DagSessionReuseInfo {
  readonly nodeID: string
  readonly switchedModel?: { readonly from: string; readonly to: string }
  readonly switchedAgent?: { readonly from: string; readonly to: string }
  readonly movedDirectory?: { readonly from: string; readonly to: string }
}

export interface DagPlanTargetInfo {
  readonly ownership: "created" | "borrowed" | "current"
  readonly cleanupEligible: boolean
  readonly baseRef?: string
  readonly reviewBaseOid?: string
  readonly prBaseBranch?: string
}

export interface DagViewNode {
  readonly id: string
  readonly title?: string
  readonly status: string
  readonly kind: string
  readonly agent: string
  readonly model: string
  readonly attempt: number
  readonly dependsOn: readonly string[]
  readonly error?: string
  readonly prompt?: string
  readonly task?: string
  readonly truncatedTask?: boolean
  readonly truncatedResult?: boolean
  readonly fallbackModels?: readonly string[]
  readonly failedModels?: readonly string[]
  readonly rescued?: boolean
  readonly sessionReuseFallback?:
    | "missing_source"
    | "context_budget_exceeded"
    | "host_unsupported"
    | "session_unavailable"
    | "different_directory"
  readonly review?: {
    readonly verdict?: "pass" | "fail"
    readonly round?: number
  }
  readonly sessionID?: string
  readonly result?: string
  readonly resultAttempt?: number
  readonly reference?: string
  readonly directory?: string
  readonly worktree?: boolean
  readonly branch?: string
  readonly worktreeSet?: string
  readonly worktreeState?: "removed" | "jj-colocated"
  readonly createdFromRef?: string
  readonly createdFromOid?: string
  readonly planTarget?: DagPlanTargetInfo
  readonly worktreeHydration?: WorktreeHydrationSummary
  readonly question?: DagQuestionSummary
  readonly hostPrompts?: readonly HostPrompt[]
  readonly nativeGatePending?: boolean
  readonly promptSessions?: readonly { readonly sessionID: string; readonly directory: string }[]
  readonly sessionReusedFrom?: DagSessionReuseInfo
  readonly receipt?: DagNodeReceipt
  readonly timeline?: readonly DagTimelineEvent[]
}

export interface DagViewRun {
  readonly runID: string
  readonly name: string
  readonly generation: number
  readonly status: string
  readonly observed?: boolean
  readonly observedBatch?: {
    readonly kind: "request" | "flow" | "call"
    readonly id: string
  }
  readonly reviewRounds?: number
  readonly directory?: string
  readonly reference?: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly nodes: readonly DagViewNode[]
}

export interface DagHomeRepoSummary {
  readonly references: number
  readonly bindings: number
}

export interface DagView {
  readonly total: number
  readonly homeRepo?: DagHomeRepoSummary
  readonly runs: readonly DagViewRun[]
}

export interface DagListCursor {
  readonly updatedAt: number
  readonly runID: string
}

export interface DagListView extends DagView {
  readonly nextCursor?: DagListCursor
  readonly more?: true
}

export interface HomeRepoBindingView {
  readonly scopeKind: "task" | "session" | "plan"
  readonly scopeKey: string
  readonly boundPath: string
  readonly branch: string
  readonly worktreeGitDir: string
  readonly stale: boolean
}

export interface HomeRepoClaimView {
  readonly plan: string
  readonly status: "preparing" | "active"
  readonly homeRoot: string
}

export interface HomeRepoWorktreeChange {
  readonly path: string
  readonly status: string
  readonly from?: string
}

export interface HomeRepoWorktreeView {
  readonly createdFrom?: { readonly ref: string; readonly oid: string }
  readonly path: string
  readonly role: "main" | "linked"
  readonly branch?: string
  readonly headOid?: string
  readonly detached?: boolean
  readonly locked?: string | true
  readonly prunable?: string | true
  readonly missing?: boolean
  readonly outsideContainer?: boolean
  readonly dirtyCount?: number
  readonly mergedInProd?: boolean
  readonly changes?: readonly HomeRepoWorktreeChange[]
  readonly commitSubject?: string
  readonly commitTime?: number
  readonly worktreeSet?: string
  readonly ahead?: number
  readonly behind?: number
  readonly bindings: readonly HomeRepoBindingView[]
  readonly claims: readonly HomeRepoClaimView[]
}

export interface HomeRepoBaselineHealth {
  readonly freshness: "fresh" | "stale" | "unknown"
  readonly verifiedAt?: number
  readonly remoteOid?: string
  readonly error?: string
  readonly localSync?: string
  readonly rewritten?: boolean
  readonly integrationSync?: string
}

export interface HomeRepoRepoView {
  readonly baseline?: HomeRepoBaselineHealth
  readonly alias?: string
  readonly commonDir: string
  readonly mainRoot: string
  readonly containerDir: string
  readonly prodBranch?: string
  readonly integrationBranch?: string
  readonly mainBranch?: string
  readonly mainOffProd?: boolean
  readonly mainDirtyCount?: number
  readonly error?: string
  readonly tags?: readonly string[]
  readonly colocatedJj?: true
  readonly worktrunkReady?: true
  readonly worktrees: readonly HomeRepoWorktreeView[]
  readonly staleBindings: readonly HomeRepoBindingView[]
}

export interface HomeRepoView {
  readonly homeRoot: string
  readonly isHomeRepo: boolean
  readonly syncStatus: "ok" | "unavailable" | "disabled"
  readonly observedAt: number
  readonly repositories: readonly HomeRepoRepoView[]
}

export type PanelTab = "flows" | "calls" | "worktrees"
export type FlowDisplayMode = "graph" | "list"
export type InspectorTab = "result" | "task" | "verification" | "execution"
export type WorktreeFilter = "all" | "warnings" | "bound"

export interface ScopeTarget {
  readonly server: string
  readonly directory: string
  readonly sessionId: string
}

export interface GateDecisionTarget {
  readonly scope: ScopeTarget
  readonly runID: string
  readonly runName: string
  readonly generation: number
  readonly nodeID: string
  readonly nodeTitle: string
  readonly attempt: number
  readonly decision: "approve" | "reject"
}

export interface HotPluginState {
  readonly tab?: PanelTab
  readonly flowMode?: FlowDisplayMode
  readonly worktreeFilter?: WorktreeFilter
  readonly selectedRunByScope?: Record<string, string>
  readonly selectedNodeByRun?: Record<string, string>
}
