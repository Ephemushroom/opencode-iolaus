# Iolaus Flow 效率架构使用指南

本指南面向 Iolaus（OpenCode 2 插件）的日常使用者与编排者，系统介绍五个协同效率能力：**四档任务分级**、**模板与 `/ultrawork` 按需 Review**、**`/start-work` 轻重模式**、**同会话复用（`sessionFrom`）与切模型/切 Agent**、**Delta-Only 增量复审与重复失败早停**，以及 **SQLite `session_receipts` 与 0-token `claim-receipt` 验真**。

> 所有配置字段、默认值、CLI 参数、事件名与数据结构均以当前仓库实现为准；完整设计背景请参阅 [`docs/flow-efficiency-design.md`](flow-efficiency-design.md)。

---

## 1. 快速上手与四档任务分级（L0 / L1 / L2 / L3）

并非所有任务都需要开多 Agent Flow 或拉起独立审查。Iolaus 将工作分为四个阶梯，核心原则是**用满足交付可靠性的最小阶梯完成任务**：

| 档位 | 适用任务特征 | 推荐做法 | 验真方式 |
|---|---|---|---|
| **L0 · Trivial** | 错别字、单文件微调、明确局部问答 | **当前会话直接完成**，不派 `subagent`、不建 Flow | `edit`/`write`/`patch` 自动触发 `src/verify/` + 一条直接校验命令 |
| **L1 · Light（默认）** | 已知模式、局部 bugfix、1–2 个文件常规修改 | 单个原生 `subagent`（优先 `quick` / `deep-low`）；仅当存在真实依赖、并行汇聚、worktree 隔离、断点恢复或人工审批门时，才用**无 Review 的轻量 Flow**（`tier: "light"` 或 `review: false`） | 自动校验 + 实现者真实测试输出 + 0-token `claim-receipt` 核验（不加额外 reviewer） |
| **L2 · Heavy** | 新抽象设计、安全/鉴权、数据库 schema/迁移、并发/状态机、跨模块重构，或用户明确要求审查 | 使用带审查的 Flow（`tier: "heavy"` 或 `review: "agent"` / `"judge"`），配合同会话 Fix 与 Delta-Only 复审 | 独立审查节点 + 自动/命令收据 + 可选 `gate` 人工接受 |
| **L3 · Spec / Multi-Repo** | Prometheus 编写的多 ticket 计划（`/start-work`）或 `team` Flow 模板多分支并行集成（区别于 `/team` 共享看板） | 所有 ticket / 分支完成后在末尾统一审查一次 + 人工 `accept` 门禁（不按 ticket 逐个审查） | 统一审查 + `accept` gate + `claim-receipt` |

### 关键判断准则：Review Earning Rule

> **Reviewers cost an extra agent run**: 只有当任务具备书面计划、高风险/重型范围（L2/L3）或用户明确要求审查时才开启独立 Review；常规轻型修改不默认挂 Review，用户明确要求跳过时应立即遵守（`review: false` / `--no-review`）。

同时，在 Sisyphus 的委派表中也会显式提示避开 Momus 的场景（`avoidWhen`）：简单单任务请求、微不足道的计划或用户明确跳过审查时，不要强行调用 `momus`。

---

## 2. 模板与 `/ultrawork` 按需 Review

Iolaus 提供 5 个内置 DAG 模板：`ultrawork`、`goal-review`、`plan-review`、`hyperplan`、`team`。

可以直接在任务前指定档位，参数由代码解析后写入模式指令，不再依赖模型猜测：

```text
ulw heavy <task>
ulw --heavy <task>
/ulw --heavy <task>
/ultrawork --heavy <task>
ulw light <task>
ulw --light <task>
ulw --no-review <task>
```

`/ultra` 同样支持这些前置参数。`heavy` / `--heavy` 锁定重档，`light` / `--light` 锁定轻档（无额外 reviewer）；`--no-review` 显式传入 `review: false`，可与档位串联，例如 `ulw --heavy --no-review <task>`，跳过审查优先。重复档位参数以最后一个为准。参数会从传给模板的 `task` 中移除，其余任务内容保持原样。

裸词 `heavy` / `light` 仅在模式前缀后的第一个位置且后面还有非空内容时作为档位；`ulw heavy`、`ulw fix heavy query` 不会误删任务词。未指定参数时保持原有风险分类规则，**light 仍为默认档位**。

### 2.1 各模板默认行为对比

| 模板 | 默认 `tier` | 默认是否生成 `review` | 默认 `reviewKind` | 支持 `review: false` | 支持 `iterations: 1` |
|---|---|---|---|---|---|
| `ultrawork` | **`"light"`** | **否**（无 `review` 与 `loop`） | `"judge"`（开启审查时） | 是 | 是（开启审查时） |
| `goal-review` | `"heavy"` | 是 | `"judge"` | 是 | 是 |
| `plan-review` | `"heavy"` | 是 | `"judge"` | 是 | 是 |
| `hyperplan` | `"heavy"` | 是 | `"agent"` | 是 | 否（无 loop） |
| `team` | `"heavy"` | 是 | `"judge"` | 是 | 否（无 loop） |

