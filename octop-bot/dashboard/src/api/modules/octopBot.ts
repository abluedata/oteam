import { getApiUrl } from "../config";
import { getAuthToken, request, requestBlob, requestUpload } from "../request";

export interface WorkspaceBot {
  avatar?: BotAppearance;
  agent_id: string;
  name: string;
  description?: string | null;
  icon_url?: string | null;
  icon_name?: string | null;
  color?: string | null;
  is_main: boolean;
  kind?: string;
  is_private: boolean;
  can_join_group?: boolean;
}
export interface BotAppearance {
  shape: string;
  color: string;
  source: "character" | "photo";
}
export interface AvatarPhoto {
  id: string;
  name: string;
  mime: string;
  bytes: number;
  created_at: number;
  image: string;
}
interface ImportedPhoto {
  id: string;
  name: string;
}
export const botAppearanceApi = {
  set: (id: string, shape: string, color: string) =>
    request<BotAppearance>(
      "/octop-bot/bots/" + encodeURIComponent(id) + "/appearance",
      body("PUT", { shape, color }),
    ),
  reset: (id: string) =>
    request<BotAppearance>(
      "/octop-bot/bots/" + encodeURIComponent(id) + "/appearance",
      { method: "DELETE" },
    ),
  photos: (offset = 0) =>
    request<{ items: AvatarPhoto[]; total: number; next: number | null }>(
      "/octop-bot/avatar-library?limit=48&offset=" + offset,
    ),
  import: (files: File[]) => {
    const form = new FormData();
    for (const file of files) form.append("files", file);
    return requestUpload<{
      imported: ImportedPhoto[];
      duplicates: ImportedPhoto[];
      failed: { name: string; message: string }[];
    }>("/octop-bot/avatar-library/import", form);
  },
  remove: (id: string) =>
    request<void>("/octop-bot/avatar-library/" + encodeURIComponent(id), {
      method: "DELETE",
    }),
  photo: (agentId: string, photo_id: string) =>
    request<{ icon_url: string }>(
      "/octop-bot/bots/" + encodeURIComponent(agentId) + "/avatar-photo",
      body("PUT", { photo_id }),
    ),
};

export interface BotGroup {
  group_id: string;
  name: string;
  admin_id: string;
  member_ids: string[];
  reply_mode: "admin_first" | "all_members";
  /** Member turns hand-offs may start per owner message before pausing (1–10). */
  max_hops?: number;
  group_kind?: "chat" | "task";
}

export type SectionColor = "blue" | "orange" | "green" | "purple" | "pink";
export interface BotSection {
  name: string;
  items: string[];
  collapsed?: boolean;
  color?: SectionColor | null;
}
export interface BotLayout {
  revision: number;
  sections: BotSection[];
  pinned: string[];
}

export interface BotWorkspace extends BotLayout {
  chief_id: string;
  bots: WorkspaceBot[];
  groups: BotGroup[];
}

export interface GroupMessage {
  is_wrap_up?: boolean;
  stage_number?: number | null;
  attachment_paths?: string[];
  /** For role "event": limit, no_progress, stopped or continued. */
  event?: string | null;
  /** The hand-off this reply answers. */
  reply_to?: { from_agent: string | null; task: string } | null;
  message_id: string;
  role: "user" | "assistant" | "error" | "event";
  agent_id: string | null;
  text: string;
  created_at: number;
  request_id: string;
  thread_id?: string | null;
}

export interface ChatReference {
  part: number;
  message_seq?: number;
  message_id?: string | null;
  agent_id: string;
  thread_id: string;
  title: string;
  excerpt: string;
}
export interface SideMessage {
  role: "user" | "assistant";
  text: string;
}
export interface GroupFile {
  name: string;
  path: string;
  is_dir: boolean;
}
export interface RetainedFolder {
  agent_id: string;
  name: string;
  path: string;
}
export interface GroupDraft {
  agent_id: string;
  request_id: string;
  text: string;
}

