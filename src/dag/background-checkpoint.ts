import { asRecord } from "../shared/record"

// 2.7 job events are ephemeral. A restored runner can miss the start, or a
// compaction may have removed the tool call. Only structured host records are
// evidence; never infer pending work from a model's prose or shell command.
export function outstandingReports(sessionID: string, messages: readonly unknown[]) {
  const keys = new Set<string>()
  const key = (kind: string, id: unknown) => typeof id === "string" && id ? `${kind}:${id}` : ""
  const add = (kind: string, id: unknown) => {
    const value = key(kind, id)
    if (value) keys.add(value)
  }
  for (const raw of messages) {
    const message = asRecord(raw)
    if (!message) continue
    const metadata = asRecord(message.metadata)
    if (message.type === "compaction" && message.status === "completed") {
      keys.clear()
      if (Array.isArray(metadata?.background)) for (const entry of metadata.background) {
        const job = asRecord(entry)
        if (job?.sessionID !== sessionID) continue
        if (job.kind === "shell" && job.persistent !== true) add("shell", job.shellID)
        if (job.kind === "codemode") add("codemode", job.jobID)
        if (job.kind === "image" || job.kind === "video") add(job.kind, job.path)
      }
      // The broader subagents snapshot also includes active, non-reporting
      // sessions. Let the live tree walk check those rather than inventing jobs.
    } else if (message.type === "assistant" && Array.isArray(message.content)) {
      for (const rawPart of message.content) {
        const part = asRecord(rawPart), state = asRecord(part?.state)
        if (part?.type !== "tool" || state?.status !== "completed") continue
        const result = asRecord(state.output), meta = asRecord(state.metadata)
        if (part.name === "shell" && asRecord(state.input)?.persistent !== true)
          add("shell", result?.shellID ?? meta?.shellID)
        if (part.name === "execute") add("codemode", meta?.jobID)
        if (part.name === "subagent" && result?.status === "running") add("subagent", result.sessionID)
      }
    } else if (message.type === "synthetic" && metadata) {
      if (metadata.source === "shell") keys.delete(key("shell", metadata.shellID))
      if (metadata.source === "codemode") keys.delete(key("codemode", metadata.jobID))
      if (metadata.source === "subagent") keys.delete(key("subagent", metadata.childID))
      if (metadata.source === "generate_image") keys.delete(key("image", metadata.path))
      if (metadata.source === "generate_video") keys.delete(key("video", metadata.path))
    }
  }
  return keys.size
}
