import { request } from "../../request";

export interface GoalIntent {
  goal: string;
  mode: "auto" | "fixed" | "hybrid";
  visibility: "workspace" | "task" | "private";
  agents: string[];
  prototype_first: boolean;
  decision: string;
  independent_review: boolean;
  allow_delegate: boolean;
  independent_inputs: boolean;
  action_budget: number;
  source_ids: string[];
}

export interface NewGoal {
  command_id: string;
  team_id: string | null;
  project_id: string;
  intent: GoalIntent;
  decider_id: number;
  materials: string;
  criteria: string;
}

export interface GoalNode {
  node_id: string;
  kind: "Goal" | "Agent" | "Tool" | "Human" | "Condition" | "Workflow";
  action: string;
  agent: string;
  children: GoalNode[];
}

export interface ControlledGoal {
  group_id: string;
  workspace_id: string;
  team_id: string | null;
  project_id: string;
  owner_id: number;
  name: string;
  revoked: boolean;
  plan: {
    intent: Omit<GoalIntent, "visibility"> & {
      visibility: GoalIntent["visibility"] | null;
    };
    decider: number;
    agents: string[];
    nodes: GoalNode[];
    visibility: GoalIntent["visibility"];
    strategy: "single" | "explicit" | "partition";
  };
}

const goals = "/organization/goals";
const path = (id: string) => goals + "/" + encodeURIComponent(id);

export const controlledGoalsApi = {
  create: (goal: NewGoal) =>
    request<{ target_id: string }>(goals, {
      method: "POST",
      body: JSON.stringify(goal),
    }),
  read: (id: string) => request<ControlledGoal>(path(id)),
  revoke: (id: string) =>
    request<{ target_id: string }>(path(id) + "/revoke", { method: "POST" }),
};
