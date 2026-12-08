import { request } from "../../request";
import type { AiTeamExperience, AiTeamRequirement } from "./aiTeamTypes";

const root = "/octop-bot";
function body(method: string, value: unknown): RequestInit {
  return { method, body: JSON.stringify(value) };
}

export const aiTeamExperiencesApi = {
  requirements: (params?: { team_id?: string | null; project_id?: string }) => {
    const qs = new URLSearchParams();
    if (params?.team_id) qs.set("team_id", params.team_id);
    if (params?.project_id) qs.set("project_id", params.project_id);
    const suffix = qs.toString() ? "?" + qs.toString() : "";
    return request<AiTeamRequirement[]>(
      root + "/ai-team/requirements" + suffix,
    );
  },
  promoteMyAiRule: (payload: {
    title?: string;
    statement: string;
    thread_id?: string;
    msg_pk?: number;
    project_id?: string;
    team_id?: string | null;
  }) =>
    request<AiTeamRequirement>(
      root + "/ai-team/promote-rule",
      body("POST", payload),
    ),
  updateRequirement: (
    reqId: string,
    payload: {
      title?: string;
      statement?: string;
      revoke?: boolean;
      enable?: boolean;
    },
  ) =>
    request<{
      req_id: string;
      status: string;
      version: number;
      alerted_groups: string[];
    }>(
      root + "/ai-team/requirements/" + encodeURIComponent(reqId),
      body("PATCH", payload),
    ),
  syncRequirement: (groupId: string, reqId: string) =>
    request<{
      group_id: string;
      req_id: string;
      pipeline_stage: string;
      async_running?: boolean;
    }>(
      root +
        "/ai-team/tasks/" +
        encodeURIComponent(groupId) +
        "/sync-requirement",
      body("POST", { req_id: reqId }),
    ),
  manageRequirementRef: (
    groupId: string,
    action: "attach" | "detach",
    reqId: string,
  ) =>
    request<{ group_id: string; req_id: string; action: string }>(
      root +
        "/ai-team/tasks/" +
        encodeURIComponent(groupId) +
        "/requirement-refs",
      body("POST", { action, req_id: reqId }),
    ),
  createExperience: (payload: {
    title: string;
    statement: string;
    project_id?: string;
    source_group_id?: string | null;
    team_id?: string | null;
  }) =>
    request<AiTeamExperience>(
      root + "/ai-team/experiences",
      body("POST", payload),
    ),
  publishExperience: (
    expId: string,
    patch?: {
      title?: string;
      applicable_when?: string;
      not_applicable_when?: string;
      action_steps?: string;
    },
  ) =>
    request<AiTeamExperience>(
      root + "/ai-team/experiences/" + encodeURIComponent(expId) + "/publish",
      body("POST", patch ?? {}),
    ),
  disableExperience: (expId: string) =>
    request<{ exp_id: string; status: string; version?: number }>(
      root + "/ai-team/experiences/" + encodeURIComponent(expId) + "/disable",
      { method: "POST" },
    ),
};