export type GoalFileKind = "md" | "docx" | "xlsx" | "pptx" | "csv" | "any";
export type GoalCheckKind =
  | "exists"
  | "opens"
  | "sections"
  | "table_columns"
  | "manual"
  | "review";
export interface GoalDeliverable {
  id: string;
  path: string;
  kind: GoalFileKind;
  sections?: string[] | null;
}
export interface GoalCheck {
  id: string;
  kind: GoalCheckKind;
  deliverable?: string | null;
  columns?: string[] | null;
  text?: string | null;
  reviewer_id?: string | null;
}
export interface GoalCheckResult {
  check_id: string;
  passed: boolean | null;
  detail: string;
}
export interface GoalTask {
  id: string;
  assignee_id: string | null;
  task: string;
  deliverables: GoalDeliverable[];
  checks: GoalCheck[];
  max_fix_rounds: number;
  status?:
    | "pending"
    | "working"
    | "fixing"
    | "blocked"
    | "reviewing"
    | "passed";
  fix_rounds?: number;
  failures?: string[];
  results?: GoalCheckResult[];
  result_message_ids?: string[];
  verdict?: "pass" | "fail" | null;
}
export interface GoalStage {
  id: string;
  title: string;
  status: "pending" | "active" | "review" | "passed";
  evidence: string;
  tasks: GoalTask[];
}
export interface GroupGoal {
  version?: 2;
  goal_id?: string;
  title: string;
  criteria: string;
  constraints?: string[];
  status: "draft" | "active" | "paused" | "waiting_user" | "done" | "stopped";
  stages: GoalStage[];
  summary?: string;
  revision?: { reason: string; stages: GoalStage[] } | null;
}

const root = "/octop-bot";
const groupPath = (id: string) => root + "/groups/" + encodeURIComponent(id);
function body(method: string, value: unknown): RequestInit {
  return { method, body: JSON.stringify(value) };
}

export const octopBotApi = {
  workspace: () => request<BotWorkspace>(root + "/workspace"),
  saveLayout: (layout: BotLayout) =>
    request<BotLayout>(root + "/layout", body("PUT", layout)),
  createGroup: (group: Omit<BotGroup, "group_id">) =>
    request<BotGroup>(root + "/groups", body("POST", group)),
  updateGroup: (id: string, group: Omit<BotGroup, "group_id">) =>
    request<BotGroup>(groupPath(id), body("PATCH", group)),
  deleteGroup: (id: string) =>
    request<void>(groupPath(id), { method: "DELETE" }),
  messages: (id: string, after?: string) =>
    request<GroupMessage[]>(
      groupPath(id) +
        "/messages" +
        (after ? "?after_id=" + encodeURIComponent(after) : ""),
    ),
  send: (
    id: string,
    text: string,
    mention_ids: string[],
    request_id: string,
    attachment_paths: string[] = [],
  ) =>
    request<GroupMessage[]>(
      groupPath(id) + "/messages",
      body("POST", { text, mention_ids, request_id, attachment_paths }),
    ),
  continueRoom: (id: string) =>
    request<GroupMessage[]>(groupPath(id) + "/continue", { method: "POST" }),
  stopRoom: (id: string) =>
    request<{ stopped_turns: number }>(groupPath(id) + "/stop", {
      method: "POST",
    }),
  goal: (id: string) => request<GroupGoal | null>(groupPath(id) + "/goal"),
  drafts: (id: string) => request<GroupDraft[]>(groupPath(id) + "/drafts"),
  decideRevision: (id: string, accept: boolean) =>
    request<GroupGoal>(
      groupPath(id) + "/goal/revision",
      body("POST", { accept }),
    ),
  saveGoal: (id: string, goal: GroupGoal) =>
    request<GroupGoal>(groupPath(id) + "/goal", body("PUT", goal)),
  side: (
    agentId: string,
    thread_id: string,
    question: string,
    snapshot_seq: number | undefined,
    turns: SideMessage[],
  ) =>
    request<{ answer: string; snapshot_seq: number }>(
      root + "/bots/" + encodeURIComponent(agentId) + "/side",
      body("POST", { thread_id, question, snapshot_seq, turns }),
    ),
  search: (query: string) =>
    request<{ matches: ChatReference[]; indexing: boolean }>(
      root + "/history/search?with_status=true&q=" + encodeURIComponent(query),
    ),
  reference: (ref: ChatReference) =>
    request<{ text: string }>(
      root + "/bots/" + encodeURIComponent(ref.agent_id) + "/reference",
      body("POST", {
        thread_id: ref.thread_id,
        message_seq: ref.message_seq,
        message_id: ref.message_id,
      }),
    ),
  memory: (groupId?: string) =>
    request<{ text: string }>(
      (groupId ? groupPath(groupId) : root) + "/memory",
    ),
  saveMemory: (text: string, groupId?: string) =>
    request<{ text: string }>(
      (groupId ? groupPath(groupId) : root) + "/memory",
      body("PUT", { text }),
    ),
  privacy: (agentId: string, value: boolean) =>
    request<WorkspaceBot>(
      root + "/bots/" + encodeURIComponent(agentId) + "/privacy",
      body("PUT", { private: value }),
    ),
  files: (id: string, path: string) =>
    request<GroupFile[]>(
      groupPath(id) + "/files?path=" + encodeURIComponent(path),
    ),
  download: (id: string, path: string) =>
    requestBlob(groupPath(id) + "/file?path=" + encodeURIComponent(path)),
  upload: (id: string, file: File) => {
    const data = new FormData();
    data.append("file", file);
    return requestUpload<GroupFile>(groupPath(id) + "/files", data);
  },
  retainedFolders: () => request<RetainedFolder[]>(root + "/retained-folders"),
  releaseFolder: (id: string) =>
    request<void>(root + "/retained-folders/" + encodeURIComponent(id), {
      method: "DELETE",
    }),
};

