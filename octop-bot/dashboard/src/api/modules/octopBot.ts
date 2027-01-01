import { aiTeamCodeSourcesApi } from "./octopBot/codeSources";
import { aiTeamDeliverablesQaApi } from "./octopBot/deliverablesQa";
import { aiTeamExperiencesApi } from "./octopBot/experiences";
import { aiTeamSopApi } from "./octopBot/sop";
import { aiTeamTasksApi } from "./octopBot/tasks";
import { aiTeamTeamsRolesApi } from "./octopBot/teamsRoles";

export * from "./octopBot/botWorkspace";
export * from "./octopBot/aiTeamTypes";
export * from "./octopBot/sop";
export {
  aiTeamCodeSourcesApi,
  aiTeamDeliverablesQaApi,
  aiTeamExperiencesApi,
  aiTeamSopApi,
  aiTeamTasksApi,
  aiTeamTeamsRolesApi,
};

export const aiTeamApi = {
  ...aiTeamTasksApi,
  ...aiTeamTeamsRolesApi,
  ...aiTeamDeliverablesQaApi,
  ...aiTeamExperiencesApi,
  ...aiTeamCodeSourcesApi,
  sop: aiTeamSopApi,
};
