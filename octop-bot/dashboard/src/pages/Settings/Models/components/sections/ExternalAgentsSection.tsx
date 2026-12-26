/**
 * ExternalAgentsSection — local external-agent cards (Codex, Antigravity and Pi)
 * inside Model Configuration -> Chat Models -> Local.
 */
import { Fragment, useEffect, useState } from "react";
import { Alert, Button, Card, Modal, Space, Switch, Tag, Tooltip } from "antd";
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import cx from "classnames";
import { message } from "@/utils/antdMessage";
import {
  executionEngineApi,
  type ExecutionEnginePayload,
  type ExternalAgentStatus,
} from "../../../../../api/modules/executionEngine";
import { RunnerIcon } from "../../../../../components/ModelIcon";
import { runnerIcon } from "../../../../Agent/ACP/constants";
import { apiErrorMessage } from "../../../../../utils/apiError";
import styles from "../../index.module.less";

interface ExternalAgentsSectionProps {
  executionEngine: ExecutionEnginePayload | null;
  compact?: boolean;
  onChanged: () => void | Promise<void>;
}

function isAgentHealthy(status: ExternalAgentStatus["status"]): boolean {
  return status === "ready" || status === "installed";
}

function statusTagMeta(
  agent: ExternalAgentStatus,
  isActive: boolean,
  policyAllowed: boolean,
  t: TFunction,
): { color: string; label: string } {
  if (!policyAllowed) {
    return {
      color: "default",
      label: t("models.externalAgents.statusPolicyBlocked", "管理员未开启"),
    };
  }
  if (isActive) {
    if (isAgentHealthy(agent.status)) {
      return {
        color: "success",
        label: t("models.externalAgents.statusActive", "当前使用中"),
      };
    }
    return {
      color: "warning",
      label: t(
        "models.externalAgents.statusActiveUnavailable",
        "使用中 · 暂不可用",
      ),
    };
  }
  switch (agent.status) {
    case "ready":
      return {
        color: "green",
        label: t("models.externalAgents.statusReady", "已就绪"),
      };
    case "installed":
      return {
        color: "blue",
        label: t("models.externalAgents.statusInstalled", "已安装，待验证"),
      };
    case "auth_required":
      return {
        color: "orange",
        label: t("models.externalAgents.statusAuthRequired", "未登录"),
      };
    case "quota_limited":
      return {
        color: "gold",
        label: t("models.externalAgents.statusQuotaLimited", "额度受限"),
      };
    case "network_error":
      return {
        color: "orange",
        label: t("models.externalAgents.statusNetworkError", "网络异常"),
      };
    case "protocol_error":
      return {
        color: "red",
        label: t("models.externalAgents.statusProtocolError", "启动失败"),
      };
    case "node_missing":
      return {
        color: "orange",
        label: t("models.externalAgents.statusNodeMissing", "缺少必需组件"),
      };
    case "binary_missing":
    default:
      return {
        color: "default",
        label: t("models.externalAgents.statusMissing", "未安装"),
      };
  }
}

