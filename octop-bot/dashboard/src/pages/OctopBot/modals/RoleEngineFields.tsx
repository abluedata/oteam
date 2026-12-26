import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  filterExternalModel,
  thoughtLevelDisplayName,
} from "../../../utils/externalModelOptions";
import { Alert, Input, Select, Tag } from "antd";
import {
  externalAgentIds,
  externalAgentLabels,
} from "../../../api/modules/externalAgents";
import {
  executionEngineApi,
  type ExecutionEnginePayload,
  type ExternalAgentStatus,
} from "../../../api/modules/executionEngine";
import type {
  AiTeamAvailableRole,
  AiTeamPipelineRole,
  AiTeamRoleEngineSpec,
} from "../../../api/modules/octopBot";
import styles from "../AiTeamWorkspace.module.less";
import {
  decodeCompactEngineValue,
  encodeCompactEngineValue,
  externalRunnerDisplayName,
  normalizeRoleEngineSpec,
  resolveEffectiveRoleEngineSummary,
  resolveRoleBaseDefaultLabel,
} from "./roleEngineHelpers";

export function useExecutionEngineCatalog(
  open: boolean,
): ExecutionEnginePayload | null {
  const [catalog, setCatalog] = useState<ExecutionEnginePayload | null>(null);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void executionEngineApi
      .get()
      .then((res) => {
        if (!cancelled) setCatalog(res);
      })
      .catch(() => {
        // non-blocking metadata enrichment
      });
    return () => {
      cancelled = true;
    };
  }, [open]);
  return catalog;
}

function findExternalStatus(
  catalog: ExecutionEnginePayload | null,
  runner?: string,
): ExternalAgentStatus | undefined {
  if (!catalog || !runner) return undefined;
  return catalog.external_agents?.find((item) => item.runner === runner);
}

export function RoleDefaultEngineTag({
  role,
  catalog,
}: {
  role: Pick<AiTeamAvailableRole, "managed_runner" | "team_engine">;
  catalog: ExecutionEnginePayload | null;
}) {
  const summary = resolveEffectiveRoleEngineSummary(
    role,
    catalog?.engine ?? null,
    null,
  );
  if (summary.source === "team_role") {
    return (
      <Tag color={summary.kind === "external" ? "purple" : "cyan"}>
        引擎：{summary.shortBadge}
      </Tag>
    );
  }
  if (summary.source === "managed_default") {
    return <Tag color="geekblue">自带：{summary.shortBadge}</Tag>;
  }
  return null;
}

export interface TeamRoleEngineEditorProps {
  role: Pick<AiTeamAvailableRole, "managed_runner" | "default_model">;
  value: AiTeamRoleEngineSpec;
  onChange: (next: AiTeamRoleEngineSpec) => void;
  defaultModel: string;
  onDefaultModelChange: (next: string) => void;
  catalog: ExecutionEnginePayload | null;
}

