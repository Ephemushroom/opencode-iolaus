# Prompt design

This is the contract the Iolaus prompts follow. It exists so that the next change is a deliberate revision of a stated rule, not an accident. Every rule below was chosen against a vendor's current guidance or a measured failure; where a rule replaced an earlier one, the history is kept so the same mistake is not reintroduced.

## 1. Route by model identity: vendor → class → version

Versioned lanes are selected in `src/prompts/routing/lanes.ts` from one ordered table. Role routers select the corresponding builders.

- **Vendor** comes from the model name first, the provider prefix second. A reseller or gateway serves `claude-opus-4-8` under `openai/…`; the name decides the vendor, because that is what the model actually is.
- **Class** is the family: Anthropic `opus`, `sonnet`, `haiku`, `fable` (which covers `mythos`); OpenAI `astra`, `sol`, `luna`, `terra`, with a bare `gpt-<version>` resolving to `sol`, the flagship class.
- **Version** picks the highest table entry at or below the requested version **inside the same class**. A class with no entry returns `undefined` and the caller uses its generic body. A model never inherits another class's prompt: handing `haiku` a prompt tuned for `opus` is the overconstraint problem, not a fallback.
- **Idiom** (`resolvePromptIdiom`) decides the *shape* of a prompt when the table has no tuned body for the vendor. Anthropic models and the carriers that borrow Anthropic's idiom — GLM, Kimi and DeepSeek — read the Claude body; OpenAI reads its own; Gemini and Grok keep their retained variants. Borrowing is explicit and reversible: it is a routing decision, not a claim about the model, so a borrowed body still names the model actually running. Sonnet and Haiku are intentionally **not** in the table: the Opus 5 body carries Opus-specific tuning, so those classes fall through to the generic body instead of inheriting it.
- **Fable 5.1** has its own row pointing at the Fable 5 body. The row exists so the version resolves through the table; the documented 5.1 deltas (effort levels, progress updates, thinking-block passthrough, tool-call batching) are per-run behaviors to measure before they justify a separate prompt.
- **GPT-6.2 Astra and Sol** reuse their families' existing prompts. The model named in the prompt comes from the requested model ID, not the version the prompt was written for. A bare GPT version routed to Sol is not evidence that the model is named Sol.
- **GPT-6.3 Astra** selects `gpt-6-3-astra` for Sisyphus, Hephaestus and Junior (including category workers). Each has a full body, not an addendum to the 6.0/6.2 prompt. Later Astra versions inherit it until the next lane. `gpt-6.3` without `-astra` does not select it. No change to specialist, planner, Atlas or mode selection.

Add a row when an existing builder suffices. For a distinct body, register its builder in each affected role router as well.

## 2. Write in the vendor's own idiom

The two vendors do not respond best to the same shape, and pretending otherwise wastes the model's capability.

**Anthropic (Opus, Fable/Mythos).**

- XML sections (`<Role>`, `<completion>`, `<boundaries>`) — Claude is trained to parse them, and they keep the prompt's parts from bleeding into each other.
- Positive instructions. "Write flowing prose" beats "do not use markdown"; a bare prohibition without a replacement behavior is the weak form.
- Context for each rule. A one-line reason makes the rule generalizable.
- Thinking is always on in the current models. Effort is the control, so the prompt never asks the model to think harder and never asks it to write its reasoning into the reply — the latter is the `reasoning_extraction` refusal category.
- A long agent turn can end on text with work still owed. Name the specific stops to avoid and the stops that are real; put status notes in the same message as the next tool call.
- For a flow lead, an elapsed-time budget tightens parallel convergence.
- Frontend work with no design direction: name the specific patterns to avoid. "Avoid a generic look" just swaps one default for another.

**OpenAI (Astra and the codenamed families).**

- Markdown hierarchy for structure, XML only where a bounded block needs a clear edge.
- Define completion by the requested result and observable evidence. An investigation needs evidence, not an unsolicited patch. After changes, rerun affected checks rather than repeating unchanged work.
- For 6.3, distinguish a preference from a factual claim. Respect the former, test the latter and explain any correction. Try a different permitted method, not a substitute deliverable.
- Hold the blocked action and finish independent work. Immediate stops, role limits, permission denials, mandatory escalation and human gates still apply. Goal continuation belongs to the injected role contract, not to the model prompt.
- Report material changes of direction, findings or blockers without requiring a preamble, timer or narration of routine tools. Make the final result understandable without prior updates.
- Fewer itineraries. Guidance written for smaller models overconstrains the strong one. State outcomes and decision rules, not a step list.
- Sisyphus uses the native task ladder for delegation. Hephaestus owns direct execution. Junior and categories investigate directly without further delegation.

