import {
  externalAgentLabels,
  isExternalAgentId,
  type ExternalAgentId,
} from "../../../api/modules/externalAgents";
import type { ActiveExecutionEngineState } from "../../../api/modules/executionEngine";
import type { SopTemplate } from "../../../api/modules/octopBot/sop";
import type {
  AiTeamAvailableRole,
  AiTeamPipelineRole,
  AiTeamRoleEngineSpec,
} from "../../../api/modules/octopBot";

export const INHERIT_ROLE_ENGINE: AiTeamRoleEngineSpec = {
  mode: "inherit",
  runner: "",
  model: "",
  thought_level: "",
};

export function externalRunnerDisplayName(runner?: string | null): string {
  const clean = (runner || "").trim().toLowerCase();
  if (isExternalAgentId(clean)) return externalAgentLabels[clean];
  return clean || "外部智能体";
}

export function normalizeRoleEngineSpec(
  raw?: AiTeamRoleEngineSpec | null,
): AiTeamRoleEngineSpec {
  if (!raw || !raw.mode || raw.mode === "inherit") {
    return { ...INHERIT_ROLE_ENGINE };
  }
  if (raw.mode === "external") {
    const runner = (raw.runner || "").trim().toLowerCase();
    if (!isExternalAgentId(runner)) {
      return { ...INHERIT_ROLE_ENGINE };
    }
    return {
      mode: "external",
      runner,
      model: (raw.model || "").trim(),
      thought_level: (raw.thought_level || "").trim(),
    };
  }
  if (raw.mode === "model") {
    return {
      mode: "model",
      runner: "",
      model: (raw.model || "").trim(),
      thought_level: "",
    };
  }
  return { ...INHERIT_ROLE_ENGINE };
}

export interface EffectiveRoleEngineSummary {
  kind: "external" | "model";
  source: "task_override" | "team_role" | "managed_default" | "global_default";
  runner: string;
  model: string;
  shortBadge: string;
  inheritHint: string;
}

export function resolveRoleBaseDefaultLabel(
  role:
    | Pick<
        AiTeamAvailableRole & AiTeamPipelineRole,
        "managed_runner" | "team_engine"
      >
    | null
    | undefined,
  globalEngine?: ActiveExecutionEngineState | null,
  includeTeamEngine = true,
): string {
  if (includeTeamEngine) {
    const teamSpec = normalizeRoleEngineSpec(role?.team_engine);
    if (teamSpec.mode === "external") {
      return externalRunnerDisplayName(teamSpec.runner);
    }
    if (teamSpec.mode === "model") {
      return teamSpec.model ? `API (${teamSpec.model})` : "内置 API 模型";
    }
  }
  const managed = (role?.managed_runner || "").trim().toLowerCase();
  if (isExternalAgentId(managed)) {
    return externalRunnerDisplayName(managed);
  }
  if (globalEngine?.kind === "external_agent" && globalEngine.runner) {
    return `全局 ${externalRunnerDisplayName(globalEngine.runner)}`;
  }
  return globalEngine?.model
    ? `全局模型 (${globalEngine.model})`
    : "全局默认引擎";
}

