# Prompt sources

Where each Iolaus prompt rule comes from, and where to look when changing one. This is the reference `prompt-design.md` §8 ("read the vendor's current guidance for the model class before touching its prompt") points at.

Two kinds of sources matter:

1. **Vendor prompting guides** — the official docs each vendor publishes for a model family. A rule in an Iolaus prompt should trace to one of these, or to a measured failure this harness observed. Carrying a rule across generations without checking the new guide is how a 5.0 counter becomes a 5.5 overshoot.
2. **Harness system prompts** — the leaked/published prompts from real shipping harnesses (Claude Code, Codex, Cursor, etc.). Iolaus is itself an orchestration harness, so its prompt shape, section ordering, and the kinds of rules worth writing are informed by how other harnesses structure theirs. This is design reference, not text to copy: a harness prompt is tuned to its host's tools, permissions, and session model, and Iolaus has its own.

## 1. Vendor prompting guides

Read the guide for the model class before changing its prompt. A rule that helped on the previous generation may be the one that hurts on the new one.

### Anthropic (Opus, Fable/Mythos, Sonnet, Haiku)

| Document | URL |
| --- | --- |
| Prompting overview (all models) | https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/overview |
| Prompting best practices (cross-model) | https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices |
| **Prompting Claude Opus 5** | https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5 |
| **Prompting Claude Opus 5.5** | https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-5 |
| Effort (Opus 5.5 default is `medium`) | https://platform.claude.com/docs/en/build-with-claude/effort |
| Thinking (always on for 5.5, optional for 5.0) | https://platform.claude.com/docs/en/build-with-claude/thinking |
| Refusals and fallback (`reasoning_extraction`, etc.) | https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback |
| Migration guide (Opus 5 → 5.5 breaking changes) | https://platform.claude.com/docs/en/models/opus-5-5/migration-guide |
| What's new in Opus 5.5 | https://platform.claude.com/docs/en/models/opus-5-5/whats-new-opus-5-5 |

**What the Anthropic guides give Iolaus:**
- 5.0: delegation cap ("delegate only for large, genuinely independent, parallelizable tracks"), scope constraint, over-verification removal, narration cadence, correction-narration limit. These map to `<self_knowledge>` items 2–5 and the `<communication_style>` block in `claude-opus-5.ts`.
- 5.5: thinking always on (effort is the control), the four early-stop patterns to avoid, progress updates between tool calls, "explore before you act" for loosely specified work, frontend defaults that name specific patterns, and **time signals for multiagent harnesses** (elapsed-time budgets pace parallel convergence). The 5.5 guide does **not** repeat the 5.0 delegation cap — "parallel subagents with little oversight" is listed as a 5.5 strength. This is why `claude-opus-5-5.ts` replaces 5.0's OVER-DELEGATION item with PARALLEL WORK guidance.

### OpenAI (Astra and the codenamed families)

| Document | URL |
| --- | --- |
| **Rethinking skills and prompts for GPT-6 Astra** | https://developers.openai.com/blog/rethinking-skills-and-prompts-for-gpt-6-astra |
| **Using GPT-6.2 Astra** | https://developers.openai.com/api/docs/guides/latest-model/gpt-6.2-astra#prompting-best-practices |
| **Using GPT-6.3 Astra** | https://developers.openai.com/api/docs/guides/latest-model/gpt-6.3-astra#prompting-best-practices |
| **GPT-6.3 Astra safety and alignment** | https://openai.com/index/introducing-gpt-6-3-astra/#safety-and-alignment |

**Original Astra guidance:**
- Define completion up front (Astra stops at a first implementation and hands back).
- Persistence grant (name the work it may finish without checking in).
- Narrow boundaries (strong "ask first" language written for older models reads as a reason to pause).
- No verification pressure (Astra runs tests and self-checks).
- Less itinerary (guidance for Sol/Luna overconstrains Astra — state outcomes and decision rules, not a step list).
- No preamble instructions (asking for an intent line in an unattended run causes an early stop).

**6.3 guidance:** Compare the existing prompt and a leaner alternative on the same tasks and reasoning settings. Keep project constraints and required formats. The three independent role bodies apply the guide's judgment, scope, progress and completion advice to different jobs: integrating work, owning a goal and executing a bounded assignment. A change of method does not confer permission to change scope. The Codex progress interval is an example, not a timer in Iolaus.

### Other carriers (Kimi, GLM, DeepSeek, Gemini, Grok)

Their retained OMO bodies are tuned for an older harness. Iolaus currently borrows the Anthropic idiom for Kimi, GLM and DeepSeek (see `prompt-design.md` §2), and keeps the retained variants for Gemini and Grok. When a vendor publishes a prompting guide for a new release, read it before splitting the carrier off into its own idiom.

## 2. Harness system prompts

Iolaus is an orchestration harness — its prompt is structured like other harness prompts, not like a chatbot system prompt. Reading how other harnesses organize theirs is how we decide what a section is worth, what a harness rule looks like vs. a model rule, and where the orchestration-specific concerns (delegation, flow, verification, completion) belong in the prompt order.

### Reference repository

