import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { parseApiError } from "../../../utils/apiError";
import {
  isExternalAgentId,
  externalAgentLabels,
  type ExternalAgentId,
} from "../../../api/modules/externalAgents";
import type { ExecutionEnginePayload } from "../../../api/modules/executionEngine";
import { resolveEffectiveRoleEngineSummary } from "./roleEngineHelpers";
import {
  Alert,
  Checkbox,
  Input,
  InputNumber,
  Radio,
  Select,
  Space,
  Switch,
  Typography,
} from "antd";
import type {
  AiTeamAvailableRole,
  AiTeamCodeSource,
} from "../../../api/modules/octopBot";
import {
  controlledGoalsApi,
  type GoalIntent,
  type NewGoal,
} from "../../../api/modules/octopBot/controlledGoals";

export interface ControlledDraftOptions {
  mode: GoalIntent["mode"];
  visibility: GoalIntent["visibility"];
  agents: string[];
  prototype_first: boolean;
  build_contract: boolean;
  independent_review: boolean;
  allow_delegate: boolean;
  project_runner?: ExternalAgentId;
  decision: string;
  action_budget: number;
  source_ids: string[];
  source_permissions: Record<string, "read" | "write">;
}

export function createDefaultControlledOptions(
  hasTeam: boolean,
): ControlledDraftOptions {
  return {
    mode: "auto",
    visibility: hasTeam ? "workspace" : "private",
    agents: [],
    prototype_first: true,
    build_contract: false,
    independent_review: true,
    allow_delegate: true,
    decision: "",
    action_budget: 16,
    source_ids: [],
    source_permissions: {},
  };
}

export async function submitControlledGoalFromModal({
  goalText,
  chatSource,
  projectId,
  materials,
  teamId,
  deciderId,
  ownerId,
  options,
  commandRef,
  requiredMsg,
  failedMsg,
}: {
  goalText: string;
  chatSource?: NewGoal["chat_source"];
  projectId: string;
  materials: string;
  teamId: string | null;
  deciderId: number;
  ownerId: number;
  options: ControlledDraftOptions;
  commandRef: { current: { body: string; id: string } | undefined };
  requiredMsg: string;
  failedMsg: string;
}): Promise<{ target_id: string }> {
  if (options.mode === "fixed" && !options.agents.length) {
    throw new Error(requiredMsg);
  }
  const personal = options.visibility === "private";
  const normalizedPermissions: Record<string, "read" | "write"> = {};
  for (const sid of options.source_ids) {
    const perm = options.source_permissions[sid];
    if (perm === "write" || perm === "read") {
      normalizedPermissions[sid] = perm;
    }
  }
  const hasExplicitPermissions = Object.values(normalizedPermissions).some(
    (p) => p === "write",
  );
  const input: Omit<NewGoal, "command_id"> = {
    chat_source: chatSource,
    team_id: teamId,
    project_id: projectId.trim() || "default",
    decider_id: personal ? ownerId : deciderId || ownerId,
    intent: {
      goal: goalText.trim(),
      mode: options.mode,
      visibility: options.visibility,
      agents: options.mode === "auto" ? [] : options.agents,
      prototype_first: options.prototype_first,
      build_contract:
        options.prototype_first && options.build_contract ? true : undefined,
      decision: options.decision.trim(),
      independent_review: options.independent_review,
      allow_delegate: options.mode !== "fixed" && options.allow_delegate,
      independent_inputs: false,
      project_runner: options.project_runner,
      action_budget: options.action_budget,
      source_ids: options.source_ids,
      ...(hasExplicitPermissions
        ? { source_permissions: normalizedPermissions }
        : {}),
    },
    materials: materials.trim(),
    criteria: "",
  };
  const body = JSON.stringify(input);
  if (commandRef.current?.body !== body) {
    commandRef.current = {
      body,
      id:
        crypto.randomUUID?.() ??
        crypto.getRandomValues(new Uint32Array(4)).join("-"),
    };
  }
  const res = await controlledGoalsApi.create({
    ...input,
    command_id: commandRef.current.id,
  });
  if (!res.target_id) throw new Error(failedMsg);
  return res;
}

