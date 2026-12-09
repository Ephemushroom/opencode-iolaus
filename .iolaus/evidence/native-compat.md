# Native TUI Compatibility

Date: 2026-12-09

Final `dist/tui.js` SHA-256:
`8fc3b51f42422973996114ad2fb4d53033aa0e6b8866ae9b7f8f8bcbd15e8023`

## Live Host Matrix

All three runs below passed against the same final TUI build. Each started a private
server with isolated HOME, XDG config/data/cache/state, IOLAUS_HOME and TMPDIR inside
its evidence sandbox. Receipts record the only open databases (all inside the
sandbox), no surviving QA-owned processes, and the build hash. Sandboxes were
removed. No user configuration, sessions, credentials or production actions were
used by the fixtures.

| Host | Command | Receipt |
| --- | --- | --- |
| Rust preview 0.1.0-preview.3 | `node script/qa-native-compat.mjs .iolaus/evidence/native-compat-final-rust` | [PASS](native-compat-final-rust/receipt.json) |
| TypeScript 2.5.0 | `QA_OPENCODE_BIN=/opt/homebrew/bin/opencode node script/qa-native-compat.mjs .iolaus/evidence/native-compat-final-ts250` | [PASS](native-compat-final-ts250/receipt.json) |
| TypeScript 2.4.6 | `QA_OPENCODE_BIN=/Users/Bryan/opencode-native/opencode node script/qa-native-compat.mjs .iolaus/evidence/native-compat-final-ts246` | [PASS](native-compat-final-ts246/receipt.json) |

The built production `iolaus.tui` is loaded alongside the QA plugin and visible as
active in `20-plugins.txt`. The QA plugin renders the actual source components with
deterministic RPC responses and records action requests instead of modifying real
flows. The original TUI drivers additionally exercise real server RPC and sessions.

Final-build original drivers also passed:

- `node script/qa-tui.mjs .iolaus/evidence/native-compat-final-ts-full` on 2.5.0:
  [receipt](native-compat-final-ts-full/receipt.json), including 508-run paging,
  live question reply, light/dark styling, input restoration and native icon probe.
- `node script/qa-tui-responsive.mjs .iolaus/evidence/native-compat-final-ts-responsive`
  on 2.5.0: [17 checks](native-compat-final-ts-responsive/receipt.json).
- `QA_OPENCODE_BIN=/Users/Bryan/opencode-native/opencode node script/qa-tui-responsive.mjs .iolaus/evidence/native-compat-final-ts246-responsive`
  on 2.4.6: [17 checks](native-compat-final-ts246-responsive/receipt.json).

The live matrix covers Flow graph, NodeDetails, All flows, ComposerLine, Capsule
and CapsuleRow; `j/k`, arrows, Enter, Space, `d/o/t/i/p/a/r/c/f/m`, PgUp/PgDn, Escape,
Backspace, `h` and left; nested reply/permission/confirmation restoration; paging;
130x42 to 80x30 resizing; clicking a list row and graph card. Selected last-card
scroll reveal is visible in `07-reveal-last.txt`; Markdown is visible in
`03-details.txt`, `04-task.txt` and `15b-mouse-detail.txt`.

## Compatibility Decisions

- A missing native scene selects text icons and flat capsules before capability,
  resolution or renderer-event access. No SyntaxStyle is allocated or retired on
  that host. The installed OpenTUI JSX type requires SyntaxStyle, so the local
  typed `HostMarkdown` adapter uses `createDynamic` to pass the optional style
  supported by the preview. Both hosts rendered the Markdown successfully.
- Focus listeners are attached directly to the panel before focus, synchronized
  with already-focused panels, and detached on cleanup. Native mouse events lack
  `preventDefault`, so it is optional. List mouse-down was introduced alongside
  mouse-up in commit `6998022`; it only duplicated selection and is removed.
- Numeric OpenTUI measurements and renderer widthMethod remain authoritative.
  Inert/missing/nonfinite measurement exports fall back to Bun stringWidth after
  one probe; no renderer widthMethod is read on that path. The non-Bun fallback
  counts codepoint widths, combining marks and East Asian wide ranges.
- OpenTUI frame-based reveal and its manual-scroll semantics are unchanged. The
  preview uses scrollChildIntoView. Live QA found that its serializer emits box
  IDs only for measured nodes, so compat card/row refs request getLayout before
  reveal. Without this, selection moved but the scroll viewport stayed at the top.
- `onResize` replaces unsupported direct resize subscriptions. Image and capsule
  subscriptions are not installed without a scene; reveal does not install frame
  subscriptions without OpenTUI content. `flexBasis=0` stays intact for OpenTUI.
- The RPC import uses `@opencode/plugin/rpc`; the package checker parses the TUI
  bundle and rejects root-plugin or Effect imports. The installed 2.4.6 export
  resolves directly to `@opencode/schema/rpc`, and both live TS hosts load it.

## Regression Coverage

Final checks: `bun run typecheck` PASS; `bun run check:package` PASS (includes build);
`bun test` **909 pass, 0 fail, 96682 assertions across 49 files**;
`bun pm pack --dry-run` PASS; `git diff --check` PASS;
`node --check script/qa-native-compat.mjs` PASS. The two new TSX fixtures were also
checked explicitly with `bunx tsc --noEmit --target ESNext --module ESNext --moduleResolution Bundler --strict --skipLibCheck --types bun --jsx preserve --jsxImportSource @opentui/solid tests/fixtures/native-compat.tsx tests/fixtures/native-compat-host.tsx`.

Adding the package-import invariant initially exposed two release-checker fixture
failures; the minimal fixture now contains the required RPC import and the test
suite additionally checks all rejected import shapes. The final full suite above
passed after that correction.

- `tests/native-compat.test.ts` runs isolated fixtures for missing scene, inert
  measurement, listener registration/removal, existing focus, minimal click events,
  measured scroll targets, no unsupported event access, and finite component widths.
- `tests/fixtures/measure-cell-width.ts` covers numeric widthMethod passthrough,
  inert proxies, missing exports, nonfinite results and unavailable Bun stringWidth.
  Expected cells: Powerline cap, branch glyph and rule each 1; Chinese pair 4;
  emoji 2; combining-accent text 1.
- Existing model/icon render and protocol, capsule-render, run-chrome-render,
  flow-graph-render and dialog-actions fixtures are run by `bun test`.
  `model-icon-host.tsx` is exercised by the full TUI driver. The new host fixture
  is exercised by the three-host live matrix above.
- `tests/release-integrity.test.ts` covers the new package-import guard, including
  root-plugin, Effect and Effect subpath rejection.

## Remaining Preview Warnings

The native log contains only three relevant one-time feature warnings:
`renderer.nativeScene`, the inert `measureEditText` probe, and `flexBasis`.
There are no `renderer.on` resize/frame/capabilities warnings, image-capability
reads, resource-context crashes, or reveal failures. The native host filters
custom environment variables in its JS subprocess; QA embeds its event-receipt
path in the fixture build rather than depending on that variable at runtime.

Early QA harness runs were corrected for package metadata, sandbox project
identity, native subprocess environment filtering, modal key scopes and nested
provider restoration. Scratch runs and raw tmux streams were removed. The original
drivers retain representative screens rather than every intermediate capture
named in their receipts; style probes and traces remain. The three-host matrix
retains all captures. All retained receipts correspond to completed checks.