**[`asgeirtj/system_prompts_leaks`](https://github.com/asgeirtj/system_prompts_leaks)** — documented system prompts from shipping harnesses. CC0-1.0 licensed. The directories relevant to Iolaus:

| Path | What it is |
| --- | --- |
| `Anthropic/claude-code/claude-code-opus-5.5.md` | **Primary reference** — Claude Code harness prompt for Opus 5.5 |
| `Anthropic/claude-code/claude-code-fable-5.1.md` | Claude Code harness prompt for Fable 5.1 |
| `Anthropic/claude-code/claude-code-opus-5.md` | Claude Code harness prompt for Opus 5.0 |
| `Anthropic/claude-code/agents/` | Claude Code subagent prompts: `Plan.md`, `Explore.md`, `claude.md` (background job), `general-purpose.md` |
| `Anthropic/claude-code/prompts/` | `plan-mode.md` (multi-phase planning loop), `advisor-tool.md` (reviewer pattern) |
| `Anthropic/claude-opus-5.5.md`, `claude-opus-5.md` | claude.ai **app** system prompts — not harness prompts |
| `Anthropic/official/` | Prompts Anthropic publishes themselves (release-notes versions, shorter than served) |
| `OpenAI/Codex/gpt-6-astra.md` | **Primary reference** — GPT-6 Astra Codex harness prompt |
| `OpenAI/Codex/gpt-6.1-sol.md` | GPT-6.1-Sol Codex harness prompt |
| `Cursor/cursor.md` | Cursor agent system prompt |
| `Misc/amp-code.md`, `Misc/devin-cli.md`, `Misc/warp-2.0-agent.md`, `Misc/zed.md` | Other coding harness prompts |

**Important distinction:** the bare `claude-<model>.md` files at the Anthropic root are **claude.ai app** system prompts, not API prompts and not harness prompts. They show how Claude is prompted in a chat product, which is a different shape from how a coding harness prompts the same model. The harness prompts Iolaus should reference are in `Anthropic/claude-code/` and `OpenAI/Codex/`, not the root.

### What to take from harness prompts

- **Section shape**: how a harness separates identity, tool selection, delegation, verification, and completion. Iolaus's `<Role>` / `<self_knowledge>` / `<behavior_instructions>` / `<verification>` / `<Iolaus_Flow>` structure is the same kind of shape — compare it to `claude-code/` to see what a harness rule looks like vs. a chatbot rule.
- **Delegation language**: how other orchestration harnesses phrase the "when to spawn a subagent" decision. Claude Code's per-model prompts show how Anthropic itself tunes the delegation cap across model releases — this is the reference for why 5.0 and 5.5 need different items.
- **What not to copy**: a harness prompt is tuned to its host's tools, permissions, and session model. Host-specific bookkeeping tools, permission prompt shapes and subagent depth caps do not transfer. Iolaus has its own host (OpenCode 2), native `flow_inspect` / `flow_control`, Code Mode namespaces (`flow`, `ast_grep`, `gh`), and its own session model (fresh DAG sessions or guarded sequential reuse). Copying a rule that names a host tool Iolaus does not register is the defect `prompt-design.md` §6 warns about.

### How to use the reference

Before changing an Iolaus prompt section:
1. Read the vendor guide for the model class (§1 above) — this is the authority on what the model does.
2. Look at how the relevant harness prompt in `system_prompts_leaks` phrases the same concern — this is design reference for the shape a harness rule should take.
3. Write the rule in Iolaus's own idiom (XML for Anthropic, markdown for OpenAI) and against Iolaus's own tools (Code Mode `tools.flow.start` / `tools.flow.template` / `tools.flow.amend`, native `flow_inspect` / `flow_control`, `subagent`, `skill`). Do not name a tool the host does not register.
4. Add the negative assertion (`prompt-design.md` §5) so a missing tool name fails the test suite.

## 3. Iolaus prompt files

Where each rule lives in the source, for the next change:

| File | What it owns |
| --- | --- |
| `src/prompts/routing/lanes.ts` | Model identity → lane routing (vendor → class → version) |
| `src/prompts/agents/{sisyphus,hephaestus,junior}/route.ts` | Role-specific builder dispatch |
| `src/omo/agents/sisyphus/claude-opus-5.ts` | Opus 5.0 body (delegation cap, scope, over-verification removal, narration) |
| `src/omo/agents/sisyphus/claude-opus-5-5.ts` | Opus 5.5 delta (PARALLEL WORK replaces OVER-DELEGATION, time budget, early stops) |
| `src/prompts/agents/{sisyphus,hephaestus,junior}/gpt-6-astra.ts` | Original Astra and 6.2 bodies |
| `src/prompts/agents/{sisyphus,hephaestus,junior}/gpt-6-3-astra.ts` | Full 6.3 bodies, sharing only common sections and runtime contracts |
| `src/omo/agents/sisyphus/default.ts` | Generic fallback body |
| `src/omo/agents/sisyphus/gemini.ts`, `grok-4.ts`, `kimi-*.ts`, `glm-5-2.ts` | Carrier-specific retained variants |
| `src/prompts/sections/iolaus-flow-section.ts` | The Flow capability section and Cut X tool split (shared across bodies) |
| `src/prompts/native-bindings.ts` | The `<iolaus-native-contract>` appended to every rendered prompt |
| `src/omo/agents/sisyphus-dynamic-prompt-*.ts` | Shared dynamic sections (key triggers, tool selection, delegation table, etc.) |

Each file's JSDoc names the vendor guide it follows and the design decision each rule encodes. A change that does not trace back to a vendor guide or a measured failure is the kind of rule that drifts.
