# Flow 效率架构设计方案：四档阶梯、按需 Review、同会话复用、增量复审与 SQLite 收据账本

> 目标仓库：`0p3nc0d3-iolaus`（分支 `iolaus/flow-efficiency`）
> 设计日期：2026-12-07
> 参考吸收：Matt Pocock `mattpocock/skills`（任务阶梯、非对称上下文压力、强边界 Review）与 `code-yeongyu/oh-my-openagent`（LIGHT/HEAVY 门禁、同会话续跑、Delta-Only 复审、`claim-receipt` 0-token 验真）

---

## 1. 问题定义与设计目标

Iolaus 现有 DAG 运行时具备持久化状态、恢复、worktree 隔离、同会话模型 fallback/rescue 和 TUI 可观测性，但在实际运行中存在两类显著 token 与时间浪费：

1. **简单任务被强制卷入 Review 流程**
   - 全部 5 个内置模板（`templates.ts`）无条件生成 `review` 节点，无 `review: false` 开关；
   - `/ultrawork` / `ulw` 与 `/start-work` 不分任务复杂度固定挂审查节点；
   - `NATIVE_ROUTING_GATE`、`iolaus-flow-section.ts` 及部分 Sisyphus 模型变体过度偏置 Flow 与 Review，且 `momus-prompt.ts` 的 `avoidWhen` 从未渲染到 Sisyphus 提示词中。
2. **上下文重复重建与全量复审浪费**
   - `Review FAIL → Fix`（`loop.ts` 的 `work1`/`work2` 与 `startwork.ts` 的 `fix`）每次冷启动新会话，丢弃原实现会话中已经读完的代码库上下文与 KV cache；
   - 复审轮次要求“重新全量审查”，容易引入新 nitpick 且重复消耗 token；
   - 缺少 0-token 确定性验真收据（`claim-receipt`），导致只能靠昂贵的 LLM reviewer 核对 worker 是否真的跑过检查。

### 设计目标（五大支柱）

| 支柱 | 核心能力 | 主要落点 |
|---|---|---|
| **P1 · 任务分级阶梯与提示词去偏置** | 建立 L0/L1/L2/L3 四档阶梯，渲染 Momus `avoidWhen`，收敛过度 Flow/Review 偏置 | `src/prompts/`, `src/omo/agents/` |
| **P2 · 模板与 `/start-work` 按需 Review** | 模板支持 `review?: false \| "judge" \| "agent"` 与 `tier?: "light" \| "heavy"`；`/start-work` 支持 `--light` / `--no-review` 与 fail-fast 空 diff 跳过 | `src/dag/templates.ts`, `src/dag/tool.ts`, `src/roles/startwork.ts`, `src/roles/register.ts` |
| **P3 · 通用同会话复用 `sessionFrom`（含切模型/切 Agent）** | 泛化 `continueFrom`，支持跨节点复用上游子会话（`switchModel` + `switchAgent` + metadata 重签 + 上下文水位安全阀），默认用于 `loop` Fix 与可选同会话 Review | `src/dag/types.ts`, `src/dag/graph.ts`, `src/dag/runner.ts`, `src/dag/controller.ts`, `src/dag/loop.ts` |
| **P4 · Delta-Only 复审与早停** | 记录轮次 git base SHA，第 2+ 轮复审只看上轮 blockers + 增量 diff；连续相同失败签名提前终止 `same_failure_signature`；精简 continuation judge 输入 | `src/dag/loop.ts`, `src/dag/controller.ts`, `src/dag/notices.ts`, `src/dag/templates.ts` |
| **P5 · SQLite `session_receipts` + 0-token `claim-receipt` 验真** | `iolaus.db` 新增 `session_receipts` 表记录 mutation/verify/command 账本；节点结算前 0-token 核对宣称与真实证据；支持 `off \| shadow \| nudge`；沉淀至 `provenance.receipt` 并投影到 TUI | `src/database.ts`, `src/options.ts`, `src/verify/`, `src/ast-grep/`, `src/dag/receipts.ts`, `src/dag/controller.ts`, `src/dag/rpc.ts`, `src/tui/` |

