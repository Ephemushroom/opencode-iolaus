# Native Iolaus command group

OpenCode v2.7.0, Bun 1.5.0, macOS; base `a6ff08c`. Isolated HOME/XDG, loopback provider, private tmux sessions. Both runs passed and removed their sandboxes, stopped processes and closed mocks. Host configuration unchanged.

- `node script/qa-tui.mjs .iolaus/evidence/native-palette/tui-final`: unfiltered native group, shortcuts, direct Flow details / All flows / Team dashboard, cancellation and draft restoration. `06-command-palette.txt` shows the group above VCS, without the former picker.
- `node script/qa-tui-homerepo.mjs .iolaus/evidence/native-palette/home-1`: direct Projects and Worktrees selection, Worktrees shortcut and sidebar ordering.
- SHA-256 `tui.js`: `dcc6d5669beb4e6b3eac2e35db5d0ea5046e8ab3cd2f58b23678689a3f1c8784`; `index.js`: `5baafa98fc7b1912bac38058a7afe357e6fadc5e0ee16a36c3ad2e9acc63ea8f`.