export interface BotImSession {
  channel_id: string;
  session_key: string;
  channel_name: string;
  platform: string;
  subject: string;
  chat_type: string;
  linked: boolean;
  linked_elsewhere: boolean;
}

export const botGroupIm = {
  list: (id: string) => request<BotImSession[]>(groupPath(id) + "/im-sessions"),
  update: (id: string, session: BotImSession, linked: boolean) =>
    request<BotImSession[]>(groupPath(id) + "/im-sessions", {
      method: "PUT",
      body: JSON.stringify({
        channel_id: session.channel_id,
        session_key: session.session_key,
        linked,
      }),
    }),
};

export interface AiTeamPipelineRole {
  agent_id: string;
  name: string;
  role_slot: string;
  order: number;
  system_prompt?: string;
  default_model?: string;
}

export interface AiTeamAvailableRole {
  agent_id: string;
  name: string;
  description: string;
  system_prompt: string;
  default_model: string;
  owner_user_id: number;
  is_shared: boolean;
  is_preset: boolean;
  color: string;
  icon_name: string;
}

export interface AiTeamTeam {
  team_id: string;
  name: string;
  description: string;
  member_count: number;
}

export interface AiTeamUser {
  id: number;
  username: string;
  display_name: string;
  job_title: string;
  role_title?: string;
  responsibility?: string;
  team_name: string;
  initial: string;
  avatar_class?: string;
  pending_count?: number;
}

export interface AiTeamExecutionEngineInfo {
  kind: "model" | "external_agent";
  runner: string;
  label: string;
  ready: boolean;
  policy_allowed: boolean;
  status: string;
}

export interface AiTeamLlmConfig {
  provider_name: string;
  base_url: string;
  api_key: string;
  api_key_masked?: string;
  model: string;
  enabled: boolean;
  has_api_key: boolean;
  execution_engine?: AiTeamExecutionEngineInfo;
}

export interface AiTeamCollaborator {
  user_id: number;
  user_name: string;
  role_title: string;
  initial?: string;
  focus: string;
  status: "pending" | "revised" | "confirmed";
  last_comment: string;
}

