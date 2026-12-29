# Review 2.1：何时审、如何验证、怎样读结果

普通修改先用实际测试与已有收据。需要 Review 才选择视角；需要验证操作顺序才建模。这里没有常驻的模型检查 Agent，不按文件数量自动加人，也不在每轮修改后自动跑模型搜索。

## 原生委派与并行修改

直接委派内置 `momus` 即可，不需要创建 Flow。用「审查当前 diff，检查异步提交后轮询是否会重复扣费」请求正式审查；用「只咨询：解释这个接口的取舍」请求建议。前者要求说明依据、范围和未验证项，以 `VERDICT: PASS` 或 `VERDICT: FAIL` 收尾，后者不要求裁决。识别依赖措辞，建议显式写出审查对象或「只咨询」。规划咨询仍遵守规划角色限制。

正式委派只从同一工作目录、直接父会话中匹配到该次委派的请求提取检查摘要。找不到匹配、权限不足或收据关闭时，不补造凭证。检查类别不是覆盖证明。系统指令不复制命令、日志、源码或任务原文。保持原生后台返回方式，不额外限制 Agent 的上下文、读取、工具调用或推理。

| 快照结果 | 如何处理 |
|---|---|
| `current` | 两次采样覆盖的本地内容相同。仍要判断证据是否支持结论；仅有一行 PASS 的原生回复标为 `unverified`。 |
| `stale` | HEAD、暂存区或工作区内容变化，哪怕 Git 仍显示同一个 `M`。不要采信旧 PASS；用同一子会话请求「增量复审：核对受影响路径、相关依赖和上轮阻断项」。旧 Finding ID 可以沿用。 |
| `unknown` | 未能完成对照，例如非 Git 根、读取受限、快照中断或外部目标不明。不能据此宣称内容没变；重新确认范围并请求完整审查。原生增量复审会保留上轮的覆盖缺口。 |

原生审查在子会话开始时取样，在父会话接收后台结果时给出提示，不改写子会话原文。Flow 中生成的 Momus Agent 实现或一般工作审查在发出任务前取样，结算时复核，包括可访问的绑定工作目录。确认内容变化，或原本有效的快照在结算时无法复核，都会使 PASS 节点以 `stale_review` 失败，阻止依赖继续；它不是缺陷裁决，不自动进入修复轮次。起初就无法建立基线时，`flow_inspect` 摘要显示 `reviewSnapshot: "unknown"`，详情见 `provenance.reviewSnapshot`，不改变原先的路由。Judge、规划评审和普通自定义节点不做这项 Flow 检查。

这是两个时间点的对照，不是持续监控或文件锁。快照比较 Git 索引、工作区变更、未忽略的新文件和已知收据路径。`/start-work` 还单独比对授权计划的 `spec.md` 和工单，无需为此读取整个外部 Home 仓库。若审查期间才通过 `read` 发现没有基线的忽略文件，会标明覆盖不足。无法保证覆盖外部服务、任意命令访问的依赖或两次采样间改过又还原的内容。没有可靠范围时按工作目录保守提示，可能包含无关变更。交付后再改动仍需重新核验。

## P1 · 先看基线

在源码仓库运行 `bun run bench:review`，对照 `61eb121` 的任务图、角色与评审提示长度、输入证据。`barePass` 是底层格式解析器的探针，不是最终准入。`annotated: null` 表示没有真实模型质量评测。三对 Team 故障/修复样例、输入格式和质量/成本口径见 [benchmark](review-benchmark.md)。脚本离线运行；真实模型对照需要另行授权。

## P2–P4 · 方法、证据与路由

| 角色 | 需要回答的问题 | 证据不足时 |
|---|---|---|
| Metis | 什么绝不能发生、什么必须能成功、依赖哪些假设？假设交付失败，最可能错在哪里？ | 保留不同来源的反例和分歧，给出能证伪各方观点的观察。高风险且开启评审的 Hyperplan 将原始质询和答辩一起交给 Metis。 |
| Momus | 从入口追到实际副作用；构造最小反例，再找守卫、事务和调用前提尝试推翻它。 | 区分已证实缺陷、推断与缺失证据；不能把模型反例直接当作代码故障。只审分配的轴，不代替用户审批。 |
| Oracle | 哪些解释相互竞争？哪项检查能区分？模型假设的原子边界是否真实？ | 说明什么证据会改变建议，不替调用方做实施。 |

