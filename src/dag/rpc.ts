import { Rpc } from "@opencode/plugin"
import { z } from "zod"

const id = z.string().min(1).max(256)
const session = z.object({ sessionID: id }).strict()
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
  sessionID: z.string().optional(), result: z.string().optional(), resultAttempt: z.number().optional(),
  question: DagQuestionSummarySchema.optional(), hostPrompts: z.array(HostPromptSchema).optional(),
  promptSessions: z.array(z.object({ sessionID: id, directory: z.string() })).optional(),
})
export const DagViewSchema = z.object({
  runs: z.array(z.object({
    runID: id, name: z.string(), generation: z.number(), status: z.string(),
    // An observed run records native subagent calls; it cannot be retried, resumed or amended.
    observed: z.boolean().optional(),
    observedBatch: z.object({ kind: z.enum(["request", "flow", "call"]), id: z.string() }).optional(),
    createdAt: z.number(), updatedAt: z.number(), nodes: z.array(node),
  })),
})
export type DagView = z.infer<typeof DagViewSchema>
const target = session.extend({ runID: id, generation: z.number().int().positive() })

export const IOLAUS_DAG_RPC = Rpc.define({
  id: "iolaus-dag",
  methods: {
    snapshot: { input: session, output: DagViewSchema },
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
