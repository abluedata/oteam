import type {
  LinkedTaskMessage,
  WorkspaceMountSummary,
} from "../../../api/modules/organizationMessages";
import {
  assignedSteps,
  taskConversations,
  type TaskConversation,
} from "./taskConversations";

// The empty recipient selects the synthesis. It is never sent as an expert ID.
export const TEAM_SUMMARY = "";
export function taskParticipants(item: LinkedTaskMessage) {
  const members = new Map<string, string>();
  for (const step of assignedSteps(item)) {
    const i = item.selected_expert_ids?.indexOf(step.agent) ?? -1;
    const name = step.expert_name || item.selected_experts?.[i] || step.agent;
    if (step.agent) members.set(step.agent, name);
  }
  return [...members].map(([agentId, name]) => ({ agentId, name }));
}

// A team can be visible before the planner emits its first assignments.
// The selected roster at this point is not a list of actual recipients.
export function isTeamTask(
  item: LinkedTaskMessage,
  members = taskParticipants(item),
) {
  return Boolean(
    item.personal_chat &&
      (members.length > 1 ||
        ((item.strategy === "partition" || item.strategy === "explicit") &&
          (item.selected_expert_ids?.length ?? 0) > 1)),
  );
}

export function needsAnswer(item: LinkedTaskMessage) {
  return (
    item.status === "waiting" &&
    Boolean(item.question_text && !item.question_expired)
  );
}
export function terminal(item: LinkedTaskMessage) {
  return (
    ["failed", "completed", "stopped", "cancelled"].includes(item.status) &&
    !item.pending.length &&
    !item.workspace_conflicts?.length
  );
}
export function requiresDecision(item: LinkedTaskMessage) {
  return Boolean(
    !needsAnswer(item) &&
      !item.question_expired &&
      (item.pending.length || item.workspace_conflicts?.length),
  );
}
function priority(item: LinkedTaskMessage) {
  if (needsAnswer(item)) return 0;
  if (requiresDecision(item)) return 1;
  if (item.status === "running") return 2;
  if (item.status === "accepted") return 3;
  if (!terminal(item)) return 4;
  return item.status === "failed" ? 5 : 6;
}

export function queueGroups(items: LinkedTaskMessage[]) {
  const visible = items.filter((item) => !item.revoked);
  const grouped = new Map<string, TaskConversation>();
  const recipients = new Set(
    visible
      .filter((item) => item.parent_task_id)
      .map((item) => primaryExpertOfTask(item).agentId)
      .filter((id): id is string => !!id),
  );
  for (const agent of recipients) {
    for (const group of taskConversations(items, agent)) {
      if (group.rounds.length > 1)
        for (const round of group.rounds) grouped.set(round.group_id, group);
    }
  }
  return visible
    .flatMap((item) => {
      const group = grouped.get(item.group_id);
      return !group
        ? [{ root: item, rounds: [item], latest: item }]
        : group.latest === item
        ? [group]
        : [];
    })
    .sort(
      ({ latest: a }, { latest: b }) =>
        priority(a) - priority(b) || b.link_id - a.link_id,
    );
}

export interface TaskDeliverablesSummary {
  hasDeliverables: boolean;
  deliveryText: string;
  mergedMounts: WorkspaceMountSummary[];
  mergedCount: number;
  conflicts: string[];
}

/**
 * Only real outputs count as deliverables: delivery text, merged file writes,
 * or merge conflicts. Read-only / untouched workspace mounts belong to context.
 */
export function resolveTaskDeliverables(
  item: LinkedTaskMessage | null | undefined,
  report?: string | null,
): TaskDeliverablesSummary {
  if (!item || item.revoked) {
    return {
      hasDeliverables: false,
      deliveryText: "",
      mergedMounts: [],
      mergedCount: 0,
      conflicts: [],
    };
  }
  const deliveryText = (report || item.result_excerpt || "").trim();
  const mergedMounts = (item.workspace_mounts ?? []).filter(
    (mount) => mount.mode === "write" && mount.merged_count > 0,
  );
  const mergedCount = mergedMounts.reduce(
    (total, mount) => total + mount.merged_count,
    0,
  );
  const conflicts = Array.from(
    new Set([
      ...(item.workspace_conflicts ?? []),
      ...(item.workspace_mounts ?? []).flatMap(
        (mount) => mount.conflicts ?? [],
      ),
    ]),
  );
  return {
    hasDeliverables: Boolean(
      deliveryText || mergedCount > 0 || conflicts.length > 0,
    ),
    deliveryText,
    mergedMounts,
    mergedCount,
    conflicts,
  };
}

export function mergeTasksByLinkId(
  primary: readonly LinkedTaskMessage[],
  secondary: readonly LinkedTaskMessage[],
): LinkedTaskMessage[] {
  const byLink = new Map<number, LinkedTaskMessage>();
  for (const item of primary) byLink.set(item.link_id, item);
  for (const item of secondary) byLink.set(item.link_id, item);
  return Array.from(byLink.values());
}

export function primaryExpertOfTask(item: LinkedTaskMessage): {
  agentId?: string;
  name: string;
} {
  const members = taskParticipants(item);
  if (isTeamTask(item, members))
    return {
      agentId: TEAM_SUMMARY,
      name: members.map((m) => m.name).join(" · "),
    };
  const step = assignedSteps(item)[0];
  if (step) {
    return {
      agentId: step.agent,
      name: step.expert_name || item.selected_experts?.[0] || step.agent,
    };
  }
  return {
    agentId:
      item.selected_expert_ids?.length === 1
        ? item.selected_expert_ids[0]
        : undefined,
    name: item.selected_experts?.[0] || item.title,
  };
}