---

## 2. 核心架构不变量（不可破坏）

1. **Fingerprint 兼容性**：`src/dag/fingerprint.ts` 保持不包含 `title`、`fallbackModels`、`review`、`sessionFrom`、`reviewMode` 和 `definition.loop`。这保证 `amend` 节点复用、`loop` 生长对比以及 `dag_authorizations.atlas_nodes_json` 签名完全向后兼容。
2. **Token-First 执行护栏**：同会话复用必须分配全新 `execution.token` 与 `turnMessageID`，并在 `runner.ts` 中重签 `iolaus_dag_run`、`iolaus_dag_node`、`iolaus_dag_attempt`、`iolaus_execution_token`，确保 `activeChild`、`iolaus_ask`、`host-prompts`、`observe.ts` 和 `turnBoundary` 全部精确归属到当前活跃节点，绝不串台。
3. **无新命令注册**：`/start-work` 只新增 flags（`--light`、`--no-review`），不新增顶层 slash command，维持现有命令注册表与角色所有权不变。
4. **单路径结算与事务原子性**：`claim-receipt` 核对挂载在 `controller.ts` 的 `finish()` 单一路径上，结果写入 `DagResultEnvelope.provenance.receipt`，与节点结算原子提交。
5. **Reference Manifest 同步**：任何对 `reference/active-manifest.json` 追踪文件（如 `src/omo/agents/iolaus-flow-section.ts`、`src/omo/agents/dynamic-agent-core-sections.ts`）的改动，必须同步更新其 `activeSha256`，保证 `bun run check:package` 通过。

---

## 3. 详细模块设计

### 3.1 P1：四档任务阶梯与提示词去偏置

#### 四档任务阶梯定义
- **L0 · Trivial**：单文件小改动、typo、明确局部问答 → **本会话直接完成**，不创建 Flow，不委派子 agent，依赖 `src/verify/` 与一条直接命令验证。
- **L1 · Light（默认）**：已知模式、局部 bugfix、1-2 文件常规改动 → 单次 `subagent`（优先 `quick`/`deep-low`）或**无 Review 的轻量 Flow**（仅在有真实依赖/并行/worktree 需要时建 Flow），依赖 `src/verify/` + 实现者真实测试证据，不启动独立 Review agent。
- **L2 · Heavy**：新抽象、安全/鉴权、DB schema/迁移、并发/状态机、跨模块重构、或用户明确要求严格审查 → Flow / `/ultrawork`（`tier: "heavy"` / `review: "agent"`）挂按需单次 Review；若需多轮修复则走同会话 Fix + Delta 复审。
- **L3 · Spec / Multi-Repo**：Prometheus 规划的多 ticket 计划（`/start-work`）、`/team` 多分支集成 → 全部 ticket/分支完成后末尾统一 Review 一次，单次 Fix + 人工 `accept` gate。

#### 具体改动点
- `src/omo/agents/dynamic-agent-core-sections.ts`：在 `buildDelegationTable` / 新增 Momus 避坑提示中渲染 `momus` 的 `avoidWhen`（*Simple, single-task requests / trivial plans / explicit skip*），避免 Sisyphus 只看到触发词看不到禁区。
- `src/prompts/native-bindings.ts`：更新 `NATIVE_ROUTING_GATE` 与 `DELEGATION`：
  - 明确区分 L0/L1/L2/L3：能自己直接做完的不委派；独立小改动用 `subagent`；只有真实依赖边/并行汇合/恢复/人工 gate/高风险 review 时才通过 Code Mode `tools.flow.start` / `tools.flow.template` 建 Flow；
  - 去掉“不确定就建 Flow”和“因为要 review 所以默认建 Flow”的强引导，补充 `review: false` / `sessionFrom` / `claim-receipt` 契约说明。
