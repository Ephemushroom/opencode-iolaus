import { ProjectRequestSchema, type ProjectRequest } from "./schema"

export const reads = new Set<ProjectRequest["action"]>(["list", "status", "delivery", "integrate", "review"])
export const usage = "/project [list | status [id] | new <id> [title] | join <id> | leave | focus <id> | unfocus | close <id> | reopen <id> | adopt <id> <repo> [branch] | adopt <id> --session <sessionID> | claim <id> <repo> | release <id> [repo] | delivery|review|integrate [id] | verify <id> <revision> <evidence> | exclude <id> <runID> <reason> | include <id> <runID>]"

export function command(sessionID: string, text: string): ProjectRequest {
  if (!/^\/project(?:[ \t]|$)/.test(text) || /[\r\n]/.test(text)) throw new Error(usage)
  const [action = "status", id, ...args] = text.trim().split(/\s+/).slice(1)
  const input = { sessionID, action, ...(id ? { id } : {}) }
  const fields = action === "new" ? { title: args.join(" ") || id }
    : action === "exclude" ? { runID: args[0], evidence: args.slice(1).join(" ") }
    : action === "include" && args.length === 1 ? { runID: args[0] }
    : action === "verify" ? { revision: args[0], evidence: args.slice(1).join(" ") }
    : action === "adopt" && args[0] === "--session" && args.length === 2 ? { sourceSession: args[1] }
    : action === "adopt" && args.length <= 2 ? { reference: args[0], branch: args[1] }
    : (action === "claim" || action === "release") && args.length <= 1 ? { reference: args[0] }
    : args.length ? { invalid: true } : {}
  const parsed = ProjectRequestSchema.safeParse({ ...input, ...fields })
  if (!parsed.success) throw new Error(usage)
  validateProjectAction(parsed.data)
  return parsed.data
}

export function validateProjectAction(input: ProjectRequest) {
  const { action, id, reference, sourceSession, evidence, revision } = input
  if (["list", "leave", "unfocus"].includes(action) ? !!id : !reads.has(action) && !id) throw new Error(usage)
  if (action === "adopt" && (!!reference === !!sourceSession || (sourceSession && input.branch))) throw new Error(usage)
  if (action === "claim" && !reference || action === "verify" && (!evidence || !revision)) throw new Error(usage)
  if ((action === "exclude" || action === "include") !== !!input.runID || action === "exclude" && !evidence) throw new Error(usage)
  if (input.title && (action !== "new" || /[\x00-\x1f\x7f]/.test(input.title)) ||
      (input.branch || sourceSession) && action !== "adopt" || reference && !["adopt", "claim", "release"].includes(action) ||
      evidence && action !== "verify" && action !== "exclude") throw new Error(usage)
}
