import { request, requestBlob, requestUpload } from "../request";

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
  message_id: string;
  role: "user" | "assistant" | "error";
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

export interface GroupGoal {
  title: string;
  criteria: string;
  status: "draft" | "active" | "done";
  stages: {
    title: string;
    assignee_id: string | null;
    status: "pending" | "active" | "done";
    evidence: string;
  }[];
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
  goal: (id: string) => request<GroupGoal | null>(groupPath(id) + "/goal"),
  drafts: (id: string) => request<GroupDraft[]>(groupPath(id) + "/drafts"),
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
  team_name: string;
  initial: string;
  avatar_class?: string;
}

export interface AiTeamLlmConfig {
  provider_name: string;
  base_url: string;
  api_key: string;
  api_key_masked?: string;
  model: string;
  enabled: boolean;
  has_api_key: boolean;
}

export interface AiTeamDeliverableVersion {
  version: number;
  title: string;
  content_md: string;
  content_hash: string;
  page_summary: string;
  input_doc_name: string;
  checker_verdict: "pending" | "passed" | "rejected";
  checker_summary: string;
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
}

export interface AiTeamTaskSummary {
  group_id: string;
  group_kind?: "task" | "chat";
  user_group_id?: string;
  owner_user_id: number;
  owner_name: string;
  name: string;
  project_id: string;
  pipeline_stage:
    | "planning"
    | "need_info"
    | "executing"
    | "checking"
    | "awaiting_human"
    | "approved"
    | "halted";
  pipeline_roles?: AiTeamPipelineRole[];
  revision_count: number;
  max_revisions: number;
  budget_used_cents: number;
  budget_limit_cents: number;
  current_version: number;
  preview?: string;
  time_label?: string;
}

export interface AiTeamGroupMessage {
  message_id: string;
  role: string;
  agent_id: string;
  slot: string;
  sender_name: string;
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
  demo_mode?: boolean;
  users: AiTeamUser[];
  llm_config: AiTeamLlmConfig;
  tasks: AiTeamTaskSummary[];
  group: AiTeamTaskSummary | null;
  group_messages: AiTeamGroupMessage[];
  group_citations: AiTeamGroupCitation[];
  stale_requirement_ids: string[];
  deliverable_versions: AiTeamDeliverableVersion[];
  project_requirements: AiTeamRequirement[];
  team_experiences: AiTeamExperience[];
  my_ai_threads: AiTeamMyAiThread[];
  public_threads: AiTeamPublicMessage[];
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
  overview: (groupId?: string | null, teamId?: string | null) => {
    const qs = new URLSearchParams();
    if (groupId) qs.set("group_id", groupId);
    if (teamId) qs.set("team_id", teamId);
    const suffix = qs.toString() ? "?" + qs.toString() : "";
    return request<AiTeamOverview>(root + "/ai-team/overview" + suffix);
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
  createTask: (payload: {
    name: string;
    project_id?: string;
    goal?: string;
    input_doc_name?: string;
    input_content?: string;
    acceptance_criteria?: string;
    budget_limit_cents?: number;
    team_id?: string | null;
    member_agent_ids?: string[] | null;
  }) => request<AiTeamOverview>(root + "/ai-team/tasks", body("POST", payload)),
  updateTaskSettings: (
    groupId: string,
    payload: {
      name?: string;
      project_id?: string;
      budget_limit_cents?: number;
      max_revisions?: number;
      member_agent_ids?: string[] | null;
    },
  ) =>
    request<AiTeamOverview>(
      root + "/ai-team/groups/" + encodeURIComponent(groupId),
      body("PATCH", payload),
    ),
  listMyAiThreads: () =>
    request<AiTeamMyAiThread[]>(root + "/ai-team/my-ai/threads"),
  createMyAiThread: (payload: {
    title?: string;
    project_id?: string;
    visibility?: "public" | "private";
  }) =>
    request<AiTeamMyAiThread>(
      root + "/ai-team/my-ai/threads",
      body("POST", payload),
    ),
  postMyAiMessage: (threadId: string, content: string) =>
    request<{
      thread_id: string;
      user_message: AiTeamMyAiMessage;
      assistant_message: AiTeamMyAiMessage;
      used_real_llm?: boolean;
    }>(
      root +
        "/ai-team/my-ai/threads/" +
        encodeURIComponent(threadId) +
        "/messages",
      body("POST", { content }),
    ),
  patchThreadVisibility: (
    threadId: string,
    payload: { visibility: "private" | "public"; project_id: string },
  ) =>
    request<{ thread_id: string; visibility: string; project_id: string }>(
      root + "/ai-team/threads/" + encodeURIComponent(threadId) + "/visibility",
      body("PATCH", payload),
    ),
  publicThreads: (params?: {
    project_id?: string | null;
    q?: string;
    team_id?: string | null;
  }) => {
    const qs = new URLSearchParams();
    if (params?.project_id) qs.set("project_id", params.project_id);
    if (params?.q) qs.set("q", params.q);
    if (params?.team_id) qs.set("team_id", params.team_id);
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
  }) =>
    request<AiTeamRequirement>(
      root + "/ai-team/requirements",
      body("POST", payload),
    ),
  updateRequirement: (
    reqId: string,
    payload: { statement?: string; revoke?: boolean },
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
      user_message: AiTeamGroupMessage;
      assistant_message: AiTeamGroupMessage;
      generated_version?: { version: number; pipeline_stage: string } | null;
    }>(
      root + "/ai-team/groups/" + encodeURIComponent(groupId) + "/messages",
      body("POST", payload),
    ),
  attachCitation: (groupId: string, msgPk: number) =>
    request<{ group_id: string; msg_pk: number; citation_code: string }>(
      root + "/ai-team/groups/" + encodeURIComponent(groupId) + "/citations",
      body("POST", { msg_pk: msgPk }),
    ),
  createDeliverable: (
    groupId: string,
    payload: {
      title: string;
      content_md: string;
      page_summary?: string;
      input_doc_name?: string;
      cost_cents_delta?: number;
    },
  ) =>
    request<{ version: number; pipeline_stage: string }>(
      root +
        "/ai-team/groups/" +
        encodeURIComponent(groupId) +
        "/deliverables",
      body("POST", payload),
    ),
  approveDeliverable: (groupId: string, version: number) =>
    request<{
      group_id: string;
      version: number;
      human_status: string;
      pipeline_stage: string;
    }>(
      root +
        "/ai-team/groups/" +
        encodeURIComponent(groupId) +
        "/deliverables/" +
        version +
        "/approve",
      { method: "POST" },
    ),
  rejectDeliverable: (
    groupId: string,
    version: number,
    comment: string,
    autoRevise = true,
  ) =>
    request<{
      group_id: string;
      rejected_version: number;
      new_version?: number;
      revision_count?: number;
      max_revisions?: number;
      pipeline_stage: string;
      halted_reason?: string;
      experience_candidate?: AiTeamExperience;
    }>(
      root +
        "/ai-team/groups/" +
        encodeURIComponent(groupId) +
        "/deliverables/" +
        version +
        "/reject",
      body("POST", { comment, auto_revise: autoRevise }),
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
};
