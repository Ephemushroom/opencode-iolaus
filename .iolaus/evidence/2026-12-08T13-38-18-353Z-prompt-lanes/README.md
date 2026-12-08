# Visual-engineering Contract Verification

Host: OpenCode v2.4.6. Runtime: Bun v1.4.5.

## Scope

Option 1 only: lane guidance, host skill visibility/location mapping, and stale skill-example removal. No skill registration or ownership changes.

The live host skill catalog was inspected before implementation. Built-in `opencode` and `report` skills use `skill://<id>/SKILL.md`; Figma plugin skills use cached package paths containing `node_modules`; user skills use absolute `.agents/skills` and `.config/opencode/skills` paths. Manual-only skills carry `autoinvoke: false`.

Location mapping treats virtual/missing/relative paths and package `node_modules` paths as plugin skills, canonical project-contained paths as project skills, and other absolute filesystem paths as user skills. Both original and canonical paths are checked for package provenance. Arbitrary plugin transforms do not expose source ownership in `Skill.Info`; filesystem paths without recognizable package provenance are classified by location, not guessed from names or home-directory prefixes.

## Checks

- `bun install --frozen-lockfile`: passed; lockfile unchanged.
- `bun test tests/prompt-contract.test.ts tests/registration.test.ts`: 64 passed, 0 failed.
- `bun run typecheck`: passed.
- `bun run check:package`: passed, including final build.
- `bun test`: 889 passed, 0 failed, 94,389 assertions across 47 files.
- `bun pm pack --dry-run`: passed, seven published files.
- `node --check script/qa-prompt-lanes.mjs` and `git diff --check`: passed.
- `node script/qa-prompt-lanes.mjs --compact`: see `assertions.json` and `receipt.json` for live verdicts, build hash, isolated HOME/XDG cleanup and host-state preservation.

The live QA asserts delivery of the visual-engineering contract and its worker tool boundary, plus project/user skill priority and manual-only filtering using real host discovery. It uses a loopback model mock: this verifies prompt delivery, not generated UI quality or model compliance.

Build SHA-256 (`dist/index.js`): `d44e08409f644a8e3b2c7a11600fd20d6f67c3a66e3c338cb922015452832816`.
