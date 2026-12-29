export const SESSION_CREATE_TOOL = "opencode_session_create"
export const SESSION_PROMPT_TOOL = "opencode_session_prompt"
export const SESSION_INTERRUPT_TOOL = "opencode_session_interrupt"
export const SESSION_MOVE_TOOL = "opencode_session_move"
export const SESSION_RENAME_TOOL = "opencode_session_rename"
export const INTERNAL_API = "opencode_api"
// These tools bypass managed checkout and session admission. Worktree tools assert
// edit, not their own names, so they also need the execute.before ancestry guard.
export const INDEPENDENT_SESSION_TOOLS: ReadonlySet<string> = new Set([
  SESSION_CREATE_TOOL, SESSION_PROMPT_TOOL, SESSION_RENAME_TOOL,
  "opencode_worktree_create", "opencode_worktree_remove",
])
