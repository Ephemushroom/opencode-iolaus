# Pixel navigation · H1

Base `a873787` on dev. Bun 1.4.5 / Node 24.20.0, macOS. Typecheck, package checks, full suite (1,320 passed, 0 failed across 68 files) and isolated import passed. See [receipt.json](receipt.json) for build hashes, driver results, isolation and cleanup. The samples use the 17 × 44 px cells measured in the two reference captures. They are not photographs of a user's terminal.

## Rendered output

![Light and dark navigation, alternating idle and hover](navigation.png)

`AllFlowsEntry` (4, `ctrl+x d`) and `HomeRepoEntry` (10, `ctrl+x h`) rendered at 37 columns. These rows are the native images from the mounted components, not CSS or text approximations. Each pair shows idle then hover. At this resolution:

- The hover surface spans rows 2–41 inclusive, with 2 px clear above and below. The 9 px corners fall back to the surrounding sidebar color.
- The two keycaps occupy x=457–586 inclusive, including the 6 px gap. Each is 28 px tall. The combined visible width is 130 px rather than the old 12-cell (204 px) strip.
- Compared the 8 RGB rows to the approved H1 Canvas captures, at the same source resolution and colors, before screen scaling. Mean absolute channel errors are recorded on a 0–255 scale. Kitty and resolved Sixel test-renderer image buffers matched; this compares input to the terminal, not a terminal's final color quantization.

![Worktrees shortcut groups in both themes](footers.png)

143-column Worktrees example: `KeyHints` image buffers at their actual renderer coordinates; native text spans are composited with the local Maple Mono Regular face for this illustration. Action labels are still terminal text. `Esc` stays at the right; arrow keys, brackets and page keys have separate backgrounds. The unbind hint is omitted because this example is not unbindable.

## Reproduction and scope

- `bun install --frozen-lockfile`, `bun run typecheck`, `bun run check:package`, `bun test`, `bun pm pack --dry-run`. Also unpacked a real tarball outside the checkout and imported `dist/prompts.js` without dependencies. No font software or runtime font installation is needed. The two `script/sync-*-glyphs.py` generators reproduced the checked-in masks with Pillow 11.3 and the local Maple Mono NF CN faces.
- Inspect the renderer assertions in `tests/fixtures/keycap-render.tsx`, `sidebar-render.tsx`, `list-chrome-render.tsx` and `run-chrome-render.tsx`. They cover protocol changes, missing and unsupported keys, compact groups, native image failure, resource lifetime, selection and click behavior.
- `IOLAUS_QA_THEME=<light|dark> node script/qa-<driver>.mjs .iolaus/evidence/<new-directory>` for `tui`, `tui-responsive`, `tui-homerepo`. Real OpenCode 2.5.1 in isolated HOME/XDG with local models and tmux checks text fallbacks, hover, shortcuts, focus, dialog transitions, filters and history. The main driver switches themes before checking navigation. Also ran `native-compat`, `dag-recover`, `subagent-batches`, `flow-communication`, `flow-steering`, `owner-rescue`, `roles`, `prompt-lanes --compact`.
- External exception: `qa-live.mjs` passed 32/33. Context7 reported “Monthly quota exceeded” in `mcps-librarian`; that check remains unverified. Server and prompt bundles are unchanged from the base. No remote MCP settings were changed.