- `src/omo/agents/iolaus-flow-section.ts`：
  - 将无 review 的普通依赖/并行 Flow 放在前面作为首要范例；
  - 增加 **Review Earning Rule**：*"Reviewers cost an extra agent run: earn them with a written plan, heavy/high-risk scope, or an explicit user request—never on trivial or light changes."*
  - 记录 `sessionFrom` 与 Delta 复审契约。
- `src/prompts/mode-dag.ts`：更新 `ultrawork` 模式指令，允许模型根据任务复杂度选择 `tier: "light"`（默认，跳过不必要 review）或 `tier: "heavy"`（带 review），用户明确要求审查或涉及高风险领域时选 `heavy`。

---

### 3.2 P2：模板与 `/start-work` 按需 Review

#### 1. `src/dag/templates.ts` & `src/dag/tool.ts`
扩展 `DagTemplateInput` 与 `tool.ts` JSON Schema：
- `review?: boolean | "judge" | "agent"`：
  - `false`：**不生成 `review` 节点，也不生成 `loop`**；若有 `gate: true`（如 `approve`/`accept`），则 gate 直接依赖 `work`/`plan`/`integrate`（无 verdict `when` 条件，直接进入人工审批）；若 `gate: false`，直接结束。
  - `true`：启用该模板默认的 review 类型（`hyperplan` 为 `"agent"`，其余为 `"judge"`）。
  - `"judge"` / `"agent"`：启用对应类型的 review（与现有 `reviewKind` 兼容；若同时传 `review: false` 与 `reviewKind`，校验拒绝冲突参数）。
- `tier?: "light" | "heavy"`（便捷档位开关，主要用于 `ultrawork` / `goal-review`）：
  - `tier: "light"` 等价于默认 `review: false`（除非调用方显式指定了 `review` 或 `reviewKind`）；
  - `tier: "heavy"` 启用 review。
  - **向后兼容策略**：
    - `ultrawork({ template: "ultrawork", task })` 不传 `tier` / `review` 时：支持 `tier: "light"` 关闭 review；为不破坏外部/已有期望，**明确设计**：
      - 当 `tier: "light"` 或 `review: false` 时，不生成 review 和 loop；
      - `ultrawork` 模板的默认值改为 **`tier: "light"`（无 review、无 loop）** 还是保留显式？
      - 根据用户需求（*“新版 ultrawork 明确规定：Reviewers cost a full extra agent run, so they are earned by a written plan or an explicit request, never by ambition. 任务分为 LIGHT（默认）和 HEAVY”*）：
        - **`ultrawork` 默认 `tier = "light"`（无 review、无 loop，保留可选 `gate`；传入 `tier: "heavy"` 或 `review: true | "judge" | "agent"` 或 `reviewKind` 时开启 review + loop）**！
        - `goal-review`、`plan-review`、`hyperplan`、`team` 名字本身含 review/重协作语义，默认保留 review，但**全部支持显式 `review: false` 关闭 review**，且允许 `iterations: 1`（单次审查，不自动循环）。
    - **`fixSessionReuse?: boolean`**（默认 `true`）：模板生成的 `loop` 默认开启 `reuseSession: true`（Fix 复用原 work 会话）。
    - **`reviewSessionMode?: "fresh" | "same-session"`**（默认 `"fresh"`）：当启用 agent review 时，允许显式选择 `"same-session"`（同会话切 agent/model 审查，下文 P3 详述）。

