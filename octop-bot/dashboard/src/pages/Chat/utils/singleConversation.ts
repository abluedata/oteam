import type { OctopAgent } from "../../../context/AgentContext";
import { isRemoteShadowAgent } from "../../../utils/remoteExpert";
import { isTeamAgent } from "../../../utils/teamAgent";

/** Accounts with a personal assistant have one direct chat per owned local expert. */
export function isSingleConversation(
  agent: OctopAgent | null | undefined,
  chiefId: string | null | undefined,
): boolean {
  if (!agent || !chiefId) return false;
  return (
    agent.agent_id === chiefId ||
    (agent.is_owner === true &&
      !isTeamAgent(agent) &&
      !isRemoteShadowAgent(agent))
  );
}
