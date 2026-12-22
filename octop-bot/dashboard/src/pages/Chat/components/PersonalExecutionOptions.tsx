import { useState } from "react";
import { UsersRound } from "lucide-react";
import { Checkbox, Flex, Radio, Select, Typography } from "antd";
import { useTranslation } from "react-i18next";
import type {
  PersonalExecution,
  PersonalRunner,
} from "../../../api/modules/organizationMessages";
import { workspacesApi } from "../../../api/modules/workspaces";
import styles from "./PersonalExecutionOptions.module.less";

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
  const [workspaces, setWorkspaces] = useState<
    { value: string; label: string }[]
  >([]);
  const [loading, setLoading] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  async function loadWorkspaces() {
    setLoading(true);
    setUnavailable(false);
    try {
      const { items } = await workspacesApi.list();
      setWorkspaces(
        items
          .filter((ws) => ws.delegated)
          .map((ws) => ({ value: ws.id, label: ws.name })),
      );
    } catch {
      setWorkspaces([]);
      setUnavailable(true);
    } finally {
      setLoading(false);
    }
  }
  const runners = authorizedRunners(value);
  const agents: PersonalRunner[] = ["antigravity", "codex"];
  return (
    <div className={styles.options}>
      <div className={styles.fields}>
        <div className={styles.field}>
          <Typography.Text strong>
            {t("workspaceDelegation.workspace", "已授权的工作区")}
          </Typography.Text>
          <Select
            allowClear
            disabled={disabled}
            value={value.workspace_id || undefined}
            aria-label={t("workspaceDelegation.workspace", "已授权的工作区")}
            placeholder={t("workspaceDelegation.none", "不操作文件")}
            options={workspaces}
            loading={loading}
            notFoundContent={
              loading
                ? null
                : unavailable
                ? t(
                    "workspaceDelegation.loadFailed",
                    "未能加载工作区，请重试。",
                  )
                : t("workspaceDelegation.empty", "请先在「工作区」中授权小o。")
            }
            onOpenChange={(open) => {
              if (open) void loadWorkspaces();
            }}
            onChange={(workspace_id?: string) =>
              onChange({
                mode: "direct",
                collaboration: "auto",
                allowed_runners: [],
                workspace_id,
              })
            }
          />
        </div>
        {!value.workspace_id && (
          <div className={styles.field}>
            <Typography.Text strong>
              {t("chat.publishTask.execution.runner", "执行方式")}
            </Typography.Text>
            <Select<PersonalExecution["mode"]>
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
              onChange={(mode) =>
                onChange({ ...value, mode, allowed_runners: [] })
              }
            />
          </div>
        )}
      </div>
      {value.workspace_id ? (
        <div className={styles.copyHint}>
          <div className={styles.fixedMode}>
            <UsersRound size={16} aria-hidden />
            <strong>
              {t("chat.publishTask.execution.autoTeam", "自动分工")}
            </strong>
            <span>{t("chat.publishTask.execution.direct", "直连模型")}</span>
          </div>
          {t(
            "chat.publishTask.execution.workspaceHint",
            "点名一位专家即可由其独立完成。专家在副本中操作文件，小 O 负责合并并报告冲突。",
          )}
        </div>
      ) : (
        <>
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
                        agent === id
                          ? e.target.checked
                          : runners.includes(agent),
                      ),
                    })
                  }
                >
                  {runnerNames[id]}
                </Checkbox>
              ))}
            </Flex>
          )}
          <div className={styles.hint}>
            {runners.length
              ? t(
                  "chat.publishTask.execution.selection",
                  "只在选中的智能体及其可用模型中选择。",
                )
              : t(
                  "chat.publishTask.execution.directHint",
                  "仅在当前直连供应商的可用模型中选择。",
                )}
          </div>
          <div className={styles.field}>
            <Typography.Text strong>
              {t("chat.publishTask.execution.team", "任务分工")}
            </Typography.Text>
            <Radio.Group
              className={styles.choices}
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
              onChange={(e) =>
                onChange({ ...value, collaboration: e.target.value })
              }
            />
          </div>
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
        </>
      )}
    </div>
  );
}