#### 2. `/start-work`（`src/roles/startwork.ts` & `src/roles/targets.ts` & `src/roles/register.ts`）
- 扩展 `StartWorkArgs`：新增 `light?: boolean`（`--light`）与 `noReview?: boolean`（`--no-review`）。
  - `--no-review`：完全跳过 `review-standards`、`review-spec`、`fix`，`accept` gate 直接依赖全部 ticket 节点（以及后续可选 `pr`/`ship`）。
  - `--light`：不启动双 Momus（Standards + Spec），改为**单次聚焦 Momus review**（或当 plan 仅 1 个 ticket 时直接跳过 review，仅靠 `src/verify/` + ticket 测试证据进 `accept` gate；多 ticket 时合并为 1 个紧凑 `review` 节点，输出上限 400 词 + 只报 blocker）。
  - 标准模式（未传 `--light`/`--no-review`）：保留双轴审查，但强化两个 Matt 风格边界：
    1. 明确要求每个审查节点输出 **≤400 词**、blocker 置顶、跳过 `src/verify/` 已覆盖的机械检查；
    2. 明确告知 **如果 `git diff` 与 `git status` 均无实质变更，直接输出 `VERDICT: PASS`（fail-fast）**；
    3. `fix` 节点在单 ticket plan 时可通过 `sessionFrom` 复用该 ticket 的 Atlas 会话（多 ticket 时保持独立会话，避免只带一个 ticket 的局部记忆漏掉其他 ticket）。

---

### 3.3 P3：通用同会话复用 `sessionFrom`（支持切模型、切 Agent 与水位安全阀）

#### 数据模型扩展（`src/dag/types.ts`、`src/dag/graph.ts`、`src/dag/tool.ts`）
1. `DagNodeDefinition` 新增可选字段（**不进入 `fingerprint.ts`**）：
   ```ts
   /** Reuse a settled upstream agent node's child session instead of creating a fresh session. */
   readonly sessionFrom?: string
   ```
   - `graph.ts` 校验规则：
     - 仅允许 `kind === "agent"`（或省略 kind）节点设置 `sessionFrom`；
     - `sessionFrom` 必须指向本图中一个**上游** agent 节点（满足传递 `dependsOn` 依赖，防止并发抢同一个会话）；
     - 同一时间不允许两个可并行执行的分支节点共用同一个 `sessionFrom`（校验：若节点 A 与 B 同指向同一个 `sessionFrom` 源，必须存在前后依赖顺序，否则拒绝，避免双写同一会话冲突）。
2. `DagLoop` 新增可选字段：
   ```ts
   /** Reuse the previous work/fix session for grown fix rounds instead of cold-starting a new session. Default true. */
   readonly reuseSession?: boolean
   /** Optional model override for grown fix rounds (e.g. escalate from quick/deep-low to a stronger model in-session). */
   readonly fixModel?: string
   /** Enable delta-only re-review prompts and git base SHA anchoring on round 2+. Default true. */
   readonly deltaReview?: boolean
   /** Stop early if two consecutive review rounds produce the same normalized blocker signature. Default true. */
   readonly stopOnRepeat?: boolean
   ```
3. `DagResultEnvelope.provenance` 新增可选字段：
   ```ts
   readonly sessionReusedFrom?: {
     readonly nodeID: string
     readonly sessionID: string
     readonly switchedModel?: { readonly from: string; readonly to: string }
     readonly switchedAgent?: { readonly from: string; readonly to: string }
   }
   readonly sessionReuseFallback?: "missing_source" | "context_budget_exceeded" | "host_unsupported" | "session_unavailable" | "different_directory"
   ```

