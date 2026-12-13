import { request, requestUpload } from "../request";

export const octopAgentsApi = {
  createTeammate: (name: string, role: string) =>
    request<{ agent_id: string }>("/agents", {
      method: "POST",
      body: JSON.stringify({ name, description: role, system_prompt: role }),
    }),
  createWorkspaceAgent: (payload: {
    name: string;
    workspace_dir: string;
    description?: string;
  }) =>
    request<{ agent_id: string; name: string }>("/agents", {
      method: "POST",
      body: JSON.stringify({
        name: payload.name,
        description: payload.description,
        config: { workspace_dir: payload.workspace_dir },
      }),
    }),
  setDefaultModel: (agentId: string, model: string | null) =>
    request<void>(`/agents/${encodeURIComponent(agentId)}`, {
      method: "PATCH",
      body: JSON.stringify({ default_model: model }),
    }),
  updateRole: (
    agentId: string,
    patch: {
      name?: string;
      description?: string | null;
      system_prompt?: string | null;
      default_model?: string | null;
    },
  ) =>
    request<unknown>(`/agents/${encodeURIComponent(agentId)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  start: (agentId: string) =>
    request("/agents/" + encodeURIComponent(agentId) + "/start", {
      method: "POST",
    }),
  markRead: (agentId: string) =>
    request<void>(`/agents/${encodeURIComponent(agentId)}/read`, {
      method: "POST",
    }),

  uploadAvatar: (agentId: string, file: File) => {
    const body = new FormData();
    body.append("file", file);
    return requestUpload<{ icon_url: string }>(
      `/agents/${encodeURIComponent(agentId)}/avatar`,
      body,
    );
  },

  deleteAvatar: (agentId: string) =>
    request<void>(`/agents/${encodeURIComponent(agentId)}/avatar`, {
      method: "DELETE",
    }),
};
