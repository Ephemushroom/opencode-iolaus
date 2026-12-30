# Projects single-row footer · OpenCode v2.7.0

TUI SHA-256 `d0dce8327dccdc4f17c205eeb7f4b8b564d5f5a40fda72bc9365ba20902c0cf1`.

- `bun test tests/tui-*.test.ts tests/icon-button.test.ts tests/pixel-capsule.test.ts`: 200 passed. Before the fix the Projects renderer found a second line (`leave`, `unfocus`, `new`, `adopt`, `close`) above the footer. The fixture checks row position, Escape alignment, label/keycap clicks and misclicks, plus the existing row-level Join/Switch flows.
- `node script/qa-tui-homerepo.mjs` with `IOLAUS_QA_THEME=light` and `dark`: [light](light2/receipt.json) and [dark](dark2/receipt.json) passed. The merged membership check is scoped to sidebar rows because the success toast also names the project.
- `node script/qa-tui.mjs` and `node script/qa-tui-responsive.mjs`: PASS. Each driver used a fresh directory below `.iolaus/evidence/projects-single-footer/`, isolated HOME/XDG state and a mock provider. The sandboxes were removed and QA processes stopped. Host configuration was unchanged.
