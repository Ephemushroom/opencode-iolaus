import type { AvailableAgent } from "./dynamic-agent-prompt-types"
import { ASTRA_63_ORACLE_METADATA, ORACLE_PROMPT_METADATA } from "../agents/specialists/oracle"

/** The shared Oracle catalog uses a retry count; Astra consults on evidence instead. */
export function astraSpecialists(agents: AvailableAgent[]): AvailableAgent[] {
  return agents.map((agent) => agent.name === "oracle" && agent.metadata === ORACLE_PROMPT_METADATA
    ? { ...agent, metadata: ASTRA_63_ORACLE_METADATA }
    : agent)
}
