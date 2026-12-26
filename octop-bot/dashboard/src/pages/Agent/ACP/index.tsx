import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, App, Button, Empty, Form, Modal, Switch } from "antd";

import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import PageShell from "../../../layouts/PageShell";
import { CardSkeleton } from "../../../components/Skeleton";
import PeerOnlyRemoteAlert from "../../../components/PeerOnlyRemoteAlert";
import { acpApi, type AcpHostStatus } from "../../../api/modules/acp";
import {
  ACP_DEFAULT_STDIO_BUFFER_LIMIT_BYTES,
  type ACPRunnerConfig,
} from "../../../api/types/acp";
import { useAgent, type OctopAgent } from "../../../context/AgentContext";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import { navAllowed } from "../../../utils/permissions";
import { ownedSoloExperts } from "../../../utils/sharedExpert";
import { blocksAcpOutboundFromConfig } from "../../Experts/components/agentBackendForm";
import { ACPCard } from "./components/ACPCard";
import { LocalAgentsPanel } from "./components/LocalAgentsPanel";
import {
  ACPDrawer,
  formValuesToRunner,
  runnerToFormValues,
} from "./components/ACPDrawer";
import { isBuiltinRunner, orderedRunners, runnerLabelKey } from "./constants";
import channelStyles from "../Channels/index.module.less";
import styles from "./index.module.less";

const EMPTY_RUNNERS: Record<string, ACPRunnerConfig> = {};

function probeFailureText(t: TFunction, status: AcpHostStatus): string {
  const statusText = t(`acp.host.status.${status.status}`, {
    defaultValue: t("acp.host.status.degraded"),
  });
  const detail = status.detail?.trim() ?? "";
  if (!detail || detail === statusText) {
    return t("acp.saveNeedsInstall", { status: statusText });
  }
  return t("acp.saveNeedsInstallDetail", { status: statusText, detail });
}

async function runnerIsInstalled(
  runnerKey: string,
  runner: ACPRunnerConfig,
): Promise<AcpHostStatus> {
  return acpApi.probeHost({
    runner: runnerKey,
    command: runner.command.trim(),
    args: runner.args,
    env: runner.env,
  });
}

export function readAgentAcpToolEnabled(
  agent: OctopAgent,
  activeAgentId: string | null | undefined,
  activeToolEnabled: boolean,
  serverEnabledIds?: ReadonlySet<string> | null,
): boolean {
  if (activeAgentId && agent.agent_id === activeAgentId) {
    return activeToolEnabled;
  }
  if (serverEnabledIds) {
    return serverEnabledIds.has(agent.agent_id);
  }
  const acp = agent.config?.acp;
  if (acp && typeof acp === "object" && !Array.isArray(acp)) {
    return Boolean((acp as { tool_enabled?: unknown }).tool_enabled);
  }
  return false;
}

type ApplyPromptState =
  | {
      kind: "runner-all-or-current";
      runnerName: string;
      targetId: string;
      targetName: string;
      totalCount: number;
    }
  | {
      kind: "runner-all-only";
      runnerName: string;
      totalCount: number;
    }
  | {
      kind: "runner-others";
      runnerName: string;
      targetName: string;
      otherCount: number;
    }
  | {
      kind: "runner-single";
      runnerName: string;
      targetId: string;
      targetName: string;
    }
  | {
      kind: "toggle-others";
      targetName: string;
      otherCount: number;
    };

interface ACPPanelProps {
  /** When set (Experts tools drawer), use this agent instead of the chat selection. */
  agentId?: string | null;
}