**Other carriers (Kimi, GLM, DeepSeek).** They currently borrow the Anthropic idiom: their retained OMO bodies were tuned for a harness this one replaced and diverge from the behavior we want, so Sisyphus, Hephaestus, Sisyphus-Junior, Atlas and the mode prompts all address them in the Anthropic shape. The borrowed body names the model actually running (`on glm-5-2`, `kimi-k3`) and never claims to be a Claude model. The retained variants stay on disk, unreachable through routing, so a measured reason to split a carrier off is a one-line routing change, not a rewrite.

**Gemini workers.** Gemini 4 Hydrogen, Carbon and Neon share a worker prompt. Junior and category lanes investigate directly, verify the assigned deliverable with the project's tools, and return permission blockers to the caller. Do not split this prompt by model unless a task evaluation demonstrates a difference. Grok and older GPT models keep their existing variants.

## 3. The flow is a capability, not a ledger

OpenCode 2 has no todo tool. The OMO-era `todowrite` / `TaskCreate` guidance was removed for a reason: a bookkeeping list adds no capability and costs context on every turn. It also promised a `[SYSTEM REMINDER - TODO CONTINUATION]` hook that does not exist, so a model created a list, waited for a nudge that never came, and finished outside the graph.

Replacing it with "the flow is your checklist" is the same mistake under a new name. The flow section therefore says what Flow **gives you** and leaves the decision to the model:

- fresh context per node when needed, with guarded sequential `sessionFrom` reuse and unambiguous agent-review reuse by default;
- `stages` / `after` for order and result bindings, or raw `dependsOn` with `inputs`;
- parallel nodes that join;
- retry of one node without restating the task;
- a gate that waits for the user.

It is worth its coordination cost only when one of those is load-bearing: a part that consumes another part's output, parallel work that materially shortens the job, a step likely to need a rerun, or a decision only the user can make. Otherwise one `subagent` call, or do the work.

Workers (including delegated Sisyphus, Hephaestus and category lanes) get the completion contract instead: finish your part, run what you changed, report what you observed, do not create a flow of your own. A successful check covers only its own criteria. Repeat affected checks after edits, not unchanged checks by habit.

The review subject is explicit. A plan review checks executability; an implementation review uses plan paths as acceptance criteria. A fresh reviewer needs the target task as well as the report. Hyperplan defenders receive their original analysis alongside the attacks; `inputs: [{node: "*"}]` alone binds only direct dependencies. Keep generated loop variables separate from literal user text and give text-only judges evidence, not shell instructions.

Cut X separates authoring from runtime interaction. In Code Mode, pinned `tools.flow.start`, `tools.flow.template`, and `tools.flow.amend` author graphs; non-pinned `tools.flow.snapshot` and `tools.flow.node` provide read-only batch inspection. Native `flow_inspect` returns a summary, full node (`node_id`), full snapshot (`verbose: true`), or optional blocking `wait: true`. Native `flow_control` handles `reply`, `approve`, `reject`, `steer`, `retry`, `cancel`, and `resume`. All seven tools use the unchanged permission `"iolaus_flow"`; the legacy tool is not registered or aliased.

Teach the structured DSL compiled by `src/dag/compile.ts` first: sequential `stages`, parallel stage arrays, `after` for dependencies with result binding, earned shorthand `review` and human `gate`. Keep the review-free parallel/fan-in example before any reviewed loop. Raw `nodes` + `loop` remains the escape hatch for custom `when` branches; supply only round 1 and let the runtime grow up to three rounds. `tools.flow.template` starts by default; `dryRun: true` expands without starting. Worker, category and read-only prompt bodies receive no Flow tool names.

## 4. Keyword modes are explicit intent

A leading keyword selects a mode, the same way the slash command does, and hands the session to that mode's owner. Only agent ownership changes; the user's model choice is kept.

| You type | Mode | What it mandates |
| --- | --- | --- |
| `ulw <task>`, `ultrawork <task>` | `ultrawork` | Call Code Mode `tools.flow.template` with the `ultrawork` template, report the run ID and remain available |
| `ulw plan <req>`, `/ulw plan <req>`, `ulw-plan <req>` | `hyperplan` | Adversarial planning through the `hyperplan` template; the plan lands in the active plan directory |
| `ulw-execute <plan>` | `start-work` | Atlas runs the plan, one fresh session per ticket |
| `mass-ulw <task>`, `/mass-ulw` | `mass-ulw` | The agent writes the dependency graph itself and starts it via Code Mode `tools.flow.start`, one run per phase |

