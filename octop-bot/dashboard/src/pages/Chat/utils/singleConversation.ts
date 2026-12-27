import type { OctopAgent } from "../../../context/AgentContext";
import { isRemoteShadowAgent } from "../../../utils/remoteExpert";
import { isTeamAgent } from "../../../utils/teamAgent";

function ownedLocalExpert(agent: OctopAgent): boolean {
  return (
    agent.is_owner === true &&
    !isTeamAgent(agent) &&
    !isRemoteShadowAgent(agent)
  );
}

// The first workspace request can provision a chief even if /agents already
// returned a regular local expert. Don't mount a transient empty conversation.
export function waitingForChatAgent(
  agent: OctopAgent | null,
  loading: boolean,
  chiefId: string | null | undefined,
  workspacePending: boolean,
): boolean {
  if (!agent) return loading || workspacePending;
  return workspacePending && !chiefId && ownedLocalExpert(agent);
}

/** Accounts with a personal assistant have one direct chat per owned local expert. */
export function isSingleConversation(
  agent: OctopAgent | null | undefined,
  chiefId: string | null | undefined,
): boolean {
  if (!agent || !chiefId) return false;
  return agent.agent_id === chiefId || ownedLocalExpert(agent);
}