> **说明**：`ultrawork` 默认以轻量模式运行——执行 `work` 后若 `gate` 为 `true`（默认），直接进入 `accept` 人工审批门，**不启动额外 reviewer**。只有显式传入 `tier: "heavy"`、`review: true`、`review: "judge" | "agent"` 或 `reviewKind` 时，才会生成 `review` 与修复 `loop`。

### 2.2 `template` 关键参数说明

在 Code Mode 中调用 `tools.flow.template({...})`，直接传入以下参数（不再嵌套 `action` / `template` 对象）。默认启动 Flow；`dryRun: true` 仅返回展开后的 `definition`，可修改后交给 `tools.flow.start(definition)`：

- `tier`: `"light" | "heavy"`
  - `ultrawork` 默认 `"light"`；其他 4 个模板默认 `"heavy"`。
  - 传入 `"light"` 时默认关闭审查（除非同时显式传了 `review` 或 `reviewKind`）。
- `review`: `boolean | "judge" | "agent"`
  - `false`：**不生成 `review` 节点与 `loop`**；若 `gate !== false`，审批门直接依赖 `work`/`plan`/`integrate`（无 `when` verdict 条件，提示语变为 `"is ready for approval"`）。
  - `true`：启用审查。上表为常规任务默认值；并发、恢复、状态、安全和明确独立审查默认 `"agent"` 新会话。详见 [Review 2.0](review-v2.md)。
  - `"judge"`：单次纯文本模型调用（无会话、无工具），适合仅需审阅上游报告文本的场景。
  - `"agent"`：启动带工具的子会话审查（可真实读取文件、看 diff、跑检查命令）。
  - **冲突校验**：`review: false` 不能与 `reviewKind` 同时传入；字符串形式的 `review` 若与 `reviewKind` 不一致也会报错拒绝。
- `reviewKind`: `"judge" | "agent"`（保留参数，等价于指定审查节点形态）。
- `iterations`: `1 | 2 | 3`（默认 `3`，仅适用于 `ultrawork`、`goal-review`、`plan-review`）。
  - 设为 `1` 时只做 1 轮审查，**关闭自动修复循环**（即使审查返回 `VERDICT: FAIL` 也不会生长 `fix1`/`review1`）。
- `fixSessionReuse`: `boolean`（默认 `true`）。循环中生成的 `fix` 回合是否通过 `sessionFrom` 复用前一轮工作会话。
- `reviewSessionMode`: `"fresh" | "same-session"`。普通任务默认复用，高风险默认 `"fresh"`（`sessionFrom: false`）。显式选项优先。judge 无会话，不受此参数影响。
- `gate`: `boolean`（默认 `true`）。设为 `false` 可去掉人类审批门。

### 2.3 Cut X 工具分层与完整示例

Code Mode 的 `tools.flow.start`、`tools.flow.template`、`tools.flow.amend` 是 pinned 构图工具；`tools.flow.snapshot`、`tools.flow.node` 是非 pinned、只读批量查询工具。原生 `flow_inspect({run_id, node_id?, wait?, verbose?})` 默认返回摘要，`node_id` 读取完整节点，`verbose: true` 读取完整快照；`wait: true` 阻塞到终态，不能与 `node_id` 同用，也不应在需要处理 gate/问题时等待。原生 `flow_control` 的 `action` 为 `reply`、`approve`、`reject`、`steer`、`retry`、`cancel`、`resume`。七个工具共用权限 `"iolaus_flow"`，旧同名工具没有注册或别名。

`src/dag/compile.ts` 编译结构化 DSL：`stages` 顺序执行，阶段内数组并行；未显式指定 `after` / `dependsOn` 的后续阶段自动依赖前一阶段并绑定其结果（gate 不自动绑定）。`after` 添加依赖和结果绑定，显式 `inputs` 覆盖自动绑定，`inputs: false` 关闭自动绑定。原始 `nodes` + `loop` 保留为自定义 `when` 分支的出口；`stages` 与 `nodes` 二选一。

#### 示例 A：轻量无审查的自定义依赖与并行 Flow（推荐 L1 复杂协调场景）

先并行跑两个只读检索节点，再汇聚到单个实现节点，由实现节点自行跑验证并凭借 `claim-receipt` 验真，无需任何 reviewer：

```javascript
await tools.flow.start({
  name: "update settings validation",
  stages: [
    [
      {id: "read", agent: "explore", prompt: "Map the existing validation pattern in src/settings."},
      {id: "tests", agent: "explore", prompt: "Map settings test fixtures and how to run them."}
    ],
    {id: "implement", agent: "deep-low", prompt: "Apply the requested settings validation using the existing pattern. Run the typechecker and tests, and report concrete verification output."}
  ]
})
```

