import type {
  AiTeamOverview,
  AiTeamTaskDetail,
  AiTeamTaskEvent,
  AiTeamTasksListResponse,
  AiTeamTaskSummary,
} from "../../../api/modules/octopBot";
import type { LiveExecutionActivity } from "../aiTeam/DeliverableRightPanel";
import type { QaStreamingState } from "../aiTeam/TaskDetailMiddle";
import { isRunningPipelineStage } from "./workspaceSelectors";

function upsertTaskInList(
  tasks: AiTeamTaskSummary[],
  task: AiTeamTaskSummary,
): AiTeamTaskSummary[] {
  return tasks.some((t) => t.group_id === task.group_id)
    ? tasks.map((t) => (t.group_id === task.group_id ? task : t))
    : [task, ...tasks];
}

export function mergeStrictTaskDetailIntoOverview(
  ov: AiTeamOverview,
  detail: AiTeamTaskDetail,
  requestedGid: string,
): AiTeamOverview {
  const mergedRequests = [
    ...(ov.human_requests ?? []).filter((r) => r.group_id !== requestedGid),
    ...(detail.human_requests ?? []),
  ];
  return {
    ...ov,
    group: detail.group,
    group_messages: detail.group_messages,
    group_citations: detail.group_citations,
    stale_requirement_ids: detail.stale_requirement_ids,
    deliverable_versions: detail.deliverable_versions,
    team_experiences: detail.team_experiences,
    human_requests: mergedRequests,
    tasks: upsertTaskInList(ov.tasks, detail.group),
  };
}

export function mergeLiveTaskDetailIntoBundle(
  prev: AiTeamOverview | null,
  detail: AiTeamTaskDetail,
  expectedGid: string,
): AiTeamOverview | null {
  if (!prev) return prev;
  if (prev.group && prev.group.group_id !== expectedGid) return prev;
  const otherReqs = (prev.human_requests ?? []).filter(
    (r) => r.group_id !== detail.group.group_id,
  );
  const nextReqs =
    detail.human_requests !== undefined
      ? [...otherReqs, ...detail.human_requests]
      : prev.human_requests;
  return {
    ...prev,
    group: detail.group,
    group_messages: detail.group_messages,
    group_citations: detail.group_citations,
    stale_requirement_ids: detail.stale_requirement_ids,
    deliverable_versions: detail.deliverable_versions,
    team_experiences: detail.team_experiences,
    human_requests: nextReqs,
    tasks: upsertTaskInList(prev.tasks, detail.group),
  };
}

export function mergePausedTaskDetailIntoBundle(
  prev: AiTeamOverview | null,
  detail: AiTeamTaskDetail,
  gid: string,
): AiTeamOverview | null {
  if (!prev) return prev;
  const isActive = prev.group?.group_id === gid;
  return {
    ...prev,
    group: isActive ? detail.group : prev.group,
    group_messages: isActive ? detail.group_messages : prev.group_messages,
    deliverable_versions: isActive
      ? detail.deliverable_versions
      : prev.deliverable_versions,
    tasks: upsertTaskInList(prev.tasks, detail.group),
  };
}

export function mergeBoundCodeSourceIntoBundle(
  prev: AiTeamOverview | null,
  detail: AiTeamTaskDetail,
): AiTeamOverview | null {
  if (!prev) return prev;
  return {
    ...prev,
    group: detail.group,
    group_messages: detail.group_messages,
    tasks: prev.tasks.map((t) =>
      t.group_id === detail.group.group_id ? detail.group : t,
    ),
  };
}

export function mergeTaskListPollIntoBundle(
  prev: AiTeamOverview | null,
  res: AiTeamTasksListResponse,
): AiTeamOverview | null {
  if (!prev) return prev;
  return {
    ...prev,
    current_user: res.current_user ?? prev.current_user,
    active_team_id: res.active_team_id ?? prev.active_team_id,
    teams: res.teams ?? prev.teams,
    demo_mode: res.demo_mode ?? prev.demo_mode,
    tasks: res.tasks,
    human_requests: res.human_requests ?? prev.human_requests,
    pending_collaborations:
      res.pending_collaborations ?? prev.pending_collaborations,
  };
}

