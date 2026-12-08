import { aiTeamCodeSourcesApi } from "./octopBot/codeSources";
import { aiTeamDeliverablesQaApi } from "./octopBot/deliverablesQa";
import { aiTeamExperiencesApi } from "./octopBot/experiences";
import { aiTeamTasksApi } from "./octopBot/tasks";
import { aiTeamTeamsRolesApi } from "./octopBot/teamsRoles";

export * from "./octopBot/botWorkspace";
export * from "./octopBot/aiTeamTypes";
export {
  aiTeamCodeSourcesApi,
  aiTeamDeliverablesQaApi,
  aiTeamExperiencesApi,
  aiTeamTasksApi,
  aiTeamTeamsRolesApi,
};

export const aiTeamApi = {
  ...aiTeamTasksApi,
  ...aiTeamTeamsRolesApi,
  ...aiTeamDeliverablesQaApi,
  ...aiTeamExperiencesApi,
  ...aiTeamCodeSourcesApi,
};
