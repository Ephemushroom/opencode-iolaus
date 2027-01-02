# Iolaus for OpenCode

[English](./README.md) | 简体中文

Iolaus 是一个独立维护的 OpenCode 2 插件，提供具备角色约束的主代理（Primary Agent）、显式工作流模式、按模型家族路由的提示词、本地持久化 Flow DAG 运行时以及实时 TUI。上游来源归属与保留模块映射详见 [`NOTICE.md`](./NOTICE.md)（本仓库不分发上游历史源码快照）。

[快速开始](#1-快速开始) · [命令与技能速查](#2-工作流与命令) · [多仓库协同](#5-多仓库协同home-repo) · [研发工作空间](#6-研发工作空间)

**一个需求从提出到交付：** 查阅 Wiki → 澄清需求 → 编写规格 → 拆分工单 → 实施与审查 → 把验证结果写回 Wiki。

**跨会话接续：** 在 Home 中用 `/project new studio Studio 模型接入` 建立并加入项目，`/project focus studio` 设为候选焦点。新会话点侧栏 Projects → Join，或输入 `/project join` 选项目，不调用模型。移入同一 Home 可验证的同仓临时工作树后，已加入会话保留项目，不改交付分支。详见[项目、交付分支与验证](docs/projects.md)。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/flow-graph-details-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/flow-graph-details-light.png" />
    <img alt="Iolaus Flow 弹窗展示多波次分叉/汇合 DAG 图、置顶 worktree 胶囊标签、LobeHub 模型图标、回退模型链、校验凭证与右侧分栏 Markdown 节点详情" src="./docs/assets/flow-graph-details-dark.png" width="100%" />
  </picture>
  <br />
  <sub><em>Flow 弹窗：多波次分叉/汇合 DAG 图、置顶的 <code>@core-api</code> 与 <code>⎇ iolaus/settings-validation</code> worktree 胶囊、LobeHub 模型图标、回退模型链、校验凭证及分栏 Markdown 节点详情（Kitty/Sixel 终端渲染原生像素图形，tmux 与纯文本终端自动回退为简洁文本徽章）。</em></sub>
</p>

## 1. 快速开始

### 环境要求

- **OpenCode 2**：`@opencode/plugin` `^2.4.3`（开发和实机验证基线为 `2.7.0`；使用[后台结算和 Code Mode 权限能力](docs/opencode-270.md)请使用 2.7 宿主）
- **运行时 Peer 依赖**：`effect` `4.1.0`、`@opentui/core` `>=0.9.9`、`@opentui/solid` `>=0.9.9`

### 在 OpenCode 中安装

在服务器的 `opencode.json` 或 `opencode.jsonc` 中配置一次插件包即可。宿主通过同一包发现服务端、终端和 GUI 入口：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-iolaus"]
}
```

### 桌面端和 Web（实验性）

GUI 使用合约 1.22，仅申请 `server-rpc`。本地配置可选包根目录或构建后的 `dist` 绝对目录，不要重复添加。在 **设置 → 扩展 → 插件** 中选中目标服务器，核对来源后启用 Iolaus。GUI 文件更新后可能需要重新确认。仅关闭 GUI 不会禁用服务端和 TUI。

使用 Web 或远程 Desktop 时，客户端和服务端都应使用 OpenCode 2.6.6 或更新版本。在会话所在的服务器上安装 Iolaus，客户端会从该服务器下载 GUI。只更新 CLI 不会升级正在运行的服务。切换会话或断线会取消尚未提交的确认。如果请求已发出，请先回到原 Flow 刷新并核对结果，再决定是否需要操作。

从会话面板选择 Iolaus。Flows 展示调度运行，Calls 只记录原生委派，不能当作可重跑任务。选择节点可看任务、结果、检查和近期事件。详情仅返回当前所有者的运行：任务最多 3.2 万字符，回复正文最多 6.4 万字符，每次运行的当前代次最多展示最近 200 条节点事件。截断和缺失的证据都不代表检查已通过。通过评审不代替用户审批。Worktrees 只读展示 Home Repo。面板摆放由宿主控制，不要求安装 Memory。

本地开发运行 `bun install --frozen-lockfile`、`bun run typecheck` 和 `bun run check:package`。调整终端的模型图标或匹配规则后，运行 `bun run script/sync-gui.ts` 同步桌面端离线素材，并保留 `NOTICE.md` 中的 LobeHub 许可。

### 配置模型通道（Model Lanes）

创建 `~/.iolaus/iolaus.json`（或 `$IOLAUS_HOME/iolaus.json`）为各代理和分类通道分配模型。每条通道均支持 `"provider/model"` 或 `"provider/model#variant"` 字符串、`{ "model", "variant" }` 对象，或有序数组（首项为主模型，其余项在 Flow 节点发生故障时按顺序作为运行时回退模型）：

```json
{
  "models": {
    "agents": {
      "sisyphus": { "model": "anthropic/claude-opus-5-5", "variant": "max" },
      "oracle": "openai/gpt-5.6-sol#xhigh",
      "momus": "openai/gpt-5.6-sol#high"
    },
    "categories": {
      "quick": ["openai/gpt-6-luna-fast#low", "deepseek/deepseek-flash"],
      "deep-low": "anthropic/claude-sonnet-4-5",
      "writing": "anthropic/claude-fable-5-1"
    }
  }
}
```

- **配置优先、快速失败（Fail-closed）**：Iolaus 不内置默认模型链。`iolaus.json` 中未配置的通道不会被注册；任何指向未配置通道的 Flow 节点都会在校验阶段报错 `model_unavailable`。
- **宿主隔离**：Iolaus 以裸通道 ID（`sisyphus`、`oracle`、`quick` 等）注册代理，且仅替换宿主的 `explore` 代理。OpenCode 原生的 `build`、`plan`、默认模型及原生工具均保持不变。在 `iolaus.json` 中设置 `{ "enabled": false }` 可全局禁用插件。

## 2. 工作流与命令

| 想做什么 | 入口 | 什么时候可用 |
| --- | --- | --- |
| 管理多个仓库 | `@homerepo audit`、`@homerepo init`、`@homerepo upgrade` | 内置技能 |
| 查询或维护知识 | `@wiki ask`、`@wiki ingest`、`@wiki lint` | 内置技能，新工作空间从 `@wiki init` 开始 |
| [规划并交付需求](docs/knowledge-workflow.zh-CN.md) | `@i-spec` → `@i-ticket` → `/start-work <plan>` → `@i-wiki` | 内置技能与工作流命令，由你决定何时开始实施 |
| 执行任务、推进目标或并行开发 | `/ultrawork`、`/goal`、`/team` | 工作流命令；需要协作规划时用 `/hyperplan` |
| 跟踪待办、整理进展 | `/todo`、`/daily`、`/weekly`、`/retro` | 初始化[研发工作空间](#6-研发工作空间)对应模块后生成的项目命令 |

### 工作流命令与别名

Iolaus 将顶层任务组织为三大工作流，由四个主代理分别执行。在顶层会话中执行工作流命令时，会话会切换至对应主代理并保留当前模型；在子会话或子代理（subagent）会话中，斜杠命令仅作为普通提示词文本处理。

Iolaus 根据每次请求的实际模型、活动任务、角色、计划归属和可用工具[组装指令](docs/prompt-design.md)。已结束的工单不会因为历史记录而重新收到实施指令。当前角色无法启动某个模式时，代理应说明原因，而不是自行改用其他工作流。各厂商的指引、参考实现和采用范围见[来源索引](docs/prompt-sources.md)。

| 工作流 | 主代理 | 斜杠命令 | 关键词别名 |
| --- | --- | --- | --- |
| 通用执行 | **Sisyphus** | `/ultrawork <task>`, `/mass-ulw <task>` | `ulw <task>`, `ultrawork <task>`, `mass-ulw <task>` |
| 自主目标循环 | **Hephaestus** | `/goal <task>`, `/goal pause\|resume\|clear` | — |
| 先规划后实施 | **Prometheus → Atlas** | `/hyperplan <request>`，随后 `/start-work <plan>` | `ulw plan <request>`, `ulw-plan <request>`, `ulw-execute <plan>` |
| 共享目标团队 | *（当前主会话担任负责人）* | `/team <目标>` | — |

### `/team`：一个目标，多轮协作

例如：`/team 只读排查导出超时。让两位成员分别检查查询和序列化，共享证据，再认领复核任务。` 在命令面板的 **Iolaus** 分组中选择 **Team dashboard**，查看本项目当前会话最近一个团队的任务、消息和每轮 Flow。团队活跃时，侧栏 **Team** 显示跨轮次任务进度。也可以从某轮 Flow 打开所属团队的看板并定位该轮，即使后来又创建了新团队。

只读调研可要求共享当前目录；写代码时默认每人每轮新建独立 worktree，先核对基线。任务依赖传递报告，不同步文件；集成与最终验证需明确安排。

每个项目的每个主会话同时只能有一个活跃团队。负责人通过 `team_lead` 启动 2–8 位具名成员、增补或分派任务。成员通过 `team_member` 认领、报告完成或阻塞、给同伴及负责人留言。成员的代理通道在建队时确定；不会因回复中的升级标记被替换。看板保留最近 200 条消息、最多 100 项任务和 64 轮执行。

**留言与唤醒**：活跃成员和负责人在下一次模型请求时收到未读提醒，消息正文只通过工具读取，不能作为授权。成员调用 `team_member status` 查看自己的往来；负责人调用 `team_lead status` 查看全部消息和待收信的成员 `pendingMail`。打开终端看板不会清除提醒。上一轮结束后，如确需回复，负责人可用 `team_lead` 的 `wake` 操作（`team_id`、收件人 `to`、上一轮完整 `after_run`）只唤醒一人。例如：「给负责复核的成员留言，请他确认新证据；只唤醒他，不再全员派工。」消息本身不会触发无限互相唤醒。

**会话接续**：共享目录（`worktree: false`）下，上一轮成功结束且同名成员、通道、目录、执行身份、历史和上下文预算都通过检查时，优先沿用该成员上轮会话。只查紧邻的上一轮；不满足条件时在变更会话前回退到新会话，交接结果不确定时停止，不重复投递。默认独立工作树仍使用新会话，仅保留团队身份、任务和消息。

**中断与取消**：一轮结束不代表目标完成。认领绑定到具体执行尝试；未交付即退出或更换尝试时，先检查现场再重新开放任务。负责人用最新 `runID` 派发就绪任务，而非手动重试或修改团队 Flow。终止时先取消活跃 Flow，再关闭团队。`stop_pending` 或 `stop_unconfirmed` 表示尚未确认旧执行已停稳，不能重新派发或关闭；`stop_failed` 可用原 `runID` 再次调用 `flow_control cancel`，只重试身份核验通过的失败目标。全部任务已完成且执行结束后才可标记团队完成。这不是用户审批，也不会自动提交或合并。

需要旧版「拆分 → 并行分支 → 集成 → 审阅 → 验收」时，明确要求使用 **Flow 的 `team` 模板**（`tools.flow.template`），而非 `/team` 命令。

### Ultrawork 档位参数

`/ultrawork`（以及 `ulw` / `/ulw` / `/ultra`）默认使用 **light** 模式（不附带额外审阅节点，由实现者直接运行验证）。可通过前置选项锁定档位：

- `ulw heavy <task>` 或 `ulw --heavy <task>` — 启用审阅、同会话修复以及仅针对增量变更（Delta-only）的复审。
- `ulw light <task>` 或 `ulw --light <task>` — 显式锁定轻量执行，不额外启动审阅节点。
- `ulw --no-review <task>` — 跳过审阅，即使前面已传入 `--heavy` 亦然。

裸关键词 `heavy` / `light` 仅在紧跟模式前缀且后面接任务内容时生效；类似 `ulw fix heavy query` 的表述会完整保留这些词作为任务文本。

`/ulw plan <需求>` 和 `ulw plan <需求>` 都进入 Hyperplan。裸命令 `ulw-execute` 需要指定计划名。模式命令缺少任务时会先询问。长目标会保留原始要求和历次补充；续跑时若只显示摘要，可用 `get_goal` 读取完整目标。

### 角色边界（代码级强制执行）

- **Sisyphus**：通用协调者，负责 `/ultrawork` 与 `/mass-ulw`。在 `/mass-ulw` 中，Sisyphus 通过 `tools.flow.start` 编排显式的多阶段依赖图，在前一阶段收敛后再依次启动下一阶段。
- **Hephaestus**：适用于任意模型的自主目标循环代理。每次顶层请求都会在 `iolaus.db` 中创建或更新当前激活的目标；当会话即将进入空闲时自动续跑（最多 `50` 次续跑，连续 `3` 轮未调用工具则自动暂停）。其自身发起的活跃子代理、图像、Code Mode 及视频任务会在循环决策前先完成执行。内置 `get_goal`、`create_goal` 和 `update_goal`（`complete` / `paused` / `active`）。
- **Prometheus**：负责 `/hyperplan` 的规划代理。仅允许写入当前项目选定的计划目录、根目录的 `CONTEXT-MAP.md`，以及根目录或子目录下的 `CONTEXT.md`、`GLOSSARY.md`、`GLOSSARY-MAP.md` 和 `docs/adr/`。禁止 Shell 命令和非规划类 Flow 模板。计划遵循 `<计划目录>/<slug>/spec.md` 与 `tickets/NN-<name>.md` 格式，并通过 `**Blocked by:** None` 或工单 ID 声明依赖。
- **Atlas**：计划执行代理，负责 `/start-work <plan>`。在未授权的 `/start-work` 运行外保持只读。运行时会校验计划合法性，按 `Blocked by` 顺序为每个工单创建独立的全新 Atlas 会话，并行执行 Momus 的 Standards 与 Spec 审查；若审查失败则运行单次 `fix` 修复（单工单计划会复用原工单会话），最终停在 `accept` 人工关卡。支持的参数：
  - `--worktree [path]` — 在分支 `iolaus/<plan>` 上创建隔离 Git worktree，除非工单已选择现有 worktree。显式路径仅适用于单仓库计划，且与工单的 `**Worktree:**` 选择器冲突。
  - `--base-ref <ref>` — 从本地解析并锁定的基线提交创建 worktree（隐含 `--worktree`，仅限单仓库计划）；多仓库计划使用各工单的 `**Base ref:** <ref>`。
  - `--parallel` — 跨不同目标仓库并行执行，同时保持同一仓库内工单串行。
  - `--light` — 单工单计划跳过独立审阅；多工单计划将 Standards 与 Spec 合并为单个 `review` 节点。
  - `--no-review` — 工单完成后直接进入 `accept` 关卡。
  - `--make-pr` — 隐含 `--worktree`；在 `accept` 通过后提交、推送并通过 `gh pr create` 创建附带验证证据的 PR。
  - `--ship` — 隐含 `--make-pr`；持续监听 `gh pr checks`、修复分支上的 CI 失败项、以 merge commit 方式合并 PR，仅清理创建的 worktree，保留借用的检出目录。

### 委派层级

所有非主代理——包括专家代理（`oracle`、`librarian`、`explore`、`metis`、`momus`、`multimodal-looker`、`sisyphus-junior`）及分类通道（`visual-engineering`、`ultrabrain`、`deep-low`、`deep-high`、`artistry`、`quick`、`unspecified-low`、`unspecified-high`、`writing`）——均属于共享的下层执行者（lower workers）。

- **主代理（Primary）**可委派给下层执行者或自身（作为内部工作者），但绝不能委派给其他主代理。
- **下层执行者**（及其任何后代会话）不得调用任何主代理。
- `metis` 和 `momus` 可以调用原生子代理，但不能使用 Flow。Junior、分类通道及只读专家不能委派；`multimodal-looker` 只能使用 `read`。
- **Atlas** 的工单执行仅允许在由顶层 Atlas 会话针对有效计划启动的 `/start-work` 运行内部进行。

## 3. 持久化 Flow 编排

Iolaus Flow 使用按项目目录隔离的 SQLite WAL（`IOLAUS_HOME/iolaus.db`）持久化本地多代理 DAG，并提供共享 `"iolaus_flow"` 权限的双界面拆分 API（不再存在旧版 `iolaus_flow` 单一工具）：

1. **编排接口（Code Mode `tools.flow.*`）**：
   - 固定入口编排工具：`tools.flow.start(spec)`、`tools.flow.template(input)`（传入 `dryRun: true` 可在启动前预览并修改展开后的图定义），以及 `tools.flow.amend({ run_id, ...spec })`。
   - 非固定只读辅助工具：`tools.flow.snapshot({ run_id, verbose? })` 与 `tools.flow.node({ run_id, node_id })`。

```javascript
await tools.flow.start({
  name: "update settings validation",
  stages: [
    [
      { id: "read", agent: "explore", prompt: "Map settings validation patterns." },
      { id: "tests", agent: "explore", prompt: "Map settings tests and fixtures." }
    ],
    {
      id: "implement",
      agent: "deep-low",
      prompt: "Implement the requested validation and run relevant checks."
    }
  ],
  review: { mode: "agent", maxRounds: 3 },
  gate: "Accept the validated changes?"
})
```

`stages` 中的顶层条目按顺序执行，内层数组中的节点并行执行，并自动绑定上一阶段的结果（`gate` 节点除外）。可在节点上通过 `after` 覆盖默认阶段顺序并绑定指定上游结果，使用 `inputs: false` 关闭自动绑定，或改用原始 `nodes` + `loop` 替代 `stages` 以实现自定义 `when` 条件分支。节点的 `model` 覆盖为可选项——省略 `model` 时会直接继承通道在 `iolaus.json` 中配置的模型与回退链（`fallbackModels` 统一在 `iolaus.json` 中配置，不在节点定义中编写）。

#### 内置模板

**按风险审阅（Review 2.0）**：下表列普通任务的默认值。只有已经启用的审阅，才按任务选取至多三个视角。并发、恢复、状态、安全或明确的独立审查默认使用全新 Agent 会话；显式类型和会话选项优先。Light 与 `review: false` 不因关键词增加节点。`/team` 共享看板不会自动发起审阅。详见[按需验证、反例与预算](docs/review-v2.md)。

| 模板 | 流程结构 | 普通任务默认审阅 | 关键参数 |
| --- | --- | --- | --- |
| `ultrawork` | `work` → *（可选 review/fix）* → `accept` gate | 关闭（默认 `tier: "light"`）；设为 `heavy` 时为 `judge` | `tier`, `review`, `reviewKind`, `reviewSessionMode`, `fixSessionReuse`, `iterations`, `gate`, `executor`, `reviewer`, `dryRun` |
| `hyperplan` | `members`（分析 → 交叉质询 → 辩护）→ `metis` 提炼 → `prometheus` 规划 → `review` → `approve` gate | `agent`（`same-session`） | `members`（2–8 个不重复通道）, `reviewer`, `review`, `reviewKind`, `reviewSessionMode`, `gate`, `dryRun` |
| `team` | `split`（主控）→ 并行 `member<n>` worktree → `integrate` worktree → `review` → `accept` gate | `judge` | `members`（2–8 个通道，允许重复）, `lead`, `reviewer`, `review`, `reviewKind`, `reviewSessionMode`, `gate`, `dryRun` |
| `goal-review` | `work`（默认 `hephaestus`）→ `review` → `accept` gate | `judge` | `executor`, `reviewer`, `review`, `reviewKind`, `reviewSessionMode`, `fixSessionReuse`, `iterations`, `gate`, `dryRun` |
| `plan-review` | `prometheus` 规划 → `review` → `approve` gate → `execute` | `judge` | `executor`, `reviewer`, `review`, `reviewKind`, `reviewSessionMode`, `fixSessionReuse`, `iterations`, `gate`, `dryRun` |

> **提示**：`plan-review` 在同一张图中同时包含 Prometheus 和 Sisyphus，因此主代理会受委派层级规则限制而被禁止直接启动。标准的“先规划后实施”流程请使用 `/hyperplan` 配合 `/start-work`。

2. **运行时操作（原生工具 `flow_inspect` 与 `flow_control`）**：
   - **非阻塞执行与通知**：`start` 与 `template` 会立即返回 `runID`，同时前沿节点在后台继续调度执行。只要存在活跃运行的 Flow，属主会话（owner session）就会保持工作挂起态（working hold），并接收持久化的队列通知——完成、失败、等待关卡及子节点提问会唤醒属主，而取消通知与救援通知则保持静默。
   - **`flow_inspect({ run_id, node_id?, wait?, verbose? })`**：默认返回精简摘要；传入 `verbose: true` 返回完整运行/事件/干预（steering）详情；传入 `node_id` 返回单个节点记录；传入 `wait: true` 则阻塞等待直至进入终态（不能与 `node_id` 同时使用）。
   - **`flow_control({ action, run_id, ... })`**：
     - `reply` — 回答子节点发起的 `iolaus_ask` 提问（`node_id`、`answer`，可选 `question_id`）。
     - `approve` / `reject` — 根据用户的明确决定放行或拒绝等待中的 `gate`（宿主支持 `session.form` 时也会同步弹出原生审批表单）。
     - `steer` — 向正在运行的会话型代理节点发送实时补充指令（`node_id`、`text` 及持久化 `request_id`），且不改变其代理或模型。使用相同的 `request_id`、`node_id` 和 `text` 重发具有幂等性；参数不一致则会校验失败。对未入队完成、已收敛、`gate`/`judge`、观察态批次、规划会话或 Atlas `/start-work` 运行均会拒绝。
     - `retry` / `cancel` / `resume` — 从头重试失败或中断的节点（会重置下游结果）、取消活跃运行及其子会话树，或恢复已暂停的运行。
   - **锁定子节点目录**：受调度执行的 Flow 子节点拥有调度器锁定的工作目录，禁止调用 `opencode_session_move`；请改用绝对路径、Shell `workdir` 或在节点上配置 `directory` / `reference`。
   - **跨会话工具（OpenCode 2.6）**：Iolaus 代理及其后代通过 `subagent` 或 Flow 委派任务，不能调用 `tools.opencode.session.create` 或 `tools.opencode.session.prompt`。要向运行中的 Flow 节点补充指令，请在所属会话中使用 `flow_control` 的 `steer` 操作。独立的原生会话之间仍可按宿主权限使用跨会话工具。

### 可靠性、审阅与效率机制

- **审阅结论**：新建模板、快捷审阅和 `/start-work` 要求在末尾单独一行输出 `VERDICT: PASS` 或 `VERDICT: FAIL`。明确但格式有误的结论最多可通过一次纯文本调用确认。结论缺失或含糊时，节点以 `invalid_verdict` 失败，不进入验收。历史运行和自定义循环标记沿用原规则。
- **审阅证据**：计划审阅检查可执行性，规范审阅检查适用的仓库规则，需求审阅逐条核对实际交付。没有改动可以说明没有新增的规范违规，但要通过需求审阅，还需证明现有行为已满足全部要求。合并审阅要求两项都通过。人工关卡仍由用户决定。
- **动态审阅循环**：启用循环后，`VERDICT: FAIL` 会触发修复和复审（通过 `iterations` / `maxRounds` 设为 1–3 轮）。若连续两轮出现相同的阻塞签名，会提前终止（`same_failure_signature`）。第 2 轮失败后，需由轻量级延续裁决节点输出 `DECISION: CONTINUE` 才能解锁第 3 轮。复审只检查上轮阻塞项和新增回归；仅能检查工作树的审阅者会收到 Git 检查指令。
- **子会话标题**：例如 Flow UUID 以 `ca3` 结尾，子会话标题就以 `↳ᶜᵃ³` 开头。同一 Flow 的不同步骤和重试共用角标，手机上标题被截断时也能看到。不同 Flow 可能重号，操作时仍需使用完整的运行 ID。
- **同会话复用（`sessionFrom`）**：普通 Agent 审阅可复用执行者会话；高风险生成式审阅默认独立。可通过 `sessionFrom: false` 或 `reviewSessionMode: "fresh"` 关闭复用。上下文预算、压缩次数与可用性检查会在变更前回退为全新会话。
- **可选模型检查**：例如「用 `verify.model` 检查 `team-cancellation`，再验证故障版 `wait-without-stop`」。仅显式调用，输入是受限 JSON，不接受程序。`deep` 才允许活性与死锁检查。超限不是证明，模型结论不能替代实现回放。源码仓库可用 `bun run bench:review` 查看[离线基准](docs/review-benchmark.md)。
- **重启恢复**：需要在服务重启后继续执行中的会话时，请使用 OpenCode 托管后台服务。2.6.6 的普通 `opencode serve` 可以提供 Web 界面，但进程崩溃后不会自动接管中断的执行。投递状态不明时，Iolaus 不会重发任务或补充指令。
- **模型回退、身份校验与救援机制**：
  - `verify` 始终校验代理身份、执行令牌（execution token）与工作目录；仅当显式覆盖了节点 `model` 时才校验模型身份（若仅发生纯模型漂移，会切回对应通道配置的模型链以新会话重试）。
  - 若在 `iolaus.json` 中配置了回退链，当发生提供商失败或空回复时，会在**同一子会话**内通过 `session.switchModel` 沿回退链继续执行，完整保留任务历史、补充指令（steer）与已完成的工具副作用。
  - OpenCode 2.6.6 的会话收到没有正文和工具调用的 `stop` 时，宿主会用当前模型再请求最多两次。连续三次为空才判定本轮失败，宿主的续跑不单独计入 Flow 尝试次数。
  - 当 `deep-low` 无法依据证据敲定核心决策时，可在末尾单独一行输出 `ESCALATE: deep-high`。只有已配置 `deep-high` 模型、未收到 steering 或问题答复、未处于 owner rescue 的调度节点才会自动重跑。原生子代理由调用者决定是否接力。
  - 启用 `"rescue": { "ownerModel": true }`（默认关闭）后，当节点耗尽回退链与重试次数时，每个节点生命周期可获得最后一次使用属主会话当前模型的同会话续跑机会（绝不用于 `judge`、`gate`、观察态调用、规划运行或 `/start-work`）。
- **零 Token `claimReceipt` 校验**：在 SQLite（`session_receipts`，保留 30 天）中记录文件变更与验证命令，并在代理节点收敛时核查完成声明（默认 `"nudge"` 模式，`maxNudges` 为 `1` 或 `2`；也可设为 `"shadow"` 仅记录未验证声明，或 `"off"` / `false` 关闭）。
- **实时会话状态（`iolaus.state`）**：将活跃或暂停的目标、会话角色以及未完结的 Flow 运行/节点同步至会话指令条目，并在压缩（compaction）与回退（revert）后保持有效。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/review-gate-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/review-gate-light.png" />
    <img alt="Iolaus Flow 动态审阅循环从第 1 轮 VERDICT: FAIL 经修订计划进入第 2 轮增量复审 VERDICT: PASS，并在包含 Approve 与 Reject 操作的人工审批关卡暂停" src="./docs/assets/review-gate-dark.png" width="100%" />
  </picture>
  <br />
  <sub><em>动态审阅循环：第 1 轮 <code>VERDICT: FAIL</code> 触发修订计划与第 2 轮增量复审（<code>VERDICT: PASS</code>），随后暂停在带有 <code>Approve</code> / <code>Reject</code> 操作的人工审批关卡。</em></sub>
</p>

## 4. Flow TUI 与观察态子代理调用

在 OpenCode 的 `plugins` 列表中启用 `"opencode-iolaus/tui"`，即可开启 Flow 侧边栏、输入框状态栏及交互式弹窗：

- **Flow**：通过 `tools.flow.start`、`tools.flow.template` 或 `/start-work` 创建的受调度 DAG 运行。
- **Calls**：原生 `subagent` 调用的只读观察批次，按用户请求或经过校验的源 Flow ID 分组。通过 `sessionID` 发起的原生后续追问会以新尝试次数重新打开原节点/批次，且父会话需等待其整个子代理子树全部空闲后才收敛。观察态批次不可被调度、重试、恢复或修改。

### 界面预览

#### All Flows 与观察态调用

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/all-flows-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/all-flows-light.png" />
    <img alt="All Flows 弹窗展示分段式 All / Flows / Calls 筛选栏、ACTIVE 与 RECENT 分组、原生像素胶囊及去重后的 LobeHub 模型图标" src="./docs/assets/all-flows-dark.png" width="100%" />
  </picture>
  <br />
  <sub><em>All Flows 列表：分段式 <code>All</code> / <code>Flows</code> / <code>Calls</code> 筛选栏、<code>ACTIVE</code> / <code>RECENT</code> 分组、原生像素胶囊以及去重后的 LobeHub 模型图标。</em></sub>
</p>

#### Flow 侧边栏

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/workspace-sidebar-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/workspace-sidebar-light.png" />
    <img alt="OpenCode 工作区侧边栏展示非阻塞运行中的 Flow 卡片、审阅状态徽章、近期 Flow 与 Calls 历史记录以及 All flows 入口" src="./docs/assets/workspace-sidebar-dark.png" width="100%" />
  </picture>
  <br />
  <sub><em>Flow 侧边栏：非阻塞活跃 Flow 卡片、审阅状态徽章、近期 Flow/Calls 历史记录以及 <code>All flows</code> 入口。</em></sub>
</p>

#### 输入框状态栏（隐藏侧边栏）

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/workspace-composer-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/workspace-composer-light.png" />
    <img alt="侧边栏隐藏时显示的单行输入框状态栏，包含原生像素胶囊与圆角引用仓库/worktree 胶囊" src="./docs/assets/workspace-composer-dark.png" width="100%" />
  </picture>
  <br />
  <sub><em>输入框状态栏（隐藏侧边栏时显示）：单行状态摘要，包含原生像素胶囊与圆角 Powerline 引用仓库/worktree 胶囊（tmux 与纯文本终端回退为文本徽章）。</em></sub>
</p>

### TUI 快捷键与交互速查表

`R2` 表示第 2 轮评审，右侧的 `4/4` 表示节点进度，两者都不代表评审一定通过。完整结论见评审节点。页脚按当前焦点显示可用操作；窄屏会省略部分提示，键位不变。布局与降级规则见 [TUI 设计规范](DESIGN.md)。

| 上下文 | 按键 / 操作 | 行为 |
| --- | --- | --- |
| 会话 | `Ctrl+P` | 在 **Iolaus** 分组中直接打开 Flow details、All flows、Team dashboard、Projects 或 Worktrees |
| 全局 / 侧边栏 | `<leader>d` | 打开活跃或待处理的 Flow 详情，或打开 **All flows** 列表 |
| 全局 / 侧边栏 | `<leader>h` | 打开 **Worktrees** 弹窗（仅有本地引用仓库时显示侧栏入口） |
| 团队 Flow | `g` 或 **Team dashboard** | 打开本轮所属看板。从看板进入时改用 **‹ Team** 返回。 |
| Team 看板 | `m` 或点击成员，`Esc` | 聚焦该成员的任务和往来消息；`Esc` 先回到全员，再关闭。顶部进度始终统计全队。 |
| Team 看板 | `f`、`e`、`[` / `]` | 筛选任务、展开或收起完成报告、滚动消息。消息按成员过滤后展示最近 50 条。 |
| Team 看板 | `↑` / `↓`、`Enter` | 选择轮次并打开 Flow。轮次进度按成员统计。 |
| Home Repo 弹窗 | `j` / `k`（或 `↑` / `↓`）、`PgUp` / `PgDn`、`d`、`[` / `]`、`f`、`r`、`u`、`?` | 选择行、开关详情（`d`）、滚动详情（`[` / `]`）、循环筛选（`All` / `Warnings` / `Bound`）、刷新实时 Git + DB 状态（`r`）、仅解绑元数据（`u`，不改动文件）或打开图例（`?`） |
| 侧边栏 / 输入栏 | 点击运行项或节点 | 打开 Flow 弹窗（点击侧边栏节点会直接展开对应节点详情） |
| All Flows 列表 | `j` / `k`（或 `↑` / `↓`）、`PgUp` / `PgDn` | 上下选择运行项 / 半页滚动 |
| All Flows 列表 | `Enter` / `o` | 打开所选运行项 |
| All Flows 列表 | `f` | 循环切换筛选条件（`All` / `Flows` / `Calls`） |
| All Flows 列表 | `m`（或点击最后一行） | 加载下一页更早的历史运行记录 |
| Flow 弹窗 | `j` / `k`（或 `↑` / `↓`） | 选择节点卡片（同时标出上游 `↑` 与下游 `↓` 连线） |
| Flow 弹窗 | `Enter` / `Space` / `d`（或点击卡片） | 打开/切换节点详情（宽屏终端显示右侧分栏抽屉，窄屏显示全屏详情页） |
| Flow 弹窗（详情面板） | `t` | 在 **Result** 与 **Task** Markdown 标签页间切换 |
| Flow 弹窗 | `o`（或在详情内按 `Enter`） | 跳转打开所选子会话 |
| Flow 弹窗 | `a` / `r` | 批准（Approve）或拒绝（Reject）等待中的关卡 |
| Flow 弹窗 | `i` / `p` | 回答等待中的子节点提问（`i`）或处理待定的宿主权限/表单提示（`p`） |
| Flow 弹窗 | `c` | 取消当前活跃 Flow（需确认） |
| Flow 弹窗 | `PgUp` / `PgDn` | 滚动详情面板（详情打开时）或滚动流程图（详情关闭时） |
| Flow 弹窗 | `Backspace` / `h` | 从窄屏详情页返回流程图，或返回 All Flows 列表 |
| 任意弹窗 | `Esc` | 先关闭详情面板返回流程图；再次按 `Esc` 关闭弹窗并恢复输入草稿与光标位置 |

**Worktrees** 入口紧接在 **All flows** 下方，随侧边栏局部折叠一起隐藏；即使尚无 Flow 也可使用，单仓工作区不增加任何侧边栏元素。弹窗显示 `checking…` 时即可浏览分支和路径，检查完成后再显示计数并启用解绑。按 `r` 刷新时保留当前列表。

单行列表用 `@root` 标识主工作树，加粗生产分支名。两者可以出现在不同行，主工作树偏离生产分支时仍会出现在 **Warnings**。链环表示绑定，叠层表示工作树集合，剪贴板表示计划占用，文件差异图标旁的数字是本地变更数。按 `?` 查看图例，`Esc` 返回列表。另见[术语表](./GLOSSARY.md)。纯文本终端和 tmux 使用简短符号。

详情默认在右侧，窄窗口下移到底部。面板显示路径、HEAD、可用的提交说明和相对时间、任务归属及前 30 项未提交文件变更。`↑` 和 `↓` 分别表示当前 HEAD 和本机记录的 `origin/生产分支` 各自独有的提交数。`HEAD included` 仅表示生产分支的历史已包含当前 HEAD，不能据此判断 PR 已合并或本地没有改动。用 `[` / `]` 翻阅详情；按 `d` 或点击面板按钮收起后，选中行下方仍会显示路径。

仓库标题用 `jj` 标识共置仓库。带勾的叠层图标只在 Worktrunk 可用、有效模式未关闭且存在 `.worktreeinclude` 时显示，表示就绪而非已经复制文件。`Bound` 也包含没有绑定的活跃集合成员和计划占用条目；`u` 只解除绑定，不改变集合成员或文件。Flow 节点详情只显示一条计划来源 `Target` 或规范化的 `Base`，并保留可选的 `Set`、`VCS`、`Hydrate` 元数据。

## 5. 多仓库协同（Home Repo）

在 **Home Repo 根目录**打开 OpenCode。跨仓库需求的规格、工单和知识笔记留在 Home，工单正文用 `**Repo:** <alias>` 指定在哪个本地引用仓库改代码。

### 知识与交付：从哪一步开始？

| 你现在要做什么？ | 在 Home 中使用 | 什么时候可以停？ |
| --- | --- | --- |
| 接手已有项目 | `@homerepo audit` 检查仓库配置；`@wiki init knowledge` 预览知识库 | 只想检查配置就停在审计，不必初始化 |
| 查清现有行为 | `@wiki ask` 提问；`@wiki ingest` 整理新主题，`@wiki refresh` 修订旧主题 | 只需要答案时，查到依据即可 |
| 记录待办或修个小问题 | `/todo` 跟踪进度；明确的小改动可直接用 `/ultrawork` | 两者都不要求先写规格或拆工单 |
| 定义需求 | 方向明确用 `@i-spec`；关键方案还要比较时用 `/hyperplan` | 可以只保留提案；已有完整计划就不必重复拆分 |
| 准备开发 | `@i-ticket` 把已确认的规格拆成工单 | 检查目标仓库、依赖和验收条件后，再决定是否运行 `/start-work <slug>` |
| 记录交付结果 | `@i-wiki` 对照实际改动和测试更新笔记 | 只想预览就说“先给我看差异”；复盘和周报另用 `/retro`、`/weekly report` |

```text
规划  @wiki ask → @i-spec → 确认规格 → @i-ticket → 审阅工单
交付  /start-work <slug> → 验证结果 → @i-wiki → 查看更新后的笔记
```

看[《Home Repo 知识与交付指南》](docs/knowledge-workflow.zh-CN.md)，跟着“模板批量上下架”示例从查资料走到跨仓验收。`/todo`、`/retro` 和 `/weekly` 需先启用[研发工作空间](#6-研发工作空间)的相应模块。

### 生产基线验证（可选）

`<home>/iolaus.json` 中的本地 `baseline` **默认关闭**。若希望在为列表内仓库创建工作树前验证 `origin/<prodBranch>`：

1. 在 `<home>/iolaus.json` 的 Home 级或仓库别名级**申请** `"baseline": true`（或带 `syncLocal` 的对象；`false` 在对应层级关闭）。
2. 在全局 `IOLAUS_HOME/iolaus.json` 中显式**授权**上限：推荐仅按根路径授予作用域上限 `homeRepo.homes: [{ "root": "/abs/home-repo", "baseline": ... }]`（不写 `repositories` 或仓库路径），也可设置全局 `homeRepo.baseline`。

全局配置**仅作为显式授权上限**（同样约束 `syncLocal.production` 与 `syncLocal.integration`）：本地策略只能收窄或关闭，绝不能突破全局上限。未启用 `baseline` 的普通本地策略**无需在全局配置任何 `homeRepo.homes[]` 条目**。尚无 `<home>/iolaus.json` 的旧 Home 仍沿用全局 `homeRepo` → `homes[]` → `repositories[]` 继承。修改任一文件后请运行 `/reload`。若还希望允许快进本地长期分支，本地申请与全局授权均需改用以下对象（替代 `true`）：

```json
{ "baseline": { "syncLocal": { "production": "ff-only", "integration": "ff-only" } } }
```

- `create`、`create_set`、Flow（含 `team`）和 `/start-work` 新建工作树时，默认验证并锁定 `origin/<prodBranch>`，不从当前 `HEAD` 切出；未配置生产分支时查询远端默认分支。`fetch: false` 不能绕过策略。显式本地分支、`HEAD`、提交 ID 仍按指定值解析并受已启用的祖先校验约束，显式 `origin/...` 也必须远端验证。所需分支不可达、已删除或历史被改写时拒绝创建；检查新旧提交后再人工决定是否接受改写。重试和后续修复沿用原提交。
- 两项本地同步默认均为 `off`。`ff-only` 跳过有改动或被占用的目标检出目录、关联工作树、领先或分叉的分支。本地跳过快进或可选集成分支不可用，不影响已验证的生产基线。已有任务工作树不自动合并；不在每条消息或打开面板时拉取。
- `await tools.homerepo.refresh({ repo: { reference: "api" } })` 单独验证生产分支，不移动本地分支。`status({ includeHealth: true })`、`resolve` 与 Worktrees 的 `r` 只读取本地状态。详情显示最近验证的提交和匹配的创建凭证。`fresh` 表示五分钟内验证成功且跟踪引用仍一致，不代表此刻远端一定没变；过期或验证失败为 `stale`，从未成功验证为 `unknown`。

发生历史改写后，IDE 自动 fetch 不能替代上次成功验证的提交。仅在人工审查并备份后，将跟踪引用更新到认可的新提交，再用 `git update-ref refs/iolaus/accepted/<旧完整OID>/<分支名> <新完整OID>` 确认这次变更并重新验证。未配置生产分支名时，本地仅允许快进 `main` 或 `master`。Git 不支持所需引用锁定能力时跳过本地更新。

自动同步按需触发，只拉取本次新建工作树涉及的仓库，同一批次每个分支只验证一次。五分钟是状态有效期，不是轮询间隔。已回到分支的工作树仅残留 `AUTO_MERGE` 或 `REBASE_HEAD` 时不再阻塞快进；进行中的操作、锁和本地改动仍受保护。用 `status({ includeHealth: true })` 查看最近一次的 `baseline.localSync`、`integrationSync`。

### 仓库路由与工作树

以下为未启用基线同步时的默认行为。

- **Flow 目标路由**：在 Flow 定义、模板或单个代理节点上传入 `reference: "<alias>"` 或绝对 `directory`（必须匹配当前项目仓库、已注册的本地引用仓库或其 Git worktree；Git 远程源引用会被拒绝用于执行）。要使用已有任务 worktree，同时传入 `reference: "<alias>"` 和 `directory: "<abs-worktree-path>"`，不要设置 `worktree: true`；仅传别名会指向其配置的检出目录。
- **新建 Flow worktree**：在代理节点设置 `worktree: true, baseRef: "origin/main"`，也可以在含 worktree 节点的 Flow 或 `team` 模板设置默认 `baseRef`，由节点按需覆盖。Flow 在接收定义时将本地引用解析为固定提交，不执行 fetch，也不切换源检出目录。重试和后续修复轮次沿用该提交。显式指定基线时，不会接管缺少匹配创建记录的已有分支或目录；已创建 worktree 的节点即使移除后重新添加，也不能用原 ID 更换基线或源目录。省略 `baseRef` 时新分支仍从有效检出目录的 `HEAD` 切出，不会自动采用生产分支。
- **跨仓库 `/start-work` 计划**：在 `<计划目录>/<slug>/tickets/NN-<name>.md` 的正文中添加 `**Repo:** <alias>`（省略则指向 Home Repo）。权威计划文件始终保留在 Home Repo 中，绝不会复制到外部仓库。
  - `--parallel` 并发执行不同仓库，同时按依赖顺序串行执行同一仓库内的工单。
  - 可选的 `**Worktree:** branch:<name> | path:<abs>` 借用该仓库中一个干净、未锁定且处于分支上的现有 linked worktree；拒绝 detached、缺失、prunable 或有歧义的目标。`--ship` 绝不删除借用的检出目录。
  - 或者使用 `**Base ref:** <ref>`，从本地解析并锁定的提交创建 worktree。`--base-ref <ref>` 是仅适用于单仓库计划的命令级基线。同一仓库内 worktree 与基线选择器互斥，其他工单继承该目标，冲突配置会被拒绝。
  - `--worktree` 为每个涉及的仓库在 `iolaus/<plan>` 分支上创建一个 `<repo>-wt/iolaus-<plan>` worktree，除非借用已选择的检出目录。未指定基线时从有效检出目录的 `HEAD` 创建；显式基线要求分支和路径尚未占用，且不会自动 fetch。
  - 创建前先预检所有目标，在 `iolaus.db` 中认领，并在执行期间依据持久化目标清单重新校验。工单选择器强制约束路由；`spec.md` 保留人类上下文，不覆盖检出目标。
  - `--make-pr` / `--ship` 在 `accept` 关卡通过后，分别为各仓库创建并管理 PR。交付保留借用的 worktree，仅移除创建的交付 worktree；多仓库清理等待所有交付步骤完成。
- **引用仓库 MCP 与结构化搜索**：附加已注册的本地引用仓库时，会根据 `referenceMcp` 配置（默认 `"remote-only"`，`"all"` 允许本地命令，`false` 禁用）自动加载其 `opencode.json` / `opencode.jsonc` 中的 `mcp.servers`。`ast_grep` 支持 `reference: "<alias>"`，对本地和 Git 引用都只提供检索与预览。
- **按需启用 `@homerepo` 技能**：在提示词中手动附加 `@homerepo` 并附带意图提示——`@homerepo init`、`@homerepo audit` 或 `@homerepo upgrade`（已有 Home Repo 默认走只读 `audit`）——即可初始化、审计或升级 Home Repo 治理、worktree 策略、共享技能以及可选的前端/设计与 PostgreSQL/DBA 基线。由于 `autoinvoke` 为 `false`，未使用时不会产生任何上下文开销。
- **共享项目技能**：将技能放在 `<home>/.agents/skills/<id>/SKILL.md`。Flow 或 `/start-work` 派发到本地引用仓库及其关联 worktree 的子会话（含嵌套子代理）无需切换目录，直接调用 `skill({ id: "<id>" })`。Home 内的 `.opencode/skills` 和 `.claude/skills` 也支持继承。目标环境已有的同名技能（含全局技能）优先；仅限手动调用的技能不会出现在模型的技能清单中。调用遵循目标会话的 `skill` 权限，配套文件按原技能目录解析，读取仍需相应文件权限。

继承关系取决于派发会话。单独打开同一 worktree 不会引入 Home 技能。Iolaus 查询当前已加载的 Home 的 OpenCode 注册表，不复制文件，也不全局安装。无法核实来源或本地引用关系时，仅保留原生技能。全局 `homeRepo.inheritSkills`（默认 `true`）作为上限：设为 `false` 可全局关闭继承并保留 Home Repo 工具；在 `<home>/iolaus.json` 中设 `"inheritSkills": false` 可针对单个 Home 收窄关闭（全局关闭时本地无法重新开启）。此功能不传递 Home 的指令文件、环境变量或 MCP 配置，关闭后也不会抹去会话历史中已加载的内容。

内置 Code Mode 命名空间 `tools.homerepo` 在启用且宿主引用注册表可用时提供。仓库身份、本地引用、任务绑定、worktree 集合、基线验证和创建凭证持久化至 `IOLAUS_HOME/iolaus.db`。写入引用仓库前优先使用 `tools.homerepo.status` / `tools.homerepo.resolve`，也可检查 `git -C <ref> worktree list` 和计划上下文。仓库通过 `{ reference: "alias" }` 或 `{ self: true }` 选择；绑定范围为 `{ task: "slug" }`、`{ session: true }` 或 `{ plan: "slug" }`，其中计划绑定要求有效的 Home Repo 计划。手动绑定不覆盖显式 Flow 目标或 `/start-work` 工单选择器。

- `status` 返回仓库、worktree、绑定及活跃 `worktree_set` 记录组成的有界 `items` 页，后续页通过 `nextCursor` 获取，翻页时保持过滤条件不变。各页是实时观察而非冻结快照；传入 `includeHealth: true` 可获取生产分支偏移、脏文件计数与 Worktrunk 就绪态；单独传入 `dirtyOnly: true` 仅过滤脏检出目录，不包含基线偏移与 Worktrunk 健康信息（除非同时传 `includeHealth: true`）；`tag` 按配置的仓库标签过滤。绑定记录始终包含 `stale`。
  查单仓用 `status({ repo: { reference: "api" }, includeHealth: true })`，也可以简写为 `status({ reference: "api", includeHealth: true })`，两种选择器不能混用。Git 检查异步执行，访问范围相同的并发同参数请求共享正在进行的扫描。每页重新核实仓库和工作树身份，只对本页记录计算健康信息；`dirtyOnly` 需要在分页前检查脏文件数以确定匹配项。
- `resolve` 按分支、绝对检出路径或绑定选择器解析目标；缺失、有歧义或陈旧的目标会失败，不会悄悄改选其他目录。
- `create` 要求主题分支（如 `task/fix`），依次使用显式 `baseRef`、配置的 `origin/<prodBranch>` 或无歧义的 origin 默认分支，不隐式采用当前 `HEAD`。仅 `fetch: true` 会先获取 origin。可选 `slug` 指定 `containerDir` 下的目录名；否则由分支转小写、斜杠替换为连字符并截取至 64 字符。传入 `hydrate: false` 可跳过单次 Worktrunk 加速。预留及未确认的创建记录保留在 `iolaus.db`。
- `create_set` 为单个 `task` 按 `repos`（1–16 个）和/或配置的 `tag` 协同创建同级 worktree，并在 `includeDependents: true` 时沿反向 `dependsOn` 边自动扩展依赖方。它会在加速前原子激活任务绑定，并返回可直接传给 Flow 节点的 `flowTargets`（每项含 `directory`，匹配本地引用时附带 `reference`；传入 Flow 时省略 `worktree: true`）。创建失败时仅回滚经核实未改动的成员并报告 `unresolved` 路径。
- `bind` 对同一检出目录幂等，改绑需要 `replace: true`；`unbind` 必须提供匹配的 `expectedPath` 和 `expectedBranch`。
- `remove` 删除单个受管 linked worktree 或预检并移除整个 `task` 集合/绑定（`dryRun` 默认为 `false`，先用 `dryRun: true` 预览）。安全模式（`branchPolicy: "safe"`）仅在实时 `origin` 引用能证明提交可达时才删除未合并分支（因此即使 `dryRun: true` 也可能查询远端 `origin`）。`prune` 默认 `dryRun: true`，用于预览孤立凭证与陈旧绑定；批量清理已合并且超过 `minAgeHours`（默认 `24` 小时）的 worktree 需显式启用 `includeMerged: true`。主工作树、锁定、当前调用会话所在、集合准备中及计划占用的检出目录均不可删除；共置 `.jj` 仓库禁用 Git 创建与清理。
- 会话目录之外的读取需要显式 `external_directory` 权限，变更还需检出目录的 `edit` 权限。规划会话、未绑定或协调态 Atlas、受调度 Flow 子节点及其后代不能变更 worktree 或绑定；规划会话也不能编排 `worktree: true` 节点。

```javascript
// 1. 获批后协同创建多仓集合，并按返回结果核对目标身份
const set = await tools.homerepo.create_set({
  task: "billing-v2", branch: "feat/billing-v2",
  tag: "core", includeDependents: true, fetch: true
})
if (!set.ok) return set
return { setID: set.setID, flowTargets: set.flowTargets }
```

```javascript
// 2. 交付后单独调用预览清理（remove 的 dryRun 仍可能查询实时 origin）
const taskPreview = await tools.homerepo.remove({ task: "billing-v2", dryRun: true })
const prunePreview = await tools.homerepo.prune({ includeMerged: true }) // dryRun 默认为 true
return { taskPreview, prunePreview }
```

推荐在 Home Repo 根目录的常规非链接文件 **`<home>/iolaus.json`**（非符号链接或硬链接，无注释、无重复键的 UTF-8 JSON）中配置可选仓库策略（不要放在 `.iolaus/` 下；绝不从祖先目录或引用目标仓库导入；也无法通过项目文件设置或授予 `models`、`verify`、`referenceMcp`、`mcps` 等全局字段）：

```json
{
  "homeRepo": {
    "repositories": {
      "service": {
        "prodBranch": "main",
        "integrationBranch": "origin/dev",
        "containerDir": "../service-wt",
        "guardIntegrationAncestry": true,
        "worktrunk": "copy-ignored",
        "tags": ["core", "billing"]
      },
      "web": {
        "prodBranch": "main",
        "tags": ["core"],
        "dependsOn": ["service"]
      }
    }
  }
}
```

`<home>/iolaus.json` 采用严格 Schema：`{ homeRepo: { repositories?, baseline?, inheritSkills? } }`。`repositories` 的键直接对应实时生效的本地 OpenCode `references` 别名（无 `path` 字段）；每个仓库条目可选配置 `prodBranch`（短分支名）、`integrationBranch`（短分支名或 `origin/<branch>`）、`guardIntegrationAncestry`（要求所选基线是生产分支的祖先）、`tags`、`dependsOn`（仅限引用别名）、`containerDir`（仅限相对路径）、`worktrunk`（仅允许 `false` / `"off"` 或与全局上限相同的模式）与 `baseline`（默认关闭）。编辑 `<home>/iolaus.json` 或全局 `IOLAUS_HOME/iolaus.json` 后需运行 `/reload` 生效。

全局 `IOLAUS_HOME/iolaus.json` 负责全局上限（`homeRepo.enabled`、`homeRepo.inheritSkills`、`homeRepo.worktrunk` 以及可选 `baseline` 授权上限）。未请求 `baseline` 的普通本地策略**无需在全局配置 `homeRepo.homes[]`**。若某个 Home 需要 `baseline`（含 `syncLocal`），推荐仅配置不含仓库路径的根级作用域授权（修改全局策略须经用户明确批准）：

```json
{
  "homeRepo": {
    "enabled": true,
    "inheritSkills": true,
    "worktrunk": { "mode": "copy-ignored", "requireInclude": true, "timeoutMs": 60000 },
    "homes": [
      {
        "root": "/abs/home-repo",
        "baseline": { "syncLocal": { "production": "ff-only", "integration": "off" } }
      }
    ]
  }
}
```

- **全局上限**：本地 `inheritSkills` 只能收窄为 `false`；本地单仓 `worktrunk` 仅允许 `false` / `"off"` 或与全局 `homeRepo.worktrunk.mode` 一致；全局 `homeRepo.baseline` 或根级 `homeRepo.homes[].baseline` 仅作为本地请求 `baseline` 与 `syncLocal` 的显式授权上限。
- **优先级与快速失败**：旧版全局 `homeRepo.homes[].repositories`（在绝对路径 `root` 下按 `path` 列出）仅在不存在 `<home>/iolaus.json` 时生效。一旦存在 `<home>/iolaus.json`，它会整表替换该 Home 的仓库策略（若与旧版全局列表共存会发出警告）；若 `<home>/iolaus.json` 非法或为链接文件，则直接阻断受影响的 Home Repo 治理，**绝不回退**到全局 `repositories`。可使用 `@homerepo upgrade` 手动预览迁移方案，并经单独批准、备份且保留符号链接后再更新全局配置。
- **Worktrunk 与全局禁用**：可选 `homeRepo.worktrunk` 仅在全新原生 Git 创建完成后执行（缺失 `wt`、超时或钩子失败均不影响 Git 创建结果），默认采用 `copy-ignored` 且 `requireInclude: true`（需要 `.worktreeinclude`），且绝不自动放行 Worktrunk 钩子审批。在全局设置 `homeRepo: false`（或 `{ enabled: false }`）可关闭同步与工具注册，但不会改变既有 Flow 的 HEAD 默认行为。

## 6. 研发工作空间

可选的 Markdown / Obsidian 研发工作流，用于在 Home Repo 根目录管理任务、报告与关联知识库。

### 快速开始

在 Home Repo 根目录附加 **`@wiki init`** 预览。按需选择 `tasks`、`reports`（含 tasks）或 `knowledge`，不指定则包括全部模块。旧参数 `lifecycle` 仍可初始化知识库，但不再写出技能文件。`@homerepo init` 和 `upgrade` 也可以接入，`audit` 只读。初始化默认只补缺失文件，升级时已有的 `Home.md` 需手动补充新视图。用 Obsidian 把根目录作为单一 Vault 打开，从 `Home.md` 进入，也可直接编辑 Markdown。建议忽略个人布局 `.obsidian/workspace*.json`。

### OpenCode 命令与技能

**在 OpenCode 中**，`/todo` 等是工作空间生成的项目命令，`/start-work` 是 Iolaus 工作流命令。手动附加 `@wiki` 或以 `/wiki` 开头，都会加载同一个技能。后面的词表达意图，并非 CLI 子命令。提问和预览只读；明确要求写本地笔记、规格或工单时，无需再次确认保存。参见[Home Repo 实战示例](docs/knowledge-workflow.zh-CN.md)。

| 入口 | 作用 |
| --- | --- |
| `/todo 核对退款规则`、`/todo schedule T-001 2026-W51`、`/todo start T-001`、`/todo done T-001 PR #21` | 每项工作对应 `work/tasks/` 下的一篇笔记，追加带日期的活动记录。它不是 worktree 绑定，也不是 Flow 节点。 |
| `/todo week`、`/todo blocked`、`/todo drift` | 查看本周、阻塞和待核对事项。外部修改状态后，确认再用 `/todo reconcile T-001` 记录今天观察到的状态，不猜测完成时间。 |
| `/daily`、`/weekly plan`、`/weekly report`、`/retro` | 按活动与可核验证据生成草稿，明确要求保存时才在 `journal/` 创建快照，不自动发送。 |
| `@wiki ask` / `search`、`explore`、`impact`、`lint` | 核实来源后回答问题、追踪任务或主题的关联路径、反查受仓库影响的页面与任务，或检查知识质量。 |
| `@wiki ingest` / `refresh` | 核实来源后更新主题、引用、索引和日志。没有初始化知识库时只提供草稿。 |
| `@i-spec` → `@i-ticket` | 规格写入 `<计划目录>/<slug>/spec.md`，范围明确后按要求拆分到 `tickets/`，由用户决定是否运行 `/start-work <slug>`。 |
| `@i-wiki` | 记录已验证的交付结果，保留历史。没有初始化知识库时只提供草稿。 |

