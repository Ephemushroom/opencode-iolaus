# OpenCode 2.7 · 运行时适配

## Explore 与权限

2.7 的 Explore 在默认拒绝的规则集里开放 `execute`。Iolaus 接管提示词时保留该列表及用户限制，网页通过 Code Mode `fetch()` 读取，仍受 `webfetch` 控制。无需添加全局通配允许。`execute` 不等于写权限；内部 `opencode_api` 与外部网页分开判定。Iolaus 角色和受管后代默认拒绝内部 API，使用 `subagent`、Flow 和 Home Repo 的受管入口。独立原生会话保持宿主策略。角色限制不是对任意系统 Shell 命令的沙箱。

Iolaus 的本地文件权限检查将相对路径和绝对路径视为同一目标的不同表示，按原始规则顺序取最后匹配项。工作区外仍须明确允许 `external_directory`，不能借用当前会话的相对路径授权。

## 后台工作何时结束

原生 Subagent Join 会暂缓成功报告；一次 `session.wait` 只说明没有活跃执行。Scheduled Flow 使用独立 Session，不能假设原生 Join 代为等待。`src/host/background-work.ts` 按实例共享的 Iolaus 数据库路径划分进程内观察状态，监听作业及 Inbox；`src/dag/quiesce.ts` 在模型执行结束后等待可识别的阻塞工作，并重新检查报告唤醒的执行及后代。空闲钩子只观察，不能在钩子中等待同一会话的新报告。

- 节点保持 `running`，RPC `settling` 列出仍在等待的作业种类。终端图显示 Settling，节点详情说明原因。此时下游节点及依赖验证仍须等待。
- 用 `persistent: true` 仅标记交付后仍需使用的服务。临时测试、构建、检查不要标为持久。后台完成不等于测试通过，验证仍需独立证据。
- 取消请求不等于外部进程已退出。不能确认停止时保留错误，不释放团队交付保护。宿主的暂缓报告可能包含多轮回复，按当前尝试的回复边界读取结果。
- `experimental.job.updated` 非持久事件。恢复时会额外检查可见工具记录、宿主压缩检查点及结构化报告；仍缺少报告时停止自动续跑，不重发原任务。检查点不是完整作业清单，已被宿主裁剪且没有可见记录的状态无法凭空恢复。旧宿主不具备全部 2.7 信号。

## 项目身份

在 `/project status` 或 Projects 详情中，OpenCode 规范化的技术项目 ID 只用于诊断。只保存其摘要，不读远端凭据；相同 ID、曾经移动的目录、不同的本地 Git 身份只产生检查提示。仍以 Home、业务项目 ID、Git commonDir 和具体 worktree 身份验证归属，不自动合并目录、不继承权限。比较需要曾观察过对应位置；没有提示不代表不存在其他副本。

## 验收

构建后使用两个不同的新目录运行 `node script/qa-opencode-270.mjs .iolaus/evidence/opencode-270/permissions` 和 `node script/qa-join-270.mjs .iolaus/evidence/opencode-270/join`。均使用隔离宿主和回环模拟模型，不调用付费模型。第二个脚本的 `--baseline` 模式仅用于复现升级前提前结算，配合 `IOLAUS_QA_PACKAGE_ROOT` 指向旧版构建。

参考：[发布说明](https://github.com/anomalyco/opencode/blob/v2.7.0/CHANGELOG.md)、[报告暂缓与重启](https://github.com/anomalyco/opencode/blob/v2.7.0/packages/core/src/session/execution/subagent-report.ts)、[路径权限](https://github.com/anomalyco/opencode/blob/v2.7.0/packages/core/src/permission/policy.ts)。
