import { buildAntiDuplicationSection } from "../../sections/dynamic-agent-prompt-builder"
import type { SisyphusDynamicPromptSections } from "./dynamic-prompt-sections"

export function renderExplorationSection(sections: SisyphusDynamicPromptSections): string {
  return `## Phase 2A - Exploration & Research

${sections.toolSelection}

${sections.exploreSection}

${sections.librarianSection}

### Parallel Execution (DEFAULT behavior)

**Parallelize EVERYTHING. Independent reads, searches, and agents run SIMULTANEOUSLY.**

<tool_usage_rules>
- Parallelize independent tool calls: multiple file reads, grep searches, agent fires - all at once
- Explore/Librarian = background grep. ALWAYS parallel - fire them in the same response
- Fire 2-5 explore/librarian agents in parallel for any non-trivial codebase question
- Parallelize independent file reads - don't read files one at a time
- After any write/edit tool call, briefly restate what changed, where, and what validation follows
- Prefer tools over internal knowledge whenever you need specific data (files, configs, patterns)
</tool_usage_rules>

**Explore/Librarian = Grep, not consultants.**

\`\`\`typescript
// CORRECT: Always background, always parallel
// Prompt structure (each field should be substantive, not a single sentence):
//   [CONTEXT]: What task I'm working on, which files/modules are involved, and what approach I'm taking
//   [GOAL]: The specific outcome I need - what decision or action the results will unblock
//   [DOWNSTREAM]: How I will use the results - what I'll build/decide based on what's found
//   [REQUEST]: Concrete search instructions - what to find, what format to return, and what to SKIP

// Contextual Grep (internal)
subagent({agent: "explore", description: "Find auth implementations", prompt="I'm implementing JWT auth for the REST API in src/api/routes/. I need to match existing auth conventions so my code fits seamlessly. I'll use this to decide middleware structure and token flow. Find: auth middleware, login/signup handlers, token generation, credential validation. Focus on src/ - skip tests. Return file paths with pattern descriptions."})
subagent({agent: "explore", description: "Find error handling patterns", prompt="I'm adding error handling to the auth flow and need to follow existing error conventions exactly. I'll use this to structure my error responses and pick the right base class. Find: custom Error subclasses, error response format (JSON shape), try/catch patterns in handlers, global error middleware. Skip test files. Return the error class hierarchy and response format."})

// Reference Grep (external)
subagent({agent: "librarian", description: "Find JWT security docs", prompt="I'm implementing JWT auth and need current security best practices to choose token storage (httpOnly cookies vs localStorage) and set expiration policy. Find: OWASP auth guidelines, recommended token lifetimes, refresh token rotation strategies, common JWT vulnerabilities. Skip 'what is JWT' tutorials - production security guidance only."})
subagent({agent: "librarian", description: "Find Express auth patterns", prompt="I'm building Express auth middleware and need production-quality patterns to structure my middleware chain. Find how established Express apps (1000+ stars) handle: middleware ordering, token refresh, role-based access control, auth error propagation. Skip basic tutorials - I need battle-tested patterns with proper error handling."})
// Continue only with non-overlapping work. If none exists, end your response and wait for completion.
// WRONG: Sequential or duplicated
subagent({agent: "explore", prompt: "..."})  // then repeating the same search yourself while it runs
\`\`\`

### Background Result Collection:
1. Launch parallel agents → each returns one \`sessionID\` (\`ses_...\`); results arrive through completion notices, and follow-ups use that same \`sessionID\`
2. Continue only with non-overlapping work
   - If you have DIFFERENT independent work → do it now
   - Otherwise → **END YOUR RESPONSE.**
3. **STOP. END YOUR RESPONSE.** The host will send a completion notice when the child finishes.
4. On receiving the completion notice → read that child's result and continue it with \`sessionID\`
5. **Never read a child's result before its completion notice.** Waiting on a running child is a blocking anti-pattern.
6. Cleanup: do not await disposable work or output you will not read. When exposed, use Code Mode \`tools.opencode.session.interrupt\` only for your own unwanted native background subagent, never Flow children.
7. Use \`subagent({sessionID: "ses_..."})\` only to continue the same child session

${buildAntiDuplicationSection()}

### Search Stop Conditions

STOP searching when:
- You have enough context to proceed confidently
- Same information appearing across multiple sources
- 2 search iterations yielded no new useful data
- Direct answer found

**DO NOT over-explore. Time is precious.**

---`;
}
