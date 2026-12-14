# Source and modification notice

The Iolaus-authored optional Markdown workspace draws on [LLM Wiki](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f) and [Matt Pocock's engineering workflows](https://www.aihero.dev/skills). Its standalone CLI bundles [yaml](https://github.com/eemeli/yaml) under the following notice:

> Copyright Eemeli Aro <eemeli@gmail.com>
>
> Permission to use, copy, modify, and/or distribute this software for any purpose
> with or without fee is hereby granted, provided that the above copyright notice
> and this permission notice appear in all copies.
>
> THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
> REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
> FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
> INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS
> OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
> TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
> THIS SOFTWARE.

## Iolaus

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
| `packages/agents-core` | `src/prompts/agents/`, `src/prompts/sections/`: agent prompt builders, specialist prompts and shared sections |
| `packages/prompts-core` | `src/prompts/agents/{atlas,prometheus}/`, `src/prompts/modes/`, `src/prompts/routing/variant-resolver.ts`: bundled Markdown prompts and variant resolution |
| `packages/model-core` | `src/prompts/routing/detectors.ts`: retained model-family detectors, inlined without the workspace package |
| `packages/omo-opencode2/src/agents/sisyphus-prompt.ts` | `src/prompts/agents/sisyphus/route.ts`: adapted prompt routing |
| `oh-my-openagent@ed0fb0601:packages/ast-grep-mcp` | `packages/ast-grep-core/`: runner, pattern hints and executors without the MCP protocol layer |

These modules include Iolaus-authored modifications and additions, including the Flow prompt contract (`src/prompts/sections/iolaus-flow-section.ts`) and Opus 5.5 tuning (`src/prompts/agents/sisyphus/claude-opus-5-5.ts`). Iolaus also supplies its own native bindings, model routing, durable DAG runtime, role policies and TUI integration; the mapping does not claim byte-identical upstream copies.

The prompt-module migration removed unused Kimi/GLM agent bodies and frontmatter loading. Bundled Markdown is plain text. Model identification now recognizes shorthand `k2p5` through `k2p8` (including dotted/hyphenated forms) and `k3` aliases as Moonshot, consistently borrowing the Anthropic idiom for Sisyphus, Hephaestus, Junior and Atlas, as named Kimi models already did. Metis retains its live K2-code variant. The public `resolveVariant` matcher order and caller-supplied variant keys remain unchanged.

Atlas's default, GPT, Gemini and Opus 4.7 bodies and Ultrawork's GPT and Gemini bodies have been rewritten around native Iolaus ticket execution, Flow ownership, human gates and real-surface verification. Alongside these, Sisyphus's Gemini body has been rewritten around native Iolaus orchestration and Google's Gemini 4 guidance: internal intent classification, risk-calibrated tool use, specialist delegation and observable completion. Google-idiom models route directly to this standalone body, retiring the legacy OMO Gemini fallback overrides. Useful model-family calibration is retained; obsolete harness tools and workflow concepts are removed from live prompts rather than translated at runtime.

The A/B/C prompt modernization makes native bindings the authoritative runtime contract and the shared Flow section an authoring cookbook. Explore no longer requests public reasoning blocks; Astra Junior and Gemini Hephaestus use dedicated completion-first bodies. Hephaestus routes all Anthropic classes and other non-GPT carriers through the Claude-style worker body with accurate labels, not GPT edit guidance. Oracle and Momus share modern GPT advisory/review bodies across supported GPT generations; model effort and verbosity remain configuration, not unused prompt-selection metadata. Obsolete tool aliases, task-management wrappers and forced delegation pressure have been removed.

The GPT-6.3 Astra bodies in `src/prompts/agents/{sisyphus,hephaestus,junior}/gpt-6-3-astra.ts` are Iolaus-authored. They use the existing shared prompt components and apply [OpenAI's GPT-6.3 guidance](https://developers.openai.com/api/docs/guides/latest-model/gpt-6.3-astra#prompting-best-practices) to Iolaus roles and permissions.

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

## Capsule bitmap glyphs

`script/sync-capsule-glyphs.mjs` and the capsule SDF/vector strokes are
Iolaus-authored. The offline generator uses Python Pillow to rasterize only
`0123456789/?R`, `Flow`, and `Calls` at 64px from macOS's installed Chalkboard SE Bold
(`/System/Library/Fonts/Supplemental/ChalkboardSE.ttc`, TTC face index 2, Apple Inc.).
Digits are centered within a shared maximum advance for tabular alignment.
The generated module records the source font SHA-256 and face index and contains only compressed
8-bit alpha bitmaps and metrics, not font software or outlines. No font file,
Pillow package, or font rasterizer is shipped or required at runtime. Regeneration
requires that installed font; the checked-in atlas is the portable build input.

## Navigation and shortcut bitmap masks

The Iolaus keycap and sidebar label bitmap masks are rendered offline from
Maple Mono NF CN Regular and Medium. See `script/sync-keycap-glyphs.py` and
`script/sync-navigation-glyphs.py` for generation. The original `.ttf` files
are not bundled. The masks retain the SIL Open Font License below; this
does not change the license of the TUI code.

Copyright 2022 The Maple Mono Project Authors (https://github.com/subframe7536/maple-font)

Copyright (c) 2022, subframe7536 (https://github.com/subframe7536),
with Reserved Font Name Maple Mono.

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
https://openfontlicense.org

```text
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
```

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
