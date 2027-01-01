import type { SopTemplate, TaskSopRun, TaskSopSummary } from "./sop";

export type AiTeamRoleEngineMode = "inherit" | "external" | "model";

export interface AiTeamRoleEngineSpec {
  mode: AiTeamRoleEngineMode;
  runner?: string;
  model?: string;
  thought_level?: string;
}

export interface AiTeamPipelineRole {
  agent_id: string;
  name: string;
  role_slot: string;
  order: number;
  system_prompt?: string;
  default_model?: string;
  kind?: string;
  managed_runner?: string;
  team_engine?: AiTeamRoleEngineSpec;
  task_engine?: AiTeamRoleEngineSpec;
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
  kind?: string;
  managed_runner?: string;
  team_engine?: AiTeamRoleEngineSpec;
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
  controlled?: boolean;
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
  sop_summary?: TaskSopSummary | null;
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
  handoff_version?: number;
  handoff_active?: boolean;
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

export interface AiTeamLiveActivitySnapshot {
  request_id?: string;
  node_key?: string;
  seq?: number;
  stage?: string;
  agent_id?: string;
  role_name?: string;
  runner?: string;
  engine_kind?: string;
  engine_label?: string;
  model?: string;
  thinking?: string;
  tools?: { id: string; title: string; status: string }[];
}

export interface AiTeamLiveDraft {
  text: string;
  stage?: string;
  role_name?: string;
  agent_id?: string;
  complete?: boolean;
  ts?: number;
}

export interface AiTeamTaskFileEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  mtime: number;
}

export interface AiTeamTaskFilesResponse {
  group_id: string;
  path: string;
  mode: string;
  has_workspace: boolean;
  entries: AiTeamTaskFileEntry[];
}

export interface AiTeamOverview {
  current_user: AiTeamUser;
  active_team_id?: string | null;
  teams: AiTeamTeam[];
  available_roles: AiTeamAvailableRole[];
  code_sources?: AiTeamCodeSource[];
  demo_mode?: boolean;
  users: AiTeamUser[];
  llm_config?: AiTeamLlmConfig;
  tasks: AiTeamTaskSummary[];
  human_requests?: AiTeamHumanRequest[];
  pending_collaborations?: AiTeamTaskSummary[];
  group: AiTeamTaskSummary | null;
  group_messages: AiTeamGroupMessage[];
  group_citations: AiTeamGroupCitation[];
  stale_requirement_ids: string[];
  deliverable_versions: AiTeamDeliverableVersion[];
  live_draft?: AiTeamLiveDraft | null;
  project_requirements: AiTeamRequirement[];
  team_experiences: AiTeamExperience[];
  sop_templates?: SopTemplate[];
  sop_run?: TaskSopRun | null;
}

export interface AiTeamTasksListResponse {
  current_user: AiTeamUser;
  active_team_id?: string | null;
  teams: AiTeamTeam[];
  demo_mode?: boolean;
  llm_config?: AiTeamLlmConfig;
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
  live_draft?: AiTeamLiveDraft | null;
  live_activity?: AiTeamLiveActivitySnapshot | null;
  team_experiences: AiTeamExperience[];
  human_requests?: AiTeamHumanRequest[];
  sop_run?: TaskSopRun | null;
}

export interface AiTeamTaskEvent {
  type: string;
  group_id: string;
  ts?: number;
  seq?: number;
  request_id?: string;
  node_key?: string;
  pipeline_stage?: string;
  version?: number;
  current_version?: number;
  slot?: string;
  agent_id?: string;
  role_name?: string;
  reason?: string;
  error?: string;
  error_message?: string;
  delta?: string;
  draft_text?: string;
  draft_role_name?: string;
  draft_stage?: string;
  draft_complete?: boolean;
  complete?: boolean;
  stage?: string;
  runner?: string;
  engine_kind?: string;
  engine_label?: string;
  model?: string;
  live_activity?: AiTeamLiveActivitySnapshot | null;
  cwd?: string;
  call_id?: string;
  title?: string;
  kind?: string;
  status?: string;
  text?: string;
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