#### 运行时执行流程（`src/dag/runner.ts` + `src/dag/controller.ts`）
在 `DagRunnerStart` 中将 `continueFrom` 扩展为支持两种同会话模式：
- **模式 1：`continueFrom`**（已有行为）：同一节点模型失败/救援续跑，发 `<iolaus-continuation>`。
- **模式 2：`reuseSession`**（新增）：跨节点复用上游已结算节点 `sourceRef` 的子会话：
  ```ts
  readonly reuseSession?: {
    readonly fromNodeID: string
    readonly ref: DagExecutionRef
    readonly maxContextMessages?: number   // 默认安全阀：如 80 条消息或存在 >=2 次 compaction 时降级新会话
    readonly maxContextChars?: number      // 默认安全阀：如 280_000 字符（约 ~70-90k token），防止进入 dumb zone
  }
  ```
  执行步骤（位于 `runner.ts`）：
  1. `ctx.session.wait({ sessionID })` + `ctx.session.get({ sessionID })` + `ctx.session.context({ sessionID })`；
  2. **安全阀检查**（任一不满足则安全降级为 `ctx.session.create()` 并在 provenance 记录 `sessionReuseFallback`，绝不让节点报错卡死）：
     - 宿主缺少 `switchModel` / `update`（或需要切 agent 但缺少 `switchAgent`）；
     - 源会话状态不是 `succeeded`（例如源会话被中断或损坏）；
     - 目标目录与源会话 `location.directory` 不一致（例如节点换了不同 worktree/repo）；
     - **上下文水位超限**：消息总字符数超过 `maxContextChars`（默认 240,000 chars，约 60k–80k tokens，保护 Matt 的 smart zone），或已完成 compaction 次数 ≥ 2；
  3. **按需切换 Agent 与 Model**：
     - 若 `session.agent !== input.node.agent`：调用 `ctx.session.switchAgent({ sessionID, agent })`（前置已完成 `options.admit` 权限/tier 校验）；
     - 若当前模型与 `input.node.model` 不同：调用 `ctx.session.switchModel({ sessionID, model })`；
  4. **重签 Metadata（解决所有 session 归属冲突）**：
     - 调用 `ctx.session.update({ sessionID, title: formatFlowSessionTitle(input.node, input.runName), metadata: { ...session.metadata, iolaus_dag_run: input.runID, iolaus_dag_node: input.node.id, iolaus_dag_attempt: input.attempt, iolaus_execution_token: input.identity.token } })`；
  5. **更新 `iolaus.dag.inputs` 与发送新任务 Prompt**：
     - 通过 `instructions.entry.put({ sessionID, key: INPUTS_ENTRY_KEY, value: inputs })`（超限则内联）注入本节点的新输入（例如本轮 review blockers）；
     - 在 `admit` 时通过 `ctx.session.prompt({ sessionID, id: initialMessageID(token), text: wrappedReusePrompt })` 派发，其中前置一段极短的 `<iolaus-session-reuse from="<fromNodeID>" node="<nodeID>">` 边界声明，告知模型复用已有上下文与工作区状态、只完成新节点任务；
     - `finish()` 通过 `turnBoundary` 定位 `msg_<token>`，只截取本次新 turn 之后的 assistant 回复作为本节点输出，绝不混入上一节点的旧回复。
  6. **取消去重**：`controller.ts:cancel` 按 `sessionID` 去重后再调用 `runner.cancel`，避免对共享会话重复中断。

---

### 3.4 P4：Delta-Only 复审与重复失败早停（`src/dag/loop.ts` + `src/dag/controller.ts`）

1. **Git 锚点采集**：
   - 在 `publishSettlement` 结算完成 `work`/`fix`（或首轮 `review`）时，通过只读轻量 `git rev-parse HEAD` + `git status --porcelain` 摘要（在节点工作目录内，失败静默忽略）把轻量 `gitSnapshot` 记在 `node.result.provenance.git`（`{ head?: string; dirtyHash?: string }`）。
2. **Delta-Only 复审构造（`loop.ts:growLoop`）**：
   - 当 `loop.reuseSession !== false` 时，生长出的 `fix`（`work1`/`work2`）自动设置 `sessionFrom: previousWork`（链式复用原工作会话，无需在 prompt 里塞入整份旧工作报告，只传 `{ node: settled }` 即本轮 review findings，外加可选 continuation judge 指导！大幅节省输入 token）；
   - 若 `loop.fixModel` 有配置，写入 `fix.model = loop.fixModel`（实现同会话切更强模型修复）；
   - 当 `loop.deltaReview !== false` 时，生长出的 `review1`/`review2`：
     - 输入为 `[{ node: fixID }, { node: settled }]`；
     - Prompt 明确附带 **Delta-Only Re-Review 协议**：
       - 若存在上轮锚点 SHA，给出增量范围提示；
       - 仅验证上轮 `settled` 中列出的 Blocking Defects 是否修复以及本轮新增改动是否引入新回归；
       - 明确禁止重新审查已通过区域或新增非阻塞 style nitpick 导致 `VERDICT: FAIL`。
