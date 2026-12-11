# Prompt Modernization A/B/C Verification

Final verdict: **PASS**. Batch C completed on `iolaus/prompt-modernization-abc`, preserving the earlier A/B changes. No commits, pushes, merges or user configuration changes were made.

## Environment and Build

- OpenCode: `opencode v2.5.1`, `/opt/homebrew/bin/opencode`.
- Bun: `1.4.5 (a7733435c)`.
- Build hashes were unchanged across package checks, packing and live QA. The prompt-lanes receipt records the same `dist/index.js` hash.

| Artifact | SHA-256 |
| --- | --- |
| `dist/index.js` | `ce7ea3a0bd1e85502e07c6dd4f3535226f62a36d4488155fcc39aaaa2cefc56d` |
| `dist/prompts.js` | `35e1afb772349a11b3138888161073c2561a26a9e0a678e9c3c08a94b52e35c5` |
| `dist/tui.js` | `f7c5dc1fdc687f6193f396f2d9add94b053c1cc4161fe9ecf3addb3cf94c5188` |

## Prompt Sizes

Measured before Batch C and after its final source edits. These are JavaScript string lengths, not token estimates; both source files are ASCII, so their character counts also equal UTF-8 bytes.

| Measurement | Before | After | Reduction |
| --- | ---: | ---: | ---: |
| Rendered `buildIolausFlowSection()` | 13,954 | 5,549 | 60.23% |
| Rendered `nativeBindings(true)` | 14,644 | 13,398 | 8.51% |
| Combined rendered sections | 28,598 | 18,947 | 33.75% |
| `iolaus-flow-section.ts` source | 16,146 | 6,268 | |
| `native-bindings.ts` source | 16,936 | 15,686 | |
| Combined source files | 33,082 | 21,954 | 33.64% |

The worker completion string is byte-for-byte unchanged. The cookbook retains a review-free JSON example accepted by `compileFlowInput`; runtime-contract checks now inspect native bindings and composed Sisyphus prompts. A size/dedup regression guard caps the cookbook and combined rendered size.

## Implementation Decisions

- Native bindings own actionable runtime operations. The cookbook points there for Home Repo routing, notices, gates, questions, steering, retries and rescue; context-budget arithmetic and TUI implementation details are omitted.
- Gemini Hephaestus receives a dedicated Markdown worker body. Sonnet and Haiku receive accurate labels. Grok, unknown models and other non-GPT carriers use the existing Claude-style worker contract with their own descriptors, avoiding GPT edit rules.
- Momus GPT-5.5 joins the modern reviewer body; Oracle/Momus selections contain only `prompt`. Metis K2 uses a version-neutral identity and includes prose QA guardrails. Dead aliases, fields, tool categories, helpers and forced delegation pressure were removed.
- The optional third `renderMode` argument is retained because host composition and tests call it. Public prompt exports remain exactly the same 15 keys. The stale hardcoded PR trigger was removed; existing optional skill arguments remain compatible with callers.

## Release Checks

| Command / check | Verdict |
| --- | --- |
| `bun install --frozen-lockfile` | PASS; 302 installs checked, no changes |
| `bun run typecheck` | PASS; exit 0 |
| `bun run check:package` | PASS; build and package contracts, including 15 exports |
| `bun test` | PASS; 1,190 tests, 0 failures, 56 files, 304,424 assertions |
| `bun pm pack --dry-run` | PASS; exit 0 |
| `bun pm pack` | PASS; real tarball created and tested |
| Out-of-repository Node import | PASS; all five requested model/agent variants |
| `node --check script/qa-prompt-lanes.mjs` | PASS |
| `git diff --check` | PASS |

The first targeted run caught cancellation syntax lost in pruning; the native contract was corrected. The first full run caught one registration assertion pinned to obsolete prose; it now verifies the native `subagent` call signature. The final full run is clean; neither failure remains unresolved.

The real tarball was unpacked at `/private/var/folders/cy/qc1d9pgd1hq599hhhw_z2l2w0000gn/T/opencode/iolaus-pack-check-abc`. A Node process launched there imported `./package/dist/prompts.js` with no packaged `node_modules` or workspace packages, verified the 15 public exports, and rendered:

| Agent | Model | Rendered chars | Verdict |
| --- | --- | ---: | --- |
| Sisyphus | `bryan/gemini-4-neon` | 11,792 | PASS |
| Hephaestus | `bryan/gemini-4-neon` | 3,785 | PASS |
| Sisyphus-Junior | `openai/gpt-6-astra` | 5,098 | PASS |
| Explore | `bryan/gemini-4-hydrogen` | 2,154 | PASS |
| Sisyphus | `anthropic/claude-opus-5-5` | 33,529 | PASS |

Variant markers and absence of obsolete edit/reasoning instructions were checked. Both `opencode-iolaus-0.2.0.tgz` and the unpack directory were removed and their absence asserted.

## Live Runtime QA

- `node script/qa-prompt-lanes.mjs --compact .iolaus/evidence/prompt-modernization-abc/prompt-lanes`: **308 PASS, 0 FAIL**. Includes Gemini Hephaestus, Sonnet/Haiku/unknown Hephaestus, Gemini Explore delegation-off, existing lane variants, native binding uniqueness and advertised tool boundaries. See [receipt](prompt-lanes/receipt.json) and [assertions](prompt-lanes/assertions.json).
- `node script/qa-roles.mjs .iolaus/evidence/prompt-modernization-abc/roles`: **49 PASS, 0 FAIL**. Covers planner restrictions, Atlas tickets/gates, non-GPT Hephaestus goal execution, subagent observation/cancellation, tier enforcement and Flow authoring boundaries. See [receipt](roles/receipt.json) and [assertions](roles/assertions.json).
- Both drivers ran real OpenCode sessions/processes against the final build in isolated HOME/XDG/IOLAUS_HOME directories with loopback mock providers. Config/auth hashes were unchanged; role QA confirmed no sandbox sessions entered the host database. Host state was inspected read-only, never modified.
- Sandbox directories were removed and mock servers closed. Role server exited after QA-owned SIGTERM (`code: 143`); prompt-lanes cleaned its own process groups. A post-run process check found no surviving sandbox OpenCode/Bun processes.
- Compact prompt evidence was retained. The successful role run's redundant `requests.ndjson` and `trace.ndjson` were removed; receipts, assertions, small diagnostics and server log remain. Evidence occupies approximately 100 KB rather than retaining raw request logs.

These checks establish package importability, host prompt delivery, advertised tools and scripted runtime enforcement. They do not establish live-model task quality, Gemini-native transport behavior or a measured model-performance improvement.