export function resolveEffectiveRoleEngineSummary(
  role:
    | Pick<
        AiTeamAvailableRole & AiTeamPipelineRole,
        "managed_runner" | "team_engine" | "task_engine"
      >
    | null
    | undefined,
  globalEngine?: ActiveExecutionEngineState | null,
  overrideSpec?: AiTeamRoleEngineSpec | null,
): EffectiveRoleEngineSummary {
  const taskSpec = normalizeRoleEngineSpec(
    overrideSpec !== undefined ? overrideSpec : role?.task_engine,
  );
  const inheritHint = resolveRoleBaseDefaultLabel(role, globalEngine, true);
  if (taskSpec.mode === "external") {
    const label = externalRunnerDisplayName(taskSpec.runner);
    return {
      kind: "external",
      source: "task_override",
      runner: taskSpec.runner || "",
      model: taskSpec.model || "",
      shortBadge: label,
      inheritHint,
    };
  }
  if (taskSpec.mode === "model") {
    return {
      kind: "model",
      source: "task_override",
      runner: "",
      model: taskSpec.model || "",
      shortBadge: taskSpec.model ? `API · ${taskSpec.model}` : "API 模型",
      inheritHint,
    };
  }

  const teamSpec = normalizeRoleEngineSpec(role?.team_engine);
  if (teamSpec.mode === "external") {
    const label = externalRunnerDisplayName(teamSpec.runner);
    return {
      kind: "external",
      source: "team_role",
      runner: teamSpec.runner || "",
      model: teamSpec.model || "",
      shortBadge: label,
      inheritHint,
    };
  }
  if (teamSpec.mode === "model") {
    return {
      kind: "model",
      source: "team_role",
      runner: "",
      model: teamSpec.model || "",
      shortBadge: teamSpec.model ? `API · ${teamSpec.model}` : "API 模型",
      inheritHint,
    };
  }

  const managed = (role?.managed_runner || "").trim().toLowerCase();
  if (isExternalAgentId(managed)) {
    const label = externalRunnerDisplayName(managed);
    return {
      kind: "external",
      source: "managed_default",
      runner: managed,
      model: "",
      shortBadge: label,
      inheritHint,
    };
  }

  if (globalEngine?.kind === "external_agent" && globalEngine.runner) {
    return {
      kind: "external",
      source: "global_default",
      runner: globalEngine.runner,
      model: globalEngine.model || "",
      shortBadge: externalRunnerDisplayName(globalEngine.runner),
      inheritHint,
    };
  }
  return {
    kind: "model",
    source: "global_default",
    runner: "",
    model: globalEngine?.model || "",
    shortBadge: "",
    inheritHint,
  };
}

export type CompactEngineOptionValue =
  | "inherit"
  | `external:${ExternalAgentId}`
  | "model";

export function encodeCompactEngineValue(
  spec?: AiTeamRoleEngineSpec | null,
): CompactEngineOptionValue {
  const norm = normalizeRoleEngineSpec(spec);
  if (norm.mode === "external" && isExternalAgentId(norm.runner)) {
    return `external:${norm.runner}`;
  }
  if (norm.mode === "model") {
    return "model";
  }
  return "inherit";
}

export function decodeCompactEngineValue(
  value: string,
  previous?: AiTeamRoleEngineSpec | null,
): AiTeamRoleEngineSpec {
  const prev = normalizeRoleEngineSpec(previous);
  const runner = value.startsWith("external:")
    ? value.slice("external:".length)
    : "";
  if (isExternalAgentId(runner)) {
    return {
      mode: "external",
      runner,
      model: prev.runner === runner ? prev.model : "",
      thought_level: prev.runner === runner ? prev.thought_level : "",
    };
  }
  if (value === "model") {
    return {
      mode: "model",
      runner: "",
      model: prev.mode === "model" ? prev.model : "",
      thought_level: "",
    };
  }
  return { ...INHERIT_ROLE_ENGINE };
}

export function sopSelectionValue(template: SopTemplate) {
  return `${template.sop_id}:${template.published_version_id ?? ""}`;
}

export function buildTaskAssignment(
  sopSelection: string | null,
  roleIds: string[],
  overrides: Record<string, AiTeamRoleEngineSpec>,
) {
  if (sopSelection) {
    const [sop_template_id, sop_version_id] = sopSelection.split(":");
    if (!sop_version_id) throw new Error("请先选择可用的 SOP 发布版本");
    return { sop_template_id, sop_version_id };
  }
  return {
    member_agent_ids: roleIds.length ? roleIds : undefined,
    role_engines: buildTaskRoleEnginesMap(roleIds, overrides),
  };
}

export function buildTaskRoleEnginesMap(
  selectedRoleIds: string[],
  overrides: Record<string, AiTeamRoleEngineSpec>,
  includeInheritResets = false,
): Record<string, AiTeamRoleEngineSpec> | undefined {
  const out: Record<string, AiTeamRoleEngineSpec> = {};
  let hasEntries = false;
  for (const aid of selectedRoleIds) {
    const spec = normalizeRoleEngineSpec(overrides[aid]);
    if (spec.mode !== "inherit" || (includeInheritResets && aid in overrides)) {
      out[aid] = spec;
      hasEntries = true;
    }
  }
  return hasEntries ? out : undefined;
}