3. **重复失败签名早停（`same_failure_signature`）**：
   - 新增纯函数 `failureSignature(payload)`：提取 review 文本中去掉末行 verdict token、空白、标点、行号噪声后的规范化 blocker 摘要哈希（若文本过短则跳过避免误判）；
   - 当 `loop.stopOnRepeat !== false` 且连续两轮 review（如 `review` 与 `review1`）均为 FAIL 且规范化签名一致时：
     - `loopExhausted` 直接返回 `stopReason: "same_failure_signature"`，`growLoop` 不再继续生长下一轮；
     - `notices.ts` 唤醒 owner，明确说明“连续两轮复审暴露完全相同的阻塞问题，已提前停止修补循环”。
4. **精简 Continuation Judge 输入**：
   - `loop.ts:168-170` 构建 judge 输入时，对每轮历史只保留紧凑摘要（或仍通过 binding 传递并在 prompt 聚焦阻断项），不再要求 judge 重新评审风格。

---

### 3.5 P5：SQLite `session_receipts` 账本与 0-token `claim-receipt` 验真

#### 1. SQLite Schema（`src/database.ts`）
新增轻量表（`CREATE TABLE IF NOT EXISTS`，完全向后兼容旧库）：
```sql
CREATE TABLE IF NOT EXISTS session_receipts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  call_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('mutation', 'verify', 'command')),
  category TEXT NOT NULL,
  summary TEXT NOT NULL,
  ok INTEGER NOT NULL,
  issue_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE(session_id, call_id, kind, category)
);
CREATE INDEX IF NOT EXISTS session_receipts_session
  ON session_receipts(session_id, id DESC);
```
并保留滚动清理（例如写入时按低频策略或打开库时清理超过 30 天的旧行）。

#### 2. 配置选项（`src/options.ts`）
在 `iolaus.json` 中新增顶级可选配置 `claimReceipt`（兼容旧配置，缺省值安全）：
```ts
claimReceipt: {
  mode: "off" | "shadow" | "nudge"   // 默认 "nudge"（对 Flow 节点生效；单节点最多退回 1 次）
  maxNudges: number                  // 默认 1（上限 2）
}
```
支持简写：`"claimReceipt": false`（等价 `"off"`）或 `"claimReceipt": "shadow" | "nudge"` 或对象 `{ "mode": "...", "maxNudges": 1 }`。

#### 3. 写入采集点（零模型成本）
新增模块 `src/dag/receipts.ts`（封装 `ReceiptStore`、命令分类器、宣称解析器、收据比对器）：
- **Mutation + Verify**：在 `src/verify/hook.ts`（`edit` / `write` / `patch` / `apply_patch`）及 `src/ast-grep/tools.ts`（`ast_grep.rewrite` 且 `apply: true` && `applied: true`）完成后，写入：
  - `kind: "mutation"`, `category: toolName`, `summary: JSON.stringify(changedPaths).slice(0, 200)`, `ok: 1`;
  - 每个 checker 完成后写入 `kind: "verify"`, `category: checker.name`, `summary: JSON.stringify(report.paths).slice(0, 200)`, `ok: checker.ok && checker.diagnostics.length === 0 ? 1 : 0`, `issue_count: checker.diagnostics.length`。