export function reduceLiveActivityFromEvent(
  prev: LiveExecutionActivity | null,
  evt: AiTeamTaskEvent,
): LiveExecutionActivity | null {
  if (evt.type === "engine_started") {
    return {
      runner: evt.runner || undefined,
      stage: evt.stage || undefined,
      roleName: evt.role_name || undefined,
      thinking: "",
      tools: [],
      totalToolEvents: 0,
    };
  }
  if (evt.type === "thinking_progress") {
    const snippet = typeof evt.text === "string" ? evt.text.trim() : "";
    if (!snippet) return prev;
    return {
      runner: prev?.runner,
      stage: evt.stage || prev?.stage,
      roleName: evt.role_name || prev?.roleName,
      thinking: snippet,
      tools: prev?.tools ?? [],
      totalToolEvents: prev?.totalToolEvents ?? 0,
    };
  }
  if (
    evt.type === "tool_progress" ||
    evt.type === "tool_finished" ||
    evt.type === "permission_blocked"
  ) {
    const rawStatus = String(evt.status || "").toLowerCase();
    const status: "running" | "completed" | "failed" =
      evt.type === "permission_blocked" || rawStatus === "failed"
        ? "failed"
        : evt.type === "tool_finished" || rawStatus === "completed"
        ? "completed"
        : "running";
    const title =
      evt.type === "permission_blocked"
        ? `已拦截受限操作: ${evt.title || "tool"}`
        : String(evt.title || evt.kind || "tool");
    const callId =
      String(evt.call_id || "").trim() ||
      `${evt.stage || "stage"}-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 7)}`;
    const prevTools = prev?.tools ?? [];
    const idx = prevTools.findIndex((t) => t.id === callId);
    let nextTools = prevTools;
    let nextCount = prev?.totalToolEvents ?? 0;
    if (idx >= 0) {
      nextTools = prevTools.map((t, i) =>
        i === idx
          ? {
              ...t,
              title: title || t.title,
              status,
              ts: evt.ts ?? Date.now(),
            }
          : t,
      );
    } else {
      nextCount += 1;
      nextTools = [
        ...prevTools.slice(-11),
        {
          id: callId,
          stage: String(evt.stage || prev?.stage || ""),
          roleName: evt.role_name || prev?.roleName,
          title,
          status,
          ts: evt.ts ?? Date.now(),
        },
      ];
    }
    return {
      runner: prev?.runner,
      stage: evt.stage || prev?.stage,
      roleName: evt.role_name || prev?.roleName,
      thinking: prev?.thinking,
      tools: nextTools,
      totalToolEvents: nextCount,
    };
  }
  if (evt.type === "stage_changed") {
    const nextStage = String(evt.pipeline_stage || "");
    if (isRunningPipelineStage(nextStage)) {
      return prev
        ? {
            ...prev,
            stage: nextStage,
            thinking: "",
            tools: [],
            totalToolEvents: 0,
          }
        : null;
    }
    return null;
  }
  return prev;
}

export function reduceQaStreamingFromEvent(
  prev: QaStreamingState | null,
  evt: AiTeamTaskEvent,
): QaStreamingState | null {
  if (evt.type === "qa_started") {
    return {
      agentId: String(evt.agent_id || "ai-executor"),
      roleName: String(evt.role_name || "工作 AI"),
      text: "",
    };
  }
  if (evt.type === "qa_delta") {
    const delta = typeof evt.delta === "string" ? evt.delta : "";
    if (!delta) return prev;
    return {
      agentId: prev?.agentId || String(evt.agent_id || "ai-executor"),
      roleName: prev?.roleName || String(evt.role_name || "工作 AI"),
      text: (prev?.text || "") + delta,
      progress: prev?.progress,
    };
  }
  if (evt.type === "qa_progress") {
    const progressText =
      typeof evt.title === "string" && evt.title.trim()
        ? `只读核对：${evt.title.trim()}`
        : typeof evt.text === "string" && evt.text.trim()
        ? evt.text.trim()
        : "";
    if (!progressText) return prev;
    return {
      agentId: prev?.agentId || String(evt.agent_id || "ai-executor"),
      roleName: prev?.roleName || String(evt.role_name || "工作 AI"),
      text: prev?.text || "",
      progress: progressText,
    };
  }
  return prev;
}
