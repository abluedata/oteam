import { useEffect, useState } from "react";
import {
  listAgentSubagents,
  type AgentSubagentSummary,
} from "../../../api/modules/subagents";

/** Installed workspace subagents for the running chat agent (empty if not ready). */
export function useChatSubagents(
  agentId: string | null,
): AgentSubagentSummary[] {
  const [subagents, setSubagents] = useState<AgentSubagentSummary[]>([]);

  useEffect(() => {
    setSubagents([]);
    if (!agentId) return;
    const controller = new AbortController();
    void listAgentSubagents(agentId, controller.signal)
      .then((rows) => {
        if (!controller.signal.aborted) setSubagents(rows);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [agentId]);

  return subagents;
}
