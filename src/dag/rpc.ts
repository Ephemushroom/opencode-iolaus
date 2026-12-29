import { Rpc } from "@opencode/plugin/rpc"
import { z } from "zod"
import { ProjectRequestSchema, ProjectViewSchema } from "../projects/schema"

const id = z.string().min(1).max(256)
const session = z.object({ sessionID: id }).strict()
export const WorktreeHydrationSummarySchema = z.object({
  provider: z.literal("worktrunk"), status: z.enum(["ok", "partial", "failed"]),
  files: z.number().int().nonnegative().optional(), reflinked: z.number().int().nonnegative().optional(),
  hooks: z.enum(["ok", "partial", "failed"]).optional(), error: z.string().optional(),
}).strict()
export const HostPromptSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("permission"), id, sessionID: id, directory: z.string(), action: z.string(), resources: z.array(z.string()), message: z.string().optional() }),
  z.object({ kind: z.literal("form"), id, sessionID: id, directory: z.string(), title: z.string() }),
])
export type HostPrompt = z.infer<typeof HostPromptSchema>
export const HostPromptChangedSchema = z.object({ sessionID: id, runID: id, nodeID: id, promptSessionID: id,
  kind: z.enum(["permission", "form"]), id, change: z.enum(["added", "removed"]) })
export type HostPromptChanged = z.infer<typeof HostPromptChangedSchema>
export const DagQuestionSummarySchema = z.object({ id, text: z.string(), phase: z.enum(["awaiting_answer", "answer_received", "resuming", "unresolved"]),
  createdAt: z.number(), answeredBy: z.enum(["owner", "user"]).optional() })
const node = z.object({
  id, title: z.string().optional(), status: z.string(), kind: z.string(), agent: z.string(), model: z.string(), attempt: z.number(),
  dependsOn: z.array(z.string()), error: z.string().optional(), prompt: z.string().optional(),
  task: z.string().max(32000).optional(), fallbackModels: z.array(z.string()).optional(), failedModels: z.array(z.string()).optional(),
  truncatedTask: z.boolean().optional(), truncatedResult: z.boolean().optional(),
  timeline: z.array(z.object({ type: z.string(), createdAt: z.number() }).strict()).max(200).optional(),
  nativeGatePending: z.boolean().optional(),
  settling: z.array(z.string().max(32)).max(8).optional(),
  rescued: z.boolean().optional(),
  sessionReuseFallback: z.enum(["missing_source", "context_budget_exceeded", "host_unsupported", "session_unavailable", "different_directory"]).optional(),
  review: z.object({ verdict: z.enum(["pass", "fail"]).optional(), round: z.number().optional() }).optional(),
  sessionID: z.string().optional(), result: z.string().optional(), resultAttempt: z.number().optional(),
  reference: z.string().optional(), directory: z.string().optional(),
  worktree: z.boolean().optional(), branch: z.string().optional(), worktreeSet: z.string().optional(),
  worktreeState: z.enum(["removed", "jj-colocated"]).optional(),
  createdFromRef: z.string().optional(), createdFromOid: z.string().optional(),
  planTarget: z.object({ ownership: z.enum(["created", "borrowed", "current"]), cleanupEligible: z.boolean(),
    baseRef: z.string().optional(), reviewBaseOid: z.string().optional(), prBaseBranch: z.string().optional() }).optional(),
  worktreeHydration: WorktreeHydrationSummarySchema.optional(),
  question: DagQuestionSummarySchema.optional(), hostPrompts: z.array(HostPromptSchema).optional(),
  promptSessions: z.array(z.object({ sessionID: id, directory: z.string() })).optional(),
  sessionReusedFrom: z.object({
    nodeID: id,
    switchedModel: z.object({ from: z.string(), to: z.string() }).optional(),
    switchedAgent: z.object({ from: z.string(), to: z.string() }).optional(),
    movedDirectory: z.object({ from: z.string(), to: z.string() }).optional(),
  }).optional(),
  receipt: z.object({
    status: z.enum(["clean", "verified", "unverified"]),
    checksPassed: z.array(z.string()),
    unverifiedClaims: z.array(z.string()).optional(),
    unresolvedVerifyIssues: z.number().int().nonnegative().optional(),
    unresolvedVerifyDetails: z.array(z.object({
      checker: z.string(),
      kind: z.enum(["failed", "issues"]),
      count: z.number().int().positive(),
    })).optional(),
    nudges: z.number().int().nonnegative().optional(),
  }).optional(),
})
export const DagViewSchema = z.object({
  total: z.number().int().nonnegative(),
  homeRepo: z.object({ references: z.number().int().nonnegative(), bindings: z.number().int().nonnegative() }).optional(),
  runs: z.array(z.object({
    runID: id, name: z.string(), generation: z.number(), status: z.string(),
    // An observed run records native subagent calls; it cannot be retried, resumed or amended.
    observed: z.boolean().optional(),
    observedBatch: z.object({ kind: z.enum(["request", "flow", "call"]), id: z.string() }).optional(),
    // A team-managed wave cannot be manually retried or amended; dispatch a new wave from the team board.
    managed: z.literal(true).optional(),
    reviewRounds: z.number().optional(), directory: z.string().optional(), reference: z.string().optional(),
    createdAt: z.number(), updatedAt: z.number(), nodes: z.array(node),
  })),
})
export type DagView = z.infer<typeof DagViewSchema>
const cursor = z.object({ updatedAt: z.number().int(), runID: id }).strict()
export type DagListCursor = z.infer<typeof cursor>
export const DagListViewSchema = DagViewSchema.extend({ nextCursor: cursor.optional(), more: z.literal(true).optional() })
export type DagListView = z.infer<typeof DagListViewSchema>
const target = session.extend({ runID: id, generation: z.number().int().positive() })

