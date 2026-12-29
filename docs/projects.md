# Workspace Projects · 跨会话项目

在同一 Home 里，Project 用一个稳定 ID 把业务说明、会话、Flow 和各仓交付工作树联系起来。它不等于 OpenCode 的代码目录，也不要求预先建 Plan、装 Obsidian 或开启记忆插件。临时问题可以完全不加入项目。

## 从一个需求开始

在 Home 的顶层会话中逐行使用：

```text
/project new studio-models Studio 模型接入
/project focus studio-models
```

第一行以不覆盖方式创建 `work/projects/studio-models.md` 并加入当前会话，**不会创建分支**。第二行只设置 Home 的候选焦点，不会把别的会话切到这个项目。新会话可以选 Projects 面板中的项目，或输入 `/project join studio-models`。`/project leave` 退出并停止自动提示；`/project unfocus` 取消整个 Home 的焦点。已有项目直接 join，不用 new。

在原件中维护目标、范围、验收标准、共同约束、已确认决策。使用小写英文、数字及单连字符组成的 ID，最长 56 个字符；标题可用中文。旧版无 frontmatter 的同名项目笔记可直接用；如声明 `type` 和 `id`，必须分别为 `project` 和文件名去掉 `.md`。不跟随链接文件，单份笔记上限 128 KiB。TaskNotes 的 `projects: ["[[work/projects/studio-models]]"]` 及有效计划链接可用于汇总，不授权路由或执行。

Agent 在模型调用时读取最新说明的有界摘录（最多 4,000 字符，优先决策、约束、范围和验收），不改写会话历史。Focus 和文本匹配只提供候选，不注入正文。已加入会话创建的 Flow 按当时的说明版本关联，受调度的执行者发现版本变化会收到差异提醒，不会自动改写任务。项目不授予其他会话的 Flow 控制权，也不改变 Atlas 工单、计划权限和审核规则。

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

在会话命令面板搜索 `Iolaus Projects: workspace projects`。有项目后可直接点击侧栏 Projects，Joined 是当前会话，Focus 是工作区建议，Inferred 是工作树识别结果。方向键或 `j/k` 选项目，`Enter` 加入或切换，`l` 离开，`s/u` 设置或取消焦点，`n` 创建，`a` 归集已有分支，`x` 确认关闭或恢复。`r` 刷新，`f` 过滤，窄屏用 `d` 切换详情，`PgUp/PgDn` 翻页。

## 集成与验收

- `/project list` 为轻量列表；`/project` 或 `/project status [id]` 查看详情。`/project delivery [id]` 检查已登记工作树、HEAD、本地改动、占用及关联 Flow 的临时工作树。`/project review [id]` 和 `/project integrate [id]` 以相同报告开始只读审查或集成分析，不会合并或执行发布。
- 在当前组合上完成验证后，可用 `/project verify <id> <revision> <证据说明或链接>` 记录人工证据。使用详情中的完整交付 revision，不能用列表中的笔记 revision。项目原文、目标或提交变化，或出现阻塞时，旧记录标为 outdated。recorded 仅表示有该组合的记录，不证明测试、部署或业务验收成功。未登记的分支、运行环境变化和远端 CI 不会自动纳入本地检查。
- `/project close <id>` 解除会话和焦点归属，不删除 Markdown、Git 分支或工作树。先释放写入占用。`/project reopen <id>` 恢复可加入状态，不恢复旧授权或旧会话绑定。
- 对于已放弃、已删除或经人工确认以 squash 等方式集成的临时工作树，可以显式输入 `/project exclude <id> <runID> <原因>` 将已结算的该轮运行排除在交付检查外，保留历史和原因。`/project include <id> <runID>` 恢复检查。两者均使已有验证记录失效；不删除文件或改写 Git。

Agent 也可使用 Code Mode `tools.projects.inspect` 和 `tools.projects.manage`。只有原生顶层用户会话可以管理，所有入口共享同一服务和权限校验。项目运行态保存在 `IOLAUS_HOME/iolaus.db`，不会随 Markdown 跨设备复制。