- **Shell 命令检查**：新增极轻量 `tool.hook("execute.after")` 监听 `shell`（或 `bash`），按确定性正则分类：
  - `test`：`bun test` / `npm test` / `pnpm test` / `vitest` / `jest` / `pytest` / `cargo test` / `go test` / `node --test`
  - `typecheck`：`tsc --noEmit` / `bun run typecheck` / `mypy` / `pyright` / `cargo check`
  - `build`：`bun run build` / `npm run build` / `pnpm build` / `cargo build` / `go build` / `vite build` / `check:package`
  - `lint`：`eslint` / `biome` / `ruff` / `golangci-lint` / `clippy`
  - 仅命中上述四类之一时落库（普通 `ls`/`git status`/`cat` 不落库，几乎零 IO）；退出码判断基于 `event.status === "completed"` 且结果不含非零退出标志。

#### 4. 宣称解析与比对算法（保守、防误报）
给定某节点本次执行窗口（`sessionID` + 本次 turn 启动时的 `receiptWatermark` 即起始 `id`）：
1. 查询本次执行窗口内所有 `session_receipts`；
2. 定位 `lastMutationID`（若无任何 mutation，则直接返回 `{ mutated: false, status: "clean" }`——**无编辑绝不拦**）；
3. 计算每个变更文件最新的 `verify` 诊断状态：仅当最新一次针对该文件的 `verify` 仍有 `issue_count > 0`（且之后没有同类型成功的 `command` 如 `typecheck`/`lint` 覆盖）才计为 `unresolvedVerifyIssues`；
4. 用保守正则检测节点最终回复文本是否**明确宣称通过**（同时排除否定语境如 `"did not run tests"`、`"not verified"`、`"unable to run"`、`"tests failed"`、`"未运行测试"`）：
   - `test` 宣称：如 `tests? pass(?:ed|ing)?`、`all \d+ tests? pass`、`测试(?:全部)?通过`、`单测通过`
   - `typecheck` 宣称：如 `typecheck (?:passes|passed|clean)`、`tsc --noEmit.*(?:clean|pass|0 errors)`、`类型检查通过`
   - `build` 宣称：如 `build (?:succeeds|succeeded|passes|passed|clean)`、`构建(?:成功|通过)`
   - `lint` 宣称：如 `lint(?:er|ing)? (?:passes|passed|clean)`、`0 lint errors`
5. 检查在 `lastMutationID` **之后**是否存在对应的 `ok = 1` 记录（`typecheck` 也可由无报错的 `verify:tsc` 满足；`lint` 也可由无报错的 `verify:eslint/biome/ruff` 满足）；
6. 汇总缺失项 `unverifiedClaims` 与 `unresolvedVerifyIssues`：
   - 若两者均为空 → `status: "verified"`；
   - 若不为空：
     - `mode === "shadow"` → 记录 `status: "unverified"` 至 `provenance.receipt` 并 emit `node.claim_unverified` 事件，**不阻断结算**；
     - `mode === "nudge"` 且当前节点 `claimNudges < maxNudges` 且 runner 支持同会话 nudge → **不结算**，向当前子会话发送一条短 `<iolaus-claim-receipt>` 提示（列出缺失的检查项或未消解的 verify 报错），`claimNudges + 1`，emit `node.claim_nudged`，等待子会话补跑后再重新进入 `finish()`；
     - 若已达 `maxNudges` 上限 → 记录 `status: "unverified"` 放行并透出给下游与 TUI（绝不死循环）。

#### 5. RPC & TUI 投影（`src/dag/rpc.ts`, `src/dag/register-rpc.ts`, `src/tui/view.ts`, `src/tui/dialog.tsx`）
- `DagNodeView` 新增两个极轻量可选字段：
  - `sessionReusedFrom?: string`（上游节点 ID，详情元数据卡片展示为 `Session` 行：`reused from work` + 若切了模型标注模型切换）；
  - `receipt?: { status: "verified" | "unverified" | "clean"; checksPassed: string[]; unverifiedClaims?: string[]; unresolvedVerifyIssues?: number; nudges?: number }`（详情元数据卡片展示在 `Fallbacks` 与 `Flow` 之间的一行紧凑 `Receipt` 徽章，如 `✓ test, typecheck` 或 `⚠ unverified: test`）。
