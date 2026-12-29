# Projects sidebar C · OpenCode v2.7.0

All four standalone QA runs used the same TUI build (`1bee3a05171dd23b9bc25db897cce560a18c5179c8df2d3774c4132ca773b424`), isolated Home and XDG directories, and mock providers. Host configuration stayed unchanged; the sandboxes were removed and no tracked processes survived.

| Driver | Theme | Result |
| --- | --- | --- |
| `node script/qa-tui-homerepo.mjs` | dark / light | PASS, 16 checks each · [dark](c-dark/receipt.json) / [light](c-light/receipt.json) |
| `node script/qa-tui.mjs` | light | PASS, including Recent → All flows, child ownership, navigation and paged history |
| `node script/qa-tui-responsive.mjs` | light | PASS, 17 checks including resizing, Markdown and focus restoration |

To reproduce, pass a fresh `.iolaus/evidence/project-tui/<case>` directory to each driver and set `IOLAUS_QA_THEME` to the listed theme. Raw terminal captures, the HTML comparison and receipts containing host paths stay local.