export interface AiTeamHumanRequest {
  request_id: string;
  group_id: string;
  task_title?: string;
  from_user_id: number;
  from_user_name: string;
  target_user_id: number;
  target_user_name: string;
  target_role_title?: string;
  question: string;
  context: string;
  options: string[];
  status: "pending" | "answered";
  answer: string;
  saved_req_id?: string | null;
  time_label?: string;
  created_at?: number;
}

export interface AiTeamConflictSide {
  user_id: number;
  user_name: string;
  role_title: string;
  stance: string;
}

export interface AiTeamConflict {
  id: string;
  topic: string;
  sides: AiTeamConflictSide[];
  ai_suggestion: string;
  options: string[];
}

export interface AiTeamExecutionStep {
  id: string;
  label: string;
  risk: "low" | "medium" | "high";
  reversible: boolean;
  status: "pending" | "running" | "done" | "cancelled" | "reverted";
  risk_note: string;
}

export interface AiTeamExecutionPlan {
  steps: AiTeamExecutionStep[];
  has_high_risk: boolean;
}

export interface AiTeamExecutionState {
  approved_by_user_id: number;
  approved_by_name: string;
  countdown_seconds: number;
  countdown_until: number;
  countdown_left: number;
  current_step_idx: number;
  run_token: number;
  stopped_by_user_id?: number | null;
  stopped_by_name?: string | null;
  rolled_back: boolean;
  has_high_risk: boolean;
  steps: AiTeamExecutionStep[];
}

export interface AiTeamDeliverableVersion {
  version: number;
  title: string;
  content_md: string;
  content_hash: string;
  page_summary: string;
  input_doc_name: string;
  author_label?: string;
  checker_verdict: "pending" | "passed" | "rejected" | "self_fixed";
  checker_summary: string;
  check_fixed?: string;
  check_attention?: string;
  human_status: "pending" | "approved" | "rejected" | "superseded";
  human_comment: string;
  time_label?: string;
  citations: {
    msg_pk: number;
    citation_code: string;
    owner_name: string;
    quote_excerpt: string;
    requirement_id?: string;
  }[];
  experiences: {
    exp_id: string;
    version: number;
    title: string;
    applicable_when?: string;
  }[];
}

export interface AiTeamExperience {
  exp_id: string;
  project_id: string;
  title: string;
  applicable_when: string;
  not_applicable_when: string;
  action_steps: string;
  source_group_id: string;
  source_revision_note: string;
  status: "candidate" | "published" | "disabled";
  version: number;
  reviewed_by_name: string;
  author_user_id?: number;
  author_name?: string;
  used_task_count?: number;
}

export interface AiTeamRequirement {
  req_id: string;
  project_id: string;
  source_thread_id: string;
  source_msg_pk: number;
  title: string;
  statement: string;
  status: "active" | "superseded" | "revoked";
  version: number;
  confirmed_by?: number;
  confirmed_by_name: string;
  used_task_count?: number;
}

export type AiTeamPipelineStage =
  | "planning"
  | "need_info"
  | "executing"
  | "checking"
  | "paused"
  | "awaiting_human"
  | "exec_countdown"
  | "executing_actions"
  | "exec_stopped"
  | "approved"
  | "error";

export type AiTeamCodeSourceType = "git" | "local_dir" | "server_dir";

export interface AiTeamCodeSource {
  source_id: string;
  team_id: string;
  project_id: string;
  name: string;
  source_type: AiTeamCodeSourceType;
  location: string;
  location_display: string;
  default_branch: string;
  subdirectory: string;
  auth_kind: "none" | "token";
  has_credential: boolean;
  created_by: number;
  can_manage: boolean;
  created_at: number;
  updated_at: number;
  last_used_at: number;
}

export interface AiTeamCodeSourceCapabilities {
  is_admin: boolean;
  in_container: boolean;
  git_available: boolean;
  can_browse_server_dir: boolean;
  workspace_root_dir?: string | null;
}