#### 示例 B：`/ultrawork` 显式开启 Heavy Agent 审查

需要保证独立检查时，显式使用 `tier: "heavy"`、`review: "agent"` 和 `reviewSessionMode: "fresh"`，不依赖风险词识别：

```javascript
await tools.flow.template({
  template: "ultrawork",
  name: "auth-token-rotation",
  task: "Implement JWT refresh token rotation with revocation list and integration tests.",
  tier: "heavy",
  review: "agent",
  iterations: 3,
  gate: true
})
```

自定义结构化 Flow 可使用 `review: {mode: "agent", maxRounds: 3}` 与 `gate: "Accept the verified change?"` 简写；默认 agent 审查，`mode: "judge"` 仅审阅文本，`session: "fresh"` 禁用 agent 审查的上下文复用。并行末阶段需要 `review.target` 指定多轮修复目标；`maxRounds: 1` 关闭修复循环。简写 `review` 不可与原始 `loop` 混用。

#### 示例 C：关闭其他模板的自动审查或自动循环

对已经自行验证充分的任务，关闭 `goal-review` 的审查直接进入审批门：

```javascript
await tools.flow.template({
  template: "goal-review",
  task: "Refactor internal helper naming in src/utils/format.ts and run bun test.",
  review: false,
  gate: true
})
```

或者仅保留**单次审查**（不进入自动修补循环）：

```javascript
await tools.flow.template({
  template: "goal-review",
  task: "Audit cache eviction edge cases.",
  review: "agent",
  iterations: 1
})
```

---

## 3. `/start-work` 轻重模式选择

`/start-work` 用于编译并执行 Prometheus 写好的 `.iolaus/plans/<plan>/` 计划，完整命令格式为：

```text
/start-work [plan] [--worktree [path]] [--parallel] [--light] [--no-review] [--make-pr] [--ship]
```

> `--light` 与 `--no-review` 均为 `/start-work` 的选项开关，未注册新的 slash 命令。

### 三种模式行为对比

| 模式 | 1 个 Ticket 的计划 | 多个 Ticket 的计划 | `fix` 节点会话策略 |
|---|---|---|---|
| **标准模式**（默认） | `t01` → 并行 `review-standards` + `review-spec` → 条件 `fix` → `accept` | `t01..tN`（按 `Blocked by` 串联/跨仓 `--parallel`）→ 并行 `review-standards` + `review-spec` → 条件 `fix` → `accept` | 单 ticket 时 `fix` 自动设置 `sessionFrom: t01` 复用原会话；多 ticket 时 `fix` 使用独立新会话 |
| **`--light`** | **跳过独立审查与 `fix`**，`t01` 完成后直接进入 `accept`（依赖自动校验与 `claim-receipt`） | 合并为**单节点 `review`**（Momus 同时审查 Standards 与 Spec）→ 条件 `fix` → `accept` | 单 ticket 无 `fix`；多 ticket 时 `fix` 使用独立新会话 |
| **`--no-review`** | **完全跳过审查与 `fix`**，`t01` 完成后直接进入 `accept` | **完全跳过审查与 `fix`**，全部 ticket 完成后直接进入 `accept` | 无 `fix` 节点 |

### 常见用法

```text
# 简单单工单或已充分自测的计划：跳过冗余审查
/start-work fix-typo-plan --light

# 多工单中等复杂度计划：合并为单次紧凑审查（节省一次 Momus 调用）
/start-work api-cleanup --light --worktree

# 明确不需要独立 AI 审查（仍保留 ticket 校验、claim-receipt 与人工 accept 门，可正常接 PR/Ship）
/start-work quick-patch --no-review --make-pr
```

此外，标准模式与 `--light` 下的审查节点均附加了强边界约束：
- 输出上限 **400 词**，阻断缺陷置顶；
- 跳过已由类型检查器/linter 覆盖的机械规则；
- **Fail-Fast 空 Diff 跳过**：若 `git diff` 与 `git status` 显示无实质代码变更，直接输出 `VERDICT: PASS`。

---

## 4. 同会话复用（`sessionFrom`）与同 Session 切模型 / 切 Agent

传统 DAG 每次节点执行都会冷启动新会话，导致修补节点（`fix`）必须重新读取文件和重建上下文。Iolaus 基于宿主原生的 `session.switchModel`、`session.switchAgent`、`session.update` 与跨目录 `session.move`，提供受护栏保护的跨节点同会话复用能力。

### 4.1 Loop `fix` 自动复用与 `fixModel` 升级

在 `plan-review`、`goal-review`、`ultrawork` 模板以及自定义 `definition.loop` 中：