`review: false`、`--no-review`、默认 Light 保持原有节点数。`/mass-ulw` 和共享 `/team` 不强制 Review。已启用的模板评审、Flow 简写以及直接咨询按中英文任务词和已有信号选取最多三个视角：安全、并发、恢复、状态、兼容、性能、交互、架构、测试。信号包括任务名、工单标题、变更文件名、已有调用符号等。选择器无需额外扫描仓库或请求模型。运行时新增的证据用于提示，不会追溯改变已选会话或授权。`/start-work` 的 Standards 仍只看规范。自定义原始节点保持作者指定的行为。

对于安全、并发、状态、恢复或明确独立审查，默认选择新会话。普通模板仍按原来的 Judge / Agent 默认值执行。模板自动从 Judge 切换到 Agent 前，宿主必须确认内置 Momus 的身份、全局编辑拒绝和调用者委派权限；同名用户角色、后置允许规则或无法验证时保留 Judge。启动时再次检查，权限漂移则拒绝。显式类型、会话选项优先。`review: {mode:"agent", session:"fresh"}` 适用于自定义 Flow；模板用 `review:"agent", reviewSessionMode:"fresh"`。Judge 没有工具。编辑权限约束不等于系统级沙箱，Shell 仍受角色约定和宿主权限限制。

例如 `ulw heavy 检查取消与重试竞态` 不会自动执行模型搜索。要确认当前宿主的实际路线，在 Code Mode 使用 `tools.flow.template({template:"ultrawork", tier:"heavy", task:"检查取消与重试竞态", dryRun:true})`，查看 `review` 的 `kind`、`review` 和 `sessionFrom`。离线基准展示策略候选，不能替代宿主准入。请求者明确跳过时不补审。

评审节点的 `provenance.receipt` 只带状态、变更文件数量、检查类别、缺失声明与未解决诊断数量，不带原始日志。复用会话时去掉重复的工作正文，单独保留凭证。`clean`、缺失或 `unverified` 都不是测试通过的证明。高风险生成式评审只回 `VERDICT: PASS` 会被拒绝，即使格式补正后也是如此；这不代表系统能自动判断任意非空文字为真。继续保留末行协议。整份失败报告若只包含 `Finding [TEAM-S04]: 触发条件、证据、影响、修复建议` 形式的不同阻断项，按排序后的 ID 集合判断重复失败。混合报告退回原文本比较。修复后只复核未关闭项和新回归。

## P5 · 按需调用

例如 `202 → poll`、`duplicate charge`、`status stuck` 会触发状态或恢复视角。若读过实现仍无法排除操作交错，并且工具可用，审查者会被提示建议一个具体的 Quick 检查，例如「取消后迟到的提交不能重复扣费」。建议不代表批准；实际调用仍需用户授权和工具权限，Deep 需要明确选择。下列预算属于有限模型检查器，不是 Agent 上下文预算。

对话示例：「只读审查并发取消，用 `verify.model` 检查 `team-cancellation`，对照 `wait-without-stop`。把反例映射到实际实现，区分模型证据和实测。」

Code Mode 先 `search({namespace:"verify"})`。工具不固定注入完整 schema，需 `iolaus_model_check` 权限明确允许。权限与全局 `verify` 自动文件检查开关相互独立。以下示例各自独立：

```js
return await tools.verify.model({action:"list"})
```

```js
const model = JSON.stringify({
  initial: [{phase:"idle", checked:false, cancelled:false}],
  actions: [
    {id:"Check", when:{phase:"idle", checked:false}, set:{checked:true}},
    {id:"Cancel", when:{phase:"idle"}, set:{phase:"cancelled", cancelled:true}},
    {id:"Commit", when:{checked:true}, set:{phase:"running", checked:false}}
  ],
  properties: [
    {id:"no-revival", kind:"safety", forbid:{phase:"running", cancelled:true}},
    {id:"can-start", kind:"reach", target:{phase:"running"}}
  ]
})
const check = await tools.verify.model({action:"check", model, tier:"standard"})
if (!check.witness) return check
return [check, await tools.verify.model({action:"replay", model, property:check.property, witness:JSON.stringify(check.witness)})]
```