export interface AiTeamCodeSourceProbeResult {
  ok: boolean;
  source_type: AiTeamCodeSourceType;
  location?: string;
  location_display?: string;
  is_git_repo: boolean;
  suggested_name: string;
  default_branch: string;
  branches: string[];
  head_commit: string;
  dirty_files: number;
  top_entries: string[];
  message: string;
}

export interface AiTeamTaskCodeBinding {
  source_id: string;
  name: string;
  source_type: AiTeamCodeSourceType;
  location: string;
  location_display: string;
  branch: string;
  subdirectory: string;
  task_branch: string;
  access_mode: string;
  sync_status: string;
  sync_message: string;
  head_commit: string;
  file_count_preview: number;
}

export interface AiTeamTaskSummary {
  group_id: string;
  group_kind?: "task" | "chat";
  user_group_id?: string;
  creator_user_id?: number;
  creator_name?: string;
  approver_user_id?: number;
  approver_name?: string;
  owner_user_id: number;
  owner_name: string;
  name: string;
  project_id: string;
  goal?: string;
  pipeline_stage: AiTeamPipelineStage;
  error_message?: string;
  archived_at?: number | null;
  pipeline_roles?: AiTeamPipelineRole[];
  revision_count: number;
  current_version: number;
  collaborators?: AiTeamCollaborator[];
  conflict?: AiTeamConflict | null;
  execution?: AiTeamExecutionState | null;
  execution_plan?: AiTeamExecutionPlan;
  applied_author_ids?: number[];
  referenced_rules_count?: number;
  code_source?: AiTeamTaskCodeBinding | null;
  task_workspace?: {
    mode: string;
    work_dir?: string;
    branch?: string;
    last_outcome?: {
      mode: string;
      work_dir?: string;
      changed_files?: string[];
      diff_stat?: string;
      head_commit?: string;
      artifacts?: { path: string; size: number }[];
    };
  } | null;
  preview?: string;
  time_label?: string;
}

export interface AiTeamGroupMessage {
  message_id: string;
  role: string;
  agent_id: string;
  slot: string;
  sender_name: string;
  sender_user_id?: number | null;
  sender_role_title?: string;
  text: string;
  time_label: string;
}

export interface AiTeamGroupCitation {
  msg_pk: number;
  citation_code: string;
  owner_name: string;
  quote_excerpt: string;
  requirement_id: string;
  requirement_status: string;
  requirement_version: number;
}

export interface AiTeamMyAiMessage {
  msg_pk: number;
  citation_code: string;
  seq: number;
  role: "user" | "assistant";
  text: string;
  is_ai_suggestion: boolean;
  time_label: string;
  requirement_id?: string;
  requirement_status?: string;
  requirement_version?: number;
}

export interface AiTeamMyAiThread {
  thread_id: string;
  agent_id: string;
  title: string;
  project_id: string;
  visibility: "public" | "private";
  last_active: number;
  messages: AiTeamMyAiMessage[];
}

export interface AiTeamPublicMessage {
  thread_id: string;
  thread_title: string;
  project_id: string;
  owner_user_id: number;
  owner_name: string;
  observer_readonly: boolean;
  msg_pk: number;
  citation_code: string;
  msg_role: "user" | "assistant";
  is_ai_suggestion: boolean;
  authority_tag: string;
  requirement_id: string;
  requirement_status: string;
  requirement_version: number;
  text: string;
  time_label: string;
}

export interface AiTeamOverview {
  current_user: AiTeamUser;
  active_team_id?: string | null;
  teams: AiTeamTeam[];
  available_roles: AiTeamAvailableRole[];
  code_sources?: AiTeamCodeSource[];
  demo_mode?: boolean;
  users: AiTeamUser[];
  llm_config: AiTeamLlmConfig;
  tasks: AiTeamTaskSummary[];
  human_requests?: AiTeamHumanRequest[];
  pending_collaborations?: AiTeamTaskSummary[];
  group: AiTeamTaskSummary | null;
  group_messages: AiTeamGroupMessage[];
  group_citations: AiTeamGroupCitation[];
  stale_requirement_ids: string[];
  deliverable_versions: AiTeamDeliverableVersion[];
  project_requirements: AiTeamRequirement[];
  team_experiences: AiTeamExperience[];
  public_threads?: AiTeamPublicMessage[];
}

