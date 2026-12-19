# Desktop DAG and Worktrees · 2.6.4 / contract 1.22

Baseline `69122fb`. The CLI, server, TUI, database schema and user settings are unchanged. These screenshots are from the native macOS app offscreen; all project names, identities and content in the layout fixtures are synthetic.

## Layout regression

Run `bun run check:package` then `node script/qa-desktop-layout.mjs`. The latter copies the built GUI to a fresh temporary Rune profile per case, substitutes an in-memory RPC fixture and opens the corresponding view. It does not use the user's window, projects or Worker. The old build failed the parallel, inspector and Worktrees geometry assertions. The new build passed 19 scenes with no Iolaus layout warnings.

- [Parallel tasks](parallel.png): 5 independent roots, no invented edges. At 1400×860 the old single row had 141.2pt cards; the new rows hold 3 and 2 cards at 229pt each.
- [Graph](graph.png) and [skip edges](skip.png): rounded dependency paths, independent attention colors, waiting gate dashes, deduplicated status and event-derived duration. Clicking the second branch opens that node. A separate wheel probe pans wide graphs without switching to list mode.
- [Inspector](inspect.png): at 1920×1040 the dialog grew from 880×680 to 1888×1008, the reader from 494pt to 1127pt. A three-source join remains a graph. A divider drag moved the reader origin by 150pt and the canvas resized. Zoom, fit, hide path, narrow path navigation and node selection were exercised through native input events.
- [Worktrees](worktrees.png), [collapsed group](group.png), [long paths](long.png): old dialog 480×92, new dialog 880×680 at 1440×920. Scrolling moved the 18th change from y=792 to y=715, with the header and close button fixed at y=120 and y=760. Verified selective and bulk collapse, warnings, filtering, refresh, opening another checkout and returning. The collapsed set is local to the current server, directory and session, not persistent configuration.

## Runtime checks

`node script/qa-desktop.mjs` and the same command with an extracted package root used real OpenCode server RPC and a scripted loopback model in isolated profiles. Both verified feature discovery, gate form, owner scoping, timeline, click and T, stale attempt rejection and concurrent decisions. See [local receipt](local.receipt.json) and [packed receipt](packed.receipt.json). No live approvals were touched. The renderer and temporary service exit after the test. The generated tarball was not published.

- Local package SHA-256: `59423dc59c5209c24e5d15d17fa24db0cfa430305119af1944ff32eb569e88d8`
- Server SHA-256: `0506ac2b7021385ab4935d23708d6ca3d2a7850dde5e18a51db30635cda41ac0`
- TUI SHA-256: `37505d54d0972d06050d67d6d33a184bd013ebcd1c7a03ee1ad326526fc8b671`

Frozen install, type checks, package checks, dry-run pack, extracted prompts import, native TUI and responsive TUI passed. The isolated full test suite reported 1,565 passes, 0 failures and 2 opt-in live GitHub skips. A separate native split-pane run with the 0.8.3 Memory tarball preserved both panels after toggling compact mode; neither plugin emitted layout warnings. No personal plugin installation was replaced.