这三个技能随 Iolaus 内置，手动附加即可，无需先执行 `init`，不依赖 Matt Skills 或外部工单系统。升级不改动已有项目技能；请更新旧指南中的调用名，单独核对旧副本。Iolaus 不再注册旧名别名，也不接管用户已定义的同名技能。

### 让 Obsidian 直接查看和编辑计划

在已执行 `init --apply` 的工作空间根目录运行：

```sh
iolaus-workspace plans                  # 当前权威目录；默认 .iolaus/plans
iolaus-workspace plans visible          # 仅预览，包括旧计划与导航变更
iolaus-workspace plans visible --apply  # 确认后备份、迁移并切换至 work/plans
iolaus-workspace obsidian-check '我的库' # 命名库索引完成后核对实际查询
```

先停止规划和交付，检查 Git 忽略规则和同步范围：原先隐藏的内容现在会被索引。切换后用 `/reload` 刷新 OpenCode 注册，复查 `plans`。Home → **All specs / All tickets** 打开的是原文，不是副本。已有 Base 保留；缺少的入口追加到 Home 和已有的 Insights。没有任务或工单也可以先写提案。`/todo plan ID SLUG` 为现有任务添加规格链接，规格可通过反向链接找到任务。创建规格或拆工单不自动增加 TODO。