export interface AiTeamTasksListResponse {
  current_user: AiTeamUser;
  active_team_id?: string | null;
  teams: AiTeamTeam[];
  demo_mode?: boolean;
  llm_config: AiTeamLlmConfig;
  tasks: AiTeamTaskSummary[];
  human_requests?: AiTeamHumanRequest[];
  pending_collaborations?: AiTeamTaskSummary[];
}

export interface AiTeamTaskDetail {
  group: AiTeamTaskSummary;
  group_messages: AiTeamGroupMessage[];
  group_citations: AiTeamGroupCitation[];
  stale_requirement_ids: string[];
  deliverable_versions: AiTeamDeliverableVersion[];
  team_experiences: AiTeamExperience[];
  human_requests?: AiTeamHumanRequest[];
}

export interface AiTeamTaskEvent {
  type: string;
  group_id: string;
  ts?: number;
  pipeline_stage?: string;
  version?: number;
  slot?: string;
  agent_id?: string;
  role_name?: string;
  reason?: string;
  error?: string;
  delta?: string;
}

export interface AiTeamCitationContext {
  msg_pk: number;
  citation_code: string;
  thread_id: string;
  thread_title: string;
  project_id: string;
  owner_user_id: number;
  owner_name: string;
  observer_readonly: boolean;
  referenced_task_count: number;
  requirement: AiTeamRequirement | null;
  context_messages: {
    msg_pk: number;
    citation_code: string;
    seq: number;
    role: string;
    speaker: string;
    badge: string;
    is_ai_suggestion: boolean;
    is_target: boolean;
    text: string;
    time_label: string;
  }[];
  security_rules: string[];
}

