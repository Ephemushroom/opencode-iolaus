# Workspace Projects · 跨会话项目

在同一 Home 里，Project 用一个稳定 ID 把业务说明、会话、Flow 和各仓交付工作树联系起来。它不等于 OpenCode 的代码目录，也不要求预先建 Plan、装 Obsidian 或开启记忆插件。临时问题可以完全不加入项目。

## 从一个需求开始

在 Home 的顶层会话中逐行使用：

```text
/project new studio-models Studio 模型接入
/project focus studio-models
```

第一行以不覆盖方式创建 `work/projects/studio-models.md` 并加入当前会话，**不会创建分支**。第二行只设置 Home 的候选焦点，不会把别的会话切到这个项目。新会话从侧栏打开 **Projects**，在目标行点 **Join**，也可以输入 `/project join studio-models`。`/project leave` 退出并停止自动提示；`/project unfocus` 取消整个 Home 的焦点。已有项目直接 join，不用 new。

在原件中维护目标、范围、验收标准、共同约束、已确认决策。使用小写英文、数字及单连字符组成的 ID，最长 56 个字符；标题可用中文。旧版无 frontmatter 的同名项目笔记可直接用；如声明 `type` 和 `id`，必须分别为 `project` 和文件名去掉 `.md`。不跟随链接文件，单份笔记上限 128 KiB。TaskNotes 的 `projects: ["[[work/projects/studio-models]]"]` 及有效计划链接可用于汇总，不授权路由或执行。

已加入项目或通过交付工作树识别项目时，Agent 在模型调用前读取最新说明。通过权限和文件校验后，插件按原顺序注入完整 Markdown 正文，不重排章节、不截断正文或序列化后的 JSON，也不改写会话历史。128 KiB 上限按整个文件（含 frontmatter）的字节数计算；超限时不读取正文，而不是注入残缺内容。仅有 Focus 或本地文本匹配（ID、标题、目标和范围）时，只提供最多四个候选的 ID 与标题，不注入正文。

已加入会话新建的 Flow（包括 Team）按当时的说明版本关联，受调度的执行者发现版本变化会收到差异提醒，不会自动改写任务。加入或切换不追溯变更历史运行。项目不授予其他会话的 Flow 控制权，也不改变 Atlas 工单、计划权限和审核规则。

## 会话移动与临时工作树

例如主交付树为 `studio-models`，另在同仓建 `studio-visual-qa` 做验收。会话从 Home 移到第二棵 Git 工作树的根目录时，Iolaus 按 Git 共同目录查找唯一的 Home 本地引用，再核对工作树双向链接、实时引用和当前访问权限。**同一会话保留已加入的项目；新会话看到同一份列表和 Focus，可直接点击加入。** 这不会把临时树登记成交付目标，也不自动切分支。临时树的直接改动不会因此纳入交付验证，仍须单独检查集成结果。

已有精确交付绑定优先；独立维护 `work/projects` 或已有自身 Home 引用的工作树保留本地作用域。未绑定的工作树不能通过项目名、路径前缀或远端 URL 猜测 Home。若有多个 Home 引用、绑定失效或权限不足，请从目标 Home 检查；若宿主不能验证实时引用，先打开原 Home，再按 `r` 刷新。此类错误在侧栏用 `Projects ?` 表示，而不是将上一次的列表留作可操作内容。工作树中可加入、离开或释放自己的占用；新建、设置焦点、归集交付目标和关闭仍需回到 Home。

## 每仓一个交付目标

先检查现有分支。可让 Agent 在授权后通过 `homerepo.create` 以各仓约定基线建独立工作树，默认分支建议 `feat/studio-models`。已有干净或有本地改动的 linked worktree 均可按实际分支归集，主检出、受保护分支、冲突绑定或失效目标不可接管。到一个新仓库再加入一个，不需要一次确定所有仓库。

```text
/project adopt studio-models studio
/project adopt studio-models cf
/project adopt studio-models model-gateway feat/existing-adapter
/project claim studio-models cf
/project release studio-models cf
```

`adopt` 只登记现有目标，保留原有历史，分支省略时按 `feat/<id>` 查找。在 Home Repo 中可通过 `homerepo.resolve` 的 `binding: {task: "prj-studio-models"}` 查询各仓。`prj-` 是项目约定前缀；不要为普通任务复用它。进入唯一、身份可验证且允许访问 Home 的目标工作树时，可通过目录识别项目。手工 Flow 使用确认过的 reference + directory；已有目标不要再加 `worktree: true`。`/start-work` 仍须按计划显式指定 `**Worktree:**` 等选择器。

