/**
 * ActiveModelPool — shows all resolved (enabled + authorized) models
 * grouped by provider, with a star button to set the global preferred model.
 *
 * Mirrors finnie's ActiveModelPool component.
 */
import { useMemo, useState } from "react";
import {
  ArrowLeftRight,
  Brain,
  Check,
  Info,
  RefreshCw,
  Star,
  X,
  Zap,
} from "lucide-react";
import {
  Button,
  Empty,
  Modal,
  Popover,
  Segmented,
  Select,
  Tag,
  Tooltip,
} from "antd";
import { message } from "@/utils/antdMessage";

import { useTranslation } from "react-i18next";
import cx from "classnames";
import { request } from "../../../../../api/request";
import { preferencesApi } from "../../../../../api/modules/preferences";
import {
  executionEngineApi,
  type ExecutionEnginePayload,
} from "../../../../../api/modules/executionEngine";
import { runnerIcon } from "../../../../Agent/ACP/constants";
import { apiErrorMessage } from "../../../../../utils/apiError";
import type { ProviderRow, ResolvedModel } from "../../useProviders";
import { ModelMetaTags } from "../../modelMeta";
import { modelOptionLabel } from "../../../../../utils/modelOptions";
import styles from "../../index.module.less";

interface ActiveModel {
  provider_name: string;
  model: string;
}

interface ActiveModelPoolProps {
  resolvedModels: ResolvedModel[];
  activeModel: ActiveModel;
  providers: ProviderRow[];
  executionEngine?: ExecutionEnginePayload | null;
  modelReasoning: Record<
    string,
    { mode: "auto" | "enabled" | "disabled"; effort?: string | null }
  >;
  onSaved: () => void | Promise<void>;
}

interface GroupedModels {
  providerId: number;
  providerName: string;
  providerKind: string;
  models: ResolvedModel[];
}

