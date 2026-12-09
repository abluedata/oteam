import { request } from "../../request";
import type {
  AiTeamAvailableRole,
  AiTeamOverview,
  AiTeamRoleEngineSpec,
  AiTeamTeam,
  AiTeamUser,
} from "./aiTeamTypes";

const root = "/octop-bot";
function body(method: string, value: unknown): RequestInit {
  return { method, body: JSON.stringify(value) };
}

export const aiTeamTeamsRolesApi = {
  myTeams: () => request<AiTeamTeam[]>(root + "/ai-team/my-teams"),
  roles: (teamId?: string | null) =>
    request<AiTeamAvailableRole[]>(
      root +
        "/ai-team/roles" +
        (teamId ? "?team_id=" + encodeURIComponent(teamId) : ""),
    ),
  updatePresetRole: (
    agentId: string,
    payload: {
      name?: string;
      description?: string | null;
      system_prompt?: string | null;
      default_model?: string | null;
      team_id?: string | null;
    },
  ) =>
    request<AiTeamAvailableRole>(
      root + "/ai-team/roles/" + encodeURIComponent(agentId),
      body("PATCH", payload),
    ),
  updateRoleEngine: (
    agentId: string,
    payload: AiTeamRoleEngineSpec & { team_id?: string | null },
  ) =>
    request<AiTeamAvailableRole>(
      root + "/ai-team/roles/" + encodeURIComponent(agentId) + "/engine",
      body("PUT", payload),
    ),
  users: (teamId?: string | null) =>
    request<AiTeamUser[]>(
      root +
        "/ai-team/users" +
        (teamId ? "?team_id=" + encodeURIComponent(teamId) : ""),
    ),
  seedDemo: () =>
    request<AiTeamOverview>(root + "/ai-team/seed-demo", { method: "POST" }),
  updateMemberDuty: (
    teamId: string,
    memberUserId: number,
    payload: { role_title: string; responsibility: string },
  ) =>
    request<{ user_id: number; role_title: string; responsibility: string }>(
      root +
        "/ai-team/teams/" +
        encodeURIComponent(teamId) +
        "/members/" +
        memberUserId,
      body("PATCH", payload),
    ),
};