export function TeamRoleEngineEditor({
  role,
  value,
  onChange,
  defaultModel,
  onDefaultModelChange,
  catalog,
}: TeamRoleEngineEditorProps) {
  const { t } = useTranslation();
  const spec = normalizeRoleEngineSpec(value);
  const selectVal = encodeCompactEngineValue(spec);
  const baseDefault = resolveRoleBaseDefaultLabel(
    { managed_runner: role.managed_runner, team_engine: undefined },
    catalog?.engine ?? null,
    false,
  );
  const extStatus =
    spec.mode === "external"
      ? findExternalStatus(catalog, spec.runner)
      : undefined;
  const modelOptions = extStatus?.model_options ?? [];
  const selectModel = (model: string) =>
    onChange({
      ...spec,
      model,
      thought_level: spec.runner === "pi" ? "" : spec.thought_level,
    });
  const thoughtOptions = extStatus?.thought_level_options ?? [];
  const policyBlocked =
    spec.mode === "external" && catalog && catalog.policy_allowed === false;
  const binaryMissing =
    spec.mode === "external" && extStatus && !extStatus.binary_found;
  const authMissing =
    spec.mode === "external" &&
    extStatus &&
    extStatus.status === "auth_required";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div>
        <div className={styles.aiRolesFieldLabel}>
          角色默认执行引擎（所有包含此角色的任务自动继承，也可在单任务临时覆盖）
        </div>
        <Select
          style={{ width: "100%" }}
          aria-label="角色默认执行引擎"
          value={selectVal}
          onChange={(nextVal) =>
            onChange(decodeCompactEngineValue(nextVal, spec))
          }
          options={[
            {
              value: "inherit",
              label: `跟随默认（当前：${baseDefault}）`,
            },
            {
              value: "external:antigravity",
              label: "Antigravity（本机 CLI · 支持读取代码与规划核验）",
            },
            {
              value: "external:codex",
              label: "Codex（本机 CLI · 支持代码工作区执行与改写）",
            },
            {
              value: "external:pi",
              label: "Pi（本机 CLI · 支持读取、搜索和修改工作区文件）",
            },
            {
              value: "model",
              label: "内置 API 对话模型（纯文本直连，不调用本机 CLI）",
            },
          ]}
        />
      </div>

      {policyBlocked && (
        <Alert
          type="warning"
          showIcon
          message="当前多人服务器环境尚未开放外部智能体策略，启动前需管理员在「模型配置」中开启。"
        />
      )}
      {!policyBlocked && (binaryMissing || authMissing) && extStatus && (
        <Alert
          type="warning"
          showIcon
          message={
            extStatus.summary ||
            `${externalRunnerDisplayName(
              spec.runner,
            )} 当前尚未安装或未登录，启动任务预检时将提示先完成登录。`
          }
        />
      )}

      {spec.mode === "external" && (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            gap: 8,
          }}
        >
          <div>
            <div className={styles.aiRolesFieldLabel}>
              {externalRunnerDisplayName(spec.runner)} 模型（可选）
            </div>
            {modelOptions.length > 0 ? (
              <Select
                style={{ width: "100%" }}
                value={spec.model || ""}
                showSearch={spec.runner === "pi"}
                filterOption={filterExternalModel}
                onChange={selectModel}
                options={[
                  {
                    value: "",
                    label: extStatus?.default_model
                      ? `默认模型 (${extStatus.default_model})`
                      : "跟随 CLI 默认模型",
                  },
                  ...modelOptions.map((opt) => ({
                    value: opt.id,
                    label: opt.name || opt.id,
                  })),
                ]}
              />
            ) : (
              <Input
                placeholder="留空使用 CLI 默认模型"
                value={spec.model || ""}
                onChange={(e) => selectModel(e.target.value)}
              />
            )}
          </div>
          <div>
            <div className={styles.aiRolesFieldLabel}>思考档位（可选）</div>
            {thoughtOptions.length > 0 ? (
              <Select
                style={{ width: "100%" }}
                value={spec.thought_level || ""}
                onChange={(tl) => onChange({ ...spec, thought_level: tl })}
                options={[
                  {
                    value: "",
                    label: extStatus?.default_thought_level
                      ? `默认 (${extStatus.default_thought_level})`
                      : "跟随默认档位",
                  },
                  ...thoughtOptions.map((opt) => ({
                    value: opt.id,
                    label: thoughtLevelDisplayName(
                      t,
                      opt.id,
                      opt.name || opt.id,
                    ),
                  })),
                ]}
              />
            ) : (
              <Input
                placeholder="如 low / medium / high（留空默认）"
                value={spec.thought_level || ""}
                onChange={(e) =>
                  onChange({ ...spec, thought_level: e.target.value })
                }
              />
            )}
          </div>
        </div>
      )}

      {spec.mode === "model" && (
        <div>
          <div className={styles.aiRolesFieldLabel}>
            指定内置 API 模型（可选，格式如 provider/model，留空使用激活模型）
          </div>
          <Input
            placeholder="留空使用当前激活的内置对话模型"
            value={spec.model || ""}
            onChange={(e) => selectModel(e.target.value)}
          />
        </div>
      )}

      {spec.mode === "inherit" && (
        <div>
          <div className={styles.aiRolesFieldLabel}>
            默认对话模型偏好（可选，当运行于内置模型时生效）
          </div>
          <Input
            value={defaultModel}
            onChange={(e) => onDefaultModelChange(e.target.value)}
          />
        </div>
      )}
    </div>
  );
}

export interface TaskRoleInlineEngineSelectProps {
  role?: Pick<
    AiTeamAvailableRole & AiTeamPipelineRole,
    "name" | "managed_runner" | "team_engine" | "task_engine"
  > | null;
  override?: AiTeamRoleEngineSpec | null;
  disabled?: boolean;
  catalog: ExecutionEnginePayload | null;
  onChange: (next: AiTeamRoleEngineSpec) => void;
}

export function TaskRoleInlineEngineSelect({
  role,
  override,
  disabled = false,
  catalog,
  onChange,
}: TaskRoleInlineEngineSelectProps) {
  const inheritLabel = resolveRoleBaseDefaultLabel(
    role,
    catalog?.engine ?? null,
    true,
  );
  const currentVal = encodeCompactEngineValue(override);
  return (
    <Select
      size="small"
      disabled={disabled}
      aria-label={`${role?.name || "AI"} 本任务执行引擎`}
      style={{ minWidth: 168 }}
      value={currentVal}
      onChange={(val) => onChange(decodeCompactEngineValue(val, override))}
      options={[
        { value: "inherit", label: `默认 (${inheritLabel})` },
        ...externalAgentIds.map((id) => ({
          value: `external:${id}`,
          label: `本任务：${externalAgentLabels[id]}`,
        })),
        { value: "model", label: "本任务：内置 API 模型" },
      ]}
    />
  );
}
