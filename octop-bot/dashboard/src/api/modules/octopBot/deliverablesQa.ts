import { request } from "../../request";
import type {
  AiTeamCitationContext,
  AiTeamCollaborator,
  AiTeamConflict,
  AiTeamExecutionState,
  AiTeamExperience,
  AiTeamGroupMessage,
  AiTeamHumanRequest,
  AiTeamTaskSummary,
} from "./aiTeamTypes";

const root = "/octop-bot";
function body(method: string, value: unknown): RequestInit {
  return { method, body: JSON.stringify(value) };
}

export const aiTeamDeliverablesQaApi = {
  citationContext: (msgPk: number) =>
    request<AiTeamCitationContext>(
      root + "/ai-team/citations/" + msgPk + "/context",
    ),
  postTaskMessage: (
    groupId: string,
    payload: {
      text: string;
      mode?: "revise" | "ask";
      version?: number | null;
      attachment_name?: string | null;
      attachment_content?: string | null;
    },
  ) =>
    request<{
      user_message?: AiTeamGroupMessage;
      assistant_message?: AiTeamGroupMessage;
      generated_version?: { version: number; pipeline_stage: string } | null;
      conflict?: AiTeamConflict | null;
      async_running?: boolean;
      qa_running?: boolean;
      used_real_llm?: boolean;
      llm_mode?: string;
      llm_error?: string | null;
    }>(
      root + "/ai-team/groups/" + encodeURIComponent(groupId) + "/messages",
      body("POST", payload),
    ),
  askTaskQuestion: (
    groupId: string,
    payload: {
      text: string;
      version?: number | null;
      attachment_name?: string | null;
      attachment_content?: string | null;
    },
  ) =>
    request<{
      group?: AiTeamTaskSummary;
      group_messages?: AiTeamGroupMessage[];
      qa_running?: boolean;
    }>(
      root + "/ai-team/groups/" + encodeURIComponent(groupId) + "/ask",
      body("POST", payload),
    ),
  manageCollaborator: (
    groupId: string,
    payload: {
      action: "add" | "remove" | "confirm";
      user_id?: number;
      focus?: string;
    },
  ) =>
    request<{ group_id: string; collaborators: AiTeamCollaborator[] }>(
      root + "/ai-team/tasks/" + encodeURIComponent(groupId) + "/collaborators",
      body("POST", payload),
    ),
  setApprover: (groupId: string, approverUserId: number) =>
    request<{
      group_id: string;
      approver_user_id: number;
      approver_name: string;
      collaborators?: AiTeamCollaborator[];
    }>(
      root + "/ai-team/tasks/" + encodeURIComponent(groupId) + "/set-approver",
      body("POST", { approver_user_id: approverUserId }),
    ),
  resolveConflict: (groupId: string, chosenOption: string) =>
    request<{
      group_id: string;
      pipeline_stage: string;
      async_running?: boolean;
    }>(
      root +
        "/ai-team/tasks/" +
        encodeURIComponent(groupId) +
        "/conflict/resolve",
      body("POST", { chosen_option: chosenOption }),
    ),
  createHumanRequest: (payload: {
    group_id: string;
    target_user_id: number;
    question: string;
    context?: string;
    options?: string[];
  }) =>
    request<AiTeamHumanRequest>(
      root + "/ai-team/human-requests",
      body("POST", payload),
    ),
  replyHumanRequest: (
    requestId: string,
    payload: { answer: string; save_as_rule?: boolean },
  ) =>
    request<{
      request_id: string;
      group_id: string;
      status: string;
      saved_req_id?: string | null;
      async_running?: boolean;
      auto_rerun_error?: string | null;
    }>(
      root +
        "/ai-team/human-requests/" +
        encodeURIComponent(requestId) +
        "/reply",
      body("POST", payload),
    ),
  createDeliverable: (
    groupId: string,
    payload: {
      title: string;
      content_md: string;
      page_summary?: string;
      input_doc_name?: string;
    },
  ) =>
    request<{ version: number; pipeline_stage: string }>(
      root + "/ai-team/groups/" + encodeURIComponent(groupId) + "/deliverables",
      body("POST", payload),
    ),
  approveDeliverable: (
    groupId: string,
    version: number,
    confirmedHighRisk = false,
  ) =>
    request<{
      group_id: string;
      version: number;
      human_status?: string;
      pipeline_stage: string;
      execution?: AiTeamExecutionState | null;
    }>(
      root +
        "/ai-team/groups/" +
        encodeURIComponent(groupId) +
        "/deliverables/" +
        version +
        "/approve",
      body("POST", { confirmed_high_risk: confirmedHighRisk }),
    ),
  rejectDeliverable: (groupId: string, version: number, comment: string) =>
    request<{
      group_id: string;
      rejected_version?: number;
      new_version?: number;
      revision_count?: number;
      pipeline_stage: string;
      conflict?: AiTeamConflict | null;
      experience_candidate?: AiTeamExperience;
      async_running?: boolean;
      llm_mode?: string;
      llm_error?: string | null;
    }>(
      root +
        "/ai-team/groups/" +
        encodeURIComponent(groupId) +
        "/deliverables/" +
        version +
        "/reject",
      body("POST", { comment }),
    ),
};