export function ActiveModelPool({
  resolvedModels,
  activeModel,
  providers,
  executionEngine = null,
  modelReasoning,
  onSaved,
}: ActiveModelPoolProps) {
  const { t } = useTranslation();
  const [setting, setSetting] = useState<string | null>(null);
  const [switchingToModel, setSwitchingToModel] = useState(false);
  const [savingExternalTuning, setSavingExternalTuning] = useState(false);
  const [probingExternalCatalog, setProbingExternalCatalog] = useState(false);
  const [testingKey, setTestingKey] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<
    Map<string, "success" | "failure">
  >(new Map());

  const isExternalActive = executionEngine?.engine.kind === "external_agent";
  const activeExternalRunner = isExternalActive
    ? executionEngine.engine.runner
    : "";
  const activeExternalLabel = isExternalActive
    ? executionEngine.label || activeExternalRunner
    : "";
  const activeExternalAgent = useMemo(
    () =>
      isExternalActive
        ? executionEngine?.external_agents?.find(
            (item) => item.runner === activeExternalRunner,
          ) ?? null
        : null,
    [activeExternalRunner, executionEngine, isExternalActive],
  );
  const externalModelOptions = useMemo(() => {
    if (!activeExternalAgent) return [];
    if (activeExternalAgent.model_options?.length) {
      return activeExternalAgent.model_options;
    }
    return (activeExternalAgent.available_models ?? []).map((id) => ({
      id,
      name: id,
    }));
  }, [activeExternalAgent]);
  const externalThoughtOptions = useMemo(() => {
    if (!activeExternalAgent) return [];
    if (activeExternalAgent.thought_level_options?.length) {
      return activeExternalAgent.thought_level_options;
    }
    if (activeExternalRunner === "antigravity") {
      return [
        { id: "low", name: "Low" },
        { id: "medium", name: "Medium" },
        { id: "high", name: "High" },
        { id: "xhigh", name: "Extra" },
      ];
    }
    return [];
  }, [activeExternalAgent, activeExternalRunner]);

  const thoughtLevelDisplayName = (id: string, fallback: string) => {
    switch (id) {
      case "low":
        return t("models.externalAgents.thoughtLevelLow", "低（更快）");
      case "medium":
        return t("models.externalAgents.thoughtLevelMedium", "中（均衡）");
      case "high":
        return t("models.externalAgents.thoughtLevelHigh", "高（深度思考）");
      case "xhigh":
        return t("models.externalAgents.thoughtLevelXHigh", "极高");
      default:
        return fallback;
    }
  };

  const handleExternalTuningChange = async (patch: {
    model?: string;
    thought_level?: string;
  }) => {
    if (!activeExternalRunner) return;
    setSavingExternalTuning(true);
    try {
      await executionEngineApi.set({
        kind: "external_agent",
        runner: activeExternalRunner,
        verify_account: false,
        ...patch,
      });
      message.success(
        t(
          "models.externalAgents.tuningSaved",
          "已更新设置，下一轮对话立即生效",
        ),
      );
      await onSaved();
    } catch (err) {
      message.error(
        apiErrorMessage(err, t("common.saveFailed", "保存失败"), t),
      );
    } finally {
      setSavingExternalTuning(false);
    }
  };

  const handleRefreshExternalCatalog = async () => {
    if (!activeExternalRunner) return;
    setProbingExternalCatalog(true);
    try {
      const result = await executionEngineApi.probe(activeExternalRunner);
      if (result.ready) {
        message.success(
          t("models.externalAgents.catalogRefreshed", "已同步可用模型列表"),
        );
      } else {
        message.warning(result.summary);
      }
      await onSaved();
    } catch (err) {
      message.error(
        apiErrorMessage(
          err,
          t("models.externalAgents.probeFailed", "检测失败，请稍后重试"),
          t,
        ),
      );
    } finally {
      setProbingExternalCatalog(false);
    }
  };

  const doSwitchBackToModel = async () => {
    setSwitchingToModel(true);
    try {
      await executionEngineApi.set({ kind: "model" });
      message.success(
        executionEngine?.regular_model_available
          ? t("models.externalAgents.switchedToModel", "已改用常规对话模型")
          : t("models.externalAgents.disabledExternal", "已停用外部智能体"),
      );
      await onSaved();
    } catch (err) {
      message.error(
        apiErrorMessage(err, t("common.saveFailed", "保存失败"), t),
      );
    } finally {
      setSwitchingToModel(false);
    }
  };

  const handleSwitchBackToModel = () => {
    if (executionEngine?.regular_model_available) {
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

  const providerHasKey = useMemo(() => {
    const map = new Map<number, boolean>();
    for (const p of providers) {
      map.set(p.id, !!p.api_key);
    }
    return map;
  }, [providers]);

  const grouped = useMemo<GroupedModels[]>(() => {
    const map = new Map<string, GroupedModels>();
    for (const m of resolvedModels) {
      let group = map.get(m.provider_name);
      if (!group) {
        group = {
          providerId: m.provider_id,
          providerName: m.provider_name,
          providerKind: m.provider_kind,
          models: [],
        };
        map.set(m.provider_name, group);
      }
      group.models.push(m);
    }
    return Array.from(map.values());
  }, [resolvedModels]);

  const handleSetPreferred = async (m: ResolvedModel) => {
    const isAlready =
      m.provider_name === activeModel.provider_name &&
      m.model === activeModel.model;
    const key = `${m.provider_name}/${m.model}`;
    setSetting(key);
    try {
      if (isAlready) {
        await preferencesApi.patch({ preferred_model: null });
        message.success(t("models.preferredModelCleared"));
      } else {
        await preferencesApi.patch({ preferred_model: key });
        message.success(
          t("models.preferredModelSet", {
            model: modelOptionLabel(m),
          }),
        );
      }
      await onSaved();
    } catch (err) {
      message.error(
        err instanceof Error ? err.message : t("common.saveFailed"),
      );
    } finally {
      setSetting(null);
    }
  };

  const handleTestModel = async (m: ResolvedModel) => {
    const key = `${m.provider_name}/${m.model}`;
    setTestingKey(key);
    try {
      const result = await request<{
        ok: boolean;
        latency_ms?: number;
        error?: string;
      }>(`/admin/providers/${m.provider_id}/test`, {
        method: "POST",
        body: JSON.stringify({ model_id: m.model }),
      });
      if (result.ok) {
        message.success(
          t("models.testSuccess", {
            name: modelOptionLabel(m),
            time: result.latency_ms ?? 0,
          }),
        );
        setTestResults((prev) => new Map(prev).set(key, "success"));
      } else {
        message.error(
          t("models.testFailed", { error: result.error ?? "unknown" }),
        );
        setTestResults((prev) => new Map(prev).set(key, "failure"));
      }
    } catch (err) {
      message.error(
        t("models.testFailed", {
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      setTestResults((prev) => new Map(prev).set(key, "failure"));
    } finally {
      setTestingKey(null);
      setTimeout(() => {
        setTestResults((prev) => {
          const next = new Map(prev);
          next.delete(key);
          return next;
        });
      }, 2000);
    }
  };

  const handleReasoningChange = async (
    key: string,
    patch: { mode?: "auto" | "enabled" | "disabled"; effort?: string | null },
  ) => {
    const current = modelReasoning[key] || { mode: "auto" as const };
    try {
      await preferencesApi.patch({
        model_reasoning: {
          ...modelReasoning,
          [key]: { ...current, ...patch },
        },
      });
      await onSaved();
    } catch (err) {
      message.error(
        err instanceof Error ? err.message : t("common.saveFailed"),
      );
    }
  };

  const renderReasoningPreference = (m: ResolvedModel, key: string) => {
    const capability = m.reasoning_config;
    if (!capability) return null;
    if (capability.adapter === "status_only") {
      return (
        <Tooltip title={t("chat.reasoningAlways", "始终推理")}>
          <Tag color="purple" style={{ marginInlineEnd: 0 }}>
            <Brain size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
            {t("chat.reasoningAlways", "始终推理")}
          </Tag>
        </Tooltip>
      );
    }
    const preference = modelReasoning[key] || {
      mode: capability.default_mode,
      effort: capability.default_effort,
    };
    const content = (
      <div style={{ width: 250, display: "grid", gap: 10 }}>
        <div style={{ fontWeight: 600 }}>
          {t("chat.reasoningMode", "思考模式")}
        </div>
        <Segmented
          block
          value={preference.mode}
          options={[
            { value: "auto", label: t("chat.reasoningAuto", "自动") },
            { value: "enabled", label: t("chat.reasoningEnabled", "开启") },
            ...(capability.toggle
              ? [
                  {
                    value: "disabled",
                    label: t("chat.reasoningDisabled", "关闭"),
                  },
                ]
              : []),
          ]}
          onChange={(value) =>
            void handleReasoningChange(key, {
              mode: value as "auto" | "enabled" | "disabled",
            })
          }
        />
        {capability.efforts.length > 0 && (
          <Select
            value={preference.effort || undefined}
            allowClear
            placeholder={t("chat.reasoningEffort", "思考强度")}
            options={capability.efforts.map((effort) => ({
              value: effort,
              label: effort,
            }))}
            onChange={(effort) =>
              void handleReasoningChange(key, { effort: effort || null })
            }
          />
        )}
      </div>
    );
    return (
      <Popover trigger="click" placement="left" content={content}>
        <Tag color="purple" style={{ cursor: "pointer", marginInlineEnd: 0 }}>
          <Brain size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
          {preference.effort ||
            (preference.mode === "enabled"
              ? t("chat.reasoningEnabled", "开启")
              : preference.mode === "disabled"
              ? t("chat.reasoningDisabled", "关闭")
              : t("chat.reasoningAuto", "自动"))}
        </Tag>
      </Popover>
    );
  };

  const renderCapabilityTags = (m: ResolvedModel) => (
    <ModelMetaTags
      includeText
      input={m.input}
      context_window={m.context_window}
      max_tokens={m.max_tokens}
      reasoning={m.reasoning}
      className={styles.poolModelTags}
    />
  );

  const renderExternalBanner = () => {
    if (!isExternalActive || !executionEngine) return null;
    return (
      <div
        className={styles.activeExternalBanner}
        data-testid="active-external-engine-banner"
      >
        <div className={styles.activeExternalLeft}>
          <img
            src={runnerIcon(activeExternalRunner)}
            alt=""
            className={styles.activeExternalIcon}
          />
          <div className={styles.activeExternalCopy}>
            <div className={styles.activeExternalTitleRow}>
              <span className={styles.activeExternalTitle}>
                {t(
                  "models.externalAgents.activeBannerTitle",
                  "当前使用：{{name}}",
                  { name: activeExternalLabel },
                )}
              </span>
              <Tag color={executionEngine.ready ? "success" : "warning"}>
                {executionEngine.ready
                  ? t("models.externalAgents.bannerReady", "运行正常")
                  : t("models.externalAgents.bannerNeedsCheck", "当前不可用")}
              </Tag>
            </div>
            <p className={styles.activeExternalScope}>
              {t(
                "models.externalAgents.activeBannerScope",
                "所有主对话、普通专家和 AI 团队任务均由 {{name}} 处理。",
                { name: activeExternalLabel },
              )}
            </p>
            <p className={styles.activeExternalAssist}>
              {executionEngine.background_assist_mode === "regular_model"
                ? t(
                    "models.externalAgents.assistRegularModel",
                    "轻量辅助：由常规模型处理（自动命名、文本润色等）。",
                  )
                : t(
                    "models.externalAgents.assistDegraded",
                    "轻量辅助：已自动精简以节省 {{name}} 额度，自动命名、文本润色、主动关心和后台整理将减少或暂停。",
                    { name: activeExternalLabel },
                  )}
            </p>
            {executionEngine.can_manage &&
              (externalModelOptions.length > 0 ||
                externalThoughtOptions.length > 0 ||
                activeExternalRunner === "antigravity") && (
                <div
                  className={styles.activeExternalControls}
                  data-testid="active-external-engine-controls"
                >
                  {externalModelOptions.length > 0 ? (
                    <div className={styles.activeExternalControlItem}>
                      <span className={styles.activeExternalControlLabel}>
                        {t("models.externalAgents.modelLabel", "模型")}
                      </span>
                      <Select
                        size="small"
                        className={styles.activeExternalModelSelect}
                        value={executionEngine.engine.model || ""}
                        disabled={savingExternalTuning}
                        aria-label={t(
                          "models.externalAgents.modelLabel",
                          "模型",
                        )}
                        options={[
                          {
                            value: "",
                            label: t(
                              "models.externalAgents.defaultOption",
                              "跟随工具默认",
                            ),
                          },
                          ...externalModelOptions.map((item) => ({
                            value: item.id,
                            label: item.name,
                          })),
                        ]}
                        onChange={(value) =>
                          void handleExternalTuningChange({
                            model: value || "",
                          })
                        }
                      />
                    </div>
                  ) : (
                    <Button
                      size="small"
                      type="default"
                      icon={<RefreshCw size={12} />}
                      loading={probingExternalCatalog}
                      onClick={() => void handleRefreshExternalCatalog()}
                    >
                      {t(
                        "models.externalAgents.loadModelList",
                        "加载可用模型",
                      )}
                    </Button>
                  )}
                  {externalThoughtOptions.length > 0 && (
                    <div className={styles.activeExternalControlItem}>
                      <span className={styles.activeExternalControlLabel}>
                        {t(
                          "models.externalAgents.thoughtLevelLabel",
                          "思考强度",
                        )}
                      </span>
                      <Select
                        size="small"
                        className={styles.activeExternalThoughtSelect}
                        value={executionEngine.engine.thought_level || ""}
                        disabled={savingExternalTuning}
                        aria-label={t(
                          "models.externalAgents.thoughtLevelLabel",
                          "思考强度",
                        )}
                        options={[
                          {
                            value: "",
                            label: t(
                              "models.externalAgents.defaultOption",
                              "跟随工具默认",
                            ),
                          },
                          ...externalThoughtOptions.map((item) => ({
                            value: item.id,
                            label: thoughtLevelDisplayName(item.id, item.name),
                          })),
                        ]}
                        onChange={(value) =>
                          void handleExternalTuningChange({
                            thought_level: value || "",
                          })
                        }
                      />
                    </div>
                  )}
                </div>
              )}
          </div>
        </div>
        {executionEngine.can_manage && (
          <div className={styles.activeExternalActions}>
            <Button
              size="small"
              icon={<ArrowLeftRight size={13} />}
              loading={switchingToModel}
              onClick={handleSwitchBackToModel}
            >
              {executionEngine.regular_model_available
                ? t("models.externalAgents.switchBackToModel", "改用常规模型")
                : t(
                    "models.externalAgents.disableExternalButton",
                    "停用外部智能体",
                  )}
            </Button>
          </div>
        )}
      </div>
    );
  };

  if (resolvedModels.length === 0) {
    return (
      <div className={styles.poolSection}>
        <div className={styles.poolHeader}>
          <div className={styles.poolHeaderLeft}>
            <h3 className={styles.slotTitle}>{t("models.modelPool")}</h3>
            <Tooltip title={t("models.autoRouteTooltip")}>
              <Info size={14} className={styles.poolInfoIcon} />
            </Tooltip>
          </div>
        </div>
        {renderExternalBanner()}
        {!isExternalActive && (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={t("models.noModelsAvailable")}
          />
        )}
      </div>
    );
  }

  return (
    <div className={styles.poolSection}>
      <div className={styles.poolHeader}>
        <div className={styles.poolHeaderLeft}>
          <h3 className={styles.slotTitle}>{t("models.modelPool")}</h3>
          <Tooltip title={t("models.autoRouteTooltip")}>
            <Info size={14} className={styles.poolInfoIcon} />
          </Tooltip>
        </div>
        <Tag color="green" className={styles.poolCountTag}>
          {t("models.modelCount", { count: resolvedModels.length })}
        </Tag>
      </div>

      {renderExternalBanner()}

      <p className={styles.poolDesc}>
        {isExternalActive
          ? t(
              "models.externalAgents.regularModelsStandbyNote",
              "以下常规模型目前仅用于轻量辅助。",
            )
          : t("models.autoRouteDesc")}
      </p>

      <div
        className={cx(
          styles.poolList,
          isExternalActive && styles.poolListStandby,
        )}
      >
        {grouped.map((group) => (
          <div key={group.providerName} className={styles.poolGroup}>
            <div className={styles.poolGroupHeader}>
              <div className={styles.poolGroupHeaderLeft}>
                <span className={styles.poolGroupName}>
                  {group.providerName}
                </span>
                <Tag className={styles.poolGroupKind}>{group.providerKind}</Tag>
              </div>
              <span className={styles.poolGroupCount}>
                {group.models.length} {t("models.modelUnit")}
              </span>
            </div>
            <div className={styles.poolGroupModels}>
              {group.models.map((m) => {
                const key = `${m.provider_name}/${m.model}`;
                const isPreferred =
                  m.provider_name === activeModel.provider_name &&
                  m.model === activeModel.model;
                const isLoading = setting === key;
                const isTesting = testingKey === key;
                const canTest = providerHasKey.get(m.provider_id) ?? false;
                const capTags = renderCapabilityTags(m);
                const testState = testResults.get(key);

                return (
                  <div
                    key={key}
                    className={cx(
                      styles.poolModelRow,
                      isPreferred && styles.poolModelPreferred,
                    )}
                  >
                    <Tooltip
                      title={
                        isPreferred
                          ? t("models.clearPreferred")
                          : t("models.setAsPreferred")
                      }
                    >
                      <Button
                        type="text"
                        size="small"
                        loading={isLoading}
                        className={cx(
                          styles.preferredBtn,
                          isPreferred && styles.preferredActive,
                        )}
                        onClick={() => void handleSetPreferred(m)}
                        icon={
                          <Star
                            size={14}
                            fill={isPreferred ? "currentColor" : "none"}
                          />
                        }
                      />
                    </Tooltip>

                    <div className={styles.poolModelInfo}>
                      <span className={styles.poolModelNameRow}>
                        <span
                          className={styles.poolModelName}
                          title={modelOptionLabel(m)}
                        >
                          {modelOptionLabel(m)}
                        </span>
                        {isPreferred ? (
                          <Tag className={styles.preferredBadge}>
                            {t("models.preferredBadge")}
                          </Tag>
                        ) : null}
                      </span>
                    </div>

                    {capTags}
                    {renderReasoningPreference(m, key)}

                    {canTest && (
                      <div className={styles.poolModelActions}>
                        {isTesting ? (
                          <Button type="text" size="small" loading />
                        ) : testState === "success" ? (
                          <Check size={14} style={{ color: "#52c41a" }} />
                        ) : testState === "failure" ? (
                          <X size={14} style={{ color: "#ff4d4f" }} />
                        ) : (
                          <Tooltip title={t("models.testConnection")}>
                            <Button
                              type="text"
                              size="small"
                              icon={<Zap size={14} />}
                              onClick={() => void handleTestModel(m)}
                            />
                          </Tooltip>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