function draftRoles(o: ControlledDraftOptions) {
  if (o.mode !== "auto" && o.agents.length) return [...o.agents];
  if (o.mode !== "fixed" && o.allow_delegate)
    return ["ai-planner", "ai-executor"];
  return ["ai-executor"];
}

export function minimumProjectActions(o: ControlledDraftOptions) {
  const prototype = o.prototype_first ? (o.build_contract ? 2 : 1) : 0;
  return draftRoles(o).length + 2 + Number(o.independent_review) + prototype;
}

export function projectRunnerFor(
  catalog: ExecutionEnginePayload | null,
  options: ControlledDraftOptions,
  roles: AiTeamAvailableRole[],
): ExternalAgentId | undefined {
  const engine = catalog?.engine;
  if (engine?.kind !== "external_agent" || !isExternalAgentId(engine.runner))
    return;
  const ids = draftRoles(options);
  if (options.independent_review) ids.push("ai-checker");
  return ids.some(
    (id) =>
      resolveEffectiveRoleEngineSummary(
        roles.find((r) => r.agent_id === id),
        engine,
      ).kind === "external",
  )
    ? engine.runner
    : undefined;
}

export function controlledFailure(error: unknown, t: TFunction) {
  const reason = parseApiError(error)?.details?.reason;
  if (reason === "external_auth_required")
    return t("controlledGoal.engineLogin");
  if (reason === "model_unavailable") return t("controlledGoal.engineMissing");
  if (reason === "uncontrolled_engine")
    return t("controlledGoal.engineMismatch");
  if (
    typeof reason === "string" &&
    (reason.startsWith("external_") || reason === "workspace_engine_changed")
  )
    return t("controlledGoal.externalCheckFailed");
  return error instanceof Error ? error.message : t("controlledGoal.failed");
}

interface Props {
  projectRunner?: ExternalAgentId;
  enabled: boolean;
  onToggle: (next: boolean) => void;
  options: ControlledDraftOptions;
  onChange: (patch: Partial<ControlledDraftOptions>) => void;
  hasTeam: boolean;
  availableRoles: AiTeamAvailableRole[];
  codeSources?: AiTeamCodeSource[];
}