- 列表页保持轻量不膨胀，仅在 `nodeDetails` 展示完整收据与复用来源。

---

## 4. 分阶段实施计划与 DAG 依赖

我们在独立工作树 `../opencode-iolaus-wt/iolaus-flow-efficiency`（分支 `iolaus/flow-efficiency`）上，通过当时的 Flow 编排接口分 4 个阶段并行/有序交付（当前 Cut X 接口为 Code Mode `tools.flow.start` / `tools.flow.template`，原生 `flow_inspect` / `flow_control`）：

1. **Stage 1（并行基础层）**：
   - `p1-prompts`：四档任务阶梯、Momus `avoidWhen` 渲染、`NATIVE_ROUTING_GATE`、`iolaus-flow-section.ts`、`mode-dag.ts` 去偏置 + 更新 `reference/active-manifest.json` 哈希 + 提示词单测；
   - `p5-db-receipts`：`src/database.ts` `session_receipts` 表、`src/options.ts` `claimReceipt` 配置、`src/dag/receipts.ts` 账本/分类器/宣称检测器、`src/verify/hook.ts` 与 `src/ast-grep/tools.ts` 采集钩子 + 单测。
2. **Stage 2（核心 DAG 运行时，依赖 Stage 1）**：
   - `p2-p3-p4-dag`：
     - `src/dag/types.ts`、`src/dag/graph.ts`、`src/dag/templates.ts`、`src/dag/tool.ts`（按需 review、`tier: "light" | "heavy"`、`sessionFrom` 校验）；
     - `src/dag/runner.ts`、`src/dag/controller.ts`、`src/dag/loop.ts`、`src/dag/notices.ts`、`src/plugin.ts`（通用 `sessionFrom` 同会话复用与切模型/切 agent + 水位兜底、Delta-Only 复审 + 重复失败早停、`finish()` 阶段 0-token `claim-receipt` 验真与 nudge、cancel 去重）；
     - `src/roles/startwork.ts`、`src/roles/targets.ts`、`src/roles/register.ts`（`--light` / `--no-review`、强边界审查 prompt、单 ticket 同会话 fix）；
     - 完整更新并新增单测（`dag-templates.test.ts`、`dag.test.ts`、`roles.test.ts`、`borrows.test.ts`、`startwork-home-repo.test.ts`、`verify.test.ts` + 新增 `tests/flow-efficiency.test.ts`）。
3. **Stage 3（TUI 投影 + 使用文档，依赖 Stage 2）**：
   - `p5-tui`：`src/dag/rpc.ts`、`src/dag/register-rpc.ts`、`src/tui/view.ts`、`src/tui/dialog.tsx` 投影 `sessionReusedFrom` 与 `receipt` 元数据行 + `tests/tui-view.test.ts` / `tests/dag-view.test.ts`；
   - `p6-docs`：编写中文+可执行范例的正式使用文档 `docs/flow-efficiency-guide.md`，并更新 `README.md` 与 `AGENTS.md`（同步架构摘要与新选项）。
4. **Stage 4（审查与全量验证 + 实机 QA，依赖 Stage 3）**：
   - `verify-and-qa`：运行 `bun run typecheck`、`bun test`、`bun run check:package`、`bun run check:reference`，编写并运行实机隔离沙箱 QA 脚本 `script/qa-flow-efficiency.mjs`（在真实 `0p3nc0d3` + mock model 中验证：LIGHT 无 review 跳过、`sessionFrom` 同会话切模型续跑与元数据重签、Delta 复审 + 相同失败签名早停、`session_receipts` 写入与 `claim-receipt` 0-token 验真 nudge），在 `.iolaus/evidence/flow-efficiency/` 留存收据；
   - `review`（Momus agent review）：核查全部 diff、单测与 QA 证据。