- **`loop.reuseSession`**（默认 `true`，在模板中由 `fixSessionReuse` 控制，默认也为 `true`）：
  当第 1 轮 `review` 返回 `VERDICT: FAIL` 后，调度器生长出的修复节点（如 `work1` / `fix1`）会自动携带 `sessionFrom` 指向前一轮工作节点。未发生 completed compaction 时，仅省略该源节点的整份 payload 绑定；保留字段绑定、其他节点的结果及审查缺陷。已压缩过则保留所有绑定。设为 `false` 时修复节点不继承旧执行器的 `sessionFrom`。
- **`loop.fixModel`**（可选，格式 `"provider/model[#variant]"`）：
  指定修复轮次使用的模型。例如平时用快速/低成本模型写初稿，一旦触发审查失败，可在**不丢失原会话代码上下文**的前提下，直接在原会话里切换升级到更强模型修复：

```javascript
await tools.flow.start({
    "name": "implement with escalation fix",
    "nodes": [
      {
        "id": "work",
        "agent": "deep-low",
        "prompt": "Implement the parser change and run tests."
      },
      {
        "id": "review",
        "kind": "judge",
        "agent": "momus",
        "dependsOn": ["work"],
        "inputs": [{ "node": "work" }],
        "prompt": "Review the implementation report. End with VERDICT: PASS or VERDICT: FAIL."
      }
    ],
    "loop": {
      "review": "review",
      "fix": "work",
      "reuseSession": true,
      "fixModel": "anthropic/claude-opus-5-5#max",
      "deltaReview": true,
      "stopOnRepeat": true,
      "executorPrompt": "Round {round}: fix every blocking defect cited in the review and re-run affected tests.",
      "reviewerPrompt": "Round {round}: check the fixes against the prior blockers. End with VERDICT: PASS or VERDICT: FAIL.",
      "failIncludes": "VERDICT: FAIL",
      "passIncludes": "VERDICT: PASS",
      "maxRounds": 3
    }
})
```

### 4.2 自定义 DAG 使用 `sessionFrom` 与 `reviewSessionMode: "same-session"`

在任意自定义 DAG 中，`agent` 节点可显式设置 `sessionFrom: "<upstream-node-id>"`：

`review: true` 或 `loop.review` 指定的 agent 审查节点已默认推断上游会话：loop 优先选 `loop.fix`，否则选唯一的最大直接 agent 依赖。例如 `A -> B` 且审查依赖 `[A, B]` 时选 B，与数组顺序无关；不可比较的并行 fan-in 保持新会话。冲突的推断边全部取消，显式字符串边优先且仍须满足图校验。节点名称或下游 verdict 条件本身不会触发推断。设置 `sessionFrom: false` 可显式禁用，后续审查轮次也保持 fresh。标准 `/start-work` 的双轴审查保持独立；`--light` 合并审查可复用单链的末端 ticket。

```javascript
await tools.flow.start({
    "name": "implement then same-session audit",
    "nodes": [
      {
        "id": "impl",
        "title": "Implement feature",
        "agent": "deep-low",
        "prompt": "Implement feature X and run tests."
      },
      {
        "id": "audit",
        "title": "Same-session review",
        "agent": "momus",
        "review": true,
        "dependsOn": ["impl"],
        "sessionFrom": "impl",
        "inputs": [{ "node": "impl" }],
        "prompt": "Inspect the changes you just made in this workspace, run verification, and end with VERDICT: PASS or VERDICT: FAIL."
      }
    ]
})
```

若使用内置模板且开启了 `"agent"` 审查，也可直接设置 `reviewSessionMode: "same-session"`：

```javascript
await tools.flow.template({
  template: "goal-review",
  task: "Refactor retry backoff in src/client.ts",
  review: "agent",
  reviewSessionMode: "same-session"
})
```

**图校验规则（`validateDefinition` 强制检查）**：
1. 只有 `kind: "agent"`（或省略 `kind`）节点可以设置 `sessionFrom`；`judge` 与 `gate` 不允许。
2. `sessionFrom` 指定的源节点必须是同图中的 `agent` 节点，且必须通过 `dependsOn` 位于当前节点的上游。
3. **禁止并发共享同一根会话**：若多个节点沿 `sessionFrom` 链路追溯到同一个根源会话，它们之间必须存在显式的 `dependsOn` 先后顺序，否则创建直接被拒绝。

### 4.3 适用边界：何时复用 vs 何时新开（`"fresh"`）

- **适合 `same-session` / `sessionFrom`**：
  - `Review FAIL → Fix` 连续修补（实现者已读完相关文件，直接按 blocker 修改）；
  - `/start-work` 单 ticket 的 `fix` 回合（已默认自动开启）；
   - 短上下文内的顺承检查，包括经过准入校验的跨目录后续任务。