export function ControlledExecutionFields({
  projectRunner,
  enabled,
  onToggle,
  options,
  onChange,
  hasTeam,
  availableRoles,
  codeSources,
}: Props) {
  const { t } = useTranslation();

  return (
    <div
      style={{
        padding: "10px 12px",
        borderRadius: 10,
        border: "1px solid var(--fn-border-primary)",
        background: "var(--fn-bg-secondary)",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
        }}
      >
        <div>
          <Typography.Text strong>
            {t("controlledGoal.controlledSwitchTitle", "关键步骤需审批")}
          </Typography.Text>
          <Typography.Text
            type="secondary"
            style={{ display: "block", fontSize: 12 }}
          >
            {enabled
              ? t(
                  "controlledGoal.controlledSwitchHint",
                  "需要审批时，任务会等确认后再继续。",
                )
              : t(
                  "controlledGoal.controlledSwitchOffHint",
                  "按普通任务流程发布。",
                )}
          </Typography.Text>
        </div>
        <Switch
          checked={enabled}
          onChange={onToggle}
          aria-label={t(
            "controlledGoal.controlledSwitchTitle",
            "关键步骤需审批",
          )}
        />
      </div>

      {enabled && (
        <Space
          direction="vertical"
          size={10}
          style={{ width: "100%", marginTop: 12 }}
        >
          {projectRunner && (
            <Checkbox
              checked={options.project_runner === projectRunner}
              onChange={(e) =>
                onChange({
                  project_runner: e.target.checked ? projectRunner : undefined,
                })
              }
            >
              {t("controlledGoal.externalConsent", {
                runner: externalAgentLabels[projectRunner],
                defaultValue:
                  "允许 {{runner}} 接收本任务目标、资料、规则、审批及后续补充，仅生成文本。发布前将先发送无业务内容的检测请求。",
              })}
            </Checkbox>
          )}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
            <div style={{ flex: "1 1 220px" }}>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {t("controlledGoal.mode")}
              </Typography.Text>
              <div style={{ marginTop: 4 }}>
                <Radio.Group
                  size="small"
                  value={options.mode}
                  onChange={(e) =>
                    onChange({
                      mode: e.target.value as GoalIntent["mode"],
                      ...(e.target.value === "auto" ? { agents: [] } : {}),
                    })
                  }
                >
                  <Radio.Button value="auto">
                    {t("controlledGoal.auto")}
                  </Radio.Button>
                  <Radio.Button value="fixed">
                    {t("controlledGoal.fixed")}
                  </Radio.Button>
                  <Radio.Button value="hybrid">
                    {t("controlledGoal.hybrid")}
                  </Radio.Button>
                </Radio.Group>
              </div>
            </div>

            <div style={{ flex: "1 1 180px" }}>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {t("controlledGoal.budget")}
              </Typography.Text>
              <div style={{ marginTop: 4 }}>
                <InputNumber
                  size="small"
                  min={1}
                  max={64}
                  aria-label={t("controlledGoal.budget")}
                  value={options.action_budget}
                  onChange={(val) =>
                    onChange({
                      action_budget:
                        typeof val === "number" && val >= 1 && val <= 64
                          ? Math.trunc(val)
                          : 16,
                    })
                  }
                  style={{ width: "100%" }}
                />
                {options.action_budget < minimumProjectActions(options) && (
                  <Typography.Text type="danger" role="alert">
                    {t("controlledGoal.budgetTooLow", {
                      count: minimumProjectActions(options),
                    })}
                  </Typography.Text>
                )}
              </div>
            </div>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
            <div style={{ flex: "1 1 200px" }}>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {t("controlledGoal.visibility")}
              </Typography.Text>
              <Select
                size="small"
                style={{ width: "100%", marginTop: 4 }}
                aria-label={t("controlledGoal.visibility")}
                disabled={!hasTeam}
                value={hasTeam ? options.visibility : "private"}
                onChange={(val) =>
                  onChange({ visibility: val as GoalIntent["visibility"] })
                }
                options={[
                  ...(hasTeam
                    ? [
                        {
                          value: "workspace",
                          label: t("controlledGoal.workspace"),
                        },
                        { value: "task", label: t("controlledGoal.task") },
                      ]
                    : []),
                  { value: "private", label: t("controlledGoal.private") },
                ]}
              />
            </div>

            {options.mode !== "auto" && (
              <div style={{ flex: "1 1 220px" }}>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {t("controlledGoal.agents")}
                </Typography.Text>
                <Select
                  mode="multiple"
                  size="small"
                  style={{ width: "100%", marginTop: 4 }}
                  aria-label={t("controlledGoal.agents")}
                  value={options.agents}
                  onChange={(agents) => onChange({ agents })}
                  placeholder={t(
                    options.mode === "fixed"
                      ? "controlledGoal.required"
                      : "controlledGoal.optional",
                  )}
                  options={availableRoles.map((role) => ({
                    value: role.agent_id,
                    label: role.name,
                    disabled:
                      role.agent_id === "ai-checker" &&
                      options.independent_review,
                  }))}
                />
              </div>
            )}
          </div>

          {options.allow_delegate &&
            (options.mode === "auto" ||
              (options.mode === "hybrid" && !options.agents.length)) && (
              <Typography.Text type="secondary">
                {t(
                  options.independent_review
                    ? "controlledGoal.teamWithReview"
                    : "controlledGoal.teamDraft",
                )}
              </Typography.Text>
            )}

          <Space wrap size={12}>
            <Checkbox
              checked={options.prototype_first}
              onChange={(e) =>
                onChange({
                  prototype_first: e.target.checked,
                  build_contract: e.target.checked
                    ? options.build_contract
                    : false,
                })
              }
            >
              {t("controlledGoal.prototypeFirst")}
            </Checkbox>
            <Checkbox
              disabled={
                options.mode !== "auto" && options.agents.includes("ai-checker")
              }
              checked={options.independent_review}
              onChange={(e) =>
                onChange({ independent_review: e.target.checked })
              }
            >
              {t("controlledGoal.independent")}
            </Checkbox>
            {options.prototype_first && (
              <Checkbox
                checked={options.build_contract}
                onChange={(e) => onChange({ build_contract: e.target.checked })}
              >
                {t("controlledGoal.buildContract")}
              </Checkbox>
            )}
          </Space>

          <Input
            size="small"
            aria-label={t("controlledGoal.decision")}
            value={options.decision}
            onChange={(e) => onChange({ decision: e.target.value })}
            placeholder={t("controlledGoal.decisionHint")}
            maxLength={300}
          />

          {codeSources && codeSources.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <Select
                mode="multiple"
                size="small"
                style={{ width: "100%" }}
                value={options.source_ids}
                onChange={(source_ids) => {
                  const nextPermissions: Record<string, "read" | "write"> = {};
                  for (const id of source_ids) {
                    nextPermissions[id] =
                      options.source_permissions[id] ?? "read";
                  }
                  onChange({ source_ids, source_permissions: nextPermissions });
                }}
                placeholder={t("controlledGoal.sources")}
                options={codeSources.map((s) => ({
                  value: s.source_id,
                  label: s.name,
                }))}
              />
              {options.source_ids.length > 0 && (
                <div
                  data-testid="controlled-repo-permissions"
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                    padding: "8px 10px",
                    borderRadius: 8,
                    border: "1px solid var(--fn-border-primary)",
                    background: "var(--fn-bg-primary)",
                  }}
                >
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {t(
                      "controlledGoal.repoPermissionsTitle",
                      "按代码仓分别设置权限（默认只读，可随时单仓撤回写权限）",
                    )}
                  </Typography.Text>
                  {options.source_ids.map((sid) => {
                    const src = codeSources.find((s) => s.source_id === sid);
                    const isLocalDir = src?.source_type === "local_dir";
                    const perm = isLocalDir
                      ? options.source_permissions[sid] ?? "read"
                      : "read";
                    return (
                      <div
                        key={sid}
                        data-testid={`repo-perm-row-${sid}`}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                        }}
                      >
                        <div
                          style={{
                            flex: 1,
                            minWidth: 0,
                            display: "flex",
                            flexDirection: "column",
                          }}
                        >
                          <Typography.Text ellipsis style={{ fontSize: 12.5 }}>
                            {src?.name || sid}
                          </Typography.Text>
                          {!isLocalDir && (
                            <Typography.Text
                              type="secondary"
                              style={{ fontSize: 11 }}
                            >
                              {t(
                                "controlledGoal.repoLocalOnlyWriteHint",
                                "仅本地目录可设为可写",
                              )}
                            </Typography.Text>
                          )}
                        </div>
                        <Radio.Group
                          size="small"
                          aria-label={src?.name || sid}
                          value={perm}
                          onChange={(e) =>
                            onChange({
                              source_permissions: {
                                ...options.source_permissions,
                                [sid]: e.target.value as "read" | "write",
                              },
                            })
                          }
                        >
                          <Radio.Button value="read">
                            {t("controlledGoal.repoPermRead", "只读")}
                          </Radio.Button>
                          <Radio.Button value="write" disabled={!isLocalDir}>
                            {t("controlledGoal.repoPermWrite", "可写")}
                          </Radio.Button>
                        </Radio.Group>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <Alert
            type="info"
            showIcon
            message={
              Object.values(options.source_permissions).includes("write")
                ? t(
                    "controlledGoal.repoWriteScope",
                    "已按仓库分别授权：可写仓支持受控写入，只读仓越权写入会被程序拦下并进入申请，随时可按单仓撤回写权限。",
                  )
                : t(
                    options.prototype_first && options.build_contract
                      ? "controlledGoal.contractScope"
                      : "controlledGoal.textOnly",
                  )
            }
          />
        </Space>
      )}
    </div>
  );
}
