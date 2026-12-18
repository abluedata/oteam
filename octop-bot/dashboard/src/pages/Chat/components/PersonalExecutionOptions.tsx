import { Checkbox, Flex, Radio, Select, Typography } from "antd";
import { useTranslation } from "react-i18next";
import type {
  PersonalExecution,
  PersonalRunner,
} from "../../../api/modules/organizationMessages";

export const defaultExecution: PersonalExecution = {
  mode: "auto",
  collaboration: "auto",
  allowed_runners: [],
};

export const runnerNames = {
  antigravity: "Antigravity",
  codex: "Codex",
} as const;

export function authorizedRunners(value: PersonalExecution): PersonalRunner[] {
  if (value.mode === "direct") return [];
  if (value.mode === "auto") return value.allowed_runners;
  return [value.mode];
}

export function PersonalExecutionOptions({
  value,
  disabled,
  authorized,
  onAuthorize,
  onChange,
}: {
  value: PersonalExecution;
  disabled: boolean;
  authorized: boolean;
  onAuthorize: (granted: boolean) => void;
  onChange: (next: PersonalExecution) => void;
}) {
  const { t } = useTranslation();
  const runners = authorizedRunners(value);
  const agents: PersonalRunner[] = ["antigravity", "codex"];
  return (
    <Flex vertical gap={10} style={{ marginTop: 28 }}>
      <Typography.Text strong>
        {t("chat.publishTask.execution.runner", "执行方式")}
      </Typography.Text>
      <Select<PersonalExecution["mode"]>
        style={{ width: "100%" }}
        disabled={disabled}
        value={value.mode}
        aria-label={t("chat.publishTask.execution.runner", "执行方式")}
        options={[
          {
            value: "auto",
            label: t("chat.publishTask.execution.auto", "自动选择"),
          },
          {
            value: "direct",
            label: t("chat.publishTask.execution.direct", "直连模型"),
          },
          ...agents.map((id) => ({ value: id, label: runnerNames[id] })),
        ]}
        onChange={(mode) => onChange({ ...value, mode, allowed_runners: [] })}
      />
      {value.mode === "auto" && (
        <Flex gap={8} align="center" wrap>
          <Typography.Text type="secondary">
            {t("chat.publishTask.execution.range", "可用外接智能体")}
          </Typography.Text>
          {agents.map((id) => (
            <Checkbox
              key={id}
              disabled={disabled}
              checked={runners.includes(id)}
              onChange={(e) =>
                onChange({
                  ...value,
                  allowed_runners: agents.filter((agent) =>
                    agent === id ? e.target.checked : runners.includes(agent),
                  ),
                })
              }
            >
              {runnerNames[id]}
            </Checkbox>
          ))}
        </Flex>
      )}
      <Typography.Text type="secondary">
        {runners.length
          ? t(
              "chat.publishTask.execution.selection",
              "只在选中的智能体及其可用模型中选择。",
            )
          : t(
              "chat.publishTask.execution.directHint",
              "仅在当前直连供应商的可用模型中选择。",
            )}
      </Typography.Text>
      <Typography.Text strong>
        {t("chat.publishTask.execution.team", "任务分工")}
      </Typography.Text>
      <Radio.Group
        disabled={disabled}
        value={value.collaboration}
        aria-label={t("chat.publishTask.execution.team", "任务分工")}
        options={[
          {
            value: "auto",
            label: t("chat.publishTask.execution.autoTeam", "自动分工"),
          },
          {
            value: "single",
            label: t("chat.publishTask.execution.single", "独立执行"),
          },
          {
            value: "team",
            label: t("chat.publishTask.execution.multi", "多智能体协作"),
          },
        ]}
        onChange={(e) => onChange({ ...value, collaboration: e.target.value })}
      />
      {value.collaboration !== "single" && (
        <Typography.Text type="secondary">
          {t(
            "chat.publishTask.execution.breakdownHint",
            "小 O 可按依赖分配子任务。代码文本会在汇总后审阅，必要时返工并复审。修改仓库请发布项目任务。",
          )}
        </Typography.Text>
      )}
      {runners.length > 0 && (
        <Checkbox
          checked={authorized}
          disabled={disabled}
          onChange={(e) => onAuthorize(e.target.checked)}
        >
          {t(
            "chat.publishTask.execution.consent",
            "允许本次任务使用 {{names}} 的本机登录账号，发送任务文本、后续引导和协作成果。每一步可能消耗额度。",
            { names: runners.map((id) => runnerNames[id]).join(" / ") },
          )}
        </Checkbox>
      )}
    </Flex>
  );
}