- **建议保持 `"fresh"`（不复用）**：
  - 长对话后上下文已逼近臃肿区，或已有多次压缩；
   - 需要完全独立、不受“实现者自证偏见”影响的严格审计：显式使用 `reviewSessionMode: "fresh"` 或 `sessionFrom: false`，heavy 本身不会禁用复用；
   - 启用了独立 `worktree: true` 的目标，或处于并行分支上。

跨目录时，宿主通过 `session.move({ sessionID, directory })` 移动同一个会话，提示明确说明新工作目录。`work@A -> review@Home -> fix@A` 可保持同一 session ID，`movedDirectory` 记录每次实际的前后路径。team 审查应检查 integrate 报告中的集成分支/worktree，不假设项目根目录有未提交修改。

### 4.4 安全阀自动降级与 Provenance 字段解读

在节点首次启动（`attempt === 1`）尝试复用时，`runner.ts` 会先做安全检查。**变更宿主会话之前**检查失败会降级为新建会话；一旦持久化交接进入 `mutated` 阶段，任何失败均不可自动重试，不会再创建第二个会话。恢复只报告交接中断，不重放 move 或 prompt。可能触发的 `sessionReuseFallback` 原因包括：

| `sessionReuseFallback` 值 | 触发原因 |
|---|---|
| `"context_budget_exceeded"` | 源会话超过 token 预算、**消息数 > 120** 或**已完成 compaction 次数 ≥ 2**；无 token 统计时使用剥离后的 **480,000 字符**预算 |
| `"different_directory"` | 源会话 cwd 相对执行记录发生手动漂移、目标目录无效，或跨目录目标设置了 `worktree: true`；合法跨目录本身不再降级 |
| `"session_unavailable"` | 源会话无法结算/读取、未成功结束、身份或权限基线不匹配、旧记录缺少跨目录身份，或 planning/ticket 角色不能安全共享 |
| `"host_unsupported"` | 宿主缺少 `session.switchModel` / `session.update`、需要的 `switchAgent` 或跨目录需要的 `session.move` |
| `"missing_source"` | 源节点未实际产出可用会话（例如上游节点被条件 `skipped`） |

Token 预算读取最后一条带 `tokens` 的 assistant 消息，计算 `input + cache.read + cache.write`，按**目标模型** `limit.context` 设置 `min(floor(limit.context * 0.5), 240_000)`。200K / 400K / 1M 窗口分别允许 100K / 200K / 240K tokens；模型查询不可用时按 200K 窗口处理。有效 token 统计优先于 JSON 大小，不会被加密 reasoning 或 JSON 键开销误伤。无 token 统计时剥离 `native`、`providerMetadata` 和空/加密 reasoning 再测字符数。Runner 调用方可覆盖 `maxContextTokens`、`maxContextMessages`、`maxContextChars`；显式字符上限即使有 token 统计也生效，这些不是 Flow schema 配置字段。

你可以通过原生 `flow_inspect({run_id, node_id})` 或 `flow_inspect({run_id, verbose: true})` 在节点结果的 `result.provenance` 中查看：
- 复用成功时：
  - 事件：`node.session_reused`
  - 字段：`provenance.sessionReusedFrom`：
    ```json
    {
      "nodeID": "work",
      "sessionID": "ses_...",
      "switchedAgent": { "from": "deep-low", "to": "momus" },
      "switchedModel": { "from": "openai/gpt-6-luna-fast", "to": "anthropic/claude-opus-5-5#max" }
    }
    ```
- 降级新建时：
  - 事件：`node.session_reuse_fallback`
  - 字段：`provenance.sessionReuseFallback`（上述 5 个枚举值之一）。

此外，Iolaus 在复用同一会话前会重新签发全新的 `iolaus_execution_token`、`iolaus_dag_node`、`iolaus_dag_attempt` 与 `turnMessageID`，通过 `turnBoundary` 精确切分本节点回复，不会把上一节点的回答混入当前节点输出；若运行被取消，`controller.cancel` 也会按 `sessionID` 去重中断。

交接持久化为 `runtime.handoff`（reserved / mutated），过渡期间旧、新 token 的工具调用都会被阻止。跨目录前移除源目录专属的 plan 授权，移动后安装目标权限并校验目录、agent、模型和 token；未知用户权限不会被覆盖。planning 角色不能泄漏给普通 worker，ticket 角色须属于同一个授权计划。amend 会重新计算推断边；有效源节点变化使审查结果及其下游失效，Atlas 还校验完整复用链。TUI Session 行与 RPC provenance 显示 `movedDirectory: { from, to }`。

---

## 5. Delta-Only 复审与重复失败早停

在允许修复循环（`definition.loop`）的工作流中，Iolaus 在第 2 轮及以后自动启用两项降噪防死循环机制：

### 5.1 Delta-Only 增量复审（`loop.deltaReview`，默认 `true`）

