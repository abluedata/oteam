import { useTranslation } from "react-i18next";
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
  decision: string;
  action_budget: number;
  source_ids: string[];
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
    independent_review: false,
    allow_delegate: false,
    decision: "",
    action_budget: 16,
    source_ids: [],
  };
}

export async function submitControlledGoalFromModal({
  goalText,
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
  const input: Omit<NewGoal, "command_id"> = {
    team_id: teamId,
    project_id: projectId.trim() || "default",
    decider_id: personal ? ownerId : deciderId || ownerId,
    intent: {
      goal: goalText.trim(),
      mode: options.mode,
      visibility: options.visibility,
      agents: options.agents,
      prototype_first: options.prototype_first,
      build_contract:
        options.prototype_first && options.build_contract ? true : undefined,
      decision: options.decision.trim(),
      independent_review: options.independent_review,
      allow_delegate: options.allow_delegate,
      independent_inputs: options.allow_delegate,
      action_budget: options.action_budget,
      source_ids: options.source_ids,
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

interface Props {
  enabled: boolean;
  onToggle: (next: boolean) => void;
  options: ControlledDraftOptions;
  onChange: (patch: Partial<ControlledDraftOptions>) => void;
  hasTeam: boolean;
  availableRoles: AiTeamAvailableRole[];
  codeSources?: AiTeamCodeSource[];
}

/**
 * Controlled execution section embedded inside the unified Publish Task modal.
 * Uses stock Ant Design controls only — no stylesheet edits.
 */
export function ControlledExecutionFields({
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
                    onChange({ mode: e.target.value as GoalIntent["mode"] })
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
                  }))}
                />
              </div>
            )}
          </div>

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
            <Select
              mode="multiple"
              size="small"
              style={{ width: "100%" }}
              value={options.source_ids}
              onChange={(source_ids) => onChange({ source_ids })}
              placeholder={t("controlledGoal.sources")}
              options={codeSources.map((s) => ({
                value: s.source_id,
                label: s.name,
              }))}
            />
          )}

          <Alert
            type="info"
            showIcon
            message={t(
              options.prototype_first && options.build_contract
                ? "controlledGoal.contractScope"
                : "controlledGoal.textOnly",
            )}
          />
        </Space>
      )}
    </div>
  );
}
