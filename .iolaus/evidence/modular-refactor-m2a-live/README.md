# Milestone 2A Verification

Implementation: `3aecee369a0e027335f97f4d8d2b72a46f1b518e`.

- `bun run typecheck`: exit 0.
- `bun run check:package`: PASS; all 15 public prompt exports retained.
- `bun test`: 817 passed, 0 failed, 60,651 assertions across 42 files.
- `IOLAUS_QA_ONLY=native,agent,disabled,mode node script/qa-live.mjs .iolaus/evidence/modular-refactor-m2a-live`: all nine checks passed on OpenCode 2.4.6. `receipt.json` records isolated HOME/XDG execution, unchanged host state, successful process exits and sandbox/mock cleanup. Verbose logs and model-request transcripts were discarded after inspection.
- `prompt-migration.json`: Node ESM driver exercised 552 built-library renderings against the pre-migration baseline. Only the authorized Kimi alias routing and Junior completion-contract corrections changed output. Markdown comparisons use the original raw files, matching the build text loader; explicit text imports now also keep Bun source rendering aligned with the bundle.
- A separate Bun driver compared 75 source/bundle agent and mode renderings across Claude, GPT, Gemini, shorthand Kimi and unknown models. All matched. Inline Junior append text worked; `file://` append input threw `TypeError`.
- The six Markdown bodies deferred to Milestone 2B remain byte-identical. The retired source directories and `js-yaml` build inputs are absent. The controller, TUI dialog and plugin entry were untouched.