仅该检出目录的 `.iolaus/plan-root` 可选择固定位置 `work/plans`，不接受任意路径。缺省使用 `.iolaus/plans`，不搜索父目录或另一个根。提示词随当前工作空间生成，跨仓执行仍读取 Home 的计划。标记损坏、链接不安全或执行时目录发生变化均拒绝继续。规格状态包括 `draft`、`proposed`、`approved`、`planned`、`in-progress`、`delivered`、`rejected`、`archived`，旧文档不能判断时记为 `unknown`。状态只供展示，执行依据仍是用户的 `/start-work` 和工单正文。

`plans hidden` 预览迁回隐藏目录；加 `--apply` 执行并保留元数据，原有视图和任务链接需人工核对。迁移冲突不覆盖，根目录的独立研究笔记不搬移。保留 `.iolaus/plan-backup-*` 和导航备份；意外中断先核对原件、目标和 `plan-migration.lock`，不要直接重试。

### 确定性 CLI

**不使用模型时**，在 Home Repo 根目录运行确定性 CLI（Node 22+）。若 PATH 中没有 `iolaus-workspace`，请按 `@wiki` 给出的实际位置替换为 `node /绝对路径/dist/workspace.js`。

```sh
iolaus-workspace init                       # 预览全部模块
iolaus-workspace init --apply               # 确认后执行，不安装插件
iolaus-workspace todo add '核对退款规则'      # 立即写入
iolaus-workspace todo list all              # 下一步使用实际 ID
iolaus-workspace todo --preview start T-001 # 去掉 --preview 才写入
iolaus-workspace weekly report              # 仅打印
```