1. **Git 锚点采集**：每当 `agent` 节点结算时，`controller` 会在其工作目录读取轻量只读快照（`git rev-parse HEAD` 与 `git status --porcelain` 的 16 位 SHA-256 哈希 `dirtyHash`），记入 `result.provenance.git`。
2. **第 2+ 轮复审注入**：当 `loop.deltaReview !== false` 时，生长出的 `review1` / `review2` 节点会自动追加 `Delta-Only Re-Review` 协议：
   - 若上轮存在 `provenance.git`，提示 `Previous review HEAD: <head>`（建议检查 `git diff <head>` 与当前未提交改动）及 `Previous working-tree status hash: <dirtyHash>`；
   - 明确要求复审者**只核对上轮阻断缺陷是否已修复、以及新增量改动是否引入回归**；
   - 明确禁止重新全量审查已通过区域，或用新的非阻塞风格 nitpick 再次打出 `VERDICT: FAIL`。

### 5.2 连续相同失败签名早停（`loop.stopOnRepeat`，默认 `true`）

- 当 `loop.stopOnRepeat !== false` 时，调度器会在每次复审 `VERDICT: FAIL` 后提取 `failureSignature`：移除末尾 `VERDICT: PASS/FAIL` 行、行号/列号（如 `:12:3`、`line 10`、`#L12`）、标点与多余空白并统一小写（规范化去空格长度需 ≥ 16 字符，过短文本不参与判定以避免误杀）。
- 如果**连续两轮审查**（如 `review` 与 `review1`）得出**完全相同的规范化阻断签名**：
  - 不再生长下一轮修复，也不再浪费一次 continuation judge 调用；
  - `loopExhausted` 直接返回 `stopReason: "same_failure_signature"`，依次发出 `loop.exhausted` 与 `run.failed` 事件；
  - 唤醒 owner 会话，提示连续两轮复审暴露了相同阻断问题，**要求停止盲目修补，并与用户一起诊断根本原因或调整方案**。
  - 注意：在此状态下调用不带 `node_id` 的整轮 `retry` 会被拒绝（提示先重思方案或指定具体 `node_id` 重试）。

### 5.3 第 2 轮后的 Continuation Judge

若第 2 轮复审仍返回 `VERDICT: FAIL` 且未触发重复签名早停、同时 `maxRounds` 为 3：
- 调度器会插入一个轻量的纯文本 `kind: "judge"` 节点（`<review>-judge`），汇总第 1–2 轮的工作与审查历史，判断第 3 轮能否干净收敛；
- 只有最后一行非空文本精确为 `DECISION: CONTINUE` 才放行第 3 轮；出现 `DECISION: STOP`（`STOP` 优先级高于 `CONTINUE`）或缺失/歧义输出均按 fail-closed 立即终止（`stopReason: "judge_stopped"`）。

---

## 6. SQLite `session_receipts` 与 0-token `claim-receipt` 验真

仅靠 LLM 口头汇报“tests passed”很容易出现漏跑或误报。Iolaus 在共享数据库 `IOLAUS_HOME/iolaus.db` 中内置了 **0-token 确定性收据账本**，零模型成本记录工具侧真实执行事实，并在节点结算前自动核对。

### 6.1 配置项（`IOLAUS_HOME/iolaus.json`）

顶级配置键为 `claimReceipt`（不配置时默认开启 `nudge` 模式，最多退回 1 次）：

```json
{
  "claimReceipt": {
    "mode": "nudge",
    "maxNudges": 1
  }
}
```

- `mode`: `"nudge" | "shadow" | "off"`（默认 `"nudge"`）
  - `"nudge"`：发现存在文件改动且“宣称检查通过但无对应通过收据”或“仍有未消解的 `verify` 报错”时，暂停结算，向子会话追加一条简短的 `<iolaus-claim-receipt>` 提示，让其补跑检查或修正表述；
  - `"shadow"`：仅做比对与记录（写入 `provenance.receipt` 并发出 `node.claim_unverified` 事件），**不打断也不退回结算**；适合只想静默观测的场景；
  - `"off"`：完全关闭收据写入钩子与结算验真。
- `maxNudges`: `1 | 2`（默认 `1`，仅允许整数 `1` 或 `2`）。达到上限后即使仍未验证，也会带着 `status: "unverified"` 放行结算，绝不死循环。
- **简写形式**（`src/options.ts` 支持）：
  - `"claimReceipt": false`（等价于 `mode: "off"`）
  - `"claimReceipt": "nudge"` / `"shadow"` / `"off"`（等价于 `maxNudges: 1`）

### 6.2 工作原理

