import type { AvailableAgent } from "./dynamic-agent-prompt-types"

export function buildDelegationTable(agents: AvailableAgent[]): string {
  const rows: string[] = []
  for (const { name, metadata } of agents) {
    for (const { domain, trigger } of metadata.triggers) rows.push(`- **${domain}** → \`${name}\` - ${trigger}`)
    if (name === "momus" && metadata.avoidWhen?.length) {
      rows.push("", "**Skip Momus when:**", ...metadata.avoidWhen.map(entry => `- ${entry}`), "")
    }
  }
  return rows.length ? `### Delegation Table:\n\n${rows.join("\n")}` : ""
}