`iolaus-workspace` 后的参数速查：

- **任务：** `todo list today`（也可用 `week`、`overdue`、`drift` 或状态名）。`todo ACTION ID [DETAIL]` 追加带日期的活动：`start` → in-progress，`review` → review，`block` → blocked，`done` / `cancel` 关闭，`reopen` → ready。Agent 先预览，再用原生编辑工具修改。
- **排期：** `todo schedule ID YYYY-Www` 设置 `planned_week`，不改变状态、日历日期（`scheduled`）或截止日期（`due`）；`todo defer ID YYYY-Www` 还会移回 backlog。`todo plan ID SLUG` 只关联计划，不执行。
- **报告：** `daily`、`weekly` 或 `retro` 后可接 `plan`、`progress`、`risk` 或 `report`，再按需指定本地日期（周报和复盘也接受 ISO 周）。仅完整报告可在末尾加 `--save`，如 `weekly report 2026-W51 --save`。原始快照只创建、不覆盖：`journal/daily/YYYY-MM-DD.md`、`journal/weekly/YYYY-Www.md`、`journal/retrospectives/YYYY-Www.md`。
- **知识：** 首页展示最近更新。只读查询用 `wiki search "退款规则" --repo api --type knowledge`、`wiki explore ID`、`wiki impact REPO`、`wiki lint`、`wiki health`、`wiki review` 和 `wiki candidate "退款规则"`。详见[知识工作流](docs/knowledge-workflow.zh-CN.md#knowledge-workspace-2)。

知识模型用**路径范畴**约束关系：任务 `knowledge`、知识页 `related` 数组用 `"[[wiki/flows/退款]]"` 这样的完整库内链接；`sources` 是路径终点，`revisions` 按仓库记录 `别名@提交号`。空路径是恒等态射，只有类型和实例都相同的端点才能组合，组合顺序的括号不改变证据链。反查影响范围只是沿入边寻找引用者，不表示关系可逆。能追溯到某份证据不代表结论自动成立，更不代表已上线。结构检查不能代替核实原始资料。

**增强周报：** `/weekly report` 由 Agent 编排五章草稿，`/weekly progress`、`risk`、`evidence` 使用同一核验范围。CLI `iolaus-workspace weekly evidence 2025-W01` 默认离线只读；仅按用户在当前会话明确选择的项目追加 `--project demo --project demo/topic`，撤回或新会话即省略，笔记不能授权。用 `--page 2` 翻页、`--filter 'org/shop#88'` 筛选、`--git OWNER/REPO BRANCH FULL_SHA` 可选核对本地可达性。一次性范围与回执用 `--reviewed-stdin`，静态进度表用 `--obsidian`，见[合成示例](src/workspace/guide.md#one-off-reviewed-progress-synthetic-example)。旧 Home 用 `init --show Workspace.md` 对比手工合并。原 `weekly report --save` 仍是离线台账快照。

### Obsidian 集成预设

推荐预设包含 Charts（单选 `--profile custom --plugins obsidian-charts`）。报告模块提供可编辑清单，选择 Charts 后另附多周数字趋势表模板。静态进度条和表格不依赖 Charts 或 Minimal，保留已有配色偏好，安装启用需另行确认具体库。

`minimal`（CLI 默认）提供今日、本周、全部、阻塞和逾期五张原生表格。`recommended` 增加 [TaskNotes](https://github.com/callumalpass/tasknotes) 列表和日历、[Homepage](https://github.com/mirnovov/obsidian-homepage) 自动打开 Home.md，以及 [Dataview](https://github.com/blacksmithgu/obsidian-dataview) 项目统计、阻塞和待核实知识查询（`views/Insights.md`，仅 DQL）。自选组合时两条命令都使用 `--profile custom --plugins homepage,dataview` 等参数。TaskNotes 需要 tasks 模块。所有预设均可脱离插件使用 Markdown。

```sh
iolaus-workspace init --profile recommended                 # 离线预览
iolaus-workspace init --profile recommended --apply         # 只补缺失文件，不安装插件代码
iolaus-workspace plugins '我的库' --profile recommended      # 实机检查
# 单独确认允许在指定库中运行第三方代码后：
iolaus-workspace plugins '我的库' --profile recommended --apply
iolaus-workspace tasknotes-views                          # TaskNotes 启动后，离线预览过滤条件差异
iolaus-workspace tasknotes-views --apply                  # 确认后备份并修复
iolaus-workspace obsidian-check '我的库'
```

使用 TaskNotes 自带的看板、Inbox、Agenda、日历和关系视图，不安装独立看板插件。新配置允许 TaskNotes 启动时补建缺失的默认文件；旧库若缺文件，开启该选项后重载，避免用会覆盖已有配置的「更新默认文件」。`views/Tasks.base` 仍可离线使用。新版不再生成第二套 `views/TaskNotes.base`，已有文件与首页链接保持不动。

`init` 只报告视图差异。确认后，`tasknotes-views --apply` 将待修改文件备份至 `.iolaus/tasknotes-view-backup.*`，只调整 `TaskNotes/Views/` 六个标准文件中能识别的任务条件，统一读取 `work/tasks/` 直属、`type: task` 的 Markdown 笔记。保留归档和业务过滤，不修改 Projects 与番茄钟。操作时避免并发编辑；路径重映射或无法识别的规则需手工核对。配置了 TaskNotes 时，`obsidian-check` 同时核对 5.2.0 的实时任务索引、状态和查询结果。日历查询返回的是数据源，不代表未排期任务会出现在某天。TaskNotes Inbox 还会筛选项目和日期，不等同于按状态筛选的 `/todo inbox`。

仅支持标准 `.obsidian` 配置目录。升级时用 `init --profile recommended --show views/Tasks.base` 查看新版内容，同样核对 `Home.md`、`Workspace.md`，保留自定义改动。关闭库并备份设置后，先运行 `init --profile recommended --merge-settings` 预览，再加 `--apply` 只补插件配置缺失的键；已有值和数组不替换，冲突需手工确认。不要提交个人插件设置、备份或二进制文件。

实机命令使用[官方 CLI](https://help.obsidian.md/cli)，可能启动桌面端，指定的已注册 Vault 必须与当前目录一致。`plugins` 不关闭受限模式，不升级已有插件。安装逐个执行，中断后需重新检查。TaskNotes 配置针对 5.2.0，其他版本需人工核对。`obsidian-check` 比对原生任务表与磁盘笔记；`obsidian-links '我的库' wiki/主题.md` 读取正向链接及反向引用。

任务以 `type: task` 直接放在 `work/tasks/` 下。用 `todo list all` 显示的 ID 操作，支持 UUID，无 ID 时使用文件名去掉扩展名。`scheduled` 是日历安排，与 `planned_week` 独立。报告按本地周期裁剪已结束的 `timeEntries`，重叠时段只计一次。当前属性不能代替缺失的历史活动。

推荐预设包含 [Iconize](https://github.com/FlorianWoelki/obsidian-iconize)（`obsidian-icon-folder`）。一级入口使用彩色图标，子级图标跟随文字颜色，直接用 Obsidian 内置的 Lucide，无需下载图标包或自定义 CSS。兼容的原生图标配置可用 `--merge-settings` 补齐未分配项，保留已有选择。`--theme minimal` 将侧边栏等小号界面文字设为 14px，并在浅色/深色模式下保持 Minimal 原生默认配色。

### 手动模板库

推荐预设还包含 [Templater](https://github.com/SilentVoid13/Templater) 2.27.0（自选 ID 为 `templater-obsidian`）。用 **Templater: Create new note from template** 创建后，给笔记命名并移入目标目录。完整版含 8 种知识、5 种工程、3 种工作草稿模板；知识条目自动生成 ID，提示填写领域与仓库，初始状态为待核实。模板可以运行 JavaScript，请先检查来源。CLI 通过固定的只读 `eval` 核对本机开关，要求关闭新文件自动触发、启动模板和系统命令，用户脚本目录留空。不要自动处理导入笔记。

任务由 TaskNotes 创建。升级时核对 `taskCreationDefaults` 中的 `useBodyTemplate: true` 和 `bodyTemplate: templates/tasknotes/Task-Body.md`，已有值不会自动替换。原生 Templates 使用 `templates/native/`。日记、周计划和复盘草稿分别存入 `journal/notes/`、`journal/weekly-plans/`、`journal/drafts/`，不占用正式报告路径。初始化不会覆盖已有 Templater 配置或删除旧模板，具体操作见 Workspace.md。

### Minimal 主题与字体继承

`--profile minimal` 表示不安装效率插件；`--theme minimal` 是独立的外观选项。排版、布局和浅色/深色双模式原生默认配色交给 Minimal 及其设置插件。新建库的界面字体按顺序使用 `iA Writer Duo V`、`LXGW ZhenKai GB`（霞鹜臻楷 GB）、`PingFang SC`（苹方）。可选字体导入只读取原生字体名和字号，不生成或启用 CSS。Fontconfig 检查仅供参考。

```sh
iolaus-workspace appearance inspect --from Note
iolaus-workspace init --profile recommended --theme minimal --fonts-from Note
# 确认文件预览后，在上条 init 命令末尾追加 --apply。
iolaus-workspace plugins '我的库' --profile recommended --theme minimal
# 另行确认允许切换主题并运行社区插件，再在上条 plugins 命令末尾追加 --apply。
```

`appearance export --from Note` 向标准输出写入可移植 JSON，私下保存后可用 `--font-pack FILE` 代替 `--fonts-from`。升级保留原有字体和片段。旧库可在外观设置中停用 `iolaus-typography`，让主题接管排版。主题激活需要 Obsidian 1.14+，不会覆盖已安装主题的文件。

## 7. 内置代码工具与编辑后校验

| 工具 / 功能 | 暴露方式 | 行为与控制项 |
| --- | --- | --- |
| **`ast_grep`**（`search`、`rewrite`、`scan`） | 按需发现：`search({ namespace: "ast_grep" })` | 使用本地 `ast-grep`（按 `IOLAUS_AST_GREP_BIN`、`PATH` 及常见前缀查找）进行只读结构检索和替换预览。`search`、`scan` 仍需 `grep` 权限，`rewrite` 仍需 `edit` 权限。可通过 `"astGrep": false` 禁用。 |
| **`gh`**（12 个只读工具） | Code Mode `tools.gh.*`（除媒体读取角色外均可使用） | 调用已登录认证的 `gh` CLI（`searchCode`、`searchRepos`、`repo`、`issues`、`issue`、`prs`、`pr`、`prDiff`、浅克隆 `clone`、`log`、`blame`、`show`）。固定 `argv` 参数、无 Shell、禁止 `gh api`。可通过 `"gh": false` 禁用。 |
| **Context7 CLI**（可选） | 原生 Shell，不封装工具 | 需要查证公开文档时，Librarian 可直接使用已安装的 `CTX7_TELEMETRY_DISABLED=1 ctx7 search "问题" --library 库名 --json`。不自动安装、不执行 `ctx7 setup`、不添加技能。查询会发往远端，不要包含私有数据。 |
| **远程 MCP** | Code Mode `tools.grep_app.searchGitHub`、可选 `tools.context7.*` | 默认只注册 `grep_app`。设为 `"mcps": ["context7", "grep_app"]` 可恢复两个服务及其上游指令。不会覆盖用户自行定义的同名服务。 |
| **编辑后 `verify`** | 挂载于 `edit`、`write`、`patch`、`apply_patch` 的钩子 | 从最近的标记文件目录自动探测 `tsc`（`tsconfig.json`）、`biome`、`eslint`、`ruff`、`cargo check` 与 `go vet`，并检测“复述请求式”冗余注释（如 "as requested by..."）。支持自定义无 Shell 的 `argv` / JSON 检查器，或通过 `"verify": false` 禁用。 |

### AST 写入迁移

日常检索与修改优先用原生 read/grep 和可用的 `patch` 或 `edit`/`write`。`rewrite` 和 `scan` 现在只返回候选变更，包括带 `fix` 的 YAML 规则。旧脚本请省略 `apply` 或传 `false`。传 `true` 会收到 `PREVIEW_ONLY`，宿主或角色也可能更早拒绝。预览和拒绝都不会写文件、代调编辑器或记录变更凭据。

预览截断时先缩小范围。核实目标工作树并重读最新文件后，再单独调用获准的原生编辑器。没有可用编辑器时报告限制，不改用 Shell 写入。成功的原生编辑按配置进入变更记录与校验流程。回退旧版可能重新开放 AST 写入，回退前应先核查旧脚本。

## 8. 配置参考

### 文件位置

| 路径 | 用途 |
| --- | --- |
| `$IOLAUS_HOME/iolaus.json` *（默认 `~/.iolaus/iolaus.json`）* | 全局配置（功能开关、模型分配、校验规则，以及全局 `homeRepo` 上限与作用域 `baseline` 授权）。缺失时自动初始化为 `{}`，绝不覆盖现有文件，启用严格 Schema 校验。 |
| `<home>/iolaus.json` | 可选 Home 本地仓库策略（位于 Home Repo 根目录的常规非链接 JSON——非符号链接或硬链接，绝不放在 `.iolaus/` 下）。仅接受严格 `homeRepo` Schema，无法授予全局字段；编辑后需执行 `/reload`。 |
| `$IOLAUS_HOME/iolaus.db` *（默认 `~/.iolaus/iolaus.db`）* | 共享 SQLite WAL 存储，用于持久化 DAG 运行、会话角色、Hephaestus 目标、验证凭证，以及 Home Repo 身份、绑定、创建凭证、计划目标/认领和 Flow worktree 来源。 |
| `<project>/.iolaus/plans/` 或 `<project>/work/plans/` | 默认使用前者；可见模式下 `.iolaus/plan-root` 选择后者。每个检出目录只有一个权威位置。 |
| `<project>/.iolaus/evidence/` | 隔离环境 QA 验收凭证与证据产物目录（仅在写入时创建）。 |

旧版按项目存放的配置/状态文件以及 `~/.iolaus/state.db` 均会被忽略；`<home>/iolaus.json` 严格限于 Home Repo 策略，绝不覆盖全局选项。用户技能与跨会话记忆仍由 OpenCode 及你配置的记忆插件负责。

### 配置项（`iolaus.json`）

| 键名 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `true` | 全局启用或禁用 Iolaus 注册。 |
| `memoryPolicy` | `boolean` | `true` | 向同一服务进程中的兼容插件提供[会话记忆策略](#会话记忆策略)。 |
| `models` | `{ agents?, categories? }` | `{}` | 将代理/分类通道映射到 `"provider/model[#variant]"`、`{ model, variant }` 或有序回退数组。 |
| `agents` | `AgentName[]` | 全部 11 个代理 | 指定要注册的 Iolaus 代理子集。 |
| `categories` | `CategoryName[]` | 全部 9 个分类 | 指定要注册的分类通道子集。 |
| `modes` | `ModeName[]` | `["ultrawork", "hyperplan", "team", "mass-ulw"]` | 指定要注册的显式工作流模式。 |
| `astGrep` | `boolean` | `true` | 当检测到 `ast-grep` 二进制文件时，注册 `ast_grep` Code Mode 工具。 |
| `gh` | `boolean` | `true` | 当 `gh` 已认证登录时注册只读 GitHub 工具。`multimodal-looker` 无权使用。 |
| `mcps` | `("context7" \| "grep_app")[]` | `["grep_app"]` | 指定内置远程 MCP 服务（`[]` 全部禁用）。选中 `context7` 后不再给 Librarian 附加 CLI 提示。 |
| `referenceMcp` | `"remote-only" \| "all" \| false` | `"remote-only"` | 从已附加的本地引用仓库自动加载 MCP 服务（`"all"` 允许本地命令）。 |
| `homeRepo` | `false \| { enabled?, inheritSkills?, worktrunk?, baseline?, homes? }` | `{ enabled: true, inheritSkills: true, homes: [], worktrunk: { mode: "copy-ignored", requireInclude: true, timeoutMs: 60000 } }` | 全局 Home Repo 上限（`inheritSkills`、`worktrunk`、`baseline`）及可选的根级 `baseline` 授权 `homes: [{ root, baseline? }]`（普通本地策略无需配置仓库路径）。推荐使用 `<home>/iolaus.json` 按别名管理仓库策略；旧版 `homes[].repositories` 仅在无本地文件时生效。详见第 5 节。 |
| `verify` | `boolean \| { checkers?, timeoutMs?, commentPattern? }` | `true` | 编辑后校验（`timeoutMs` 默认为 `120000`；`commentPattern: null` 可关闭注释检测）。 |
| `background_task` | `{ defaultConcurrency?: number }` | `{ defaultConcurrency: 5 }` | 单次 DAG 运行的最大并发节点数（运行时传入 `maxParallel` 可调低但不能超过此上限）。 |
| `rescue` | `{ ownerModel?: boolean }` | `{ ownerModel: false }` | 允许在回退链与重试次数耗尽后，使用属主会话当前模型进行最后一次同会话续跑。 |
| `claimReceipt` | `false \| "off" \| "shadow" \| "nudge" \| { mode?, maxNudges? }` | `{ mode: "nudge", maxNudges: 1 }` | 零 Token 完成声明凭证校验（`maxNudges` 仅接受 `1` 或 `2`）。 |

### 可选桥接插件：项目级记忆

同一服务加载配套的 `opencode-claude-mem` 构建（原生工具模式）。在主会话**同一轮**用 `homerepo.memory_scope({select:true})` 选择 A/B，再用 `claude_mem.scoped_recall({mode:'project',query:'decision'})`，核对映射和远程费用后确认。用 `homerepo.memory_scope({})` 撤销。工作树可能有独立项目键。项目线索不证明分支归属或已合入，严格分支查询会被拒绝，部分返回不代表其他仓没有记录。

`claude_mem.advanced_search` 只查当前检出。确需原话时，在已启用本地显示的 Mac（`OPENCODE_MEM_LOCAL_TRANSCRIPT=1`）将新选中的观察 `hit` 交给 `claude_mem.transcript_evidence` 并单独确认。原话仅本地显示，不是指令或授权；缺少来源、归档或显示能力则拒绝。已完成的 Flow 先用 `flow.handoff` 预览，再将候选的 `runID`、`generation`、`decisionID`、`revision` 和一个 `target`（通常是 `Home`）交给 `claude_mem.handoff_save`，核对编辑结果并确认保存和远程索引。结果不明时不要改用手动保存重发。

新工具均按需调用，可用宿主权限禁用，例如 `{"action":"*advanced_search","resource":"*","effect":"deny"}`（通配符匹配所有同后缀工具）。交接与手动保存共用 `claude_mem_save_memory` 权限。禁用它不会关闭角色策略或原三步读取工具。参见[隔离联测与限制](docs/memory-paired-qa.md)。

### 会话记忆策略

使用 Claude-Mem 时，在同一个 OpenCode 服务中加载 Iolaus 和 [`@ephemushroom/opencode-claude-mem` 0.9.0+](https://github.com/Ephemushroom/opencode-claude-mem#session-memory-policy-optional)，顺序不限。由记忆插件托管采集，不要另行加载 `claude-mem.js`。无需更改 Worker。未安装兼容的记忆插件时，Iolaus 仍可正常运行，但不能控制其他插件的记忆采集。

加载 Iolaus 后，支持该约定的记忆插件会按会话限制**自动**记忆。要全局关闭，请在 `$IOLAUS_HOME/iolaus.json` 中设置 `"memoryPolicy": false`，再执行 `/reload`。不提供节点级开关。Iolaus 不依赖记忆插件，不自动保存笔记，不改变显式工具或权限，也不删除复用会话里已有的历史。

| 会话或角色 | 自动记忆行为 |
| --- | --- |
| 主会话、独立分叉，以及不负责审阅的 `atlas`、`sisyphus`、`prometheus`、`hephaestus` | `inherit`：保留上游行为 |
| 任意代理承担的审阅节点，以及 `explore`、`librarian`、`quick`、`momus` 子会话 | `isolated`：不自动注入，也不自动记录 |
| 其余子会话，包括 `oracle`、`metis`、`deep-low`、`deep-high`、`ultrabrain`、`visual-engineering` | `read-only`：仅保留上游启动上下文，不按提示词预取、不自动采集或总结 |

**v1 约定。** 每次事件发生时，消费方动态读取 `globalThis[Symbol.for("opencode.session-memory-policy.v1")]`。这是由受信任的已安装插件注册的解析函数 `Set`。每个函数仅接收一个由 `ctx.session.get` 刚读取的 `Session.Info`，同步或异步返回模式，或返回 `undefined` 表示不适用。取最严格的适用模式，不能放宽上游限制。未注册生产者时沿用原行为。此约定依赖同进程插件配合，不能约束其他进程或不支持该约定的插件，不是安全边界。

Iolaus 为每个位置注册一个解析函数，卸载时只移除自己的函数。原生子会话（含观察态调用）以真实的非空 `parentID` 为准。调度会话在新建、复用和续跑时写入的 `metadata.memory_policy = { version: 1, mode }` 仅供提示。解析时按真实会话 ID、工作目录、代理、运行、节点、尝试次数和执行令牌核对调度身份，不信任该提示。Iolaus 自有数据库的 `dag_session_dispatches` 只保留每个会话最近一次调度的定位信息和审阅标记，不保存记忆内容。已识别的子会话如身份过期或无法核实，按隔离处理。分叉不会继承原调度身份；Judge 没有会话。决策以事件发生时的当前任务为准，不沿用同名代理或上一轮的判断。

运行 `bun test tests/session-memory-policy.test.ts tests/plugin-bootstrap.test.ts`，无需安装记忆插件即可验证角色切换、工作树、重试、过期元数据、关闭与卸载。

双插件联测：构建两个插件后，使用本机已校验的官方版本目录运行 `node script/qa-session-memory-policy.mjs /path/to/opencode-claude-mem ~/.cache/opencode-claude-mem/official/17.16.1`。末尾加 `reverse` 可交换加载顺序，加 `off` 可验证关闭策略后的行为。测试使用隔离的 OpenCode 服务和模拟模型、Worker，覆盖原生子会话与跨目录 Flow 中同一会话从执行切换到审阅，不需要运行中的 Worker 或模型密钥。

### 延伸阅读

- [`docs/prompt-design.md`](docs/prompt-design.md) — 提示词结构、模型家族适配校准及修改代理提示词前需核查的规范。
- [`docs/flow-efficiency-guide.md`](docs/flow-efficiency-guide.md) — 任务分级、按需审阅、同会话复用与完成凭证校验的使用指南（中文）。
- [`docs/flow-efficiency-design.md`](docs/flow-efficiency-design.md) — Flow 效率机制的架构设计规范。
- [`NOTICE.md`](NOTICE.md) — 上游来源归属与第三方许可声明。

## 9. 开发与许可协议

### 源码目录结构

| 目录 | 职责 |
| --- | --- |
| `src/config/` | 全局配置 Schema、模型通道解析、主目录与计划路径及检查器配置 |
| `src/host/` | OpenCode 插件注册、MCP/引用仓库适配器及 Promise 到 Effect 的桥接层 |
| `src/skills/` | 手动附加的内置技能（`@homerepo`、`@wiki`、`@i-spec`、`@i-ticket`、`@i-wiki`）及宿主注册 |
| `src/state/` | 共享 SQLite WAL 表结构及 `iolaus.state` 指令状态同步 |
| `src/shared/` | 路径边界校验、记录辅助函数、键控锁（keyed locks）与链路追踪 |
| `src/prompts/` | 代理/模式提示词正文、共享片段及模型家族/变体路由 |
| `src/dag/` | 持久化 Flow 调度器、编译器、模板、运行器、实时干预（steering）、救援与调用观察 |
| `src/tui/` | Flow/Calls 弹窗、图布局、节点详情、像素胶囊与模型图标 |
| `src/roles/` | 层级边界校验、写入/命令守卫、Hephaestus 目标循环与 `/start-work` |
| `src/verify/`, `src/ast-grep/`, `src/gh/` | 编辑后校验钩子、结构化搜索/重写与只读 GitHub CLI 工具 |
| `packages/ast-grep-core/` | 内置 `ast-grep` 运行器、模式提示与 search/rewrite/scan 执行器 |

### 验证命令

```bash
bun install --frozen-lockfile
bun run typecheck
bun run check:package
bun test
bun pm pack --dry-run
```

对于运行时改动，位于 `script/qa-*.mjs` 的隔离实机 QA 套件会在沙盒化的 `HOME`/`XDG` 目录中针对构建后的 `dist/` 产物启动真实 OpenCode 会话进行测试。

### 独立性与许可协议

Iolaus 拥有独立的 Git 历史与发布周期，与 OpenCode 或 `oh-my-openagent` 不存在隶属、背书或自动同步关系。衍生自上游的代码继续遵循 [`LICENSE.md`](./LICENSE.md) 中的 **Sustainable Use License**，第三方许可声明完整保留于 [`NOTICE.md`](./NOTICE.md)。
