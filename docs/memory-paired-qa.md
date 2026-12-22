# Project memory: paired acceptance / 项目记忆联测

Use macOS, OpenCode 2.6.6, Node 24, Bun, Git and sqlite3. `BRIDGE` is the trusted, already built companion checkout (including `dist/server.js`); `OFFICIAL` is the verified cache directory ending in `17.17.0` with `opencode-plugin.mjs` and `mcp-server.cjs`. Do not load a second capture adapter. Run from Iolaus:

```sh
set -e
bun run check:package
opencode --version
shasum -a 256 dist/index.js "$BRIDGE/dist/server.js" "$OFFICIAL"/*
for mode in paired paired-reverse normal reverse off bridge-only iolaus-only \
  deny-scoped_recall deny-advanced_search deny-transcript_evidence deny-handoff_save
do
  node script/qa-session-memory-policy.mjs "$BRIDGE" "$OFFICIAL" "$mode"
done
```

The paired cases use the real server bundles and adapter with loopback inference and a scripted Worker. Temporary HOME/XDG, Git roots, linked checkout, settings and SQLite files are removed after server exit. The host answers real session forms via its API. A temporary fixture plugin simulates only the bridge's macOS dialog subprocess in that server; **no real desktop click** is tested. Output lengths count tool-result characters in model input, not tokens. Latency includes simulated user choices. The separate `off` control disables role policy and is expected to increase child capture. The `deny-*` cases instead hide one new feature via permissions, verify the other three remain discoverable, invoke the official three-step routes and compare settled node IDs, sessions and statuses. Save permission also covers ordinary manual saves.

Run the **separate real Worker contract** from the bridge checkout using the unmodified npm package roots. See `src/test-fixtures/worker-project-contract.md` there for offline provisioning. No daily Worker, real memory, credentials or paid inference are required.

```sh
(cd "$BRIDGE" && bun src/test-fixtures/worker-project-contract.ts "$WORKER_17" "$WORKER_15")
```

`WORKER_17` is `claude-mem@17.17.0`, `WORKER_15` is `15.18.3`. This second test uses isolated Workers, loopback-only inference and synthetic rows. It does not run the host or verify a desktop dialog. Do not infer branch isolation, cross-process exactly-once delivery, or permission to expose an unverified merged origin. A missing archive, unsupported version or incomplete source is a refusal, not permission to broaden the query.

两层证据互补：宿主层运行双插件和官方适配器，模拟 Worker、推理及本地弹窗；契约层运行原版 Worker 并核对临时库，不操作日用安装。`paired` 与 `paired-reverse` 只改变两个插件的加载顺序。首次选 Home/A/B，C 为未选诱饵；第二次 B 返回 503，结果应明确不完整。撤销后仅剩 Home。原文只进入模拟本地显示，交接需两项同意，重复调用复用已有 ID。计时含模拟确认，长度为模型收到的工具输出字符数，不是 token。仅保存汇总，不保存模型请求、原话、会话 ID 或临时路径。

Sample: [sanitized receipt](../.iolaus/evidence/memory-scope-and-recall/receipt.json).