1. **三类零成本采集钩子**：
   - `mutation`：由 `src/verify/hook.ts` 在原生 `edit`、`write`、`patch` 或兼容 `apply_patch` 成功后记录变更路径。AST 预览和拒写不产生变更或校验收据。旧脚本应去掉 `apply: true`；若预览截断，缩小范围后重新查询。核实目标工作树并重读最新文件，再单独使用获准的原生编辑器；没有可用编辑器时报告限制。降级到旧版本会重新开放 AST 写入。
   - `verify`：紧随修改工具后由 `src/verify/` 的自动检查器（如 `tsc`、`biome`、`eslint`、`ruff`、`cargo check`、`go vet` 等）写入，记录 `ok` 与 `issue_count`；
   - `command`：由轻量 `tool.hook("execute.after")` 监听 `shell` / `bash` 工具写入。仅当命令为**单条检查命令**（跳过包含 `;`、`&`、`|`、换行、反引号、`$(` 的串接命令，以及 `--help`/`--version`/`--dry-run`/`--listTests` 等参数）且命中以下 4 类之一时才落库，几乎零 IO 开销：
     - `test`：`bun test`、`npm test`、`pnpm test`、`yarn test`、`vitest`、`jest`、`pytest`、`python -m pytest`、`cargo test`、`go test`、`node --test`
     - `typecheck`：`tsc --noEmit`、`bun/npm/pnpm/yarn run typecheck`、`typecheck`、`mypy`、`pyright`、`cargo check`
     - `build`：`bun/npm/pnpm/yarn run build` / `check:package`、`cargo build`、`go build`、`vite build`
     - `lint`：`eslint`、`biome lint/check`、`ruff check`、`cargo clippy`、`golangci-lint`、`clippy`、`lint`
2. **水位线隔离（`receiptWatermark`）**：
   - 节点启动时记录当前会话的最大收据 ID 作为 `receiptWatermark`（同会话模型失败续跑 `continueFrom` 保留原水位线；跨节点 `sessionFrom` 复用则重新截取新水位线）。结算时只核查该水位线之后的记录，因此同一会话的前序节点不会污染当前节点。
3. **无编辑绝不拦截**：
   - 若本次执行窗口内没有 `mutation` 记录，直接得出 `status: "clean"` 并立即结算。
4. **保守宣称检测与核对**：
   - 使用保守正则检测最终回复文本是否**明确宣称**了 `test`/`typecheck`/`build`/`lint` 通过（已自动过滤 `"not run"`、`"failed"`、`"skipped"`、`"未运行"`、`"无法"`、问句等否定/免责语境）；
   - 同时检查是否存在最新一次 `verify` 仍带 `issue_count > 0`（且之后没有同类成功的 `command` 收据覆盖）的 `unresolvedVerifyIssues`；
   - 文件级 `verify` 只有在**最后一次 `mutation` 之后**，同类成功检查的路径合起来覆盖本窗口全部变更路径，才支撑该类通过声明。删除、移动源、未识别的外部根或截断的路径列表可能留下缺口；需要时实际运行相应项目检查，取得同类 `command` 收据。截断摘要即使前缀相同也不能相互抵消失败。
   - 所有宣称均有**最后一次 `mutation` 之后**的对应成功收据支撑，且无未消解的 `verify` 问题 → `status: "verified"`；否则判定 `status: "unverified"`。这不是对未声明检查的保证。

### 6.3 如何查看收据与复用记录

#### 方式 1：通过原生 `flow_inspect` 查看完整 Provenance

调用 `flow_inspect({run_id, node_id})`（或 `flow_inspect({run_id, verbose: true})`）读取节点的 `result.provenance`；Code Mode 批量读取可使用 `tools.flow.node` / `tools.flow.snapshot`：

```json
{
  "provenance": {
    "agent": "deep-low",
    "model": "openai/gpt-6-luna-fast",
    "sessionReusedFrom": {
      "nodeID": "work",
      "sessionID": "ses_abc123",
      "switchedModel": { "from": "openai/gpt-6-luna-fast", "to": "anthropic/claude-opus-5-5#max" }
    },
    "git": {
      "head": "a1b2c3d4...",
      "dirtyHash": "9f8e7d6c5b4a3210"
    },
    "receipt": {
      "status": "verified",
      "mutatedFiles": ["/path/to/src/app.ts"],
      "checksPassed": ["typecheck", "test"],
      "nudges": 1
    }
  }
}
```

如果经过一次退回仍未补全证据，`receipt` 中会明确列出 `unverifiedClaims` 与 `unresolvedVerifyIssues`（且触发 `node.claim_unverified` 事件）。

#### 方式 2：TUI 详情面板与交互限制说明

Flow TUI（`<leader>d` 或侧边栏点击节点）的详情卡片中，`Status` 保留完整 provider/model；统一的 `Fallback` 行按顺序展示带删除线的失败模型、当前模型（运行中 ▶ / 完成 ✓，owner rescue 标记 `(rescue)`）、待尝试模型，以箭头连接。仅配置 fallback 而未失败的首跑隐藏此行；新 attempt 开始时清除上一轮错误。`Session` 显示 `reused from <node>` 及 agent/model 切换，或 `fresh (<reason>)` 说明复用降级原因。`Receipt` 展示校验摘要；`Dir`、`Flow` 关系和 `Result` / `Task` Markdown 保持原有展示。完整 provenance 仍可通过 `flow_inspect` 或 SQLite 查询核对。

