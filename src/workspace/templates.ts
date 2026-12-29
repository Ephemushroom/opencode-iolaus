export const weeklyChecklist = `# 迭代清单 · 可编辑草稿

复制到草稿后替换示例。Minimal 可增强显示；只有 [x] 表示完成，仍须核对证据。不修改 TaskNotes，正式快照只写状态文字。

- [ ] 待办：列出交付条件
- [/] 进行中：联调
- [x] 完成：核对测试回执
- [-] 取消：移除旧入口
- [>] 转交：安排发布窗口
- [?] 待确认：业务验收结果
- [!] 重点：核对回滚方案
`

export const weeklyTrend = `# 周末进度趋势 · 可选示例

以下数字仅演示格式，不是历史记录。复制后按同一迭代、方向和范围替换整表，只填已确认的周末整数百分比，不解析 HTML、不重算任务。范围变化或数据缺失时断开，用新笔记另起一表，不补值。未启用 Charts 时直接读表。

| | 示例 W01 | 示例 W02 |
| --- | --- | --- |
| 完成度 (%) | 40 | 80 |
^weekly-trend

\`\`\`chart
type: line
id: weekly-trend
layout: rows
beginAtZero: true
\`\`\`
`

const knowledge = {
  Concept: ["概念定义与适用范围", "正例与反例", "容易混淆的术语"],
  Architecture: ["系统边界与约束", "组件职责与依赖方向", "关键取舍与失效模式"],
  Flow: ["触发条件与参与方", "主流程与状态变化", "异常分支与补偿"],
  Contract: ["提供方、调用方与版本", "输入、输出与约束", "错误语义与兼容策略"],
  Repository: ["仓库职责与维护人", "代码入口与目录地图", "本地运行与验证方法"],
  Research: ["研究问题与假设", "方法、样本与对照", "观察结果与解释"],
  Incident: ["影响范围与持续时间", "时间线与处置记录", "根因假设与预防措施"],
  Runbook: ["适用场景与权限前提", "操作步骤与预期结果", "停止条件、回滚与升级求助"],
}

const engineering = {
  Project: ["目标", "范围与非目标", "关键决策与理由", "约束与依赖", "验收标准", "里程碑与负责人", "风险与下一步"],
  Meeting: ["参会人和会议目标", "议题与分歧", "达成的共识", "行动项、负责人和期限"],
  Decision: ["背景与约束", "备选方案与取舍", "决定与理由", "后果与重新评估条件"],
  Idea: ["谁遇到了什么问题？", "初步想法", "如何用最小成本验证？"],
  Proposal: ["现状与预期收益", "建议方案与替代方案", "成本、风险与退出条件", "需要谁决定什么？"],
}

const journal = {
  Daily: ["今日重点", "进展与阻塞", "明日第一步"],
  "Weekly-Plan": ["本周目标与完成标准", "时间安排与协作依赖", "暂不安排的事项"],
  "Retrospective-Draft": ["回顾周期与目标", "实际结果与依据", "保留、停止与尝试", "改进负责人和检查日期"],
}

const today = '<% tp.date.now("YYYY-MM-DD") %>'

function frontmatter(kind: string) {
  return `---
type: knowledge
id: K-<%* tR += crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("") %>
domain: <%* tR += JSON.stringify((await tp.system.prompt("所属领域") ?? "").trim()) %>
kind: ${kind}
aliases: []
created: ${today}
status: unverified
review_policy: on-change
repos: <%* tR += JSON.stringify((await tp.system.prompt("仓库别名（可选，逗号分隔）") ?? "").split(/[,，]/).map(s => s.trim()).filter(Boolean)) %>
last_verified:
sources: []
revisions: []
related: []
depends_on: []
---
<!-- 保存到 wiki/<domain>/。review_policy 可选 on-change、manual 或 historical。 -->`
}

function sections(headings: string[]) {
  return headings.map(heading => `\n\n## ${heading}`).join("") + "\n"
}

export function projectSections() {
  return sections(engineering.Project)
}

export function templateFiles(modules: ReadonlySet<string>): Record<string, string> {
  const files: Record<string, string> = {}
  for (const [name, headings] of Object.entries(engineering)) {
    files[`templates/templater/engineering/${name}.md`] = `记录日期：${today}` + sections(headings)
  }
  if (modules.has("knowledge")) {
    for (const [name, headings] of Object.entries(knowledge)) {
      files[`templates/templater/knowledge/${name}.md`] = frontmatter(name.toLowerCase()) +
        sections(["能回答什么问题", ...headings, "证据与局限", "待核实的问题"])
    }
  }
  if (modules.has("reports")) {
    for (const [name, headings] of Object.entries(journal)) {
      const date = name === "Weekly-Plan" ? '<% tp.date.now("GGGG-[W]WW") %>' : today
      files[`templates/templater/journal/${name}.md`] = `[[Home|工作台]] · 草稿 · ${date}` + sections(headings)
    }
  }
  return files
}
