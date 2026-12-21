# Session memory policy — paired server check

OpenCode 2.6.6, Bun 1.5.0, Node 24.20.0. Built Iolaus on `dd4becb` with the policy change and tested the unpacked `@ephemushroom/opencode-claude-mem` 0.9.0 artifact from `70fdf33`. Reproduce with `bun run check:package` in Iolaus and `bun run build` in the bridge, then from Iolaus:

```sh
for version in 17.15.2 17.16.1 17.17.0; do
  for mode in normal reverse off; do
    node script/qa-session-memory-policy.mjs "$BRIDGE" "$OFFICIAL_CACHE/$version" "$mode"
  done
done
```

`BRIDGE` is the built checkout. `OFFICIAL_CACHE` holds the verified plugin/MCP pairs from `syncOfficial`. SHA-256:

| File | Digest |
| --- | --- |
| Iolaus `dist/index.js` | `98c889cf196a0668df64cbfabc1371932b32a8157220bc6c1c57f25940f66fca` |
| Bridge `dist/server.js` | `1df30e163b1c00ebfca44a43b8840715af5ea00f8f6a625a821275f782b36c17` |
| Official 17.15.2 `opencode-plugin.mjs` | `dd9e369494f3431a05a5185cee2b8d0741de3d074e14ad940a7c59f2fdc40a5b` |
| Official 17.16.1 `opencode-plugin.mjs` | `999a34009f9b2062a48aa6691320a721a6be1b1cac45f672601a5b90e514ffb7` |
| Official 17.17.0 `opencode-plugin.mjs` | `999a34009f9b2062a48aa6691320a721a6be1b1cac45f672601a5b90e514ffb7` |

All three versions passed all three scenarios. `normal` and `reverse` each recorded 9 owner and 0 child `/api/sessions/*` POSTs. `off` recorded 9 owner and 12 child POSTs. With policy on, both native and scheduled Quick received no automatic context; Oracle received startup memory on another checkout and none when the same session became the reviewer. No child semantic priming. Every child performed the sample read. Owner prompt, observations and summary reached the mock in all nine cases.

All nine scenarios also forked the completed Quick session and verified the new top-level session received memory, recorded its own prompt and produced a summary. This separate check runs after the counts above.

Each invocation used its own HOME, XDG directories, Iolaus and memory data, real OpenCode server and loopback-only mock inference and Worker. The driver terminated and awaited its own server, closed mock connections and removed its sandbox. No production Worker or paid model used.