`mass-ulw` is a mode, not a template: the task decides the phases, so no built-in graph exists. Its mandate is "the first run exists before implementation starts" and "each later phase starts after inspecting the prior phase's committed success". Carry needed prior-run evidence and provenance into the new task prompts; `inputs` binds upstream nodes within one run, not across runs. Inspect with `flow_inspect` and operate with `flow_control` after wake notices, rather than creating a duplicate flow.

The distinction matters: **keyword modes mandate the flow; the ordinary prompt only describes it**. A keyword is the user saying which workflow they want, so the mode is allowed to be prescriptive. Without one, the model decides.

## 5. Three workflows, three prompt shapes

- **Sisyphus — general work, human in the loop.** Keeps an implementation gate ("do not start unless asked"), computes intent, and delegates. It may use a flow for same-turn parallel work. It does not get the unattended early-stop list, because in a session a user is present to answer.
- **Hephaestus — unattended long work.** Completion conditions up front, persistence granted, early stops named, verification run once. The goal loop continues the session until the goal is met, with a hard continuation cap.
- **Prometheus → Atlas — planner and executor.** Prometheus is plan-only and model-independent: `renderAgent` drops the model and there is one prompt. Atlas executes a validated plan, one fresh session per ticket, with a gate before merge. This split is the harness's answer to context growth: the planning conversation never enters an implementer's context.

## 6. No prompt names a tool the harness does not register

A prompt that tells the model to call a missing tool is a defect, not a stylistic choice. Every removed OMO surface is asserted absent in tests and in the live QA:

`todowrite`, `task_create`, `TaskCreate`, `TaskUpdate`, `task_update`, `TODO CONTINUATION`, `TASK CONTINUATION`, `background_output`, `background_cancel`, `load_skills`, `run_in_background`, `subagent_type`, `call_omo_agent`, `delegate_task`, `team_create` (and the rest of the `team_*` set), `update_plan`, `oh-my-opencode`, and the `ulw-plan` skill.

The [capability profile](../src/host/permissions.ts) is the upper bound on delegation. The [execution profile](../src/host/execution-profile.ts) selects the instructions relevant to this turn without changing grants. Only the owner needs the full Flow cookbook. Separate goal control, planning, consultation, review, and Atlas operation from ticket execution. Use verified plan ownership and recorded roles, not user-written labels. Host-independent prompt helpers receive the profile, not the host registry.

Test the entire composed prompt, not just its final binding. A legacy worker body or a mode keyword must not restore instructions for denied tools. Scheduled workers still receive the question contract when `iolaus_ask` is available; this is not permission to create a Flow.

## 7. Verification

Prompt delivery and behavior are checked separately:

- Unit tests assert routing, tool contracts, and that no dead tool name survives in a rendered prompt.
- `script/qa-prompt-lanes.mjs` runs real sessions in an isolated HOME against a local mock, one per model identity, and asserts on the system prompt the host actually sent. Tests of authored prose wording, section order or length are deliberately not written: the prompt is behavior, not copy.
- A change to which model gets which prompt also gets an assertion on the **model-independence** property where it holds. Prometheus is run on two models and its rendered text must match byte for byte outside the host's own fragments.
- For Astra 6.3, `script/qa-astra-63.mjs` is an opt-in live comparison of two trusted builds with the same model, per-task reasoning effort, synthetic files and restricted tools. Inspect the answers as well as the file checks; [these small paired examples](../.iolaus/evidence/astra-63-profiles/README.md) are not a benchmark.

## 8. How to change this next time

See `docs/prompt-sources.md` for the full index of vendor prompting guides, harness reference prompts, and which source each Iolaus prompt file traces to. Read there first.

1. Read the vendor's current guidance for the model class before touching its prompt. Do not carry a rule over because it worked on the previous generation.
2. Decide whether the change adds a **capability** or a **procedure**. Procedures constrain a capable model; add them only where a measured failure requires one.
3. Never replace one form of bookkeeping with another. If a list-like mechanism is tempting, ask what it buys the model that it could not compute itself.
4. Route by model identity in the table, not with a new predicate in a builder.
5. Add the negative assertion. If a tool name, path or skill can be missing, the test suite should fail when a prompt mentions it.
6. Verify with a real session, not only with a string check, when the change is about what the model does.
