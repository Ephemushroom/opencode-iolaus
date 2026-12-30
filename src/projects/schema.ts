import { z } from "zod"

export const projectID = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(56)
const sessionID = z.string().min(1).max(256)
const alias = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/)
const target = z.object({ reference: alias, branch: z.string(), directory: z.string(), stale: z.boolean(),
  head: z.string().optional(), dirty: z.number().optional(), busy: z.boolean().optional() })
export type ProjectTarget = z.infer<typeof target>
const item = z.object({ id: projectID, title: z.string(), branch: z.string(), closed: z.boolean(),
  sessions: z.number(), flows: z.number(), targets: z.array(target), revision: z.string(),
  context: z.string().optional(), plans: z.array(z.string()), tasks: z.array(z.string()),
  blockers: z.array(z.string()), verification: z.enum(["unknown", "recorded", "outdated"]),
  identityWarnings: z.array(z.string()).optional(),
  evidence: z.string().optional(), history: z.array(z.string()).optional() })
export type ProjectItem = z.infer<typeof item>
export const ProjectViewSchema = z.object({ items: z.array(item), joined: projectID.optional(), focus: projectID.optional(),
  code: z.literal("DIRECT_USER_TURN_REQUIRED").optional(), retryable: z.literal(false).optional(), writeBlock: z.string().optional(),
  remoteHome: z.string().optional(), scopeUnavailable: z.boolean().optional(),
  inferred: projectID.optional(), linked: projectID.optional(), error: z.string().optional(), writable: z.boolean() })
export type ProjectView = z.infer<typeof ProjectViewSchema>
export const ProjectRequestSchema = z.object({ sessionID,
  expectedHome: z.string().min(1).optional(),
  action: z.enum(["list", "status", "new", "join", "leave", "focus", "unfocus", "close", "reopen", "adopt", "claim", "release", "verify", "delivery", "review", "integrate", "exclude", "include"]),
  runID: z.string().min(1).max(256).optional(),
  sourceSession: sessionID.optional(),
  id: projectID.optional(), title: z.string().trim().min(1).max(160).optional(), reference: alias.optional(),
  branch: z.string().min(1).max(255).optional(), evidence: z.string().trim().min(1).max(500).optional(),
  revision: z.string().max(128).optional() }).strict()
export type ProjectRequest = z.infer<typeof ProjectRequestSchema>