#### 方式 3：直接查询 SQLite `iolaus.db`

所有收据均持久化在 `IOLAUS_HOME/iolaus.db`（默认 `~/.iolaus/iolaus.db`）的 `session_receipts` 表中（表会在打开数据库时自动清理 30 天前的旧记录）：

```bash
# 查看最近 20 条工具收据（含 mutation / verify / command）
sqlite3 ~/.iolaus/iolaus.db "
SELECT id, session_id, kind, category, ok, issue_count, summary, datetime(created_at/1000, 'unixepoch', 'localtime') AS at
FROM session_receipts
ORDER BY id DESC
LIMIT 20;
"

# 查看某个 Flow 节点的完整 provenance（含 receipt、sessionReusedFrom、git）
sqlite3 ~/.iolaus/iolaus.db "
SELECT node_id, status, json_extract(result_json, '$.provenance') AS provenance
FROM dag_nodes
WHERE run_id = '<run_id>';
"
```

---

## 7. 常见问题与推荐配置模板

### 常见问题（FAQ）

**Q1：升级后 `/ultrawork` 默认不走 Momus Review 了，我想对某个重要任务强制做严格审查怎么办？**
- 在 Code Mode `tools.flow.template` 中传 `"tier": "heavy"`（或直接传 `"review": "agent"`）；
- 通过 `ulw heavy <task>` 或 `/ultrawork --heavy <task>` 可显式锁定 `tier: "heavy"`；具体参数见第 2 节。

**Q2：为什么我跑了 `bun run typecheck && bun test`，却没有在 `session_receipts` 里看到 `typecheck` 和 `test` 收据？**
- 为避免复杂 shell 管道/串接导致误判部分失败命令为“成功”，`classifyShellCommand` 仅对**单条无串接命令**分类（包含 `;`、`&`、`|`、换行、反引号或 `$(` 会返回不记录）。请让 worker 分别执行独立的检查命令（例如先 `bun run typecheck`，再 `bun test`），或在回复中明确如实说明实际运行情况。

**Q3：`sessionFrom` 会不会因为复用导致上下文爆炸或把两个并发节点写乱？**
- 图校验阶段禁止多个可并行分支指向同一根会话；运行时按第 4.4 节的目标窗口 token 预算、120 条消息与 2 次压缩护栏检查，缺少 token 统计时才使用剥离字符预算，超限后自动降级新会话。详情 `Session` 行会显示降级原因。

**Q4：出现 `same_failure_signature` 早停后，为什么直接执行 `retry` 失败？**
- 当连续两轮审查报出完全相同的阻断缺陷签名时，Iolaus 判定继续自动修补无法收敛，因此拒绝无参数的整轮 `retry`。请先查看最后两轮 `review` 节点的输出并与用户重新确认方案，随后再指定具体的 `node_id` 重试或启动新的 Flow。

### 开箱即用的 `IOLAUS_HOME/iolaus.json` 推荐模板

以下配置仅包含 `src/options.ts` 与 `src/models.ts` 严格校验支持的字段，可直接作为 `~/.iolaus/iolaus.json` 起步模板（请将模型 ID 替换为你实际配置的提供商/模型）：

```json
{
  "models": {
    "agents": {
      "sisyphus": "anthropic/claude-opus-5-5#max",
      "hephaestus": "openai/gpt-5.6-sol#high",
      "prometheus": "anthropic/claude-opus-5-5#high",
      "atlas": "openai/gpt-5.6-sol#medium",
      "oracle": "openai/gpt-5.6-sol#xhigh",
      "momus": "anthropic/claude-opus-5-5#medium",
      "metis": "anthropic/claude-opus-5-5#medium",
      "explore": "openai/gpt-6-luna-fast#low",
      "librarian": "openai/gpt-6-luna-fast#low"
    },
    "categories": {
      "quick": ["openai/gpt-6-luna-fast#low", "deepseek/deepseek-flash"],
      "deep-low": ["openai/gpt-5.6-sol#medium", "anthropic/claude-opus-5-5#medium"],
      "deep-high": "openai/gpt-5.6-sol#xhigh",
      "ultrabrain": "openai/gpt-5.6-sol#xhigh",
      "unspecified-low": "openai/gpt-6-luna-fast#medium",
      "unspecified-high": "anthropic/claude-opus-5-5#high",
      "writing": "anthropic/claude-fable-5-1"
    }
  },
  "claimReceipt": {
    "mode": "nudge",
    "maxNudges": 1
  },
  "verify": true,
  "rescue": {
    "ownerModel": false
  },
  "background_task": {
    "defaultConcurrency": 5
  },
  "referenceMcp": "remote-only"
}
```