故障轨迹为 `Check → Cancel → Commit`。正确模型要保留迟到提交这个操作，按当前状态区分成功和拒绝：正常提交要求 `phase: "idle"`，另设 `RejectLate` 在 `cancelled` 且 `checked` 时只清除旧读数。不要把复查与提交抽象为原子写，除非真实存储确实提供这项保证。

仅接受声明式 JSON 字符串或内置名称。初态为 1–32 个完整平面记录，字段集合相同且各有 1–32 个字段。值为布尔、安全整数或最长 80 个 UTF-16 单元的字符串。最多 128 条动作、1–32 项性质。模式是部分字段的相等条件，空模式匹配全部；`set` 同时覆盖指定字段。动作 ID 和性质 ID 分别唯一，键名及 ID 以英文字母开头，可含字母、数字、点、冒号、下划线、连字符，最长 64。拒绝重复 JSON 键、未知字段、外部脚本和路径。不要在模型中放密钥或会话正文。

| 档位 | 状态上限 | 最大首次发现深度 | 边上限 | 截止时间 | 返回上限 |
|---|---:|---:|---:|---:|---:|
| quick（默认） | 1,000 | 8 | 16,000 | 200 ms | 2 KiB |
| standard | 20,000 | 24 | 200,000 | 2 s | 8 KiB |
| deep（显式选择） | 200,000 | 64 | 1,000,000 | 15 s | 32 KiB |

每次返回一个反例。每个宿主运行环境最多两个并发 Worker，调用取消或超时会终止该 Worker。计算不在宿主主线程进行。常规输入最多 64 KiB；回放含模型及轨迹最多 128 KiB。还按字段数量和序列化键大小保守缩减最大状态数；这是图数据预算，不是操作系统内存配额。不能把超限后未发现问题理解为通过。

## P6 · 复用、故障注入与回放

```js
const name = "wait-without-stop"
const gate = await tools.verify.model({action:"mutate", name, tier:"standard"})
if (!gate.broken?.witness) return gate
const args = {action:"replay", property:gate.expected, witness:JSON.stringify(gate.broken.witness)}
return [gate, await tools.verify.model({...args,name}), await tools.verify.model({...args,name:"team-cancellation"})]
```

先验证健康模型，再要求故障模型违反指定性质，能回放的反例必须回放成立。预期：故障版本 `SteerAdmitted → WaitFailed → Dispatch`，正确版本拒绝这条路径。`never-dispatch` 违反可达性，没有一条路径能证明“不可达”，不能伪造轨迹。`exclusive-claim` 用两个成员的成功历史而非最后写入的 owner 作为状态。`tests/model-replay.test.ts` 将反例顺序带入实际 Team Board、Controller 和 SQLite 存储，宿主由可控测试替身提供；工具本身只回放模型，不执行仓库代码。协议有变化时先核实模型中的动作和原子边界，再复用结果。

## P7 · 特殊任务才使用高级验证

`{action:"check", name:"team-progress", tier:"deep"}` 加入死锁和响应性检查；`{action:"mutate",name:"dispatch-starvation",tier:"deep"}` 产生循环反例。`deadlock.terminal` 列出允许没有后继的状态模式，不会人为删除动作。`response` 表达每次达到 `trigger` 后必须在当时或未来达到 `target`；检查有限终止路径和无限循环，`weakFair` 只约束持续可用的具名动作。`witness.loop` 是循环起点在路径上的状态下标；活性反例不保证最短。触发条件若不可达，响应性质会空真，另加 `reach` 检查该前提。

`Proved` 仅表示在所写有限模型与假设下完整搜索通过；`Violated` 说明找到反例或证明目标不可达；`Bounded` 表示预算截断；`Unknown` 表示无法验证，含输入无效、权限、取消或资源不可用。`Sampled` 预留给采样，不由本次精确搜索产生。以上均不是人工 Gate 决策。方法参考 [Blood v0.0.25 的验证接口与证明边界](https://github.com/anomalyco/blood/blob/v0.0.25/pkg/verify/README.md)，没有引入 Blood 运行时。
