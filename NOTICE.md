# Source and modification notice

Iolaus is a modified derivative of portions of oh-my-openagent (formerly oh-my-opencode).

- Original project: https://github.com/code-yeongyu/oh-my-openagent
- Source checkout: https://github.com/Ephemushroom/oh-my-openagent
- Source commit: `598cb66580bebaf39c5ea20ee4bef6cb7a906777`
- Original license: Sustainable Use License, Version 1.0, reproduced in `LICENSE.md`.

The original authors' copyright and license remain applicable to the retained source. The source root license and applicable component notices are authoritative.

Iolaus changes the product identity, repository ownership and delivery process. The active edition retains and modifies prompt construction and model-family routing and replaces harness integration with an independently maintained OpenCode 2 adapter. The historical source snapshot is no longer distributed in this repository.

Retained-module provenance at the source commit above, except where noted:

| Upstream package | Retained module |
| --- | --- |
| `packages/agents-core` | `src/omo/agents/`: agent prompt builders and specialist prompts |
| `packages/prompts-core` | `src/omo/modes/`: mode prompts, loading and variant resolution |
| `packages/model-core` | `packages/model-core/`: model-family detectors |
| `packages/utils/src/frontmatter.ts` | `src/omo/frontmatter.ts`: frontmatter parsing |
| `packages/omo-opencode2/src/agents/sisyphus-prompt.ts` | `src/prompts/sisyphus-route.ts`: adapted prompt routing |
| `oh-my-openagent@ed0fb0601:packages/ast-grep-mcp` | `packages/ast-grep-core/`: runner, pattern hints and executors without the MCP protocol layer |

These modules include Iolaus-authored modifications and additions, including the Flow prompt contract (`src/omo/agents/iolaus-flow-section.ts`) and Opus 5.5 tuning (`src/omo/agents/sisyphus/claude-opus-5-5.ts`). Iolaus also supplies its own native bindings, model routing, durable DAG runtime, role policies and TUI integration; the mapping does not claim byte-identical upstream copies.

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

## Bundled zod

`zod` 4.1.8, https://github.com/colinhacks/zod, is bundled for schema validation.

MIT License

Copyright (c) 2025 Colin McDonnell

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

## Bundled js-yaml

`js-yaml` 4.1.1, https://github.com/nodeca/js-yaml, is currently bundled for frontmatter parsing.

(The MIT License)

Copyright (C) 2011-2015 by Vitaly Puzrin

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
