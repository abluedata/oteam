import type { GroupGoal } from "../../api/modules/octopBot";

/** Upper bound of model calls a Goal may take (mirrors the server's model_call_estimate). */
export function goalCallEstimate(goal: GroupGoal): number {
  let members = 0;
  for (const stage of goal.stages)
    for (const task of stage.tasks) {
      const rounds = 1 + (task.max_fix_rounds ?? 2);
      members +=
        rounds * (task.checks.some((check) => check.kind === "review") ? 2 : 1);
    }
  return members + 2 * goal.stages.length + 1;
}