export const aiTeamApi = {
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
        const url = getApiUrl(apiPath);
        const headers: Record<string, string> = {
          Accept: "text/event-stream",
        };
        const token = getAuthToken();
        if (token) {
          headers.Authorization = `Bearer ${token}`;
        }
        const res = await fetch(url, {
          method: "GET",
          headers,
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
  experiences: (params?: {
    team_id?: string | null;
    status?: string;
    project_id?: string;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.team_id) qs.set("team_id", params.team_id);
    if (params?.status) qs.set("status", params.status);
    if (params?.project_id) qs.set("project_id", params.project_id);
    if (params?.limit !== undefined) qs.set("limit", String(params.limit));
    if (params?.offset !== undefined) qs.set("offset", String(params.offset));
    const suffix = qs.toString() ? "?" + qs.toString() : "";
    return request<AiTeamExperience[]>(root + "/ai-team/experiences" + suffix);
  },
  requirements: (params?: { team_id?: string | null; project_id?: string }) => {
    const qs = new URLSearchParams();
    if (params?.team_id) qs.set("team_id", params.team_id);
    if (params?.project_id) qs.set("project_id", params.project_id);
    const suffix = qs.toString() ? "?" + qs.toString() : "";
    return request<AiTeamRequirement[]>(
      root + "/ai-team/requirements" + suffix,
    );
  },
  myTeams: () => request<AiTeamTeam[]>(root + "/ai-team/my-teams"),
  roles: (teamId?: string | null) =>
    request<AiTeamAvailableRole[]>(
      root +
        "/ai-team/roles" +
        (teamId ? "?team_id=" + encodeURIComponent(teamId) : ""),
    ),
  users: (teamId?: string | null) =>
    request<AiTeamUser[]>(
      root +
        "/ai-team/users" +
        (teamId ? "?team_id=" + encodeURIComponent(teamId) : ""),
    ),
  seedDemo: () =>
    request<AiTeamOverview>(root + "/ai-team/seed-demo", { method: "POST" }),
  getLlmConfig: () => request<AiTeamLlmConfig>(root + "/ai-team/llm-config"),
  saveLlmConfig: (payload: {
    provider_name?: string;
    base_url: string;
    model: string;
    api_key?: string | null;
    enabled: boolean;
  }) =>
    request<AiTeamLlmConfig>(
      root + "/ai-team/llm-config",
      body("PUT", payload),
    ),
  testLlmConfig: (payload?: {
    provider_name?: string;
    base_url?: string;
    model?: string;
    api_key?: string | null;
    enabled?: boolean;
  }) =>
    request<{ ok: boolean; message: string }>(
      root + "/ai-team/llm-config/test",
      payload ? body("POST", payload) : { method: "POST" },
    ),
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
    name?: string;
    project_id?: string;
    goal?: string;
    input_doc_name?: string;
    input_content?: string;
    acceptance_criteria?: string;
    approver_user_id?: number | null;
    team_id?: string | null;
    member_agent_ids?: string[] | null;
    code_source_id?: string | null;
    code_branch?: string;
    code_subdirectory?: string;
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
  updateMemberDuty: (
    teamId: string,
    memberUserId: number,
    payload: { role_title: string; responsibility: string },
  ) =>
    request<{ user_id: number; role_title: string; responsibility: string }>(
      root +
        "/ai-team/teams/" +
        encodeURIComponent(teamId) +
        "/members/" +
        memberUserId,
      body("PATCH", payload),
    ),
  patchThreadVisibility: (
    threadId: string,
    payload: {
      visibility: "private" | "public";
      project_id: string;
      team_id?: string | null;
    },
  ) =>
    request<{ thread_id: string; visibility: string; project_id: string }>(
      root + "/ai-team/threads/" + encodeURIComponent(threadId) + "/visibility",
      body("PATCH", payload),
    ),
  publicThreads: (params?: {
    project_id?: string | null;
    q?: string;
    team_id?: string | null;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.project_id) qs.set("project_id", params.project_id);
    if (params?.q) qs.set("q", params.q);
    if (params?.team_id) qs.set("team_id", params.team_id);
    if (params?.limit !== undefined) qs.set("limit", String(params.limit));
    if (params?.offset !== undefined) qs.set("offset", String(params.offset));
    const suffix = qs.toString() ? "?" + qs.toString() : "";
    return request<AiTeamPublicMessage[]>(
      root + "/ai-team/public-threads" + suffix,
    );
  },
  citationContext: (msgPk: number) =>
    request<AiTeamCitationContext>(
      root + "/ai-team/citations/" + msgPk + "/context",
    ),
  confirmRequirement: (payload: {
    thread_id: string;
    msg_pk: number;
    title: string;
    statement: string;
    project_id?: string;
    req_id?: string | null;
    team_id?: string | null;
  }) =>
    request<AiTeamRequirement>(
      root + "/ai-team/requirements",
      body("POST", payload),
    ),
  promoteMyAiRule: (payload: {
    title?: string;
    statement: string;
    thread_id?: string;
    msg_pk?: number;
    project_id?: string;
    team_id?: string | null;
  }) =>
    request<AiTeamRequirement>(
      root + "/ai-team/promote-rule",
      body("POST", payload),
    ),
  updateRequirement: (
    reqId: string,
    payload: {
      title?: string;
      statement?: string;
      revoke?: boolean;
      enable?: boolean;
    },
  ) =>
    request<{
      req_id: string;
      status: string;
      version: number;
      alerted_groups: string[];
    }>(
      root + "/ai-team/requirements/" + encodeURIComponent(reqId),
      body("PATCH", payload),
    ),
  postTaskMessage: (
    groupId: string,
    payload: {
      text: string;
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
      used_real_llm?: boolean;
      llm_mode?: string;
      llm_error?: string | null;
    }>(
      root + "/ai-team/groups/" + encodeURIComponent(groupId) + "/messages",
      body("POST", payload),
    ),
  attachCitation: (groupId: string, msgPk: number) =>
    request<{ group_id: string; msg_pk: number; citation_code: string }>(
      root + "/ai-team/groups/" + encodeURIComponent(groupId) + "/citations",
      body("POST", { msg_pk: msgPk }),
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
  syncRequirement: (groupId: string, reqId: string) =>
    request<{
      group_id: string;
      req_id: string;
      pipeline_stage: string;
      async_running?: boolean;
    }>(
      root +
        "/ai-team/tasks/" +
        encodeURIComponent(groupId) +
        "/sync-requirement",
      body("POST", { req_id: reqId }),
    ),
  manageRequirementRef: (
    groupId: string,
    action: "attach" | "detach",
    reqId: string,
  ) =>
    request<{ group_id: string; req_id: string; action: string }>(
      root +
        "/ai-team/tasks/" +
        encodeURIComponent(groupId) +
        "/requirement-refs",
      body("POST", { action, req_id: reqId }),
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
  createExperience: (payload: {
    title: string;
    statement: string;
    project_id?: string;
    source_group_id?: string | null;
    team_id?: string | null;
  }) =>
    request<AiTeamExperience>(
      root + "/ai-team/experiences",
      body("POST", payload),
    ),
  publishExperience: (
    expId: string,
    patch?: {
      title?: string;
      applicable_when?: string;
      not_applicable_when?: string;
      action_steps?: string;
    },
  ) =>
    request<AiTeamExperience>(
      root + "/ai-team/experiences/" + encodeURIComponent(expId) + "/publish",
      body("POST", patch ?? {}),
    ),
  disableExperience: (expId: string) =>
    request<{ exp_id: string; status: string; version?: number }>(
      root + "/ai-team/experiences/" + encodeURIComponent(expId) + "/disable",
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
  codeSources: (teamId?: string | null) =>
    request<{
      items: AiTeamCodeSource[];
      capabilities: AiTeamCodeSourceCapabilities;
    }>(
      root +
        "/ai-team/code-sources" +
        (teamId ? "?team_id=" + encodeURIComponent(teamId) : ""),
    ),
  createCodeSource: (payload: {
    name?: string;
    source_type: AiTeamCodeSourceType;
    location: string;
    default_branch?: string;
    subdirectory?: string;
    credential?: string;
    project_id?: string;
    team_id?: string | null;
  }) =>
    request<AiTeamCodeSource>(
      root + "/ai-team/code-sources",
      body("POST", payload),
    ),
  updateCodeSource: (
    sourceId: string,
    payload: {
      name?: string;
      location?: string;
      default_branch?: string;
      subdirectory?: string;
      credential?: string;
      clear_credential?: boolean;
      project_id?: string;
    },
  ) =>
    request<AiTeamCodeSource>(
      root + "/ai-team/code-sources/" + encodeURIComponent(sourceId),
      body("PATCH", payload),
    ),
  deleteCodeSource: (sourceId: string) =>
    request<{ deleted: boolean; source_id: string }>(
      root + "/ai-team/code-sources/" + encodeURIComponent(sourceId),
      { method: "DELETE" },
    ),
  probeCodeSource: (payload: {
    source_id?: string | null;
    source_type?: AiTeamCodeSourceType;
    location?: string;
    subdirectory?: string;
    credential?: string;
  }) =>
    request<AiTeamCodeSourceProbeResult>(
      root + "/ai-team/code-sources/probe",
      body("POST", payload),
    ),
  bindTaskCodeSource: (
    groupId: string,
    payload: {
      code_source_id?: string | null;
      code_branch?: string;
      code_subdirectory?: string;
    },
  ) =>
    request<AiTeamTaskDetail>(
      root + "/ai-team/tasks/" + encodeURIComponent(groupId) + "/code-source",
      body("PUT", payload),
    ),
};
