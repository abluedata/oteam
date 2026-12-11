import type { AiTeamOverview } from "../../../api/modules/octopBot";

export function directoryTaskKey(overview: AiTeamOverview) {
  return (
    "oteam.teamTasks.last." +
    JSON.stringify([
      overview.current_user.id,
      overview.active_team_id ?? overview.group?.user_group_id ?? "",
    ])
  );
}

export function rememberDirectoryTask(key: string, groupId: string) {
  try {
    localStorage.setItem(key, groupId);
  } catch {
    // Browsers with restricted storage still support direct task links.
  }
}

export function preferredDirectoryTask(
  overview: AiTeamOverview,
  defaultToFirst: boolean,
) {
  let previous: string | null = null;
  try {
    previous = localStorage.getItem(directoryTaskKey(overview));
  } catch {
    // Use the current list when a prior selection is unavailable.
  }
  const available = overview.tasks.filter(
    (task) => !task.archived_at && task.group_kind !== "chat",
  );
  return (
    available.find((task) => task.group_id === previous) ??
    (defaultToFirst ? available[0] : undefined)
  );
}
