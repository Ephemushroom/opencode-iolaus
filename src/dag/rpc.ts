import { Rpc } from "@opencode/plugin/rpc"
import { z } from "zod"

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
  task: z.string().max(4000).optional(), fallbackModels: z.array(z.string()).optional(), failedModels: z.array(z.string()).optional(),
  rescued: z.boolean().optional(),
  sessionReuseFallback: z.enum(["missing_source", "context_budget_exceeded", "host_unsupported", "session_unavailable", "different_directory"]).optional(),
  review: z.object({ verdict: z.enum(["pass", "fail"]).optional(), round: z.number().optional() }).optional(),
  sessionID: z.string().optional(), result: z.string().optional(), resultAttempt: z.number().optional(),
  reference: z.string().optional(), directory: z.string().optional(),
  worktree: z.boolean().optional(), branch: z.string().optional(), worktreeSet: z.string().optional(),
  worktreeState: z.enum(["removed", "jj-colocated"]).optional(),
  createdFromRef: z.string().optional(), createdFromOid: z.string().optional(),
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
    nudges: z.number().int().nonnegative().optional(),
  }).optional(),
})
export const DagViewSchema = z.object({
  total: z.number().int().nonnegative(),
  runs: z.array(z.object({
    runID: id, name: z.string(), generation: z.number(), status: z.string(),
    // An observed run records native subagent calls; it cannot be retried, resumed or amended.
    observed: z.boolean().optional(),
    observedBatch: z.object({ kind: z.enum(["request", "flow", "call"]), id: z.string() }).optional(),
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

export const IOLAUS_DAG_RPC = Rpc.define({
  id: "iolaus-dag",
  methods: {
    snapshot: { input: session.extend({ runID: id.optional() }), output: DagViewSchema },
    list: { input: session.extend({ cursor: cursor.optional() }), output: DagListViewSchema },
    action: {
      input: z.discriminatedUnion("action", [
        target.extend({ action: z.enum(["cancel", "retry", "approve", "reject"]), nodeID: id.optional(), note: z.string().max(4000).optional() }).strict(),
        target.extend({ action: z.literal("reply"), nodeID: id, questionID: id, answer: z.string().trim().min(1).max(4000) }).strict(),
        target.extend({ action: z.literal("permissionReply"), nodeID: id, promptSessionID: id, requestID: id, decision: z.enum(["once", "reject"]) }).strict(),
      ]),
      output: DagViewSchema,
      errors: { rejected: z.object({ reason: z.string(), code: z.string().optional() }) },
    },
  },
  events: {
    updated: { schema: z.object({ sessionID: id, runID: id, sequence: z.number().int(), type: z.string() }) },
    hostPromptChanged: { schema: HostPromptChangedSchema },
  },
})
