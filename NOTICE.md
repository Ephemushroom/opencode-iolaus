# Source and modification notice

Iolaus is a modified derivative of portions of oh-my-openagent (formerly oh-my-opencode).

- Original project: https://github.com/code-yeongyu/oh-my-openagent
- Source checkout: https://github.com/Ephemushroom/oh-my-openagent
- Source commit: `598cb66580bebaf39c5ea20ee4bef6cb7a906777`
- Original license: Sustainable Use License, Version 1.0, reproduced in `LICENSE.md`.

The original authors' copyright, license, and third-party notices remain in the retained source. Some historical package manifests describe a different license; the source root license and applicable component notices are authoritative.

Iolaus changes the product identity, repository ownership and delivery process. The active edition retains prompt construction and model-family routing and replaces harness integration with a narrow OpenCode 2 adapter. Historical runtime implementations are kept solely as reference material, outside the build and package payload. Modified active files carry their source mapping in `reference/active-manifest.json` when introduced. Files ported from upstream after the snapshot (`packages/ast-grep-core/`, from `oh-my-openagent@ed0fb0601:packages/ast-grep-mcp`) record that upstream path and commit as their manifest `source`.

Reference files are byte-identical to the source commit. Historical `AGENTS.md` filenames are changed to `AGENTS.reference.md` to prevent archived development rules becoming active project instructions. `reference/manifest.json` records the path mapping and SHA-256 for every retained file.

There is no automatic upstream update mechanism. URLs here identify provenance, not synchronization endpoints.

## LobeHub Icons

Embedded model-brand PNGs are resized from `@lobehub/icons-static-png` version
`2.13.0`, https://github.com/lobehub/lobe-icons (https://icons.lobehub.com/).
Regenerate the transparent 48x48 RGBA images (Lanczos resized, optimized with
a 256-color intermediate palette) with `node script/sync-model-icons.mjs`.

MIT License

Copyright (c) 2023 LobeHub

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
