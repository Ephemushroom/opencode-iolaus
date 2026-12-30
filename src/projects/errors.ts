import type { ProjectView } from "./schema"

const recovery = {
  ACCESS_DENIED: "Check workspace permissions before proceeding.",
  INVALID_CALLER: "Use a permitted top-level session.",
  INVALID_REQUEST: "Check the action and its required arguments.",
  HOME_REQUIRED: "Open the owning Home and check its Home Repo configuration.",
  PROJECT_NOT_FOUND: "List available projects and check the project ID and note access.",
  PROJECT_EXISTS: "Use the existing project or choose a different ID.",
  PROJECT_CLOSED: "Choose an open project or request reopening.",
  NOT_JOINED: "Join the intended project before claiming a target.",
  TARGET_BUSY: "Coordinate with the claim owner before proceeding.",
  TARGET_STALE: "Inspect Worktrees in the owning Home and revalidate the delivery target.",
  BINDING_CONFLICT: "Inspect existing bindings and resolve the conflict before adoption.",
  ACTIVE_EXECUTION: "Settle active project runs before proceeding.",
  DELIVERY_BLOCKED: "Inspect delivery and resolve all blockers before verifying.",
  STALE_REVISION: "Refresh the project and revalidate the operation against the new revision before retrying.",
  TEMPORARILY_UNAVAILABLE: "Wait for availability, then check the current state before retrying.",
  OPERATION_FAILED: "Inspect the project state and reported error before proceeding.",
}

export type ProjectErrorCode = keyof typeof recovery

export class ProjectError extends Error {
  constructor(readonly code: ProjectErrorCode, message: string) {
    super(message)
    this.name = "ProjectError"
  }
}

export function projectFailure(code: ProjectErrorCode, message: string): ProjectView {
  return { items: [], writable: false, error: message, code, nextAction: recovery[code],
    retryable: code === "STALE_REVISION" || code === "TEMPORARILY_UNAVAILABLE" }
}