export function ExternalAgentsSection({
  executionEngine,
  compact = false,
  onChanged,
}: ExternalAgentsSectionProps) {
  const { t } = useTranslation();
  const [agents, setAgents] = useState<ExternalAgentStatus[]>(
    executionEngine?.external_agents ?? [],
  );
  const [probing, setProbing] = useState<string | null>(null);
  const [applying, setApplying] = useState<string | null>(null);
  const [switchingOff, setSwitchingOff] = useState(false);
  const [policySaving, setPolicySaving] = useState(false);
  const [expandedGuides, setExpandedGuides] = useState<Record<string, boolean>>(
    {},
  );

  useEffect(() => {
    setAgents(executionEngine?.external_agents ?? []);
  }, [executionEngine]);

  if (!executionEngine || agents.length === 0) {
    return null;
  }

  const activeRunner =
    executionEngine.engine.kind === "external_agent"
      ? executionEngine.engine.runner
      : "";
  const policyAllowed = executionEngine.policy_allowed;
  const canManage = executionEngine.can_manage;
  const hasRegularModel = executionEngine.regular_model_available;

  const updateAgentCard = (updated: ExternalAgentStatus) => {
    setAgents((prev) =>
      prev.map((item) => (item.runner === updated.runner ? updated : item)),
    );
  };

  const copyCommand = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      message.success(t("common.copied", "已复制"));
    } catch {
      message.info(cmd);
    }
  };

  const renderStepWithInlineCode = (step: string) => {
    const parts = step.split(/(`[^`]+`)/g);
    return parts.map((part, idx) => {
      if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
        const cmd = part.slice(1, -1);
        return (
          <span key={idx} className={styles.externalInlineCodeWrap}>
            <code className={styles.externalInlineCode}>{cmd}</code>
            <button
              type="button"
              className={styles.externalInlineCopyBtn}
              title={t("models.externalAgents.copyCommand", "复制命令")}
              aria-label={t("models.externalAgents.copyCommand", "复制命令")}
              onClick={() => void copyCommand(cmd)}
            >
              <Copy size={11} />
            </button>
          </span>
        );
      }
      return <Fragment key={idx}>{part}</Fragment>;
    });
  };

  const handleProbe = async (runner: string) => {
    setProbing(runner);
    try {
      const result = await executionEngineApi.probe(runner);
      updateAgentCard(result);
      if (result.ready) {
        message.success(
          t("models.externalAgents.probeReady", "{{name}} 已可用", {
            name: result.label,
          }),
        );
      } else {
        setExpandedGuides((prev) => ({ ...prev, [runner]: true }));
        message.warning(result.summary);
      }
    } catch (err) {
      message.error(
        apiErrorMessage(
          err,
          t("models.externalAgents.probeFailed", "检测失败，请稍后重试"),
          t,
        ),
      );
    } finally {
      setProbing(null);
    }
  };

  const handleApply = async (agent: ExternalAgentStatus) => {
    setApplying(agent.runner);
    try {
      await executionEngineApi.set({
        kind: "external_agent",
        runner: agent.runner,
        verify_account: true,
      });
      message.success(
        t(
          "models.externalAgents.applySuccess",
          "已切换到 {{name}}。所有主对话、普通专家和 AI 团队任务将由它处理。",
          { name: agent.label },
        ),
      );
      await onChanged();
    } catch (err) {
      try {
        const latest = await executionEngineApi.get();
        setAgents(latest.external_agents);
      } catch {
        // Ignore refresh error; surface the original apply error below.
      }
      setExpandedGuides((prev) => ({ ...prev, [agent.runner]: true }));
      message.error(
        apiErrorMessage(
          err,
          t(
            "models.externalAgents.applyFailed",
            "切换失败，请先完成安装或登录",
          ),
          t,
        ),
      );
    } finally {
      setApplying(null);
    }
  };

  const doSwitchBackToModel = async () => {
    setSwitchingOff(true);
    try {
      await executionEngineApi.set({ kind: "model" });
      message.success(
        hasRegularModel
          ? t("models.externalAgents.switchedToModel", "已改用常规对话模型")
          : t("models.externalAgents.disabledExternal", "已停用外部智能体"),
      );
      await onChanged();
    } catch (err) {
      message.error(
        apiErrorMessage(err, t("common.saveFailed", "保存失败"), t),
      );
    } finally {
      setSwitchingOff(false);
    }
  };

  const handleSwitchBackToModel = () => {
    if (hasRegularModel) {
      void doSwitchBackToModel();
      return;
    }
    Modal.confirm({
      title: t(
        "models.externalAgents.confirmDisableTitle",
        "尚未配置常规模型，确认停用吗？",
      ),
      content: t(
        "models.externalAgents.confirmDisableDesc",
        "停用外部智能体后，需要先配置一个云端或本地常规对话模型，才能继续对话和运行 AI 团队任务。",
      ),
      okText: t("models.externalAgents.confirmDisableOk", "确认停用"),
      cancelText: t("common.cancel", "取消"),
      onOk: () => doSwitchBackToModel(),
    });
  };

  const doTogglePolicy = async (allow: boolean) => {
    setPolicySaving(true);
    try {
      await executionEngineApi.setPolicy(allow);
      message.success(
        allow
          ? t("models.externalAgents.policyEnabled", "已允许团队使用外部智能体")
          : t(
              "models.externalAgents.policyDisabled",
              "已关闭多人服务器的外部智能体许可",
            ),
      );
      await onChanged();
    } catch (err) {
      message.error(
        apiErrorMessage(err, t("common.saveFailed", "保存失败"), t),
      );
    } finally {
      setPolicySaving(false);
    }
  };

  const handleRequestTogglePolicy = (allow: boolean) => {
    if (allow) {
      Modal.confirm({
        title: t(
          "models.externalAgents.confirmPolicyEnableTitle",
          "确认允许团队使用外部智能体？",
        ),
        content: t(
          "models.externalAgents.confirmPolicyEnableDesc",
          "开启后，所有成员的主对话、普通专家和 AI 团队任务将共用这台服务器上已登录的外部智能体账号额度，并可在服务器工作目录中执行任务。请确认账号和目录权限可供团队共用。",
        ),
        okText: t("models.externalAgents.confirmPolicyEnableOk", "确认开启"),
        cancelText: t("common.cancel", "取消"),
        onOk: () => doTogglePolicy(true),
      });
      return;
    }
    if (activeRunner) {
      Modal.confirm({
        title: t(
          "models.externalAgents.confirmPolicyDisableTitle",
          "关闭后将立即暂停当前外部智能体",
        ),
        content: t(
          "models.externalAgents.confirmPolicyDisableDesc",
          "当前正在全局使用外部智能体。关闭多人服务器许可后，主对话与 AI 团队任务将无法继续使用它。确认关闭吗？",
        ),
        okText: t("models.externalAgents.confirmPolicyDisableOk", "确认关闭"),
        cancelText: t("common.cancel", "取消"),
        okButtonProps: { danger: true },
        onOk: () => doTogglePolicy(false),
      });
      return;
    }
    void doTogglePolicy(false);
  };

  return (
    <section
      className={styles.externalAgentsSection}
      aria-label={t("models.externalAgents.title", "外部智能体")}
    >
      <div className={styles.externalAgentsHeader}>
        <div>
          <h4 className={styles.externalAgentsTitle}>
            {t("models.externalAgents.title", "外部智能体")}
          </h4>
          <p className={styles.externalAgentsDesc}>
            {t(
              "models.externalAgents.desc",
              "使用这台电脑上安装并登录的官方工具。切换后，所有主对话、普通专家和 AI 团队任务都将使用所选工具。",
            )}
          </p>
        </div>
        {executionEngine.multi_user_server &&
          executionEngine.is_admin &&
          executionEngine.multi_user_allowed && (
            <div className={styles.externalPolicyInline}>
              <span>
                {t(
                  "models.externalAgents.multiUserAllowedLabel",
                  "已允许团队使用",
                )}
              </span>
              <Switch
                size="small"
                checked={executionEngine.multi_user_allowed}
                loading={policySaving}
                onChange={(checked) => handleRequestTogglePolicy(checked)}
              />
            </div>
          )}
      </div>

      {executionEngine.multi_user_server &&
        !executionEngine.multi_user_allowed && (
          <Alert
            type="warning"
            showIcon
            icon={<ShieldAlert size={16} />}
            className={styles.externalPolicyAlert}
            message={t(
              "models.externalAgents.multiUserBlockedTitle",
              "多人服务器暂未开放外部智能体",
            )}
            description={t(
              "models.externalAgents.multiUserBlockedDesc",
              "开启后，所有成员的主对话、普通专家和 AI 团队任务将共用这台服务器上已登录的账号额度，并可在服务器工作目录中执行任务。请确认账号和目录权限可供团队共用。",
            )}
            action={
              executionEngine.is_admin ? (
                <Button
                  size="small"
                  type="primary"
                  loading={policySaving}
                  onClick={() => handleRequestTogglePolicy(true)}
                >
                  {t(
                    "models.externalAgents.allowMultiUserAction",
                    "查看风险并开启",
                  )}
                </Button>
              ) : null
            }
          />
        )}

      <div
        className={cx(
          styles.providerCards,
          compact && styles.externalAgentsGridCompact,
        )}
      >
        {agents.map((agent) => {
          const isActive = activeRunner === agent.runner;
          const badge = statusTagMeta(agent, isActive, policyAllowed, t);
          const needsGuide =
            agent.status === "binary_missing" ||
            agent.status === "node_missing" ||
            agent.status === "auth_required" ||
            agent.status === "protocol_error" ||
            agent.status === "network_error";
          const guideOpen = expandedGuides[agent.runner] ?? needsGuide;
          const cannotApply =
            !canManage ||
            !policyAllowed ||
            agent.status === "binary_missing" ||
            agent.status === "node_missing";

          return (
            <Card
              key={agent.runner}
              className={cx(
                styles.providerCard,
                styles.externalAgentCard,
                isActive ? styles.enabled : styles.normal,
              )}
              data-external-agent={agent.runner}
            >
              <div className={styles.cardContent}>
                <div className={styles.externalAgentTop}>
                  <div className={styles.externalAgentIdentity}>
                    <RunnerIcon
                      src={runnerIcon(agent.runner)}
                      className={styles.externalAgentIcon}
                    />
                    <div className={styles.externalAgentMeta}>
                      <div className={styles.externalAgentNameRow}>
                        <span className={styles.externalAgentName}>
                          {agent.label}
                        </span>
                        {agent.version && (
                          <span className={styles.externalAgentVersion}>
                            {agent.version}
                          </span>
                        )}
                      </div>
                      <div className={styles.externalAgentSubtitle}>
                        {t(
                          `models.externalAgents.subtitle.${agent.runner}`,
                          "处理对话与代码任务",
                        )}
                      </div>
                    </div>
                  </div>
                  <Tag color={badge.color} className={styles.externalStatusTag}>
                    {badge.label}
                  </Tag>
                </div>

                {policyAllowed && (
                  <p className={styles.externalAgentSummary}>{agent.summary}</p>
                )}

                {(agent.model_options?.length ||
                  agent.available_models.length) > 0 && (
                  <div className={styles.externalModelsRow}>
                    <span className={styles.externalModelsLabel}>
                      {t(
                        "models.externalAgents.availableModels",
                        "检测到可用：",
                      )}
                    </span>
                    <div className={styles.externalModelsList}>
                      {(agent.model_options?.length
                        ? agent.model_options
                        : agent.available_models.map((id) => ({ id, name: id }))
                      )
                        .slice(0, 4)
                        .map((m) => (
                          <Tag key={m.id} className={styles.externalModelChip}>
                            {m.name}
                          </Tag>
                        ))}
                    </div>
                  </div>
                )}

                <div className={styles.externalGuideToggleRow}>
                  <button
                    type="button"
                    className={styles.externalGuideToggle}
                    onClick={() =>
                      setExpandedGuides((prev) => ({
                        ...prev,
                        [agent.runner]: !guideOpen,
                      }))
                    }
                  >
                    {t("models.externalAgents.setupGuide", "设置说明")}
                    {guideOpen ? (
                      <ChevronUp size={14} />
                    ) : (
                      <ChevronDown size={14} />
                    )}
                  </button>
                  {agent.docs_url && (
                    <a
                      href={agent.docs_url}
                      target="_blank"
                      rel="noreferrer"
                      className={styles.externalDocsLink}
                    >
                      {t("models.externalAgents.officialDocs", "查看官方说明")}
                      <ExternalLink size={12} />
                    </a>
                  )}
                </div>

                {guideOpen && (
                  <div className={styles.externalGuideBox}>
                    {agent.status === "node_missing" ? (
                      <p className={styles.externalNodeHint}>
                        {t(
                          "models.externalAgents.nodeInstallHint",
                          "请先在这台电脑或服务器上安装 Node.js（包含 npx），完成后点击「检测是否可用」。",
                        )}{" "}
                        <a
                          href="https://nodejs.org/"
                          target="_blank"
                          rel="noreferrer"
                        >
                          nodejs.org
                        </a>
                      </p>
                    ) : (
                      <>
                        <ol className={styles.externalGuideSteps}>
                          {agent.login_steps.map((step, index) => (
                            <li key={index}>
                              {renderStepWithInlineCode(step)}
                            </li>
                          ))}
                        </ol>
                        {agent.install_script &&
                          agent.status === "binary_missing" && (
                            <div className={styles.externalCommandRow}>
                              <code className={styles.externalCommandCode}>
                                {agent.install_script}
                              </code>
                              <Tooltip
                                title={t(
                                  "models.externalAgents.copyInstallCommand",
                                  "复制安装命令",
                                )}
                              >
                                <Button
                                  type="text"
                                  size="small"
                                  icon={<Copy size={13} />}
                                  onClick={() =>
                                    void copyCommand(agent.install_script)
                                  }
                                />
                              </Tooltip>
                            </div>
                          )}
                      </>
                    )}
                  </div>
                )}

                <div className={styles.externalAgentActions}>
                  <Space size={8} wrap>
                    <Button
                      size="small"
                      icon={<RefreshCw size={13} />}
                      loading={probing === agent.runner}
                      disabled={!canManage}
                      onClick={() => void handleProbe(agent.runner)}
                    >
                      {t("models.externalAgents.checkStatus", "检测是否可用")}
                    </Button>
                    {isActive ? (
                      <>
                        <Button
                          size="small"
                          type="primary"
                          ghost
                          icon={<CheckCircle2 size={13} />}
                          disabled
                        >
                          {t(
                            "models.externalAgents.activeButton",
                            "当前使用中",
                          )}
                        </Button>
                        <Button
                          size="small"
                          loading={switchingOff}
                          disabled={!canManage}
                          onClick={handleSwitchBackToModel}
                        >
                          {hasRegularModel
                            ? t(
                                "models.externalAgents.switchBackToModel",
                                "改用常规模型",
                              )
                            : t(
                                "models.externalAgents.disableExternalButton",
                                "停用外部智能体",
                              )}
                        </Button>
                      </>
                    ) : (
                      <Button
                        size="small"
                        type="primary"
                        loading={applying === agent.runner}
                        disabled={cannotApply}
                        onClick={() => void handleApply(agent)}
                      >
                        {t(
                          "models.externalAgents.applyButton",
                          "切换到 {{name}}",
                          { name: agent.label },
                        )}
                      </Button>
                    )}
                  </Space>
                </div>
              </div>
            </Card>
          );
        })}
      </div>
    </section>
  );
}