export const HomeRepoBindingViewSchema = z.object({
  scopeKind: z.enum(["task", "session", "plan"]), scopeKey: z.string(), boundPath: z.string(), branch: z.string(),
  worktreeGitDir: z.string(), stale: z.boolean(),
}).strict()
export const HomeRepoClaimViewSchema = z.object({
  plan: z.string(), status: z.enum(["preparing", "active"]), homeRoot: z.string(),
}).strict()
export const HomeRepoWorktreeViewSchema = z.object({
  createdFrom: z.object({ ref: z.string(), oid: z.string() }).strict().optional(),
  path: z.string(), role: z.enum(["main", "linked"]), branch: z.string().optional(), headOid: z.string().optional(),
  detached: z.boolean().optional(), locked: z.union([z.string(), z.literal(true)]).optional(),
  prunable: z.union([z.string(), z.literal(true)]).optional(), missing: z.boolean().optional(),
  outsideContainer: z.boolean().optional(), dirtyCount: z.number().int().nonnegative().optional(), mergedInProd: z.boolean().optional(),
  changes: z.array(z.object({ path: z.string(), status: z.string(), from: z.string().optional() }).strict()).max(30).optional(),
  commitSubject: z.string().optional(), commitTime: z.number().int().optional(),
  worktreeSet: z.string().optional(), ahead: z.number().int().positive().optional(), behind: z.number().int().positive().optional(),
  bindings: z.array(HomeRepoBindingViewSchema), claims: z.array(HomeRepoClaimViewSchema),
}).strict()
export const HomeRepoRepoViewSchema = z.object({
  baseline: z.object({ freshness: z.enum(["fresh", "stale", "unknown"]), verifiedAt: z.number().optional(), remoteOid: z.string().optional(),
    error: z.string().optional(), localSync: z.string().optional(), rewritten: z.boolean().optional(), integrationSync: z.string().optional() }).strict().optional(),
  alias: z.string().optional(), commonDir: z.string(), mainRoot: z.string(), containerDir: z.string(),
  prodBranch: z.string().optional(), integrationBranch: z.string().optional(), mainBranch: z.string().optional(),
  mainOffProd: z.boolean().optional(), mainDirtyCount: z.number().int().nonnegative().optional(), error: z.string().optional(),
  tags: z.array(z.string()).optional(), colocatedJj: z.literal(true).optional(), worktrunkReady: z.literal(true).optional(),
  worktrees: z.array(HomeRepoWorktreeViewSchema), staleBindings: z.array(HomeRepoBindingViewSchema),
}).strict()
export const HomeRepoViewSchema = z.object({
  homeRoot: z.string(), isHomeRepo: z.boolean(), syncStatus: z.enum(["ok", "unavailable", "disabled"]), observedAt: z.number(),
  repositories: z.array(HomeRepoRepoViewSchema),
}).strict()
export type HomeRepoView = z.infer<typeof HomeRepoViewSchema>
export type HomeRepoRepoView = z.infer<typeof HomeRepoRepoViewSchema>
export type HomeRepoWorktreeView = z.infer<typeof HomeRepoWorktreeViewSchema>
export type HomeRepoBindingView = z.infer<typeof HomeRepoBindingViewSchema>

