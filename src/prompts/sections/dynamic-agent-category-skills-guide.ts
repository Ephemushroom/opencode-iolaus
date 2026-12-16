import type { AvailableCategory, AvailableSkill } from "./dynamic-agent-prompt-types"

export function buildSkillsSection(skills: AvailableSkill[]): string {
  const builtinSkills = skills.filter((skill) => skill.location === "plugin")
  const customSkills = skills.filter((skill) => skill.location !== "plugin")

  const builtinNames = builtinSkills.map((skill) => skill.name).join(", ")
  const customNames = customSkills
    .map((skill) => {
      const source = skill.location === "project" ? "project" : "user"
      return `${skill.name} (${source})`
    })
    .join(", ")

  if (customSkills.length > 0 && builtinSkills.length > 0) {
    return `#### Available Skills (via \`skill\` tool)

**Built-in**: ${builtinNames}
**⚡ YOUR SKILLS (PRIORITY)**: ${customNames}

> Prefer user-installed guidance when both sources match the task domain.`
  }

  if (customSkills.length > 0) {
    return `#### Available Skills (via \`skill\` tool)

**⚡ YOUR SKILLS (PRIORITY)**: ${customNames}

> Use the installed guidance whose description matches the task domain.`
  }

  if (builtinSkills.length > 0) {
    return `#### Available Skills (via \`skill\` tool)

**Built-in**: ${builtinNames}`
  }

  return ""
}

export function buildCategorySkillsDelegationGuide(
  categories: AvailableCategory[],
  skills: AvailableSkill[],
  options: { worker?: boolean } = {},
): string {
  if (categories.length === 0 && skills.length === 0) {
    return ""
  }

  const laneRows = categories.map((category) => {
    const description = category.description || category.name
    const model = category.model ? ` (model: ${category.model})` : ""
    return `- \`${category.name}\`${model} - ${description}`
  })

  const skillsSection = buildSkillsSection(skills)

  if (options.worker) {
    return `### Available categories and skills

Use native \`subagent\` for an independent assignment to a listed category. Load relevant installed guidance via \`skill({id})\` and pass applicable constraints to the assignee.

${laneRows.join("\n")}

${skillsSection}`
  }

  return `### Iolaus DAG Agent Selection

Each category is a registered Agent named after the category (\`quick\`, \`deep-low\`, ...) running on its configured
model. Use it as a DAG node's \`agent\` (omit \`model\` to inherit the lane's model) or
as a one-off native subagent. Coordinated execution uses a durable graph authored with Code Mode \`tools.flow.start\`:
select the exact Agent ID, define the node prompt and dependencies, and load
installed skills whose descriptions match the task domain via \`skill({id})\`; for delegated work, include that guidance in the node prompt. Unrelated skills need not be checked or loaded for every delegation. Use native \`flow_inspect\` for results (optional \`wait: true\`) and
\`flow_control\` with \`action: "retry"\` for an eligible failed generation.

${laneRows.join("\n")}

${skillsSection}`
}
