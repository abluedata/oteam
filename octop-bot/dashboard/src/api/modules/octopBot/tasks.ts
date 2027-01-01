import {
  request,
  requestBlob,
  requestRawResponse,
  requestUpload,
} from "../../request";
import type { TaskChatSource } from "./controlledGoals";
import type {
  AiTeamExecutionState,
  AiTeamOverview,
  AiTeamRoleEngineSpec,
  AiTeamTaskDetail,
  AiTeamTaskEvent,
  AiTeamTaskFilesResponse,
  AiTeamTasksListResponse,
} from "./aiTeamTypes";

const root = "/octop-bot";
function body(method: string, value: unknown): RequestInit {
  return { method, body: JSON.stringify(value) };
}

export const aiTeamTasksApi = {
  overview: (
    groupId?: string | null,
    teamId?: string | null,
    includeThreads?: boolean,
    includeArchived?: boolean,
  ) => {
    const qs = new URLSearchParams();
    if (groupId) qs.set("group_id", groupId);
    if (teamId) qs.set("team_id", teamId);
    if (includeThreads === false) qs.set("include_threads", "false");
    if (includeArchived) qs.set("include_archived", "true");
    const suffix = qs.toString() ? "?" + qs.toString() : "";
    return request<AiTeamOverview>(root + "/ai-team/overview" + suffix);
  },
  listTasks: (teamId?: string | null, includeArchived?: boolean) => {
    const qs = new URLSearchParams();
    if (teamId) qs.set("team_id", teamId);
    if (includeArchived) qs.set("include_archived", "true");
    const suffix = qs.toString() ? "?" + qs.toString() : "";
    return request<AiTeamTasksListResponse>(root + "/ai-team/tasks" + suffix);
  },
  taskDetail: (groupId: string, teamId?: string | null) =>
    request<AiTeamTaskDetail>(
      root +
        "/ai-team/tasks/" +
        encodeURIComponent(groupId) +
        (teamId ? "?team_id=" + encodeURIComponent(teamId) : ""),
    ),
  listTaskFiles: (groupId: string, path = ".", teamId?: string | null) => {
    const qs = new URLSearchParams();
    if (path && path !== ".") qs.set("path", path);
    if (teamId) qs.set("team_id", teamId);
    const suffix = qs.toString() ? "?" + qs.toString() : "";
    return request<AiTeamTaskFilesResponse>(
      root +
        "/ai-team/tasks/" +
        encodeURIComponent(groupId) +
        "/files" +
        suffix,
    );
  },
  taskFileUrl: (
    groupId: string,
    path: string,
    inline = true,
    teamId?: string | null,
  ) => {
    const qs = new URLSearchParams({
      path,
      inline: inline ? "true" : "false",
    });
    if (teamId) qs.set("team_id", teamId);
    return (
      root +
      "/ai-team/tasks/" +
      encodeURIComponent(groupId) +
      "/file?" +
      qs.toString()
    );
  },
  downloadTaskFile: (
    groupId: string,
    path: string,
    inline = false,
    teamId?: string | null,
  ) => {
    const qs = new URLSearchParams({
      path,
      inline: inline ? "true" : "false",
    });
    if (teamId) qs.set("team_id", teamId);
    return requestBlob(
      root +
        "/ai-team/tasks/" +
        encodeURIComponent(groupId) +
        "/file?" +
        qs.toString(),
    );
  },
  subscribeTaskEvents: (
    groupId: string,
    handlers: {
      onEvent: (evt: AiTeamTaskEvent) => void;
      onError?: () => void;
    },
    teamId?: string | null,
  ): (() => void) => {
    const controller = new AbortController();
    const qs = teamId ? "?team_id=" + encodeURIComponent(teamId) : "";
    const apiPath =
      root + "/ai-team/tasks/" + encodeURIComponent(groupId) + "/events" + qs;
    void (async () => {
      try {
        const res = await requestRawResponse(apiPath, {
          method: "GET",
          headers: { Accept: "text/event-stream" },
          signal: controller.signal,
        });
        if (!res.ok || !res.body) {
          if (!controller.signal.aborted) handlers.onError?.();
          return;
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (!controller.signal.aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            const lines = frame.split(/\r?\n/);
            let eventType = "update";
            const dataLines: string[] = [];
            for (const line of lines) {
              if (line.startsWith("event:")) {
                eventType = line.slice(6).trim();
              } else if (line.startsWith("data:")) {
                dataLines.push(line.slice(5).trim());
              }
            }
            if (!dataLines.length) continue;
            try {
              const parsed = JSON.parse(
                dataLines.join("\n"),
              ) as AiTeamTaskEvent;
              handlers.onEvent({ ...parsed, type: parsed.type || eventType });
            } catch {
              // ignore malformed SSE JSON frame
            }
          }
        }
        if (!controller.signal.aborted) {
          handlers.onError?.();
        }
      } catch {
        if (!controller.signal.aborted) {
          handlers.onError?.();
        }
      }
    })();
    return () => controller.abort();
  },
  parseTaskFile: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return requestUpload<{
      name: string;
      content: string;
      truncated: boolean;
      char_count: number;
    }>(root + "/ai-team/parse-file", form);
  },
  createTask: (payload: {
    chat_source?: TaskChatSource;
    name?: string;
    project_id?: string;
    goal?: string;
    input_doc_name?: string;
    input_content?: string;
    acceptance_criteria?: string;
    approver_user_id?: number | null;
    team_id?: string | null;
    member_agent_ids?: string[] | null;
    role_engines?: Record<string, AiTeamRoleEngineSpec> | null;
    code_source_id?: string | null;
    code_branch?: string;
    code_subdirectory?: string;
    sop_template_id?: string | null;
    sop_version_id?: string | null;
  }) =>
    request<
      AiTeamOverview & {
        async_running?: boolean;
        llm_mode?: string;
        llm_error?: string | null;
      }
    >(root + "/ai-team/tasks", body("POST", payload)),
  updateTaskSettings: (
    groupId: string,
    payload: {
      name?: string;
      project_id?: string;
      goal?: string;
      member_agent_ids?: string[] | null;
      role_engines?: Record<string, AiTeamRoleEngineSpec> | null;
    },
  ) =>
    request<AiTeamOverview>(
      root + "/ai-team/groups/" + encodeURIComponent(groupId),
      body("PATCH", payload),
    ),
  deleteTask: (groupId: string) =>
    request<{ group_id: string; deleted: boolean }>(
      root + "/ai-team/tasks/" + encodeURIComponent(groupId),
      { method: "DELETE" },
    ),
  startExecutionNow: (groupId: string) =>
    request<{
      group_id: string;
      pipeline_stage: string;
      execution?: AiTeamExecutionState | null;
    }>(
      root +
        "/ai-team/tasks/" +
        encodeURIComponent(groupId) +
        "/execution/start-now",
      { method: "POST" },
    ),
  cancelExecution: (groupId: string) =>
    request<{
      group_id: string;
      pipeline_stage: string;
    }>(
      root +
        "/ai-team/tasks/" +
        encodeURIComponent(groupId) +
        "/execution/cancel",
      { method: "POST" },
    ),
  stopExecution: (groupId: string) =>
    request<{
      group_id: string;
      pipeline_stage: string;
      execution?: AiTeamExecutionState | null;
    }>(
      root +
        "/ai-team/tasks/" +
        encodeURIComponent(groupId) +
        "/execution/stop",
      { method: "POST" },
    ),
  rollbackExecution: (groupId: string) =>
    request<{
      group_id: string;
      pipeline_stage: string;
      reverted_count: number;
      irreversible_count: number;
      execution?: AiTeamExecutionState | null;
    }>(
      root +
        "/ai-team/tasks/" +
        encodeURIComponent(groupId) +
        "/execution/rollback",
      { method: "POST" },
    ),
  archiveTask: (groupId: string, archived = true) =>
    request<{
      group_id: string;
      archived: boolean;
      archived_at?: number | null;
    }>(
      root + "/ai-team/tasks/" + encodeURIComponent(groupId) + "/archive",
      body("POST", { archived }),
    ),
  pauseTask: (groupId: string) =>
    request<
      AiTeamTaskDetail & {
        group_id?: string;
        pipeline_stage: string;
        async_running?: boolean;
      }
    >(root + "/ai-team/tasks/" + encodeURIComponent(groupId) + "/pause", {
      method: "POST",
    }),
  resumeTask: (groupId: string) =>
    request<
      AiTeamTaskDetail & {
        group_id?: string;
        pipeline_stage: string;
        async_running?: boolean;
      }
    >(root + "/ai-team/tasks/" + encodeURIComponent(groupId) + "/resume", {
      method: "POST",
    }),
  retryTask: (groupId: string) =>
    request<
      AiTeamOverview & {
        async_running?: boolean;
        llm_mode?: string;
        llm_error?: string | null;
      }
    >(root + "/ai-team/tasks/" + encodeURIComponent(groupId) + "/retry", {
      method: "POST",
    }),
};
