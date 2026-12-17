export const SESSION_CREATE_TOOL = "opencode_session_create"
export const SESSION_PROMPT_TOOL = "opencode_session_prompt"
export const INDEPENDENT_SESSION_TOOLS: ReadonlySet<string> = new Set([SESSION_CREATE_TOOL, SESSION_PROMPT_TOOL])
export const SESSION_INTERRUPT_TOOL = "opencode_session_interrupt"
export const SESSION_MOVE_TOOL = "opencode_session_move"
