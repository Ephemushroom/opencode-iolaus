# Wiki fidelity · 2026-12-24

Base `a1282d8`, Bun 1.5.0, real OpenCode v2.6.7 with a local scripted provider. `dist/index.js` SHA-256 `647935faeda3f9d05b5186249af189ea8086733cc31a2f0d07bd0b0d909eeb21`. Run from the checkout after `bun install --frozen-lockfile`, `bun run typecheck` and `bun run check:package`. Use new evidence paths on repeat. Raw host captures remain local.

| Driver | Result |
| --- | --- |
| `node script/qa-homerepo-skill.mjs .iolaus/evidence/wiki-fidelity/host-final` | 42 passed. Explicit skill, command, raw slash and direct inline request; quoted non-request excluded. Project skill override wins. Structured source and shared rules delivered to both Wiki writers. Host files unchanged; test databases isolated, descendants stopped, provider closed and sandbox removed. |
| `node script/qa-roles.mjs .iolaus/evidence/wiki-fidelity/roles-final --visible-plans` | 52 passed, including planning and child restrictions, goal lifecycle, host isolation and cleanup. |
| `node script/qa-roles.mjs .iolaus/evidence/wiki-fidelity/roles-hidden` | 52 passed, including the same boundaries in default mode. |

The scripted provider checks delivery, not model judgment. A separate read-only writing exercise on the [synthetic case](../../../tests/fixtures/wiki-fidelity.md) retained the overflow branch, both invariants, nested YAML/JSON, counterexample and separate measures for understanding and preference. It repeated examples in prose and treated lack of implementation evidence as absence; the final instructions address these issues. No paid paired evaluation or private note is included.
