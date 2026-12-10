# Single-Line Inline Markdown Titles

Verified on 2026-12-10 in `iolaus/flow-title-markdown`.

## Result

- `bun run typecheck`: PASS.
- `bun test`: PASS, 1,089 tests across 52 files, 280,788 assertions.
- `bun run check:package`: PASS, including build and host-singleton/external-import checks.
- `bun pm pack --dry-run`: PASS.
- `git diff --check`: PASS.
- Native renderer fixtures: PASS for title parsing, exact plain-text colors, merged attributes, semantic colors, AA styled colors, OSC 8 link chunks, title/theme/mode/width updates, malformed input, literal IDs, Calls relations and single-row truncation.
- Live OpenCode 2.5.1 TUI QA (`qa-tui.mjs`, plus light and dark `qa-tui-responsive.mjs` with Markdown run and node titles): PASS against the final build. All runs used isolated HOME/XDG/SQLite state. Host configuration was unchanged; sandboxes, mock servers, and tmux sessions were cleaned up with no surviving QA processes.
- Release tarball check (`bun pm pack` unpacked outside repo without `node_modules`, importing `dist/prompts.js`): PASS (`15` exports), tarball and temp dir removed.

## Reproduction

```sh
bun run typecheck
bun test
bun run check:package
bun pm pack --dry-run
IOLAUS_QA_CHROME_EVIDENCE=.iolaus/evidence/inline-titles/native bun --preload @opentui/solid/preload tests/fixtures/node-details-render.tsx
IOLAUS_QA_CHROME_EVIDENCE=.iolaus/evidence/inline-titles/native bun --preload @opentui/solid/preload tests/fixtures/run-chrome-render.tsx
IOLAUS_QA_CHROME_EVIDENCE=.iolaus/evidence/inline-titles/native bun --preload @opentui/solid/preload tests/fixtures/list-chrome-render.tsx
node script/qa-tui.mjs .iolaus/evidence/inline-titles/tui-live
IOLAUS_QA_INLINE_TITLES=1 node script/qa-tui-responsive.mjs .iolaus/evidence/inline-titles/live-light
IOLAUS_QA_INLINE_TITLES=1 IOLAUS_QA_THEME=dark node script/qa-tui-responsive.mjs .iolaus/evidence/inline-titles/live-dark
```

## Retained Evidence

- `native/inline-title-renderer-samples.txt`: light/dark title and details frames, including widths 150, 70, 40 and 24.
- `native/renderer-samples.txt` and `native/list-renderer-samples.txt`: existing responsive chrome matrices, with new Markdown assertions in the fixtures.
- `tui-live/receipt.json` & `model-icons-host.json`: `qa-tui.mjs` live TUI receipt, theme toggle, question/form/history pagination and isolation proof.
- `live-light/receipt.json` and `live-dark/receipt.json`: host version, complete check list, isolation and process-cleanup receipts against the final build.
- Each live directory retains its compact receipts and representative text/ANSI frames; transient logs and redundant captures were removed.

## Final Build SHA-256

All final TUI QA runs (`tui-live`, `live-light`, `live-dark`) ran against this final build:

```text
f0889c9887e03d082aa4ffd16919573269c0d137dbe9bc9f6b0168ea1ea6f0e9  dist/index.js
bf2dd210929a63b800a54c7e062551d40738f64e4eda2746284d93308efbb929  dist/tui.js
e98abd5b814b2a41a3f6c5d6455d567744ea625c740ad71836ae9b2f2def07a9  dist/prompts.js
```

## Verification Limits

Context7 documentation lookup was quota-limited; implementation used the installed OpenTUI 0.9.9 declarations and the supplied, verified ref/content contract. An additional standalone strict TypeScript check passes for the new NodeDetails fixture and the modified run-chrome/flow-graph fixtures. Including `list-chrome-render.tsx` in that supplemental check reports its pre-existing incomplete mock-to-`Context` assertion at line 29; the fixture is outside the project's TypeScript include patterns and passes its native runtime tests. The required project typecheck is clean.