export const TeamMemberSchema = z.object({
  id,
  agent: z.string(),
}).strict()
export const TeamTaskSchema = z.object({
  id,
  title: z.string(),
  assignee: z.string().optional(),
  dependsOn: z.array(z.string()).optional(),
  status: z.enum(["ready", "blocked", "working", "done"]),
  owner: z.string().optional(),
  report: z.string().optional(),
  interrupted: z.literal(true).optional(),
  runID: z.string().optional(),
  attempt: z.number().int().positive().optional(),
}).strict()
export const TeamMessageSchema = z.object({
  from: z.string(),
  to: z.string(),
  text: z.string(),
  at: z.number(),
}).strict()
export const TeamRunSchema = z.object({
  runID: id,
  status: z.string(),
  members: z.array(z.object({ id, status: z.string() }).strict()),
}).strict()
export const TeamViewSchema = z.object({
  id,
  goal: z.string(),
  status: z.enum(["active", "completed", "cancelled"]),
  members: z.array(TeamMemberSchema),
  tasks: z.array(TeamTaskSchema),
  messages: z.array(TeamMessageSchema),
  runs: z.array(TeamRunSchema),
}).strict()
export const TeamResponseSchema = z.object({
  team: TeamViewSchema.optional(),
  summary: z.object({ done: z.number().int().nonnegative(), total: z.number().int().nonnegative() }).strict().optional(),
}).strict()
export type TeamResponse = z.infer<typeof TeamResponseSchema>

export const IOLAUS_DAG_RPC = Rpc.define({
  id: "iolaus-dag",
  methods: {
    projects: { input: ProjectRequestSchema, output: ProjectViewSchema },
    snapshot: { input: session.extend({ runID: id.optional() }), output: DagViewSchema },
    detail: { input: session.extend({ runID: id }).strict(), output: DagViewSchema },
    list: { input: session.extend({ cursor: cursor.optional() }), output: DagListViewSchema },
    team: { input: session.extend({ runID: id.optional(), summaryOnly: z.boolean().optional() }).strict(), output: TeamResponseSchema },
    homeRepo: { input: session.extend({ includeDirty: z.boolean().optional(), preview: z.boolean().optional(), cachedRegistry: z.boolean().optional() }).strict(), output: HomeRepoViewSchema },
    homeRepoUnbind: {
      input: session.extend({ commonDir: id, scopeKind: z.enum(["task", "session", "plan"]), scopeKey: id, expectedPath: id, expectedBranch: id }).strict(),
      output: HomeRepoViewSchema,
      errors: { rejected: z.object({ reason: z.string(), code: z.string().optional() }) },
    },
    action: {
      input: z.discriminatedUnion("action", [
        target.extend({ action: z.enum(["cancel", "retry"]), nodeID: id.optional(), note: z.string().max(4000).optional() }).strict(),
        target.extend({ action: z.enum(["approve", "reject"]), nodeID: id.optional(), attempt: z.number().int().positive().optional(), note: z.string().max(4000).optional() }).strict(),
        target.extend({ action: z.literal("reply"), nodeID: id, questionID: id, answer: z.string().trim().min(1).max(4000) }).strict(),
        target.extend({ action: z.literal("permissionReply"), nodeID: id, promptSessionID: id, requestID: id, decision: z.enum(["once", "reject"]) }).strict(),
      ]),
      output: DagViewSchema,
      errors: { rejected: z.object({ reason: z.string(), code: z.string().optional() }) },
    },
  },
  events: {
    projectsChanged: { schema: z.object({ homeRoot: z.string() }) },
    updated: { schema: z.object({ sessionID: id, runID: id, sequence: z.number().int(), type: z.string() }) },
    hostPromptChanged: { schema: HostPromptChangedSchema },
    homeRepoChanged: { schema: z.object({ homeRoot: z.string() }) },
    teamChanged: { schema: z.object({ sessionID: id }) },
  },
})
