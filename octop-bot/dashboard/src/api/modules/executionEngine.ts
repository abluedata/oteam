import { request } from "../request";

export type ExecutionEngineKind = "model" | "external_agent";
export type { ExternalAgentId } from "./externalAgents";

export type ExternalAgentProbeStatus =
  | "ready"
  | "installed"
  | "binary_missing"
  | "node_missing"
  | "auth_required"
  | "quota_limited"
  | "network_error"
  | "adapter_timeout"
  | "account_timeout"
  | "protocol_error";

export interface ExternalAgentOption {
  id: string;
  name: string;
}

export interface ActiveExecutionEngineState {
  kind: ExecutionEngineKind;
  runner: string;
  provider_name: string;
  model: string;
  thought_level?: string;
  activated_at: number;
  activated_by: number | null;
}

export interface ExternalAgentStatus {
  runner: string;
  label: string;
  status: ExternalAgentProbeStatus;
  ready: boolean;
  binary_found: boolean;
  protocol_ok: boolean;
  account_checked: boolean;
  account_ok: boolean;
  version: string;
  command: string;
  available_models: string[];
  model_options?: ExternalAgentOption[];
  thought_level_options?: ExternalAgentOption[];
  default_model?: string;
  default_thought_level?: string;
  reason: string;
  summary: string;
  login_steps: string[];
  install_script: string;
  docs_url: string;
  checked_at: number;
}

export interface ExecutionEnginePayload {
  engine: ActiveExecutionEngineState;
  label: string;
  ready: boolean;
  regular_model_available: boolean;
  background_assist_mode: "regular_model" | "degraded";
  multi_user_server: boolean;
  multi_user_allowed: boolean;
  policy_allowed: boolean;
  can_manage: boolean;
  is_admin: boolean;
  external_agents: ExternalAgentStatus[];
}

export interface SetExecutionEnginePayload {
  kind: ExecutionEngineKind;
  runner?: string;
  provider_name?: string;
  model?: string;
  thought_level?: string;
  verify_account?: boolean;
}

export const executionEngineApi = {
  get: () =>
    request<ExecutionEnginePayload>("/execution-engine", { priority: "high" }),

  probe: (runner: string) =>
    request<ExternalAgentStatus>(
      `/execution-engine/external-agents/${encodeURIComponent(runner)}/probe`,
      { method: "POST" },
    ),

  set: (body: SetExecutionEnginePayload) =>
    request<ExecutionEnginePayload>("/execution-engine", {
      method: "PUT",
      body: JSON.stringify(body),
    }),

  setPolicy: (allow_multi_user: boolean) =>
    request<ExecutionEnginePayload>("/execution-engine/policy", {
      method: "PUT",
      body: JSON.stringify({ allow_multi_user }),
    }),
};