/** ACP runners manager — shared by `/acp` and Personalization → Tools. */
export function ACPPanel({ agentId: agentIdProp }: ACPPanelProps = {}) {
  const { t } = useTranslation();
  const { modal, message } = App.useApp();
  const {
    activeAgentId: contextAgentId,
    agents,
    loading,
    refresh: refreshAgents,
  } = useAgent();
  const canDiscover = navAllowed(useCurrentUser(), "acp") && !loading;
  const activeAgentId =
    agentIdProp !== undefined ? agentIdProp : contextAgentId;
  /** Only the Experts tools drawer should tunnel account-global ACP runners. */
  const runnersScopeId = agentIdProp;
  const [runners, setRunners] =
    useState<Record<string, ACPRunnerConfig>>(EMPTY_RUNNERS);
  const [serverEnabledIds, setServerEnabledIds] = useState<Set<string> | null>(
    null,
  );
  const [toolEnabled, setToolEnabled] = useState(false);
  const [runnersLoading, setRunnersLoading] = useState(true);
  const [toolLoading, setToolLoading] = useState(false);
  const [toolToggleLoading, setToolToggleLoading] = useState(false);
  const [promptBusy, setPromptBusy] = useState<"all" | "current" | null>(null);
  const [applyPrompt, setApplyPrompt] = useState<ApplyPromptState | null>(null);
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const [toggleLoadingKey, setToggleLoadingKey] = useState<string | null>(null);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [isCreateMode, setIsCreateMode] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm();
  const activeAgentIdRef = useRef(activeAgentId);
  const toolEnabledRef = useRef(toolEnabled);
  const serverEnabledIdsRef = useRef<Set<string> | null>(serverEnabledIds);
  const messageRef = useRef(message);
  messageRef.current = message;
  const tRef = useRef(t);
  tRef.current = t;

  const activeAgent = useMemo(
    () => agents.find((row) => row.agent_id === activeAgentId) ?? null,
    [agents, activeAgentId],
  );
  const nonOwnerTarget = activeAgent?.is_owner === false;
  const eligibleExperts = useMemo(() => {
    if (activeAgent?.bridge || nonOwnerTarget) {
      return [];
    }
    return ownedSoloExperts(agents).filter(
      (agent) => agent.kind !== "managed" && !agent.bridge,
    );
  }, [agents, activeAgent?.bridge, nonOwnerTarget]);
  const eligibleExpertsRef = useRef(eligibleExperts);

  const outboundBlocked = blocksAcpOutboundFromConfig(
    activeAgent?.config ?? null,
  );
  // Under directory sandbox: lock runner enable/edit only. The per-agent
  // acp_runner tool toggle stays available (host-spawned runners may already
  // be enabled for other agents on this account).

  useEffect(() => {
    activeAgentIdRef.current = activeAgentId;
  }, [activeAgentId]);

  useEffect(() => {
    toolEnabledRef.current = toolEnabled;
  }, [toolEnabled]);

  useEffect(() => {
    serverEnabledIdsRef.current = serverEnabledIds;
  }, [serverEnabledIds]);

  useEffect(() => {
    eligibleExpertsRef.current = eligibleExperts;
  }, [eligibleExperts]);

  const syncServerEnabledIds = useCallback((ids?: string[]) => {
    if (!Array.isArray(ids)) return;
    const prev = serverEnabledIdsRef.current;
    const next = new Set(ids);
    if (
      prev &&
      prev.size === next.size &&
      [...next].every((id) => prev.has(id))
    ) {
      return;
    }
    serverEnabledIdsRef.current = next;
    setServerEnabledIds(next);
  }, []);

  const markAgentEnabledInSet = useCallback(
    (agentId: string, enabled: boolean) => {
      const base = serverEnabledIdsRef.current;
      if (!base || base.has(agentId) === enabled) return;
      const next = new Set(base);
      if (enabled) next.add(agentId);
      else next.delete(agentId);
      serverEnabledIdsRef.current = next;
      setServerEnabledIds(next);
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    setRunnersLoading(true);
    void (async () => {
      try {
        const data = await acpApi.getGlobalRunners(runnersScopeId);
        if (!cancelled) {
          setRunners(data.runners || EMPTY_RUNNERS);
          syncServerEnabledIds(data.tool_enabled_agent_ids);
        }
      } catch {
        if (!cancelled) {
          messageRef.current.error(tRef.current("acp.loadFailed"));
        }
      } finally {
        if (!cancelled) {
          setRunnersLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [runnersScopeId, syncServerEnabledIds]);

  useEffect(() => {
    if (!activeAgentId) {
      setToolEnabled(false);
      toolEnabledRef.current = false;
      setToolLoading(false);
      return;
    }

    const agentId = activeAgentId;
    setToolLoading(true);

    let cancelled = false;
    void (async () => {
      try {
        const data = await acpApi.getConfig(agentId);
        if (!cancelled && activeAgentIdRef.current === agentId) {
          setToolEnabled(data.tool_enabled);
          toolEnabledRef.current = data.tool_enabled;
          markAgentEnabledInSet(agentId, data.tool_enabled);
        }
      } catch {
        if (!cancelled && activeAgentIdRef.current === agentId) {
          messageRef.current.error(tRef.current("acp.loadFailed"));
        }
      } finally {
        if (!cancelled && activeAgentIdRef.current === agentId) {
          setToolLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeAgentId, markAgentEnabledInSet]);

  const cards = useMemo(
    () =>
      orderedRunners(Object.keys(runners))
        .map((key) => ({ key, cfg: runners[key] }))
        .sort((a, b) => Number(b.cfg.enabled) - Number(a.cfg.enabled)),
    [runners],
  );

  const persistRunners = useCallback(
    async (next: Record<string, ACPRunnerConfig>) => {
      const saved = await acpApi.updateGlobalRunners(next, runnersScopeId);
      setRunners(saved.runners || EMPTY_RUNNERS);
      syncServerEnabledIds(saved.tool_enabled_agent_ids);
      return saved.runners;
    },
    [runnersScopeId, syncServerEnabledIds],
  );

  const persistToolEnabled = useCallback(
    async (agentId: string, checked: boolean) => {
      const saved = await acpApi.updateToolEnabled(agentId, checked);
      markAgentEnabledInSet(agentId, saved.tool_enabled);
      if (activeAgentIdRef.current === agentId) {
        setToolEnabled(saved.tool_enabled);
        toolEnabledRef.current = saved.tool_enabled;
      }
      void refreshAgents({ silent: true, force: true });
      return saved.tool_enabled;
    },
    [markAgentEnabledInSet, refreshAgents],
  );

  const applyToolToAllExperts = useCallback(async () => {
    setPromptBusy("all");
    setToolToggleLoading(true);
    try {
      const res = await acpApi.updateAllToolsEnabled(true, runnersScopeId);
      syncServerEnabledIds(res.agent_ids);
      const currentId = activeAgentIdRef.current;
      if (currentId && res.agent_ids.includes(currentId)) {
        setToolEnabled(true);
        toolEnabledRef.current = true;
      }
      await refreshAgents({ silent: true, force: true });
      setApplyPrompt(null);
      messageRef.current.success(
        t("acp.applyAllSuccess", {
          count: res.total_count || eligibleExpertsRef.current.length,
        }),
      );
    } catch {
      void refreshAgents({ silent: true, force: true });
      messageRef.current.error(t("acp.configFailed"));
    } finally {
      setPromptBusy(null);
      setToolToggleLoading(false);
    }
  }, [refreshAgents, runnersScopeId, syncServerEnabledIds, t]);

  const applyToolToSingleExpert = useCallback(
    async (targetId: string) => {
      setPromptBusy("current");
      setToolToggleLoading(true);
      try {
        await persistToolEnabled(targetId, true);
        setApplyPrompt(null);
        messageRef.current.success(t("acp.configSaved"));
      } catch {
        void refreshAgents({ silent: true, force: true });
        messageRef.current.error(t("acp.configFailed"));
      } finally {
        setPromptBusy(null);
        setToolToggleLoading(false);
      }
    },
    [persistToolEnabled, refreshAgents, t],
  );

  const promptApplyAllAfterRunnerEnabled = useCallback(
    (runnerKey: string) => {
      const list = eligibleExpertsRef.current;
      if (list.length === 0) return;
      const targetId = activeAgentIdRef.current;
      const currentOn = toolEnabledRef.current;
      const enabledSet = serverEnabledIdsRef.current;
      const disabled = list.filter(
        (agent) =>
          !readAgentAcpToolEnabled(agent, targetId, currentOn, enabledSet),
      );
      if (disabled.length === 0) return;

      const runnerName = isBuiltinRunner(runnerKey)
        ? t(runnerLabelKey(runnerKey))
        : runnerKey;

      if (list.length === 1) {
        const only = list[0];
        setApplyPrompt({
          kind: "runner-single",
          runnerName,
          targetId: only.agent_id,
          targetName: only.name,
        });
        return;
      }

      const targetExpert = targetId
        ? list.find((agent) => agent.agent_id === targetId) ?? null
        : null;
      if (!targetExpert) {
        setApplyPrompt({
          kind: "runner-all-only",
          runnerName,
          totalCount: list.length,
        });
        return;
      }

      const targetAlreadyOn = readAgentAcpToolEnabled(
        targetExpert,
        targetId,
        currentOn,
        enabledSet,
      );
      if (targetAlreadyOn) {
        setApplyPrompt({
          kind: "runner-others",
          runnerName,
          targetName: targetExpert.name,
          otherCount: disabled.length,
        });
        return;
      }

      setApplyPrompt({
        kind: "runner-all-or-current",
        runnerName,
        targetId: targetExpert.agent_id,
        targetName: targetExpert.name,
        totalCount: list.length,
      });
    },
    [t],
  );

  const handleToolToggle = async (checked: boolean) => {
    const targetId = activeAgentIdRef.current;
    if (!targetId || toolLoading || nonOwnerTarget) return;
    const targetName =
      eligibleExpertsRef.current.find((a) => a.agent_id === targetId)?.name ??
      activeAgent?.name ??
      targetId;
    const snapshotList = eligibleExpertsRef.current;
    setToolToggleLoading(true);
    try {
      await persistToolEnabled(targetId, checked);
      if (checked) {
        if (!cards.some(({ cfg }) => cfg.enabled)) {
          message.success(t("acp.toolSavedNoRunner", { expert: targetName }));
          return;
        }
        const enabledSet = serverEnabledIdsRef.current;
        const otherDisabled = snapshotList.filter(
          (agent) =>
            agent.agent_id !== targetId &&
            !readAgentAcpToolEnabled(agent, targetId, true, enabledSet),
        );
        if (otherDisabled.length > 0) {
          setApplyPrompt({
            kind: "toggle-others",
            targetName,
            otherCount: otherDisabled.length,
          });
          return;
        }
      }
      message.success(t("acp.configSaved"));
    } catch {
      message.error(t("acp.configFailed"));
    } finally {
      setToolToggleLoading(false);
    }
  };

  const handleToggleEnabled = async (runnerKey: string, checked: boolean) => {
    // Runners are account-global; only block *enabling* under sandbox or when another card is saving.
    if (
      runnersLoading ||
      toggleLoadingKey !== null ||
      nonOwnerTarget ||
      (outboundBlocked && checked)
    ) {
      return;
    }
    const runner = runners[runnerKey];
    if (!runner) return;
    if (!runner.command?.trim() && checked) {
      message.warning(t("acp.commandRequired"));
      return;
    }
    const wasEnabled = Boolean(runner.enabled);
    setToggleLoadingKey(runnerKey);
    try {
      if (checked) {
        const probe = await runnerIsInstalled(runnerKey, runner);
        if (probe.status !== "ready" && probe.status !== "installed") {
          message.error(probeFailureText(t, probe));
          return;
        }
      }
      const nextRunner = { ...runner, enabled: checked };
      const savedRunner = await acpApi.updateRunner(
        runnerKey,
        nextRunner,
        runnersScopeId,
      );
      setRunners((prev) => ({ ...prev, [runnerKey]: savedRunner }));
      message.success(t("acp.configSaved"));
      if (checked && !wasEnabled) {
        promptApplyAllAfterRunnerEnabled(runnerKey);
      }
    } catch {
      message.error(t("acp.configFailed"));
    } finally {
      setToggleLoadingKey(null);
    }
  };

  const openEdit = (key: string) => {
    if (outboundBlocked || nonOwnerTarget) return;
    const cfg = runners[key];
    setIsCreateMode(false);
    setActiveKey(key);
    setDrawerOpen(true);
    form.setFieldsValue(runnerToFormValues(key, cfg));
  };

  const openCreate = () => {
    if (nonOwnerTarget) return;
    setIsCreateMode(true);
    setActiveKey(null);
    setDrawerOpen(true);
    form.resetFields();
    form.setFieldsValue({
      runnerKey: "",
      enabled: true,
      command: "",
      argsText: "",
      envText: "",
      trusted: true,
      tool_parse_mode: "update_detail",
      stdio_buffer_limit_bytes: ACP_DEFAULT_STDIO_BUFFER_LIMIT_BYTES,
    });
  };

  const handleSubmit = async (values: Record<string, unknown>) => {
    const targetKey = String(values.runnerKey || activeKey || "").trim();
    if (!targetKey) return;
    const existing = runners[targetKey];
    const renaming =
      !isCreateMode && activeKey !== null && targetKey !== activeKey;
    if ((isCreateMode || renaming) && existing?.enabled) {
      message.error(t("acp.runnerKeyExists"));
      return;
    }
    const priorRunner = isCreateMode
      ? existing
      : runners[activeKey ?? targetKey];
    const wasEnabled = Boolean(priorRunner?.enabled);
    const reenable = Boolean(
      (isCreateMode || renaming) && existing && !existing.enabled,
    );
    const runner = formValuesToRunner(values);
    setSaving(true);
    try {
      if (runner.enabled) {
        const probe = await runnerIsInstalled(targetKey, runner);
        if (probe.status !== "ready" && probe.status !== "installed") {
          message.error(probeFailureText(t, probe));
          return;
        }
      }
      const nextRunners = { ...runners };
      if (!isCreateMode && activeKey && activeKey !== targetKey) {
        delete nextRunners[activeKey];
      }
      nextRunners[targetKey] = runner;
      await persistRunners(nextRunners);
      setDrawerOpen(false);
      message.success(
        reenable && runner.enabled
          ? t("acp.runnerReenabled")
          : isCreateMode
          ? t("acp.createSuccess")
          : t("acp.configSaved"),
      );
      if (!wasEnabled && runner.enabled) {
        promptApplyAllAfterRunnerEnabled(targetKey);
      }
    } catch {
      message.error(t("acp.configFailed"));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = () => {
    if (!activeKey || isBuiltinRunner(activeKey)) return;
    modal.confirm({
      title: t("acp.deleteTitle", { name: activeKey }),
      content: t("acp.deleteConfirm"),
      okText: t("common.delete"),
      cancelText: t("common.cancel"),
      okButtonProps: { danger: true },
      onOk: async () => {
        const nextRunners = { ...runners };
        delete nextRunners[activeKey];
        await persistRunners(nextRunners);
        setDrawerOpen(false);
        message.success(t("acp.deleteSuccess"));
      },
    });
  };

  const closeApplyPrompt = () => {
    if (promptBusy !== null) return;
    setApplyPrompt(null);
  };

  const renderApplyPromptModal = () => {
    if (!applyPrompt) return null;

    let title = "";
    let content = "";
    let footer: React.ReactNode = null;

    if (applyPrompt.kind === "runner-all-or-current") {
      title = t("acp.applyAllFromRunnerTitle", {
        name: applyPrompt.runnerName,
      });
      content = t("acp.applyAllFromRunnerContent", {
        expert: applyPrompt.targetName,
        count: applyPrompt.totalCount,
      });
      footer = (
        <div className={styles.applyPromptFooter}>
          <Button disabled={promptBusy !== null} onClick={closeApplyPrompt}>
            {t("acp.applyAllLater")}
          </Button>
          <Button
            loading={promptBusy === "current"}
            disabled={promptBusy === "all"}
            onClick={() => void applyToolToSingleExpert(applyPrompt.targetId)}
          >
            {t("acp.applyOnlyCurrent", { expert: applyPrompt.targetName })}
          </Button>
          <Button
            type="primary"
            loading={promptBusy === "all"}
            disabled={promptBusy === "current"}
            onClick={() => void applyToolToAllExperts()}
          >
            {t("acp.applyAllOk")}
          </Button>
        </div>
      );
    } else if (applyPrompt.kind === "runner-all-only") {
      title = t("acp.applyAllFromRunnerTitle", {
        name: applyPrompt.runnerName,
      });
      content = t("acp.applyAllFromRunnerNoCurrentContent", {
        count: applyPrompt.totalCount,
      });
      footer = (
        <div className={styles.applyPromptFooter}>
          <Button disabled={promptBusy !== null} onClick={closeApplyPrompt}>
            {t("acp.applyAllLater")}
          </Button>
          <Button
            type="primary"
            loading={promptBusy === "all"}
            onClick={() => void applyToolToAllExperts()}
          >
            {t("acp.applyAllOk")}
          </Button>
        </div>
      );
    } else if (applyPrompt.kind === "runner-others") {
      title = t("acp.applyOthersFromRunnerTitle", {
        name: applyPrompt.runnerName,
      });
      content = t("acp.applyOthersFromRunnerContent", {
        expert: applyPrompt.targetName,
        count: applyPrompt.otherCount,
      });
      footer = (
        <div className={styles.applyPromptFooter}>
          <Button disabled={promptBusy !== null} onClick={closeApplyPrompt}>
            {t("acp.applyAllLater")}
          </Button>
          <Button
            type="primary"
            loading={promptBusy === "all"}
            onClick={() => void applyToolToAllExperts()}
          >
            {t("acp.applyOthersOk")}
          </Button>
        </div>
      );
    } else if (applyPrompt.kind === "runner-single") {
      title = t("acp.applySingleFromRunnerTitle", {
        name: applyPrompt.runnerName,
        expert: applyPrompt.targetName,
      });
      content = t("acp.applySingleFromRunnerContent", {
        expert: applyPrompt.targetName,
      });
      footer = (
        <div className={styles.applyPromptFooter}>
          <Button disabled={promptBusy !== null} onClick={closeApplyPrompt}>
            {t("acp.applyAllLater")}
          </Button>
          <Button
            type="primary"
            loading={promptBusy === "current"}
            onClick={() => void applyToolToSingleExpert(applyPrompt.targetId)}
          >
            {t("acp.applyCurrentOk")}
          </Button>
        </div>
      );
    } else {
      title = t("acp.applyOthersTitle", { expert: applyPrompt.targetName });
      content = t("acp.applyOthersContent", { count: applyPrompt.otherCount });
      footer = (
        <div className={styles.applyPromptFooter}>
          <Button disabled={promptBusy !== null} onClick={closeApplyPrompt}>
            {t("acp.keepCurrentOnly", { expert: applyPrompt.targetName })}
          </Button>
          <Button
            type="primary"
            loading={promptBusy === "all"}
            onClick={() => void applyToolToAllExperts()}
          >
            {t("acp.applyOthersOk")}
          </Button>
        </div>
      );
    }

    return (
      <Modal
        open
        title={title}
        onCancel={closeApplyPrompt}
        closable={promptBusy === null}
        maskClosable={promptBusy === null}
        footer={footer}
        width={460}
        destroyOnHidden
      >
        <p className={styles.applyPromptBody}>{content}</p>
      </Modal>
    );
  };

  const toolToggleDisabled =
    !activeAgentId ||
    toolLoading ||
    nonOwnerTarget ||
    activeAgent?.kind === "managed";

  const toolSwitch = (
    <Switch
      key={activeAgentId ?? "none"}
      checked={toolEnabled}
      loading={toolLoading || toolToggleLoading}
      disabled={toolToggleDisabled}
      onChange={handleToolToggle}
    />
  );

  const cardInteractionBlocked =
    outboundBlocked ||
    nonOwnerTarget ||
    (toggleLoadingKey !== null && !runnersLoading);

  return (
    <>
      {agentIdProp === undefined ? (
        <PeerOnlyRemoteAlert hintKey="peerOnlyAcp" />
      ) : null}
      {agentIdProp === undefined &&
        canDiscover &&
        !activeAgent?.bridge &&
        !outboundBlocked &&
        !nonOwnerTarget && (
          <LocalAgentsPanel
            runners={runners}
            disabled={runnersLoading || toggleLoadingKey !== null}
            onRunnersChange={setRunners}
          />
        )}
      <div className={styles.toolbar}>
        <div className={styles.toolbarText}>
          <div className={styles.description}>{t("acp.description")}</div>
          <p className={styles.scopeHint}>{t("acp.globalRunnersHint")}</p>
        </div>
        <Button type="primary" disabled={nonOwnerTarget} onClick={openCreate}>
          {t("acp.create")}
        </Button>
      </div>

      {activeAgentId && outboundBlocked ? (
        <Alert
          type="info"
          showIcon
          className={styles.outboundBlockedAlert}
          message={t("acp.outboundBlockedHint")}
        />
      ) : null}

      {runnersLoading && cards.length === 0 ? (
        <CardSkeleton count={4} />
      ) : (
        <div className={channelStyles.channelsGrid}>
          {cards.map(({ key, cfg }) => (
            <ACPCard
              key={key}
              runnerKey={key}
              config={cfg}
              isHover={hoverKey === key}
              toggleLoading={toggleLoadingKey === key}
              interactionDisabled={
                toggleLoadingKey === key
                  ? outboundBlocked || nonOwnerTarget
                  : cardInteractionBlocked
              }
              onClick={() => openEdit(key)}
              onMouseEnter={() => setHoverKey(key)}
              onMouseLeave={() => setHoverKey(null)}
              onToggleEnabled={handleToggleEnabled}
            />
          ))}
        </div>
      )}

      <div className={styles.agentToolSection}>
        <p className={styles.scopeHint}>{t("acp.toolEnabledHint")}</p>
        {!activeAgentId ? (
          <Empty
            description={t("mbtiPage.pickAgent")}
            image={Empty.PRESENTED_IMAGE_SIMPLE}
          />
        ) : (
          <div className={styles.toolToggle}>
            <span>
              {activeAgent?.name
                ? t("acp.toolEnabledNamed", { expert: activeAgent.name })
                : t("acp.toolEnabled")}
            </span>
            {toolSwitch}
          </div>
        )}
      </div>

      <ACPDrawer
        open={drawerOpen}
        activeKey={activeKey}
        isCreateMode={isCreateMode}
        form={form}
        saving={saving}
        canEditKey={
          isCreateMode || (activeKey ? !isBuiltinRunner(activeKey) : false)
        }
        canDelete={
          !isCreateMode && activeKey !== null && !isBuiltinRunner(activeKey)
        }
        onClose={() => setDrawerOpen(false)}
        onSubmit={handleSubmit}
        onDelete={handleDelete}
      />

      {renderApplyPromptModal()}
    </>
  );
}

/** Standalone ACP page (sidebar Control entry). */
export default function ACPPage() {
  const { t } = useTranslation();
  return (
    <PageShell
      title={t("pageShell.acp.title")}
      subtitle={t("pageShell.acp.subtitle")}
      agentScoped
      hideManaged
    >
      <ACPPanel />
    </PageShell>
  );
}