在 Home 会话中先 claim 再直接编辑，结束后 release。占用期间其他会话不能再次占用或通过受保护的文件编辑工具写入；派发子会话写入同一目录或执行 `/start-work` 前先释放。需要并行时为并发执行者分配独立工作树。占用是协调机制，**不拦截任意 shell 命令、外部编辑器或人工 Git 操作**。`/project adopt studio-models --session <sessionID>` 只登记同工作区的历史会话，不接管它的当前工作、历史 Flow 或读取聊天正文。

## 终端操作

在已有会话中点击侧栏 **Projects**，或使用 `Ctrl+P` → `Iolaus` → `Projects`。TUI 中直接输入 `/project` 或 `/project list` 打开全部项目，`/project join` 只显示开放项目，无需填写 ID。补全列表中选择 **Iolaus Projects**；同名的聊天命令仍供其他客户端使用。原生面板和 Iolaus 的 TUI 斜杠命令直接使用插件 RPC，不向对话发送消息，也不请求模型。

点标题只预览，点行内 **Join** 加入或 **Switch** 切换。Joined 是当前会话，Focus 是工作区建议，Inferred 是工作树识别结果。方向键或 `j/k` 选项目，`Enter` 加入或切换，`l` 离开，`s/u` 设置或取消焦点，`n` 创建，`a` 归集已有分支，`x` 确认关闭或恢复。`r` 刷新，`f` 过滤，窄屏用 `d` 切换详情，`PgUp/PgDn` 翻页。

## 集成与验收

- `/project status [id]` 查看详情。`/project delivery [id]` 检查已登记工作树、HEAD、本地改动、占用及关联 Flow 的临时工作树。TUI 的 `/project review [id]` 和 `/project integrate [id]` 打开相同的只读报告；如需模型分析请另行发消息。不会合并或执行发布。
- 在当前组合上完成验证后，可用 `/project verify <id> <revision> <证据说明或链接>` 记录人工证据。使用详情中的完整交付 revision，不能用列表中的笔记 revision。项目原文、目标或提交变化，或出现阻塞时，旧记录标为 outdated。recorded 仅表示有该组合的记录，不证明测试、部署或业务验收成功。未登记的分支、运行环境变化和远端 CI 不会自动纳入本地检查。
- `/project close <id>` 解除会话和焦点归属，不删除 Markdown、Git 分支或工作树。先释放写入占用。`/project reopen <id>` 恢复可加入状态，不恢复旧授权或旧会话绑定。
- 对于已放弃、已删除或经人工确认以 squash 等方式集成的临时工作树，可以显式输入 `/project exclude <id> <runID> <原因>` 将已结算的该轮运行排除在交付检查外，保留历史和原因。`/project include <id> <runID>` 恢复检查。两者均使已有验证记录失效；不删除文件或改写 Git。

Agent 也可使用 Code Mode `tools.projects.inspect` 和 `tools.projects.manage`。只有原生顶层用户会话可以管理，所有入口共享同一服务和权限校验。项目运行态保存在 `IOLAUS_HOME/iolaus.db`，不会随 Markdown 跨设备复制。

## 工具权限与失败处理

- `inspect` 和 `manage` 只核对调用者、当前工作区权限和操作所需的业务条件，不读取聊天历史。后台通知、转发、压缩及恢复既不授予也不撤销工具权限。切换目录后按新位置重新校验 Home。子代理、Flow Worker、自动化、分叉和已归档会话不能直接调用这两个工具。
- Agent 可自主查询和协调已授权任务的 `claim` / `release`。用户已经明确要求的管理操作（例如测试通过后 `adopt` 或 `close`）不需要因为通知而再次确认。后台结果不是新的用户指令；`writable` 不代表任意操作已获同意。仍须遵守交付目标、占用、活跃执行与版本约束。项目身份不授予额外文件、Git、部署或删除权限。
- 只有把聊天文本当作 `/project` 命令执行时才核对直接用户来源及原始消息 ID，并对写命令去重。转发和合成消息中的命令不执行。原生面板继续使用 RPC。
- 失败时查看 `code`、`retryable` 和 `nextAction`。`STALE_REVISION` 先刷新并重新验证一次，不直接沿用旧证据；`TARGET_BUSY` 找占用者协调，`ACTIVE_EXECUTION` 等待执行结束通知。不要轮询。若暂时无法推进，报告阻塞并继续独立工作。
- 同一执行内，参数完全相同的写入第三次遇到同一错误时，工具会显式报错。每次都先检查实时状态，条件恢复即可成功。只读查询、其他操作和其他会话不受影响。
