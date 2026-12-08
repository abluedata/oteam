import { request } from "../../request";
import type {
  AiTeamCodeSource,
  AiTeamCodeSourceCapabilities,
  AiTeamCodeSourceProbeResult,
  AiTeamCodeSourceType,
  AiTeamTaskDetail,
} from "./aiTeamTypes";

const root = "/octop-bot";
function body(method: string, value: unknown): RequestInit {
  return { method, body: JSON.stringify(value) };
}

export const aiTeamCodeSourcesApi = {
  codeSources: (teamId?: string | null) =>
    request<{
      items: AiTeamCodeSource[];
      capabilities: AiTeamCodeSourceCapabilities;
    }>(
      root +
        "/ai-team/code-sources" +
        (teamId ? "?team_id=" + encodeURIComponent(teamId) : ""),
    ),
  createCodeSource: (payload: {
    name?: string;
    source_type: AiTeamCodeSourceType;
    location: string;
    default_branch?: string;
    subdirectory?: string;
    credential?: string;
    project_id?: string;
    team_id?: string | null;
  }) =>
    request<AiTeamCodeSource>(
      root + "/ai-team/code-sources",
      body("POST", payload),
    ),
  updateCodeSource: (
    sourceId: string,
    payload: {
      name?: string;
      location?: string;
      default_branch?: string;
      subdirectory?: string;
      credential?: string;
      clear_credential?: boolean;
      project_id?: string;
    },
  ) =>
    request<AiTeamCodeSource>(
      root + "/ai-team/code-sources/" + encodeURIComponent(sourceId),
      body("PATCH", payload),
    ),
  deleteCodeSource: (sourceId: string) =>
    request<{ deleted: boolean; source_id: string }>(
      root + "/ai-team/code-sources/" + encodeURIComponent(sourceId),
      { method: "DELETE" },
    ),
  probeCodeSource: (payload: {
    source_id?: string | null;
    source_type?: AiTeamCodeSourceType;
    location?: string;
    subdirectory?: string;
    credential?: string;
  }) =>
    request<AiTeamCodeSourceProbeResult>(
      root + "/ai-team/code-sources/probe",
      body("POST", payload),
    ),
  bindTaskCodeSource: (
    groupId: string,
    payload: {
      code_source_id?: string | null;
      code_branch?: string;
      code_subdirectory?: string;
    },
  ) =>
    request<AiTeamTaskDetail>(
      root + "/ai-team/tasks/" + encodeURIComponent(groupId) + "/code-source",
      body("PUT", payload),
    ),
};
