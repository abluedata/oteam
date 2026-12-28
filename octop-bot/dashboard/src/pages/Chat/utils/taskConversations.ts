import {
  hasExpertThread,
  type LinkedTaskMessage,
} from "../../../api/modules/organizationMessages";

export function isExpertSource(item?: LinkedTaskMessage, chiefId?: string) {
  return (
    !!item?.personal_chat &&
    !!item.agent_id &&
    !!chiefId &&
    item.agent_id !== chiefId
  );
}

export function handoffMessageId(item: LinkedTaskMessage) {
  return `handoff:${item.run_id}:${item.generation}:${item.requirements_version}`;
}

// A team roster can include candidates who were never assigned a step.
export function assignedSteps(item: LinkedTaskMessage) {
  return (item.execution_steps ?? []).filter(
    (step) =>
      step.expert_name || item.selected_expert_ids?.includes(step.agent),
  );
}

function assignedTo(item: LinkedTaskMessage, expert: string) {
  if (!item.personal_chat || item.revoked || item.source_kind !== "chat_thread")
    return false;
  const steps = assignedSteps(item);
  if (steps.length) return steps.some((step) => step.agent === expert);
  return (
    (!item.strategy || item.strategy === "single") &&
    item.selected_expert_ids?.length === 1 &&
    item.selected_expert_ids[0] === expert
  );
}

export type TaskConversation = {
  root: LinkedTaskMessage;
  latest: LinkedTaskMessage;
  rounds: LinkedTaskMessage[];
};

function solo(item: LinkedTaskMessage, expert: string) {
  return (
    (!item.strategy || item.strategy === "single") &&
    (item.selected_expert_ids ?? []).every((id) => id === expert) &&
    assignedSteps(item).every((s) => s.agent === expert)
  );
}

/** Only a verified path back to a visible original may join a conversation. */
export function taskConversations(items: LinkedTaskMessage[], expert: string) {
  const visible = new Map<string, LinkedTaskMessage>();
  const revoked = new Set<string>();
  for (const item of items) {
    if (item.revoked) revoked.add(item.group_id);
    else if (assignedTo(item, expert)) visible.set(item.group_id, item);
  }
  const groups: TaskConversation[] = [];
  const joined = new Map<string, TaskConversation>();
  // Link IDs are allocated at creation. A later parent, missing parent, or cycle
  // cannot start a new ancestry chain through an orphan.
  for (const item of [...visible.values()].sort(
    (a, b) => a.link_id - b.link_id,
  )) {
    if (revoked.has(item.group_id)) continue;
    const parentId = item.parent_task_id;
    const chain = parentId ? joined.get(parentId) : undefined;
    const eligible = !!item.agent_id && !!item.source_id && solo(item, expert);
    if (
      eligible &&
      chain &&
      chain.root.agent_id === item.agent_id &&
      chain.root.source_id === item.source_id &&
      chain.root.decider_id === item.decider_id
    ) {
      chain.rounds.push(item);
      chain.latest = item;
      joined.set(item.group_id, chain);
    } else {
      const group = { root: item, latest: item, rounds: [item] };
      groups.push(group);
      if (eligible && !parentId) joined.set(item.group_id, group);
    }
  }
  return groups;
}

export function conversationForThread(
  groups: TaskConversation[],
  expert: string,
  thread: string,
) {
  const matches = groups.filter(({ rounds }) =>
    rounds.some((item) =>
      assignedSteps(item).some(
        (step) =>
          step.agent === expert &&
          hasExpertThread(step) &&
          step.session_id === thread,
      ),
    ),
  );
  return matches.length === 1 ? matches[0] : undefined;
}
